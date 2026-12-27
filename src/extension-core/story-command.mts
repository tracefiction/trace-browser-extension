import {
  sameAccountScope,
  type AccountScope,
} from "./session-model.mjs";
import type {
  AuthenticatedEffectResult,
  AuthenticatedExecutionResult,
} from "./session-service.mjs";
import type { LibraryOverlayEntry } from "./account-data.mjs";

export type StoryHostKind = "ao3" | "ffn";
export type StoryTrackIntent = "ensure_saved" | "record_progress";

export type StorySaveMode = "bounded_manual" | "normal_automatic";

export type StoryDispatch =
  | "never_sent"
  | "refused"
  | "sent_unconfirmed"
  | "confirmed";

export interface StoryCommandEvidence {
  readonly result: StoryCommandResult;
  readonly dispatch: StoryDispatch;
}

export type StoryPresence =
  | { readonly kind: "found"; readonly confirmation: ConfirmedStorySave }
  | { readonly kind: "unknown" };

/** When a save kept for later was made: the time, and the minutes the reader's zone was ahead of UTC then. */
export type KeptMoment = Readonly<{ at: number; utcOffset: number }>;

export interface StoryTrackCommand {
  readonly mode?: StorySaveMode;
  readonly intent: StoryTrackIntent;
  readonly hostKind: StoryHostKind;
  readonly workKey: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly progress?: Readonly<{
    readonly current: number;
    readonly total: number | null;
  }>;
  readonly handoffId?: string;
  readonly ffnAuthorId?: string;
  readonly kept?: KeptMoment;
}

export interface ConfirmedStorySave {
  readonly workKey: string;
  readonly entryId: string;
  readonly entry: LibraryOverlayEntry;
  readonly syncVersion: string;
  readonly summaryKnown?: boolean;
  readonly askWhenRead?: boolean;
}

export type StoryCommandFailure =
  | "not_authenticated"
  | "auth_expired"
  | "free_limit_reached"
  | "rate_limited"
  | "invalid_request"
  | "invalid_response"
  | "confirmation_missing"
  | "unavailable"
  | "stale";

export type StoryCommandResult =
  | {
      readonly kind: "confirmed";
      readonly intent: StoryTrackIntent;
      readonly confirmation: ConfirmedStorySave;
      readonly source: "preflight" | "mutation" | "reconciliation";
      readonly projection: "published" | "unavailable";
      readonly receipt: "published" | "unavailable" | "not_applicable";
      readonly handoff: "cleared" | "unavailable" | "not_present";
    }
  | { readonly kind: "failed"; readonly reason: StoryCommandFailure };

export type StoryLookupOutcome =
  | { readonly kind: "found"; readonly confirmation: ConfirmedStorySave }
  | { readonly kind: "absent" }
  | { readonly kind: "invalid_response" }
  | { readonly kind: "unavailable" };

export type StoryMutationOutcome =
  | { readonly kind: "confirmed"; readonly confirmation: ConfirmedStorySave }
  | {
      readonly kind: "rejected";
      readonly reason: "free_limit_reached" | "rate_limited" | "invalid_request";
    }
  | { readonly kind: "invalid_response" }
  | { readonly kind: "uncertain" };

export interface StoryCommandApiPort {
  lookup(
    credential: string,
    workKey: string,
  ): Promise<AuthenticatedEffectResult<StoryLookupOutcome>>;
  track(
    credential: string,
    command: StoryTrackCommand,
  ): Promise<AuthenticatedEffectResult<StoryMutationOutcome>>;
}

export interface AuthenticatedStoryCommandPort {
  publicationScope(): AccountScope | null;
  /** Settles once a refused key has been replaced. There's no account until then. */
  refreshed?(): Promise<void>;
  executeAuthenticated<T>(
    effect: (credential: string) => Promise<AuthenticatedEffectResult<T>>,
  ): Promise<AuthenticatedExecutionResult<T>>;
}

export type StoryProjectionResult =
  | { readonly kind: "published" }
  | {
      readonly kind:
        | "rejected_scope"
        | "invalid_model"
        | "stale_write"
        | "unavailable";
    };

