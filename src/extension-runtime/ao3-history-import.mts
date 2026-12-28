import {
  AO3_USERNAME_PATTERN,
  classifyHistoryAnswer,
  historyPageURL,
  isBusyStatus,
  LOGIN_MARKERS,
  retryAfterMs,
  type ClassifiedAnswer,
  type HistoryPageRead,
  type HistoryStopCode,
  type LoadFailCode,
  type LoadedPage,
  type RetryCode,
} from "./ao3-history-page.mjs";
import { HistoryStoreFull, type HistoryStore } from "./ao3-history-store.mjs";

export const AO3_HISTORY_IMPORT_MESSAGE = "TRACE_AO3_HISTORY_IMPORT";

export const PAGE_GAP_MS = 6_000;
export const PAGE_GAP_JITTER_MS = 1_000;
export const MAX_PAGE_GAP_MS = 60_000;
export const RETRY_BASE_MS = 60_000;
export const RETRY_MAX_MS = 900_000;
export const NETWORK_RETRY_MS = 30_000;
export const MAX_CONSECUTIVE_RETRIES = 3;
export const SAVE_SETTLE_MS = 10_000;
export const SAVE_RECHECK_MS = 5_000;
export const REQUEST_TIMEOUT_MS = 20_000;
export const LOST_AFTER_MS = 30_000;
export const MAX_PAGES = 5_000;
// After a finished History reaches Trace, the popup keeps a one-line note of it
// for this long, then clears what it found from the device.
export const HANDED_OFF_KEEP_MS = 7 * 24 * 60 * 60_000;

export function pageEstimateMs(gapMs = PAGE_GAP_MS): number {
  return gapMs + PAGE_GAP_JITTER_MS / 2 + 1_500;
}

export type HistoryRunStatus = "running" | "paused" | "finished";

export type HistoryRunReason =
  | "reached_last_page"
  | "paused_by_you"
  | HistoryStopCode
  | Exclude<LoadFailCode, "timeout" | "network">
  | Exclude<RetryCode, "timeout" | "empty_page">
  | "retry_later"
  | "history_empty"
  | "empty_page"
  | "pagination_repeat"
  | "page_limit"
  | "storage_full"
  | "storage_write_failed";

export type HistoryRunWait = "slow_down" | "ao3_unwell" | "network" | "save" | null;

export interface HistoryRun {
  v: 1;
  runId: string;
  account: string;
  user: string;
  status: HistoryRunStatus;
  reason: HistoryRunReason | null;
  tabId: number | null;
  nextPage: number;
  totalPages: number | null;
  lastPageDigest: string | null;
  through?: string | null;
  inFlight: { token: string; at: number; page: number } | null;
  counts: {
    pages: number;
    works: number;
    later: number;
    deleted: number;
    unreadable: number;
    repeats: number;
  };
  timing: {
    startedAt: number;
    finishedAt: number | null;
    pausedAt: number | null;
    pausedMs: number;
    dueAt: number;
    gapMs: number;
    lastKeptAt: number | null;
    keptGapMsTotal: number;
    keptGapCount: number;
  };
  retry: { consecutive: number; code: RetryCode | null };
  handedOffAt?: number | null;
  sentToWebAt?: number | null;
}

export interface HistoryRunView {
  readonly status: HistoryRunStatus | "idle";
  readonly reason: HistoryRunReason | null;
  readonly pagesRead: number;
  readonly totalPages: number | null;
  readonly works: number;
  readonly later: number;
  readonly deleted: number;
  readonly unreadable: number;
  readonly waitingFor: HistoryRunWait;
  readonly waitingUntil: number | null;
  readonly remainingMs: number | null;
  readonly startedAt: number | null;
  readonly finishedAt: number | null;
  readonly through: string | null;
  readonly handedOffAt: number | null;
  readonly sentToWebAt: number | null;
}

