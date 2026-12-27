import type {
  AccountDataV1,
  AccountOverlay,
  AccountSummary,
} from "./account-data.mjs";
import { isRecent } from "./session-service.mjs";
import {
  sameAccountScope,
  type AccountScope,
} from "./session-model.mjs";
import type {
  AuthenticatedEffectResult,
  AuthenticatedExecutionResult,
} from "./session-service.mjs";

export type ProjectionPart<T> =
  | { readonly kind: "value"; readonly value: T }
  | { readonly kind: "invalid_response" | "unavailable" };

export interface AccountProjectionFetch {
  readonly overlay: ProjectionPart<AccountOverlay> | { readonly kind: "not_asked" };
  readonly summary:
    | ProjectionPart<Readonly<{ accountId: string; value: AccountSummary }>>
    | { readonly kind: "not_asked" };
}

/** Which parts to read: the Library, the account summary or both. */
export type ProjectionAsk = Readonly<{ overlay: boolean; summary: boolean }>;

/** When the stored Library and account summary were last read from Trace. */
export interface ProjectionTimes {
  readonly version: 1;
  readonly accountId: string;
  readonly epoch: number;
  readonly overlayAt: number | null;
  readonly summaryAt: number | null;
}

export interface ProjectionTimesPort {
  read(): Promise<unknown | null>;
  write(times: ProjectionTimes): Promise<void>;
  clear(): Promise<void>;
}

export interface AccountProjectionApiPort {
  load(credential: string, asks: ProjectionAsk): Promise<AuthenticatedEffectResult<AccountProjectionFetch>>;
}

export type AccountProjectionWriteResult =
  | { readonly kind: "published"; readonly value: AccountDataV1 }
  | { readonly kind: "rejected_scope" | "invalid_model" | "stale_write" };

export interface AccountProjectionRepositoryPort {
  read(): Promise<AccountDataV1 | null>;
  /** Whether the data last read or kept says the Library is full. */
  capacityBlocked?(): boolean;
  reserveOverlayWrite(): number;
  publishOverlay(
    scope: AccountScope,
    overlay: AccountOverlay,
    reservation: number,
  ): Promise<AccountProjectionWriteResult>;
  publishSummary(
    scope: AccountScope,
    summary: AccountSummary,
  ): Promise<AccountProjectionWriteResult>;
}

export interface AccountProjectionSessionPort {
  displayScope(): AccountScope | null;
  publicationScope(): AccountScope | null;
  /** Trace has just answered this account's key. */
  noteAccepted?(scope: AccountScope): void;
  /** Checks an account taken up again that Trace hasn't answered for yet. */
  confirm?(): Promise<void>;
  executeAuthenticated<T>(
    effect: (credential: string) => Promise<AuthenticatedEffectResult<T>>,
  ): Promise<AuthenticatedExecutionResult<T>>;
}

export interface AccountProjectionClock {
  now(): number;
}

export type AccountProjectionRefreshResult =
  | { readonly kind: "current" }
  | {
      readonly kind: "refreshed";
      readonly overlay: "published" | "stale" | "invalid" | "unavailable" | "not_asked";
      readonly summary: "published" | "invalid" | "unavailable" | "not_asked";
    }
  | {
      readonly kind:
        | "not_authenticated"
        | "auth_expired"
        | "stale"
        | "unavailable";
    };

interface AccountProjectionPorts {
  readonly session: AccountProjectionSessionPort;
  readonly api: AccountProjectionApiPort;
  readonly repository: AccountProjectionRepositoryPort;
  readonly clock: AccountProjectionClock;
  readonly times?: ProjectionTimesPort;
  readonly maxAgeMs?: number;
  readonly summaryMaxAgeMs?: number;
}

function scopeKey(scope: AccountScope): string {
  return `${scope.accountId}:${scope.epoch}`;
}

const LIBRARY_MAX_AGE_MS = 30_000;
/**
 * Pages read nothing from the account summary but whether the Library is full.
 * While it is, the summary is as fresh as the Library; the popup and Keep a
 * Copy ask for a fresh one themselves.
 */
const SUMMARY_MAX_AGE_MS = 60 * 60_000;

/** When each part was last read from Trace, or last tried without success. */
interface PartTimes {
  readonly readAt: number | null;
  readonly triedAt: number | null;
}

const NEVER: PartTimes = Object.freeze({ readAt: null, triedAt: null });

