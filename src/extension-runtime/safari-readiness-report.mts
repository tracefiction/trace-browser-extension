import {
  SafariReadinessService,
  type SafariReadinessAccount,
  type SafariReadinessOutcome,
  type SafariReadinessPreparation,
  type SafariReadinessReport,
  type SafariWebsiteAccessReading,
  type ScriptRegistrationReason,
} from "../extension-core/index.mjs";
import { ARCHIVE_ACCESS_CONFIRM_DELAY_MS } from "../extension-core/index.mjs";
import { ARCHIVE_READINESS_MESSAGE_TYPES, runsBesideTraceApp } from "./archive-readiness.mjs";
import { ARCHIVE_ACCESS_REPORT_ALARM, sendNativeMessageWithFallback } from "./browser-adapters.mjs";
import {
  extensionCall,
  type AlarmsPort,
  type BrowserStorage,
  type PermissionsPort,
  type RuntimePort,
  type ScriptingPort,
} from "./browser-platform.mjs";
import {
  EARNED_PERMISSION_STATE_KEY,
  type EarnedPermissionRegistrationResult,
} from "./earned-permission-registration.mjs";
import { isPopupSender } from "./first-story-initiation.mjs";

export const SAFARI_READINESS_MESSAGES = Object.freeze({
  prepare: "TRACE_IOS_SAFARI_READINESS_PREPARE",
  report: "TRACE_IOS_SAFARI_READINESS_REPORT",
});

export const SAFARI_READINESS_SESSION_KEY = "traceSafariReadinessSessionV1";

const NATIVE_TIMEOUT_MS = 2_000;
const BROWSER_READ_TIMEOUT_MS = 2_000;

export interface SafariReadinessSession {
  accountForThisOpen(): Promise<
    | { readonly state: "verified"; readonly binding: string }
    | { readonly state: "missing" | "reconnect_required" | "unknown" }
  >;
  snapshot(): { readonly state: string; readonly accountId: string | null };
  pageBinding(): string | null;
  automaticSaving(): Promise<"on" | "off" | "unknown">;
}

type Environment = Readonly<{
  runtime: RuntimePort;
  permissions: PermissionsPort;
  scripting?: ScriptingPort;
  storage: BrowserStorage;
  storageMode: "callback" | "promise";
  apiOrigin: string;
  config: Readonly<{
    version: number;
    registrationMode?: "dynamic" | "static";
    origins: readonly string[];
    registrations: readonly Readonly<{ id: string }>[];
  }>;
  registration?: Readonly<{ idle(): Promise<void>; pending(): boolean }>;
  settleLimitMs?: number;
  alarms?: AlarmsPort;
  session: () => SafariReadinessSession | undefined;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
  platform?: { readonly userAgent?: string };
}>;

export type SafariReadinessReporter = Readonly<{
  report(): Promise<SafariReadinessOutcome>;
  registrationEnded(result: EarnedPermissionRegistrationResult | null): void;
  preferenceChanged(): void;
  accountMayHaveChanged(): void;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function bounded<T>(work: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    work.then(
      (value) => { clearTimeout(timer); resolve(value); },
      () => { clearTimeout(timer); resolve(null); },
    );
  });
}

