import type {
  FinishQualificationCommand,
  LibraryCommandFailure,
  LibraryOverlayEntry,
  StoryHostKind,
} from "../extension-core/index.mjs";
import { PRIVATE_RECORD_KEYS, type PrivateRecordDatabase } from "./private-database.mjs";
import { PENDING_PROGRESS_RETRY_MINUTES } from "./pending-progress.mjs";
import { keptMoment, utcOffsetAt, validUtcOffset } from "./reading-activity.mjs";

/**
 * Finish answers (the automatic Finished, or the reader's "Is this story
 * complete?" answer) that failed because Trace couldn't be reached.
 *
 * Kept like automatic progress saves (pending-progress.mts): one per account
 * and story, the latest answer; in the extension's private IndexedDB; sent
 * when the browser says it's back online, when a story page or the popup
 * opens, and on an alarm that backs off; thrown away on sign-out or a change
 * of account, and after a week.
 *
 * Each one notes the story's status when it was kept. If the status changed
 * some other way since (a manual change, Finished on another device, a
 * removal), the answer is dropped, never sent over it.
 */
export const PENDING_FINISH_ALARM = "trace-pending-finish-v1";
export const PENDING_FINISH_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1_000;
export const PENDING_FINISH_MAX_ENTRIES = 50;
/** Background → story page: this story's kept finish was sent (with its acknowledgement) or dropped. */
export const FINISH_WAITING_CLEARED_MESSAGE = "TRACE_FINISH_WAITING_CLEARED";

type ResolvedFinish = Extract<FinishQualificationCommand, { readonly state: "resolved" }>;

const RETRYABLE_FAILURES: ReadonlySet<LibraryCommandFailure> = new Set(["unavailable", "rate_limited"]);
/** Failures that say nothing about the answer itself; the account decides what happens to it. */
const ACCOUNT_FAILURES: ReadonlySet<LibraryCommandFailure> = new Set(["not_authenticated", "auth_expired"]);
const WORK_KEY_PATTERN = /^(ao3|ffn):[1-9][0-9]{0,19}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const WORK_STATUSES: ReadonlySet<string> = new Set(["complete", "wip", "hiatus", "abandoned"]);
const MAX_CHAPTER = 100_000;
/** Statuses after which a kept answer has nothing left to do. */
const SETTLED_STATUSES: ReadonlySet<string> = new Set(["FINISHED", "COMPLETED", "DROPPED"]);
/** Statuses only the reader sets; this extension's saves never move a story to them. */
const MANUAL_ONLY_STATUSES: ReadonlySet<string> = new Set(["SAVED", "PLANNING", "PAUSED"]);

export function retriesFailedFinish(reason: LibraryCommandFailure): boolean {
  return RETRYABLE_FAILURES.has(reason);
}

export function keepsFinishAfterFailure(reason: LibraryCommandFailure): boolean {
  return RETRYABLE_FAILURES.has(reason) || ACCOUNT_FAILURES.has(reason);
}

/** The story's status as the Library held it; null when not known. */
export function pendingFinishLibraryStatus(entry: LibraryOverlayEntry | undefined): string | null {
  if (entry === undefined) return null;
  return entry.canonicalReaderStatus ?? entry.readerStatus ?? entry.status ?? null;
}

interface PendingFinishEntry {
  readonly accountId: string;
  readonly workKey: string;
  readonly hostKind: StoryHostKind;
  readonly entryId: string;
  readonly chapter: number;
  readonly total: number;
  readonly workStatus: ResolvedFinish["workStatus"];
  readonly resolutionSource: ResolvedFinish["resolutionSource"];
  readonly queuedAt: number;
  /** Minutes the reader's zone was ahead of UTC then; missing in records from before it was noted. */
  readonly utcOffset?: number;
  /** The story's status when the answer was kept; null when the Library wasn't known. */
  readonly status: string | null;
}

interface PendingFinishRecord {
  readonly version: 1;
  readonly attempts: number;
  readonly entries: readonly PendingFinishEntry[];
}

const EMPTY: PendingFinishRecord = Object.freeze({ version: 1, attempts: 0, entries: Object.freeze([]) });

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validChapter(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= MAX_CHAPTER;
}