function storedTime(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

export class AccountProjectionService {
  readonly #ports: AccountProjectionPorts;
  readonly #maxAgeMs: number;
  readonly #summaryMaxAgeMs: number;
  #times: { scope: string; overlay: PartTimes; summary: PartTimes } | null = null;
  #timesLoading: Readonly<{ scope: string; promise: Promise<void> }> | null = null;
  #timesTail: Promise<void> = Promise.resolve();
  #inflight: Readonly<{
    scope: string;
    generation: number;
    asks: ProjectionAsk;
    promise: Promise<AccountProjectionRefreshResult>;
  }> | null = null;
  #invalidationGeneration = 0;

  constructor(ports: AccountProjectionPorts) {
    this.#ports = ports;
    this.#maxAgeMs = ports.maxAgeMs ?? LIBRARY_MAX_AGE_MS;
    this.#summaryMaxAgeMs = ports.summaryMaxAgeMs ?? SUMMARY_MAX_AGE_MS;
  }

  async read(
    options: Readonly<{ refresh?: boolean; freshSummary?: boolean }> = {},
  ): Promise<AccountDataV1 | null> {
    if (options.refresh !== false) {
      await this.refreshIfNeeded(false, options.freshSummary === true);
    }
    return this.#ports.repository.read();
  }

  /** Settles once no read is on its way. */
  async settled(): Promise<void> {
    await this.#inflight?.promise.catch(() => undefined);
  }

  /** The Library may have changed in Trace: the next read asks for it again. */
  invalidate(): void {
    this.#invalidationGeneration += 1;
    if (this.#times !== null) this.#times.overlay = NEVER;
    // Stored too, or a background woken in the next half minute would miss it.
    this.#changeTimes(async (times) => {
      const stored = await times.read() as Partial<ProjectionTimes> | null;
      if (typeof stored !== "object" || stored === null) return;
      await times.write({ ...stored as ProjectionTimes, overlayAt: null });
    });
  }

  async refreshIfNeeded(
    force = false,
    freshSummary = false,
  ): Promise<AccountProjectionRefreshResult> {
    const asked = this.#ports.session.publicationScope();
    if (asked === null) return { kind: "not_authenticated" };
    await this.#loadTimes(asked);
    const scope = this.#ports.session.publicationScope();
    if (scope === null) return { kind: "not_authenticated" };
    if (!sameAccountScope(scope, asked)) return this.refreshIfNeeded(force, freshSummary);

    const key = scopeKey(scope);
    const generation = this.#invalidationGeneration;
    const asks = this.#due(force, freshSummary);
    const inflight = this.#inflight;
    if (inflight?.scope === key) {
      if (inflight.generation !== generation) {
        return inflight.promise.then(() => this.refreshIfNeeded(true, freshSummary));
      }
      const overlayMissing = asks.overlay && !inflight.asks.overlay;
      if (!overlayMissing && (!asks.summary || inflight.asks.summary)) return inflight.promise;
      return inflight.promise.then(() =>
        this.refreshIfNeeded(force && overlayMissing, freshSummary)
      );
    }
    if (!asks.overlay && !asks.summary) return { kind: "current" };

    const promise = this.#refresh(scope, generation, asks).finally(() => {
      if (this.#inflight?.promise === promise) this.#inflight = null;
    });
    this.#inflight = Object.freeze({ scope: key, generation, asks, promise });
    return promise;
  }

  #due(force: boolean, freshSummary: boolean): ProjectionAsk {
    const now = this.#ports.clock.now();
    const due = (part: PartTimes, maxAgeMs: number): boolean =>
      !(part.readAt !== null && isRecent(part.readAt, now, maxAgeMs)) &&
      !(part.triedAt !== null && isRecent(part.triedAt, now, this.#maxAgeMs));
    const summaryMaxAgeMs = freshSummary || this.#ports.repository.capacityBlocked?.() === true
      ? this.#maxAgeMs
      : this.#summaryMaxAgeMs;
    return Object.freeze({
      overlay: force || due(this.#times?.overlay ?? NEVER, this.#maxAgeMs),
      summary: due(this.#times?.summary ?? NEVER, summaryMaxAgeMs),
    });
  }

  /** Takes up the times kept by an earlier background, once for each account session. */
  #loadTimes(scope: AccountScope): Promise<void> {
    const key = scopeKey(scope);
    if (this.#times?.scope === key) return Promise.resolve();
    if (this.#timesLoading?.scope === key) return this.#timesLoading.promise;
    const promise = this.#readTimes(scope).then((times) => {
      this.#times = { scope: key, ...times };
    }).finally(() => {
      if (this.#timesLoading?.promise === promise) this.#timesLoading = null;
    });
    this.#timesLoading = Object.freeze({ scope: key, promise });
    return promise;
  }

  async #readTimes(
    scope: AccountScope,
  ): Promise<Readonly<{ overlay: PartTimes; summary: PartTimes }>> {
    const generation = this.#invalidationGeneration;
    const never = Object.freeze({ overlay: NEVER, summary: NEVER });
    try {
      await this.#timesTail;
      const stored = await this.#ports.times?.read() as Partial<ProjectionTimes> | null | undefined;
      // Times are only worth what's kept with them.
      const data = await this.#ports.repository.read();
      if (
        typeof stored !== "object" ||
        stored === null ||
        stored.version !== 1 ||
        stored.accountId !== scope.accountId ||
        stored.epoch !== scope.epoch ||
        data === null ||
        !sameAccountScope(data.scope, scope)
      ) return never;
      const part = (held: boolean, at: unknown): PartTimes =>
        held ? Object.freeze({ readAt: storedTime(at), triedAt: null }) : NEVER;
      return Object.freeze({
        overlay: part(
          data.overlay !== null && generation === this.#invalidationGeneration,
          stored.overlayAt,
        ),
        summary: part(data.summary !== null, stored.summaryAt),
      });
    } catch {
      return never;
    }
  }

  #keepTimes(scope: AccountScope): void {
    const times = this.#times;
    if (times === null || times.scope !== scopeKey(scope)) return;
    const kept: ProjectionTimes = Object.freeze({
      version: 1,
      accountId: scope.accountId,
      epoch: scope.epoch,
      overlayAt: times.overlay.readAt,
      summaryAt: times.summary.readAt,
    });
    this.#changeTimes((port) => port.write(kept));
  }

  #changeTimes(change: (times: ProjectionTimesPort) => Promise<void>): void {
    const times = this.#ports.times;
    if (times === undefined) return;
    this.#timesTail = this.#timesTail.then(() => change(times)).catch(() => undefined);
  }

  async #refresh(
    scope: AccountScope,
    generation: number,
    asks: ProjectionAsk,
  ): Promise<AccountProjectionRefreshResult> {
    let reservation = this.#ports.repository.reserveOverlayWrite();
    let fetched = await this.#ports.session.executeAuthenticated((credential) =>
      this.#ports.api.load(credential, asks)
    );
    if (fetched.kind === "auth_rejected" && fetched.recovery === "connected") {
      reservation = this.#ports.repository.reserveOverlayWrite();
      fetched = await this.#ports.session.executeAuthenticated((credential) =>
        this.#ports.api.load(credential, asks)
      );
    }
    if (fetched.kind === "auth_rejected") return { kind: "auth_expired" };
    if (fetched.kind === "stale") return { kind: "stale" };
    if (fetched.kind !== "published") return { kind: "unavailable" };
    if (!sameAccountScope(this.#ports.session.publicationScope(), scope)) {
      return { kind: "stale" };
    }

    const answered = fetched.value.summary;
    const otherAccount = answered.kind === "value" && answered.value.accountId !== scope.accountId;
    if (otherAccount || (fetched.value.overlay.kind !== "value" && answered.kind !== "value")) {
      // Nothing here says the key is still good for this account.
      await this.#ports.session.confirm?.();
      if (!sameAccountScope(this.#ports.session.publicationScope(), scope)) {
        return { kind: "unavailable" };
      }
    } else {
      this.#ports.session.noteAccepted?.(scope);
    }

    let overlay: "published" | "stale" | "invalid" | "unavailable" | "not_asked";
    if (fetched.value.overlay.kind === "not_asked") {
      overlay = "not_asked";
    } else if (fetched.value.overlay.kind === "value") {
      try {
        const result = await this.#ports.repository.publishOverlay(
          scope,
          fetched.value.overlay.value,
          reservation,
        );
        overlay = result.kind === "published"
          ? "published"
          : result.kind === "stale_write"
            ? "stale"
            : result.kind === "invalid_model"
              ? "invalid"
              : "stale";
      } catch {
        overlay = "unavailable";
      }
    } else {
      overlay = fetched.value.overlay.kind === "invalid_response"
        ? "invalid"
        : "unavailable";
    }

    let summary: "published" | "invalid" | "unavailable" | "not_asked";
    if (fetched.value.summary.kind === "not_asked") {
      summary = "not_asked";
    } else if (fetched.value.summary.kind === "value") {
      if (fetched.value.summary.value.accountId !== scope.accountId) {
        summary = "invalid";
      } else {
        try {
          const result = await this.#ports.repository.publishSummary(
            scope,
            fetched.value.summary.value.value,
          );
          summary = result.kind === "published"
            ? "published"
            : result.kind === "invalid_model"
              ? "invalid"
              : "unavailable";
        } catch {
          summary = "unavailable";
        }
      }
    } else {
      summary = fetched.value.summary.kind === "invalid_response"
        ? "invalid"
        : "unavailable";
    }

    const times = this.#times;
    if (
      sameAccountScope(this.#ports.session.displayScope(), scope) &&
      times?.scope === scopeKey(scope) &&
      // A part asked for on its own and refused waits its turn. When both were, the next page asks.
      (overlay === "published" || summary === "published" || !asks.overlay || !asks.summary)
    ) {
      const at = this.#ports.clock.now();
      const after = (part: PartTimes, result: string): PartTimes => result === "not_asked"
        ? part
        : Object.freeze(result === "published"
          ? { readAt: at, triedAt: null }
          : { readAt: part.readAt, triedAt: at });
      if (generation === this.#invalidationGeneration) times.overlay = after(times.overlay, overlay);
      times.summary = after(times.summary, summary);
      this.#keepTimes(scope);
    }
    return Object.freeze({ kind: "refreshed", overlay, summary });
  }
}
