import type {
  AlarmsPort,
  BrowserStorage,
  PermissionsPort,
  RuntimePort,
  ScriptingPort,
} from "./browser-platform.mjs";
import { isPopupSender } from "./first-story-initiation.mjs";

export const EARNED_PERMISSION_REGISTRATION_MESSAGE =
  "TRACE_EARNED_PERMISSION_RECONCILE";
export const EARNED_PERMISSION_STATE_KEY =
  "traceEarnedPermissionOnboardingV1";
const POPUP_OPENED_MESSAGE = "TRACE_ARCHIVE_ACCESS_REPORT";
export const EARNED_PERMISSION_RETRY_ALARM = "traceEarnedPermissionRetry";
export const EARNED_PERMISSION_RETRY_DELAYS_MINUTES: readonly number[] =
  Object.freeze([1, 5, 30, 180]);
export const EARNED_PERMISSION_RETRY_REST_MINUTES = 24 * 60;
export const EARNED_PERMISSION_ENDED_KEY = "traceEarnedPermissionEndedV1";
export const EARNED_PERMISSION_OPTIONAL_ATTEMPT_KEY =
  "traceEarnedPermissionOptionalAttemptV1";
const OPTIONAL_REGISTRATION_TIMEOUT_MS = 5_000;
// Marks an optional script that was registered before and was lost while being renewed.
// This browser has taken it once, so a failure is not a refusal and the next start retries.
const OPTIONAL_RENEWAL_PENDING = "renew|";

export type EarnedPermissionRegistration = Readonly<{
  id: string;
  matches: readonly string[];
  js: readonly string[];
  runAt: string;
  persistAcrossSessions: boolean;
  excludeMatches?: readonly string[];
}>;

export type EarnedPermissionRegistrationConfig = Readonly<{
  version: number;
  registrationMode?: "dynamic" | "static";
  origins: readonly string[];
  registrations: readonly EarnedPermissionRegistration[];
  optionalRegistrations?: readonly EarnedPermissionRegistration[];
}>;

type StoredState = Readonly<{
  grantAt?: number | null;
  registrationVersion?: number | null;
  promptResult?: "granted" | "declined" | null;
  completedAt?: number | null;
}>;

export type EarnedPermissionRegistrationResult = Readonly<{
  ok: boolean;
  completeGrant: boolean;
  registered: boolean;
  changed: boolean;
  grantAt?: number;
  error?: "permission_incomplete" | "registration_failed";
}>;

type GrantReading = Readonly<{
  complete: boolean;
  listed: boolean;
}>;

type Environment = Readonly<{
  runtime: RuntimePort;
  permissions: PermissionsPort;
  scripting?: ScriptingPort;
  storage: BrowserStorage;
  storageMode: "callback" | "promise";
  config: EarnedPermissionRegistrationConfig;
  clock?: () => number;
  reconcileTimeoutMs?: number;
  optionalRegistrationTimeoutMs?: number;
  endedGrantConfirmDelayMs?: number;
  alarms?: AlarmsPort;
  onScriptsRegistered?: () => void;
  onReconcileEnded?: (result: EarnedPermissionRegistrationResult | null) => void;
}>;

const DEFAULT_RECONCILE_TIMEOUT_MS = 5_000;
const DEFAULT_ENDED_GRANT_CONFIRM_DELAY_MS = 2_000;
const UNKNOWN_PERMISSION_STATE = Symbol("unknown permission state");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function callExtensionApi<T>(
  target: Record<string, (...args: unknown[]) => unknown>,
  method: string,
  args: readonly unknown[],
  runtime: RuntimePort,
  mode: "callback" | "promise",
): Promise<T> {
  if (mode === "promise") {
    try {
      return Promise.resolve(target[method]!(...args) as T | PromiseLike<T>);
    } catch (error) {
      return Promise.reject(error);
    }
  }
  return new Promise<T>((resolve, reject) => {
    try {
      target[method]!(...args, (value: T) => {
        const message = runtime.lastError?.message;
        if (message) reject(new Error(message));
        else resolve(value);
      });
    } catch (error) {
      reject(error);
    }
  });
}

