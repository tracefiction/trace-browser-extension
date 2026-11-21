export type ArchiveHostKind = "ao3" | "ffn";

export interface ArchiveRunReceipt {
  readonly hostKind: ArchiveHostKind;
  readonly at: number;
  readonly handoffId?: string;
}

export interface ArchivePermissionSnapshot {
  readonly hostKind?: ArchiveHostKind;
  readonly at: number;
  readonly grantedOrigins: readonly string[];
}

export interface ArchiveReadinessReceiptPort {
  publishRunReceipt(receipt: ArchiveRunReceipt): Promise<boolean>;
  publishPermissionSnapshot(snapshot: ArchivePermissionSnapshot): Promise<boolean>;
}

export interface ArchivePermissionSnapshotPort {
  readGrantedOrigins(): Promise<readonly string[] | null>;
  containsOrigins?(origins: readonly string[]): Promise<boolean | null>;
}

export interface ArchiveReadinessClock {
  now(): number;
}

export type ArchiveRunResult =
  | { readonly kind: "published" }
  | { readonly kind: "throttled" }
  | { readonly kind: "unavailable" };

export type ArchiveAccessReportResult =
  | { readonly kind: "published"; readonly complete: boolean }
  | { readonly kind: "unknown" }
  | { readonly kind: "withheld" }
  | { readonly kind: "current" }
  | { readonly kind: "deferred" }
  | { readonly kind: "unavailable" };

export interface ArchiveAccessLedger {
  readonly grantSeen: boolean;
  readonly deliveredAt?: number;
  readonly delivered?: string;
  readonly failures?: number;
  readonly retryAt?: number;
}

export interface ArchiveAccessLedgerPort {
  read(): Promise<ArchiveAccessLedger>;
  write(ledger: ArchiveAccessLedger): Promise<void>;
}

export const ARCHIVE_RUN_THROTTLE_MS = 5 * 60 * 1_000;
export const ARCHIVE_ACCESS_CONFIRM_DELAY_MS = 2_000;
export const ARCHIVE_ACCESS_REPEAT_AFTER_MS = 5 * 60 * 1_000;
export const ARCHIVE_ACCESS_RETRY_DELAYS_MS = Object.freeze([
  60_000, 5 * 60_000, 30 * 60_000,
]);
const ARCHIVE_ACCESS_REPORT_MAX_PASSES = 3;

