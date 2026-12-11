import {
  sameAccountScope,
  type AccountScope,
  type AuthenticatedEffectResult,
  type AuthenticatedExecutionResult,
} from "../extension-core/index.mjs";
import { SUBSCRIPTIONS_MAX_WORKS, type SubscriptionsRead } from "./keep-a-copy.mjs";

/**
 * Keep a Copy filters: the account's one rule, kept on Trace's server, says
 * which Library stories are copied. While Trace's switch for it is on
 * (`features.keep_a_copy_filters`), the queue copies the AO3 works Trace
 * lists for the rule (GET /api/extension/keep-a-copy/works); the last list is
 * kept here for when Trace can't be reached. A work that leaves the list
 * keeps its file and stops being updated.
 *
 * While the reader has "Also copy stories I subscribe to on AO3" turned on in Trace, the
 * queue also reads their AO3 Subscriptions page and sends Trace the work ids
 * of a whole read, and nothing else.
 */

export const KEEP_A_COPY_WORKS_KEY = "keepACopyWorksV1";
/** The most work ids Trace takes in one sync. */
export const MAX_SYNC_WORK_IDS = SUBSCRIPTIONS_MAX_WORKS;
const MAX_WORKS = 200_000;
const MAX_ETAG_LENGTH = 256;
const REQUEST_TIMEOUT_MS = 12_000;
const ID_PATTERN = /^[1-9][0-9]{0,19}$/;

/** The AO3 works the account's rule copies. */
export interface RuleWorks {
  readonly version: number;
  readonly works: readonly string[];
  readonly readAo3Subscriptions: boolean;
}

/** "off": Trace's switch for filters is off. null: no list is known (none kept, and Trace can't be reached). */
export type RuleAnswer = RuleWorks | "off" | null;

export type WorksFetch =
  | { readonly kind: "list"; readonly etag: string | null; readonly works: RuleWorks }
  | { readonly kind: "unchanged" | "off" | "unavailable" };

/** "refused": Trace will never take this read. */
export type SyncAnswer = "sent" | "off" | "refused" | "unavailable";

/** What became of a read sent to Trace. "later": keep it and try again. */
export type SendResult = "sent" | "off" | "dropped" | "later";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The `data` of a works answer, or null for one that isn't. */
export function readRuleWorks(data: unknown): RuleWorks | null {
  if (!isRecord(data) || typeof data.readAo3Subscriptions !== "boolean") return null;
  const { version, works } = data;
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 0) return null;
  if (!Array.isArray(works) || works.length > MAX_WORKS) return null;
  if (!works.every((id): id is string => typeof id === "string" && ID_PATTERN.test(id))) return null;
  return Object.freeze({ version, works: Object.freeze([...new Set(works)]), readAo3Subscriptions: data.readAo3Subscriptions });
}