export function installSafariReadinessReport(environment: Environment): SafariReadinessReporter {
  const { runtime, permissions, scripting, storage, storageMode, apiOrigin, config } = environment;
  const now = environment.now ?? (() => Date.now());
  const call = <T,>(target: object, method: string, args: unknown[]) =>
    extensionCall<T>(target as Record<string, (...args: unknown[]) => unknown>, method, args, runtime, storageMode);
  const beside = runsBesideTraceApp(
    runtime,
    storageMode,
    environment.platform?.userAgent ?? globalThis.navigator?.userAgent ?? "",
  );
  if (beside === false) {
    return Object.freeze({
      report: async (): Promise<SafariReadinessOutcome> => ({ kind: "no_provider" }),
      registrationEnded() {},
      preferenceChanged() {},
      accountMayHaveChanged() {},
    });
  }
  const supported = Promise.resolve(beside);

  let lastRegistration: EarnedPermissionRegistrationResult | null | undefined;
  let lastScriptReason: ScriptRegistrationReason | null = null;
  const wait = environment.wait ?? ((ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); }));

  const websiteAccess = async (): Promise<SafariWebsiteAccessReading> => {
    if (config.origins.length === 0) return { complete: null, granted: null };
    const [complete, listed] = await Promise.all([
      typeof permissions.contains !== "function"
        ? Promise.resolve(null)
        : bounded(call<unknown>(permissions, "contains", [{ origins: [...config.origins] }]), BROWSER_READ_TIMEOUT_MS),
      bounded(call<unknown>(permissions, "getAll", []), BROWSER_READ_TIMEOUT_MS),
    ]);
    const origins = isRecord(listed) && Array.isArray(listed.origins) ? new Set<unknown>(listed.origins) : null;
    const granted = origins === null ? null : config.origins.filter((origin) => origins.has(origin)).length;
    return {
      complete: typeof complete === "boolean"
        ? complete
        : granted === null ? null : granted === config.origins.length,
      granted,
    };
  };

  const readScripts = async (): Promise<"registered" | "absent" | "unreadable"> => {
    if (scripting === undefined) return "absent";
    const [current, stored] = await Promise.all([
      bounded(call<unknown>(scripting, "getRegisteredContentScripts", []), BROWSER_READ_TIMEOUT_MS),
      bounded(storage.get(EARNED_PERMISSION_STATE_KEY), BROWSER_READ_TIMEOUT_MS),
    ]);
    if (!Array.isArray(current) || stored === null) return "unreadable";
    const ids = new Set(current.map((script) => (isRecord(script) ? script.id : undefined)));
    const state = stored[EARNED_PERMISSION_STATE_KEY];
    const generation = isRecord(state) ? state.registrationVersion : undefined;
    return config.registrations.every(({ id }) => ids.has(id)) && generation === config.version
      ? "registered"
      : "absent";
  };

  const readScriptRegistration = async (): Promise<ScriptRegistrationReason> => {
    if (config.registrationMode === "static") {
      const declared = runtime.getManifest?.().content_scripts;
      return Array.isArray(declared) && declared.length > 0 ? "declared" : "not_registered";
    }
    if (scripting === undefined) return "registration_failed";
    const registration = environment.registration;
    const underWay = (): boolean => registration?.pending() === true;
    if (registration !== undefined) {
      const settled = await bounded(registration.idle().then(() => true), environment.settleLimitMs ?? 6_000);
      if (settled !== true || underWay()) return "pending";
    }
    const first = await readScripts();
    if (first !== "absent") return first;
    if (underWay()) return "pending";
    if (lastRegistration != null && !lastRegistration.registered) {
      return lastRegistration.error === "registration_failed" ? "registration_failed" : "not_registered";
    }
    await wait(ARCHIVE_ACCESS_CONFIRM_DELAY_MS);
    if (underWay()) return "pending";
    const second = await readScripts();
    if (second === "registered") return "registered";
    if (underWay()) return "pending";
    return second === "absent" ? "not_registered" : "unconfirmed";
  };
  const scriptRegistration = async (): Promise<ScriptRegistrationReason> => {
    const reason = await readScriptRegistration();
    lastScriptReason = reason;
    return reason;
  };

  const allowedBeforeUpdate = async (): Promise<boolean> => {
    if (config.registrationMode !== "dynamic") return false;
    const stored = await bounded(storage.get(EARNED_PERMISSION_STATE_KEY), BROWSER_READ_TIMEOUT_MS);
    const state = stored?.[EARNED_PERMISSION_STATE_KEY];
    if (!isRecord(state) || state.promptResult !== "granted") return false;
    const generation = state.registrationVersion;
    return Number.isInteger(generation) && Number(generation) > 0 && Number(generation) < config.version;
  };

  const account = async (): Promise<SafariReadinessAccount> => {
    const session = environment.session();
    if (session === undefined) return { state: "pending" };
    const read = await session.accountForThisOpen();
    if (read.state === "verified") {
      const accountId = session.snapshot().accountId;
      return typeof accountId === "string" && accountId.length > 0 && session.pageBinding() === read.binding
        ? { state: "connected", session: read.binding, accountId }
        : { state: "changed" };
    }
    if (read.state === "missing") return { state: "no_account" };
    if (read.state === "reconnect_required") return { state: "reconnect_required" };
    const state = session.snapshot().state;
    return {
      state: state === "initializing" || state === "connecting" || state === "verifying"
        ? "pending"
        : "unreachable",
    };
  };

  const prepare = async (): Promise<SafariReadinessPreparation | null> => {
    const response = await sendNativeMessageWithFallback(
      runtime, storageMode, { type: SAFARI_READINESS_MESSAGES.prepare, apiOrigin }, NATIVE_TIMEOUT_MS,
    );
    if (!isRecord(response) || response.ok !== true || !isRecord(response.provider)) return null;
    const cycle = isRecord(response.cycle) && typeof response.cycle.id === "string"
      ? {
          id: response.cycle.id,
          accountId: typeof response.cycle.accountID === "string" ? response.cycle.accountID : null,
        }
      : null;
    return { provider: response.provider, cycle };
  };

  const deliver = async (
    report: SafariReadinessReport,
    preparation: SafariReadinessPreparation,
  ): Promise<"stored" | "stale_cycle" | "refused"> => {
    const response = await sendNativeMessageWithFallback(runtime, storageMode, {
      type: SAFARI_READINESS_MESSAGES.report,
      version: report.version,
      apiOrigin,
      provider: preparation.provider,
      ...(preparation.cycle === null ? {} : { cycleID: preparation.cycle.id }),
      ...(report.accountId === undefined ? {} : { accountID: report.accountId }),
      observedAt: report.observedAt,
      result: report.result,
      components: report.components,
    }, NATIVE_TIMEOUT_MS);
    if (isRecord(response) && response.ok === true) return "stored";
    return isRecord(response) && response.error === "stale_cycle" ? "stale_cycle" : "refused";
  };

  const service = new SafariReadinessService({
    prepare,
    deliver,
    websiteAccess,
    allowedBeforeUpdate,
    scriptRegistration,
    account,
    session: () => environment.session()?.pageBinding() ?? null,
    automaticSaving: async () => (await environment.session()?.automaticSaving()) ?? "unknown",
    wait,
    now,
  });

  const report = async (): Promise<SafariReadinessOutcome> =>
    (await supported) ? service.report() : { kind: "no_provider" };
  const reportQuietly = (): void => {
    void report().catch(() => undefined);
  };

  runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (
      !isRecord(message) || message.type !== ARCHIVE_READINESS_MESSAGE_TYPES.accessReport ||
      Object.keys(message).length !== 1 || !isPopupSender(sender, runtime.id)
    ) {
      return false;
    }
    void report().then(() => sendResponse({ ok: true }), () => sendResponse({ ok: true }));
    return true;
  });
  runtime.onInstalled?.addListener((details) => {
    if (details?.reason !== "update") return;
    void allowedBeforeUpdate().then((before) => { if (before) reportQuietly(); }, () => undefined);
  });
  permissions.onAdded?.addListener(reportQuietly);
  permissions.onRemoved?.addListener(reportQuietly);
  environment.alarms?.onAlarm?.addListener((alarm) => {
    if (alarm?.name === ARCHIVE_ACCESS_REPORT_ALARM) reportQuietly();
  });

  let lastSession: string | null | undefined;
  return Object.freeze({
    report,
    registrationEnded(result) {
      const failed = result !== null && result.error === "registration_failed";
      const failedBefore = lastRegistration != null && lastRegistration.error === "registration_failed";
      lastRegistration = result;
      if ((result !== null && result.changed) || failed || failed !== failedBefore || lastScriptReason === "pending") {
        reportQuietly();
      }
    },
    preferenceChanged: reportQuietly,
    accountMayHaveChanged() {
      const session = environment.session();
      if (session === undefined) return;
      const state = session.snapshot().state;
      if (state === "initializing" || state === "connecting" || state === "verifying") return;
      const token = session.pageBinding() ?? "";
      if (token === lastSession) return;
      lastSession = token;
      void (async () => {
        if (!(await supported)) return;
        const stored = await storage.get(SAFARI_READINESS_SESSION_KEY);
        if (stored[SAFARI_READINESS_SESSION_KEY] === token) return;
        await storage.set({ [SAFARI_READINESS_SESSION_KEY]: token });
        await report();
      })().catch(() => undefined);
    },
  });
}
