import {
  copyAccountOverlay,
  copyAccountSummary,
  copyLibraryOverlayEntry,
  createEmptyAccountData,
  parseAccountData,
  sameAccountScope,
  type AccountDataV1,
  type AccountScope,
  type ConfirmedStorySave,
} from "../extension-core/index.mjs";
import {
  PRIVATE_RECORD_KEYS,
  type PrivateRecordDatabase,
} from "./private-database.mjs";

export interface AccountScopeSource {
  displayScope(): AccountScope | null;
  publicationScope(): AccountScope | null;
}

export type AccountDataWriteResult =
  | { readonly kind: "published"; readonly value: AccountDataV1 }
  | { readonly kind: "rejected_scope" | "invalid_model" | "stale_write" };

export type CapacityRecoveryAcknowledgement = "shown" | "dismissed";

const CAPACITY_PROMPT_COOLDOWN_MS = 24 * 60 * 60 * 1_000;
const CAPACITY_DISMISSAL_MS = 7 * 24 * 60 * 60 * 1_000;
const MAX_TRACKED_STORY_CHANGES = 5_000;

export class AccountDataRepository {
  readonly #database: PrivateRecordDatabase;
  readonly #scopes: AccountScopeSource;
  #tail: Promise<void> = Promise.resolve();
  #overlayReservation = 0;
  #appliedOverlayReservation = 0;
  #overlayRevision = 0;
  #capacityBlocked = false;
  #storyChangeSequence = 0;
  readonly #storyChanges = new Map<string, number>();

  constructor(database: PrivateRecordDatabase, scopes: AccountScopeSource) {
    this.#database = database;
    this.#scopes = scopes;
  }

  /** Moves on when the stored account data is cleared, so no earlier answer stands. */
  overlayRevision(): number {
    return this.#overlayRevision;
  }

  /**
   * Moves on each time a save or removal of this story is published, whether
   * or not the stored overlay held it: a story outside the overlay changes too.
   */
  storyRevision(workKey: string): number {
    return this.#storyChanges.get(workKey) ?? 0;
  }

  /** Whether the data last read or kept says the Library is full. */
  capacityBlocked(): boolean {
    return this.#capacityBlocked;
  }

