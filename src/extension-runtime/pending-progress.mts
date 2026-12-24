import {
  confirmationSatisfiesStoryCommand,
  type ConfirmedStorySave,
  type LibraryOverlayEntry,
  type StoryCommandFailure,
  type StoryHostKind,
  type StoryTrackCommand,
} from "../extension-core/index.mjs";
import {
  extensionCall,
  type AlarmsPort,
  type RuntimePort,
} from "./browser-platform.mjs";
import { PRIVATE_RECORD_KEYS, type PrivateRecordDatabase } from "./private-database.mjs";
import { keptMoment, utcOffsetAt, validUtcOffset } from "./reading-activity.mjs";

/**
 * Automatic progress saves that failed because Trace couldn't be reached.
 *
 * One save is kept for each account and story: the one furthest through the
 * story, so a retry can never send an earlier chapter in place of a later one.
 * They live in the extension's private IndexedDB, next to the session, because
 * each one names the account it was read under. A retry runs when the browser
 * says it's back online, when a story page or the popup opens, and on an alarm
 * that backs off. Signing out or a change of account throws them away.
 *
 * Each one also notes what the Library held for the story when it was kept.
 * A manual change of the story's progress or status, a removal, or the
 * Library already being at or past that chapter drops it, so a retry never
 * undoes what the reader did since.
 */
export const PENDING_PROGRESS_ALARM = "trace-pending-progress-v1";
/** Minutes to wait before each retry; the last step repeats. */
export const PENDING_PROGRESS_RETRY_MINUTES = Object.freeze([1, 2, 5, 15, 30, 60] as const);
export const PENDING_PROGRESS_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1_000;
export const PENDING_PROGRESS_MAX_ENTRIES = 50;
/** Background → story page: this story's save is no longer waiting (sent, or dropped). */
export const WAITING_SAVE_CLEARED_MESSAGE = "TRACE_AUTO_TRACK_WAITING_CLEARED";

const RETRYABLE_FAILURES: ReadonlySet<StoryCommandFailure> = new Set(["unavailable", "rate_limited"]);
/** Failures that say nothing about the saved progress itself; the account decides what happens to it. */
const ACCOUNT_FAILURES: ReadonlySet<StoryCommandFailure> = new Set(["not_authenticated", "auth_expired", "stale"]);
const WORK_KEY_PATTERN = /^(ao3|ffn):[1-9][0-9]{0,19}$/;
const MAX_PAYLOAD_BYTES = 64 * 1_024;

export function retriesFailedProgress(reason: StoryCommandFailure): boolean {
  return RETRYABLE_FAILURES.has(reason);
}

export function keepsProgressAfterFailure(reason: StoryCommandFailure): boolean {
  return RETRYABLE_FAILURES.has(reason) || ACCOUNT_FAILURES.has(reason);
}

/** The story as the Library held it: null when it wasn't in the Library. */
export type PendingProgressLibraryState = Readonly<{ current: number | null; status: string | null }> | null;

export function pendingProgressLibraryState(entry: LibraryOverlayEntry | undefined): PendingProgressLibraryState {
  if (entry === undefined) return null;
  return Object.freeze({
    current: entry.chapters?.current ?? null,
    status: entry.canonicalReaderStatus ?? entry.readerStatus ?? entry.status ?? null,
  });
}

function validLibraryState(value: unknown): PendingProgressLibraryState | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  const { current, status } = value;
  if (!(current === null || (Number.isSafeInteger(current) && (current as number) >= 0))) return undefined;
  if (!(status === null || (typeof status === "string" && status.length <= 64))) return undefined;
  return Object.freeze({ current: current as number | null, status: status as string | null });
}

interface PendingProgressEntry {
  readonly accountId: string;
  readonly workKey: string;
  readonly hostKind: StoryHostKind;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly progress: Readonly<{ current: number; total: number | null }>;
  readonly queuedAt: number;
  /** Minutes the reader's zone was ahead of UTC then; missing in records from before it was noted. */
  readonly utcOffset?: number;
  /** The Library's story when the save was kept; undefined in records from before it was noted. */
  readonly library?: PendingProgressLibraryState;
}

