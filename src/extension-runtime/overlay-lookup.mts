import {
  copyLibraryOverlayEntry,
  copyLibraryWorkPreferences,
  isRecent,
  sameAccountScope,
  type AccountDataV1,
  type AccountScope,
  type AuthenticatedEffectResult,
  type AuthenticatedExecutionResult,
  type LibraryOverlayEntry,
  type LibraryWorkPreference,
} from "../extension-core/index.mjs";

const WORK_KEY_PATTERN = /^(ao3|ffn):[1-9][0-9]{0,19}$/;
/** Page badges wait on this read, so it gives up sooner than a save does. */
const REQUEST_TIMEOUT_MS = 5_000;
/** The most stories one request names; the server refuses more. */
export const OVERLAY_LOOKUP_MAX_KEYS = 50;
/** At most this many requests, sent together, for one page's stories. */
const MAX_REQUESTS_PER_FILL = 5;
/**
 * The server's overlay keeps only a Library's 10,000 most recently changed
 * stories. From this size on, a story missing from it is not known to be
 * absent and is asked about by name.
 */
export const LARGE_LIBRARY_FROM = 9_500;
/** How long an answer stands, the same as the overlay's own refresh. */
const ANSWER_MAX_AGE_MS = 30_000;
const MAX_KEPT_ANSWERS = 2_000;
/** An API without this read is not asked again for a while. */
const ROUTE_MISSING_PAUSE_MS = 10 * 60_000;
/** After the server says to slow down, nothing is asked for a while. */
const RATE_LIMITED_PAUSE_MS = 2 * 60_000;

export type OverlayLookupOutcome =
  | {
      readonly kind: "answered";
      readonly entries: Readonly<Record<string, LibraryOverlayEntry>>;
      readonly workPreferences: Readonly<Record<string, LibraryWorkPreference>>;
    }
  | {
      readonly kind:
        | "invalid_response"
        | "unavailable"
        | "route_missing"
        | "rate_limited";
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function outcomeFrom(value: unknown, asked: readonly string[]): OverlayLookupOutcome {
  const invalid: OverlayLookupOutcome = { kind: "invalid_response" };
  if (!isRecord(value) || !isRecord(value.entries)) return invalid;
  const named = new Set(asked);
  const entries: Record<string, LibraryOverlayEntry> = {};
  for (const [key, raw] of Object.entries(value.entries)) {
    if (!named.has(key)) return invalid;
    const entry = copyLibraryOverlayEntry(raw);
    if (entry === null) return invalid;
    entries[key] = entry;
  }
  const workPreferences = value.workPreferences === undefined
    ? Object.freeze({})
    : copyLibraryWorkPreferences(value.workPreferences);
  if (workPreferences === null) return invalid;
  if (Object.keys(workPreferences).some((key) => !named.has(key))) return invalid;
  return { kind: "answered", entries: Object.freeze(entries), workPreferences };
}

/** `GET /api/extension/library-overlay/entries` for up to 50 named stories. */
export class OverlayLookupApi {
  readonly #fetch: typeof fetch;
  readonly #endpoint: string;

  constructor(fetchImpl: typeof fetch, apiBase: string) {
    this.#fetch = fetchImpl;
    this.#endpoint = `${apiBase.replace(/\/$/, "")}/api/extension/library-overlay/entries`;
  }

  async read(
    credential: string,
    workKeys: readonly string[],
    timeoutMs: number = REQUEST_TIMEOUT_MS,
  ): Promise<AuthenticatedEffectResult<OverlayLookupOutcome>> {
    if (
      workKeys.length === 0 ||
      workKeys.length > OVERLAY_LOOKUP_MAX_KEYS ||
      new Set(workKeys).size !== workKeys.length ||
      !workKeys.every((key) => WORK_KEY_PATTERN.test(key))
    ) {
      return { kind: "success", value: { kind: "unavailable" } };
    }
    const abort = new AbortController();
    const timer = globalThis.setTimeout(() => abort.abort(), timeoutMs);
    let response: Response;
    try {
      response = await this.#fetch(`${this.#endpoint}?work_keys=${workKeys.join(",")}`, {
        method: "GET",
        cache: "no-store",
        signal: abort.signal,
        headers: { Authorization: `Bearer ${credential}` },
      });
    } catch {
      return { kind: "success", value: { kind: "unavailable" } };
    } finally {
      globalThis.clearTimeout(timer);
    }
    if ([401, 403, 410].includes(response.status)) return { kind: "auth_rejected" };
    if (response.status === 404) return { kind: "success", value: { kind: "route_missing" } };
    if (response.status === 429) return { kind: "success", value: { kind: "rate_limited" } };
    if (!response.ok) return { kind: "success", value: { kind: "unavailable" } };
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    return {
      kind: "success",
      value: outcomeFrom(isRecord(body) && body.success === true ? body.data : null, workKeys),
    };
  }
}