function validEntry(value: unknown, now: number): PendingFinishEntry | null {
  if (!isRecord(value)) return null;
  const { accountId, workKey, hostKind, entryId, chapter, total, workStatus, resolutionSource, queuedAt, utcOffset, status } = value;
  if (
    typeof accountId !== "string" || accountId.length === 0 || accountId.length > 128 ||
    typeof workKey !== "string" || !WORK_KEY_PATTERN.test(workKey) ||
    (hostKind !== "ao3" && hostKind !== "ffn") || !workKey.startsWith(`${hostKind}:`) ||
    typeof entryId !== "string" || !UUID_PATTERN.test(entryId) ||
    !validChapter(chapter) || !validChapter(total) || chapter !== total ||
    typeof workStatus !== "string" || !WORK_STATUSES.has(workStatus) ||
    (resolutionSource !== "source" && resolutionSource !== "reader") ||
    (resolutionSource === "source" && workStatus === "abandoned") ||
    typeof queuedAt !== "number" || !Number.isFinite(queuedAt) ||
    queuedAt > now + 60_000 || now - queuedAt > PENDING_FINISH_MAX_AGE_MS ||
    !(status === null || (typeof status === "string" && status.length <= 64))
  ) {
    return null;
  }
  return Object.freeze({
    accountId,
    workKey,
    hostKind,
    entryId,
    chapter,
    total,
    workStatus: workStatus as ResolvedFinish["workStatus"],
    resolutionSource,
    queuedAt,
    ...(validUtcOffset(utcOffset) ? { utcOffset } : {}),
    status: status as string | null,
  });
}

function read(value: unknown, now: number): PendingFinishRecord {
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.entries)) return EMPTY;
  const entries = value.entries
    .map((entry) => validEntry(entry, now))
    .filter((entry): entry is PendingFinishEntry => entry !== null)
    .slice(-PENDING_FINISH_MAX_ENTRIES);
  const attempts = Number.isSafeInteger(value.attempts) && (value.attempts as number) >= 0
    ? value.attempts as number
    : 0;
  return Object.freeze({ version: 1, attempts, entries: Object.freeze(entries) });
}

function commandFor(entry: PendingFinishEntry): ResolvedFinish {
  return Object.freeze({
    kind: "finish_qualification",
    hostKind: entry.hostKind,
    workKey: entry.workKey,
    entryId: entry.entryId,
    source: entry.hostKind,
    chapter: entry.chapter,
    total: entry.total,
    state: "resolved",
    workStatus: entry.workStatus,
    resolutionSource: entry.resolutionSource,
    kept: keptMoment(entry),
  });
}

/**
 * Why a kept answer shouldn't be sent, given the Library the extension holds
 * now (null: not known, so it's sent).
 */
function supersededBy(
  entry: PendingFinishEntry,
  entries: Readonly<Record<string, LibraryOverlayEntry>> | null,
): boolean {
  if (entries === null) return false;
  const now = entries[entry.workKey];
  // Removed from the Library (or saved again as another entry) since.
  if (now === undefined || (now.entryId !== undefined && now.entryId !== entry.entryId)) return true;
  const status = pendingFinishLibraryStatus(now);
  // Already Finished (another device, the app) or Dropped: nothing left to do.
  if (status !== null && SETTLED_STATUSES.has(status)) return true;
  // The status changed some other way since the answer was kept.
  return entry.status !== null && status !== entry.status;
}

export interface PendingFinishClock {
  now(): number;
}

export class PendingFinishQueue {
  readonly #database: PrivateRecordDatabase;
  readonly #clock: PendingFinishClock;
  #tail: Promise<unknown> = Promise.resolve();

  constructor(database: PrivateRecordDatabase, clock: PendingFinishClock = Date) {
    this.#database = database;
    this.#clock = clock;
  }