interface PendingProgressRecord {
  readonly version: 1;
  readonly attempts: number;
  readonly entries: readonly PendingProgressEntry[];
}

const EMPTY: PendingProgressRecord = Object.freeze({ version: 1, attempts: 0, entries: Object.freeze([]) });

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validEntry(value: unknown, now: number): PendingProgressEntry | null {
  if (!isRecord(value) || !isRecord(value.payload) || !isRecord(value.progress)) return null;
  const { accountId, workKey, hostKind, queuedAt, utcOffset } = value;
  const current = value.progress.current;
  const total = value.progress.total;
  if (
    typeof accountId !== "string" || accountId.length === 0 || accountId.length > 128 ||
    typeof workKey !== "string" || !WORK_KEY_PATTERN.test(workKey) ||
    (hostKind !== "ao3" && hostKind !== "ffn") || !workKey.startsWith(`${hostKind}:`) ||
    typeof queuedAt !== "number" || !Number.isFinite(queuedAt) ||
    queuedAt > now + 60_000 || now - queuedAt > PENDING_PROGRESS_MAX_AGE_MS ||
    !Number.isSafeInteger(current) || (current as number) < 0 ||
    !(total === null || (Number.isSafeInteger(total) && (total as number) > 0))
  ) {
    return null;
  }
  const library = validLibraryState(value.library);
  return Object.freeze({
    accountId,
    workKey,
    hostKind,
    payload: value.payload,
    progress: Object.freeze({ current: current as number, total: total as number | null }),
    queuedAt,
    ...(validUtcOffset(utcOffset) ? { utcOffset } : {}),
    ...(library === undefined ? {} : { library }),
  });
}

/**
 * Why a waiting save shouldn't be sent, given the Library the extension
 * holds now (null: not known, so it's sent).
 */
function supersededBy(
  entry: PendingProgressEntry,
  entries: Readonly<Record<string, LibraryOverlayEntry>> | null,
): boolean {
  if (entries === null) return false;
  const now = entries[entry.workKey];
  // Removed from the Library since the save was kept.
  if (now === undefined) return entry.library !== undefined && entry.library !== null;
  // Trace already has this chapter or a later one.
  if (now.chapters !== undefined && now.chapters.current >= entry.progress.current) return true;
  // The story's progress or status changed in the Library some other way (a manual change).
  if (entry.library !== undefined && entry.library !== null) {
    const state = pendingProgressLibraryState(now)!;
    return state.current !== entry.library.current || state.status !== entry.library.status;
  }
  return false;
}

function read(value: unknown, now: number): PendingProgressRecord {
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.entries)) return EMPTY;
  const entries = value.entries
    .map((entry) => validEntry(entry, now))
    .filter((entry): entry is PendingProgressEntry => entry !== null)
    .slice(-PENDING_PROGRESS_MAX_ENTRIES);
  const attempts = Number.isSafeInteger(value.attempts) && (value.attempts as number) >= 0
    ? value.attempts as number
    : 0;
  return Object.freeze({ version: 1, attempts, entries: Object.freeze(entries) });
}

function commandFor(entry: PendingProgressEntry): StoryTrackCommand {
  return Object.freeze({
    intent: "record_progress",
    hostKind: entry.hostKind,
    workKey: entry.workKey,
    payload: entry.payload,
    progress: entry.progress,
    kept: keptMoment(entry),
  });
}

/** True when `next` is at least as far through the story as `previous`. */
function reachesAtLeast(
  next: Readonly<{ current: number; total: number | null }>,
  previous: Readonly<{ current: number; total: number | null }>,
): boolean {
  if (next.current !== previous.current) return next.current > previous.current;
  return previous.total === null || (next.total !== null && next.total >= previous.total);
}

export interface PendingProgressClock {
  now(): number;
}

export class PendingProgressQueue {
  readonly #database: PrivateRecordDatabase;
  readonly #clock: PendingProgressClock;
  #tail: Promise<unknown> = Promise.resolve();

