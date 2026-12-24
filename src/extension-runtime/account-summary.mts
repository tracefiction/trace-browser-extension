import {
  copyAccountOverlay,
  copyAccountSummary,
  type AccountProjectionApiPort,
  type AccountProjectionFetch,
  type AuthenticatedEffectResult,
  type ProjectionAsk,
  type ProjectionPart,
  type ProjectionTimes,
  type ProjectionTimesPort,
  type AccountOverlay,
  type AccountSummary,
} from "../extension-core/index.mjs";
import { PRIVATE_RECORD_KEYS, type PrivateRecordDatabase } from "./private-database.mjs";

const REQUEST_TIMEOUT_MS = 12_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type ResponseResult =
  | { readonly kind: "response"; readonly response: Response; readonly body: unknown }
  | { readonly kind: "unavailable" };

async function responseJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

export class BrowserProjectionTimesPort implements ProjectionTimesPort {
  readonly #database: PrivateRecordDatabase;

  constructor(database: PrivateRecordDatabase) {
    this.#database = database;
  }

  read(): Promise<unknown | null> {
    return this.#database.get(PRIVATE_RECORD_KEYS.projectionTimes);
  }

  write(times: ProjectionTimes): Promise<void> {
    return this.#database.put(PRIVATE_RECORD_KEYS.projectionTimes, times);
  }

  clear(): Promise<void> {
    return this.#database.delete(PRIVATE_RECORD_KEYS.projectionTimes);
  }
}

export class AccountProjectionApi implements AccountProjectionApiPort {
  readonly #fetch: typeof fetch;
  readonly #overlayEndpoint: string;
  readonly #accountEndpoint: string;

  readonly #timeoutMs: number;

  constructor(fetchImpl: typeof fetch, apiBase: string, timeoutMs = REQUEST_TIMEOUT_MS) {
    this.#fetch = fetchImpl;
    this.#timeoutMs = timeoutMs;
    const base = apiBase.replace(/\/$/, "");
    this.#overlayEndpoint = `${base}/api/extension/library-overlay`;
    this.#accountEndpoint = `${base}/api/extension/account`;
  }

  async load(
    credential: string,
    asks: ProjectionAsk = { overlay: true, summary: true },
  ): Promise<AuthenticatedEffectResult<AccountProjectionFetch>> {
    let [overlayResult, accountResult] = await Promise.all([
      asks.overlay ? this.#request(this.#overlayEndpoint, credential) : null,
      asks.summary ? this.#request(this.#accountEndpoint, credential) : null,
    ]);
    // One request going unanswered doesn't mean Trace can't be reached, so
    // the other settles it.
    if (accountResult === null && overlayResult?.kind === "unavailable") {
      accountResult = await this.#request(this.#accountEndpoint, credential);
    } else if (overlayResult === null && accountResult?.kind === "unavailable") {
      overlayResult = await this.#request(this.#overlayEndpoint, credential);
    }
    const responses = [overlayResult, accountResult].filter((result) => result !== null);
    if (
      responses.some(
        (result) =>
          result.kind === "response" &&
          // 410: the account was deleted.
          [401, 403, 410].includes(result.response.status),
      )
    ) {
      return { kind: "auth_rejected" };
    }
    if (responses.every((result) => result.kind === "unavailable")) {
      return { kind: "unavailable" };
    }

    const notAsked = Object.freeze({ kind: "not_asked" as const });
    const overlay = overlayResult === null ? notAsked : await this.#overlayPart(overlayResult);
    const summary = accountResult === null ? notAsked : await this.#summaryPart(accountResult);
    return {
      kind: "success",
      value: Object.freeze({ overlay, summary }),
    };
  }

  async #overlayPart(result: ResponseResult): Promise<ProjectionPart<AccountOverlay>> {
    if (result.kind === "unavailable") return { kind: "unavailable" };
    if (!result.response.ok) {
      return result.response.status === 429 || result.response.status >= 500
        ? { kind: "unavailable" }
        : { kind: "invalid_response" };
    }
    const body = result.body;
    const data = isRecord(body) && isRecord(body.data) ? body.data : null;
    const overlay = copyAccountOverlay(
      data === null || Object.hasOwn(data, "workPreferences")
        ? data
        : { ...data, workPreferences: {} },
    );
    return overlay === null
      ? { kind: "invalid_response" }
      : { kind: "value", value: overlay };
  }

  async #summaryPart(
    result: ResponseResult,
  ): Promise<ProjectionPart<Readonly<{ accountId: string; value: AccountSummary }>>> {
    if (result.kind === "unavailable") return { kind: "unavailable" };
    if (!result.response.ok) {
      return result.response.status === 429 || result.response.status >= 500
        ? { kind: "unavailable" }
        : { kind: "invalid_response" };
    }
    const body = result.body;
    if (
      !isRecord(body) ||
      typeof body.account_id !== "string" ||
      !body.account_id.trim()
    ) {
      return { kind: "invalid_response" };
    }
    const libraryCount = body.library_count;
    const libraryLimit = isRecord(body.cap) ? body.cap.limit : undefined;
    const summary = copyAccountSummary({
      pro: body.pro,
      libraryCount,
      firstStoryCompleted:
        (typeof body.first_story_completed_at === "string" &&
          body.first_story_completed_at.trim().length > 0) ||
        (Number.isSafeInteger(libraryCount) && (libraryCount as number) > 0),
      ...(Number.isSafeInteger(libraryLimit) && (libraryLimit as number) > 0
        ? { libraryLimit }
        : {}),
      ...(isRecord(body.features) && body.features.keep_a_copy === true
        ? { keepACopy: true }
        : {}),
      ...(isRecord(body.features) && body.features.keep_a_copy_filters === true
        ? { keepACopyFilters: true }
        : {}),
    });
    return summary === null
      ? { kind: "invalid_response" }
      : {
          kind: "value",
          value: Object.freeze({
            accountId: body.account_id.trim(),
            value: summary,
          }),
        };
  }

  async #request(url: string, credential: string): Promise<ResponseResult> {
    const abort = new AbortController();
    const timer = globalThis.setTimeout(() => abort.abort(), this.#timeoutMs);
    try {
      const response = await this.#fetch(url, {
        method: "GET",
        cache: "no-store",
        headers: { Authorization: `Bearer ${credential}` },
        signal: abort.signal,
      });
      const body = response.ok ? await responseJson(response) : null;
      if (abort.signal.aborted) return { kind: "unavailable" };
      return { kind: "response", response, body };
    } catch {
      return { kind: "unavailable" };
    } finally {
      globalThis.clearTimeout(timer);
    }
  }
}