  #storyChanged(workKey: string): void {
    this.#storyChangeSequence += 1;
    this.#storyChanges.delete(workKey);
    this.#storyChanges.set(workKey, this.#storyChangeSequence);
    if (this.#storyChanges.size > MAX_TRACKED_STORY_CHANGES) {
      // Forgetting a story's change could let an older answer about it stand,
      // so dropping the record drops every answer.
      this.#storyChanges.clear();
      this.#overlayRevision += 1;
    }
  }

  read(): Promise<AccountDataV1 | null> {
    return this.#withLock(async () => {
      const startingScope = this.#scopes.displayScope();
      if (startingScope === null) return null;
      const parsed = parseAccountData(
        await this.#database.get(PRIVATE_RECORD_KEYS.accountData),
      );
      if (parsed.kind === "invalid") {
        try {
          await this.#database.delete(PRIVATE_RECORD_KEYS.accountData);
        } catch {
        }
        return null;
      }
      if (parsed.kind !== "valid") return null;
      this.#capacityBlocked = parsed.value.capacityRecovery !== null;
      const currentScope = this.#scopes.displayScope();
      return (
        sameAccountScope(startingScope, currentScope) &&
        sameAccountScope(parsed.value.scope, currentScope)
      )
        ? parsed.value
        : null;
    });
  }

  ensureScope(requestedScope: AccountScope): Promise<AccountDataWriteResult> {
    return this.#publish(requestedScope, (current) => current);
  }

  publishSummary(
    requestedScope: AccountScope,
    value: unknown,
  ): Promise<AccountDataWriteResult> {
    const summary = copyAccountSummary(value);
    if (summary === null) return Promise.resolve({ kind: "invalid_model" });
    return this.#publish(requestedScope, (current) => Object.freeze({
      ...current,
      summary,
      capacityRecovery:
        summary.pro ||
        (
          current.capacityRecovery !== null &&
          summary.libraryCount < current.capacityRecovery.blockedLibraryCount
        )
          ? null
          : current.capacityRecovery,
    }));
  }

  publishCapacityBlocked(
    requestedScope: AccountScope,
    at: number,
  ): Promise<AccountDataWriteResult> {
    if (!Number.isSafeInteger(at) || at < 0) {
      return Promise.resolve({ kind: "invalid_model" });
    }
    return this.#publish(requestedScope, (current) => Object.freeze({
      ...current,
      capacityRecovery: current.capacityRecovery ?? Object.freeze({
        blockedAt: at,
        // The count may have been read a while ago, but a full Library holds the limit.
        blockedLibraryCount: Math.max(
          current.summary?.libraryCount ?? 0,
          current.summary?.libraryLimit ?? 0,
        ),
        nextPromptAt: 0,
      }),
    }));
  }

  acknowledgeCapacityRecovery(
    requestedScope: AccountScope,
    acknowledgement: CapacityRecoveryAcknowledgement,
    at: number,
  ): Promise<AccountDataWriteResult> {
    if (
      (acknowledgement !== "shown" && acknowledgement !== "dismissed") ||
      !Number.isSafeInteger(at) ||
      at < 0
    ) {
      return Promise.resolve({ kind: "invalid_model" });
    }
    const delay = acknowledgement === "dismissed"
      ? CAPACITY_DISMISSAL_MS
      : CAPACITY_PROMPT_COOLDOWN_MS;
    return this.#publish(requestedScope, (current) => Object.freeze({
      ...current,
      capacityRecovery: current.capacityRecovery === null
        ? null
        : Object.freeze({
            ...current.capacityRecovery,
            nextPromptAt: Math.max(
              current.capacityRecovery.nextPromptAt,
              at + delay,
            ),
          }),
    }));
  }

  clearCapacityRecovery(
    requestedScope: AccountScope,
  ): Promise<AccountDataWriteResult> {
    return this.#publish(requestedScope, (current) => Object.freeze({
      ...current,
      capacityRecovery: null,
    }));
  }

  publishOverlay(
    requestedScope: AccountScope,
    value: unknown,
    reservation = this.reserveOverlayWrite(),
  ): Promise<AccountDataWriteResult> {
    const overlay = copyAccountOverlay(value);
    if (overlay === null) return Promise.resolve({ kind: "invalid_model" });
    return this.#publish(requestedScope, (current) => Object.freeze({
      ...current,
      overlay,
    }), reservation);
  }

  publishConfirmedStory(
    requestedScope: AccountScope,
    confirmation: ConfirmedStorySave,
  ): Promise<AccountDataWriteResult> {
    return this.publishAuthoritativeStory(requestedScope, confirmation);
  }

  publishAuthoritativeStory(
    requestedScope: AccountScope,
    confirmation: Readonly<{
      workKey: string;
      entryId: string;
      entry: unknown;
      syncVersion?: string;
    }>,
    reservation = this.reserveOverlayWrite(),
  ): Promise<AccountDataWriteResult> {
    const entry = copyLibraryOverlayEntry(confirmation.entry);
    if (
      entry === null ||
      entry.entryId === undefined ||
      entry.entryId !== confirmation.entryId
    ) {
      return Promise.resolve({ kind: "invalid_model" });
    }
    this.#storyChanged(confirmation.workKey);
    return this.#publish(requestedScope, (current) => {
      const overlay = current.overlay ?? Object.freeze({
        entries: Object.freeze({}),
        workPreferences: Object.freeze({}),
        syncVersion: new Date(0).toISOString(),
      });
      return Object.freeze({
        ...current,
        overlay: Object.freeze({
          entries: Object.freeze({
            ...overlay.entries,
            [confirmation.workKey]: entry,
          }),
          workPreferences: overlay.workPreferences,
          syncVersion: confirmation.syncVersion ?? overlay.syncVersion,
        }),
      });
    }, reservation);
  }

  removeAuthoritativeStory(
    requestedScope: AccountScope,
    identity: Readonly<{ workKey: string; entryId: string }>,
    reservation = this.reserveOverlayWrite(),
  ): Promise<AccountDataWriteResult> {
    this.#storyChanged(identity.workKey);
    return this.#publish(requestedScope, (current) => {
      const overlay = current.overlay;
      const stored = overlay?.entries[identity.workKey];
      if (overlay === null || stored?.entryId !== identity.entryId) return current;
      const entries = { ...overlay.entries };
      delete entries[identity.workKey];
      return Object.freeze({
        ...current,
        overlay: Object.freeze({
          ...overlay,
          entries: Object.freeze(entries),
        }),
      });
    }, reservation);
  }

  reserveOverlayWrite(): number {
    this.#overlayReservation += 1;
    return this.#overlayReservation;
  }

  clear(): Promise<void> {
    return this.#withLock(async () => {
      await this.#database.delete(PRIVATE_RECORD_KEYS.accountData);
      this.#overlayRevision += 1;
      this.#capacityBlocked = false;
      await this.#database.delete(PRIVATE_RECORD_KEYS.projectionTimes);
    });
  }

  #publish(
    requestedScope: AccountScope,
    update: (current: AccountDataV1) => AccountDataV1,
    overlayReservation?: number,
  ): Promise<AccountDataWriteResult> {
    return this.#withLock(async () => {
      if (!sameAccountScope(this.#scopes.publicationScope(), requestedScope)) {
        return { kind: "rejected_scope" };
      }
      if (
        overlayReservation !== undefined &&
        overlayReservation < this.#appliedOverlayReservation
      ) {
        return { kind: "stale_write" };
      }
      const parsed = parseAccountData(
        await this.#database.get(PRIVATE_RECORD_KEYS.accountData),
      );
      if (!sameAccountScope(this.#scopes.publicationScope(), requestedScope)) {
        return { kind: "rejected_scope" };
      }
      const current = parsed.kind === "valid" && sameAccountScope(parsed.value.scope, requestedScope)
        ? parsed.value
        : createEmptyAccountData(requestedScope);
      const next = update(current);
      const validated = parseAccountData(next);
      if (validated.kind !== "valid" || !sameAccountScope(validated.value.scope, requestedScope)) {
        return { kind: "invalid_model" };
      }
      await this.#database.put(PRIVATE_RECORD_KEYS.accountData, validated.value);
      this.#capacityBlocked = validated.value.capacityRecovery !== null;
      if (overlayReservation !== undefined) {
        this.#appliedOverlayReservation = overlayReservation;
      }
      return { kind: "published", value: validated.value };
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
