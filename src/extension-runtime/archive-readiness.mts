import {
  ArchiveReadinessService,
  type ArchiveAccessLedger,
  type ArchiveAccessLedgerPort,
  type ArchiveAccessReportResult,
  type ArchiveReadinessClock,
  type ArchiveRunResult,
} from "../extension-core/index.mjs";
import {
  ARCHIVE_ACCESS_REPORT_ALARM,
  BrowserArchivePermissionSnapshotPort,
  NativeArchiveReadinessReceiptPort,
} from "./browser-adapters.mjs";
import {
  extensionCall,
  type AlarmsPort,
  type BrowserStorage,
  type PermissionsPort,
  type RuntimeMessageSender,
  type RuntimePort,
} from "./browser-platform.mjs";
import { archiveHostKindFromSender } from "./archive-sender.mjs";
import { EARNED_PERMISSION_STATE_KEY } from "./earned-permission-registration.mjs";
import type { BrowserArchiveReadinessStatus } from "./archive-readiness-status.mjs";
import { isPopupSender } from "./first-story-initiation.mjs";

export const ARCHIVE_READINESS_MESSAGE_TYPES = Object.freeze({
  archiveSeen: "TRACE_ARCHIVE_SEEN",
  accessReport: "TRACE_ARCHIVE_ACCESS_REPORT",
});

export const ARCHIVE_ACCESS_REPORTED_AT_KEY = "traceArchiveAccessReportedAtV1";
export const ARCHIVE_ACCESS_STATE_KEY = "traceArchiveAccessStateV1";
export const ARCHIVE_ACCESS_REPORT_PERIOD_MINUTES = 24 * 60;
export const ARCHIVE_ACCESS_REPORT_STALE_MS = 20 * 60 * 60 * 1_000;

interface ArchiveReadinessEnvironment {
  readonly runtime: RuntimePort;
  readonly permissions?: PermissionsPort;
  readonly storageMode: "callback" | "promise";
  readonly clock?: ArchiveReadinessClock;
  readonly status?: BrowserArchiveReadinessStatus;
  readonly publishTrackingPreference?: () => Promise<void>;
  readonly requiredOrigins?: readonly string[];
  readonly accessConfirmWait?: (ms: number) => Promise<void>;
  readonly accessLedger?: ArchiveAccessLedgerPort;
  readonly accessSettled?: () => Promise<boolean>;
}

interface ArchiveAccessReportEnvironment {
  readonly runtime: RuntimePort;
  readonly permissions?: PermissionsPort;
  readonly alarms?: AlarmsPort;
  readonly accessLedger: ArchiveAccessLedgerPort;
  readonly storageMode: "callback" | "promise";
  readonly clock?: ArchiveReadinessClock;
  readonly platform?: { readonly userAgent?: string };
}

export class BrowserArchiveAccessLedger implements ArchiveAccessLedgerPort {
  readonly #storage: BrowserStorage;

  constructor(storage: BrowserStorage) {
    this.#storage = storage;
  }