function storedState(value: unknown): StoredState {
  if (!isRecord(value)) return Object.freeze({});
  return Object.freeze({
    ...(typeof value.grantAt === "number" && value.grantAt > 0
      ? { grantAt: value.grantAt }
      : {}),
    ...(Number.isInteger(value.registrationVersion) &&
    Number(value.registrationVersion) > 0
      ? { registrationVersion: Number(value.registrationVersion) }
      : {}),
    ...(value.promptResult === "granted" || value.promptResult === "declined"
      ? { promptResult: value.promptResult }
      : {}),
    ...(typeof value.completedAt === "number" && value.completedAt > 0
      ? { completedAt: value.completedAt }
      : {}),
  });
}

export class EarnedPermissionRegistrationController {
  readonly #environment: Environment;
  #generation = 0;
  #running = 0;
  readonly #expected = new Set<Promise<unknown>>();
  #optional: Promise<void> = Promise.resolve();
  #tail: Promise<EarnedPermissionRegistrationResult> = Promise.resolve({
    ok: false,
    completeGrant: false,
    registered: false,
    changed: false,
    error: "permission_incomplete",
  });

  constructor(environment: Environment) {
    this.#environment = environment;
  }

  expect<T>(work: Promise<T>): Promise<T> {
    this.#expected.add(work);
    const done = (): void => { this.#expected.delete(work); };
    work.then(done, done);
    return work;
  }

  pending(): boolean {
    return this.#running > 0 || this.#expected.size > 0;
  }

  async idle(): Promise<void> {
    while (this.pending()) {
      await Promise.allSettled([this.#tail, ...this.#expected]);
    }
  }

  settled(limitMs: number): Promise<boolean> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), limitMs);
      void this.idle().then(() => {
        clearTimeout(timer);
        resolve(true);
      });
    });
  }

  optionalSettled(): Promise<void> {
    return this.#optional;
  }

  #addOptional(
    currentIds: ReadonlySet<string>,
    afterFullRegistration: boolean,
    generation: number,
    renewedIds: readonly string[] = [],
  ): void {
    const missing = (this.#environment.config.optionalRegistrations ?? []).filter(
      ({ id }) => !currentIds.has(id),
    );
    if (missing.length === 0) return;
    const attempt = this.#attemptOptional(missing, afterFullRegistration, generation, renewedIds)
      .catch(() => undefined);
    this.#optional = this.#optional.then(() => attempt);
  }

  async #attemptOptional(
    missing: readonly EarnedPermissionRegistration[],
    afterFullRegistration: boolean,
    generation: number,
    renewedIds: readonly string[],
  ): Promise<void> {
    const { runtime, scripting, storage, storageMode } = this.#environment;
    if (!scripting) return;
    let extensionVersion = "";
    try {
      extensionVersion = runtime.getManifest?.().version ?? "";
    } catch {
      extensionVersion = "";
    }
    const stamp = `${extensionVersion}|${missing.map(({ id }) => id).join(",")}`;
    const renewalStamp = `${OPTIONAL_RENEWAL_PENDING}${stamp}`;
    let renewal = missing.some(({ id }) => renewedIds.includes(id));
    if (!afterFullRegistration) {
      const tried = await storage
        .get(EARNED_PERMISSION_OPTIONAL_ATTEMPT_KEY)
        .then((value) => value[EARNED_PERMISSION_OPTIONAL_ATTEMPT_KEY])
        .catch(() => null);
      if (tried === stamp) return;
      if (typeof tried === "string" && tried.startsWith(OPTIONAL_RENEWAL_PENDING)) renewal = true;
    }
    if (this.#generation !== generation) return;
    // A first offer is recorded before it runs, so a browser that refuses the script is asked
    // once per version. A renewal is recorded as still pending until it succeeds.
    await storage
      .set({ [EARNED_PERMISSION_OPTIONAL_ATTEMPT_KEY]: renewal ? renewalStamp : stamp })
      .catch(() => undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        callExtensionApi<void>(
          scripting as unknown as Record<string, (...args: unknown[]) => unknown>,
          "registerContentScripts",
          [missing],
          runtime,
          storageMode,
        ),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("optional_registration_timeout")),
            this.#environment.optionalRegistrationTimeoutMs ??
              OPTIONAL_REGISTRATION_TIMEOUT_MS,
          );
        }),
      ]);
      if (renewal) {
        await storage
          .set({ [EARNED_PERMISSION_OPTIONAL_ATTEMPT_KEY]: stamp })
          .catch(() => undefined);
      }
    } catch (error) {
      console.warn(
        "[Trace] An optional page script was not registered; the others are unaffected:",
        missing.map(({ id }) => id).join(", "),
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      clearTimeout(timer);
    }
  }

  reconcile(): Promise<EarnedPermissionRegistrationResult> {
    this.#running += 1;
    const next = this.#tail.then(
      () => this.#bounded(),
      () => this.#bounded(),
    );
    this.#tail = next;
    const ended = (): void => { this.#running -= 1; };
    next.then(ended, ended);
    return next;
  }

  #bounded(): Promise<EarnedPermissionRegistrationResult> {
    this.#generation += 1;
    const generation = this.#generation;
    const timeoutMs =
      this.#environment.reconcileTimeoutMs ?? DEFAULT_RECONCILE_TIMEOUT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        if (this.#generation === generation) this.#generation += 1;
        reject(new Error("reconcile_timeout"));
      }, timeoutMs);
    });
    return Promise.race([this.#reconcile(generation), timeout]).finally(() => {
      clearTimeout(timer);
    });
  }

  #assertCurrent(generation: number): void {
    if (this.#generation !== generation) throw new Error("reconcile_superseded");
  }

  async #readGrant(): Promise<GrantReading> {
    const { config, permissions, runtime, storageMode } = this.#environment;
    const [permissionSnapshot, semanticGrant] = await Promise.all([
      callExtensionApi<{ readonly origins?: readonly string[] }>(
        permissions as unknown as Record<string, (...args: unknown[]) => unknown>,
        "getAll",
        [],
        runtime,
        storageMode,
      ).catch(() => UNKNOWN_PERMISSION_STATE),
      typeof permissions.contains === "function"
        ? callExtensionApi<boolean>(
            permissions as unknown as Record<
              string,
              (...args: unknown[]) => unknown
            >,
            "contains",
            [{ origins: config.origins }],
            runtime,
            storageMode,
          ).catch(() => null)
        : Promise.resolve(null),
    ]);
    if (
      permissionSnapshot === UNKNOWN_PERMISSION_STATE &&
      typeof semanticGrant !== "boolean"
    ) {
      throw new Error("permission_state_unavailable");
    }
    const snapshotOrigins =
      typeof permissionSnapshot === "symbol"
        ? undefined
        : permissionSnapshot.origins;
    const granted = new Set<string>(
      Array.isArray(snapshotOrigins)
        ? snapshotOrigins.filter((origin) => typeof origin === "string")
        : [],
    );
    return Object.freeze({
      complete:
        config.origins.length > 0 &&
        (typeof semanticGrant === "boolean"
          ? semanticGrant
          : config.origins.every((origin) => granted.has(origin))),
      listed: typeof permissionSnapshot !== "symbol",
    });
  }

  async #grantHasEnded(first: GrantReading, generation: number): Promise<boolean> {
    if (first.complete || !first.listed) return false;
    const delayMs =
      this.#environment.endedGrantConfirmDelayMs ??
      DEFAULT_ENDED_GRANT_CONFIRM_DELAY_MS;
    if (delayMs > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
    }
    this.#assertCurrent(generation);
    const second = await this.#readGrant().catch(() => null);
    return second !== null && !second.complete && second.listed;
  }

  async #reconcile(generation: number): Promise<EarnedPermissionRegistrationResult> {
    const { config, runtime, scripting, storageMode, storage } =
      this.#environment;
    const [reading, stored, endedConfirmed] = await Promise.all([
      this.#readGrant(),
      storage
        .get(EARNED_PERMISSION_STATE_KEY)
        .then((value) => storedState(value[EARNED_PERMISSION_STATE_KEY]))
        .catch(() => Object.freeze({}) as StoredState),
      storage
        .get(EARNED_PERMISSION_ENDED_KEY)
        .then((value) => typeof value[EARNED_PERMISSION_ENDED_KEY] === "number")
        .catch(() => false),
    ]);
    if (reading.complete && endedConfirmed) {
      await storage.remove(EARNED_PERMISSION_ENDED_KEY).catch(() => undefined);
    }
    const completeGrant = reading.complete;
    const staticRegistration = config.registrationMode === "static";
    if (staticRegistration) {
      if (!completeGrant) {
        return Object.freeze({
          ok: false,
          completeGrant: false,
          registered: false,
          changed: false,
          error: "permission_incomplete",
        });
      }
      const grantAt =
        typeof stored.grantAt === "number"
          ? stored.grantAt
          : (this.#environment.clock?.() ?? Date.now());
      if (
        stored.grantAt !== grantAt ||
        stored.registrationVersion !== config.version ||
        stored.promptResult !== "granted"
      ) {
        this.#assertCurrent(generation);
        await storage.set({
          [EARNED_PERMISSION_STATE_KEY]: {
            ...stored,
            grantAt,
            registrationVersion: config.version,
            promptResult: "granted",
          },
        });
      }
      return Object.freeze({
        ok: true,
        completeGrant: true,
        registered: true,
        changed: false,
        grantAt,
      });
    }
    if (!scripting) {
      return Object.freeze({
        ok: false,
        completeGrant: true,
        registered: false,
        changed: false,
        error: "registration_failed",
      });
    }
    const configuredIds = config.registrations.map(({ id }) => id);
    const current = await callExtensionApi<readonly { readonly id?: string }[]>(
      scripting as unknown as Record<string, (...args: unknown[]) => unknown>,
      "getRegisteredContentScripts",
      [],
      runtime,
      storageMode,
    ).catch(() => []);
    const currentIds = new Set(
      current
        .map(({ id }) => id)
        .filter((id): id is string => typeof id === "string"),
    );
    const registered = configuredIds.every((id) => currentIds.has(id));

    if (!completeGrant) {
      const staleIds = configuredIds.filter((id) => currentIds.has(id));
      const staleOptionalIds = (config.optionalRegistrations ?? [])
        .map(({ id }) => id)
        .filter((id) => currentIds.has(id));
      const hadGrant =
        staleIds.length > 0 ||
        stored.promptResult === "granted" ||
        typeof stored.completedAt === "number";
      const alreadyConfirmed = endedConfirmed && staleIds.length === 0;
      if (hadGrant && !alreadyConfirmed) {
        if (!(await this.#grantHasEnded(reading, generation))) {
          throw new Error("permission_state_unconfirmed");
        }
        this.#assertCurrent(generation);
        await storage
          .set({ [EARNED_PERMISSION_ENDED_KEY]: this.#environment.clock?.() ?? Date.now() })
          .catch(() => undefined);
      }
      const removable = [...staleIds, ...staleOptionalIds];
      if (removable.length > 0) {
        this.#assertCurrent(generation);
        await callExtensionApi<void>(
          scripting as unknown as Record<string, (...args: unknown[]) => unknown>,
          "unregisterContentScripts",
          [{ ids: removable }],
          runtime,
          storageMode,
        ).catch(() => undefined);
      }
      return Object.freeze({
        ok: false,
        completeGrant: false,
        registered: false,
        changed: removable.length > 0,
        error: "permission_incomplete",
      });
    }

    const versionCurrent = stored.registrationVersion === config.version;
    if (registered && versionCurrent) {
      const grantAt =
        typeof stored.grantAt === "number"
          ? stored.grantAt
          : (this.#environment.clock?.() ?? Date.now());
      if (stored.grantAt !== grantAt || stored.promptResult !== "granted") {
        this.#assertCurrent(generation);
        await storage.set({
          [EARNED_PERMISSION_STATE_KEY]: {
            ...stored,
            grantAt,
            registrationVersion: config.version,
            promptResult: "granted",
          },
        });
      }
      this.#addOptional(currentIds, false, generation);
      return Object.freeze({
        ok: true,
        completeGrant: true,
        registered: true,
        changed: false,
        grantAt,
      });
    }

    // A new registration version renews every script registered under the
    // old one, the optional ones included, so they pick up the new files and
    // matches. An optional script that was never registered is left to
    // #addOptional, as before.
    const renewedOptionalIds = versionCurrent
      ? []
      : (config.optionalRegistrations ?? [])
          .map(({ id }) => id)
          .filter((id) => currentIds.has(id));
    const keptIds = new Set(
      [...currentIds].filter((id) => !renewedOptionalIds.includes(id)),
    );
    try {
      const staleIds = [
        ...configuredIds.filter((id) => currentIds.has(id)),
        ...renewedOptionalIds,
      ];
      if (staleIds.length > 0) {
        this.#assertCurrent(generation);
        await callExtensionApi<void>(
          scripting as unknown as Record<string, (...args: unknown[]) => unknown>,
          "unregisterContentScripts",
          [{ ids: staleIds }],
          runtime,
          storageMode,
        );
      }
      this.#assertCurrent(generation);
      await callExtensionApi<void>(
        scripting as unknown as Record<string, (...args: unknown[]) => unknown>,
        "registerContentScripts",
        [config.registrations],
        runtime,
        storageMode,
      );
      const confirmed = await callExtensionApi<
        readonly { readonly id?: string }[]
      >(
        scripting as unknown as Record<string, (...args: unknown[]) => unknown>,
        "getRegisteredContentScripts",
        [],
        runtime,
        storageMode,
      );
      const confirmedIds = new Set(
        confirmed
          .map(({ id }) => id)
          .filter((id): id is string => typeof id === "string"),
      );
      if (!configuredIds.every((id) => confirmedIds.has(id))) {
        throw new Error("registration_not_confirmed");
      }
      const completedAt =
        typeof stored.completedAt === "number" ? stored.completedAt : null;
      const grantAt =
        completedAt !== null && typeof stored.grantAt === "number"
          ? stored.grantAt
          : (this.#environment.clock?.() ?? Date.now());
      this.#assertCurrent(generation);
      await storage.set({
        [EARNED_PERMISSION_STATE_KEY]: {
          ...stored,
          grantAt,
          registrationVersion: config.version,
          promptResult: "granted",
          completedAt,
        },
      });
      this.#addOptional(keptIds, true, generation, renewedOptionalIds);
      return Object.freeze({
        ok: true,
        completeGrant: true,
        registered: true,
        changed: true,
        grantAt,
      });
    } catch {
      return Object.freeze({
        ok: false,
        completeGrant: true,
        registered: false,
        changed: false,
        error: "registration_failed",
      });
    }
  }
}

export function installEarnedPermissionRegistrationRuntime(
  environment: Environment,
): EarnedPermissionRegistrationController {
  const controller = new EarnedPermissionRegistrationController(environment);
  const { alarms, runtime, storage, storageMode } = environment;
  const alarm = (method: string, args: readonly unknown[]): Promise<unknown> =>
    alarms === undefined
      ? Promise.resolve()
      : callExtensionApi<unknown>(
          alarms as unknown as Record<string, (...args: unknown[]) => unknown>,
          method,
          args,
          runtime,
          storageMode,
        ).catch(() => undefined);
  const RETRY_PREFIX = `${EARNED_PERMISSION_RETRY_ALARM}:`;
  const REST_ALARM = `${RETRY_PREFIX}rest`;
  const RETRIES = EARNED_PERMISSION_RETRY_DELAYS_MINUTES.length;
  const ALL_RETRY_ALARMS = [
    ...EARNED_PERMISSION_RETRY_DELAYS_MINUTES.map((_, index) => `${RETRY_PREFIX}${index}`),
    REST_ALARM,
  ];
  const waitingRetries = async (): Promise<readonly string[] | null> => {
    if (typeof alarms?.getAll !== "function") return null;
    try {
      const all = await callExtensionApi<readonly { readonly name?: string }[]>(
        alarms as unknown as Record<string, (...args: unknown[]) => unknown>,
        "getAll",
        [],
        runtime,
        storageMode,
      );
      return all
        .map(({ name }) => name)
        .filter((name): name is string => typeof name === "string" && name.startsWith(RETRY_PREFIX));
    } catch {
      return null;
    }
  };
  let nextRetry: number | null = null;
  const clearRetries = async (): Promise<void> => {
    nextRetry = null;
    for (const name of (await waitingRetries()) ?? ALL_RETRY_ALARMS) {
      await alarm("clear", [name]);
    }
  };
  let unfinished = false;
  const finished = async (registered: boolean, changed: boolean): Promise<void> => {
    const late = unfinished;
    unfinished = false;
    if (registered && (changed || late)) environment.onScriptsRegistered?.();
    await clearRetries();
  };
  const tryLater = async (): Promise<void> => {
    unfinished = true;
    if (typeof alarms?.create !== "function") return;
    let next = nextRetry;
    nextRetry = null;
    if (next === null) {
      const waiting = await waitingRetries();
      if (waiting === null || waiting.length > 0) return;
      next = 0;
    }
    await alarm("create", next < RETRIES
      ? [`${RETRY_PREFIX}${next}`, { delayInMinutes: EARNED_PERMISSION_RETRY_DELAYS_MINUTES[next] }]
      : [REST_ALARM, { delayInMinutes: EARNED_PERMISSION_RETRY_REST_MINUTES }]);
  };
  const reconcile = (): Promise<EarnedPermissionRegistrationResult> => {
    const result = controller.reconcile();
    const ended = (value: EarnedPermissionRegistrationResult | null): void => {
      try { environment.onReconcileEnded?.(value); } catch { }
    };
    void result
      .then(
        (value) => {
          ended(value);
          return value.ok || value.error === "permission_incomplete"
            ? finished(value.ok, value.changed)
            : tryLater();
        },
        () => {
          ended(null);
          return tryLater();
        },
      )
      .catch(() => undefined);
    return result;
  };
  const reconcileAfresh = async (newGrant: boolean): Promise<void> => {
    await clearRetries();
    if (newGrant) await storage.remove(EARNED_PERMISSION_ENDED_KEY).catch(() => undefined);
    await reconcile().catch(() => undefined);
  };
  alarms?.onAlarm?.addListener((fired) => {
    const name = fired?.name;
    if (typeof name !== "string" || !ALL_RETRY_ALARMS.includes(name)) return;
    nextRetry = name === REST_ALARM ? RETRIES : Number(name.slice(RETRY_PREFIX.length)) + 1;
    void reconcile().catch(() => undefined);
  });
  runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!isRecord(message)) return false;
    if (
      message.type === POPUP_OPENED_MESSAGE &&
      isPopupSender(sender, runtime.id)
    ) {
      void reconcile().catch(() => undefined);
      return false;
    }
    if (message.type !== EARNED_PERMISSION_REGISTRATION_MESSAGE) return false;
    void reconcile().then(
      (response) => sendResponse(response),
      () =>
        sendResponse({
          ok: false,
          completeGrant: false,
          registered: false,
          changed: false,
          error: "registration_failed",
        }),
    );
    return true;
  });
  environment.permissions.onAdded?.addListener(() => {
    void controller.expect(reconcileAfresh(true));
  });
  environment.permissions.onRemoved?.addListener(() => {
    void reconcile().catch(() => undefined);
  });
  runtime.onInstalled?.addListener((details) => {
    if (details.reason === "install" || details.reason === "update") {
      void controller.expect(reconcileAfresh(false));
    }
  });
  void reconcile().catch(() => undefined);
  return controller;
}