export type LoopInstruction =
  | { readonly wait: number }
  | { readonly fetch: string; readonly token: string }
  | { readonly stop: true };

export type StartError = "username_unclear" | "not_connected" | "already_started" | "storage_full" | "storage_write_failed";

export interface HistoryImportPorts {
  readonly store: HistoryStore;
  readonly clock: { now(): number };
  readonly random: () => number;
  readonly newId: () => string;
  readonly account: () => Promise<string | null>;
  readonly saveActivity: () => { readonly inFlight: number; readonly lastEndedAt: number };
  readonly ensureLoop?: (tabId: number) => Promise<"started" | "running" | "failed">;
  readonly alarm?: { start(): Promise<void> | void; stop(): Promise<void> | void };
  readonly turn?: HistoryTurn;
}

export interface HistoryTurn {
  take(): Promise<number | null>;
  give(wait: { readonly code: "slow_down" | "challenge" | "forbidden"; readonly until: number } | null): void;
}

const REFUSAL_SHARED_MS = 15 * 60_000;
const BUSY_SHARED_MS = 20_000;

function sharedWait(answer: LoadedPage, result: ClassifiedAnswer, now: number): Parameters<HistoryTurn["give"]>[0] {
  if (answer.kind === "failed") return answer.code === "timeout" ? { code: "slow_down", until: now + BUSY_SHARED_MS } : null;
  const asked = retryAfterMs(answer.retryAfter, now) ?? 0;
  if (answer.cfMitigated?.toLowerCase() === "challenge" || (result.kind === "stop" && result.code === "challenge")) {
    return { code: "challenge", until: now + Math.max(REFUSAL_SHARED_MS, asked) };
  }
  if ((answer.status === 403 || answer.status === 418) && !LOGIN_MARKERS.test(answer.html)) return { code: "forbidden", until: now + Math.max(REFUSAL_SHARED_MS, asked) };
  return isBusyStatus(answer.status) ? { code: "slow_down", until: now + Math.max(BUSY_SHARED_MS, asked) } : null;
}

const clone = <T,>(value: T): T => structuredClone(value);

function isRun(value: unknown): value is HistoryRun {
  if (!value || typeof value !== "object") return false;
  const run = value as Partial<HistoryRun>;
  return run.v === 1 && typeof run.runId === "string" && typeof run.account === "string" &&
    typeof run.user === "string" && AO3_USERNAME_PATTERN.test(run.user) &&
    ["running", "paused", "finished"].includes(run.status as string) &&
    Number.isSafeInteger(run.nextPage) && typeof run.counts === "object" && run.counts !== null &&
    typeof run.timing === "object" && run.timing !== null && typeof run.retry === "object" && run.retry !== null;
}

function newRun(runId: string, account: string, user: string, tabId: number | null, now: number): HistoryRun {
  return {
    v: 1, runId, account, user, status: "running", reason: null, tabId,
    nextPage: 1, totalPages: null, lastPageDigest: null, through: null, inFlight: null,
    counts: { pages: 0, works: 0, later: 0, deleted: 0, unreadable: 0, repeats: 0 },
    timing: {
      startedAt: now, finishedAt: null, pausedAt: null, pausedMs: 0, dueAt: now, gapMs: PAGE_GAP_MS,
      lastKeptAt: null, keptGapMsTotal: 0, keptGapCount: 0,
    },
    retry: { consecutive: 0, code: null },
  };
}

const WAIT_OF: Readonly<Record<RetryCode, Exclude<HistoryRunWait, null>>> = {
  rate_limited: "slow_down",
  unavailable: "slow_down",
  server_error: "ao3_unwell",
  empty_page: "ao3_unwell",
  incomplete_page: "ao3_unwell",
  network: "network",
  timeout: "network",
};