  /**
   * Keeps a finish answer that couldn't reach Trace. Answers whether it's
   * waiting. `status`: the story's status in the Library now (null: not known).
   * A later answer for the same story replaces an earlier one.
   */
  queue(accountId: string, command: FinishQualificationCommand, status: string | null = null): Promise<boolean> {
    return this.#update((record, now) => {
      if (command.state !== "resolved" || accountId.length === 0) return { record, answer: false };
      const existing = record.entries.find((entry) =>
        entry.accountId === accountId && entry.workKey === command.workKey);
      const entry = validEntry({
        accountId,
        workKey: command.workKey,
        hostKind: command.hostKind,
        entryId: command.entryId,
        chapter: command.chapter,
        total: command.total,
        workStatus: command.workStatus,
        resolutionSource: command.resolutionSource,
        queuedAt: now,
        utcOffset: utcOffsetAt(new Date(now)),
        // An answer already waiting keeps the status from before it.
        status: existing !== undefined ? existing.status : status,
      }, now);
      if (entry === null) return { record, answer: false };
      const others = record.entries.filter((candidate) => candidate !== existing);
      return {
        record: { version: 1, attempts: 0, entries: [...others, entry].slice(-PENDING_FINISH_MAX_ENTRIES) },
        answer: true,
      };
    });
  }

  /**
   * A save this extension confirmed for the story (a progress save can move
   * Saved to Reading): what the Library now holds, so only a change made
   * elsewhere drops the kept answer.
   */
  settled(accountId: string, workKey: string, entry: LibraryOverlayEntry | undefined): Promise<void> {
    return this.#update((record) => {
      if (!record.entries.some((candidate) => candidate.accountId === accountId && candidate.workKey === workKey)) {
        return { record, answer: undefined };
      }
      const status = pendingFinishLibraryStatus(entry);
      return {
        record: {
          ...record,
          entries: record.entries.map((candidate) =>
            candidate.accountId === accountId && candidate.workKey === workKey && status !== null &&
              // A save never moves a story to Saved or Paused: the confirmed
              // entry then shows a change made elsewhere, which must still drop it.
              (status === candidate.status || !MANUAL_ONLY_STATUSES.has(status))
              ? Object.freeze({ ...candidate, status })
              : candidate),
        },
        answer: undefined,
      };
    });
  }

  /** The reader sent an answer again, or changed the status by hand: the kept one goes. */
  drop(accountId: string, workKey: string): Promise<boolean> {
    return this.#update((record) => {
      const entries = record.entries.filter((entry) =>
        entry.accountId !== accountId || entry.workKey !== workKey);
      if (entries.length === record.entries.length) return { record, answer: false };
      return { record: { ...record, entries }, answer: true };
    });
  }

  /** Drops the kept answers the Library has made unnecessary or out of date. Answers the stories dropped. */
  prune(
    accountId: string,
    entries: Readonly<Record<string, LibraryOverlayEntry>> | null,
  ): Promise<readonly string[]> {
    return this.#update((record) => {
      const dropped = record.entries.filter((entry) =>
        entry.accountId === accountId && supersededBy(entry, entries));
      if (dropped.length === 0) return { record, answer: [] };
      return {
        record: { ...record, entries: record.entries.filter((entry) => !dropped.includes(entry)) },
        answer: dropped.map((entry) => entry.workKey),
      };
    });
  }

  remove(accountId: string, workKey: string, queuedAt: number): Promise<void> {
    return this.#update((record) => {
      const entries = record.entries.filter((entry) =>
        entry.accountId !== accountId || entry.workKey !== workKey || entry.queuedAt !== queuedAt);
      if (entries.length === record.entries.length) return { record, answer: undefined };
      return { record: { ...record, entries }, answer: undefined };
    });
  }

  /** Drops everything not kept under this account. */
  keepOnly(accountId: string): Promise<void> {
    return this.#update((record) => {
      const entries = record.entries.filter((entry) => entry.accountId === accountId);
      if (entries.length === record.entries.length) return { record, answer: undefined };
      return { record: { ...record, entries }, answer: undefined };
    });
  }

  clear(): Promise<void> {
    return this.#update(() => ({ record: EMPTY, answer: undefined }));
  }

  waiting(accountId: string, workKey: string): Promise<boolean> {
    return this.#read().then((record) =>
      record.entries.some((entry) => entry.accountId === accountId && entry.workKey === workKey));
  }

  async any(): Promise<boolean> {
    return (await this.#read()).entries.length > 0;
  }

  async due(accountId: string): Promise<readonly Readonly<{ command: ResolvedFinish; queuedAt: number }>[]> {
    const record = await this.#read();
    return record.entries
      .filter((entry) => entry.accountId === accountId)
      .map((entry) => Object.freeze({ command: commandFor(entry), queuedAt: entry.queuedAt }));
  }

  /** Counts a retry that still couldn't reach Trace and answers the minutes until the next one. */
  failedAttempt(): Promise<number | null> {
    return this.#update((record) => {
      if (record.entries.length === 0) return { record, answer: null };
      const attempts = record.attempts + 1;
      return {
        record: { ...record, attempts },
        answer: PENDING_PROGRESS_RETRY_MINUTES[Math.min(attempts, PENDING_PROGRESS_RETRY_MINUTES.length - 1)]!,
      };
    });
  }

  /** Minutes until the next retry at the current step, or null when nothing waits. */
  async nextRetryMinutes(): Promise<number | null> {
    const record = await this.#read();
    if (record.entries.length === 0) return null;
    return PENDING_PROGRESS_RETRY_MINUTES[Math.min(record.attempts, PENDING_PROGRESS_RETRY_MINUTES.length - 1)]!;
  }

  #read(): Promise<PendingFinishRecord> {
    const operation = this.#tail.then(async () =>
      read(await this.#database.get(PRIVATE_RECORD_KEYS.pendingFinish), this.#clock.now()));
    this.#tail = operation.catch(() => undefined);
    return operation;
  }

  #update<T>(
    change: (record: PendingFinishRecord, now: number) => { record: PendingFinishRecord; answer: T },
  ): Promise<T> {
    const operation = this.#tail.then(async () => {
      const now = this.#clock.now();
      const before = read(await this.#database.get(PRIVATE_RECORD_KEYS.pendingFinish), now);
      const { record, answer } = change(before, now);
      if (record === before) return answer;
      if (record.entries.length === 0) {
        await this.#database.delete(PRIVATE_RECORD_KEYS.pendingFinish);
      } else {
        await this.#database.put(PRIVATE_RECORD_KEYS.pendingFinish, {
          version: 1,
          attempts: record.attempts,
          entries: record.entries.map((entry) => ({ ...entry })),
        });
      }
      return answer;
    });
    this.#tail = operation.catch(() => undefined);
    return operation;
  }
}
