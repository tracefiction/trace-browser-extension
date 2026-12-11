import { REQUEST_TIMEOUT_MS, type HistoryTurn } from "./ao3-history-import.mjs";
import { ao3TabSender } from "./ao3-history-import-runtime.mjs";
import type { RuntimePort } from "./browser-platform.mjs";
import { retryAfterMs } from "./ao3-history-page.mjs";
import {
  BUSY_FIRST_MS,
  KeepACopy,
  greetedUser,
  MAX_FILE_BYTES,
  MAX_HTML_BYTES,
  MAX_PAGE_CHARS,
  REFUSAL_MS,
  isBusyStatus,
  type AO3Wait,
  type CopyFormat,
  type Fetched,
  type KeepState,
  type Pace,
  type SaveState,
  type Settings,
  type StopCode,
  type SubscriptionsRead,
  type WantedWork,
} from "./keep-a-copy.mjs";
import { IndexedDbKeepStore } from "./keep-a-copy-store.mjs";
import { ao3HeaderInTab, keepCopyFetchInTab, keepCopyPartInTab, keepCopyReleaseInTab, signedInInTab, type TabAnswer } from "./keep-a-copy-tab.mjs";

export const KEEP_COPY_PROTOCOL_VERSION = 2;

export const KEEP_COPY_NATIVE = {
  queue: "KEEP_COPY_QUEUE_GET",
  begin: "KEEP_COPY_BEGIN",
  part: "KEEP_COPY_PART",
  end: "KEEP_COPY_END",
  abort: "KEEP_COPY_ABORT",
  skipped: "KEEP_COPY_SKIPPED",
  lock: "KEEP_COPY_AO3_LOCK",
  unlock: "KEEP_COPY_AO3_UNLOCK",
  signedIn: "KEEP_COPY_SIGNED_IN",
  /** Whether the app says Safari may read the reader's AO3 work subscriptions. */
  subscriptions: "KEEP_COPY_AO3_SUBSCRIPTIONS",
  /** A whole read of them, in parts. */
  subscriptionsRead: "KEEP_COPY_AO3_SUBSCRIPTIONS_READ",
} as const;
const SUBSCRIPTIONS_PAGE = /^https:\/\/archiveofourown\.org\/users\/[^/?#]+\/subscriptions(?:[?#]|$)/;
/** The most work ids in one part of a subscriptions read. */
export const SUBSCRIPTION_PART_WORKS = 20_000;
export const PART_BYTES = 256 * 1_024;
export const MAX_QUEUE_WORKS = 100;
export const NATIVE_TIMEOUT_MS = 5_000;
export const MAX_TRANSFER_FAILURES = 3;
export const QUEUE_EVERY_MS = 5 * 60_000;
export const SUBSCRIPTIONS_ASK_EVERY_MS = 30_000;
export const TRANSFER_KEY = "nativeTransferV1";
export const SIGNED_IN_KEY = "nativeSignedInV1";
export const SIGNED_IN_EVERY_MS = 60 * 60_000;
const FILE_TIMEOUT_MS = 120_000;
const SETTLE_WAIT_MS = 20_000;

export const NATIVE_DEFAULTS: Settings = {
  enabled: false,
  triggers: { bookmark: false, later: false, subscribe: false, kudos: false, open: false },
  weeklyCheck: false,
  format: "epub",
  locked: false,
};

const ID_PATTERN = /^[1-9][0-9]{0,19}$/;
const UPDATED_AT_PATTERN = /^[0-9]{1,12}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const disabledAnswer = (answer: unknown) => isRecord(answer) && answer.ok === false && answer.error === "disabled";

export interface QueueAnswer {
  readonly enabled: boolean;
  readonly format: "epub";
  readonly locked: boolean;
  readonly offered: readonly CopyFormat[] | null;
  readonly works: readonly (WantedWork & { readonly reason: "locked" | "refused" })[];
  readonly stopped: { readonly code: StopCode; readonly until: number } | null;
}

const STOP_CODES: readonly StopCode[] = ["challenge", "forbidden", "wrong_host", "unreadable", "slow_down", "save_failed", "format_off"];
const OFFERED_FORMATS: readonly CopyFormat[] = ["epub", "azw3", "mobi", "pdf", "html"];

export function readQueueAnswer(answer: unknown): QueueAnswer | null {
  if (!isRecord(answer) || answer.ok !== true || typeof answer.enabled !== "boolean") return null;
  if (answer.format !== undefined && answer.format !== "epub") return null;
  const raw = answer.works ?? [];
  if (!Array.isArray(raw) || raw.length > MAX_QUEUE_WORKS) return null;
  const works: (WantedWork & { reason: "locked" | "refused" })[] = [];
  for (const item of raw) {
    if (!isRecord(item) || typeof item.workId !== "string" || !ID_PATTERN.test(item.workId)) return null;
    if (item.reason !== "locked" && item.reason !== "refused") return null;
    const have = item.have ?? null;
    if (have !== null && (typeof have !== "string" || !UPDATED_AT_PATTERN.test(have))) return null;
    const pace = item.pace ?? "check";
    if (pace !== "reader" && pace !== "check") return null;
    works.push({ workId: item.workId, have, pace: pace as Pace, reason: item.reason });
  }
  const until = answer.stoppedUntil ?? null;
  if (until !== null && (typeof until !== "number" || !Number.isSafeInteger(until) || until < 0)) return null;
  const locked = answer.locked ?? false;
  if (typeof locked !== "boolean") return null;
  const offered = answer.offered ?? null;
  if (offered !== null && (!Array.isArray(offered) || offered.length > OFFERED_FORMATS.length || !offered.every((format) => OFFERED_FORMATS.includes(format)))) return null;
  const code = STOP_CODES.includes(answer.stopReason as StopCode) ? answer.stopReason as StopCode : "forbidden";
  return {
    enabled: answer.enabled, format: "epub", works: answer.enabled ? works : [],
    stopped: until === null ? null : { code, until },
    locked, offered: offered === null ? null : [...new Set(offered as CopyFormat[])],
  };
}

export interface TransferRecord {
  readonly transferId: string;
  readonly downloadId: number;
  readonly workId: string;
  readonly updatedAt: string;
  readonly format: CopyFormat;
  readonly fileName: string;
  readonly byteLength: number;
  readonly sha256: string;
  readonly handle: string;
  nextIndex: number;
  failures: number;
  progressAt: number;
  state: "open" | "saved" | "failed";
}

export const partCount = (byteLength: number) => Math.max(1, Math.ceil(byteLength / PART_BYTES));
const tabOf = (handle: string) => Number(/^keep-copy:([0-9]{1,15}):/.exec(handle)?.[1] ?? NaN);

export function ackedIndex(answer: unknown, transferId: string, parts: number): number | null {
  if (!isRecord(answer) || answer.ok !== true || answer.transferId !== transferId) return null;
  const next = answer.nextIndex;
  return typeof next === "number" && Number.isSafeInteger(next) && next >= 0 && next <= parts ? next : null;
}

export interface NativePort {
  send(message: Readonly<Record<string, unknown>>): Promise<unknown>;
}

export interface ReaderTab {
  readonly id: number;
  readonly windowId: number | null;
  readonly incognito: boolean;
  readonly workId: string | null;
}

const samePlace = (a: ReaderTab, b: ReaderTab) => a.id === b.id && a.windowId === b.windowId && a.incognito === b.incognito;

export const HANDOVER_MS = 6_000;
const SILENT_MAX = 3;
const HISTORY_TURN_SECONDS = Math.ceil((REQUEST_TIMEOUT_MS + 5_000) / 1_000) + 5;

export interface Ao3Turn {
  readonly answer: unknown;
  readonly token: number | null;
}

type TurnWait = AO3Wait | Parameters<HistoryTurn["give"]>[0];

export class Ao3Turns {
  #held: { readonly token: number; readonly who: string; readonly lease: number | null; readonly until: number } | null = null;
  #handed: { readonly by: string; readonly until: number } | null = null;
  #tokens = 0;
  #heard = false;
  #silent = 0;

  constructor(private readonly native: NativePort, private readonly clock: { now(): number }) {}

  async take(who: string, seconds: number): Promise<Ao3Turn> {
    const now = this.clock.now();
    const held = this.#held !== null && this.#held.who !== who && this.#held.until > now ? this.#held.until : null;
    const handed = this.#handed !== null && this.#handed.by !== who && this.#handed.until > now ? this.#handed.until : null;
    if (held !== null || handed !== null) return { answer: { ok: true, granted: false, until: held ?? handed }, token: null };
    const mine = { token: ++this.#tokens, who, lease: null, until: now + seconds * 1_000 };
    this.#held = mine;
    const answer = await this.native.send({ type: KEEP_COPY_NATIVE.lock, protocolVersion: KEEP_COPY_PROTOCOL_VERSION, seconds }).catch(() => null);
    if (isRecord(answer)) {
      this.#heard = true;
      this.#silent = 0;
    } else if (answer === null) {
      this.#silent += 1;
    }
    const granted = isRecord(answer) && answer.ok === true && answer.granted === true;
    if (this.#held !== mine) return { answer, token: null };
    if (!granted) {
      this.#held = null;
      return { answer, token: null };
    }
    this.#held = { ...mine, lease: typeof answer.lease === "number" && Number.isSafeInteger(answer.lease) ? answer.lease : null };
    return { answer, token: mine.token };
  }

  waitFor(turn: Ao3Turn): number | null {
    if (turn.token !== null) return null;
    const { answer } = turn;
    if (isRecord(answer) && answer.ok === true && answer.granted === false && typeof answer.until === "number") return answer.until;
    return answer === null && this.#heard && this.#silent < SILENT_MAX ? this.clock.now() + HANDOVER_MS : null;
  }

  release(token: number | null, wait: TurnWait): void {
    const held = this.#held;
    if (token === null || held === null || held.token !== token) return;
    this.#held = null;
    this.#handed = { by: held.who, until: this.clock.now() + HANDOVER_MS };
    void this.native.send({
      type: KEEP_COPY_NATIVE.unlock, protocolVersion: KEEP_COPY_PROTOCOL_VERSION,
      ...(held.lease === null ? {} : { lease: held.lease }),
      ...(wait === null ? {} : wait.code === "slow_down" ? { slowedUntil: wait.until } : { stoppedUntil: wait.until, stopReason: wait.code }),
    }).catch(() => undefined);
  }
}

export const AO3_TURN_MESSAGE = "TRACE_AO3_TURN";
const SUMMARY_TURN_SECONDS = 15;

export async function answerAo3Turn(turns: Ao3Turns, message: Record<string, unknown>, now: number, tabId: number): Promise<unknown> {
  if (message.action === "take") {
    const turn = await turns.take(`summary:${tabId}`, SUMMARY_TURN_SECONDS);
    if (turn.token !== null) return { ok: true, wait: 0, turn: true, token: turn.token };
    const until = turns.waitFor(turn);
    return until === null ? { ok: true, wait: 0, turn: false } : { ok: true, wait: Math.max(1_000, until - now) };
  }
  if (message.action !== "give") return null;
  const status = typeof message.status === "number" ? message.status : 0;
  const asked = retryAfterMs(typeof message.retryAfter === "string" ? message.retryAfter : null, now) ?? 0;
  turns.release(typeof message.token === "number" ? message.token : null, typeof message.cfMitigated === "string" && message.cfMitigated.toLowerCase() === "challenge"
    ? { code: "challenge", until: now + Math.max(REFUSAL_MS, asked) }
    : status === 403 || status === 418 ? { code: "forbidden", until: now + Math.max(REFUSAL_MS, asked) }
    : isBusyStatus(status) ? { code: "slow_down", until: now + Math.max(BUSY_FIRST_MS, asked) }
    : null);
  return { ok: true };
}

export function installAo3TurnMessages(runtime: RuntimePort, turns: Ao3Turns): void {
  runtime.onMessage.addListener((message, sender, sendResponse) => {
    const tabId = ao3TabSender(sender, runtime.id);
    if (!isRecord(message) || message.type !== AO3_TURN_MESSAGE || tabId === null) return false;
    void answerAo3Turn(turns, message, Date.now(), tabId).then(sendResponse, () => sendResponse(null));
    return true;
  });
}

export function historyTurn(turns: Ao3Turns): HistoryTurn {
  let token: number | null = null;
  return {
    take: async () => {
      const turn = await turns.take("history", HISTORY_TURN_SECONDS);
      token = turn.token;
      return turns.waitFor(turn);
    },
    give: (wait) => {
      turns.release(token, wait);
      token = null;
    },
  };
}

export interface TabPort {
  find(): Promise<ReaderTab | null>;
  run<T>(tabId: number, func: (...args: never[]) => unknown, args: readonly unknown[], timeoutMs: number): Promise<T | null | undefined>;
}

export interface NativeStore {
  read(scope: string): Promise<unknown>;
  write(state: KeepState, changed: ReadonlySet<string>, scope: string): Promise<void>;
  getMeta(key: string): Promise<unknown>;
  setMeta(key: string, value: unknown): Promise<void>;
}

export interface NativeHandoffDeps {
  readonly native: NativePort;
  readonly tabs: TabPort;
  readonly store: NativeStore;
  readonly clock: { now(): number };
  readonly random: () => number;
  newId(): string;
  sleep(ms: number): Promise<void>;
  readonly turns?: Ao3Turns;
}

function fromTab(answer: TabAnswer | null | undefined): Fetched {
  if (answer === undefined) return { kind: "failed", code: "busy" };
  if (!isRecord(answer)) return { kind: "failed", code: "lost" };
  if (answer.kind !== "response") return answer;
  const { head, sha256: _sha256, ...rest } = answer;
  return { ...rest, ...(head ? { bytes: Uint8Array.from(head) } : {}) };
}

const savedAnswer = (answer: unknown, transferId: string) =>
  isRecord(answer) && answer.ok === true && answer.transferId === transferId && answer.saved === true;

export class NativeCopyHandoff {
  readonly engine: KeepACopy;
  readonly #files = new Map<string, { size: number; sha256: string }>();
  readonly #ended = new Set<string>();
  #pumping: Promise<void> | null = null;
  #lastQueueAt = -Infinity;
  #lastSubscriptionsAt = -Infinity;
  #leaseUnsupported = false;
  #stepTab: ReaderTab | null = null;
  readonly #turns: Ao3Turns;
  #turn: number | null = null;
  #signedInLook: Promise<void> | null = null;
  #handingOver: Promise<boolean> | null = null;

  constructor(private readonly deps: NativeHandoffDeps) {
    this.#turns = deps.turns ?? new Ao3Turns(deps.native, deps.clock);
    const leased = async (timeoutMs: number, request: () => Promise<Fetched>): Promise<Fetched> => {
      const turn = await this.#turns.take("keep", Math.ceil(timeoutMs / 1_000) + 5);
      const lease = turn.answer;
      if (disabledAnswer(lease)) void this.#disable();
      if (isRecord(lease) && (lease.error === "unknown_message_type" || lease.error === "unsupported")) {
        if (!this.#leaseUnsupported) console.warn("Keep a Copy is off in Safari: this Trace app version can't share AO3 access.");
        this.#leaseUnsupported = true;
        void this.#disable();
      }
      if (turn.token === null) return { kind: "failed", code: "busy" };
      this.#turn = turn.token;
      try {
        return await request();
      } catch (error) {
        this.#hand(null);
        throw error;
      }
    };
    this.engine = new KeepACopy({
      clock: deps.clock,
      random: deps.random,
      read: (scope) => deps.store.read(scope),
      write: (state, changed, scope) => deps.store.write(state, changed, scope),
      ownerLists: true,
      fetchPage: async (url, credentials) => {
        const tab = await deps.tabs.find();
        this.#stepTab = tab;
        if (tab === null) return { kind: "failed", code: "busy" };
        // The reader's subscriptions are read in their own tab, never a private one, which may be someone else's AO3.
        if (tab.incognito && SUBSCRIPTIONS_PAGE.test(url)) return { kind: "failed", code: "busy" };
        return leased(REQUEST_TIMEOUT_MS + 5_000, async () =>
          fromTab(await deps.tabs.run<TabAnswer>(tab.id, keepCopyFetchInTab, [url, "text", REQUEST_TIMEOUT_MS, MAX_PAGE_CHARS * 2, "", credentials], REQUEST_TIMEOUT_MS + 5_000)));
      },
      fetchFile: async (url, credentials) => {
        const tab = await deps.tabs.find();
        if (tab === null) return { kind: "failed", code: "busy" };
        if (credentials === "include" && (this.#stepTab === null || !samePlace(this.#stepTab, tab))) return { kind: "failed", code: "lost" };
        const handle = `keep-copy:${tab.id}:${deps.newId()}`;
        return leased(FILE_TIMEOUT_MS + 5_000, async () => {
          const answer = await deps.tabs.run<TabAnswer>(tab.id, keepCopyFetchInTab, [url, "file", FILE_TIMEOUT_MS, MAX_FILE_BYTES, handle, credentials], FILE_TIMEOUT_MS + 5_000);
          if (answer?.kind === "response" && answer.handle === handle && typeof answer.sha256 === "string" && /^[0-9a-f]{64}$/.test(answer.sha256) && typeof answer.size === "number") {
            this.#files.set(handle, { size: answer.size, sha256: answer.sha256 });
          }
          return fromTab(answer);
        });
      },
      save: (request) => this.#begin(request),
      settle: (downloadId) => this.#settle(downloadId),
      release: (handle) => {
        this.#files.delete(handle);
        const tabId = tabOf(handle);
        if (Number.isSafeInteger(tabId)) void deps.tabs.run(tabId, keepCopyReleaseInTab, [handle], 5_000).catch(() => undefined);
      },
      cancel: async (downloadId) => {
        const record = await this.#record();
        if (record?.downloadId === downloadId && record.state === "open") await this.#fail(record, "gave_up");
      },
      remove: async () => undefined,
      skipped: (workId, code) => void deps.native.send({ type: KEEP_COPY_NATIVE.skipped, protocolVersion: KEEP_COPY_PROTOCOL_VERSION, workId, code }).catch(() => undefined),
      answered: (wait) => this.#hand(wait),
      // A whole read goes to the app at once.
      subscriptionsRead: () => void this.#handOverSubscriptions().catch(() => undefined),
    }, NATIVE_DEFAULTS);
  }

  #hand(wait: AO3Wait | null): void {
    this.#turns.release(this.#turn, wait);
    this.#turn = null;
  }

  noteSignedIn(): Promise<void> {
    this.#signedInLook ??= this.#lookSignedIn().finally(() => { this.#signedInLook = null; });
    return this.#signedInLook;
  }

  async #lookSignedIn(): Promise<void> {
    const tab = await this.deps.tabs.find().catch(() => null);
    if (!tab || tab.incognito) return;
    const signedIn = await this.deps.tabs.run<boolean | null>(tab.id, signedInInTab, [], NATIVE_TIMEOUT_MS).catch(() => null);
    if (typeof signedIn !== "boolean") return;
    const told = await this.deps.store.getMeta(SIGNED_IN_KEY).catch(() => null);
    const at = this.deps.clock.now();
    if (isRecord(told) && told.signedIn === signedIn && typeof told.at === "number" && at - told.at <= SIGNED_IN_EVERY_MS && at >= told.at) return;
    const answer = await this.deps.native
      .send({ type: KEEP_COPY_NATIVE.signedIn, protocolVersion: KEEP_COPY_PROTOCOL_VERSION, signedIn, at })
      .catch(() => null);
    if (isRecord(answer) && answer.ok === true) await this.deps.store.setMeta(SIGNED_IN_KEY, { signedIn, at }).catch(() => undefined);
  }

  /**
   * "Also copy stories I subscribe to on AO3": read only while the app says the reader
   * said yes. A whole read waiting is handed over; otherwise one is started
   * when due (a day after the last, an hour after one cut short), as the
   * reader signed in to AO3 in the open tab.
   */
  async askSubscriptions(): Promise<void> {
    this.#lastSubscriptionsAt = this.deps.clock.now();
    const answer = await this.#send({ type: KEEP_COPY_NATIVE.subscriptions });
    // An app without the AO3 subscriptions message says nothing: nothing is read.
    if (!isRecord(answer) || answer.ok !== true || typeof answer.read !== "boolean") return;
    if (!answer.read) return this.engine.stopSubscriptions();
    if (await this.#handOverSubscriptions()) return;
    const tab = await this.deps.tabs.find().catch(() => null);
    if (tab && !tab.incognito) {
      const header = await this.deps.tabs.run<string | null>(tab.id, ao3HeaderInTab, [], NATIVE_TIMEOUT_MS).catch(() => null);
      const user = typeof header === "string" ? greetedUser(header) : undefined;
      if (user) await this.engine.noteUser(user);
    }
    await this.engine.readSubscriptions();
  }

  /** An AO3 page opened: asks now, so turning reading on in Trace doesn't wait for the next queue. */
  async askSubscriptionsSoon(): Promise<void> {
    if (this.deps.clock.now() - this.#lastSubscriptionsAt < SUBSCRIPTIONS_ASK_EVERY_MS) return;
    if (!(await this.engine.view()).settings.enabled) return;
    const tab = await this.deps.tabs.find().catch(() => null);
    if (tab === null || tab.incognito) return;
    await this.askSubscriptions();
  }

  /**
   * Before each step of a read under way: the app still says yes. A no, or
   * no answer, ends the read at once, not with the next queue.
   */
  async stillReading(): Promise<void> {
    const run = (await this.engine.view()).run;
    if (run?.purpose !== "subscriptions" || run.status !== "running") return;
    const answer = await this.#send({ type: KEEP_COPY_NATIVE.subscriptions });
    if (!isRecord(answer) || answer.ok !== true || answer.read !== true) await this.engine.stopSubscriptions();
  }

  /** Hands the app the whole read waiting, if any; true if there was one. */
  #handOverSubscriptions(): Promise<boolean> {
    this.#handingOver ??= this.#handOver().finally(() => { this.#handingOver = null; });
    return this.#handingOver;
  }

  async #handOver(): Promise<boolean> {
    const read = await this.engine.subscriptionsRead();
    if (read === null) return false;
    const answer = await this.#sendRead(read);
    if (answer === "off") await this.engine.stopSubscriptions();
    else if (answer !== "later") await this.engine.subscriptionsSent(read.readAt);
    return true;
  }

  /** "later": no answer, or a part lost on the way; it is sent again from the first part. */
  async #sendRead(read: SubscriptionsRead): Promise<"saved" | "off" | "refused" | "later"> {
    const parts = Math.max(1, Math.ceil(read.workIds.length / SUBSCRIPTION_PART_WORKS));
    const readAt = new Date(read.readAt).toISOString();
    for (let part = 0; part < parts; part += 1) {
      const workIds = read.workIds.slice(part * SUBSCRIPTION_PART_WORKS, (part + 1) * SUBSCRIPTION_PART_WORKS);
      const answer = await this.#send({ type: KEEP_COPY_NATIVE.subscriptionsRead, readAt, part, parts, workIds });
      if (!isRecord(answer)) return "later";
      if (answer.ok !== true) {
        if (answer.error === "off") return "off";
        return answer.error === "invalid_request" ? "refused" : "later";
      }
      if (answer.saved === true) return part + 1 === parts ? "saved" : "later";
      if (answer.nextPart !== part + 1) return "later";
    }
    return "later";
  }

  async askQueue(force = false): Promise<boolean> {
    const now = this.deps.clock.now();
    if (!force && now - this.#lastQueueAt < QUEUE_EVERY_MS) return (await this.engine.view()).waiting > 0;
    this.#lastQueueAt = now;
    const view = await this.engine.view();
    const answer = readQueueAnswer(await this.deps.native.send({
      type: KEEP_COPY_NATIVE.queue,
      protocolVersion: KEEP_COPY_PROTOCOL_VERSION,
      waiting: view.waiting,
      stopped: view.stopped?.fromAO3 ? { code: view.stopped.code, until: view.stopped.until } : null,
    }).catch(() => null));
    if (answer === null) return view.waiting > 0;
    const open = await this.deps.tabs.find().catch(() => null);
    await this.engine.updateSettings({ enabled: answer.enabled, format: answer.format, locked: answer.locked });
    if (answer.offered) await this.engine.noteOffered(answer.offered);
    if (answer.stopped) await this.engine.holdUntil(answer.stopped.until, answer.stopped.code);
    await this.engine.want(answer.works.map((work) => ({
      ...work, pace: work.pace === "reader" && open?.workId === work.workId ? "reader" : "check", locked: work.reason === "locked",
    })));
    if (answer.enabled) await this.askSubscriptions().catch(() => undefined);
    else await this.engine.stopSubscriptions();
    return answer.works.length > 0;
  }

  async #record(): Promise<TransferRecord | null> {
    const stored = await this.deps.store.getMeta(TRANSFER_KEY).catch(() => null);
    return isRecord(stored) && typeof stored.transferId === "string" ? stored as unknown as TransferRecord : null;
  }

  #write(record: TransferRecord): Promise<void> {
    return this.deps.store.setMeta(TRANSFER_KEY, { ...record });
  }

  async #open(record: TransferRecord): Promise<boolean> {
    if (this.#ended.has(record.transferId)) return false;
    const stored = await this.#record();
    return stored?.transferId === record.transferId && stored.state === "open" && !this.#ended.has(record.transferId);
  }

  async #progress(record: TransferRecord): Promise<boolean> {
    if (!(await this.#open(record))) return false;
    await this.#write(record);
    return true;
  }

  #send(message: Record<string, unknown>): Promise<unknown> {
    return this.deps.native.send({ ...message, protocolVersion: KEEP_COPY_PROTOCOL_VERSION }).catch(() => null);
  }

  async #fail(record: TransferRecord, reason: string): Promise<void> {
    this.#ended.add(record.transferId);
    record.state = "failed";
    await this.#write(record);
    await this.#send({ type: KEEP_COPY_NATIVE.abort, transferId: record.transferId, reason });
  }

  async #saved(record: TransferRecord): Promise<void> {
    if (!(await this.#open(record))) return;
    record.state = "saved";
    await this.#write(record);
  }

  async #disable(): Promise<void> {
    await this.engine.updateSettings({ enabled: false });
    await this.engine.want([]);
  }

  async #missed(record: TransferRecord, answer: unknown): Promise<void> {
    if (disabledAnswer(answer)) void this.#disable();
    if (!(await this.#open(record))) return;
    if (isRecord(answer) && answer.ok === false) return this.#fail(record, typeof answer.error === "string" ? answer.error.slice(0, 40) : "refused");
    record.failures += 1;
    if (record.failures >= MAX_TRANSFER_FAILURES) return this.#fail(record, "no_answer");
    await this.#write(record);
  }

  async #begin(request: { workId: string; updatedAt: string; filename: string; format: CopyFormat; handle: string }): Promise<number> {
    const file = this.#files.get(request.handle);
    if (!file || file.size <= 0 || file.size > (request.format === "html" ? MAX_HTML_BYTES : MAX_FILE_BYTES)) throw new Error("file_unknown");
    if (request.format !== "epub" && request.format !== "html") throw new Error("format_unknown");
    const old = await this.#record();
    if (old?.state === "open") await this.#fail(old, "replaced");
    const transferId = this.deps.newId();
    if (!UUID_PATTERN.test(transferId)) throw new Error("bad_id");
    const now = this.deps.clock.now();
    const record: TransferRecord = {
      transferId, downloadId: now, workId: request.workId, updatedAt: request.updatedAt, format: request.format,
      fileName: request.filename, byteLength: file.size, sha256: file.sha256, handle: request.handle, nextIndex: 0, failures: 0,
      progressAt: now, state: "open",
    };
    await this.#write(record);
    void this.#pump(record);
    return record.downloadId;
  }

  #pump(record: TransferRecord): Promise<void> {
    this.#pumping ??= this.#sendParts(record).catch(() => undefined).finally(() => {
      this.#pumping = null;
    });
    return this.#pumping;
  }

  async #sendParts(record: TransferRecord): Promise<void> {
    const parts = partCount(record.byteLength);
    const { transferId } = record;
    const begin = await this.#send({
      type: KEEP_COPY_NATIVE.begin, transferId, workId: record.workId, updatedAt: record.updatedAt, format: record.format,
      byteLength: record.byteLength, sha256: record.sha256, fileName: record.fileName, partBytes: PART_BYTES, partCount: parts,
    });
    if (savedAnswer(begin, transferId)) return this.#saved(record);
    let next = ackedIndex(begin, transferId, parts);
    if (next === null) return this.#missed(record, begin);
    record.progressAt = this.deps.clock.now();
    if (!(await this.#progress(record))) return;
    const tabId = tabOf(record.handle);
    while (next < parts) {
      if (!(await this.#open(record))) return;
      const base64 = Number.isSafeInteger(tabId)
        ? await this.deps.tabs.run<string | null>(tabId, keepCopyPartInTab, [record.handle, next, PART_BYTES], REQUEST_TIMEOUT_MS)
        : null;
      if (typeof base64 !== "string") return (await this.#open(record)) ? this.#fail(record, "file_gone") : undefined;
      const ack = await this.#send({ type: KEEP_COPY_NATIVE.part, transferId, index: next, base64 });
      if (savedAnswer(ack, transferId)) return this.#saved(record);
      const after = ackedIndex(ack, transferId, parts);
      if (after === null) return this.#missed(record, ack);
      if (after > record.nextIndex) record.progressAt = this.deps.clock.now();
      next = after;
      record.nextIndex = next;
      record.failures = 0;
      if (!(await this.#progress(record))) return;
    }
    if (!(await this.#open(record))) return;
    const end = await this.#send({ type: KEEP_COPY_NATIVE.end, transferId });
    if (!savedAnswer(end, transferId)) return this.#missed(record, end);
    await this.#saved(record);
  }

  async #settle(downloadId: number): Promise<SaveState> {
    let record = await this.#record();
    if (!record || record.downloadId !== downloadId) return { state: "interrupted", filename: null };
    if (record.state === "open") {
      const pumping = this.#pump(record);
      await Promise.race([pumping, this.deps.sleep(SETTLE_WAIT_MS)]);
      record = await this.#record();
    }
    if (record?.state === "saved") return { state: "complete", filename: record.fileName };
    return record?.state === "open"
      ? { state: "in_progress", filename: null, progressAt: record.progressAt }
      : { state: "interrupted", filename: null };
  }
}

interface SafariTab {
  readonly id?: number;
  readonly url?: string;
  readonly windowId?: number;
  readonly incognito?: boolean;
  readonly active?: boolean;
  readonly lastAccessed?: number;
  readonly discarded?: boolean;
}

export interface NativeKeepEnvironment {
  readonly tabs: Record<string, unknown> & {
    onUpdated?: { addListener(listener: (tabId: number, change: { status?: string; url?: string }, tab: SafariTab) => void): void };
    onActivated?: { addListener(listener: () => void): void };
  };
  readonly scripting: { executeScript(details: Record<string, unknown>): Promise<unknown> };
  readonly alarms: {
    create(name: string, info: { periodInMinutes: number }): void;
    get?(name: string): Promise<unknown>;
    clear?(name: string): unknown;
    onAlarm: { addListener(listener: (alarm: { name: string }) => void): void };
  };
  readonly indexedDB: IDBFactory;
  sendNative(message: Readonly<Record<string, unknown>>, timeoutMs: number): Promise<unknown>;
  newId(): string;
  readonly turns?: Ao3Turns;
  readonly clock?: { now(): number };
}

const NATIVE_ALARM = "trace-keep-a-copy-native";
const TIMER_MAX_MS = 25_000;
const isAo3 = (url: string | undefined) => typeof url === "string" && /^https:\/\/archiveofourown\.org\//.test(url);

export function readerTab(tabs: readonly SafariTab[]): ReaderTab | null {
  const open = tabs.filter((tab) => typeof tab.id === "number" && isAo3(tab.url) && !tab.discarded);
  open.sort((a, b) => Number(b.active === true) - Number(a.active === true) || (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
  const tab = open[0];
  if (!tab || typeof tab.id !== "number") return null;
  return {
    id: tab.id,
    windowId: typeof tab.windowId === "number" ? tab.windowId : null,
    incognito: tab.incognito === true,
    workId: /^https:\/\/archiveofourown\.org\/(?:collections\/[^/]+\/)?works\/([1-9][0-9]{0,19})(?:[/?#]|$)/.exec(tab.url ?? "")?.[1] ?? null,
  };
}

const call = <T,>(target: Record<string, unknown>, method: string, args: readonly unknown[]): Promise<T> =>
  Promise.resolve().then(() => (target[method] as (...args: unknown[]) => T | Promise<T>)(...args));

const PROBE_TIMEOUT_MS = 5_000;

export function tabRunner(scripting: NativeKeepEnvironment["scripting"]): TabPort["run"] {
  const within = async <R,>(work: Promise<R>, ms: number): Promise<R | "late"> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([work, new Promise<"late">((resolve) => { timer = setTimeout(() => resolve("late"), ms); })]);
    } finally {
      clearTimeout(timer);
    }
  };
  const resultOf = (results: unknown): unknown => {
    const first: unknown = Array.isArray(results) ? results[0] : undefined;
    return isRecord(first) && "result" in first ? first.result ?? null : null;
  };
  return async function run<T>(tabId: number, func: (...args: never[]) => unknown, args: readonly unknown[], timeoutMs: number): Promise<T | null | undefined> {
    const target = { tabId, frameIds: [0] };
    if (func === keepCopyFetchInTab) {
      try {
        if (resultOf(await within(scripting.executeScript({ target, func: () => true, args: [] }), PROBE_TIMEOUT_MS)) !== true) return undefined;
      } catch {
        return undefined;
      }
    }
    try {
      return resultOf(await within(scripting.executeScript({ target, func, args }), timeoutMs)) as T | null;
    } catch {
      return func === keepCopyFetchInTab ? null : undefined;
    }
  };
}

export function installNativeKeepACopy(env: NativeKeepEnvironment): NativeCopyHandoff {
  const tabs: TabPort = {
    find: async () => readerTab(await call<SafariTab[]>(env.tabs, "query", [{ active: true, currentWindow: true }]).catch(() => [])),
    run: tabRunner(env.scripting),
  };
  const handoff = new NativeCopyHandoff({
    native: { send: (message) => env.sendNative(message, NATIVE_TIMEOUT_MS) },
    tabs,
    store: new IndexedDbKeepStore(env.indexedDB),
    clock: env.clock ?? Date,
    random: Math.random,
    newId: () => env.newId(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    ...(env.turns ? { turns: env.turns } : {}),
  });

  let running = false;
  let ask = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const alarm = async (on: boolean) => {
    if (!on) return void Promise.resolve(env.alarms.clear?.(NATIVE_ALARM)).catch(() => undefined);
    if (!(await env.alarms.get?.(NATIVE_ALARM).catch(() => undefined))) env.alarms.create(NATIVE_ALARM, { periodInMinutes: 1 });
  };
  const run = async (force = false) => {
    if (running) return;
    running = true;
    const asking = ask;
    ask = false;
    if (timer) clearTimeout(timer);
    timer = null;
    try {
      if ((await tabs.find()) === null) return void (await alarm(false));
      await handoff.askQueue(force);
      if (asking) await handoff.askSubscriptionsSoon().catch(() => undefined);
      await handoff.stillReading();
      const wait = await handoff.engine.tick();
      if (wait === null) return void (await alarm(false));
      await alarm(true);
      timer = setTimeout(() => void run(), Math.max(250, Math.min(wait, TIMER_MAX_MS)));
    } catch {
    } finally {
      running = false;
      // A page opened while this run was busy.
      if (ask) void run();
    }
  };
  const pageOpened = () => {
    void handoff.noteSignedIn();
    ask = true;
    void run();
  };

  env.alarms.onAlarm.addListener((fired) => {
    if (fired.name === NATIVE_ALARM) void run();
  });
  env.tabs.onUpdated?.addListener((_tabId, change, tab) => {
    if (change.status !== "complete" || !isAo3(tab.url ?? change.url)) return;
    pageOpened();
  });
  env.tabs.onActivated?.addListener(pageOpened);
  void handoff.noteSignedIn();
  void run(true);
  return handoff;
}