export function describeRun(run: HistoryRun | null, now: number, saving = false): HistoryRunView {
  if (run === null) {
    return {
      status: "idle", reason: null, pagesRead: 0, totalPages: null, works: 0, later: 0, deleted: 0,
      unreadable: 0, waitingFor: null, waitingUntil: null, remainingMs: null, startedAt: null, finishedAt: null,
      through: null, handedOffAt: null, sentToWebAt: null,
    };
  }
  const running = run.status === "running";
  const waitingUntil = running && run.inFlight === null && run.timing.dueAt > now ? run.timing.dueAt : null;
  const waitingFor: HistoryRunWait = !running
    ? null
    : saving
      ? "save"
      : run.retry.code !== null && waitingUntil !== null ? WAIT_OF[run.retry.code] : null;
  let remainingMs: number | null = null;
  if (run.status !== "finished" && run.totalPages !== null) {
    const left = Math.max(0, run.totalPages - run.counts.pages);
    const perPage = run.timing.keptGapCount >= 2
      ? run.timing.keptGapMsTotal / run.timing.keptGapCount
      : pageEstimateMs(run.timing.gapMs);
    remainingMs = Math.round(left * perPage);
  }
  return {
    status: run.status,
    reason: run.reason,
    pagesRead: run.counts.pages,
    totalPages: run.totalPages,
    works: run.counts.works,
    later: run.counts.later,
    deleted: run.counts.deleted,
    unreadable: run.counts.unreadable,
    waitingFor,
    waitingUntil,
    remainingMs,
    startedAt: run.timing.startedAt,
    finishedAt: run.timing.finishedAt,
    through: run.through ?? null,
    handedOffAt: run.status === "finished" && typeof run.handedOffAt === "number" ? run.handedOffAt : null,
    sentToWebAt: typeof run.sentToWebAt === "number" ? run.sentToWebAt : null,
  };
}

export class Ao3HistoryImport {
  readonly #ports: HistoryImportPorts;
  #run: HistoryRun | null = null;
  #loaded = false;
  #reading = false;
  #tail: Promise<unknown> = Promise.resolve();

  constructor(ports: HistoryImportPorts) {
    this.#ports = ports;
  }