export interface StoryProjectionPort {
  publishConfirmed(
    scope: AccountScope,
    confirmation: ConfirmedStorySave,
  ): Promise<StoryProjectionResult>;
}

export interface StorySaveReceiptPort {
  prepareSaveReceipt?(accountID: string): Promise<Readonly<Record<string, unknown>> | undefined>;
  publishSaveReceipt(receipt: Readonly<{
    hostKind: StoryHostKind;
    action: "quick_add" | "read";
    at: number;
    handoffId?: string;
    accountID: string;
    entryID: string;
    workKey: string;
    source: "preflight" | "mutation" | "reconciliation";
    mode?: StorySaveMode;
    context?: Readonly<Record<string, unknown>>;
  }>): Promise<boolean>;
}

export interface PendingStoryHandoffPort {
  clearExpected(handoffId: string): Promise<boolean>;
}

/**
 * A cheap check that a story is not in the Library. It answers true only when
 * the server says the story is absent; any other answer means "ask the full
 * Library", so a save never skips the already-saved check on a guess.
 */
export interface StoryAbsencePort {
  absent(workKey: string): Promise<boolean>;
}

export interface StoryCommandClock {
  now(): number;
}

interface StoryCommandPorts {
  readonly session: AuthenticatedStoryCommandPort;
  readonly api: StoryCommandApiPort;
  readonly projection: StoryProjectionPort;
  readonly receipt: StorySaveReceiptPort;
  readonly handoff: PendingStoryHandoffPort;
  readonly clock: StoryCommandClock;
  readonly absence?: StoryAbsencePort;
}

function failure(reason: StoryCommandFailure): StoryCommandResult {
  return Object.freeze({ kind: "failed", reason });
}

function executionFailure<T>(
  result: Exclude<AuthenticatedExecutionResult<T>, { readonly kind: "published" }>,
): StoryCommandResult {
  if (result.kind === "stale") return failure("stale");
  if (result.kind === "auth_rejected") return failure("auth_expired");
  return failure("not_authenticated");
}

export function confirmationSatisfiesStoryCommand(
  command: StoryTrackCommand,
  confirmation: ConfirmedStorySave,
): boolean {
  if (confirmation.workKey !== command.workKey) return false;
  if (command.intent === "ensure_saved") return true;
  const target = command.progress;
  const chapters = confirmation.entry.chapters;
  if (target === undefined || chapters === undefined) return false;
  if (chapters.current < target.current) return false;
  return (
    target.total === null ||
    (chapters.total !== null && chapters.total >= target.total)
  );
}

export class StoryCommandService {
  readonly #ports: StoryCommandPorts;
  #tail: Promise<void> = Promise.resolve();

  constructor(ports: StoryCommandPorts) {
    this.#ports = ports;
  }

  execute(command: StoryTrackCommand): Promise<StoryCommandResult> {
    return this.executeWithEvidence(command).then(({ result }) => result);
  }