  constructor(database: PrivateRecordDatabase, clock: PendingProgressClock = Date) {
    this.#database = database;
    this.#clock = clock;
  }

  /**
   * Keeps a failed automatic save for a retry. Answers whether it's waiting.
   * `library`: the story as the Library holds it now (null: not in it).
   */
  queue(
    accountId: string,
    command: StoryTrackCommand,
    library: PendingProgressLibraryState = null,
  ): Promise<boolean> {
    return this.#update((record, now) => {
      const progress = command.progress;
      if (
        command.intent !== "record_progress" || progress === undefined ||
        accountId.length === 0 || !WORK_KEY_PATTERN.test(command.workKey)
      ) {
        return { record, answer: false };
      }
      let payload: Readonly<Record<string, unknown>>;
      try {
        const serialized = JSON.stringify(command.payload);
        if (serialized.length > MAX_PAYLOAD_BYTES) return { record, answer: false };
        payload = JSON.parse(serialized) as Record<string, unknown>;
      } catch {
        return { record, answer: false };
      }
      const existing = record.entries.find((entry) =>
        entry.accountId === accountId && entry.workKey === command.workKey);
      if (existing !== undefined && !reachesAtLeast(progress, existing.progress)) {
        return { record, answer: true };
      }
      const entry = validEntry({
        accountId,
        workKey: command.workKey,
        hostKind: command.hostKind,
        payload,
        progress: { current: progress.current, total: progress.total },
        queuedAt: now,
        utcOffset: utcOffsetAt(new Date(now)),
        // A save already waiting keeps what the Library held before it.
        library: existing?.library !== undefined ? existing.library : library,
      }, now);
      if (entry === null) return { record, answer: false };
      const others = record.entries.filter((candidate) => candidate !== existing);
      return {
        record: {
          version: 1,
          attempts: 0,
          entries: [...others, entry].slice(-PENDING_PROGRESS_MAX_ENTRIES),
        },
        answer: true,
      };
    });
  }

  /**
   * A save this extension confirmed: it drops a waiting one it already
   * covers, and is what the Library now holds for one still waiting (so only
   * a change made elsewhere drops that one).
   */
  settled(accountId: string, confirmation: ConfirmedStorySave): Promise<void> {
    return this.#update((record) => ({
      record: {
        ...record,
        entries: record.entries
          .filter((entry) =>
            entry.accountId !== accountId ||
            entry.workKey !== confirmation.workKey ||
            !confirmationSatisfiesStoryCommand(commandFor(entry), confirmation))
          .map((entry) =>
            entry.accountId === accountId && entry.workKey === confirmation.workKey
              ? Object.freeze({ ...entry, library: pendingProgressLibraryState(confirmation.entry) })
              : entry),
      },
      answer: undefined,
    }));
  }

  /**
   * A manual change of the story's progress or status (or a removal): its
   * waiting save is dropped. Answers whether one was waiting.
   */
  drop(accountId: string, workKey: string): Promise<boolean> {
    return this.#update((record) => {
      const entries = record.entries.filter((entry) =>
        entry.accountId !== accountId || entry.workKey !== workKey);
      return { record: { ...record, entries }, answer: entries.length !== record.entries.length };
    });
  }

  /**
   * Drops the waiting saves the Library the extension holds has made
   * unnecessary or out of date: the story was removed, Trace is already at or
   * past the chapter, or its progress or status changed some other way.
   * Answers the stories dropped.
   */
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
    return this.#update((record) => ({
      record: {
        ...record,
        entries: record.entries.filter((entry) =>
          entry.accountId !== accountId || entry.workKey !== workKey || entry.queuedAt !== queuedAt),
      },
      answer: undefined,
    }));
  }

  /** Drops everything not saved under this account. */
  keepOnly(accountId: string): Promise<void> {
    return this.#update((record) => ({
      record: { ...record, entries: record.entries.filter((entry) => entry.accountId === accountId) },
      answer: undefined,
    }));
  }

  clear(): Promise<void> {
    return this.#update(() => ({ record: EMPTY, answer: undefined }));
  }

  waiting(accountId: string, workKey: string): Promise<boolean> {
    return this.#read().then((record) =>
      record.entries.some((entry) => entry.accountId === accountId && entry.workKey === workKey));
  }

  /** Whether a save for a later chapter than this one is waiting. */
  waitingPast(accountId: string, workKey: string, chapter: number): Promise<boolean> {
    return this.#read().then((record) => record.entries.some((entry) =>
      entry.accountId === accountId && entry.workKey === workKey && entry.progress.current > chapter));
  }

  async any(): Promise<boolean> {
    return (await this.#read()).entries.length > 0;
  }

  async due(accountId: string): Promise<readonly Readonly<{
    command: StoryTrackCommand;
    queuedAt: number;
  }>[]> {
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
        answer: PENDING_PROGRESS_RETRY_MINUTES[
          Math.min(attempts, PENDING_PROGRESS_RETRY_MINUTES.length - 1)
        ]!,
      };
    });
  }

  /** Minutes until the next retry at the current step, or null when nothing waits. */
  async nextRetryMinutes(): Promise<number | null> {
    const record = await this.#read();
    if (record.entries.length === 0) return null;
    return PENDING_PROGRESS_RETRY_MINUTES[
      Math.min(record.attempts, PENDING_PROGRESS_RETRY_MINUTES.length - 1)
    ]!;
  }

  #read(): Promise<PendingProgressRecord> {
    const operation = this.#tail.then(async () =>
      read(await this.#database.get(PRIVATE_RECORD_KEYS.pendingProgress), this.#clock.now()));
    this.#tail = operation.catch(() => undefined);
    return operation;
  }

  #update<T>(
    change: (
      record: PendingProgressRecord,
      now: number,
    ) => { record: PendingProgressRecord; answer: T },
  ): Promise<T> {
    const operation = this.#tail.then(async () => {
      const now = this.#clock.now();
      const before = read(await this.#database.get(PRIVATE_RECORD_KEYS.pendingProgress), now);
      const { record, answer } = change(before, now);
      // Nothing changed: nothing is written (a check runs on every page open).
      if (record === before) return answer;
      if (record.entries.length === 0) {
        await this.#database.delete(PRIVATE_RECORD_KEYS.pendingProgress);
      } else {
        await this.#database.put(PRIVATE_RECORD_KEYS.pendingProgress, {
          version: 1,
          attempts: record.attempts,
          entries: record.entries.map((entry) => ({ ...entry, progress: { ...entry.progress } })),
        });
      }
      return answer;
    });
    this.#tail = operation.catch(() => undefined);
    return operation;
  }
}