  #serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#tail.then(work, work);
    this.#tail = next.catch(() => undefined);
    return next;
  }

  async #load(): Promise<HistoryRun | null> {
    if (!this.#loaded) {
      // A failed read isn't an empty store: starting over would clear what's there.
      const value = await this.#ports.store.readRun();
      this.#run = isRun(value) ? clone(value) : null;
      this.#loaded = true;
    }
    if (this.#run !== null) {
      const account = await this.#ports.account().catch(() => null);
      if (account !== null && account !== this.#run.account) await this.#forget();
    }
    const handedOffAt = this.#run?.status === "finished" ? this.#run.handedOffAt : null;
    if (typeof handedOffAt === "number" && this.#ports.clock.now() - handedOffAt >= HANDED_OFF_KEEP_MS) {
      await this.#forget();
    }
    return this.#run;
  }

  async #forget(): Promise<void> {
    await this.#ports.store.clear().catch(() => undefined);
    this.#run = null;
    this.#loaded = true;
  }

  async #write(next: HistoryRun): Promise<boolean> {
    return (await this.#writeFailure(next)) === null;
  }

  async #writeFailure(next: HistoryRun): Promise<"storage_full" | "storage_write_failed" | null> {
    try {
      await this.#ports.store.writeRun(next);
      this.#run = next;
      return null;
    } catch (error) {
      return error instanceof HistoryStoreFull ? "storage_full" : "storage_write_failed";
    }
  }

  async #alarm(on: boolean): Promise<void> {
    try {
      await (on ? this.#ports.alarm?.start() : this.#ports.alarm?.stop());
    } catch {
    }
  }

  async #ensureLoop(tabId: number | null): Promise<void> {
    let reading = false;
    if (tabId !== null && this.#ports.ensureLoop !== undefined) {
      try {
        reading = (await this.#ports.ensureLoop(tabId)) !== "failed";
      } catch {
      }
    }
    this.#reading = reading;
  }

  // Whether the AO3 tab took the reader the last time it was asked to.
  get reading(): boolean {
    return this.#reading;
  }

  #saving(now: number): boolean {
    const saves = this.#ports.saveActivity();
    return saves.inFlight > 0 || now - saves.lastEndedAt < SAVE_SETTLE_MS;
  }

  #instruction(run: HistoryRun | null): LoopInstruction {
    if (run === null || run.status !== "running") return { stop: true };
    return { wait: Math.max(0, run.timing.dueAt - this.#ports.clock.now()) };
  }

  #gap(run: HistoryRun): number {
    return run.timing.gapMs + Math.floor(Math.max(0, Math.min(1, this.#ports.random())) * PAGE_GAP_JITTER_MS);
  }

  async view(): Promise<HistoryRunView> {
    const run = await this.#serial(() => this.#load());
    const now = this.#ports.clock.now();
    return describeRun(run, now, run?.status === "running" && this.#saving(now));
  }

  async works() {
    const run = await this.#serial(() => this.#load());
    return run === null ? [] : this.#ports.store.readWorks();
  }

  async start(user: string, tabId: number | null): Promise<HistoryRunView | { readonly error: StartError }> {
    if (!AO3_USERNAME_PATTERN.test(user)) return { error: "username_unclear" };
    const started = await this.#serial(async (): Promise<true | StartError> => {
      const account = await this.#ports.account().catch(() => null);
      if (account === null) return "not_connected";
      const current = await this.#load();
      if (current !== null) return "already_started";
      const run = newRun(this.#ports.newId(), account, user, tabId, this.#ports.clock.now());
      try {
        await this.#ports.store.clear();
        await this.#ports.store.writeRun(run);
      } catch (error) {
        return error instanceof HistoryStoreFull ? "storage_full" : "storage_write_failed";
      }
      this.#run = run;
      return true;
    });
    if (started !== true) return { error: started };
    await this.#alarm(true);
    await this.#ensureLoop(tabId);
    return this.view();
  }

  async pause(): Promise<HistoryRunView> {
    await this.#serial(async () => {
      const run = await this.#load();
      if (run === null || run.status !== "running") return;
      const next = clone(run);
      next.status = "paused";
      next.reason = "paused_by_you";
      next.timing.pausedAt = this.#ports.clock.now();
      if (!(await this.#write(next))) this.#run = next;
    });
    await this.#alarm(false);
    return this.view();
  }

  async resume(tabId: number | null): Promise<HistoryRunView> {
    const resumed = await this.#serial(async () => {
      const run = await this.#load();
      if (run === null || run.status !== "paused") return false;
      const next = clone(run);
      const now = this.#ports.clock.now();
      next.status = "running";
      next.reason = null;
      if (next.timing.pausedAt !== null) next.timing.pausedMs += Math.max(0, now - next.timing.pausedAt);
      next.timing.pausedAt = null;
      next.timing.lastKeptAt = null;
      next.timing.dueAt = Math.max(next.timing.dueAt, now);
      next.retry.consecutive = 0;
      if (tabId !== null) next.tabId = tabId;
      return await this.#write(next);
    });
    if (resumed) {
      await this.#alarm(true);
      await this.#ensureLoop(this.#run?.tabId ?? null);
    }
    return this.view();
  }

  // A finished History reached Trace: remember when, so the popup can say so
  // and clear it after HANDED_OFF_KEEP_MS. A paused review leaves the run as it is.
  async handedOff(): Promise<HistoryRunView> {
    await this.#serial(async () => {
      const run = await this.#load();
      if (run === null || run.status !== "finished") return;
      const next = clone(run);
      next.handedOffAt = this.#ports.clock.now();
      await this.#write(next);
    });
    return this.view();
  }

  // Trace's import page keeps its own copy, so the popup mustn't say removing
  // the run removes it from the browser.
  async sentToWeb(): Promise<HistoryRunView> {
    await this.#serial(async () => {
      const run = await this.#load();
      if (run === null) return;
      const next = clone(run);
      next.sentToWebAt = this.#ports.clock.now();
      await this.#write(next);
    });
    return this.view();
  }

  async delete(): Promise<HistoryRunView> {
    await this.#serial(() => this.#forget());
    await this.#alarm(false);
    return this.view();
  }

  async accountLeft(): Promise<void> {
    await this.#serial(() => this.#forget());
    await this.#alarm(false);
  }

  async wake(tabId: number | null = null): Promise<void> {
    try {
      await this.#wake(tabId);
    } catch {
    }
  }

  async #wake(tabId: number | null): Promise<void> {
    const loopTab = await this.#serial(async () => {
      const run = await this.#load();
      if (run === null || run.status !== "running") return null;
      if (tabId !== null && tabId !== run.tabId) {
        const next = clone(run);
        next.tabId = tabId;
        await this.#write(next);
      }
      return tabId ?? run.tabId;
    });
    if (loopTab === null) {
      if (this.#run?.status !== "running") await this.#alarm(false);
      return;
    }
    await this.#ensureLoop(loopTab);
  }

  async tick(tabId: number | null): Promise<LoopInstruction> {
    const instruction = await this.#serial(async (): Promise<LoopInstruction> => {
      const run = await this.#load();
      if (run === null || run.status !== "running") return { stop: true };
      const now = this.#ports.clock.now();
      const next = clone(run);
      if (tabId !== null) next.tabId = tabId;
      if (next.inFlight !== null) {
        if (now - next.inFlight.at <= LOST_AFTER_MS) {
          return { wait: Math.max(1_000, next.inFlight.at + LOST_AFTER_MS - now) };
        }
        next.inFlight = null;
      }
      if (next.nextPage > MAX_PAGES) return this.#pauseWith(next, "page_limit", now);
      if (this.#saving(now)) {
        if (tabId !== null && tabId !== run.tabId) await this.#write(next);
        return { wait: SAVE_RECHECK_MS };
      }
      if (now < next.timing.dueAt) {
        if (tabId !== null && tabId !== run.tabId) await this.#write(next);
        return { wait: next.timing.dueAt - now };
      }
      const turn = this.#ports.turn;
      const refused = turn === undefined ? null : await turn.take().catch(() => null);
      if (refused !== null) {
        if (tabId !== null && tabId !== run.tabId) await this.#write(next);
        return { wait: Math.max(1_000, refused - this.#ports.clock.now()) };
      }
      const token = this.#ports.newId();
      next.inFlight = { token, at: now, page: next.nextPage };
      next.timing.dueAt = now + LOST_AFTER_MS;
      const failure = await this.#writeFailure(next);
      if (failure !== null) {
        turn?.give(null);
        return this.#pauseWith(next, failure, now);
      }
      return { fetch: historyPageURL(next.user, next.nextPage), token };
    });
    if ("stop" in instruction) await this.#alarm(false);
    return instruction;
  }

  async answer(token: string, answer: LoadedPage): Promise<LoopInstruction> {
    const instruction = await this.#serial(async (): Promise<LoopInstruction> => {
      const current = await this.#load();
      if (current === null || current.inFlight === null || current.inFlight.token !== token) {
        return this.#instruction(current);
      }
      const next = clone(current);
      const { page } = current.inFlight;
      next.inFlight = null;
      const now = this.#ports.clock.now();
      if (next.status !== "running") {
        this.#ports.turn?.give(null);
        await this.#write(next);
        return this.#instruction(next);
      }
      const result = classifyHistoryAnswer(answer, next.user, page, now);
      const told = result.kind === "page" ? this.#keep(next, page, result.read, now)
        : result.kind === "retry" ? this.#retry(next, page, result, now)
        : this.#pauseWith(next, result.code, now);
      try {
        return await told;
      } finally {
        this.#ports.turn?.give(sharedWait(answer, result, now));
      }
    });
    if ("stop" in instruction) await this.#alarm(false);
    return instruction;
  }

  async #pauseWith(next: HistoryRun, reason: HistoryRunReason, now: number): Promise<LoopInstruction> {
    next.status = "paused";
    next.reason = reason;
    next.inFlight = null;
    next.timing.pausedAt ??= now;
    if (!(await this.#write(next))) {
      this.#run = next;
    }
    return { stop: true };
  }

  async #retry(
    next: HistoryRun,
    page: number,
    result: Extract<ClassifiedAnswer, { kind: "retry" }>,
    now: number,
  ): Promise<LoopInstruction> {
    next.retry.consecutive += 1;
    next.retry.code = result.code;
    const network = result.code === "network" || result.code === "timeout";
    const base = network ? NETWORK_RETRY_MS : RETRY_BASE_MS * 2 ** (next.retry.consecutive - 1);
    const retryAfter = result.retryAfterMs ?? 0;
    next.timing.dueAt = now + Math.max(Math.min(RETRY_MAX_MS, base), retryAfter);
    if (next.retry.consecutive >= MAX_CONSECUTIVE_RETRIES) {
      const reason: HistoryRunReason = result.code === "timeout"
        ? "network"
        : result.code === "empty_page" && page === 1 ? "history_empty" : result.code;
      return this.#pauseWith(next, reason, now);
    }
    if (retryAfter > RETRY_MAX_MS) return this.#pauseWith(next, "retry_later", now);
    if (result.code === "rate_limited" || result.code === "unavailable" || result.code === "server_error") {
      next.timing.gapMs = Math.min(MAX_PAGE_GAP_MS, next.timing.gapMs * 2);
    }
    const failure = await this.#writeFailure(next);
    if (failure !== null) return this.#pauseWith(next, failure, now);
    return this.#instruction(next);
  }

  async #keep(
    next: HistoryRun,
    page: number,
    read: Extract<HistoryPageRead, { kind: "page" }>,
    now: number,
  ): Promise<LoopInstruction> {
    const digest = read.works.length ? `${read.works[0]!.id}|${read.works.at(-1)!.id}|${read.works.length}` : null;
    if (digest !== null && digest === next.lastPageDigest) return this.#pauseWith(next, "pagination_repeat", now);
    next.lastPageDigest = digest;
    next.counts.pages += 1;
    next.counts.later += read.works.filter((work) => work.later).length;
    next.counts.deleted += read.deleted;
    next.counts.unreadable += read.unreadable;
    if (read.oldestDay !== null && (next.through == null || read.oldestDay < next.through)) next.through = read.oldestDay;
    next.totalPages = Math.max(next.totalPages ?? 0, read.totalPages);
    next.retry = { consecutive: 0, code: null };
    if (next.timing.lastKeptAt !== null) {
      next.timing.keptGapMsTotal += now - next.timing.lastKeptAt;
      next.timing.keptGapCount += 1;
    }
    next.timing.lastKeptAt = now;
    if (read.nextPage === null) {
      next.status = "finished";
      next.reason = "reached_last_page";
      next.timing.finishedAt = now;
      next.totalPages = page;
    } else {
      next.nextPage = read.nextPage;
      next.timing.dueAt = now + this.#gap(next);
    }
    let kept: HistoryRun = next;
    try {
      await this.#ports.store.admit(read.works, ({ fresh, repeats }) => {
        kept = {
          ...next,
          counts: { ...next.counts, works: next.counts.works + fresh, repeats: next.counts.repeats + repeats },
        };
        return kept;
      });
    } catch (error) {
      const failed = clone(this.#run ?? next);
      failed.inFlight = null;
      return this.#pauseWith(failed, error instanceof HistoryStoreFull ? "storage_full" : "storage_write_failed", now);
    }
    this.#run = clone(kept);
    return this.#instruction(this.#run);
  }
}