  async read(): Promise<ArchiveAccessLedger> {
    const stored = await this.#storage.get([
      ARCHIVE_ACCESS_REPORTED_AT_KEY,
      ARCHIVE_ACCESS_STATE_KEY,
      EARNED_PERMISSION_STATE_KEY,
    ]);
    const deliveredAt = stored[ARCHIVE_ACCESS_REPORTED_AT_KEY];
    const state = isRecord(stored[ARCHIVE_ACCESS_STATE_KEY])
      ? stored[ARCHIVE_ACCESS_STATE_KEY]
      : {};
    const setup = isRecord(stored[EARNED_PERMISSION_STATE_KEY])
      ? stored[EARNED_PERMISSION_STATE_KEY]
      : {};
    const grantedBefore = setup.promptResult === "granted" ||
      (typeof setup.completedAt === "number" && setup.completedAt > 0);
    const time = (value: unknown): value is number =>
      typeof value === "number" && Number.isFinite(value) && value > 0;
    return Object.freeze({
      grantSeen: state.grantSeen === true || grantedBefore,
      ...(time(deliveredAt) ? { deliveredAt } : {}),
      ...(typeof state.delivered === "string" ? { delivered: state.delivered.slice(0, 64) } : {}),
      ...(Number.isInteger(state.failures) && (state.failures as number) > 0
        ? { failures: state.failures as number }
        : {}),
      ...(time(state.retryAt) ? { retryAt: state.retryAt } : {}),
    });
  }

  async write(ledger: ArchiveAccessLedger): Promise<void> {
    await this.#storage.set({
      ...(ledger.deliveredAt === undefined
        ? {}
        : { [ARCHIVE_ACCESS_REPORTED_AT_KEY]: ledger.deliveredAt }),
      [ARCHIVE_ACCESS_STATE_KEY]: {
        grantSeen: ledger.grantSeen,
        ...(ledger.delivered === undefined ? {} : { delivered: ledger.delivered }),
        ...(ledger.failures === undefined ? {} : { failures: ledger.failures }),
        ...(ledger.retryAt === undefined ? {} : { retryAt: ledger.retryAt }),
      },
    });
  }
}

interface ArchiveReadinessResponse {
  readonly ok: true;
  readonly receipt: ArchiveRunResult["kind"] | "ignored";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeHandoffId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return /^[A-Za-z0-9_-]{1,128}$/.test(trimmed) ? trimmed : null;
}

export class ArchiveReadinessRuntimeController {
  readonly #publishTrackingPreference: (() => Promise<void>) | undefined;
  readonly #service: ArchiveReadinessService;
  readonly #status: BrowserArchiveReadinessStatus | undefined;

  constructor(environment: ArchiveReadinessEnvironment) {
    this.#status = environment.status;
    this.#publishTrackingPreference = environment.publishTrackingPreference;
    this.#service = new ArchiveReadinessService({
      receipts: new NativeArchiveReadinessReceiptPort(
        environment.runtime,
        environment.storageMode,
      ),
      permissions: new BrowserArchivePermissionSnapshotPort(
        environment.permissions,
        environment.runtime,
        environment.storageMode,
      ),
      ...(environment.clock === undefined ? {} : { clock: environment.clock }),
      ...(environment.requiredOrigins === undefined
        ? {}
        : { requiredOrigins: environment.requiredOrigins }),
      ...(environment.accessConfirmWait === undefined
        ? {}
        : { wait: environment.accessConfirmWait }),
      ...(environment.accessLedger === undefined
        ? {}
        : { accessLedger: environment.accessLedger }),
      ...(environment.accessSettled === undefined
        ? {}
        : { settled: environment.accessSettled }),
    });
  }

  reportAccess(options: { readonly readerPresent?: boolean } = {}): Promise<ArchiveAccessReportResult> {
    return this.#service.reportAccess(options);
  }

  async handle(
    message: unknown,
    sender?: RuntimeMessageSender,
  ): Promise<ArchiveReadinessResponse | null> {
    if (
      !isRecord(message) ||
      message.type !== ARCHIVE_READINESS_MESSAGE_TYPES.archiveSeen
    ) {
      return null;
    }
    const hostKind = archiveHostKindFromSender(sender);
    if (hostKind === null) return { ok: true, receipt: "ignored" };
    void this.#status?.record({ hostKind }).catch(() => {
    });
    const preference = this.#publishTrackingPreference?.().catch(() => {});
    const handoffId = normalizeHandoffId(message.handoffId);
    const result = await this.#service.recordRun({
      hostKind,
      ...(handoffId === null ? {} : { handoffId }),
    });
    await preference;
    return { ok: true, receipt: result.kind };
  }
}

export function installArchiveReadinessRuntime(
  environment: ArchiveReadinessEnvironment,
): ArchiveReadinessRuntimeController {
  const controller = new ArchiveReadinessRuntimeController(environment);
  environment.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (
      !isRecord(message) ||
      message.type !== ARCHIVE_READINESS_MESSAGE_TYPES.archiveSeen
    ) {
      return false;
    }
    void controller.handle(message, sender).then(
      (response) => sendResponse(response),
      () => sendResponse({ ok: true, receipt: "unavailable" }),
    );
    return true;
  });
  return controller;
}

