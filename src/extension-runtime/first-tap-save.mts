import type {
  ConfirmedStorySave,
  StatusMark,
  StoryCommandEvidence,
  StoryPresence,
  StorySaveMode,
  StoryTrackCommand,
} from "../extension-core/index.mjs";
import {
  archiveHostKindFromSender,
  isBlockedArchivePath,
  workKeyFromArchiveUrl,
} from "./archive-sender.mjs";
import { storyTrackCommandFromMessage } from "./story-command-sender.mjs";
import type { StoryMembership } from "./story-membership.mjs";

export const FIRST_TAP_POPUP_PORT = "trace-first-tap-popup-v1";
export const FIRST_TAP_COLLECT_MESSAGE = "TRACE_FIRST_TAP_COLLECT";
export const FIRST_TAP_MARK_MESSAGE = "TRACE_FIRST_TAP_MARK";
export const FIRST_TAP_MANUAL_MODE_END_MESSAGE = "TRACE_PAGE_MANUAL_MODE_END";
export const FIRST_TAP_MANUAL_MODE_QUERY_MESSAGE = "TRACE_PAGE_MANUAL_MODE_QUERY";
export const FIRST_TAP_STORE_KEY = "traceFirstTapSaveV2";
export const FIRST_TAP_RESULT_FRESH_MS = 10 * 60 * 1_000;
export const FIRST_TAP_RECORD_TTL_MS = 24 * 60 * 60 * 1_000;
export const FIRST_TAP_RECORD_LIMIT = 20;
export const FIRST_TAP_UNPLACED_DOUBT_TTL_MS = 2_592_000_000;
export const FIRST_TAP_OPEN_READ_MS = 2_500;

function within<T, F>(work: Promise<T>, ms: number, fallback: F): Promise<T | F> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<F>((resolve) => { timer = setTimeout(() => resolve(fallback), ms); });
  return Promise.race([work.catch(() => fallback), late]).finally(() => clearTimeout(timer));
}

export type FirstTapAccount =
  | Readonly<{ state: "verified"; binding: string; owner: string }>
  | Readonly<{ state: "missing" | "reconnect_required" }>
  | Readonly<{ state: "unknown" }>;

export type FirstTapProvenance =
  | "saved_now"
  | "already"
  | "found";

export type FirstTapFailure =
  | "story_unavailable"
  | "page_unreachable"
  | "free_limit_reached"
  | "rate_limited"
  | "not_authenticated"
  | "unavailable";

export type FirstTapStory = Readonly<{
  title: string | null;
  author: string | null;
  site: "AO3" | "FanFiction.net";
}>;

export type FirstTapDispatch = "never_sent" | "refused" | "sent_unconfirmed" | "not_in_library";

export type FirstTapEntry = Readonly<{
  status: string | null;
  readerStatus: string | null;
  canonicalReaderStatus: string | null;
  statusMark?: StatusMark;
  chapters: Readonly<{ current: number; total: number | null }> | null;
}>;

export type FirstTapView =
  | Readonly<{ state: "not_applicable" }>
  | Readonly<{ state: "automatic" }>
  | Readonly<{ state: "account_missing" | "account_reconnect_required" | "account_unknown"; workKey: string }>
  | Readonly<{ state: "account_changed"; workKey: string }>
  | Readonly<{
      state: "awaiting_request";
      workKey: string;
      preference: "on" | "off" | "unknown";
      story: FirstTapStory | null;
    }>
  | Readonly<{ state: "saving"; workKey: string; startedAt: number; story: FirstTapStory | null }>
  | Readonly<{
      state: "confirmed";
      workKey: string;
      provenance: FirstTapProvenance;
      mode: StorySaveMode | null;
      story: FirstTapStory | null;
      entry: FirstTapEntry;
    }>
  | Readonly<{
      state: "failed";
      workKey: string;
      reason: FirstTapFailure;
      dispatch: FirstTapDispatch;
      story: FirstTapStory | null;
    }>
  | Readonly<{ state: "presence_unknown"; workKey: string }>;

