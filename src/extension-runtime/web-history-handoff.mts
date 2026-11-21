import type { HistoryParts } from "./native-history-handoff.mjs";

export const WEB_HISTORY_LIFETIME_MS = 1_800_000;
export const WEB_HISTORY_REQUEST = "TRACE_WEB_HISTORY_REQUEST";
export const WEB_HISTORY_RECEIVED = "TRACE_WEB_HISTORY_RECEIVED";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const KEEP_KEY = "traceWebHistoryOfferV1";

export type WebHistoryOffer =
  | { readonly ok: true; readonly state: "opened_on_web"; readonly handoffID: string;
      readonly expiresAtMs: number; readonly url: string }
  | { readonly ok: false; readonly error: "history_handoff_unavailable" };

export interface HistoryCoverage {
  readonly complete: boolean;
  readonly since: string | null;
  readonly through: string | null;
  readonly deleted: number;
  readonly unreadable: number;
  readonly started: string | null;
}

export type WebHistoryAnswer =
  | ({ readonly ok: true; readonly kind: "declaration"; readonly handoffID: string; readonly accountId: string;
      readonly partCount: number; readonly byteCount: number; readonly itemCount: number;
      readonly sha256: string; readonly expiresAtMs: number } & Partial<HistoryCoverage>)
  | { readonly ok: true; readonly kind: "part"; readonly handoffID: string; readonly partIndex: number;
      readonly text: string }
  | { readonly ok: true; readonly kind: "received" }
  | { readonly ok: false; readonly error: "history_handoff_unknown" | "history_handoff_expired" |
      "history_handoff_account_changed" | "history_handoff_not_connected" | "history_handoff_bad_request" };

export interface WebHistoryKeep {
  load(): Promise<unknown>;
  save(value: unknown): Promise<void>;
  clear(): Promise<void>;
}

type OfferRecord = {
  readonly v: 1;
  readonly handoffID: string;
  readonly accountId: string;
  readonly expiresAtMs: number;
  readonly capturedAt: string;
  readonly sha256: string;
  readonly coverage: HistoryCoverage | null;
};

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const dayOrNull = (value: unknown): value is string | null => value === null || (typeof value === "string" && DAY.test(value));
const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function coverageOf(value: unknown): HistoryCoverage | null {
  if (!record(value) || typeof value.complete !== "boolean" || !dayOrNull(value.since) || !dayOrNull(value.through) ||
      !count(value.deleted) || !count(value.unreadable)) return null;
  const started = typeof value.started === "string" && value.started.length <= 40 ? value.started : null;
  return { complete: value.complete, since: value.since, through: value.through, deleted: value.deleted,
    unreadable: value.unreadable, started };
}

function offerRecord(value: unknown): OfferRecord | null {
  if (!record(value) || value.v !== 1 || typeof value.handoffID !== "string" || !UUID.test(value.handoffID) ||
      typeof value.accountId !== "string" || !value.accountId || typeof value.capturedAt !== "string" ||
      typeof value.sha256 !== "string" || typeof value.expiresAtMs !== "number" ||
      !Number.isSafeInteger(value.expiresAtMs)) return null;
  return { v: 1, handoffID: value.handoffID, accountId: value.accountId, expiresAtMs: value.expiresAtMs,
    capturedAt: value.capturedAt, sha256: value.sha256, coverage: coverageOf(value.coverage) };
}

function capturedAtOf(history: HistoryParts): string | null {
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(history.parts[0]));
    return record(parsed) && typeof parsed.at === "string" ? parsed.at : null;
  } catch {
    return null;
  }
}

export class WebHistoryHandoff {
  readonly #webOrigin: string;
  readonly #randomID: () => string;
  readonly #now: () => number;
  readonly #keep: WebHistoryKeep | null;
  #source: ((capturedAt: string, since: string | null) => Promise<HistoryParts | null>) | null = null;
  #offered: OfferRecord | null = null;
  #parts: { readonly handoffID: string; readonly history: HistoryParts } | null = null;
  #loading: Promise<void> | null = null;
  #rebuilding: { readonly handoffID: string; readonly history: Promise<HistoryParts | null> } | null = null;
  #generation = 0;

  constructor(options: { webOrigin: string; randomID: () => string; now?: () => number; keep?: WebHistoryKeep }) {
    this.#webOrigin = new URL(options.webOrigin).origin;
    this.#randomID = options.randomID;
    this.#now = options.now ?? Date.now;
    this.#keep = options.keep ?? null;
  }

  useSource(source: (capturedAt: string, since: string | null) => Promise<HistoryParts | null>): void {
    this.#source = source;
  }

  reviewUrl(handoffID: string): string {
    return `${this.#webOrigin}/import/history#handoff=${handoffID}`;
  }