function accessFingerprint(complete: boolean, origins: readonly string[]): string {
  let hash = 0x811c9dc5;
  for (const character of [...origins].sort().join(" ")) {
    hash ^= character.codePointAt(0)!;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${complete ? "complete" : "incomplete"}:${origins.length}:${hash.toString(16)}`;
}

const SYSTEM_CLOCK: ArchiveReadinessClock = Object.freeze({
  now: () => Date.now(),
});

export class ArchiveReadinessService {
  readonly #receipts: ArchiveReadinessReceiptPort;
  readonly #permissions: ArchivePermissionSnapshotPort;
  readonly #clock: ArchiveReadinessClock;
  readonly #lastRunAttemptByHost = new Map<ArchiveHostKind, number>();
  readonly #requiredOrigins: readonly string[];
  readonly #wait: (ms: number) => Promise<void>;
  readonly #ledger: ArchiveAccessLedgerPort;
  readonly #settled: (() => Promise<boolean>) | undefined;
  #accessReport: Promise<ArchiveAccessReportResult> | null = null;
  #accessReportRequestedAgain = false;
  #accessReportReaderPresent = false;

  constructor(options: {
    receipts: ArchiveReadinessReceiptPort;
    permissions: ArchivePermissionSnapshotPort;
    clock?: ArchiveReadinessClock;
    requiredOrigins?: readonly string[];
    wait?: (ms: number) => Promise<void>;
    accessLedger?: ArchiveAccessLedgerPort;
    settled?: () => Promise<boolean>;
  }) {
    this.#receipts = options.receipts;
    this.#permissions = options.permissions;
    this.#clock = options.clock ?? SYSTEM_CLOCK;
    this.#requiredOrigins = Object.freeze([...(options.requiredOrigins ?? [])]);
    this.#settled = options.settled;
    this.#wait = options.wait ??
      ((ms) => new Promise((resolve) => { setTimeout(resolve, ms); }));
    let remembered: ArchiveAccessLedger = Object.freeze({ grantSeen: false });
    this.#ledger = options.accessLedger ?? {
      read: async () => remembered,
      write: async (ledger) => { remembered = ledger; },
    };
  }

  async recordRun(input: {
    hostKind: ArchiveHostKind;
    handoffId?: string;
  }): Promise<ArchiveRunResult> {
    const at = this.#clock.now();
    const lastAttempt = this.#lastRunAttemptByHost.get(input.hostKind);
    if (
      input.handoffId === undefined &&
      lastAttempt !== undefined &&
      at - lastAttempt < ARCHIVE_RUN_THROTTLE_MS
    ) {
      return { kind: "throttled" };
    }

    this.#lastRunAttemptByHost.set(input.hostKind, at);
    const receipt = Object.freeze({
      hostKind: input.hostKind,
      at,
      ...(input.handoffId === undefined ? {} : { handoffId: input.handoffId }),
    });

    let published = false;
    try {
      published = await this.#receipts.publishRunReceipt(receipt);
    } catch {
      published = false;
    }

    if (!published) {
      if (this.#lastRunAttemptByHost.get(input.hostKind) === at) {
        this.#lastRunAttemptByHost.delete(input.hostKind);
      }
      return { kind: "unavailable" };
    }

    void this.#publishPermissionSnapshot(input.hostKind);
    return { kind: "published" };
  }

  reportAccess(options: { readonly readerPresent?: boolean } = {}): Promise<ArchiveAccessReportResult> {
    if (options.readerPresent === true) this.#accessReportReaderPresent = true;
    if (this.#accessReport !== null) {
      this.#accessReportRequestedAgain = true;
      return this.#accessReport;
    }
    const report = (async () => {
      let result: ArchiveAccessReportResult = { kind: "unknown" };
      for (let pass = 0; pass < ARCHIVE_ACCESS_REPORT_MAX_PASSES; pass += 1) {
        this.#accessReportRequestedAgain = false;
        const readerPresent = this.#accessReportReaderPresent;
        this.#accessReportReaderPresent = false;
        result = await this.#reportAccessOnce(readerPresent);
        if (!this.#accessReportRequestedAgain) break;
      }
      return result;
    })().finally(() => {
      this.#accessReport = null;
    });
    this.#accessReport = report;
    return report;
  }

  async #reportAccessOnce(readerPresent: boolean): Promise<ArchiveAccessReportResult> {
    const ledger = await this.#readLedger();
    const startedAt = this.#clock.now();
    const longestWait = ARCHIVE_ACCESS_RETRY_DELAYS_MS.at(-1)!;
    if (
      !readerPresent &&
      typeof ledger.retryAt === "number" &&
      startedAt < ledger.retryAt &&
      ledger.retryAt - startedAt <= longestWait
    ) {
      return { kind: "deferred" };
    }
    let reading = await this.#readAccess();
    if (reading === null) return { kind: "unknown" };
    if (!reading.complete) {
      if (!ledger.grantSeen) return { kind: "withheld" };
      if (this.#settled !== undefined && !(await this.#settled().catch(() => false))) {
        return { kind: "unknown" };
      }
      await this.#wait(ARCHIVE_ACCESS_CONFIRM_DELAY_MS);
      reading = await this.#readAccess();
      if (reading === null) return { kind: "unknown" };
    }
    const grantSeen = true;
    const fingerprint = accessFingerprint(reading.complete, reading.grantedOrigins);
    const now = this.#clock.now();
    if (
      ledger.delivered === fingerprint &&
      typeof ledger.deliveredAt === "number" &&
      now >= ledger.deliveredAt &&
      now - ledger.deliveredAt < ARCHIVE_ACCESS_REPEAT_AFTER_MS
    ) {
      if (!ledger.grantSeen) await this.#writeLedger({ ...ledger, grantSeen });
      return { kind: "current" };
    }
    let published = false;
    try {
      published = await this.#receipts.publishPermissionSnapshot(Object.freeze({
        at: now,
        grantedOrigins: reading.grantedOrigins,
      }));
    } catch {
      published = false;
    }
    if (published) {
      await this.#writeLedger({ grantSeen, deliveredAt: now, delivered: fingerprint });
      return { kind: "published", complete: reading.complete };
    }
    const failures = (ledger.failures ?? 0) + 1;
    const retryAfter = ARCHIVE_ACCESS_RETRY_DELAYS_MS[
      Math.min(failures, ARCHIVE_ACCESS_RETRY_DELAYS_MS.length) - 1
    ]!;
    await this.#writeLedger({ ...ledger, grantSeen, failures, retryAt: now + retryAfter });
    return { kind: "unavailable" };
  }

  async #readLedger(): Promise<ArchiveAccessLedger> {
    try {
      return await this.#ledger.read();
    } catch {
      return { grantSeen: false };
    }
  }

  async #writeLedger(ledger: ArchiveAccessLedger): Promise<void> {
    try {
      await this.#ledger.write(Object.freeze(ledger));
    } catch {
    }
  }

  async #readAccess(): Promise<{
    readonly complete: boolean;
    readonly grantedOrigins: readonly string[];
  } | null> {
    const contains = this.#permissions.containsOrigins;
    if (this.#requiredOrigins.length === 0 || contains === undefined) return null;
    const [listed, complete] = await Promise.all([
      this.#permissions.readGrantedOrigins().catch(() => null),
      contains.call(this.#permissions, this.#requiredOrigins).catch(() => null),
    ]);
    if (typeof complete !== "boolean") return null;
    if (complete) {
      return {
        complete: true,
        grantedOrigins: Object.freeze(
          Array.from(new Set([...this.#requiredOrigins, ...(listed ?? [])])),
        ),
      };
    }
    if (listed === null) return null;
    return { complete: false, grantedOrigins: Object.freeze([...listed]) };
  }

  async #publishPermissionSnapshot(hostKind: ArchiveHostKind): Promise<void> {
    let grantedOrigins: readonly string[] | null = null;
    try {
      grantedOrigins = await this.#permissions.readGrantedOrigins();
    } catch {
      return;
    }
    if (grantedOrigins === null) return;
    try {
      await this.#receipts.publishPermissionSnapshot(Object.freeze({
        hostKind,
        at: this.#clock.now(),
        grantedOrigins: Object.freeze([...grantedOrigins]),
      }));
    } catch {
    }
  }
}