export type FirstTapTapped = Readonly<{
  tabId: number;
  url: string;
  private: boolean | null;
}>;

type Settled =
  | Readonly<{ kind: "confirmed"; provenance: FirstTapProvenance; mode: StorySaveMode | null; entry: FirstTapEntry }>
  | Readonly<{ kind: "failed"; reason: FirstTapFailure; dispatch: FirstTapDispatch }>;
type Outcome = Settled | Readonly<{ kind: "saving"; startedAt: number }>;

type Record = {
  readonly key: string;
  readonly scope: string;
  readonly binding: string;
  readonly workKey: string;
  readonly work: string;
  persist: boolean;
  unkept: boolean;
  at: number;
  outcome: Outcome | null;
  inDoubt: boolean;
  pageSave: boolean;
  priorKnown: boolean;
  running: boolean;
  deciding: Promise<void>;
  checking: Promise<FirstTapView> | null;
  story: FirstTapStory | null;
  tabs: Set<number>;
  marked: Set<number>;
};

type StoredRecord = Readonly<{
  k: string;
  s: string;
  at: number;
  inDoubt: boolean;
  outcome: Settled | null;
  w?: string;
}>;
type Stored = {
  salt: string;
  forgot: string[];
  records: StoredRecord[];
  doubts: string[];
  unkept: number;
  unkeptAt: number | null;
  unplacedAt: number | null;
};

export interface FirstTapPorts {
  readonly saveOnOpen: boolean;
  grantComplete(): Promise<boolean | null>;
  account(): Promise<FirstTapAccount>;
  binding(): string | null;
  automaticSaving(): Promise<"on" | "off" | "unknown">;
  inject(tabId: number): Promise<boolean>;
  collect(tabId: number): Promise<unknown>;
  save(
    command: StoryTrackCommand,
    observer: { beforeWrite(): Promise<void> },
    tabId: number,
  ): Promise<StoryCommandEvidence>;
  presence(workKey: string): Promise<StoryPresence>;
  membership(workKey: string): Promise<StoryMembership>;
  mark(tabId: number, workKey: string): Promise<void>;
  readStore(): Promise<unknown>;
  writeStore(value: unknown): Promise<void>;
  digest(text: string): Promise<string>;
  randomSalt(): string;
  now(): number;
}

type Listener = (view: FirstTapView) => void;
type Sheet = { tabId: number; key: string | null; workKey: string | null; opening: Promise<void> };
type StoryPage = { tabId: number; workKey: string; url: string; hostKind: "ao3" | "ffn"; persist: boolean };

const isTapped = (value: unknown): value is FirstTapTapped =>
  isRecord(value) && Number.isInteger(value.tabId) && typeof value.url === "string" &&
  (value.private === null || typeof value.private === "boolean");

function isRecord(value: unknown): value is { [key: string]: unknown } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, limit: number): string | null {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, limit) : null;
}

function storyFrom(collected: { [key: string]: unknown }, hostKind: "ao3" | "ffn"): FirstTapStory {
  return Object.freeze({
    title: text(collected.title, 300),
    author: text(collected.author, 200),
    site: hostKind === "ffn" ? "FanFiction.net" : "AO3",
  });
}

function entryFrom(confirmation: ConfirmedStorySave): FirstTapEntry {
  const entry = confirmation.entry;
  return Object.freeze({
    status: text(entry.status, 40),
    readerStatus: text(entry.readerStatus, 40),
    canonicalReaderStatus: text(entry.canonicalReaderStatus, 40),
    ...(entry.statusMark === undefined ? {} : { statusMark: entry.statusMark }),
    chapters: entry.chapters === undefined
      ? null
      : Object.freeze({ current: entry.chapters.current, total: entry.chapters.total }),
  });
}