/**
 * The alarm that retries waiting saves; it's set only while one waits.
 * Kept finish answers (pending-finish.mts) use one of their own, by name.
 */
export class PendingProgressAlarm {
  readonly #alarms: AlarmsPort;
  readonly #runtime: RuntimePort;
  readonly #mode: "callback" | "promise";
  readonly #name: string;

  constructor(
    alarms: AlarmsPort,
    runtime: RuntimePort,
    mode: "callback" | "promise",
    name: string = PENDING_PROGRESS_ALARM,
  ) {
    this.#alarms = alarms;
    this.#runtime = runtime;
    this.#mode = mode;
    this.#name = name;
  }

  listen(onAlarm: () => void): void {
    this.#alarms.onAlarm?.addListener((alarm) => {
      if (alarm?.name === this.#name) onAlarm();
    });
  }

  async schedule(delayInMinutes: number): Promise<void> {
    if (typeof this.#alarms.create !== "function") return;
    try {
      const result = this.#alarms.create(this.#name, { delayInMinutes });
      if (result && typeof (result as PromiseLike<unknown>).then === "function") {
        await Promise.resolve(result).catch(() => undefined);
      }
    } catch {
      void this.#runtime.lastError;
    }
  }

  async clear(): Promise<void> {
    await extensionCall<unknown>(
      this.#alarms as unknown as Record<string, (...args: unknown[]) => unknown>,
      "clear",
      [this.#name],
      this.#runtime,
      this.#mode,
    ).catch(() => undefined);
  }
}
