import {
  sameAccountScope,
  type AuthenticatedEffectResult,
  type AuthenticatedExecutionResult,
  type AuthenticatedStoryCommandPort,
  type StatusMark,
  statusMark,
} from "../extension-core/index.mjs";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const WORK_KEY_PATTERN = /^(ao3|ffn):[1-9][0-9]{0,19}$/;
const REQUEST_TIMEOUT_MS = 12_000;
const STATUS_LIMIT = 40;

export type StoryMembershipEntry = Readonly<{
  status: string | null;
  readerStatus: string | null;
  canonicalReaderStatus: string | null;
  statusMark?: StatusMark;
}>;

export type StoryMembershipOutcome =
  | { readonly kind: "present"; readonly entry: StoryMembershipEntry }
  | { readonly kind: "absent" }
  | { readonly kind: "invalid_response" }
  | { readonly kind: "unavailable" };

export type StoryMembership =
  | { readonly kind: "present"; readonly entry: StoryMembershipEntry }
  | { readonly kind: "absent" }
  | { readonly kind: "account_refused" }
  | { readonly kind: "unknown" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function status(value: unknown): string | null {
  return typeof value === "string" && value.trim() && value.trim().length <= STATUS_LIMIT
    ? value.trim()
    : null;
}

function membershipFrom(value: unknown, expectedWorkKey: string): StoryMembershipOutcome {
  const invalid: StoryMembershipOutcome = { kind: "invalid_response" };
  if (!isRecord(value) || value.work_key !== expectedWorkKey) return invalid;
  if (value.membership === "absent") return { kind: "absent" };
  if (value.membership !== "present" || !isRecord(value.entry)) return invalid;
  const entryId = typeof value.entry_id === "string" ? value.entry_id.trim() : "";
  if (!UUID_PATTERN.test(entryId) || value.entry.entryId !== entryId) return invalid;
  const mark = statusMark(value.entry.statusMark);
  const entry: StoryMembershipEntry = Object.freeze({
    status: status(value.entry.status),
    readerStatus: status(value.entry.readerStatus),
    canonicalReaderStatus: status(value.entry.canonicalReaderStatus),
    ...(mark === null ? {} : { statusMark: mark }),
  });
  return entry.status === null && entry.readerStatus === null && entry.canonicalReaderStatus === null
    ? invalid
    : { kind: "present", entry };
}

export class StoryMembershipApi {
  readonly #fetch: typeof fetch;
  readonly #endpoint: string;

  constructor(fetchImpl: typeof fetch, apiBase: string) {
    this.#fetch = fetchImpl;
    this.#endpoint = `${apiBase.replace(/\/$/, "")}/api/extension/library-membership`;
  }

  async read(
    credential: string,
    workKey: string,
    timeoutMs: number = REQUEST_TIMEOUT_MS,
  ): Promise<AuthenticatedEffectResult<StoryMembershipOutcome>> {
    if (!WORK_KEY_PATTERN.test(workKey)) return { kind: "success", value: { kind: "unavailable" } };
    const abort = new AbortController();
    const timer = globalThis.setTimeout(() => abort.abort(), timeoutMs);
    let response: Response;
    try {
      response = await this.#fetch(`${this.#endpoint}?work_key=${workKey}`, {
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
    if (response.status === 401 || response.status === 403) return { kind: "auth_rejected" };
    if (!response.ok) return { kind: "success", value: { kind: "unavailable" } };
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    return {
      kind: "success",
      value: membershipFrom(isRecord(body) && body.success === true ? body.data : null, workKey),
    };
  }
}

export async function readStoryMembership(
  session: AuthenticatedStoryCommandPort,
  api: Pick<StoryMembershipApi, "read">,
  workKey: string,
  timeoutMs?: number,
): Promise<StoryMembership> {
  const unknown: StoryMembership = Object.freeze({ kind: "unknown" });
  const scope = session.publicationScope();
  if (scope === null) return unknown;
  const ask = (): Promise<AuthenticatedExecutionResult<StoryMembershipOutcome>> =>
    session.executeAuthenticated((credential) => api.read(credential, workKey, timeoutMs));
  let result: AuthenticatedExecutionResult<StoryMembershipOutcome>;
  try {
    result = await ask();
    if (result.kind === "auth_rejected" && result.recovery === "connected") result = await ask();
  } catch {
    return unknown;
  }
  if (result.kind === "auth_rejected") {
    return result.recovery === "reconnect_required"
      ? Object.freeze({ kind: "account_refused" })
      : unknown;
  }
  if (result.kind !== "published" || !sameAccountScope(session.publicationScope(), scope)) {
    return unknown;
  }
  if (result.value.kind === "present") {
    return Object.freeze({ kind: "present", entry: result.value.entry });
  }
  return result.value.kind === "absent" ? Object.freeze({ kind: "absent" }) : unknown;
}