function weight(outcome: Outcome | null): number {
  if (outcome === null || outcome.kind === "saving") return 0;
  if (outcome.kind === "failed") return 1;
  return outcome.provenance === "found" ? 2 : 3;
}

function settledFrom(value: unknown): Settled | null {
  if (!isRecord(value)) return null;
  if (value.kind === "confirmed" && isRecord(value.entry) &&
      ["saved_now", "already", "found"].includes(String(value.provenance))) {
    return value as unknown as Settled;
  }
  if (value.kind === "failed" && typeof value.reason === "string" &&
      ["never_sent", "refused", "sent_unconfirmed", "not_in_library"].includes(String(value.dispatch))) {
    return value as unknown as Settled;
  }
  return null;
}

function storedFrom(value: unknown): Stored | null {
  if (!isRecord(value) || typeof value.salt !== "string" || value.salt.length < 16) return null;
  const records: StoredRecord[] = [];
  for (const item of Array.isArray(value.records) ? value.records : []) {
    if (!isRecord(item) || typeof item.k !== "string" || typeof item.s !== "string" ||
        typeof item.at !== "number") continue;
    records.push({
      k: item.k, s: item.s, at: item.at,
      inDoubt: item.inDoubt === true,
      outcome: settledFrom(item.outcome),
      ...(typeof item.w === "string" ? { w: item.w } : {}),
    });
  }
  const strings = (list: unknown): string[] =>
    (Array.isArray(list) ? list : []).filter((item): item is string => typeof item === "string");
  return {
    salt: value.salt,
    forgot: strings(value.forgot),
    records,
    doubts: strings(value.doubts),
    unkept: Number.isInteger(value.unkept) && (value.unkept as number) > 0 ? value.unkept as number : 0,
    unkeptAt: typeof value.unkeptAt === "number" ? value.unkeptAt : null,
    unplacedAt: typeof value.unplacedAt === "number" ? value.unplacedAt : null,
  };
}

function emptyStore(salt: string): Stored {
  return { salt, forgot: [], records: [], doubts: [], unkept: 0, unkeptAt: null, unplacedAt: null };
}

export function storySaveModeAtAdmission(evidence: Readonly<{
  injectedForFirstTap: boolean;
  grantComplete: boolean | null;
  registered: boolean | null;
}>): StorySaveMode | null {
  if (evidence.grantComplete === true && evidence.registered === true) {
    return "normal_automatic";
  }
  if (evidence.injectedForFirstTap && evidence.grantComplete === false) {
    return "bounded_manual";
  }
  return null;
}

export class FirstTapSave {
  readonly #ports: FirstTapPorts;
  readonly #records = new Map<string, Record>();
  readonly #sheets = new Map<Listener, Sheet>();
  readonly #injected = new Map<number, string>();
  #store: Promise<{ stored: Stored; readable: boolean }> | null = null;
  #writes: Promise<void> = Promise.resolve();

  constructor(ports: FirstTapPorts) {
    this.#ports = ports;
  }

  injectedFor(tabId: number, workKey: string): boolean {
    return this.#injected.get(tabId) === workKey;
  }