  executeWithEvidence(
    command: StoryTrackCommand,
    observer?: { beforeWrite?(): Promise<void> | void },
  ): Promise<StoryCommandEvidence> {
    const ownedCommand = { ...command, payload: { ...command.payload } };
    return this.#withLock(async () => {
      const write = {
        handedOver: false,
        refused: false,
        before: async (): Promise<void> => {
          try { await observer?.beforeWrite?.(); } catch { }
        },
      };
      const result = await this.#execute(ownedCommand, write);
      const dispatch: StoryDispatch = result.kind === "confirmed"
        ? "confirmed"
        : !write.handedOver
          ? "never_sent"
          : write.refused
            ? "refused"
            : "sent_unconfirmed";
      return Object.freeze({ result, dispatch });
    });
  }

  async presence(workKey: string): Promise<StoryPresence> {
    const unknown: StoryPresence = Object.freeze({ kind: "unknown" });
    const scope = this.#ports.session.publicationScope();
    if (scope === null) return unknown;
    let lookup: AuthenticatedExecutionResult<StoryLookupOutcome>;
    try {
      lookup = await this.#lookup(workKey, true);
    } catch {
      return unknown;
    }
    if (
      lookup.kind !== "published" ||
      lookup.value.kind !== "found" ||
      lookup.value.confirmation.workKey !== workKey ||
      !sameAccountScope(this.#ports.session.publicationScope(), scope)
    ) {
      return unknown;
    }
    return Object.freeze({ kind: "found", confirmation: lookup.value.confirmation });
  }

  async #execute(
    command: StoryTrackCommand,
    write: { handedOver: boolean; refused: boolean; before(): Promise<void> },
  ): Promise<StoryCommandResult> {
    await this.#ports.session.refreshed?.();
    const scope = this.#ports.session.publicationScope();
    if (scope === null) return failure("not_authenticated");

    let context: Readonly<Record<string, unknown>> | undefined;
    try { context = await this.#ports.receipt.prepareSaveReceipt?.(scope.accountId); }
    catch { }
    if (!sameAccountScope(this.#ports.session.publicationScope(), scope)) return failure("stale");
    if (command.intent === "ensure_saved" && !(await this.#knownAbsent(command.workKey))) {
      const lookup = await this.#lookup(command.workKey, true);
      if (lookup.kind !== "published") return executionFailure(lookup);
      if (
        lookup.value.kind === "found" &&
        confirmationSatisfiesStoryCommand(command, lookup.value.confirmation)
      ) {
        return this.#finalize(scope, command, lookup.value.confirmation, "preflight", context);
      }
      if (lookup.value.kind === "invalid_response") return failure("invalid_response");
      if (lookup.value.kind === "unavailable") return failure("unavailable");
    }
    // The absence check and the Library read both wait on the network; the account may have
    // changed meanwhile, so never save into a scope that is no longer the one this Add began in.
    if (!sameAccountScope(this.#ports.session.publicationScope(), scope)) return failure("stale");

    const { mode: stampedMode, ...unstamped } = command;
    void stampedMode;
    const trackCommand = { ...unstamped };
    const track = async (credential: string) => {
      const { attempt_id: ignored, ...payload } = command.payload;
      const id = context?.setupAttemptID;
      const expiresAt = context?.setupAttemptExpiresAt;
      const now = this.#ports.clock.now();
      const valid = sameAccountScope(this.#ports.session.publicationScope(), scope) &&
        typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id) &&
        typeof expiresAt === "number" && Number.isFinite(expiresAt) &&
        expiresAt > now && expiresAt - now <= 86_400_000;
      trackCommand.payload = { ...payload, ...(valid ? { attempt_id: id.toLowerCase() } : {}) };
      write.handedOver = true;
      write.refused = false;
      await write.before();
      return this.#ports.api.track(credential, trackCommand).then((outcome) => {
        write.refused =
          outcome.kind === "auth_rejected" ||
          (outcome.kind === "success" && outcome.value.kind === "rejected");
        return outcome;
      });
    };
    let mutation = await this.#ports.session.executeAuthenticated(track);
    if (
      mutation.kind === "auth_rejected" &&
      mutation.recovery === "connected"
    ) {
      if (command.intent === "ensure_saved") {
        const lookup = await this.#lookup(command.workKey, false);
        if (lookup.kind !== "published") return executionFailure(lookup);
        if (
          lookup.value.kind === "found" &&
          confirmationSatisfiesStoryCommand(command, lookup.value.confirmation)
        ) {
          return this.#finalize(scope, command, lookup.value.confirmation, "preflight", context);
        }
        if (lookup.value.kind === "invalid_response") return failure("invalid_response");
        if (lookup.value.kind === "unavailable") return failure("unavailable");
      }
      mutation = await this.#ports.session.executeAuthenticated(track);
    }
    if (mutation.kind !== "published") return executionFailure(mutation);
    if (mutation.value.kind === "confirmed") {
      if (!confirmationSatisfiesStoryCommand(command, mutation.value.confirmation)) {
        return failure("confirmation_missing");
      }
      return this.#finalize(scope, command, mutation.value.confirmation, "mutation", context);
    }
    if (mutation.value.kind === "rejected") return failure(mutation.value.reason);
    if (mutation.value.kind === "invalid_response") return failure("invalid_response");

    const reconciliation = await this.#lookup(command.workKey, false);
    if (reconciliation.kind !== "published") return executionFailure(reconciliation);
    if (
      reconciliation.value.kind === "found" &&
      confirmationSatisfiesStoryCommand(
        command,
        reconciliation.value.confirmation,
      )
    ) {
      return this.#finalize(
        scope,
        command,
        reconciliation.value.confirmation,
        "reconciliation", context,
      );
    }
    if (reconciliation.value.kind === "invalid_response") {
      return failure("invalid_response");
    }
    return failure(
      reconciliation.value.kind === "unavailable"
        ? "unavailable"
        : "confirmation_missing",
    );
  }

  async #knownAbsent(workKey: string): Promise<boolean> {
    const absence = this.#ports.absence;
    if (absence === undefined) return false;
    try {
      return (await absence.absent(workKey)) === true;
    } catch {
      return false;
    }
  }

  async #lookup(
    workKey: string,
    allowAuthRecovery: boolean,
  ): Promise<AuthenticatedExecutionResult<StoryLookupOutcome>> {
    let result = await this.#ports.session.executeAuthenticated((credential) =>
      this.#ports.api.lookup(credential, workKey)
    );
    if (
      allowAuthRecovery &&
      result.kind === "auth_rejected" &&
      result.recovery === "connected"
    ) {
      result = await this.#ports.session.executeAuthenticated((credential) =>
        this.#ports.api.lookup(credential, workKey)
      );
    }
    return result;
  }

  async #finalize(
    scope: AccountScope,
    command: StoryTrackCommand,
    confirmation: ConfirmedStorySave,
    source: "preflight" | "mutation" | "reconciliation",
    context?: Readonly<Record<string, unknown>>,
  ): Promise<StoryCommandResult> {
    if (
      confirmation.workKey !== command.workKey ||
      !sameAccountScope(this.#ports.session.publicationScope(), scope)
    ) {
      return failure("stale");
    }

    let projection: StoryProjectionResult;
    try {
      projection = await this.#ports.projection.publishConfirmed(scope, confirmation);
    } catch {
      projection = { kind: "unavailable" };
    }
    if (projection.kind === "rejected_scope") return failure("stale");
    if (projection.kind === "stale_write") return failure("stale");
    if (projection.kind === "invalid_model") return failure("invalid_response");
    if (!sameAccountScope(this.#ports.session.publicationScope(), scope)) {
      return failure("stale");
    }

    let receipt: "published" | "unavailable";
    try {
      receipt = await this.#ports.receipt.publishSaveReceipt({
        accountID: scope.accountId, entryID: confirmation.entryId,
        workKey: confirmation.workKey, source,
        ...(command.mode === undefined ? {} : { mode: command.mode }),
        ...(context === undefined ? {} : { context }),
        hostKind: command.hostKind,
        action: command.intent === "ensure_saved" ? "quick_add" : "read",
        at: this.#ports.clock.now(),
        ...(command.handoffId === undefined ? {} : { handoffId: command.handoffId }),
      })
        ? "published"
        : "unavailable";
    } catch {
      receipt = "unavailable";
    }

    let handoff: "cleared" | "unavailable" | "not_present" = "not_present";
    if (command.intent === "ensure_saved" && command.handoffId !== undefined) {
      try {
        handoff = await this.#ports.handoff.clearExpected(command.handoffId)
          ? "cleared"
          : "unavailable";
      } catch {
        handoff = "unavailable";
      }
    }

    return Object.freeze({
      kind: "confirmed",
      intent: command.intent,
      confirmation,
      source,
      projection: projection.kind === "published" ? "published" : "unavailable",
      receipt,
      handoff,
    });
  }

  async #withLock<T>(work: () => Promise<T>): Promise<T> {
    const previous = this.#tail;
    let release = (): void => {};
    this.#tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await work();
    } finally {
      release();
    }
  }
}