export interface OverlayLookupSessionPort {
  publicationScope(): AccountScope | null;
  executeAuthenticated<T>(
    effect: (credential: string) => Promise<AuthenticatedEffectResult<T>>,
  ): Promise<AuthenticatedExecutionResult<T>>;
}

export interface OverlayLookupPorts {
  readonly session: OverlayLookupSessionPort;
  readonly api: Pick<OverlayLookupApi, "read">;
  /** Moves on when the stored account data is cleared, so every answer is dropped. */
  readonly revision: () => number;
  /** Moves on when a save or removal of this story is published, so its answer is dropped. */
  readonly storyRevision: (workKey: string) => number;
  readonly clock: { now(): number };
}

type Answer = Readonly<{
  scope: string;
  revision: number;
  storyRevision: number;
  at: number;
  entry: LibraryOverlayEntry | null;
  preference: LibraryWorkPreference | null;
}>;

function scopeKey(scope: AccountScope): string {
  return `${scope.accountId}:${scope.epoch}`;
}

/** Whether a story missing from this account's stored overlay may still be in its Library. */
export function overlayMayBeIncomplete(accountData: AccountDataV1 | null): boolean {
  const overlay = accountData?.overlay;
  if (overlay === null || overlay === undefined) return false;
  const libraryCount = accountData?.summary?.libraryCount ?? 0;
  return libraryCount >= LARGE_LIBRARY_FROM ||
    Object.keys(overlay.entries).length >= LARGE_LIBRARY_FROM;
}

/**
 * Fills in, for a Library too large for the overlay, the stories a page asks
 * about that the stored overlay does not hold. Answers are kept for a short
 * while; a save or removal of a story drops that story's answer, and clearing
 * the account data drops them all. A story already being asked about is not
 * asked about again. Nothing is written to the stored overlay.
 */
export class OverlayLookup {
  readonly #ports: OverlayLookupPorts;
  readonly #answers = new Map<string, Answer>();
  readonly #asking = new Map<string, Promise<void>>();
  #pausedUntil = 0;

  constructor(ports: OverlayLookupPorts) {
    this.#ports = ports;
  }