  injectedTabs(): readonly number[] {
    return [...this.#injected.keys()];
  }

  async opened(
    listener: Listener,
    tapped: FirstTapTapped,
    options: { readonly requested?: boolean } = {},
  ): Promise<FirstTapView> {
    const page = this.#storyPage(tapped);
    if (page === null) return Object.freeze({ state: "not_applicable" });
    let opened = (): void => undefined;
    const opening = new Promise<void>((resolve) => { opened = resolve; });
    const sheet: Sheet = this.#sheets.get(listener) ?? { tabId: page.tabId, key: null, workKey: null, opening };
    sheet.tabId = page.tabId;
    sheet.key = null;
    sheet.workKey = page.workKey;
    sheet.opening = opening;
    this.#sheets.set(listener, sheet);

    let record: Record;
    let grant: boolean | null;
    try {
      grant = await this.#ports.grantComplete().catch(() => null);
      if (grant === true) return Object.freeze({ state: "automatic" });

      const account = await this.#ports.account().catch(
        (): FirstTapAccount => Object.freeze({ state: "unknown" }),
      );
      if (account.state !== "verified") {
        return Object.freeze({
          state: account.state === "missing"
            ? "account_missing"
            : account.state === "reconnect_required"
              ? "account_reconnect_required"
              : "account_unknown",
          workKey: page.workKey,
        });
      }

      record = await this.#recordFor(account, page);
      if (this.#sheets.get(listener) === sheet) sheet.key = record.key;
    } finally {
      opened();
    }
    const decided = record.deciding.then(() => this.#decide(record, page, grant, options));
    record.deciding = decided.then(() => undefined, () => undefined);
    return decided;
  }

  async #decide(
    record: Record,
    page: StoryPage,
    grant: boolean | null,
    options: { readonly requested?: boolean },
  ): Promise<FirstTapView> {
    if (record.running) return this.#view(record);
    const age = this.#ports.now() - record.at;
    const fresh = age >= 0 && age < FIRST_TAP_RESULT_FRESH_MS;
    if (fresh && record.outcome?.kind === "confirmed") return this.#view(record);
    if (fresh && record.outcome?.kind === "failed" && options.requested !== true) {
      return this.#view(record);
    }

    if (record.inDoubt) {
      const found = await this.#look(record);
      if (found === "account_changed") return this.#accountChanged(record);
      if (found !== null) {
        this.#begin(record, page);
        if (await this.#ports.inject(page.tabId).catch(() => false)) {
          this.#injected.set(page.tabId, page.workKey);
        }
        return this.#settle(record, { kind: "confirmed", provenance: "found", mode: null, entry: found });
      }
    }
    if (options.requested !== true) {
      const preference = await this.#ports.automaticSaving().catch((): "unknown" => "unknown");
      if (preference !== "on" || this.#ports.saveOnOpen !== true) {
        if (record.inDoubt) {
          return Object.freeze({
            state: "failed", workKey: page.workKey, reason: "unavailable",
            dispatch: "sent_unconfirmed", story: record.story,
          });
        }
        const [found] = await Promise.all([
          preference === "off" ? Promise.resolve(null) : within(this.#look(record), FIRST_TAP_OPEN_READ_MS, null),
          within(this.#readForSheet(record, page), FIRST_TAP_OPEN_READ_MS, undefined),
        ]);
        if (found === "account_changed") return this.#accountChanged(record);
        if (found !== null) {
          this.#begin(record, page);
          return this.#settle(record, {
            kind: "confirmed", provenance: record.priorKnown && !record.pageSave ? "already" : "found",
            mode: null, entry: found,
          });
        }
        return Object.freeze({ state: "awaiting_request", workKey: page.workKey, preference, story: record.story });
      }
    }

    this.#begin(record, page);
    record.running = true;
    record.outcome = Object.freeze({ kind: "saving", startedAt: this.#ports.now() });
    void this.#run(record, page, grant);
    return this.#view(record);
  }

  async check(listener: Listener): Promise<FirstTapView> {
    const sheet = this.#sheets.get(listener);
    if (!sheet || sheet.workKey === null) return Object.freeze({ state: "not_applicable" });
    await sheet.opening;
    if (sheet.workKey === null) return Object.freeze({ state: "not_applicable" });
    const unknown: FirstTapView = Object.freeze({ state: "presence_unknown", workKey: sheet.workKey });
    const record = sheet.key === null ? null : this.#records.get(sheet.key) ?? null;
    if (record === null || record.binding !== this.#ports.binding()) return unknown;
    if (record.outcome?.kind === "confirmed") return this.#view(record);
    if (record.checking !== null) return record.checking;
    const asking = this.#askTrace(record, unknown);
    record.checking = asking;
    const done = (): void => {
      if (record.checking === asking) record.checking = null;
    };
    void asking.then(done, done);
    return asking;
  }

  async #askTrace(record: Record, unknown: FirstTapView): Promise<FirstTapView> {
    const membership = await this.#ports.membership(record.workKey).catch(
      (): StoryMembership => ({ kind: "unknown" }),
    );
    if (membership.kind === "account_refused") {
      return Object.freeze({ state: "account_reconnect_required", workKey: record.workKey });
    }
    if (this.#ports.binding() !== record.binding) return this.#accountChanged(record);
    if (membership.kind === "present") {
      return this.#settle(record, {
        kind: "confirmed", provenance: "found", mode: null,
        entry: Object.freeze({ ...membership.entry, chapters: null }),
      });
    }
    if (membership.kind !== "absent") return unknown;
    if (record.running) return this.#view(record);
    return this.#settle(record, { kind: "failed", reason: "unavailable", dispatch: "not_in_library" });
  }

  closed(listener: Listener): void {
    const sheet = this.#sheets.get(listener);
    if (!sheet) return;
    this.#sheets.delete(listener);
    const record = sheet.key === null ? null : this.#records.get(sheet.key);
    if (record) void this.#markIfDue(record);
  }

  pageSaveAdmitted(workKey: string): void {
    const binding = this.#ports.binding();
    for (const record of this.#records.values()) {
      if (record.workKey !== workKey || record.binding !== binding) continue;
      if (record.outcome?.kind === "confirmed") continue;
      record.inDoubt = true;
      record.pageSave = true;
      if (!record.running && record.outcome?.kind === "failed") record.outcome = null;
      void this.#persist(record);
    }
  }

  #storyPage(tapped: FirstTapTapped): StoryPage | null {
    if (!isTapped(tapped)) return null;
    const hostKind = archiveHostKindFromSender({ url: tapped.url });
    if (hostKind === null || isBlockedArchivePath(tapped.url, hostKind)) return null;
    const workKey = workKeyFromArchiveUrl(tapped.url, hostKind);
    return workKey === null
      ? null
      : { tabId: tapped.tabId, workKey, url: tapped.url, hostKind, persist: tapped.private === false };
  }