export function runsBesideTraceApp(
  runtime: RuntimePort,
  mode: "callback" | "promise",
  userAgent: string,
): boolean | Promise<boolean> {
  if (typeof runtime.sendNativeMessage !== "function") return false;
  if (/iPhone|iPad|iPod/i.test(userAgent)) return true;
  if (!/Macintosh/i.test(userAgent) || typeof runtime.getPlatformInfo !== "function") {
    return false;
  }
  return extensionCall<{ readonly os?: string }>(
    runtime as unknown as Record<string, (...args: unknown[]) => unknown>,
    "getPlatformInfo",
    [],
    runtime,
    mode,
  ).then((info) => info?.os === "ios", () => false);
}

export function installArchiveAccessReport(
  controller: ArchiveReadinessRuntimeController,
  environment: ArchiveAccessReportEnvironment,
): { report(): Promise<ArchiveAccessReportResult> } {
  const { accessLedger, alarms, permissions, runtime, storageMode } = environment;
  const now = (): number => environment.clock?.now() ?? Date.now();
  const beside = runsBesideTraceApp(
    runtime,
    storageMode,
    environment.platform?.userAgent ?? globalThis.navigator?.userAgent ?? "",
  );
  if (beside === false) return { report: async () => ({ kind: "unknown" }) };
  const supported = Promise.resolve(beside);
  const report = async (
    options: { readonly readerPresent?: boolean } = {},
  ): Promise<ArchiveAccessReportResult> =>
    (await supported) ? controller.reportAccess(options) : { kind: "unknown" };
  const reportQuietly = (): void => {
    void report().catch(() => undefined);
  };

  runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (
      !isRecord(message) ||
      message.type !== ARCHIVE_READINESS_MESSAGE_TYPES.accessReport
    ) {
      return false;
    }
    if (Object.keys(message).length !== 1 || !isPopupSender(sender, runtime.id)) {
      sendResponse({ ok: false });
      return false;
    }
    void report({ readerPresent: true }).then(
      (result) => sendResponse({ ok: true, report: result.kind }),
      () => sendResponse({ ok: true, report: "unavailable" }),
    );
    return true;
  });
  permissions?.onAdded?.addListener(reportQuietly);
  permissions?.onRemoved?.addListener(reportQuietly);
  alarms?.onAlarm?.addListener((alarm) => {
    if (alarm?.name === ARCHIVE_ACCESS_REPORT_ALARM) reportQuietly();
  });

  void supported.then(async (yes) => {
    if (!yes) return;
    const existing = typeof alarms?.get === "function"
      ? await extensionCall<unknown>(
          alarms as unknown as Record<string, (...args: unknown[]) => unknown>,
          "get",
          [ARCHIVE_ACCESS_REPORT_ALARM],
          runtime,
          storageMode,
        ).catch(() => undefined)
      : undefined;
    if (!isRecord(existing)) {
      try {
        const created = alarms?.create?.(ARCHIVE_ACCESS_REPORT_ALARM, {
          periodInMinutes: ARCHIVE_ACCESS_REPORT_PERIOD_MINUTES,
        });
        if (created && typeof (created as PromiseLike<unknown>).then === "function") {
          await Promise.resolve(created).catch(() => undefined);
        }
      } catch {
        void runtime.lastError;
      }
    }
    const ledger = await accessLedger.read().catch(() => null);
    if (ledger === null) return;
    const deliveredAt = ledger.deliveredAt;
    if (
      typeof deliveredAt === "number" &&
      deliveredAt <= now() &&
      now() - deliveredAt < ARCHIVE_ACCESS_REPORT_STALE_MS
    ) {
      return;
    }
    reportQuietly();
  }).catch(() => undefined);
  return { report };
}