  async fill(
    accountData: AccountDataV1 | null,
    workKeys: readonly string[],
  ): Promise<AccountDataV1 | null> {
    if (accountData === null || !overlayMayBeIncomplete(accountData)) return accountData;
    const overlay = accountData.overlay;
    const scope = this.#ports.session.publicationScope();
    if (overlay === null || scope === null || !sameAccountScope(scope, accountData.scope)) {
      return accountData;
    }
    const missing = [...new Set(workKeys)].filter(
      (key) => WORK_KEY_PATTERN.test(key) && overlay.entries[key] === undefined,
    );
    if (missing.length === 0) return accountData;

    const waits: Promise<void>[] = [];
    const unasked: string[] = [];
    for (const key of missing) {
      if (this.#current(key, scope) !== null) continue;
      const asking = this.#asking.get(key);
      if (asking === undefined) unasked.push(key);
      else waits.push(asking);
    }
    if (this.#ports.clock.now() >= this.#pausedUntil) {
      for (
        let start = 0, requests = 0;
        start < unasked.length && requests < MAX_REQUESTS_PER_FILL;
        start += OVERLAY_LOOKUP_MAX_KEYS, requests += 1
      ) {
        const batch = unasked.slice(start, start + OVERLAY_LOOKUP_MAX_KEYS);
        const asking = this.#askAndKeep(batch, scope);
        for (const key of batch) this.#asking.set(key, asking);
        waits.push(asking);
      }
    }
    await Promise.all(waits);

    const entries: Record<string, LibraryOverlayEntry> = {};
    const workPreferences: Record<string, LibraryWorkPreference> = {};
    for (const key of missing) {
      const answer = this.#current(key, scope);
      if (answer === null) continue;
      if (answer.entry !== null) entries[key] = answer.entry;
      if (answer.preference !== null && overlay.workPreferences[key] === undefined) {
        workPreferences[key] = answer.preference;
      }
    }
    if (Object.keys(entries).length === 0 && Object.keys(workPreferences).length === 0) {
      return accountData;
    }
    return Object.freeze({
      ...accountData,
      overlay: Object.freeze({
        ...overlay,
        entries: Object.freeze({ ...overlay.entries, ...entries }),
        workPreferences: Object.freeze({ ...overlay.workPreferences, ...workPreferences }),
      }),
    });
  }

  #current(key: string, scope: AccountScope): Answer | null {
    const answer = this.#answers.get(key);
    if (answer === undefined) return null;
    if (
      answer.scope !== scopeKey(scope) ||
      answer.revision !== this.#ports.revision() ||
      answer.storyRevision !== this.#ports.storyRevision(key) ||
      !isRecent(answer.at, this.#ports.clock.now(), ANSWER_MAX_AGE_MS)
    ) {
      this.#answers.delete(key);
      return null;
    }
    return answer;
  }

  #keep(key: string, answer: Answer): void {
    this.#answers.delete(key);
    this.#answers.set(key, answer);
    while (this.#answers.size > MAX_KEPT_ANSWERS) {
      const oldest = this.#answers.keys().next().value;
      if (oldest === undefined) break;
      this.#answers.delete(oldest);
    }
  }

  async #askAndKeep(batch: readonly string[], scope: AccountScope): Promise<void> {
    const revision = this.#ports.revision();
    const storyRevisions = batch.map((key) => this.#ports.storyRevision(key));
    try {
      const outcome = await this.#ask(batch);
      if (outcome.kind === "route_missing" || outcome.kind === "rate_limited") {
        this.#pausedUntil = this.#ports.clock.now() + (
          outcome.kind === "route_missing" ? ROUTE_MISSING_PAUSE_MS : RATE_LIMITED_PAUSE_MS
        );
        return;
      }
      if (
        outcome.kind !== "answered" ||
        !sameAccountScope(this.#ports.session.publicationScope(), scope) ||
        this.#ports.revision() !== revision
      ) {
        return;
      }
      const at = this.#ports.clock.now();
      batch.forEach((key, index) => {
        // A save or removal of this story while the answer was on its way
        // may have changed what it says, so that story's answer is not kept.
        if (this.#ports.storyRevision(key) !== storyRevisions[index]) return;
        this.#keep(key, {
          scope: scopeKey(scope),
          revision,
          storyRevision: storyRevisions[index] ?? 0,
          at,
          entry: outcome.entries[key] ?? null,
          preference: outcome.workPreferences[key] ?? null,
        });
      });
    } finally {
      for (const key of batch) this.#asking.delete(key);
    }
  }

  async #ask(workKeys: readonly string[]): Promise<OverlayLookupOutcome> {
    const unavailable: OverlayLookupOutcome = { kind: "unavailable" };
    const ask = (): Promise<AuthenticatedExecutionResult<OverlayLookupOutcome>> =>
      this.#ports.session.executeAuthenticated((credential) =>
        this.#ports.api.read(credential, workKeys)
      );
    let result: AuthenticatedExecutionResult<OverlayLookupOutcome>;
    try {
      result = await ask();
      if (result.kind === "auth_rejected" && result.recovery === "connected") result = await ask();
    } catch {
      return unavailable;
    }
    return result.kind === "published" ? result.value : unavailable;
  }
}