  #loadStore(): Promise<{ stored: Stored; readable: boolean }> {
    this.#store ??= this.#ports.readStore().then(
      async (value) => {
        const stored = storedFrom(value) ?? emptyStore(this.#ports.randomSalt());
        if (stored.unkept > 0) {
          this.#unplaced(stored, stored.unkeptAt ?? this.#ports.now());
          stored.unkept = 0;
          stored.unkeptAt = null;
          await this.#write(stored);
        }
        return { stored, readable: true };
      },
      () => ({ stored: emptyStore(this.#ports.randomSalt()), readable: false }),
    );
    return this.#store;
  }

  async #recordFor(
    { binding, owner }: Readonly<{ binding: string; owner: string }>,
    page: StoryPage,
  ): Promise<Record> {
    const { stored, readable } = await this.#loadStore();
    const scope = await this.#ports.digest(`${stored.salt}\u0000account\u0000${binding}`);
    const key = await this.#ports.digest(`${stored.salt}\u0000story\u0000${binding}\u0000${page.workKey}`);
    const work = await this.#ports.digest(`${stored.salt}\u0000work\u0000${owner}\u0000${page.workKey}`);

    let changed = false;
    for (const [otherKey, other] of this.#records) {
      if (other.binding === binding) continue;
      if (other.inDoubt && this.#carryDoubt(stored, other)) changed = true;
      if (!other.running) this.#records.delete(otherKey);
    }
    for (const item of stored.records) {
      if (item.s === scope) continue;
      changed = true;
      if (item.inDoubt) this.#carryDoubt(stored, { persist: true, work: item.w });
    }
    if (stored.forgot.some((item) => item !== scope)) {
      changed = true;
      this.#carryDoubt(stored, { persist: false, work: undefined });
    }
    if (changed) {
      stored.records = stored.records.filter((item) => item.s === scope);
      stored.forgot = stored.forgot.filter((item) => item === scope);
      if (readable) await this.#write(stored);
    }

    const priorKnown = page.persist && readable &&
      !stored.forgot.includes(scope) && !this.#unplacedHolds(stored) &&
      !stored.doubts.includes(work);
    const existing = this.#records.get(key);
    if (existing) {
      existing.persist = existing.persist && page.persist;
      existing.priorKnown = existing.priorKnown && priorKnown;
      return existing;
    }
    const kept = page.persist ? stored.records.find((item) => item.k === key) : undefined;
    const record: Record = {
      key, scope, binding, workKey: page.workKey, work, persist: page.persist, unkept: false,
      at: kept?.at ?? this.#ports.now(),
      outcome: kept?.outcome ?? null,
      inDoubt: kept?.inDoubt === true,
      pageSave: false,
      priorKnown,
      running: false,
      deciding: Promise.resolve(),
      checking: null,
      story: null,
      tabs: new Set([page.tabId]),
      marked: new Set(),
    };
    this.#records.set(key, record);
    return record;
  }

  #begin(record: Record, page: StoryPage): void {
    record.outcome = null;
    record.at = this.#ports.now();
    record.pageSave = false;
    record.tabs = new Set([page.tabId]);
    record.marked = new Set();
  }

  #view(record: Record): FirstTapView {
    const outcome = record.outcome;
    if (outcome === null || outcome.kind === "saving") {
      return Object.freeze({
        state: "saving", workKey: record.workKey,
        startedAt: outcome?.kind === "saving" ? outcome.startedAt : record.at,
        story: record.story,
      });
    }
    return outcome.kind === "confirmed"
      ? Object.freeze({
          state: "confirmed", workKey: record.workKey, provenance: outcome.provenance,
          mode: outcome.mode, story: record.story, entry: outcome.entry,
        })
      : Object.freeze({
          state: "failed", workKey: record.workKey, reason: outcome.reason,
          dispatch: outcome.dispatch, story: record.story,
        });
  }