async function json(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

export class KeepACopyFiltersApi {
  readonly #fetch: typeof fetch;
  readonly #works: string;
  readonly #sync: string;
  readonly #timeoutMs: number;

  constructor(fetchImpl: typeof fetch, apiBase: string, timeoutMs = REQUEST_TIMEOUT_MS) {
    const base = apiBase.replace(/\/$/, "");
    this.#fetch = fetchImpl;
    this.#works = `${base}/api/extension/keep-a-copy/works`;
    this.#sync = `${base}/api/extension/ao3-subscriptions/sync`;
    this.#timeoutMs = timeoutMs;
  }

  /** The rule's works; an unchanged list is a bodyless 304 for the `etag` kept. */
  async works(credential: string, etag: string | null): Promise<AuthenticatedEffectResult<WorksFetch>> {
    const answer = await this.#request(this.#works, {
      method: "GET",
      headers: { Authorization: `Bearer ${credential}`, ...(etag ? { "If-None-Match": etag } : {}) },
    });
    if (answer === null) return { kind: "success", value: { kind: "unavailable" } };
    const { response, body } = answer;
    if (response.status === 401 || response.status === 403) return { kind: "auth_rejected" };
    if (response.status === 304) return { kind: "success", value: { kind: "unchanged" } };
    if (response.status === 404) return { kind: "success", value: { kind: "off" } };
    const works = response.ok && isRecord(body) ? readRuleWorks(body.data) : null;
    if (works === null) return { kind: "success", value: { kind: "unavailable" } };
    const tag = response.headers.get("ETag");
    return { kind: "success", value: { kind: "list", etag: tag && tag.length <= MAX_ETAG_LENGTH ? tag : null, works } };
  }

  /** Sends a whole read: work ids and when it began, nothing else. */
  async syncSubscriptions(credential: string, read: SubscriptionsRead): Promise<AuthenticatedEffectResult<SyncAnswer>> {
    const answer = await this.#request(this.#sync, {
      method: "POST",
      headers: { Authorization: `Bearer ${credential}`, "Content-Type": "application/json" },
      body: JSON.stringify({ workIds: read.workIds, readAt: new Date(read.readAt).toISOString() }),
    });
    if (answer === null) return { kind: "success", value: "unavailable" };
    const { response, body } = answer;
    if (response.status === 401 || response.status === 403) return { kind: "auth_rejected" };
    if (response.ok) return { kind: "success", value: "sent" };
    // Trace's switch is off, or the reader turned reading off.
    if (response.status === 404 || (response.status === 409 && isRecord(body) && body.code === "AO3_SUBSCRIPTIONS_OFF")) {
      return { kind: "success", value: "off" };
    }
    if (response.status === 429 || response.status >= 500) return { kind: "success", value: "unavailable" };
    return { kind: "success", value: "refused" };
  }

  async #request(url: string, init: RequestInit): Promise<{ response: Response; body: unknown } | null> {
    const abort = new AbortController();
    const timer = globalThis.setTimeout(() => abort.abort(), this.#timeoutMs);
    try {
      const response = await this.#fetch(url, { ...init, cache: "no-store", signal: abort.signal });
      // The body is read under the same deadline.
      const body = response.status === 304 || response.status === 404 ? null : await json(response);
      return abort.signal.aborted ? null : { response, body };
    } catch {
      return null;
    } finally {
      globalThis.clearTimeout(timer);
    }
  }
}

interface KeptWorks extends RuleWorks {
  readonly accountId: string;
  readonly etag: string | null;
}

function readKept(value: unknown): KeptWorks | null {
  if (!isRecord(value) || typeof value.accountId !== "string" || value.accountId.length === 0) return null;
  const etag = value.etag;
  if (etag !== null && (typeof etag !== "string" || etag.length > MAX_ETAG_LENGTH)) return null;
  const works = readRuleWorks(value);
  return works ? { ...works, accountId: value.accountId, etag } : null;
}

const ruleOf = ({ version, works, readAo3Subscriptions }: KeptWorks): RuleWorks => ({ version, works, readAo3Subscriptions });

export interface FiltersSession {
  publicationScope(): AccountScope | null;
  executeAuthenticated<T>(effect: (credential: string) => Promise<AuthenticatedEffectResult<T>>): Promise<AuthenticatedExecutionResult<T>>;
}

export interface FiltersStorage {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove?(key: string): Promise<void>;
}

export interface KeepACopyFiltersDeps {
  readonly session: FiltersSession;
  readonly api: Pick<KeepACopyFiltersApi, "works" | "syncSubscriptions">;
  readonly storage: FiltersStorage;
}

/** The rule's works for the account connected now, asked of Trace and kept here. */
export class KeepACopyFilters {
  /** undefined until read from storage. */
  #kept: KeptWorks | null | undefined = undefined;
  /** One more each time the list is forgotten: an answer asked for before then is not kept. */
  #forgotten = 0;

  constructor(private readonly deps: KeepACopyFiltersDeps) {}