  async offer(accountId: string, history: HistoryParts, coverage: HistoryCoverage | null = null): Promise<WebHistoryOffer> {
    const handoffID = this.#randomID();
    const now = this.#now();
    const capturedAt = history.parts.length ? capturedAtOf(history) : null;
    if (!accountId || !UUID.test(handoffID) || !Number.isSafeInteger(now) || capturedAt === null ||
        (coverage !== null && coverageOf(coverage) === null)) {
      return Object.freeze({ ok: false, error: "history_handoff_unavailable" });
    }
    const offered: OfferRecord = { v: 1, handoffID, accountId, expiresAtMs: now + WEB_HISTORY_LIFETIME_MS,
      capturedAt, sha256: history.sha256, coverage: coverageOf(coverage) };
    this.#generation += 1;
    this.#offered = offered;
    this.#parts = { handoffID, history };
    this.#rebuilding = null;
    await this.#keep?.save(offered).catch(() => undefined);
    return Object.freeze({ ok: true, state: "opened_on_web", handoffID, expiresAtMs: offered.expiresAtMs,
      url: this.reviewUrl(handoffID) });
  }

  async discard(): Promise<void> {
    this.#generation += 1;
    this.#offered = null;
    this.#parts = null;
    this.#rebuilding = null;
    await this.#keep?.clear().catch(() => undefined);
  }

  async answer(message: unknown, currentAccountId: string | null): Promise<WebHistoryAnswer> {
    if (!record(message) || typeof message.handoffID !== "string" || !UUID.test(message.handoffID)) {
      return Object.freeze({ ok: false, error: "history_handoff_bad_request" });
    }
    this.#loading ??= this.#load();
    await this.#loading;
    const offered = this.#offered;
    if (offered === null || offered.handoffID !== message.handoffID) {
      return Object.freeze({ ok: false, error: "history_handoff_unknown" });
    }
    if (this.#now() >= offered.expiresAtMs) {
      await this.discard();
      return Object.freeze({ ok: false, error: "history_handoff_expired" });
    }
    if (currentAccountId === null) return Object.freeze({ ok: false, error: "history_handoff_not_connected" });
    if (currentAccountId !== offered.accountId) {
      return Object.freeze({ ok: false, error: "history_handoff_account_changed" });
    }
    if (message.type === WEB_HISTORY_RECEIVED) {
      await this.discard();
      return Object.freeze({ ok: true, kind: "received" });
    }
    if (message.type !== WEB_HISTORY_REQUEST) return Object.freeze({ ok: false, error: "history_handoff_bad_request" });
    const history = await this.#history(offered);
    if (history === null || this.#offered?.handoffID !== offered.handoffID) {
      return Object.freeze({ ok: false, error: "history_handoff_unknown" });
    }
    if (message.part === "declaration") {
      return Object.freeze({
        ok: true, kind: "declaration", handoffID: offered.handoffID, accountId: offered.accountId,
        partCount: history.parts.length, byteCount: history.byteCount, itemCount: history.itemCount,
        sha256: history.sha256, expiresAtMs: offered.expiresAtMs, ...offered.coverage,
      });
    }
    const partIndex = message.part;
    if (typeof partIndex !== "number" || !Number.isSafeInteger(partIndex) || partIndex < 0 ||
        partIndex >= history.parts.length) {
      return Object.freeze({ ok: false, error: "history_handoff_bad_request" });
    }
    return Object.freeze({
      ok: true, kind: "part", handoffID: offered.handoffID, partIndex,
      text: new TextDecoder().decode(history.parts[partIndex]),
    });
  }

  async #load(): Promise<void> {
    const generation = this.#generation;
    const kept = offerRecord(await this.#keep?.load().catch(() => null));
    if (generation === this.#generation && this.#offered === null) this.#offered = kept;
  }

  async #history(offered: OfferRecord): Promise<HistoryParts | null> {
    if (this.#parts?.handoffID === offered.handoffID) return this.#parts.history;
    const source = this.#source;
    if (source === null) return null;
    if (this.#rebuilding?.handoffID !== offered.handoffID) {
      this.#rebuilding = { handoffID: offered.handoffID,
        history: source(offered.capturedAt, offered.coverage?.since ?? null).catch(() => null) };
    }
    const generation = this.#generation;
    const rebuilt = await this.#rebuilding.history;
    if (rebuilt === null || rebuilt.sha256 !== offered.sha256) return null;
    if (generation === this.#generation && this.#offered?.handoffID === offered.handoffID) {
      this.#parts = { handoffID: offered.handoffID, history: rebuilt };
    }
    return rebuilt;
  }
}

export function sessionKeep(area: { get(key: string): Promise<Record<string, unknown>>;
  set(patch: Record<string, unknown>): Promise<void>; remove(key: string): Promise<void> }): WebHistoryKeep {
  return {
    load: async () => (await area.get(KEEP_KEY))[KEEP_KEY] ?? null,
    save: (value) => area.set({ [KEEP_KEY]: value }),
    clear: () => area.remove(KEEP_KEY),
  };
}
