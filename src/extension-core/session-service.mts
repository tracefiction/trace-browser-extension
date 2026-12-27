import {
  INITIAL_SESSION_ENVELOPE,
  INITIAL_SESSION_MODEL,
  SESSION_ENVELOPE_VERSION,
  parseSessionEnvelope,
  reduceSession,
  sameAccountScope,
  toSessionSnapshot,
  type AccountScope,
  type ParsedEnvelope,
  type SessionEnvelope,
  type SessionEvent,
  type SessionModel,
  type SessionSnapshot,
} from "./session-model.mjs";

export type CredentialAcquisition =
  | { readonly kind: "credential"; readonly credential: string }
  | { readonly kind: "absent" }
  | { readonly kind: "cancelled" }
  | { readonly kind: "unavailable" };

export type VerificationResult =
  | { readonly kind: "verified"; readonly accountId: string }
  | { readonly kind: "rejected" }
  | { readonly kind: "account_unavailable" }
  | { readonly kind: "invalid_response" }
  | { readonly kind: "unavailable" };

export type AuthenticatedEffectResult<T> =
  | { readonly kind: "success"; readonly value: T }
  | { readonly kind: "auth_rejected" }
  | { readonly kind: "unavailable" };

export type AuthenticatedExecutionResult<T> =
  | { readonly kind: "published"; readonly value: T }
  | { readonly kind: "stale" | "unavailable" }
  | {
      readonly kind: "auth_rejected";
      readonly recovery: "connected" | "reconnect_required" | "stale";
    };

export type SessionActionResult =
  | {
      readonly kind: "completed";
      readonly state: "signed_out" | "connected" | "reconnect_required";
    }
  | { readonly kind: "ignored" | "stale" | "storage_error" | "unavailable" };

export interface SessionStoragePort {
  read(): Promise<unknown | null>;
  write(envelope: SessionEnvelope): Promise<void>;
}

export interface CredentialPort {
  acquire(purpose: "connect" | "refresh"): Promise<CredentialAcquisition>;
  cancelAcquisition?(): void;
  load(reference: string): Promise<string | null>;
  storeUnique(credential: string, epoch: number): Promise<string>;
  delete(reference: string): Promise<void>;
  clearAll(): Promise<void>;
}

export interface SessionApiPort {
  verifyCredential(credential: string): Promise<VerificationResult>;
}

export type DiagnosticCode =
  | "session_state_changed"
  | "storage_read_failed"
  | "storage_write_failed"
  | "credential_cleanup_failed"
  | "credential_provider_failed"
  | "verification_failed"
  | "stale_effect_discarded";

export interface DiagnosticEvent {
  readonly code: DiagnosticCode;
  readonly state: SessionModel["state"];
  readonly epoch: number;
}

export interface DiagnosticsPort {
  record(event: DiagnosticEvent): void;
}

/** Keeps when Trace last accepted the session's key, across background restarts. */
export interface SessionCheckPort {
  read(): Promise<unknown | null>;
  write(check: SessionCheck): Promise<void>;
  clear(): Promise<void>;
}

export interface SessionServicePorts {
  readonly storage: SessionStoragePort;
  readonly checks?: SessionCheckPort;
  readonly clock?: { now(): number };
  readonly credentials: CredentialPort;
  readonly api: SessionApiPort;
  readonly diagnostics: DiagnosticsPort;
}

export interface SessionCheck {
  readonly version: 1;
  readonly accountId: string;
  readonly epoch: number;
  readonly credentialRef: string;
  readonly at: number;
}

/** Whether something done at `at` is less than `maxAgeMs` old. A time in the future never is. */
export function isRecent(at: number, now: number, maxAgeMs: number): boolean {
  const age = now - at;
  return age >= 0 && age < maxAgeMs;
}

interface PersistedVerificationPlan {
  readonly epoch: number;
  readonly credentialRef: string;
  readonly expectedAccountId: string | null;
  readonly rejectionPolicy: "reconnect" | "refresh";
}

interface RefreshPlan {
  readonly epoch: number;
  readonly expectedAccountId: string;
  readonly oldCredentialRef: string;
  readonly reason: "expiry" | "rejection";
}

const CAPABILITY_MARKER = Symbol("trace.extension.session-capability");

interface ExecutionCapability {
  readonly [CAPABILITY_MARKER]: true;
  readonly accountId: string;
  readonly epoch: number;
  readonly credential: string;
}

function disconnectedEnvelope(epoch: number): SessionEnvelope {
  return Object.freeze({
    version: SESSION_ENVELOPE_VERSION,
    epoch,
    desired: "disconnected",
    accountId: null,
    credentialRef: null,
  });
}