  /**
   * The works `accountId`'s rule copies. `refresh` asks Trace again (with
   * the kept list's ETag); otherwise the kept list is used when there is one.
   * `keep: false` (the popup's count while Keep a Copy is off) stores nothing.
   */
  async rule(accountId: string, refresh: boolean, keep = true): Promise<RuleAnswer> {
    const kept = await this.#read(accountId);
    const forgotten = this.#forgotten;
    if (kept && !refresh) return ruleOf(kept);
    const scope = this.deps.session.publicationScope();
    const answer = scope?.accountId === accountId ? await this.#ask(scope, (credential) => this.deps.api.works(credential, kept?.etag ?? null)) : null;
    if (answer?.kind === "off") {
      if (keep) await this.forget();
      return "off";
    }
    if (answer?.kind === "list") {
      if (keep) await this.#write({ ...answer.works, accountId, etag: answer.etag }, forgotten);
      return answer.works;
    }
    // Unchanged, or Trace can't be reached: the list kept, if any.
    return kept ? ruleOf(kept) : null;
  }

  /** Sends a whole read of the reader's AO3 work subscriptions as `accountId`. */
  async sendSubscriptions(accountId: string, read: SubscriptionsRead): Promise<SendResult> {
    if (read.workIds.length > MAX_SYNC_WORK_IDS || !read.workIds.every((id) => ID_PATTERN.test(id))) return "dropped";
    const scope = this.deps.session.publicationScope();
    if (scope?.accountId !== accountId) return "later";
    const forgotten = this.#forgotten;
    const answer = await this.#ask(scope, (credential) => this.deps.api.syncSubscriptions(credential, read));
    if (answer === null || answer === "unavailable") return "later";
    if (answer === "off") {
      // Not read again until Trace's list says yes again.
      const kept = await this.#read(accountId);
      if (kept?.readAo3Subscriptions) await this.#write({ ...kept, readAo3Subscriptions: false, etag: null }, forgotten);
      return "off";
    }
    return answer === "sent" ? "sent" : "dropped";
  }

  /** The account left, or Keep a Copy was turned off: the list kept here goes. */
  async forget(): Promise<void> {
    this.#forgotten += 1;
    this.#kept = null;
    const { storage } = this.deps;
    await (storage.remove ? storage.remove(KEEP_A_COPY_WORKS_KEY) : storage.set({ [KEEP_A_COPY_WORKS_KEY]: null }));
  }

  /** One request as the account in `scope`, asked again once if Trace turned the sign-in down and it reconnected. */
  async #ask<T>(scope: AccountScope, effect: (credential: string) => Promise<AuthenticatedEffectResult<T>>): Promise<T | null> {
    const { session } = this.deps;
    try {
      let result = await session.executeAuthenticated(effect);
      if (result.kind === "auth_rejected" && result.recovery === "connected") result = await session.executeAuthenticated(effect);
      // An answer for an account that changed meanwhile is not used.
      return result.kind === "published" && sameAccountScope(session.publicationScope(), scope) ? result.value : null;
    } catch {
      return null;
    }
  }

  async #read(accountId: string): Promise<KeptWorks | null> {
    if (this.#kept === undefined) {
      const stored = await this.deps.storage.get(KEEP_A_COPY_WORKS_KEY).catch(() => ({} as Record<string, unknown>));
      // Forgotten or written meanwhile: that stands.
      if (this.#kept === undefined) this.#kept = readKept(stored[KEEP_A_COPY_WORKS_KEY]);
    }
    return this.#kept?.accountId === accountId ? this.#kept : null;
  }

  /** Kept only if the list wasn't forgotten since `forgotten` was read. */
  async #write(kept: KeptWorks, forgotten: number): Promise<void> {
    if (forgotten !== this.#forgotten) return;
    this.#kept = kept;
    await this.deps.storage.set({ [KEEP_A_COPY_WORKS_KEY]: { ...kept, works: [...kept.works] } }).catch(() => undefined);
  }
}