  async #settle(record: Record, answer: Settled): Promise<FirstTapView> {
    if (this.#ports.binding() !== record.binding) return this.#accountChanged(record);
    const before = weight(record.outcome);
    const after = weight(answer);
    if (after > before || (after === before && answer.kind === "failed")) {
      record.outcome = Object.freeze(answer);
      record.at = this.#ports.now();
    }
    if (record.outcome?.kind === "confirmed") {
      record.inDoubt = false;
      record.pageSave = false;
      await this.#doubtSettled(record);
    }
    await this.#persist(record);
    const view = this.#show(record);
    await this.#markIfDue(record);
    return view;
  }

  #show(record: Record): FirstTapView {
    const view = this.#view(record);
    for (const [listener, sheet] of this.#sheets) {
      if (sheet.key !== record.key) continue;
      try { listener(view); } catch { }
    }
    return view;
  }

  async #readForSheet(record: Record, page: StoryPage): Promise<void> {
    if (!(await this.#ports.inject(page.tabId).catch(() => false))) return;
    this.#injected.set(page.tabId, page.workKey);
    const collected = await this.#ports.collect(page.tabId).catch(() => null);
    if (!isRecord(collected) || collected.ok !== true || collected.workKey !== record.workKey) return;
    if (collected.private === true && record.persist) {
      record.persist = false;
      record.priorKnown = false;
    }
    record.story = storyFrom(collected, page.hostKind);
  }

  async #look(record: Record): Promise<FirstTapEntry | null | "account_changed"> {
    const presence = await this.#ports.presence(record.workKey).catch(
      (): StoryPresence => ({ kind: "unknown" }),
    );
    if (this.#ports.binding() !== record.binding) return "account_changed";
    return presence.kind === "found" ? entryFrom(presence.confirmation) : null;
  }

  #accountChanged(record: Record): FirstTapView {
    const view: FirstTapView = Object.freeze({ state: "account_changed", workKey: record.workKey });
    this.#records.delete(record.key);
    for (const [listener, sheet] of this.#sheets) {
      if (sheet.key !== record.key) continue;
      sheet.key = null;
      try { listener(view); } catch { }
    }
    void this.#drop(record);
    return view;
  }

  #write(stored: Stored): Promise<void> {
    this.#writes = this.#writes
      .then(() => this.#ports.writeStore({
        salt: stored.salt, forgot: [...stored.forgot], records: [...stored.records],
        doubts: [...stored.doubts], unkept: stored.unkept, unkeptAt: stored.unkeptAt,
        unplacedAt: stored.unplacedAt,
      }))
      .catch(() => undefined);
    return this.#writes;
  }

  async #doubtSettled(record: Record): Promise<void> {
    const { stored, readable } = await this.#loadStore();
    if (!stored.doubts.includes(record.work)) return;
    stored.doubts = stored.doubts.filter((item) => item !== record.work);
    if (readable) await this.#write(stored);
  }

  async #countUnkept(record: Record): Promise<void> {
    if (record.unkept === record.inDoubt) return;
    const { stored, readable } = await this.#loadStore();
    if (!readable) return;
    record.unkept = record.inDoubt;
    stored.unkept = Math.max(0, stored.unkept + (record.inDoubt ? 1 : -1));
    if (record.inDoubt) stored.unkeptAt = this.#ports.now();
    await this.#write(stored);
  }

  #unplaced(stored: Stored, at: number): void {
    stored.unplacedAt = Math.max(stored.unplacedAt ?? at, at);
  }

  #unplacedHolds(stored: Stored): boolean {
    return stored.unplacedAt !== null &&
      this.#ports.now() - stored.unplacedAt < FIRST_TAP_UNPLACED_DOUBT_TTL_MS;
  }

  async #drop(record: Record): Promise<void> {
    const { stored, readable } = await this.#loadStore();
    let changed = stored.records.some((item) => item.k === record.key);
    stored.records = stored.records.filter((item) => item.k !== record.key);
    if (record.inDoubt && this.#carryDoubt(stored, record)) changed = true;
    if (changed && readable) await this.#write(stored);
  }

  #carryDoubt(stored: Stored, from: { readonly persist: boolean; readonly work: string | undefined }): boolean {
    if (from.persist && from.work !== undefined) {
      if (stored.doubts.includes(from.work)) return false;
      stored.doubts.push(from.work);
      if (stored.doubts.length <= FIRST_TAP_RECORD_LIMIT) return true;
      stored.doubts = stored.doubts.slice(-FIRST_TAP_RECORD_LIMIT);
    }
    this.#unplaced(stored, this.#ports.now());
    return true;
  }

  async #persist(record: Record): Promise<void> {
    if (!record.persist) return this.#countUnkept(record);
    const { stored, readable } = await this.#loadStore();
    if (!readable) return;
    const now = this.#ports.now();
    const outcome = record.outcome === null || record.outcome.kind === "saving" ? null : record.outcome;
    let records = stored.records.filter((item) => item.k !== record.key);
    if (outcome !== null || record.inDoubt) {
      records.push({
        k: record.key, s: record.scope, at: record.at, inDoubt: record.inDoubt, outcome,
        ...(record.inDoubt ? { w: record.work } : {}),
      });
    }
    records = records.filter((item) =>
      item.inDoubt || (now - item.at >= 0 && now - item.at < FIRST_TAP_RECORD_TTL_MS));
    while (records.length > FIRST_TAP_RECORD_LIMIT) {
      const settled = records.findIndex((item) => !item.inDoubt);
      const [dropped] = records.splice(settled === -1 ? 0 : settled, 1);
      if (dropped?.inDoubt && !stored.forgot.includes(dropped.s)) stored.forgot.push(dropped.s);
    }
    stored.records = records;
    await this.#write(stored);
  }

  async #run(record: Record, page: StoryPage, grantAtStart: boolean | null): Promise<void> {
    const earlierInDoubt = record.inDoubt;
    const fail = async (
      reason: FirstTapFailure,
      dispatch: "never_sent" | "refused" | "sent_unconfirmed",
    ): Promise<void> => {
      record.running = false;
      record.inDoubt = earlierInDoubt || record.pageSave || dispatch === "sent_unconfirmed";
      if (record.pageSave) {
        const found = await this.#look(record);
        if (found === "account_changed") { this.#accountChanged(record); return; }
        if (found !== null) {
          await this.#settle(record, { kind: "confirmed", provenance: "found", mode: null, entry: found });
          return;
        }
      }
      await this.#settle(record, { kind: "failed", reason, dispatch });
    };
    try {
      if (!(await this.#ports.inject(page.tabId).catch(() => false))) {
        return await fail("page_unreachable", "never_sent");
      }
      this.#injected.set(page.tabId, page.workKey);
      const collected = await this.#ports.collect(page.tabId).catch(() => null);
      if (!isRecord(collected)) return await fail("page_unreachable", "never_sent");
      record.story = storyFrom(collected, page.hostKind);
      if (collected.ok !== true) {
        return await fail(
          collected.error === "story_unavailable" ? "story_unavailable" : "page_unreachable",
          "never_sent",
        );
      }
      if (collected.workKey !== record.workKey) return await fail("page_unreachable", "never_sent");
      if (record.story.title !== null && record.outcome?.kind === "saving") this.#show(record);
      if (collected.private === true && record.persist) {
        record.persist = false;
        record.priorKnown = false;
      }
      const command = storyTrackCommandFromMessage(
        {
          type: "TRACE_CONNECT_AND_SAVE",
          workKey: record.workKey,
          payload: collected.payload,
          ...(typeof collected.ffnAuthorId === "string" ? { ffnAuthorId: collected.ffnAuthorId } : {}),
        },
        { tab: { url: page.url }, url: page.url, frameId: 0 },
      );
      if (command === null || command.workKey !== record.workKey) {
        return await fail("page_unreachable", "never_sent");
      }
      if (this.#ports.binding() !== record.binding) {
        record.running = false;
        this.#accountChanged(record);
        return;
      }

      const mode = storySaveModeAtAdmission({
        injectedForFirstTap: true,
        grantComplete: grantAtStart,
        registered: null,
      });
      const { result, dispatch } = await this.#ports.save(
        mode === null ? command : { ...command, mode },
        {
          beforeWrite: async () => {
            record.inDoubt = true;
            await this.#persist(record);
          },
        },
        page.tabId,
      );
      if (result.kind === "confirmed") {
        record.running = false;
        const provenance: FirstTapProvenance = result.source === "mutation"
          ? "saved_now"
          : result.source === "preflight" && record.priorKnown && !earlierInDoubt && !record.pageSave
            ? "already"
            : "found";
        await this.#settle(record, {
          kind: "confirmed", provenance, mode, entry: entryFrom(result.confirmation),
        });
        return;
      }
      const reason: FirstTapFailure =
        result.reason === "free_limit_reached" || result.reason === "rate_limited"
          ? result.reason
          : result.reason === "not_authenticated" || result.reason === "auth_expired"
            ? "not_authenticated"
            : "unavailable";
      await fail(reason, dispatch === "confirmed" ? "sent_unconfirmed" : dispatch);
    } catch {
      await fail("unavailable", "sent_unconfirmed").catch(() => undefined);
    }
  }

  async #markIfDue(record: Record): Promise<void> {
    if (record.outcome?.kind !== "confirmed" || this.#ports.binding() !== record.binding) return;
    for (const tabId of record.tabs) {
      if (record.marked.has(tabId)) continue;
      if ([...this.#sheets.values()].some((sheet) => sheet.tabId === tabId)) continue;
      record.marked.add(tabId);
      await this.#ports.mark(tabId, record.workKey).catch(() => undefined);
    }
  }
}