function connectedEnvelope(
  epoch: number,
  credentialRef: string | null,
  accountId: string | null,
): SessionEnvelope {
  return Object.freeze({
    version: SESSION_ENVELOPE_VERSION,
    epoch,
    desired: "connected",
    accountId,
    credentialRef,
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function normalizeAcquisition(value: unknown): CredentialAcquisition {
  if (!isRecord(value)) return { kind: "unavailable" };
  if (value.kind === "credential") {
    return isNonEmpty(value.credential)
      ? { kind: "credential", credential: value.credential }
      : { kind: "unavailable" };
  }
  if (value.kind === "absent" || value.kind === "cancelled" || value.kind === "unavailable") {
    return { kind: value.kind };
  }
  return { kind: "unavailable" };
}

function normalizeVerification(value: unknown): VerificationResult {
  if (!isRecord(value)) return { kind: "invalid_response" };
  if (value.kind === "verified") {
    return isNonEmpty(value.accountId)
      ? { kind: "verified", accountId: value.accountId }
      : { kind: "invalid_response" };
  }
  if (
    value.kind === "rejected" ||
    value.kind === "account_unavailable" ||
    value.kind === "invalid_response" ||
    value.kind === "unavailable"
  ) {
    return { kind: value.kind };
  }
  return { kind: "invalid_response" };
}

function normalizeEffectResult<T>(value: unknown): AuthenticatedEffectResult<T> {
  if (!isRecord(value)) return { kind: "unavailable" };
  if (value.kind === "success" && Object.hasOwn(value, "value")) {
    return { kind: "success", value: value.value as T };
  }
  if (value.kind === "auth_rejected" || value.kind === "unavailable") {
    return { kind: value.kind };
  }
  return { kind: "unavailable" };
}

function createCapability(
  accountId: string,
  epoch: number,
  credential: string,
): ExecutionCapability {
  return Object.freeze({
    [CAPABILITY_MARKER]: true as const,
    accountId,
    epoch,
    credential,
  });
}

export class SessionService {
  readonly #ports: SessionServicePorts;
  #model: SessionModel = INITIAL_SESSION_MODEL;
  #envelope: SessionEnvelope = INITIAL_SESSION_ENVELOPE;
  #reservation = 0;
  #capability: ExecutionCapability | null = null;
  #activeAcquisitionEpoch: number | null = null;
  #lockTail: Promise<void> = Promise.resolve();
  #initialization: Promise<PersistedVerificationPlan | null> | null = null;
  #start: Promise<SessionSnapshot> | null = null;
  #providerSynchronization: Promise<SessionActionResult> | null = null;
  // Connected on the strength of an earlier check: Trace hasn't answered this
  // background yet.
  #resumedAt: number | null = null;
  #resumeLost = false;
  #confirmation: Promise<void> | null = null;
  #refreshing: Promise<SessionActionResult> | null = null;
  #checkTail: Promise<void> = Promise.resolve();

  constructor(ports: SessionServicePorts) {
    this.#ports = ports;
  }

  snapshot(): SessionSnapshot {
    return toSessionSnapshot(this.#model);
  }

  hasVerifiedAccount(): boolean {
    return this.#envelope.accountId !== null;
  }

  publicationScope(): AccountScope | null {
    return this.#copyScope(this.#model.publicationScope);
  }

  displayScope(): AccountScope | null {
    return this.#copyScope(this.#model.displayScope);
  }

  /**
   * Starts the session. With `maxCheckAgeMs`, an account Trace accepted less
   * than that long ago is taken up again without asking; a later call that
   * needs a more recent check asks then.
   */
  async start(maxCheckAgeMs = 0): Promise<SessionSnapshot> {
    this.#start ??= this.#startOnce(maxCheckAgeMs);
    await this.#start;
    await this.confirm(maxCheckAgeMs);
    await this.refreshed();
    return this.snapshot();
  }

  /** Settles once a refused key has been replaced or given up. */
  async refreshed(): Promise<void> {
    await this.#refreshing?.catch(() => undefined);
  }

  /** Whether the session was taken up again and Trace hasn't been asked since. */
  isResumed(): boolean {
    return this.#resumedAt !== null;
  }

  /** Whether a session taken up again then couldn't reach Trace. Answers once. */
  takeResumeLost(): boolean {
    const lost = this.#resumeLost;
    this.#resumeLost = false;
    return lost;
  }

  /** Asks Trace about a session taken up again, unless its check is recent enough. */
  async confirm(maxCheckAgeMs = 0): Promise<void> {
    if (this.#resumedAt === null || isRecent(this.#resumedAt, this.#now(), maxCheckAgeMs)) return;
    this.#confirmation ??= this.#confirmOnce().finally(() => {
      this.#confirmation = null;
    });
    await this.#confirmation;
  }

  /** Trace has just answered the session's key, so the check is as good as new. */
  noteAccepted(scope: AccountScope): void {
    const capability = this.#capability;
    if (
      capability === null ||
      capability.accountId !== scope.accountId ||
      capability.epoch !== scope.epoch ||
      !this.#isCurrentCapability(capability)
    ) return;
    this.#resumedAt = null;
    this.#keepCheck();
  }

  async connect(): Promise<SessionActionResult> {
    await this.#ensureInitialized();
    const start = await this.#withLock(async () => {
      if (this.#model.state !== "signed_out") return null;
      const epoch = this.#reserveNextEpoch();
      const persisted = await this.#persist(disconnectedEnvelope(epoch));
      if (!persisted) return { epoch, persisted: false as const };
      this.#transition({ type: "connecting", epoch });
      this.#activeAcquisitionEpoch = epoch;
      return { epoch, persisted: true as const };
    });

    if (start === null) return { kind: "ignored" };
    if (!start.persisted) return { kind: "storage_error" };

    let acquisition: CredentialAcquisition;
    try {
      acquisition = normalizeAcquisition(
        await this.#ports.credentials.acquire("connect"),
      );
    } catch {
      this.#record("credential_provider_failed");
      acquisition = { kind: "unavailable" };
    }
    if (acquisition.kind === "unavailable") {
      this.#record("credential_provider_failed");
    }

    if (acquisition.kind === "cancelled") {
      return this.#disconnectInternal(true, start.epoch);
    }
    if (acquisition.kind !== "credential") {
      const reason = acquisition.kind === "absent"
        ? "credential_absent" as const
        : "provider_unavailable" as const;
      return this.#withLock(async () => {
        if (!this.#isCurrentAcquisition(start.epoch)) return { kind: "stale" };
        this.#activeAcquisitionEpoch = null;
        this.#transition({ type: "signed_out", epoch: start.epoch, reason });
        return { kind: "unavailable" };
      });
    }

    const stillCurrent = await this.#withLock(async () => this.#isCurrentAcquisition(start.epoch));
    if (!stillCurrent) {
      this.#record("stale_effect_discarded");
      return { kind: "stale" };
    }

    let credentialRef: string;
    try {
      credentialRef = await this.#ports.credentials.storeUnique(
        acquisition.credential,
        start.epoch,
      );
      if (!isNonEmpty(credentialRef)) throw new TypeError("empty credential reference");
    } catch {
      this.#record("credential_provider_failed");
      return this.#withLock(async () => {
        if (!this.#isCurrentAcquisition(start.epoch)) return { kind: "stale" };
        this.#activeAcquisitionEpoch = null;
        this.#transition({
          type: "signed_out",
          epoch: start.epoch,
          reason: "provider_unavailable",
        });
        return { kind: "unavailable" };
      });
    }

    const admission = await this.#withLock(async () => {
      if (!this.#isCurrentAcquisition(start.epoch)) {
        this.#scheduleCredentialDelete(credentialRef);
        return "stale" as const;
      }
      this.#activeAcquisitionEpoch = null;
      const persisted = await this.#persist(
        connectedEnvelope(start.epoch, credentialRef, null),
      );
      if (!persisted) {
        this.#scheduleCredentialDelete(credentialRef);
        return "storage_error" as const;
      }
      this.#transition({ type: "verifying", epoch: start.epoch, accountId: null });
      return "admitted" as const;
    });
    if (admission !== "admitted") {
      this.#record("stale_effect_discarded");
      return { kind: admission };
    }

    return this.#verifyCredential({
      epoch: start.epoch,
      credentialRef,
      expectedAccountId: null,
      rejectionPolicy: "reconnect",
    }, acquisition.credential);
  }

  async cancelConnect(): Promise<SessionActionResult> {
    await this.#ensureInitialized();
    return this.#disconnectInternal(true);
  }

  async disconnect(): Promise<SessionActionResult> {
    await this.#ensureInitialized();
    return this.#disconnectInternal(false);
  }

  async reconnect(): Promise<SessionActionResult> {
    const disconnected = await this.disconnect();
    if (disconnected.kind !== "completed" || disconnected.state !== "signed_out") {
      return disconnected;
    }
    return this.connect();
  }

  synchronizeProviderCredential(): Promise<SessionActionResult> {
    if (this.#providerSynchronization !== null) {
      return this.#providerSynchronization;
    }
    const operation = this.#synchronizeProviderCredentialOnce();
    this.#providerSynchronization = operation;
    void operation.then(
      () => {
        if (this.#providerSynchronization === operation) {
          this.#providerSynchronization = null;
        }
      },
      () => {
        if (this.#providerSynchronization === operation) {
          this.#providerSynchronization = null;
        }
      },
    );
    return operation;
  }

  async retry(): Promise<SessionActionResult> {
    await this.#ensureInitialized();
    const storageRetry = await this.#withLock(async () => (
      this.#model.state === "degraded" && this.#model.reason === "storage_unavailable"
        ? { epoch: this.#reservation }
        : null
    ));
    if (storageRetry !== null) return this.#retryStorageRead(storageRetry.epoch);

    const plan = await this.#withLock(async (): Promise<PersistedVerificationPlan | null> => {
      if (
        this.#model.state !== "degraded" ||
        this.#envelope.desired !== "connected" ||
        this.#envelope.credentialRef === null
      ) {
        return null;
      }
      this.#transition({
        type: "verifying",
        epoch: this.#reservation,
        accountId: this.#envelope.accountId,
      });
      return {
        epoch: this.#reservation,
        credentialRef: this.#envelope.credentialRef,
        expectedAccountId: this.#envelope.accountId,
        rejectionPolicy: this.#envelope.accountId === null ? "reconnect" : "refresh",
      };
    });
    if (plan === null) return { kind: "ignored" };
    return this.#verifyPersisted(plan);
  }

  async refreshForExpiry(): Promise<SessionActionResult> {
    await this.#ensureInitialized();
    const capability = await this.#withLock(async () => this.#capability);
    if (capability === null) return { kind: "ignored" };
    return this.#refreshFromCapability(capability, "expiry");
  }

  async #synchronizeProviderCredentialOnce(): Promise<SessionActionResult> {
    await this.#ensureInitialized();
    await this.refreshed();
    const capability = await this.#withLock(async () => this.#capability);
    if (capability === null) {
      return this.#model.state === "signed_out"
        ? this.connect()
        : this.reconnect();
    }

    let acquisition: CredentialAcquisition;
    try {
      acquisition = normalizeAcquisition(
        await this.#ports.credentials.acquire("refresh"),
      );
    } catch {
      this.#record("credential_provider_failed");
      return { kind: "unavailable" };
    }
    if (acquisition.kind === "unavailable" || acquisition.kind === "cancelled") {
      this.#record("credential_provider_failed");
      return { kind: "unavailable" };
    }
    if (acquisition.kind === "absent") {
      return this.disconnect();
    }

    if (acquisition.credential === capability.credential) {
      return this.#withLock(async () =>
        this.#isCurrentCapability(capability)
          ? { kind: "completed", state: "connected" }
          : { kind: "stale" }
      );
    }

    let verification: VerificationResult;
    try {
      verification = normalizeVerification(
        await this.#ports.api.verifyCredential(acquisition.credential),
      );
    } catch {
      this.#record("verification_failed");
      return { kind: "unavailable" };
    }
    if (verification.kind === "unavailable" || verification.kind === "invalid_response") {
      this.#record("verification_failed");
      return { kind: "unavailable" };
    }
    if (verification.kind === "rejected" || verification.kind === "account_unavailable") {
      return this.disconnect();
    }

    if (verification.accountId !== capability.accountId) {
      return this.#switchToVerifiedProviderCredential(
        capability,
        acquisition.credential,
        verification.accountId,
      );
    }

    const stillCurrent = await this.#withLock(async () =>
      this.#isCurrentCapability(capability)
    );
    if (!stillCurrent) {
      this.#record("stale_effect_discarded");
      return { kind: "stale" };
    }

    let credentialRef: string;
    try {
      credentialRef = await this.#ports.credentials.storeUnique(
        acquisition.credential,
        capability.epoch,
      );
      if (!isNonEmpty(credentialRef)) throw new TypeError("empty credential reference");
    } catch {
      this.#record("credential_provider_failed");
      return { kind: "unavailable" };
    }

    const committed = await this.#commitSynchronizedCredential(
      capability,
      credentialRef,
      acquisition.credential,
    );
    if (committed.kind !== "completed" || committed.state !== "connected") {
      this.#scheduleCredentialDelete(credentialRef);
    }
    return committed;
  }

  async executeCurrentScope<T>(
    effect: (scope: AccountScope, isCurrent: () => Promise<boolean>) => Promise<T>,
  ): Promise<{ kind: "published"; value: T } | { kind: "stale" | "unavailable" }> {
    await this.#ensureInitialized();
    const capability = await this.#withLock(async () => this.#capability);
    if (capability === null) return { kind: "unavailable" };
    const isCurrent = () => this.#withLock(async () => this.#isCurrentCapability(capability));
    try {
      const value = await effect(Object.freeze({ accountId: capability.accountId,
        epoch: capability.epoch }), isCurrent);
      return await isCurrent() ? { kind: "published", value } : { kind: "stale" };
    } catch {
      return { kind: await isCurrent() ? "unavailable" : "stale" };
    }
  }

  async executeAuthenticated<T>(
    effect: (credential: string) => Promise<AuthenticatedEffectResult<T>>,
  ): Promise<AuthenticatedExecutionResult<T>> {
    await this.#ensureInitialized();
    if (this.#refreshing !== null) await this.refreshed();
    const capability = await this.#withLock(async () => this.#capability);
    if (capability === null) return { kind: "unavailable" };

    let result: AuthenticatedEffectResult<T>;
    try {
      result = normalizeEffectResult(await effect(capability.credential));
    } catch {
      result = { kind: "unavailable" };
    }

    if (result.kind === "success") {
      return this.#withLock(async () => {
        if (!this.#isCurrentCapability(capability)) {
          this.#record("stale_effect_discarded");
          return { kind: "stale" };
        }
        return { kind: "published", value: result.value };
      });
    }

    if (result.kind === "unavailable") {
      return this.#withLock(async () => {
        if (!this.#isCurrentCapability(capability)) return { kind: "stale" };
        this.#degradeCapability(capability);
        return { kind: "unavailable" };
      });
    }

    const refresh = await this.#refreshFromCapability(capability, "rejection");
    if (refresh.kind === "stale" || refresh.kind === "ignored") {
      // Another request had the same key refused first and may have replaced it.
      await this.refreshed();
      const replaced = this.publicationScope();
      return {
        kind: "auth_rejected",
        recovery: sameAccountScope(replaced, capability) ? "connected" : "stale",
      };
    }
    return {
      kind: "auth_rejected",
      recovery: this.#model.state === "connected" ? "connected" : "reconnect_required",
    };
  }

  #degradeCapability(capability: ExecutionCapability): void {
    const resumed = this.#resumedAt !== null;
    this.#capability = null;
    this.#transition({
      type: "degraded",
      epoch: capability.epoch,
      displayScope: { accountId: capability.accountId, epoch: capability.epoch },
      reason: "verification_unavailable",
    });
    if (resumed) this.#resumeLost = true;
  }

  async #startOnce(maxCheckAgeMs: number): Promise<SessionSnapshot> {
    const plan = await this.#ensureInitialized();
    if (plan !== null && !(await this.#resume(plan, maxCheckAgeMs))) {
      await this.#verifyPersisted(plan);
    }
    return this.snapshot();
  }

  async #resume(plan: PersistedVerificationPlan, maxCheckAgeMs: number): Promise<boolean> {
    const accountId = plan.expectedAccountId;
    if (accountId === null || maxCheckAgeMs <= 0 || this.#ports.checks === undefined) return false;
    let credential: string | null;
    let at: number;
    try {
      const check = await this.#ports.checks.read();
      if (
        !isRecord(check) ||
        check.version !== 1 ||
        check.accountId !== accountId ||
        check.epoch !== plan.epoch ||
        check.credentialRef !== plan.credentialRef ||
        typeof check.at !== "number" ||
        !isRecent(check.at, this.#now(), maxCheckAgeMs)
      ) return false;
      at = check.at;
      credential = await this.#ports.credentials.load(plan.credentialRef);
    } catch {
      return false;
    }
    if (!isNonEmpty(credential)) return false;
    const accepted = credential;
    return this.#withLock(async () => {
      // Something else moved the session on meanwhile: there's nothing to check.
      if (!this.#isCurrentEpoch(plan.epoch) || this.#model.state !== "verifying") return true;
      this.#capability = createCapability(accountId, plan.epoch, accepted);
      this.#transition({ type: "connected", scope: { accountId, epoch: plan.epoch } });
      this.#resumedAt = at;
      return true;
    });
  }

  async #confirmOnce(): Promise<void> {
    const capability = await this.#withLock(async () => this.#capability);
    if (capability === null || this.#resumedAt === null) return;
    let verification: VerificationResult;
    try {
      verification = normalizeVerification(
        await this.#ports.api.verifyCredential(capability.credential),
      );
    } catch {
      verification = { kind: "unavailable" };
    }
    if (verification.kind === "rejected") {
      await this.#refreshFromCapability(capability, "rejection");
      return;
    }
    const conflict = await this.#withLock(async () => {
      if (!this.#isCurrentCapability(capability)) return null;
      if (verification.kind === "unavailable") {
        this.#record("verification_failed");
        this.#degradeCapability(capability);
        return null;
      }
      if (verification.kind === "account_unavailable") return "account_unavailable" as const;
      if (verification.kind === "invalid_response") return "invalid_account_response" as const;
      if (verification.accountId !== capability.accountId) return "identity_conflict" as const;
      this.noteAccepted(capability);
      return null;
    });
    if (conflict !== null) await this.#clearCredentialReference(capability.epoch, conflict);
  }

  #now(): number {
    return this.#ports.clock?.now() ?? Date.now();
  }

  #keepCheck(): void {
    const { accountId, credentialRef, epoch } = this.#envelope;
    if (accountId === null || credentialRef === null) return;
    const check: SessionCheck = Object.freeze({
      version: 1,
      accountId,
      epoch,
      credentialRef,
      at: this.#now(),
    });
    this.#changeCheck((checks) => checks.write(check));
  }

  // In order, so an old check can't land after the session it was for has gone.
  #changeCheck(change: (checks: SessionCheckPort) => Promise<void>): void {
    const checks = this.#ports.checks;
    if (checks === undefined) return;
    this.#checkTail = this.#checkTail.then(() => change(checks)).catch(() => {
      this.#record("storage_write_failed");
    });
  }

  #ensureInitialized(): Promise<PersistedVerificationPlan | null> {
    this.#initialization ??= this.#initializeEnvelope();
    return this.#initialization;
  }

  async #initializeEnvelope(): Promise<PersistedVerificationPlan | null> {
    let raw: unknown;
    try {
      raw = await this.#ports.storage.read();
    } catch {
      return this.#withLock(async () => {
        this.#record("storage_read_failed");
        this.#transition({
          type: "degraded",
          epoch: this.#reservation,
          displayScope: null,
          reason: "storage_unavailable",
        });
        return null;
      });
    }

    const parsed = parseSessionEnvelope(raw);
    return this.#withLock(async () => this.#applyParsedEnvelope(parsed));
  }

  async #retryStorageRead(expectedEpoch: number): Promise<SessionActionResult> {
    let raw: unknown;
    try {
      raw = await this.#ports.storage.read();
    } catch {
      this.#record("storage_read_failed");
      return { kind: "unavailable" };
    }

    const parsed = parseSessionEnvelope(raw);
    const applied = await this.#withLock(async () => {
      if (
        this.#reservation !== expectedEpoch ||
        this.#model.state !== "degraded" ||
        this.#model.reason !== "storage_unavailable"
      ) {
        return { kind: "stale" as const, plan: null };
      }
      return { kind: "applied" as const, plan: this.#applyParsedEnvelope(parsed) };
    });
    if (applied.kind === "stale") return { kind: "stale" };
    if (applied.plan === null) {
      const state = this.#model.state;
      if (state === "signed_out" || state === "reconnect_required") {
        return { kind: "completed", state };
      }
      return { kind: "ignored" };
    }
    return this.#verifyPersisted(applied.plan);
  }

  #applyParsedEnvelope(parsed: ParsedEnvelope): PersistedVerificationPlan | null {
    if (parsed.kind === "missing") {
      this.#envelope = INITIAL_SESSION_ENVELOPE;
      this.#reservation = 0;
      this.#transition({ type: "signed_out", epoch: 0 });
      return null;
    }
    if (parsed.kind === "invalid") {
      this.#envelope = INITIAL_SESSION_ENVELOPE;
      this.#reservation = 0;
      this.#transition({
        type: "reconnect_required",
        epoch: 0,
        reason: parsed.reason,
      });
      return null;
    }

    this.#envelope = parsed.envelope;
    this.#reservation = parsed.envelope.epoch;
    if (parsed.envelope.desired === "disconnected") {
      this.#transition({ type: "signed_out", epoch: this.#reservation });
      return null;
    }
    if (parsed.envelope.credentialRef === null) {
      this.#transition({
        type: "reconnect_required",
        epoch: this.#reservation,
        reason: "credential_absent",
      });
      return null;
    }

    this.#transition({
      type: "verifying",
      epoch: this.#reservation,
      accountId: parsed.envelope.accountId,
    });
    return {
      epoch: this.#reservation,
      credentialRef: parsed.envelope.credentialRef,
      expectedAccountId: parsed.envelope.accountId,
      rejectionPolicy: parsed.envelope.accountId === null ? "reconnect" : "refresh",
    };
  }

  async #verifyPersisted(plan: PersistedVerificationPlan): Promise<SessionActionResult> {
    let credential: string | null;
    try {
      credential = await this.#ports.credentials.load(plan.credentialRef);
    } catch {
      this.#record("credential_provider_failed");
      return this.#degradeVerification(plan);
    }
    if (credential === null || !isNonEmpty(credential)) {
      return this.#clearCredentialReference(plan.epoch, "credential_absent");
    }
    return this.#verifyCredential(plan, credential);
  }

  async #verifyCredential(
    plan: PersistedVerificationPlan,
    credential: string,
  ): Promise<SessionActionResult> {
    let verification: VerificationResult;
    try {
      verification = normalizeVerification(
        await this.#ports.api.verifyCredential(credential),
      );
    } catch {
      verification = { kind: "unavailable" };
    }

    if (verification.kind === "unavailable") {
      this.#record("verification_failed");
      return this.#degradeVerification(plan);
    }

    if (verification.kind === "invalid_response") {
      return this.#clearCredentialReference(plan.epoch, "invalid_account_response");
    }

    if (verification.kind === "account_unavailable") {
      return this.#clearCredentialReference(plan.epoch, "account_unavailable");
    }

    if (verification.kind === "rejected") {
      if (plan.rejectionPolicy === "reconnect") {
        return this.#clearCredentialReference(plan.epoch, "credential_rejected");
      }
      const refreshPlan = await this.#withLock(async (): Promise<RefreshPlan | null> => {
        if (!this.#isCurrentEpoch(plan.epoch)) return null;
        return {
          epoch: plan.epoch,
          expectedAccountId: plan.expectedAccountId ?? "",
          oldCredentialRef: plan.credentialRef,
          reason: "rejection",
        };
      });
      if (refreshPlan === null) return { kind: "stale" };
      return this.#performRefresh(refreshPlan);
    }

    if (!isNonEmpty(verification.accountId)) {
      return this.#clearCredentialReference(plan.epoch, "identity_conflict");
    }

    if (
      plan.expectedAccountId !== null &&
      verification.accountId !== plan.expectedAccountId
    ) {
      return this.#clearCredentialReference(plan.epoch, "identity_conflict");
    }
    return this.#commitVerified(
      plan.epoch,
      plan.credentialRef,
      verification.accountId,
      credential,
    );
  }

  async #refreshFromCapability(
    capability: ExecutionCapability,
    reason: RefreshPlan["reason"],
  ): Promise<SessionActionResult> {
    // The app's key may be being taken up already. Asking for it twice would drop one of the two.
    while (this.#providerSynchronization !== null) {
      await this.#providerSynchronization.catch(() => undefined);
    }
    let refresh: Promise<SessionActionResult> | null = null;
    await this.#withLock(async () => {
      if (!this.#isCurrentCapability(capability)) return;
      if (this.#envelope.credentialRef === null) return;
      this.#capability = null;
      this.#transition({
        type: "verifying",
        epoch: capability.epoch,
        accountId: capability.accountId,
      });
      const operation = this.#performRefresh({
        epoch: capability.epoch,
        expectedAccountId: capability.accountId,
        oldCredentialRef: this.#envelope.credentialRef,
        reason,
      }).finally(() => {
        if (this.#refreshing === operation) this.#refreshing = null;
      });
      this.#refreshing = operation;
      refresh = operation;
    });
    return refresh ?? { kind: "stale" };
  }

  async #performRefresh(plan: RefreshPlan): Promise<SessionActionResult> {
    let acquisition: CredentialAcquisition;
    try {
      acquisition = normalizeAcquisition(
        await this.#ports.credentials.acquire("refresh"),
      );
    } catch {
      this.#record("credential_provider_failed");
      acquisition = { kind: "unavailable" };
    }
    if (acquisition.kind === "unavailable") {
      this.#record("credential_provider_failed");
    }

    if (acquisition.kind !== "credential") {
      if (plan.reason === "rejection") {
        return this.#clearCredentialReference(plan.epoch, "credential_rejected");
      }
      return this.#degradeRefresh(plan);
    }

    let verification: VerificationResult;
    try {
      verification = normalizeVerification(
        await this.#ports.api.verifyCredential(acquisition.credential),
      );
    } catch {
      verification = { kind: "unavailable" };
    }

    if (verification.kind === "unavailable") {
      if (plan.reason === "rejection") {
        return this.#clearCredentialReference(plan.epoch, "credential_rejected");
      }
      return this.#degradeRefresh(plan);
    }
    if (verification.kind === "invalid_response") {
      return this.#clearCredentialReference(plan.epoch, "invalid_account_response");
    }
    if (verification.kind === "account_unavailable") {
      return this.#clearCredentialReference(plan.epoch, "account_unavailable");
    }
    if (
      verification.kind === "rejected" ||
      (plan.expectedAccountId.length > 0 && verification.accountId !== plan.expectedAccountId)
    ) {
      return this.#clearCredentialReference(
        plan.epoch,
        verification.kind === "rejected" ? "credential_rejected" : "identity_conflict",
      );
    }

    let credentialRef: string;
    try {
      credentialRef = await this.#ports.credentials.storeUnique(
        acquisition.credential,
        plan.epoch,
      );
      if (!isNonEmpty(credentialRef)) throw new TypeError("empty credential reference");
    } catch {
      if (plan.reason === "rejection") {
        return this.#clearCredentialReference(plan.epoch, "credential_rejected");
      }
      return this.#degradeRefresh(plan);
    }

    const accountId = plan.expectedAccountId.length > 0
      ? plan.expectedAccountId
      : verification.accountId;
    const committed = await this.#commitVerified(
      plan.epoch,
      credentialRef,
      accountId,
      acquisition.credential,
      plan.oldCredentialRef,
    );
    if (committed.kind !== "completed" || committed.state !== "connected") {
      this.#scheduleCredentialDelete(credentialRef);
      return committed;
    }
    return committed;
  }

  async #degradeVerification(
    plan: PersistedVerificationPlan,
  ): Promise<SessionActionResult> {
    return this.#withLock(async () => {
      if (!this.#isCurrentEpoch(plan.epoch)) return { kind: "stale" };
      const displayScope = plan.expectedAccountId === null
        ? null
        : { accountId: plan.expectedAccountId, epoch: plan.epoch };
      this.#transition({
        type: "degraded",
        epoch: plan.epoch,
        displayScope,
        reason: "verification_unavailable",
      });
      return { kind: "unavailable" };
    });
  }

  async #degradeRefresh(plan: RefreshPlan): Promise<SessionActionResult> {
    return this.#withLock(async () => {
      if (!this.#isCurrentEpoch(plan.epoch)) return { kind: "stale" };
      this.#transition({
        type: "degraded",
        epoch: plan.epoch,
        displayScope: {
          accountId: plan.expectedAccountId,
          epoch: plan.epoch,
        },
        reason: "verification_unavailable",
      });
      return { kind: "unavailable" };
    });
  }

  async #commitVerified(
    epoch: number,
    credentialRef: string,
    accountId: string,
    credential: string,
    cleanupReference: string | null = null,
  ): Promise<SessionActionResult> {
    return this.#withLock(async () => {
      if (!this.#isCurrentEpoch(epoch)) {
        this.#record("stale_effect_discarded");
        return { kind: "stale" };
      }
      const persisted = await this.#persist(
        connectedEnvelope(epoch, credentialRef, accountId),
      );
      if (!persisted) return { kind: "storage_error" };
      this.#capability = createCapability(accountId, epoch, credential);
      this.#transition({ type: "connected", scope: { accountId, epoch } });
      this.#keepCheck();
      if (cleanupReference !== null && cleanupReference !== credentialRef) {
        this.#scheduleCredentialDelete(cleanupReference);
      }
      return { kind: "completed", state: "connected" };
    });
  }

  async #commitSynchronizedCredential(
    expectedCapability: ExecutionCapability,
    credentialRef: string,
    credential: string,
  ): Promise<SessionActionResult> {
    return this.#withLock(async () => {
      if (!this.#isCurrentCapability(expectedCapability)) {
        this.#record("stale_effect_discarded");
        return { kind: "stale" };
      }
      const oldReference = this.#envelope.credentialRef;
      const persisted = await this.#persist(
        connectedEnvelope(
          expectedCapability.epoch,
          credentialRef,
          expectedCapability.accountId,
        ),
      );
      if (!persisted) return { kind: "storage_error" };
      this.#capability = createCapability(
        expectedCapability.accountId,
        expectedCapability.epoch,
        credential,
      );
      this.#transition({
        type: "connected",
        scope: {
          accountId: expectedCapability.accountId,
          epoch: expectedCapability.epoch,
        },
      });
      this.#keepCheck();
      if (oldReference !== null && oldReference !== credentialRef) {
        this.#scheduleCredentialDelete(oldReference);
      }
      return { kind: "completed", state: "connected" };
    });
  }

  async #switchToVerifiedProviderCredential(
    expectedCapability: ExecutionCapability,
    credential: string,
    accountId: string,
  ): Promise<SessionActionResult> {
    const transition = await this.#withLock(async () => {
      if (!this.#isCurrentCapability(expectedCapability)) {
        this.#record("stale_effect_discarded");
        return { kind: "stale" as const };
      }
      const oldReference = this.#envelope.credentialRef;
      const epoch = this.#reserveNextEpoch();
      const persisted = await this.#persist(disconnectedEnvelope(epoch));
      if (!persisted) return { kind: "storage_error" as const };
      this.#transition({ type: "connecting", epoch });
      this.#activeAcquisitionEpoch = epoch;
      return { kind: "ready" as const, epoch, oldReference };
    });
    if (transition.kind !== "ready") return transition;

    let credentialRef: string;
    try {
      credentialRef = await this.#ports.credentials.storeUnique(
        credential,
        transition.epoch,
      );
      if (!isNonEmpty(credentialRef)) throw new TypeError("empty credential reference");
    } catch {
      this.#record("credential_provider_failed");
      return this.#withLock(async () => {
        if (!this.#isCurrentAcquisition(transition.epoch)) {
          return { kind: "stale" };
        }
        this.#activeAcquisitionEpoch = null;
        this.#transition({
          type: "signed_out",
          epoch: transition.epoch,
          reason: "provider_unavailable",
        });
        if (transition.oldReference !== null) {
          this.#scheduleCredentialDelete(transition.oldReference);
        }
        return { kind: "unavailable" };
      });
    }

    const admitted = await this.#withLock(async () => {
      if (!this.#isCurrentAcquisition(transition.epoch)) {
        this.#record("stale_effect_discarded");
        this.#scheduleCredentialDelete(credentialRef);
        return false;
      }
      this.#activeAcquisitionEpoch = null;
      return true;
    });
    if (!admitted) return { kind: "stale" };

    const committed = await this.#commitVerified(
      transition.epoch,
      credentialRef,
      accountId,
      credential,
      transition.oldReference,
    );
    if (committed.kind !== "completed" || committed.state !== "connected") {
      this.#scheduleCredentialDelete(credentialRef);
      if (transition.oldReference !== null) {
        this.#scheduleCredentialDelete(transition.oldReference);
      }
    }
    return committed;
  }

  async #clearCredentialReference(
    epoch: number,
    reason:
      | "credential_absent"
      | "credential_rejected"
      | "identity_conflict"
      | "account_unavailable"
      | "invalid_account_response",
  ): Promise<SessionActionResult> {
    return this.#withLock(async (): Promise<SessionActionResult> => {
      if (!this.#isCurrentEpoch(epoch)) return { kind: "stale" };
      const oldReference = this.#envelope.credentialRef;
      this.#capability = null;
      this.#changeCheck((checks) => checks.clear());
      const persisted = await this.#persist(
        connectedEnvelope(epoch, null, this.#envelope.accountId),
      );
      const result: SessionActionResult = persisted
        ? { kind: "completed", state: "reconnect_required" }
        : { kind: "storage_error" };
      if (persisted) {
        this.#transition({ type: "reconnect_required", epoch, reason });
      }
      if (oldReference !== null) {
        if (persisted) {
          this.#scheduleCredentialDelete(oldReference);
        } else {
          await this.#deleteCredential(oldReference);
        }
      }
      return result;
    });
  }

  async #disconnectInternal(
    onlyConnecting: boolean,
    expectedAcquisitionEpoch?: number,
  ): Promise<SessionActionResult> {
    return this.#withLock(async (): Promise<SessionActionResult> => {
      const isUnverifiedConnect =
        this.#model.state === "connecting" ||
        (this.#model.state === "verifying" && this.#envelope.accountId === null);
      if (onlyConnecting && !isUnverifiedConnect) {
        return expectedAcquisitionEpoch !== undefined &&
          !this.#isCurrentEpoch(expectedAcquisitionEpoch)
          ? { kind: "stale" }
          : { kind: "ignored" };
      }
      if (
        expectedAcquisitionEpoch !== undefined &&
        this.#activeAcquisitionEpoch !== expectedAcquisitionEpoch
      ) {
        return { kind: "stale" };
      }

      const oldReference = this.#envelope.credentialRef;
      const epoch = this.#reserveNextEpoch();
      this.#capability = null;
      this.#activeAcquisitionEpoch = null;
      this.#changeCheck((checks) => checks.clear());
      try {
        this.#ports.credentials.cancelAcquisition?.();
      } catch {
        this.#record("credential_provider_failed");
      }
      const persisted = await this.#persist(disconnectedEnvelope(epoch));
      const result: SessionActionResult = persisted
        ? { kind: "completed", state: "signed_out" }
        : { kind: "storage_error" };
      if (persisted) this.#transition({ type: "signed_out", epoch });
      if (persisted) {
        this.#scheduleCredentialClearAll();
      } else if (oldReference !== null) {
        await this.#deleteCredential(oldReference);
      }
      return result;
    });
  }

  #reserveNextEpoch(): number {
    if (!Number.isSafeInteger(this.#reservation + 1)) {
      throw new RangeError("session count used up");
    }
    this.#reservation += 1;
    this.#capability = null;
    return this.#reservation;
  }

  async #persist(envelope: SessionEnvelope): Promise<boolean> {
    try {
      await this.#ports.storage.write(envelope);
      this.#envelope = envelope;
      return true;
    } catch {
      this.#capability = null;
      this.#transition({
        type: "reconnect_required",
        epoch: this.#reservation,
        reason: "storage_write_failed",
      });
      this.#record("storage_write_failed");
      return false;
    }
  }

  async #deleteCredential(reference: string): Promise<void> {
    try {
      await this.#ports.credentials.delete(reference);
    } catch {
      this.#record("credential_cleanup_failed");
    }
  }

  #scheduleCredentialDelete(reference: string): void {
    void this.#deleteCredential(reference);
  }

  #scheduleCredentialClearAll(): void {
    try {
      void this.#ports.credentials.clearAll().catch(() => {
        this.#record("credential_cleanup_failed");
      });
    } catch {
      this.#record("credential_cleanup_failed");
    }
  }

  #copyScope(scope: AccountScope | null): AccountScope | null {
    return scope === null
      ? null
      : Object.freeze({ accountId: scope.accountId, epoch: scope.epoch });
  }

  #isCurrentEpoch(epoch: number): boolean {
    return this.#reservation === epoch && this.#envelope.epoch === epoch;
  }

  #isCurrentAcquisition(epoch: number): boolean {
    return (
      this.#isCurrentEpoch(epoch) &&
      this.#activeAcquisitionEpoch === epoch &&
      this.#model.state === "connecting"
    );
  }

  #isCurrentCapability(capability: ExecutionCapability): boolean {
    return (
      this.#capability === capability &&
      this.#reservation === capability.epoch &&
      this.#model.state === "connected"
    );
  }

  #transition(event: SessionEvent): void {
    this.#model = reduceSession(this.#model, event);
    this.#resumedAt = null;
    this.#record("session_state_changed");
  }

  #record(code: DiagnosticCode): void {
    try {
      this.#ports.diagnostics.record({
        code,
        state: this.#model.state,
        epoch: this.#reservation,
      });
    } catch {
    }
  }

  async #withLock<T>(work: () => Promise<T>): Promise<T> {
    const previous = this.#lockTail;
    let release = (): void => {};
    this.#lockTail = new Promise<void>((resolve) => {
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
