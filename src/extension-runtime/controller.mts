import type { PermissionsPort, ScriptingPort } from "./browser-platform.mjs";
import { declaresHostPattern } from "./browser-platform.mjs";
import { collectOpenStoryTabs, encodeOpenStoryTabs } from "./open-story-tabs.mjs";
import { BrowserDeviceSessionProvider } from "./browser-device-session.mjs";
import {
  AccountProjectionService,
  sameAccountScope,
  SessionService,
  type AccountOverlay,
  type AccountScope,
  type LibraryOverlayEntry,
  type AuthenticatedEffectResult,
  type AuthenticatedExecutionResult,
  type DiagnosticEvent,
  type DiagnosticsPort,
  FinishQualificationService,
  LibraryMutationService,
  MetadataContributionService,
  SavedFilterSyncService,
  type FinishQualificationCommand,
  type FinishQualificationResult,
  type LibraryMutationCommand,
  type LibraryMutationResult,
  type MetadataContributionCommand,
  type MetadataContributionFailure,
  type MetadataContributionResult,
  type SavedFilterSyncResult,
  type SessionActionResult,
  type SessionSnapshot,
  StoryCommandService,
  type StoryCommandEvidence,
  type StoryCommandFailure,
  type StoryCommandResult,
  type StoryPresence,
  type StorySaveMode,
  type StoryTrackCommand,
} from "../extension-core/index.mjs";
import {
  sendNativeMessageWithFallback,
  BrowserCredentialPort,
  BrowserSessionCheckPort,
  BrowserSessionStoragePort,
  ExplicitCredentialProvider,
  KernelAlarmState,
  LegacyAccountState,
  NativePendingFirstStoryReader,
  NativePendingStoryHandoffPort,
  NativeStorySaveReceiptPort,
  VerificationApi,
  type PendingFirstStoryResponse,
} from "./browser-adapters.mjs";
import {
  BrowserStorage,
  extensionCall,
  type AlarmsPort,
  type RuntimePort,
  type StorageArea,
  type TabsPort,
} from "./browser-platform.mjs";
import {
  BrowserPrivateRecordDatabase,
  type PrivateRecordDatabase,
} from "./private-database.mjs";
import { AccountDataRepository } from "./account-data-repository.mjs";
import { OverlayLookup, OverlayLookupApi } from "./overlay-lookup.mjs";
import {
  keepsProgressAfterFailure,
  PendingProgressAlarm,
  pendingProgressLibraryState,
  PendingProgressQueue,
  retriesFailedProgress,
  WAITING_SAVE_CLEARED_MESSAGE,
} from "./pending-progress.mjs";
import {
  FINISH_WAITING_CLEARED_MESSAGE,
  keepsFinishAfterFailure,
  PENDING_FINISH_ALARM,
  pendingFinishLibraryStatus,
  PendingFinishQueue,
  retriesFailedFinish,
} from "./pending-finish.mjs";
import {
  archiveHostKindFromSender,
  isBlockedArchivePath,
  isStorySitePattern,
  workKeyFromArchiveUrl,
} from "./archive-sender.mjs";
import {
  AccountStoryProjectionPort,
  StoryCommandApi,
} from "./story-command.mjs";
import { AccountProjectionApi, BrowserProjectionTimesPort } from "./account-summary.mjs";
import { ExtensionCapacityEventApi } from "./billing-conversion.mjs";
import {
  AccountLibraryCommandProjection,
  LibraryCommandApi,
} from "./library-command.mjs";
import {
  finishQualificationCommandFromMessage,
  libraryMutationCommandFromMessage,
} from "./library-command-sender.mjs";
import {
  BrowserFirstStoryInitiator,
  classifyActiveTabUrl,
  firstStoryInitiationFromMessage,
  isPopupSender,
  isTraceWebSender,
  type FirstStoryInitiation,
  type FirstStoryInitiationResult,
} from "./first-story-initiation.mjs";
import {
  BrowserMetadataPreferencePort,
  MetadataContributionApi,
  TraceWebMetadataNotificationPort,
} from "./metadata-contribution.mjs";
import {
  metadataContributionCommandFromMessage,
} from "./metadata-contribution-sender.mjs";
import {
  BrowserSavedFilterRepository,
  SavedFilterSyncAlarm,
  SavedFilterSyncApi,
} from "./saved-filter-sync.mjs";
import {
  isSavedFilterSyncRequest,
} from "./saved-filter-sync-sender.mjs";
import { isPrivateBrowsingSender, storyTrackCommandFromMessage } from "./story-command-sender.mjs";
import {
  BrowserTraceWebNavigation,
  traceWebNavigationRequestFromMessage,
} from "./trace-web-navigation.mjs";
import {
  clearConnectIntent,
  hasConnectIntent,
  rememberConnectIntent,
  rememberConnectReturn,
  readConnectReturn,
} from "./connect-intent.mjs";
import {
  TraceWebStatusNotification,
} from "./trace-web-status.mjs";
import {
  BrowserArchiveReadinessStatus,
  type ArchiveErrorKind,
  type PublicArchiveReadiness,
} from "./archive-readiness-status.mjs";
import {
  ACCOUNT_PROJECTION_REVISION_KEY,
  PAGE_BINDING_PATTERN,
  POPUP_PREFERENCE_KEYS,
  SESSION_MESSAGE_TYPES,
  WORK_KEY_PATTERN,
  boundedProjectionWorkKeys,
  browserKind,
  hideReadEnabled,
  isRecord,
  isSessionAction,
  pageAccountBinding,
  publicCapacityRecovery,
  publicProjection,
  publicWorkState,
  toExtensionStatus,
  toPublicSessionSnapshot,
  type ExtensionStatusResponse,
  type FirstStoryResponse,
  type OpenStoryTabsFound,
  type PopupStateResponse,
  type ProjectionResponse,
  type PublicSessionSnapshot,
  type PublicWorkState,
  type RuntimeResponse,
  type SavedFilterRuntimeResponse,
  type SessionAction,
  type SessionMode,
  type TraceWebNavigationResponse,
  type WorkStateResponse,
} from "./runtime-messages.mjs";

import { NativeLibraryImportProducer } from "./native-import.mjs";
import type { HistoryHandoffResult, HistoryParts, HistoryRead, NativeHistoryHandoffProducer } from "./native-history-handoff.mjs";
import type { HistoryCoverage, WebHistoryAnswer, WebHistoryHandoff, WebHistoryOffer } from "./web-history-handoff.mjs";
import {
  FfnSummaryFill,
  LOCAL_STATE_TTL_MS,
  StoredAttempted,
  StoredFillState,
  createFfnTabReader,
  type ContributionOutcome,
} from "./ffn-summary-fill.mjs";
import { PopupPageRelay, POPUP_PAGE_RELAY } from "./popup-page-relay.mjs";
import { storySaveEnded, storySaveStarted } from "./story-save-activity.mjs";
import { AskWhenRead } from "./ask-when-read.mjs";

export {
  SESSION_MESSAGE_TYPES,
  type SessionMode,
} from "./runtime-messages.mjs";

interface RuntimeEnvironment {
  readonly mode: SessionMode;
  readonly runtime: RuntimePort;
  readonly tabs: TabsPort;
  readonly scripting?: ScriptingPort;
  readonly permissions?: PermissionsPort;
  readonly alarms: AlarmsPort;
  readonly storageArea: StorageArea;
  readonly databaseFactory: IDBFactory;
  readonly privateDatabase?: PrivateRecordDatabase;
  readonly storageMode: "callback" | "promise";
  readonly fetch: typeof fetch;
  readonly apiBase: string;
  readonly webOrigin: string;
  readonly randomId: () => string;
  readonly retryClock?: RetryClock;
  readonly browserDeviceSessions?: boolean;
  readonly nativeImportHandoff?: boolean;
  readonly nativeHistoryHandoff?: NativeHistoryHandoffProducer;
  readonly webHistoryHandoff?: WebHistoryHandoff;
  readonly firstStoryDelay?: (milliseconds: number) => Promise<void>;
  readonly archiveReadinessStatus?: BrowserArchiveReadinessStatus;
  readonly ffnSummaryFill?: {
    readonly sessionArea?: StorageArea | null;
  };
}

interface RetryClock {
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

interface NativeAuthorityPreparation {
  readonly ready: boolean;
  readonly action?: SessionActionResult;
}

type RuntimeHandleResponse =
  | RuntimeResponse
  | ExtensionStatusResponse
  | PendingFirstStoryResponse
  | ProjectionResponse
  | WorkStateResponse
  | PopupStateResponse
  | FirstStoryResponse
  | SavedFilterRuntimeResponse
  | TraceWebNavigationResponse
  | null;

const DEGRADED_STORAGE_SNAPSHOT: SessionSnapshot = Object.freeze({
  state: "degraded",
  accountId: null,
  canExecuteAuthenticated: false,
  reason: "storage_unavailable",
});

const DISABLED_SNAPSHOT: SessionSnapshot = Object.freeze({
  state: "signed_out",
  accountId: null,
  canExecuteAuthenticated: false,
  reason: "none",
});

/** How recent Trace's word on the account must be before it's repeated to anyone. */
const ACCOUNT_CHECK_MS = 30_000;
/**
 * For work that asks Trace something itself with the same key: Trace turns the
 * key down there just the same, so asking first would only be a second request.
 */
const RESUME_MS = 24 * 60 * 60_000;
/** For Keep a Copy reading the Library kept here, which it does on many wakes. */
const KEPT_LIBRARY_CHECK_MS = 5 * 60_000;

const RETRY_DELAYS_MS = Object.freeze([750, 2_500, 8_000] as const);
const PAGE_RETRY_INTERVAL_MS = 15_000;

const DEFAULT_RETRY_CLOCK: RetryClock = Object.freeze({
  setTimeout(callback: () => void, delayMs: number) {
    return globalThis.setTimeout(callback, delayMs);
  },
  clearTimeout(handle: unknown) {
    globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
});

type NativePlatform = "ios" | "desktop" | "android" | "unknown";

// Trace has no Android app, so an Android reader adds their History on the website, as on a computer.
const reviewsHistoryOnWeb = (platform: NativePlatform) => platform === "desktop" || platform === "android";

type RuntimeSender = Parameters<Parameters<RuntimePort["onMessage"]["addListener"]>[0]>[1];

function isSupportedArchiveSender(sender: RuntimeSender | undefined): boolean {
  return archiveHostKindFromSender(sender) !== null;
}

function connectActionForState(state: SessionSnapshot["state"]): SessionAction | null {
  if (state === "signed_out") return "connect";
  if (state === "reconnect_required") return "reconnect";
  if (state === "degraded") return "retry";
  return null;
}

class MemoryDiagnostics implements DiagnosticsPort {
  readonly #events: DiagnosticEvent[] = [];

  record(event: DiagnosticEvent): void {
    this.#events.push(Object.freeze({ ...event }));
    if (this.#events.length > 80) this.#events.shift();
  }
}

export class SessionRuntimeController {
  readonly #trackingAPIOrigin: string;
  #trackingTail: Promise<void> = Promise.resolve();
  readonly #mode: SessionMode;
  readonly #sessionStorage: BrowserSessionStoragePort;
  readonly #credentials: BrowserCredentialPort;
  readonly #database: PrivateRecordDatabase;
  readonly #legacy: LegacyAccountState;
  readonly #alarms: KernelAlarmState;
  readonly #pendingFirstStory: NativePendingFirstStoryReader;
  readonly #service: SessionService;
  readonly #accountData: AccountDataRepository;
  readonly #capacityEvents: ExtensionCapacityEventApi;
  readonly #storyCommands: StoryCommandService;
  #storyAdmission: StoryAdmissionHooks | null = null;
  #storyAbsence: ((workKey: string) => Promise<boolean>) | null = null;
  readonly #libraryMutations: LibraryMutationService;
  readonly #finishQualification: FinishQualificationService;
  readonly #metadataContributions: MetadataContributionService;
  readonly #ffnSummaries: FfnSummaryFill | null;
  readonly #accountCleanups: (() => Promise<void>)[] = [];
  readonly #askWhenRead: AskWhenRead;
  readonly #savedFilters: SavedFilterSyncService;
  readonly #savedFilterApi: SavedFilterSyncApi;
  readonly #savedFilterRepository: BrowserSavedFilterRepository;
  readonly #nativeImportEnabled: boolean;
  readonly #nativeImport: NativeLibraryImportProducer;
  readonly #nativeHistory: NativeHistoryHandoffProducer | null;
  readonly #webHistory: WebHistoryHandoff | null;
  readonly #firstStoryInitiator: BrowserFirstStoryInitiator;
  readonly #openTabs: () => Promise<{ readonly encoded: string; readonly found: OpenStoryTabsFound } | null>;
  readonly #traceWebNavigation: BrowserTraceWebNavigation;
  readonly #traceWebStatus: TraceWebStatusNotification;
  readonly #archiveReadinessStatus: BrowserArchiveReadinessStatus;
  readonly #projection: AccountProjectionService;
  readonly #overlayLookup: OverlayLookup;
  readonly #storage: BrowserStorage;
  readonly #runtime: RuntimePort;
  readonly #tabs: TabsPort;
  readonly #permissions: PermissionsPort | undefined;
  readonly #popupRelay: PopupPageRelay;
  readonly #storageMode: "callback" | "promise";
  readonly #webOrigin: string;
  readonly #retryClock: RetryClock;
  readonly #pendingProgress: PendingProgressQueue;
  readonly #pendingProgressAlarm: PendingProgressAlarm;
  #pendingProgressFlight: Promise<void> | null = null;
  readonly #pendingFinish: PendingFinishQueue;
  readonly #pendingFinishAlarm: PendingProgressAlarm;
  #pendingFinishFlight: Promise<void> | null = null;
  #initialization: Promise<void> | null = null;
  #retiredCleared: Promise<void> | null = null;
  #storageFailure = false;
  #automaticVerificationRetry = false;
  #verificationBackedOff = false;
  #lastPageRetryAt = Number.NEGATIVE_INFINITY;
  #archiveConnectFlight: Promise<RuntimeResponse | null> | null = null;
  #openingConnectTab: Promise<void> | null = null;
  #retryAttempt = 0;
  #retryGeneration = 0;
  #retryTimer: unknown | null = null;
  #platform: Promise<NativePlatform> | null = null;
  #nativeAuthorityPreparation: Promise<NativeAuthorityPreparation> | null = null;
  #accountTransitionTail: Promise<void> = Promise.resolve();
  #savedFilterSyncInFlight: Promise<SavedFilterSyncResult> | null = null;
  #savedFilterSyncQueued = false;
  #savedFilterSyncQueuedWithCurrentAuthority = false;
  #savedFilterAdoptedScope: string | null = null;
  #lastPublishedStatusKey: string | null = null;
  #statusPublicationTail: Promise<void> = Promise.resolve();

  constructor(environment: RuntimeEnvironment) {
    this.#trackingAPIOrigin = environment.apiBase;
    this.#mode = environment.mode;
    this.#nativeImportEnabled = environment.nativeImportHandoff === true;
    this.#nativeImport = new NativeLibraryImportProducer({ runtime: environment.runtime,
      mode: environment.storageMode, apiOrigin: environment.apiBase, randomID: environment.randomId });
    this.#nativeHistory = environment.nativeHistoryHandoff ?? null;
    this.#webHistory = environment.webHistoryHandoff ?? null;
    const storage = new BrowserStorage(
      environment.storageArea,
      environment.runtime,
      environment.storageMode,
    );
    this.#storage = storage;
    this.#archiveReadinessStatus =
      environment.archiveReadinessStatus ??
      new BrowserArchiveReadinessStatus(storage);
    this.#runtime = environment.runtime;
    this.#tabs = environment.tabs;
    this.#permissions = environment.permissions;
    this.#popupRelay = new PopupPageRelay({
      runtime: environment.runtime, tabs: environment.tabs, mode: environment.storageMode,
      scope: () => this.#service.publicationScope(),
      execute: (message, sender, scope) => this.#executeRelayedCommand(message, sender, scope),
    });
    this.#storageMode = environment.storageMode;
    this.#webOrigin = new URL(environment.webOrigin).origin;
    this.#database = environment.privateDatabase ?? new BrowserPrivateRecordDatabase(
      environment.databaseFactory,
    );
    this.#sessionStorage = new BrowserSessionStoragePort(this.#database);
    this.#pendingProgress = new PendingProgressQueue(this.#database);
    this.#pendingProgressAlarm = new PendingProgressAlarm(
      environment.alarms,
      environment.runtime,
      environment.storageMode,
    );
    this.#pendingFinish = new PendingFinishQueue(this.#database);
    this.#askWhenRead = new AskWhenRead(this.#database);
    this.#pendingFinishAlarm = new PendingProgressAlarm(
      environment.alarms,
      environment.runtime,
      environment.storageMode,
      PENDING_FINISH_ALARM,
    );
    // Signing out or a change of account throws away saves that were waiting to be sent.
    this.#accountCleanups.push(() => this.#dropPendingProgress());
    this.#accountCleanups.push(() => this.#dropPendingFinish());
    this.#accountCleanups.push(() => this.#askWhenRead.clear());
    this.#legacy = new LegacyAccountState(storage);
    this.#alarms = new KernelAlarmState(
      environment.alarms,
      environment.runtime,
      environment.storageMode,
    );
    this.#pendingFirstStory = new NativePendingFirstStoryReader(
      environment.runtime,
      environment.storageMode,
    );
    this.#retryClock = environment.retryClock ?? DEFAULT_RETRY_CLOCK;
    const pageProvider = new ExplicitCredentialProvider({
      runtime: environment.runtime, tabs: environment.tabs, mode: environment.storageMode,
      webOrigin: environment.webOrigin, randomId: environment.randomId,
    });
    const provider = environment.browserDeviceSessions ? new BrowserDeviceSessionProvider({
      provider: pageProvider, isNative: () => pageProvider.isNative(), database: this.#database,
      fetch: environment.fetch, apiBase: environment.apiBase,
      ...(environment.runtime.getManifest?.().version ? { clientVersion: environment.runtime.getManifest!().version! } : {}),
    }) : pageProvider;
    this.#credentials = new BrowserCredentialPort(this.#database, provider, environment.randomId);
    this.#service = new SessionService({
      storage: this.#sessionStorage,
      checks: new BrowserSessionCheckPort(this.#database),
      credentials: this.#credentials,
      api: new VerificationApi(environment.fetch, environment.apiBase, (disposition) => {
        this.#automaticVerificationRetry = disposition === "automatic";
        this.#verificationBackedOff = disposition === "manual";
      }),
      diagnostics: new MemoryDiagnostics(),
    });
    this.#capacityEvents = new ExtensionCapacityEventApi(
      environment.fetch,
      environment.apiBase,
    );
    this.#savedFilterApi = new SavedFilterSyncApi(
      environment.fetch,
      environment.apiBase,
    );
    this.#savedFilterRepository = new BrowserSavedFilterRepository({
      storage,
      session: this.#service,
      randomId: environment.randomId,
    });
    this.whenAccountLeaves(() => this.#savedFilterRepository.clearAccountData());
    const webHistory = this.#webHistory;
    if (webHistory !== null) this.whenAccountLeaves(() => webHistory.discard());
    this.#savedFilters = new SavedFilterSyncService({
      session: this.#service,
      api: this.#savedFilterApi,
      repository: this.#savedFilterRepository,
      clock: { now: () => new Date().toISOString() },
    });
    this.#accountData = new AccountDataRepository(this.#database, this.#service);
    this.#projection = new AccountProjectionService({
      session: this.#service,
      api: new AccountProjectionApi(environment.fetch, environment.apiBase),
      repository: this.#accountData,
      times: new BrowserProjectionTimesPort(this.#database),
      clock: { now: () => Date.now() },
    });
    this.#overlayLookup = new OverlayLookup({
      session: this.#service,
      api: new OverlayLookupApi(environment.fetch, environment.apiBase),
      revision: () => this.#accountData.overlayRevision(),
      storyRevision: (workKey) => this.#accountData.storyRevision(workKey),
      clock: { now: () => Date.now() },
    });
    this.#metadataContributions = new MetadataContributionService({
      session: this.#service,
      api: new MetadataContributionApi(environment.fetch, environment.apiBase),
      preference: new BrowserMetadataPreferencePort(storage),
      authority: {
        prepare: async () => {
          const preparation = await this.#prepareNativeAuthority();
          if (!preparation.ready) throw new Error("the Trace app is not ready");
        },
      },
      projection: {
        invalidate: () => this.#projection.invalidate(),
      },
      notification: new TraceWebMetadataNotificationPort({
        runtime: environment.runtime,
        tabs: environment.tabs,
        mode: environment.storageMode,
        webOrigin: environment.webOrigin,
      }),
    });
    const libraryCommandPorts = {
      session: this.#service,
      api: new LibraryCommandApi(environment.fetch, environment.apiBase),
      projection: new AccountLibraryCommandProjection(
        this.#projection,
        this.#accountData,
      ),
      finishOperationIds: {
        create: environment.randomId,
      },
    };
    this.#libraryMutations = new LibraryMutationService(libraryCommandPorts);
    this.#finishQualification = new FinishQualificationService(libraryCommandPorts);
    this.#openTabs = async () => {
      const payload = await collectOpenStoryTabs({ runtime: environment.runtime, tabs: environment.tabs,
        ...(environment.scripting ? { scripting: environment.scripting } : {}),
        ...(environment.permissions ? { permissions: environment.permissions } : {}), mode: environment.storageMode });
      const encoded = payload ? encodeOpenStoryTabs(payload) : null;
      return payload && encoded
        ? { encoded, found: { stories: payload.items.length, tabs: payload.scan.considered } } : null;
    };
    this.#firstStoryInitiator = new BrowserFirstStoryInitiator({
      runtime: environment.runtime,
      tabs: environment.tabs,
      mode: environment.storageMode,
      webOrigin: environment.webOrigin,
      ...(environment.firstStoryDelay === undefined
        ? {}
        : { delay: environment.firstStoryDelay }),
      ...(environment.mode === "kernel"
        ? { collectFromPage: (tabId: number) => this.#popupRelay.collect(tabId) }
        : {}),
    });
    this.#traceWebNavigation = new BrowserTraceWebNavigation({
      runtime: environment.runtime,
      tabs: environment.tabs,
      mode: environment.storageMode,
      webOrigin: environment.webOrigin,
    });
    this.#traceWebStatus = new TraceWebStatusNotification({
      runtime: environment.runtime,
      tabs: environment.tabs,
      mode: environment.storageMode,
      webOrigin: environment.webOrigin,
    });
    this.#ffnSummaries = environment.ffnSummaryFill === undefined || environment.mode !== "kernel"
      ? null
      : this.#createFfnSummaryFill(environment, environment.ffnSummaryFill, storage);
    this.#storyCommands = new StoryCommandService({
      session: this.#service,
      api: new StoryCommandApi(environment.fetch, environment.apiBase),
      projection: new AccountStoryProjectionPort(this.#accountData),
      receipt: new NativeStorySaveReceiptPort(
        environment.runtime,
        environment.storageMode,
        environment.apiBase,
        () => this.publishTrackingPreference(),
      ),
      handoff: new NativePendingStoryHandoffPort(
        environment.runtime,
        environment.storageMode,
      ),
      clock: { now: () => Date.now() },
      absence: {
        absent: (workKey) => this.#storyAbsence?.(workKey) ?? Promise.resolve(false),
      },
    });
  }

  #summaryFillShared(
    environment: RuntimeEnvironment,
    sessionArea: StorageArea | null,
    storage: BrowserStorage,
    source: "ao3" | "ffn",
  ) {
    const preference = new BrowserMetadataPreferencePort(storage);
    const apiBase = environment.apiBase.replace(/\/$/, "");
    const call = <T,>(target: unknown, method: string, args: readonly unknown[]) =>
      extensionCall<T>(
        target as Record<string, (...args: unknown[]) => unknown>,
        method,
        args,
        environment.runtime,
        environment.storageMode,
      );
    const { tabs, scripting, permissions } = environment;
    const localArea = {
      get: (key: string) => storage.get(key),
      set: (items: Record<string, unknown>) => storage.set(items),
      remove: (key: string) => storage.remove(key),
    };
    return {
      stateArea: sessionArea !== null
        ? {
            get: (key: string) => call(sessionArea, "get", [key]),
            set: (items: Record<string, unknown>) => call(sessionArea, "set", [items]),
            remove: (key: string) => call(sessionArea, "remove", [key]),
          }
        : localArea,
      stateTtl: sessionArea !== null ? null : LOCAL_STATE_TTL_MS,
      attemptedArea: localArea,
      tabReader: {
        hasScripting: typeof scripting?.executeScript === "function" && typeof tabs.get === "function",
        getTab: (sourceTabId: number) => call(tabs, "get", [sourceTabId]),
        executeScript: (details: Record<string, unknown>) => call(scripting, "executeScript", [details]),
        containsOrigin: async (origin: string) => typeof permissions?.contains === "function" &&
          await call<boolean>(permissions, "contains", [{ origins: [origin] }]) === true,
      },
      account: (): string | null => {
        const scope = this.#service.publicationScope();
        return scope === null ? null : `${scope.accountId}:${scope.epoch}`;
      },
      contributionsEnabled: () => preference.enabled(),
      listGaps: async (): Promise<readonly string[] | null> => {
        const result = await this.#service.executeAuthenticated(async (credential) => {
          let response: Response;
          try {
            response = await environment.fetch(`${apiBase}/api/extension/library/summary-gaps`, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${credential}`,
              },
              body: JSON.stringify({ source }),
            });
          } catch {
            return { kind: "success" as const, value: null };
          }
          if ([401, 403, 410].includes(response.status)) {
            return { kind: "auth_rejected" as const };
          }
          if (response.status !== 200) return { kind: "success" as const, value: null };
          const body: unknown = await response.json().catch(() => null);
          const ids = isRecord(body) && body.success === true && isRecord(body.data)
            ? body.data.sourceStoryIds
            : null;
          return {
            kind: "success" as const,
            value: Array.isArray(ids) && ids.every((id) => typeof id === "string")
              ? ids as readonly string[]
              : null,
          };
        });
        return result.kind === "published" ? result.value : null;
      },
      contribute: async (
        summaries: readonly { readonly storyId: string; readonly summary: string }[],
      ): Promise<ContributionOutcome> => {
        const result = await this.#metadataContributions.execute(Object.freeze({
          kind: "library_metadata_refresh",
          hostKind: source,
          workKeys: Object.freeze(summaries.map(({ storyId }) => `${source}:${storyId}`)),
          payload: Object.freeze({
            items: Object.freeze(summaries.map(({ storyId, summary }) => Object.freeze({
              source,
              sourceStoryId: storyId,
              url: source === "ffn"
                ? `https://www.fanfiction.net/s/${storyId}/`
                : `https://archiveofourown.org/works/${storyId}`,
              summary,
            }))),
          }),
        }));
        return result.kind === "accepted"
          ? "accepted"
          : result.kind === "skipped" ? "skipped" : "failed";
      },
    };
  }

  #createFfnSummaryFill(
    environment: RuntimeEnvironment,
    options: NonNullable<RuntimeEnvironment["ffnSummaryFill"]>,
    storage: BrowserStorage,
  ): FfnSummaryFill {
    const shared = this.#summaryFillShared(environment, options.sessionArea ?? null, storage, "ffn");
    return new FfnSummaryFill({
      clock: { now: () => Date.now() },
      state: new StoredFillState(shared.stateArea, shared.stateTtl === null ? {} : { ttlMs: shared.stateTtl }),
      tabs: createFfnTabReader(shared.tabReader),
      attempted: new StoredAttempted(shared.attemptedArea),
      account: shared.account,
      contributionsEnabled: shared.contributionsEnabled,
      listGaps: shared.listGaps,
      contribute: shared.contribute,
    });
  }

  async start(
    maxCheckAgeMs = ACCOUNT_CHECK_MS,
    { joinRead = true, awaitKeyMs = null }: Readonly<{ joinRead?: boolean; awaitKeyMs?: number | null }> = {},
  ): Promise<void> {
    this.#initialization ??= this.#startOnce(maxCheckAgeMs);
    await this.#initialization;
    if (this.#service.isResumed()) {
      // A Library read on its way settles it without another request.
      if (maxCheckAgeMs < RESUME_MS && joinRead) await this.#projection.settled();
      await this.#service.confirm(maxCheckAgeMs);
      this.#retryIfResumeLost();
    }
    // A key being replaced settles first, for as long as whoever asked can wait.
    const settled = this.#service.refreshed();
    if (awaitKeyMs === null) await settled;
    else if (awaitKeyMs > 0) {
      let timer: ReturnType<typeof globalThis.setTimeout> | undefined;
      await Promise.race([settled, new Promise<void>((resolve) => {
        timer = globalThis.setTimeout(resolve, awaitKeyMs);
      })]);
      globalThis.clearTimeout(timer);
    }
  }

  /** Clears what earlier versions left behind. Asks Trace nothing. */
  clearRetired(): Promise<void> {
    this.#retiredCleared ??= this.#legacy.clear().then(() => this.#alarms.clearRetired())
      .catch((error: unknown) => {
        this.#retiredCleared = null;
        throw error;
      });
    return this.#retiredCleared;
  }

  /** For work that asks Trace something itself. See RESUME_MS. */
  #startToAsk(): Promise<void> {
    return this.start(RESUME_MS);
  }

  /** A session taken up again that then couldn't reach Trace is retried like a failed check. */
  #retryIfResumeLost(): void {
    if (!this.#service.takeResumeLost()) return;
    this.#automaticVerificationRetry = true;
    this.#reconcileAutomaticRetry();
  }

  publishTrackingPreference(): Promise<void> {
    const operation = this.#trackingTail.then(async () => {
      if (this.#mode !== "kernel" || !(await this.#usesNativeAccountAuthority())) return;
      await this.start();
      const context = await sendNativeMessageWithFallback(this.#runtime, this.#storageMode,
        { type: "TRACE_IOS_TRACKING_PREFERENCE_PREPARE", apiOrigin: this.#trackingAPIOrigin });
      if (!isRecord(context) || context.ok !== true || !isRecord(context.provider)) return;
      const preparation = await this.#prepareNativeAuthority();
      const scope = this.#service.publicationScope();
      if (!preparation.ready || !scope) return;
      let values = await this.#storage.get(["prefAutoTrackEnabled", "prefAutoTrackSetAt", "prefAutoTrackFirstObservedAt"]);
      let setAt = values.prefAutoTrackSetAt ?? values.prefAutoTrackFirstObservedAt;
      if (typeof setAt !== "number" || !Number.isFinite(setAt) || setAt <= 0) {
        setAt = Date.now();
        await this.#storage.set({ prefAutoTrackFirstObservedAt: setAt });
        values = await this.#storage.get(["prefAutoTrackEnabled", "prefAutoTrackSetAt"]);
        setAt = values.prefAutoTrackSetAt ?? setAt;
      }
      if (!sameAccountScope(scope, this.#service.publicationScope())) return;
      await sendNativeMessageWithFallback(this.#runtime, this.#storageMode, {
        type: "TRACE_IOS_TRACKING_PREFERENCE", version: 1,
        apiOrigin: this.#trackingAPIOrigin, accountID: scope.accountId,
        provider: context.provider, enabled: values.prefAutoTrackEnabled !== false, setAt, observedAt: Date.now(),
      });
    }).catch(() => { });
    this.#trackingTail = operation;
    return operation;
  }

  snapshot(): SessionSnapshot {
    if (this.#storageFailure) return DEGRADED_STORAGE_SNAPSHOT;
    if (this.#mode === "disabled") return DISABLED_SNAPSHOT;
    return this.#service.snapshot();
  }

  async handle(
    message: unknown,
    sender?: RuntimeSender,
  ): Promise<RuntimeHandleResponse> {
    const response = await this.#dispatch(message, sender);
    this.#retryIfResumeLost();
    if (typeof sender?.tab?.id === "number") {
      const hostKind = archiveHostKindFromSender(sender);
      if (hostKind === "ffn" && this.#ffnSummaries !== null) {
        void this.#ffnSummaries.ffnPageActivity(sender.tab.id);
      }
    }
    if (
      this.#mode !== "kernel" ||
      !isRecord(response) ||
      !isRecord(response.snapshot) ||
      !isSupportedArchiveSender(sender)
    ) {
      return response;
    }
    return Object.freeze({ ...response, binding: this.#pageBinding() }) as RuntimeHandleResponse;
  }

  #pageBinding(): string | null {
    if (this.#storageFailure || this.#mode !== "kernel") return null;
    return pageAccountBinding(this.#service.displayScope());
  }

  async #dispatch(
    message: unknown,
    sender?: RuntimeSender,
  ): Promise<RuntimeHandleResponse> {
    if (!isRecord(message) || typeof message.type !== "string") return null;
    if (message.type === POPUP_PAGE_RELAY) {
      if (this.#mode !== "kernel" || !this.#popupRelay.accepts(message, sender)) return null;
      await this.start();
      await this.#prepareNativeAuthority();
      return await this.#popupRelay.request(message.tabId, message.command) as RuntimeHandleResponse;
    }
    if (!Object.values(SESSION_MESSAGE_TYPES).includes(message.type as never)) return null;
    switch (message.type) {
      case SESSION_MESSAGE_TYPES.snapshot:
      case SESSION_MESSAGE_TYPES.action:
        return this.#handleSessionMessage(message, sender);
      case SESSION_MESSAGE_TYPES.status:
        return this.#handleStatusMessage(message, sender);
      case SESSION_MESSAGE_TYPES.archiveConnect:
        return this.#handleArchiveConnectMessage(message, sender);
      case SESSION_MESSAGE_TYPES.traceWebReady:
        return this.#handleTraceWebReadyMessage(message, sender);
      case SESSION_MESSAGE_TYPES.openTraceUrl:
        return this.#handleTraceNavigationMessage(message, sender);
      case SESSION_MESSAGE_TYPES.pendingFirstStory:
      case SESSION_MESSAGE_TYPES.projection:
      case SESSION_MESSAGE_TYPES.workState:
      case SESSION_MESSAGE_TYPES.popupState:
        return this.#handleReadMessage(message, sender);
      case SESSION_MESSAGE_TYPES.capacityRecovery:
        return this.#handleCapacityRecoveryMessage(message, sender);
      case SESSION_MESSAGE_TYPES.savedFilterSync:
        return this.#handleSavedFilterMessage(message, sender);
      case SESSION_MESSAGE_TYPES.importTrigger:
      case SESSION_MESSAGE_TYPES.importOpenTabs:
      case SESSION_MESSAGE_TYPES.firstStoryAdd:
        return this.#handleFirstStoryMessage(message, sender);
      case SESSION_MESSAGE_TYPES.metadataBroadcast:
      case SESSION_MESSAGE_TYPES.libraryMetadataRefresh:
        return this.#handleMetadataMessage(message, sender);
      case SESSION_MESSAGE_TYPES.setHiddenWork:
      case SESSION_MESSAGE_TYPES.setReaderStatus:
      case SESSION_MESSAGE_TYPES.patchLibraryEntry:
      case SESSION_MESSAGE_TYPES.finishQualification:
        return this.#handleLibraryMessage(message, sender);
      case SESSION_MESSAGE_TYPES.connectAndSave:
      case SESSION_MESSAGE_TYPES.quickAdd:
      case SESSION_MESSAGE_TYPES.autoTrack:
        return this.#handleStoryMessage(message, sender);
      default:
        return null;
    }
  }

  async #handleSessionMessage(
    message: Record<string, unknown>,
    sender: RuntimeSender | undefined,
  ): Promise<RuntimeResponse | null> {
    if (
      !isPopupSender(sender, this.#runtime.id) &&
      !isTraceWebSender(sender, this.#runtime.id, this.#webOrigin)
    ) {
      return null;
    }
    if (
      (message.type === SESSION_MESSAGE_TYPES.snapshot &&
        Object.keys(message).length !== 1) ||
      (message.type === SESSION_MESSAGE_TYPES.action &&
        Object.keys(message).length !== 2)
    ) {
      return null;
    }
    const leaving = message.action === "disconnect" || message.action === "cancel";
    // Signing out needs neither a check nor a new key.
    if (leaving) await this.start(RESUME_MS, { awaitKeyMs: 0 });
    else await this.start();
    if (message.type === SESSION_MESSAGE_TYPES.snapshot) {
      const state = this.snapshot().state;
      if (
        isPopupSender(sender, this.#runtime.id) &&
        (state === "signed_out" || state === "reconnect_required") &&
        (await this.#usesNativeAccountAuthority())
      ) {
        const preparation = await this.#prepareNativeAuthority();
        return this.#response(preparation.action);
      }
      if (
        isPopupSender(sender, this.#runtime.id) &&
        state === "degraded" &&
        (await this.#usesNativeAccountAuthority())
      ) {
        return this.#response((await this.#connectForCurrentState()) ?? undefined);
      }
      return this.#response();
    }
    if (!isSessionAction(message.action)) return this.#response({ kind: "ignored" });
    if (leaving) {
      await clearConnectIntent(this.#storage);
    }
    const result = await this.#runManualAction(message.action, true);
    if (
      isPopupSender(sender, this.#runtime.id) &&
      (message.action === "connect" || message.action === "reconnect")
    ) {
      const traceOpened = await this.#openTraceForPopupConnect();
      if (traceOpened !== null) return Object.freeze({ ...this.#response(result), traceOpened });
    }
    return this.#response(result);
  }

  async #openTraceForPopupConnect(): Promise<boolean | null> {
    const snapshot = this.snapshot();
    if (
      this.#mode !== "kernel" ||
      snapshot.state !== "signed_out" ||
      snapshot.reason !== "credential_absent" ||
      (await this.#usesNativeAccountAuthority())
    ) {
      return null;
    }
    if (this.#openingConnectTab) {
      await this.#openingConnectTab;
      return true;
    }
    await rememberConnectIntent(this.#storage);
    let traceOpened = false;
    const opening = (async () => {
      const sourceTabId = await this.#traceWebNavigation.activeArchiveTabId();
      const tab = await this.#traceWebNavigation.openTab(`${this.#webOrigin}/`);
      traceOpened = tab !== null;
      if (sourceTabId !== null && typeof tab?.id === "number" && await hasConnectIntent(this.#storage)) {
        await rememberConnectReturn(this.#storage, sourceTabId, tab.id);
      }
    })();
    this.#openingConnectTab = opening;
    try { await opening; } finally { if (this.#openingConnectTab === opening) this.#openingConnectTab = null; }
    return traceOpened;
  }

  async #handleArchiveConnectMessage(
    message: Record<string, unknown>,
    sender: RuntimeSender | undefined,
  ): Promise<RuntimeResponse | null> {
    const host = archiveHostKindFromSender(sender);
    if (
      Object.keys(message).length !== 1 ||
      host === null ||
      isBlockedArchivePath(sender?.tab?.url ?? sender?.url, host)
    ) {
      return null;
    }
    if (this.#archiveConnectFlight) return this.#archiveConnectFlight;
    const flight = this.#connectFromArchive(sender);
    this.#archiveConnectFlight = flight;
    try { return await flight; }
    finally { if (this.#archiveConnectFlight === flight) this.#archiveConnectFlight = null; }
  }

  async #connectFromArchive(sender: RuntimeSender | undefined): Promise<RuntimeResponse> {
    await this.start();
    if (this.#mode === "disabled") return this.#response(undefined, "commands_unavailable");
    const action = await this.#connectForCurrentState();
    const state = this.snapshot().state;
    if (
      state === "connected" ||
      state === "degraded" ||
      action === null ||
      action.kind === "stale" || action.kind === "ignored" || action.kind === "storage_error" ||
      (await this.#usesNativeAccountAuthority())
    ) {
      return this.#response(action ?? undefined);
    }
    await rememberConnectIntent(this.#storage);
    let traceOpened = false;
    const opening = (async () => {
      const tab = await this.#traceWebNavigation.openTab(`${this.#webOrigin}/`);
      traceOpened = tab !== null;
      if (typeof sender?.tab?.id === "number" && typeof tab?.id === "number" && await hasConnectIntent(this.#storage)) {
        await rememberConnectReturn(this.#storage, sender.tab.id, tab.id);
      }
    })();
    this.#openingConnectTab = opening;
    try { await opening; } finally { if (this.#openingConnectTab === opening) this.#openingConnectTab = null; }
    return Object.freeze({ ...this.#response(action), traceOpened });
  }

  async #handleTraceWebReadyMessage(
    message: Record<string, unknown>,
    sender: RuntimeSender | undefined,
  ): Promise<RuntimeResponse | null> {
    if (
      Object.keys(message).length !== 1 ||
      !isTraceWebSender(sender, this.#runtime.id, this.#webOrigin)
    ) {
      return null;
    }
    await this.start();
    await this.#openingConnectTab;
    if (this.#mode !== "kernel" || !(await hasConnectIntent(this.#storage))) {
      return this.#response();
    }
    if (this.snapshot().state === "connected") {
      await clearConnectIntent(this.#storage);
      return this.#response();
    }
    const returnTarget = await readConnectReturn(this.#storage);
    const action = await this.#connectForCurrentState();
    if (this.snapshot().state === "connected" && returnTarget !== null && returnTarget.connectTabId === sender?.tab?.id) {
      await this.#traceWebNavigation.returnToArchive(returnTarget.sourceTabId, returnTarget.connectTabId);
    }
    return this.#response(action ?? undefined);
  }

  async #handleStatusMessage(
    message: Record<string, unknown>,
    sender: RuntimeSender | undefined,
  ): Promise<ExtensionStatusResponse | null> {
    // Trace's website waits a second at most, so nothing slow can hold this up.
    await this.start(ACCOUNT_CHECK_MS, { joinRead: false, awaitKeyMs: 500 });
    if (
      Object.keys(message).length !== 2 ||
      typeof message.nonce !== "string" ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(message.nonce) ||
      !isTraceWebSender(sender, this.#runtime.id, this.#webOrigin)
    ) {
      return null;
    }
    return this.#extensionStatus();
  }

  async #handleTraceNavigationMessage(
    message: Record<string, unknown>,
    sender: RuntimeSender | undefined,
  ): Promise<TraceWebNavigationResponse | null> {
    const request = traceWebNavigationRequestFromMessage(
      message,
      sender,
      this.#webOrigin,
    );
    if (request === null) return null;
    await this.start();
    if (this.#mode === "disabled") {
      return Object.freeze({ ok: false, error: "commands_unavailable" });
    }
    if (request.kind === "invalid") {
      return Object.freeze({ ok: false, error: "invalid_trace_url" });
    }
    return await this.#traceWebNavigation.open(request.url)
      ? Object.freeze({ ok: true })
      : Object.freeze({ ok: false, error: "open_failed" });
  }

  async #handleReadMessage(
    message: Record<string, unknown>,
    sender: RuntimeSender | undefined,
  ): Promise<
    | PendingFirstStoryResponse
    | ProjectionResponse
    | WorkStateResponse
    | PopupStateResponse
    | null
  > {
    await this.#startToAsk();
    if (message.type === SESSION_MESSAGE_TYPES.pendingFirstStory) {
      return isSupportedArchiveSender(sender)
        ? this.#pendingFirstStory.read()
        : { ok: false, error: "native_unavailable" };
    }
    if (message.type === SESSION_MESSAGE_TYPES.projection) {
      const workKeys = boundedProjectionWorkKeys(message.workKeys, sender);
      if (workKeys === null) return null;
      await this.#bootstrapNativeAuthorityForArchiveRead();
      const accountData = await this.#overlayLookup.fill(await this.#readLibrary(), workKeys);
      const projection = publicProjection(accountData, workKeys);
      const askUntil = await this.#readAskWhenRead();
      const asking: Record<string, number> = {};
      for (const workKey of workKeys) {
        const until = askUntil(workKey, projection.entries[workKey]?.entryId);
        if (until !== undefined) asking[workKey] = until;
      }
      return Object.freeze({
        ok: true,
        snapshot: this.#publicSnapshot(),
        projection: Object.keys(asking).length === 0 ? projection : Object.freeze({ ...projection, askWhenRead: Object.freeze(asking) }),
      });
    }
    if (message.type === SESSION_MESSAGE_TYPES.workState) {
      const host = archiveHostKindFromSender(sender);
      const workKey = typeof message.workKey === "string" ? message.workKey : "";
      const senderUrl = sender?.tab?.url ?? sender?.url;
      if (
        host === null ||
        isBlockedArchivePath(senderUrl, host) ||
        !WORK_KEY_PATTERN.test(workKey) ||
        workKey !== workKeyFromArchiveUrl(senderUrl, host)
      ) {
        return null;
      }
      await this.#bootstrapNativeAuthorityForArchiveRead();
      const accountData = await this.#overlayLookup.fill(await this.#readLibrary(), [workKey]);
      const waiting = await this.#progressWaiting(workKey, accountData);
      // A story page opening is a chance to send saves that are waiting.
      if (waiting || await this.#pendingProgress.any().catch(() => false)) void this.retryPendingProgress();
      if (await this.#pendingFinish.any().catch(() => false)) void this.retryPendingFinish();
      return Object.freeze({
        ok: true,
        snapshot: this.#publicSnapshot(),
        state: await this.#withAskWhenRead(publicWorkState(accountData, workKey)),
        ...(waiting ? { waitingToSave: true as const } : {}),
      });
    }
    if (!isPopupSender(sender, this.#runtime.id)) return null;
    void this.retryPendingProgress();
    void this.retryPendingFinish();
    return this.#popupState();
  }

  async #handleSavedFilterMessage(
    message: Record<string, unknown>,
    sender: RuntimeSender | undefined,
  ): Promise<SavedFilterRuntimeResponse | null> {
    if (!isSavedFilterSyncRequest(message, sender)) return null;
    await this.#startToAsk();
    return this.#savedFilterResponse(await this.#runSavedFilterSync());
  }

  async #handleCapacityRecoveryMessage(
    message: Record<string, unknown>,
    sender: RuntimeSender | undefined,
  ): Promise<RuntimeResponse | null> {
    const host = archiveHostKindFromSender(sender);
    const senderUrl = sender?.tab?.url ?? sender?.url;
    if (
      host === null ||
      isBlockedArchivePath(senderUrl, host) ||
      Object.keys(message).length !== 3 ||
      (message.action !== "shown" && message.action !== "dismissed") ||
      (message.surface !== "story" && message.surface !== "listing")
    ) {
      return null;
    }
    await this.#startToAsk();
    const preparation = await this.#prepareNativeAuthority();
    const scope = this.#service.publicationScope();
    if (!preparation.ready || scope === null) {
      return this.#response(
        preparation.action,
        preparation.action?.kind === "unavailable"
          ? "unavailable"
          : "not_authenticated",
      );
    }
    const result = await this.#accountData.acknowledgeCapacityRecovery(
      scope,
      message.action,
      Date.now(),
    );
    const accountData = result.kind === "published"
      ? result.value
      : await this.#accountData.read().catch(() => null);
    if (result.kind === "published") {
      await this.#service.executeAuthenticated((credential) =>
        this.#capacityEvents.record(credential, {
          event: message.action === "shown"
            ? "prompt_viewed"
            : "prompt_dismissed",
          surface: message.surface as "story" | "listing",
        })
      );
    }
    return Object.freeze({
      ok: result.kind === "published",
      snapshot: this.#publicSnapshot(),
      ...(preparation.action === undefined ? {} : { action: preparation.action }),
      capacity: publicCapacityRecovery(accountData),
      ...(result.kind === "published" ? {} : { error: "unavailable" as const }),
    });
  }

  async #handleFirstStoryMessage(
    message: Record<string, unknown>,
    sender: RuntimeSender | undefined,
  ): Promise<FirstStoryResponse | null> {
    const initiation = firstStoryInitiationFromMessage(
      message,
      sender,
      this.#runtime.id,
      this.#webOrigin,
    );
    if (initiation === null) return null;
    await this.start();
    if (initiation.kind === "invalid") {
      return this.#firstStoryResponse({
        ok: false,
        error: initiation.error,
      }, undefined, initiation);
    }
    const importPlatform = (initiation.kind === "popup_import" || initiation.kind === "popup_open_tabs") && this.#nativeImportEnabled
      ? await this.#nativePlatform() : null;
    if (importPlatform === "unknown" || (initiation.kind === "popup_open_tabs" && importPlatform !== "ios")) {
      return this.#firstStoryResponse({ ok: false, error: "native_import_unavailable" }, undefined, initiation);
    }
    const nativeImport = importPlatform === "ios";
    const preparation = initiation.kind === "web_save" || nativeImport
      ? await this.#prepareNativeAuthority()
      : { ready: true as const };
    const action = preparation.action;
    if (!preparation.ready || this.snapshot().state !== "connected") {
      return this.#firstStoryResponse(
        { ok: false, error: "not_authenticated" },
        action,
        initiation,
      );
    }
    if (nativeImport) {
      let preparedHandoff: string | null = null;
      let found: OpenStoryTabsFound | undefined;
      const fenced = await this.#service.executeCurrentScope(async (scope, isCurrent) => {
        const result = await this.#nativeImport.run(scope, async () => {
          const current = await this.#prepareNativeAuthority();
          return current.ready && await isCurrent();
        }, async (stage) => {
          if (initiation.kind !== "popup_open_tabs") return this.#firstStoryInitiator.importActivePage(stage);
          const scan = await this.#openTabs();
          if (!scan) return { ok: false as const, error: "no_readable_tabs" as const };
          found = scan.found;
          return stage(scan.encoded);
        });
        if (result.ok && result.state === "ready_to_open") preparedHandoff = result.handoffID;
        return result;
      });
      if (fenced.kind !== "published" && preparedHandoff !== null) {
        await this.#nativeImport.discardUnpublished(preparedHandoff);
      }
      const response = await this.#firstStoryResponse(fenced.kind === "published" ? fenced.value
        : { ok: false, error: "native_import_unavailable" }, action, initiation);
      return found && response.ok && response.state === "ready_to_open"
        ? Object.freeze({ ...response, found: Object.freeze({ ...found }) }) : response;
    }
    const result = initiation.kind !== "web_save"
      ? await this.#firstStoryInitiator.importActivePage()
      : await this.#firstStoryInitiator.saveFromTrace(initiation.url);
    return this.#firstStoryResponse(result, action, initiation);
  }

  async #handleMetadataMessage(
    message: Record<string, unknown>,
    sender: RuntimeSender | undefined,
  ): Promise<RuntimeResponse | null> {
    const command = metadataContributionCommandFromMessage(message, sender);
    if (command === null) return null;
    await this.#startToAsk();
    return this.#metadataContributionResponse(
      await this.#metadataContributions.execute(command),
      command,
    );
  }

  async #executeRelayedCommand(
    message: unknown, sender: RuntimeSender, scope: AccountScope,
  ): Promise<RuntimeResponse | null> {
    await this.#prepareNativeAuthority();
    return this.#withAccountTransitionLock(async () => {
      if (!isRecord(message) || !sameAccountScope(scope, this.#service.publicationScope())) return null;
      if (message.type === SESSION_MESSAGE_TYPES.setReaderStatus) {
        const command = libraryMutationCommandFromMessage(message, sender);
        if (command === null) return null;
        if (await this.#laterReadingWaiting(command)) return this.#libraryCommandResponse({ kind: "failed", reason: "stale" });
        await this.#dropWaitingSaveForManualChange(command);
        return this.#libraryCommandResponse(await this.#executeLibraryMutation(command));
      }
      if (message.type === SESSION_MESSAGE_TYPES.quickAdd) {
        const command = storyTrackCommandFromMessage(message, sender);
        return command === null ? null : this.#commandResponse(await this.#executeStoryCommand(command), undefined, command);
      }
      return null;
    });
  }

  async #handleLibraryMessage(
    message: Record<string, unknown>,
    sender: RuntimeSender | undefined,
  ): Promise<RuntimeResponse | null> {
    const finishCommand = message.type === SESSION_MESSAGE_TYPES.finishQualification
      ? finishQualificationCommandFromMessage(message, sender)
      : null;
    const libraryCommand = message.type === SESSION_MESSAGE_TYPES.finishQualification
      ? null
      : libraryMutationCommandFromMessage(message, sender);
    if (finishCommand === null && libraryCommand === null) return null;
    await this.#startToAsk();
    const preparation = await this.#prepareNativeAuthority();
    const action = preparation.action;
    if (!preparation.ready || this.snapshot().state !== "connected") {
      const reason = action?.kind === "unavailable"
        ? "unavailable" as const
        : "not_authenticated" as const;
      return finishCommand === null
        ? this.#libraryCommandResponse(
            { kind: "failed", reason },
            action,
          )
        : this.#finishQualificationResponse(
            { kind: "failed", reason },
            action,
          );
    }
    if (libraryCommand !== null) {
      if (await this.#laterReadingWaiting(libraryCommand)) {
        return this.#libraryCommandResponse({ kind: "failed", reason: "stale" }, action);
      }
      await this.#dropWaitingSaveForManualChange(libraryCommand);
    }
    if (finishCommand !== null && this.#pageBindingIsStale(message.binding)) {
      return this.#finishQualificationResponse(
        { kind: "failed", reason: "stale" },
        action,
      );
    }
    if (finishCommand === null) {
      return this.#libraryCommandResponse(
        await this.#executeLibraryMutation(libraryCommand!),
        action,
      );
    }
    const scope = this.#service.publicationScope();
    // A fresh answer replaces one kept for the story.
    if (finishCommand.state === "resolved" && scope !== null) {
      await this.#pendingFinish.drop(scope.accountId, finishCommand.workKey).catch(() => false);
    }
    const result = await this.#finishQualification.execute(finishCommand);
    if (result.kind === "acknowledged" && finishCommand.state === "resolved") {
      await this.#askWhenRead.forget(finishCommand.workKey);
    }
    const response = this.#finishQualificationResponse(result, action);
    if (await this.#queueFailedFinish(scope, finishCommand, result)) {
      return Object.freeze({ ...response, queued: true as const });
    }
    if (result.kind === "acknowledged") void this.retryPendingFinish();
    return response;
  }

  /** Keeps a finish answer that couldn't reach Trace, to send when it can. */
  async #queueFailedFinish(
    scope: AccountScope | null,
    command: FinishQualificationCommand,
    result: FinishQualificationResult,
  ): Promise<boolean> {
    if (
      this.#mode !== "kernel" ||
      scope === null ||
      result.kind !== "failed" ||
      command.state !== "resolved" ||
      !retriesFailedFinish(result.reason) ||
      !sameAccountScope(this.#service.publicationScope(), scope)
    ) {
      return false;
    }
    try {
      const entries = await this.#overlayEntries(scope, false);
      const queued = await this.#pendingFinish.queue(
        scope.accountId,
        command,
        entries === null ? null : pendingFinishLibraryStatus(entries[command.workKey]),
      );
      if (queued) await this.#schedulePendingFinish();
      return queued;
    } catch {
      return false;
    }
  }

  #pageBindingIsStale(claimed: unknown): boolean {
    if (claimed === undefined) return false;
    return typeof claimed !== "string" ||
      !PAGE_BINDING_PATTERN.test(claimed) ||
      claimed !== this.#pageBinding();
  }

  async #handleStoryMessage(
    message: Record<string, unknown>,
    sender: RuntimeSender | undefined,
  ): Promise<RuntimeResponse | null> {
    const admitted = storyTrackCommandFromMessage(message, sender);
    if (admitted === null) return null;
    // Private Browsing: nothing is saved or moved on its own. The reader
    // can still tap "+ Add to Trace" (a quick add) or change a status.
    if (message.type === SESSION_MESSAGE_TYPES.autoTrack && isPrivateBrowsingSender(sender)) {
      return this.#response(undefined, "private_browsing");
    }
    await this.#startToAsk();
    const tabId = sender?.tab?.id;
    const mode = this.#storyAdmission === null || typeof tabId !== "number"
      ? null
      : await this.#storyAdmission.modeFor(tabId, admitted.workKey).catch(() => null);
    if (typeof tabId === "number") this.#storyAdmission?.pageSaveAdmitted(tabId, admitted.workKey);
    const command = mode === null ? admitted : Object.freeze({ ...admitted, mode });
    if (message.type !== SESSION_MESSAGE_TYPES.autoTrack && command.intent === "record_progress") {
      // A manual save of the reader's place replaces an automatic one still waiting.
      await this.#dropWaitingSave(command.workKey);
    }
    if (message.type === SESSION_MESSAGE_TYPES.connectAndSave) {
      const preparation = await this.#prepareNativeAuthority();
      const action = preparation.action ??
        await this.#runManualAction(
          this.snapshot().state === "connected" ? "reconnect" : "connect",
        );
      if (!preparation.ready && preparation.action !== undefined) {
        return this.#commandResponse(
          {
            kind: "failed",
            reason: action.kind === "unavailable"
              ? "unavailable"
              : "not_authenticated",
          },
          action,
          command,
        );
      }
      if (this.snapshot().state !== "connected") {
        return this.#commandResponse(
          { kind: "failed", reason: "not_authenticated" },
          action,
          command,
        );
      }
      return this.#commandResponse(
        await this.#executeStoryCommand(command),
        action,
        command,
      );
    }
    if (message.type === SESSION_MESSAGE_TYPES.quickAdd) {
      const preparation = await this.#prepareNativeAuthority();
      if (!preparation.ready) {
        return this.#commandResponse(
          {
            kind: "failed",
            reason: preparation.action?.kind === "unavailable"
              ? "unavailable"
              : "not_authenticated",
          },
          preparation.action,
          command,
        );
      }
      return this.#commandResponse(
        await this.#executeStoryCommand(command),
        preparation.action,
        command,
      );
    }
    const preferences = await this.#storage
      .get("prefAutoTrackEnabled")
      .catch((): Record<string, unknown> => ({}));
    if (preferences.prefAutoTrackEnabled === false) {
      return this.#response(undefined, "auto_track_disabled");
    }
    const preparation = await this.#prepareNativeAuthority();
    const action = preparation.action;
    if (!preparation.ready || this.snapshot().state !== "connected") {
      return this.#commandResponse(
        {
          kind: "failed",
          reason: action?.kind === "unavailable"
            ? "unavailable"
            : "not_authenticated",
        },
        action,
        command,
      );
    }
    const scope = this.#service.publicationScope();
    const result = await this.#executeStoryCommand(command);
    const queued = await this.#queueFailedProgress(scope, command, result);
    const response = await this.#commandResponse(result, action, command);
    if (queued) return Object.freeze({ ...response, queued: true as const });
    // Trace answered, so saves that were waiting for the connection can go now.
    if (result.kind === "confirmed") void this.retryPendingProgress();
    return response;
  }

  /**
   * Sends automatic progress saves that failed because Trace couldn't be
   * reached. Runs when the browser comes back online, when a story page or the
   * popup opens, and on a backing-off alarm. Only one run at a time.
   */
  retryPendingProgress(): Promise<void> {
    if (this.#mode !== "kernel") return Promise.resolve();
    if (this.#pendingProgressFlight !== null) return this.#pendingProgressFlight;
    const flight = this.#retryPendingProgressOnce()
      .catch(() => undefined)
      .finally(() => {
        if (this.#pendingProgressFlight === flight) this.#pendingProgressFlight = null;
      });
    this.#pendingProgressFlight = flight;
    return flight;
  }

  async #retryPendingProgressOnce(): Promise<void> {
    if (!(await this.#pendingProgress.any())) {
      await this.#pendingProgressAlarm.clear();
      return;
    }
    await this.start();
    if ((await this.automaticSaving()) === "off") {
      await this.#dropPendingProgress();
      return;
    }
    const preparation = await this.#prepareNativeAuthority();
    const snapshot = this.snapshot();
    const scope = this.#service.publicationScope();
    if (snapshot.state === "signed_out") {
      await this.#dropPendingProgress();
      return;
    }
    if (!preparation.ready || snapshot.state !== "connected" || scope === null) {
      await this.#schedulePendingProgress();
      return;
    }
    await this.#pendingProgress.keepOnly(scope.accountId);
    // Pages showing "Will save…" for a story whose save is no longer waiting.
    const cleared = new Set<string>();
    try {
      // Before anything is sent again: a story removed from the Library, one
      // whose progress or status changed since, or one Trace already has at
      // this chapter or later is dropped, never sent.
      for (const workKey of await this.#pendingProgress.prune(
        scope.accountId,
        await this.#overlayEntries(scope, true),
      )) cleared.add(workKey);
      for (const { command, queuedAt } of await this.#pendingProgress.due(scope.accountId)) {
        if (!sameAccountScope(this.#service.publicationScope(), scope)) return;
        const result = await this.#executeStoryCommand(command);
        if (result.kind === "confirmed") {
          await this.#commandResponse(result, undefined, command);
          await this.#pendingProgress.remove(scope.accountId, command.workKey, queuedAt);
          cleared.add(command.workKey);
          continue;
        }
        if (!keepsProgressAfterFailure(result.reason)) {
          await this.#pendingProgress.remove(scope.accountId, command.workKey, queuedAt);
          cleared.add(command.workKey);
          continue;
        }
        if (retriesFailedProgress(result.reason)) {
          const minutes = await this.#pendingProgress.failedAttempt();
          if (minutes !== null) await this.#pendingProgressAlarm.schedule(minutes);
          return;
        }
        await this.#schedulePendingProgress();
        return;
      }
      if (await this.#pendingProgress.any()) await this.#schedulePendingProgress();
      else await this.#pendingProgressAlarm.clear();
    } finally {
      if (cleared.size > 0) await this.#tellPagesWaitingCleared(scope, cleared);
    }
  }

  /**
   * Sends finish answers that couldn't reach Trace. Runs on the same
   * occasions as waiting progress saves, after them (a waiting save can
   * change the story first), and on its own backing-off alarm.
   */
  retryPendingFinish(): Promise<void> {
    if (this.#mode !== "kernel") return Promise.resolve();
    if (this.#pendingFinishFlight !== null) return this.#pendingFinishFlight;
    const progress = this.#pendingProgressFlight ?? Promise.resolve();
    const flight = progress
      .catch(() => undefined)
      .then(() => this.#retryPendingFinishOnce())
      .catch(() => undefined)
      .finally(() => {
        if (this.#pendingFinishFlight === flight) this.#pendingFinishFlight = null;
      });
    this.#pendingFinishFlight = flight;
    return flight;
  }

  async #retryPendingFinishOnce(): Promise<void> {
    if (!(await this.#pendingFinish.any())) {
      await this.#pendingFinishAlarm.clear();
      return;
    }
    await this.start();
    const preparation = await this.#prepareNativeAuthority();
    const snapshot = this.snapshot();
    const scope = this.#service.publicationScope();
    if (snapshot.state === "signed_out") {
      await this.#dropPendingFinish();
      return;
    }
    if (!preparation.ready || snapshot.state !== "connected" || scope === null) {
      await this.#schedulePendingFinish();
      return;
    }
    await this.#pendingFinish.keepOnly(scope.accountId);
    // Pages showing "Trace will mark this Finished…": what happened to each story's answer.
    const cleared = new Map<string, FinishQualificationResult | null>();
    try {
      // A story removed since, already Finished, or whose status changed some
      // other way is dropped, never sent. A status is worth the latest Library:
      // when it can't be loaded, the stored copy may miss a change made
      // elsewhere, so nothing is sent until it can.
      this.#projection.invalidate();
      const refreshed = await this.#projection.refreshIfNeeded(true).catch(() => null);
      const latest = refreshed?.kind === "refreshed" && refreshed.overlay === "published"
        ? await this.#overlayEntries(scope, false)
        : null;
      if (latest === null) {
        const minutes = await this.#pendingFinish.failedAttempt();
        if (minutes !== null) await this.#pendingFinishAlarm.schedule(minutes);
        return;
      }
      for (const workKey of await this.#pendingFinish.prune(scope.accountId, latest)) cleared.set(workKey, null);
      for (const { command, queuedAt } of await this.#pendingFinish.due(scope.accountId)) {
        if (!sameAccountScope(this.#service.publicationScope(), scope)) return;
        const result = await this.#finishQualification.execute(command);
        if (result.kind === "acknowledged") {
          await this.#askWhenRead.forget(command.workKey);
          await this.#pendingFinish.remove(scope.accountId, command.workKey, queuedAt);
          cleared.set(command.workKey, result);
          continue;
        }
        if (!keepsFinishAfterFailure(result.reason)) {
          await this.#pendingFinish.remove(scope.accountId, command.workKey, queuedAt);
          cleared.set(command.workKey, null);
          continue;
        }
        if (retriesFailedFinish(result.reason)) {
          const minutes = await this.#pendingFinish.failedAttempt();
          if (minutes !== null) await this.#pendingFinishAlarm.schedule(minutes);
          return;
        }
        await this.#schedulePendingFinish();
        return;
      }
      if (await this.#pendingFinish.any()) await this.#schedulePendingFinish();
      else await this.#pendingFinishAlarm.clear();
    } finally {
      if (cleared.size > 0) {
        this.#publishStatus();
        await this.#tellPagesFinishCleared(cleared);
      }
    }
  }

  async #schedulePendingFinish(): Promise<void> {
    const minutes = await this.#pendingFinish.nextRetryMinutes().catch(() => null);
    if (minutes !== null) await this.#pendingFinishAlarm.schedule(minutes);
  }

  async #dropPendingFinish(): Promise<void> {
    await this.#pendingFinish.clear().catch(() => undefined);
    await this.#pendingFinishAlarm.clear();
  }

  /**
   * Tells open pages of these stories what happened to their kept finish
   * answer: its acknowledgement when it was sent, null when it was dropped.
   */
  async #tellPagesFinishCleared(results: ReadonlyMap<string, FinishQualificationResult | null>): Promise<void> {
    try {
      if (this.#permissions === undefined) return;
      const grants = await extensionCall<{ origins?: string[] }>(
        this.#permissions as unknown as Record<string, (...args: unknown[]) => unknown>,
        "getAll",
        [],
        this.#runtime,
        this.#storageMode,
      ).catch(() => null);
      const storySites = (grants?.origins ?? []).filter(isStorySitePattern);
      if (storySites.length === 0) return;
      const tabs = await this.#callTabsQuery({ url: storySites });
      await Promise.all(tabs.map(async (tab) => {
        const workKey = this.#storyWorkKey(tab.url);
        if (typeof tab.id !== "number" || workKey === null || !results.has(workKey)) return;
        const result = results.get(workKey) ?? null;
        await extensionCall<unknown>(
          this.#tabs as unknown as Record<string, (...args: unknown[]) => unknown>,
          "sendMessage",
          [
            tab.id,
            {
              type: FINISH_WAITING_CLEARED_MESSAGE,
              workKey,
              finish: result !== null && result.kind === "acknowledged" ? result : null,
            },
            { frameId: 0 },
          ],
          this.#runtime,
          this.#storageMode,
        ).catch(() => undefined);
      }));
    } catch {
    }
  }

  /** The Library this extension holds for the account, or null when it doesn't know it. */
  async #overlayEntries(
    scope: AccountScope,
    refresh: boolean,
    known?: Awaited<ReturnType<AccountProjectionService["read"]>>,
  ): Promise<Readonly<Record<string, LibraryOverlayEntry>> | null> {
    const accountData = known !== undefined
      ? known
      : await this.#projection.read(refresh ? {} : { refresh: false }).catch(() => null);
    if (!accountData?.overlay || !sameAccountScope(accountData.scope, scope)) return null;
    return accountData.overlay.entries;
  }

  /** Chapter 1's end mustn't push out a later chapter or a finish that's still waiting to be sent. */
  async #laterReadingWaiting(command: LibraryMutationCommand): Promise<boolean> {
    if (command.kind !== "entry_patch" || command.onlyFromStart !== true) return false;
    const scope = this.#service.publicationScope();
    if (scope === null) return false;
    const chapter = command.patch.progress?.value ?? 0;
    return await this.#pendingProgress.waitingPast(scope.accountId, command.workKey, chapter).catch(() => true) ||
      await this.#pendingFinish.waiting(scope.accountId, command.workKey).catch(() => true);
  }

  /** A manual change of a story's progress or status drops its waiting automatic save. */
  async #dropWaitingSaveForManualChange(command: LibraryMutationCommand): Promise<void> {
    if (command.kind !== "entry_patch") return;
    if (command.patch.status === undefined && command.patch.progress === undefined) return;
    await this.#dropWaitingSave(command.workKey);
    if (command.patch.status !== undefined) {
      // The reader chose a status: a kept finish answer must not land over it.
      const scope = this.#service.publicationScope();
      if (scope !== null && await this.#pendingFinish.drop(scope.accountId, command.workKey).catch(() => false)) {
        await this.#tellPagesFinishCleared(new Map([[command.workKey, null]]));
      }
    }
  }

  async #dropWaitingSave(workKey: string): Promise<void> {
    const scope = this.#service.publicationScope();
    if (scope === null) return;
    const dropped = await this.#pendingProgress.drop(scope.accountId, workKey).catch(() => false);
    if (dropped) await this.#tellPagesWaitingCleared(scope, new Set([workKey]));
  }

  /**
   * Tells open pages of these stories that their save is no longer waiting,
   * with the story as the Library now holds it, so "Will save…" goes away
   * without the page asking (which would start another retry).
   */
  async #tellPagesWaitingCleared(scope: AccountScope, workKeys: ReadonlySet<string>): Promise<void> {
    try {
      const accountData = await this.#projection.read({ refresh: false }).catch(() => null);
      const known = accountData !== null && sameAccountScope(accountData.scope, scope) ? accountData : null;
      // Only story pages on the sites Trace has been granted.
      if (this.#permissions === undefined) return;
      const grants = await extensionCall<{ origins?: string[] }>(
        this.#permissions as unknown as Record<string, (...args: unknown[]) => unknown>,
        "getAll",
        [],
        this.#runtime,
        this.#storageMode,
      ).catch(() => null);
      const storySites = (grants?.origins ?? []).filter(isStorySitePattern);
      if (storySites.length === 0) return;
      const tabs = await this.#callTabsQuery({ url: storySites });
      await Promise.all(tabs.map(async (tab) => {
        const workKey = this.#storyWorkKey(tab.url);
        if (typeof tab.id !== "number" || workKey === null || !workKeys.has(workKey)) return;
        await extensionCall<unknown>(
          this.#tabs as unknown as Record<string, (...args: unknown[]) => unknown>,
          "sendMessage",
          [tab.id, { type: WAITING_SAVE_CLEARED_MESSAGE, workKey, state: publicWorkState(known, workKey) }, { frameId: 0 }],
          this.#runtime,
          this.#storageMode,
        ).catch(() => undefined);
      }));
    } catch {
    }
  }

  async #queueFailedProgress(
    scope: AccountScope | null,
    command: StoryTrackCommand,
    result: StoryCommandResult,
  ): Promise<boolean> {
    if (
      scope === null ||
      result.kind !== "failed" ||
      command.intent !== "record_progress" ||
      !retriesFailedProgress(result.reason) ||
      !sameAccountScope(this.#service.publicationScope(), scope)
    ) {
      return false;
    }
    try {
      // What the Library holds for the story now: a later change made some
      // other way (or a removal) drops this save before it's sent again.
      const entries = await this.#overlayEntries(scope, false);
      const queued = await this.#pendingProgress.queue(
        scope.accountId,
        command,
        entries === null ? undefined : pendingProgressLibraryState(entries[command.workKey]),
      );
      if (queued) await this.#schedulePendingProgress();
      return queued;
    } catch {
      return false;
    }
  }

  async #schedulePendingProgress(): Promise<void> {
    const minutes = await this.#pendingProgress.nextRetryMinutes().catch(() => null);
    if (minutes !== null) await this.#pendingProgressAlarm.schedule(minutes);
  }

  async #dropPendingProgress(): Promise<void> {
    await this.#pendingProgress.clear().catch(() => undefined);
    await this.#pendingProgressAlarm.clear();
  }

  async #progressWaiting(
    workKey: string,
    accountData?: Awaited<ReturnType<AccountProjectionService["read"]>>,
  ): Promise<boolean> {
    if (this.snapshot().state !== "connected") return false;
    const scope = this.#service.publicationScope();
    if (scope === null) return false;
    // The Library the extension already holds may have made the save unnecessary.
    await this.#pendingProgress.prune(scope.accountId, await this.#overlayEntries(scope, false, accountData))
      .catch(() => undefined);
    return this.#pendingProgress.waiting(scope.accountId, workKey).catch(() => false);
  }

  async #executeStoryCommand(command: StoryTrackCommand): Promise<StoryCommandResult> {
    return (await this.#executeStoryCommandWithEvidence(command)).result;
  }

  async #executeStoryCommandWithEvidence(
    command: StoryTrackCommand,
    observer?: { beforeWrite?(): Promise<void> | void },
    tabId?: number,
  ): Promise<StoryCommandEvidence> {
    storySaveStarted();
    try {
      return await this.#runStoryCommandWithEvidence(command, observer, tabId);
    } finally {
      storySaveEnded();
    }
  }

  async #runStoryCommandWithEvidence(
    command: StoryTrackCommand,
    observer?: { beforeWrite?(): Promise<void> | void },
    tabId?: number,
  ): Promise<StoryCommandEvidence> {
    let accountData = await this.#accountData.read().catch(() => null);
    if (
      accountData?.capacityRecovery !== null &&
      accountData?.capacityRecovery !== undefined &&
      accountData.overlay === null
    ) {
      accountData = await this.#projection.read().catch(() => accountData);
    }
    if (
      accountData?.capacityRecovery !== null &&
      accountData?.capacityRecovery !== undefined &&
      accountData.overlay !== null &&
      accountData.overlay.entries[command.workKey] === undefined
    ) {
      // Nothing is sent, so nothing else would notice a key that's been turned down.
      await this.start();
      if (this.snapshot().state === "connected") {
        return Object.freeze({
          result: Object.freeze({ kind: "failed", reason: "free_limit_reached" }),
          dispatch: "never_sent",
        });
      }
    }
    const ffn = this.#ffnSummaries;
    if (ffn === null) return this.#storyCommands.executeWithEvidence(command, observer);
    const alreadyInLibrary =
      (await this.#overlayLookup.fill(accountData, [command.workKey]))
        ?.overlay?.entries[command.workKey] !== undefined;
    ffn.saveStarted();
    let evidence: StoryCommandEvidence;
    try {
      evidence = await this.#storyCommands.executeWithEvidence(command, observer);
    } finally {
      ffn.saveEnded();
    }
    if (
      evidence.result.kind === "confirmed" &&
      evidence.result.confirmation.summaryKnown !== true
    ) {
      void ffn.storySaved(command, alreadyInLibrary, tabId);
    }
    return evidence;
  }

  attachStoryAdmission(hooks: StoryAdmissionHooks): void {
    this.#storyAdmission = hooks;
  }

  /** Lets a build with a one-story Library check skip the full Library read before an Add. */
  attachStoryAbsence(check: (workKey: string) => Promise<boolean>): void {
    this.#storyAbsence = check;
  }

  pageBinding(): string | null {
    return this.#pageBinding();
  }

  async accountForThisOpen(): Promise<
    | { readonly state: "verified"; readonly binding: string }
    | { readonly state: "missing" | "reconnect_required" | "unknown" }
  > {
    await this.start();
    const preparation = await this.#prepareNativeAuthority();
    const binding = this.#pageBinding();
    if (preparation.ready && this.snapshot().state === "connected" && binding !== null) {
      return Object.freeze({ state: "verified", binding });
    }
    const snapshot = this.snapshot();
    if (snapshot.state === "signed_out" && snapshot.reason === "credential_absent") {
      return Object.freeze({ state: "missing" });
    }
    if (snapshot.state === "reconnect_required") {
      return Object.freeze({ state: "reconnect_required" });
    }
    return Object.freeze({ state: "unknown" });
  }

  whenAccountLeaves(cleanup: () => Promise<void>): void {
    this.#accountCleanups.push(cleanup);
  }

  async #accountLeft(): Promise<void> {
    await Promise.all(this.#accountCleanups.map((cleanup) => cleanup().catch(() => undefined)));
  }

  async automaticSaving(): Promise<"on" | "off" | "unknown"> {
    try {
      const stored = await this.#storage.get("prefAutoTrackEnabled");
      return stored.prefAutoTrackEnabled === false ? "off" : "on";
    } catch {
      return "unknown";
    }
  }

  async saveStoryWithEvidence(
    command: StoryTrackCommand,
    observer?: { beforeWrite?(): Promise<void> | void },
    tabId?: number,
  ): Promise<StoryCommandEvidence> {
    await this.#startToAsk();
    return this.#executeStoryCommandWithEvidence(command, observer, tabId);
  }

  async handOffHistory(
    build: (read: HistoryRead | null) => Promise<HistoryParts | null>,
    coverage: HistoryCoverage | null = null,
  ): Promise<HistoryHandoffResult | WebHistoryOffer | { readonly ok: false; readonly error: "not_authenticated" }> {
    await this.start();
    const unavailable = Object.freeze({ ok: false, error: "history_handoff_unavailable" } as const);
    const platform = await this.#nativePlatform();
    const web = this.#webHistory;
    if (reviewsHistoryOnWeb(platform) && web !== null) {
      const site = new URL(this.#webOrigin);
      if (!declaresHostPattern(this.#runtime, `${site.protocol}//${site.hostname}/*`)) return unavailable;
      if (this.snapshot().state !== "connected") return Object.freeze({ ok: false, error: "not_authenticated" } as const);
      const history = await build(null).catch(() => null);
      if (history === null) return unavailable;
      const fenced = await this.#service.executeCurrentScope(async (scope, isCurrent) =>
        await isCurrent() ? web.offer(scope.accountId, history, coverage) : unavailable);
      if (fenced.kind !== "published") {
        await web.discard();
        return unavailable;
      }
      return fenced.value;
    }
    const producer = this.#nativeHistory;
    if (producer === null || !this.#nativeImportEnabled || platform !== "ios" || coverage?.since != null) return unavailable;
    const preparation = await this.#prepareNativeAuthority();
    if (!preparation.ready || this.snapshot().state !== "connected") {
      return Object.freeze({ ok: false, error: "not_authenticated" } as const);
    }
    const history = await build(coverage).catch(() => null);
    if (history === null) return unavailable;
    const fenced = await this.#service.executeCurrentScope((scope, isCurrent) =>
      producer.run(scope, async () => {
        const current = await this.#prepareNativeAuthority();
        return current.ready && await isCurrent();
      }, history));
    if (fenced.kind !== "published") {
      if (fenced.kind === "stale") await producer.discardUnpublished();
      return unavailable;
    }
    return fenced.value;
  }

  async historyReviewOnWeb(): Promise<boolean> {
    await this.start();
    const site = new URL(this.#webOrigin);
    return this.#webHistory !== null && reviewsHistoryOnWeb(await this.#nativePlatform()) &&
      declaresHostPattern(this.#runtime, `${site.protocol}//${site.hostname}/*`);
  }

  async answerWebHistory(message: unknown): Promise<WebHistoryAnswer | null> {
    await this.start();
    const web = this.#webHistory;
    if (web === null) return null;
    const scope = this.snapshot().state === "connected" ? this.#service.publicationScope() : null;
    return web.answer(message, scope?.accountId ?? null);
  }

  async storyPresence(workKey: string): Promise<StoryPresence> {
    await this.#startToAsk();
    return this.#storyCommands.presence(workKey);
  }

  async librarySnapshot(refresh: boolean): Promise<{
    readonly accountId: string;
    readonly overlay: AccountOverlay;
    readonly libraryCount: number | null;
    readonly keepACopy: boolean;
    readonly keepACopyFilters: boolean;
  } | null> {
    await this.start(refresh ? RESUME_MS : KEPT_LIBRARY_CHECK_MS);
    if (this.snapshot().state !== "connected") return null;
    const accountData = await this.#projection
      .read(refresh ? { freshSummary: true } : { refresh: false })
      .catch(() => null);
    if (this.snapshot().state !== "connected" || !accountData?.overlay) return null;
    return Object.freeze({
      accountId: accountData.scope.accountId,
      overlay: accountData.overlay,
      libraryCount: accountData.summary?.libraryCount ?? null,
      keepACopy: accountData.summary?.keepACopy === true,
      keepACopyFilters: accountData.summary?.keepACopyFilters === true,
    });
  }

  publicationScope(): AccountScope | null {
    return this.#service.publicationScope();
  }

  async executeAuthenticated<T>(
    effect: (credential: string) => Promise<AuthenticatedEffectResult<T>>,
  ): Promise<AuthenticatedExecutionResult<T>> {
    await this.#startToAsk();
    return this.#service.executeAuthenticated(effect);
  }

  async #startOnce(maxCheckAgeMs: number): Promise<void> {
    try {
      if (this.#mode === "disabled") {
        await this.#legacy.clearAll();
        await this.#alarms.clearAll();
        await this.#database.deleteDatabase();
      } else {
        await this.clearRetired();
        this.#automaticVerificationRetry = false;
        await this.#service.start(maxCheckAgeMs);
      }
      this.#storageFailure = false;
    } catch {
      this.#storageFailure = true;
    }
    this.#reconcileAutomaticRetry();
  }

  async #retryInitialization(): Promise<SessionActionResult> {
    if (!this.#storageFailure) return { kind: "ignored" };
    try {
      if (this.#mode === "disabled") {
        await this.#legacy.clearAll();
        await this.#alarms.clearAll();
        await this.#database.deleteDatabase();
      } else {
        await this.#legacy.clear();
        await this.#alarms.clearRetired();
        await this.#service.start();
      }
      this.#storageFailure = false;
      return this.#mode === "disabled"
        ? { kind: "completed", state: "signed_out" }
        : { kind: "ignored" };
    } catch {
      return { kind: "unavailable" };
    }
  }

  async #runAction(action: SessionAction): Promise<SessionActionResult> {
    if (action === "connect" || action === "retry" || action === "reconnect") {
      this.#automaticVerificationRetry = false;
    }
    if (action === "retry" && this.#storageFailure) return this.#retryInitialization();
    if (this.#storageFailure || this.#mode === "disabled") return { kind: "ignored" };

    if (action === "connect") return this.#service.connect();
    if (action === "retry") return this.#service.retry();
    if (action === "cancel") {
      const result = await this.#service.cancelConnect();
      await this.#clearLegacyAfterDisconnect(result);
      return result;
    }
    if (action === "disconnect") {
      const result = await this.#service.disconnect();
      await this.#clearLegacyAfterDisconnect(result);
      return result;
    }

    const disconnected = await this.#service.disconnect();
    await this.#clearLegacyAfterDisconnect(disconnected);
    if (disconnected.kind !== "completed" || disconnected.state !== "signed_out") {
      return disconnected;
    }
    return this.#service.connect();
  }

  async #runManualAction(
    action: SessionAction,
    scheduleSavedFilters = false,
  ): Promise<SessionActionResult> {
    if (this.#savedFilterSyncInFlight !== null) {
      this.#savedFilters.cancel();
      this.#savedFilterApi.cancelPending();
    }
    const previousState = this.snapshot().state;
    const result = await this.#withAccountTransitionLock(
      () => this.#runManualActionUnlocked(action),
    );
    this.#publishStatus();
    await this.#settleSessionTransition(previousState, action === "reconnect");
    if (
      scheduleSavedFilters &&
      result.kind === "completed" &&
      result.state === "connected"
    ) {
      this.#queueSavedFilterSync(true);
    }
    return result;
  }

  async #connectForCurrentState(): Promise<SessionActionResult | null> {
    if (connectActionForState(this.snapshot().state) === null) return null;
    if (this.#savedFilterSyncInFlight !== null) {
      this.#savedFilters.cancel();
      this.#savedFilterApi.cancelPending();
    }
    const previousState = this.snapshot().state;
    const ran = await this.#withAccountTransitionLock(async () => {
      const action = connectActionForState(this.snapshot().state);
      return action === null
        ? null
        : { action, result: await this.#runManualActionUnlocked(action) };
    });
    if (ran === null) return null;
    this.#publishStatus();
    await this.#settleSessionTransition(previousState, ran.action === "reconnect");
    if (ran.result.kind === "completed" && ran.result.state === "connected") {
      this.#queueSavedFilterSync(true);
    }
    return ran.result;
  }

  async #settleSessionTransition(
    previousState: SessionSnapshot["state"],
    accountMayHaveChanged: boolean,
  ): Promise<void> {
    const state = this.snapshot().state;
    if (state === "connected") await clearConnectIntent(this.#storage);
    if (state !== previousState || accountMayHaveChanged) {
      await this.#publishAccountProjectionRevision();
    }
  }

  async #runManualActionUnlocked(action: SessionAction): Promise<SessionActionResult> {
    this.#cancelAutomaticRetry(true);
    const result = await this.#runAction(action);
    this.#reconcileAutomaticRetry();
    return result;
  }

  #automaticRetryIsEligible(): boolean {
    const snapshot = this.snapshot();
    return (
      snapshot.state === "degraded" &&
      (
        snapshot.reason === "storage_unavailable" ||
        (snapshot.reason === "verification_unavailable" && this.#automaticVerificationRetry)
      )
    );
  }

  #reconcileAutomaticRetry(): void {
    if (!this.#automaticRetryIsEligible()) {
      this.#cancelAutomaticRetry(true);
      return;
    }
    if (this.#retryTimer !== null || this.#retryAttempt >= RETRY_DELAYS_MS.length) return;
    const generation = this.#retryGeneration;
    const delayMs = RETRY_DELAYS_MS[this.#retryAttempt]!;
    this.#retryAttempt += 1;
    this.#retryTimer = this.#retryClock.setTimeout(() => {
      this.#retryTimer = null;
      void this.#runAutomaticRetry(generation);
    }, delayMs);
  }

  async #runAutomaticRetry(generation: number): Promise<void> {
    if (generation !== this.#retryGeneration || !this.#automaticRetryIsEligible()) return;
    const previousState = this.snapshot().state;
    await this.#withAccountTransitionLock(() => this.#runAction("retry"));
    this.#publishStatus();
    await this.#settleSessionTransition(previousState, false);
    if (generation !== this.#retryGeneration) return;
    this.#reconcileAutomaticRetry();
  }

  #cancelAutomaticRetry(resetAttempt: boolean): void {
    this.#retryGeneration += 1;
    if (this.#retryTimer !== null) {
      this.#retryClock.clearTimeout(this.#retryTimer);
      this.#retryTimer = null;
    }
    if (resetAttempt) this.#retryAttempt = 0;
  }

  async #clearLegacyAfterDisconnect(result: SessionActionResult): Promise<void> {
    if (result.kind !== "completed" || result.state !== "signed_out") return;
    await this.#accountLeft();
    try {
      await this.#ffnSummaries?.clear();
    } catch {
    }
    try {
      await this.#accountData.clear();
    } catch {
    }
    try {
      await this.#legacy.clear();
    } catch {
    }
  }

  #publicSnapshot(): PublicSessionSnapshot {
    return toPublicSessionSnapshot(this.snapshot(), {
      hasVerifiedAccount: this.#service.hasVerifiedAccount(),
      retryPending: this.#retryTimer !== null,
    });
  }

  #response(action?: SessionActionResult, error?: RuntimeResponse["error"]): RuntimeResponse {
    return Object.freeze({
      ok: true as const,
      snapshot: this.#publicSnapshot(),
      ...(action === undefined ? {} : { action }),
      ...(error === undefined ? {} : { error }),
    });
  }

  async #commandResponse(
    command: StoryCommandResult,
    action?: SessionActionResult,
    request?: StoryTrackCommand,
  ): Promise<RuntimeResponse> {
    if (request !== undefined) {
      await this.#recordStoryReadiness(request, command);
    }
    let accountData = await this.#accountData.read().catch(() => null);
    const scope = this.#service.publicationScope();
    if (
      command.kind === "failed" &&
      command.reason === "free_limit_reached" &&
      scope !== null
    ) {
      const result = await this.#accountData.publishCapacityBlocked(
        scope,
        Date.now(),
      );
      if (result.kind === "published") accountData = result.value;
    } else if (
      command.kind === "confirmed" &&
      command.intent === "ensure_saved" &&
      command.source !== "preflight" &&
      scope !== null
    ) {
      const result = await this.#accountData.clearCapacityRecovery(scope);
      if (result.kind === "published") accountData = result.value;
    }
    if (command.kind === "confirmed" && command.source === "mutation" && scope !== null) {
      await this.#askWhenRead.note(
        scope.accountId,
        command.confirmation.workKey,
        command.confirmation.entryId,
        command.confirmation.askWhenRead,
        () => sameAccountScope(this.#service.publicationScope(), scope),
      );
    }
    if (command.kind === "confirmed" && scope !== null) {
      // A save that reaches this chapter or later makes a waiting one for the story unnecessary.
      await this.#pendingProgress.settled(scope.accountId, command.confirmation).catch(() => undefined);
      await this.#pendingFinish.settled(scope.accountId, command.confirmation.workKey, command.confirmation.entry)
        .catch(() => undefined);
    }
    if (command.kind === "confirmed" && command.projection === "published") {
      await this.#publishAccountProjectionRevision();
    }
    this.#publishStatus(command.kind === "confirmed" && command.source === "mutation");
    return Object.freeze({
      ok: command.kind === "confirmed",
      snapshot: this.#publicSnapshot(),
      ...(action === undefined ? {} : { action }),
      command,
      capacity: publicCapacityRecovery(accountData),
      ...(command.kind === "confirmed"
        ? {
            entryId: command.confirmation.entryId,
            state: await this.#withAskWhenRead(Object.freeze({
              workKey: command.confirmation.workKey,
              status: "saved" as const,
              entryId: command.confirmation.entryId,
              entry: command.confirmation.entry,
              syncVersion: command.confirmation.syncVersion,
            })),
          }
        : { error: command.reason }),
    });
  }

  async #publishAccountProjectionRevision(): Promise<void> {
    try {
      const values = await this.#storage.get(ACCOUNT_PROJECTION_REVISION_KEY);
      const current = values[ACCOUNT_PROJECTION_REVISION_KEY];
      const revision =
        typeof current === "number" &&
        Number.isSafeInteger(current) &&
        current >= 0 &&
        current < Number.MAX_SAFE_INTEGER
          ? current + 1
          : 1;
      await this.#storage.set({ [ACCOUNT_PROJECTION_REVISION_KEY]: revision });
    } catch {
    }
  }

  async #executeLibraryMutation(command: LibraryMutationCommand): Promise<LibraryMutationResult> {
    const result = await this.#libraryMutations.execute(command);
    if (result.kind === "confirmed" && command.kind === "entry_patch" && command.patch.status !== undefined) {
      await this.#askWhenRead.forget(command.workKey);
    }
    return result;
  }

  async #readAskWhenRead(): Promise<Awaited<ReturnType<AskWhenRead["read"]>>> {
    const scope = this.#service.publicationScope();
    return scope === null ? () => undefined : this.#askWhenRead.read(scope.accountId);
  }

  #withAskWhenRead(state: PublicWorkState): Promise<PublicWorkState>;
  #withAskWhenRead(state: PublicWorkState | null): Promise<PublicWorkState | null>;
  async #withAskWhenRead(state: PublicWorkState | null): Promise<PublicWorkState | null> {
    if (state === null) return null;
    const until = (await this.#readAskWhenRead())(state.workKey, state.entryId);
    return until === undefined ? state : Object.freeze({ ...state, askWhenRead: true, askWhenReadUntil: until });
  }

  #libraryCommandResponse(
    command: LibraryMutationResult,
    action?: SessionActionResult,
  ): RuntimeResponse {
    this.#publishStatus();
    return Object.freeze({
      ok: command.kind === "confirmed",
      snapshot: this.#publicSnapshot(),
      ...(action === undefined ? {} : { action }),
      command,
      ...(command.kind === "confirmed"
        ? {
            ...(command.entryId === undefined ? {} : { entryId: command.entryId }),
          }
        : { error: command.reason }),
    });
  }

  #finishQualificationResponse(
    command: FinishQualificationResult,
    action?: SessionActionResult,
  ): RuntimeResponse {
    this.#publishStatus();
    return Object.freeze({
      ok: command.kind === "acknowledged",
      snapshot: this.#publicSnapshot(),
      ...(action === undefined ? {} : { action }),
      command,
      ...(command.kind === "failed" ? { error: command.reason } : {}),
    });
  }

  async #metadataContributionResponse(
    command: MetadataContributionResult,
    request: MetadataContributionCommand,
  ): Promise<RuntimeResponse> {
    await this.#recordMetadataReadiness(request, command);
    this.#publishStatus();
    return Object.freeze({
      ok: command.kind !== "failed",
      snapshot: this.#publicSnapshot(),
      command,
      ...(command.kind === "failed" ? { error: command.reason } : {}),
    });
  }

  #savedFilterResponse(sync: SavedFilterSyncResult): SavedFilterRuntimeResponse {
    this.#publishStatus(sync.kind === "completed");
    return Object.freeze({
      ok: sync.kind !== "failed",
      snapshot: this.#publicSnapshot(),
      sync,
      ...(sync.kind === "failed" ? { error: sync.reason } : {}),
    });
  }

  async #firstStoryResponse(
    result: FirstStoryInitiationResult,
    action?: SessionActionResult,
    initiation?: FirstStoryInitiation,
  ): Promise<FirstStoryResponse> {
    if (initiation?.kind === "popup_import" && !(result.ok && result.state === "ready_to_open")) {
      await this.#recordImportReadiness(result);
    }
    this.#publishStatus();
    return Object.freeze({
      ok: result.ok,
      snapshot: this.#publicSnapshot(),
      ...(action === undefined ? {} : { action }),
      ...(result.ok ? { state: result.state } : { error: result.error }),
      ...(result.ok && result.state === "ready_to_open"
        ? { handoffID: result.handoffID, expiresAtMs: result.expiresAtMs } : {}),
    });
  }

  async #recordStoryReadiness(
    request: StoryTrackCommand,
    result: StoryCommandResult,
  ): Promise<void> {
    try {
      if (result.kind === "confirmed") {
        await this.#archiveReadinessStatus.record({
          hostKind: request.hostKind,
          actionKind: request.intent === "record_progress" ? "track" : "quick_add",
        });
        return;
      }
      const errorKind = this.#archiveErrorKind(result.reason);
      if (errorKind !== null) {
        await this.#archiveReadinessStatus.record({
          hostKind: request.hostKind,
          errorKind,
        });
      }
    } catch {
    }
  }

  async #recordMetadataReadiness(
    request: MetadataContributionCommand,
    result: MetadataContributionResult,
  ): Promise<void> {
    try {
      if (
        result.kind === "accepted" &&
        (request.kind === "story_metadata" || result.updated)
      ) {
        await this.#archiveReadinessStatus.record({
          hostKind: request.hostKind,
          actionKind: "metadata",
        });
        return;
      }
      if (result.kind === "failed") {
        const errorKind = this.#archiveErrorKind(result.reason);
        if (errorKind !== null) {
          await this.#archiveReadinessStatus.record({
            hostKind: request.hostKind,
            errorKind,
          });
        }
      }
    } catch {
    }
  }

  async #recordImportReadiness(result: FirstStoryInitiationResult): Promise<void> {
    let hostKind: "ao3" | "ffn" | "unknown" = "unknown";
    try {
      const tabs = await this.#callTabsQuery({ active: true, currentWindow: true });
      const context = classifyActiveTabUrl(tabs[0]?.url, this.#webOrigin);
      if ("site" in context) hostKind = context.site;
      if (result.ok && result.state === "opened") {
        await this.#archiveReadinessStatus.record({ hostKind, actionKind: "import" });
        return;
      }
      if (!result.ok) {
        const errorKind: ArchiveErrorKind =
          result.error === "permission_required"
            ? "permission"
            : result.error === "unsupported_page" ||
                result.error === "no_active_tab" ||
                result.error === "invalid_url"
              ? "unsupported_page"
              : result.error === "collect_failed"
                ? "parser"
                : "unknown";
        await this.#archiveReadinessStatus.record({ hostKind, errorKind });
      }
    } catch {
    }
  }

  #archiveErrorKind(
    reason:
      | StoryCommandFailure
      | MetadataContributionFailure,
  ): ArchiveErrorKind | null {
    if (reason === "not_authenticated" || reason === "auth_expired") return "auth";
    if (reason === "invalid_request" || reason === "invalid_response") return "parser";
    if (
      reason === "unavailable" ||
      reason === "rate_limited" ||
      reason === "confirmation_missing"
    ) {
      return "network";
    }
    return null;
  }

  /**
   * The Library for a page's marks. If Trace turned the key down on this read,
   * the iPhone app may hold a newer one, which is taken up before answering.
   */
  async #readLibrary(): ReturnType<AccountProjectionService["read"]> {
    const scope = this.#service.publicationScope();
    const wasConnected = this.snapshot().state === "connected";
    let accountData = await this.#projection.read();
    // Something else sent with this read had the key turned down first.
    const refreshing = this.snapshot().state === "verifying";
    if (refreshing) await this.#service.refreshed();
    if (
      this.snapshot().state === "connected" &&
      (refreshing || !sameAccountScope(scope, this.#service.publicationScope()))
    ) accountData = await this.#projection.read();
    if (!wasConnected || this.snapshot().state !== "reconnect_required") return accountData;
    await this.#bootstrapNativeAuthorityForArchiveRead();
    return this.snapshot().state === "connected" ? this.#projection.read() : accountData;
  }

  async #bootstrapNativeAuthorityForArchiveRead(): Promise<void> {
    const state = this.snapshot().state;
    // On iPhone a page read retries a degraded session, as the popup does, but rate-limited.
    if (state === "degraded") {
      if (this.#retryTimer !== null || this.#verificationBackedOff) return;
      if (Date.now() - this.#lastPageRetryAt < PAGE_RETRY_INTERVAL_MS) return;
      if (!(await this.#usesNativeAccountAuthority())) return;
      this.#lastPageRetryAt = Date.now();
      await this.#connectForCurrentState();
      return;
    }
    if (state !== "signed_out" && state !== "reconnect_required") return;
    if (!(await this.#usesNativeAccountAuthority())) return;
    await this.#prepareNativeAuthority();
  }

  #prepareNativeAuthority(): Promise<NativeAuthorityPreparation> {
    if (this.#nativeAuthorityPreparation !== null) {
      return this.#nativeAuthorityPreparation;
    }
    const operation = this.#prepareNativeAuthorityOnce();
    this.#nativeAuthorityPreparation = operation;
    void operation.then(
      () => {
        if (this.#nativeAuthorityPreparation === operation) {
          this.#nativeAuthorityPreparation = null;
        }
      },
      () => {
        if (this.#nativeAuthorityPreparation === operation) {
          this.#nativeAuthorityPreparation = null;
        }
      },
    );
    return operation;
  }

  async #prepareNativeAuthorityOnce(): Promise<NativeAuthorityPreparation> {
    if (!(await this.#usesNativeAccountAuthority())) {
      return Object.freeze({ ready: true });
    }
    return this.#withAccountTransitionLock(
      () => this.#prepareNativeAuthorityUnlocked(),
    );
  }

  async #prepareNativeAuthorityUnlocked(): Promise<NativeAuthorityPreparation> {
    // While a refused key is being replaced there's no scope, which isn't another account.
    await this.#service.refreshed();
    const before = this.#service.publicationScope();
    const action = await this.#service.synchronizeProviderCredential();
    const after = this.#service.publicationScope();
    const scopeChanged =
      before?.accountId !== after?.accountId ||
      before?.epoch !== after?.epoch;

    if (scopeChanged) {
      if (before !== null && before.accountId !== after?.accountId) await this.#accountLeft();
      try {
        await this.#accountData.clear();
      } catch {
      }
      this.#projection.invalidate();
      await this.#publishAccountProjectionRevision();
    }

    const ready =
      action.kind === "completed" &&
      action.state === "connected" &&
      after !== null;
    if (ready) await this.#pullSavedFiltersForAdoptedScope(after, scopeChanged);
    return Object.freeze({ ready, action });
  }

  async #pullSavedFiltersForAdoptedScope(
    scope: AccountScope,
    scopeChanged: boolean,
  ): Promise<void> {
    if (this.#mode !== "kernel") return;
    const key = `${scope.accountId}:${scope.epoch}`;
    if (this.#savedFilterAdoptedScope === key) return;
    if (!scopeChanged) {
      const lastSyncedAt = await this.#savedFilterRepository
        .lastSyncedAt()
        .catch(() => null);
      if (lastSyncedAt !== null) {
        this.#savedFilterAdoptedScope = key;
        return;
      }
    }
    this.#savedFilterAdoptedScope = key;
    this.#queueSavedFilterSync(true);
  }

  requestSavedFilterSync(): void {
    if (this.#mode === "kernel") this.#queueSavedFilterSync();
  }

  #queueSavedFilterSync(nativeAuthorityCurrent = false): void {
    if (this.#mode !== "kernel") return;
    this.#savedFilterSyncQueuedWithCurrentAuthority ||= nativeAuthorityCurrent;
    if (this.#savedFilterSyncQueued) return;
    this.#savedFilterSyncQueued = true;
    queueMicrotask(() => {
      const authorityCurrent = this.#savedFilterSyncQueuedWithCurrentAuthority;
      this.#savedFilterSyncQueued = false;
      this.#savedFilterSyncQueuedWithCurrentAuthority = false;
      void this.#runSavedFilterSync(authorityCurrent);
    });
  }

  #runSavedFilterSync(
    nativeAuthorityCurrent = false,
  ): Promise<SavedFilterSyncResult> {
    this.#savedFilterSyncInFlight ??= this.#startToAsk().then(() => this.#withAccountTransitionLock(async () => {
      if (!nativeAuthorityCurrent && await this.#usesNativeAccountAuthority()) {
        const preparation = await this.#prepareNativeAuthorityUnlocked();
        if (!preparation.ready) {
          return Object.freeze({
            kind: "failed" as const,
            reason:
              preparation.action?.kind === "unavailable"
                ? "unavailable" as const
                : "not_authenticated" as const,
          });
        }
      }
      if (this.snapshot().state !== "connected") {
        return Object.freeze({
          kind: "failed" as const,
          reason: "not_authenticated" as const,
        });
      }
      return this.#savedFilters.sync();
    })).finally(() => {
      this.#savedFilterSyncInFlight = null;
    });
    return this.#savedFilterSyncInFlight;
  }

  async #withAccountTransitionLock<T>(work: () => Promise<T>): Promise<T> {
    const previous = this.#accountTransitionTail;
    let release = (): void => {};
    this.#accountTransitionTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await work();
    } finally {
      release();
    }
  }

  /** `accepted`: Trace has just done what the key asked, so the key needs no check of its own. */
  #publishStatus(accepted = false): void {
    const scope = accepted ? this.#service.publicationScope() : null;
    if (scope !== null) this.#service.noteAccepted(scope);
    this.#statusPublicationTail = this.#statusPublicationTail
      .then(async () => {
        await this.start();
        const status = await this.#extensionStatus();
        const statusKey = JSON.stringify(status);
        if (statusKey === this.#lastPublishedStatusKey) return;
        this.#lastPublishedStatusKey = statusKey;
        await this.#traceWebStatus.publish(status);
      })
      .catch(() => {
      });
  }

  async #extensionStatus(): Promise<ExtensionStatusResponse> {
    const [accountData, readiness] = await Promise.all([
      this.#accountData.read().catch(() => null),
      this.#archiveReadinessStatus.read().catch(
        (): PublicArchiveReadiness => Object.freeze({}),
      ),
    ]);
    return toExtensionStatus(this.snapshot(), {
      firstSaveSeen:
        accountData?.summary?.firstStoryCompleted === true ||
        Object.keys(accountData?.overlay?.entries ?? {}).length > 0,
      browserKind: browserKind(this.#runtime),
      readiness,
    });
  }

  async #popupState(): Promise<PopupStateResponse> {
    const [accountData, preferences, activeBrowserTab] = await Promise.all([
      this.#projection.read({ freshSummary: true }),
      this.#storage
        .get(POPUP_PREFERENCE_KEYS)
        .catch((): Record<string, unknown> => ({})),
      this.#activeTab(),
    ]);
    const activeTabUrl = activeBrowserTab?.url;
    const activeTab = classifyActiveTabUrl(activeTabUrl, this.#webOrigin);
    const nativeImport = this.#nativeImportEnabled &&
      await this.#nativePlatform() !== "desktop";
    const activeWorkKey = this.#storyWorkKey(activeTabUrl);
    const connected = this.snapshot().state === "connected";
    const activeWork = activeWorkKey === null || !connected
      ? null
      : await this.#withAskWhenRead(publicWorkState(await this.#overlayLookup.fill(accountData, [activeWorkKey]), activeWorkKey));
    let activeStoryUnavailable = false;
    const activeTabId = activeBrowserTab?.id;
    if (
      connected &&
      activeTab.kind === "supported_story" &&
      activeWork === null &&
      typeof activeTabId === "number" &&
      Number.isInteger(activeTabId)
    ) {
      try {
        let timeoutId: ReturnType<typeof setTimeout> | undefined;
        const response = await Promise.race([
          this.#popupRelay.request(activeTabId, { type: "TRACE_STORY_IDENTITY_GET" }),
          new Promise<null>((resolve) => {
            timeoutId = globalThis.setTimeout(() => resolve(null), 1_000);
          }),
        ]).finally(() => globalThis.clearTimeout(timeoutId));
        activeStoryUnavailable =
          isRecord(response) && response.ok === false && response.unavailable === true;
      } catch {
      }
    }
    return Object.freeze({
      ok: true,
      authState: this.#publicSnapshot(),
      firstSaveSeen: accountData?.summary?.firstStoryCompleted === true,
      libraryCount: accountData?.summary?.libraryCount ?? null,
      libraryLimit: accountData?.summary?.libraryLimit ?? null,
      activeTab,
      pro: accountData?.summary?.pro === true,
      keepACopy: accountData?.summary?.keepACopy === true,
      capacity: publicCapacityRecovery(accountData),
      autoTrackEnabled: preferences.prefAutoTrackEnabled !== false,
      libraryInlayEnabled: preferences.prefLibraryInlayEnabled !== false,
      hideReadEnabled: hideReadEnabled(preferences),
      ao3SavedFiltersEnabled: preferences.prefAo3SavedFiltersEnabled !== false,
      metadataImproveEnabled: preferences.prefMetadataImproveEnabled !== false,
      activeWork,
      activeWorkWaitingToSave: activeWorkKey !== null && connected &&
        await this.#progressWaiting(activeWorkKey),
      activeStoryUnavailable,
      nativeImport,
    });
  }

  async #activeTab(): Promise<{ readonly id?: number; readonly url?: string } | null> {
    try {
      const tabs = await this.#callTabsQuery({ active: true, currentWindow: true });
      return tabs[0] ?? null;
    } catch {
      return null;
    }
  }

  #storyWorkKey(rawUrl: string | undefined): string | null {
    if (rawUrl === undefined) return null;
    const host = archiveHostKindFromSender({ url: rawUrl });
    if (host === null || isBlockedArchivePath(rawUrl, host)) return null;
    const workKey = workKeyFromArchiveUrl(rawUrl, host);
    return workKey !== null && WORK_KEY_PATTERN.test(workKey) ? workKey : null;
  }

  #callTabsQuery(query: Readonly<Record<string, unknown>>): Promise<readonly {
    readonly id?: number;
    readonly url?: string;
  }[]> {
    if (this.#storageMode === "promise") {
      try {
        return Promise.resolve(
          this.#tabs.query(query) as
            | readonly { readonly id?: number; readonly url?: string }[]
            | PromiseLike<readonly { readonly id?: number; readonly url?: string }[]>,
        );
      } catch (error) {
        return Promise.reject(error);
      }
    }
    return new Promise((resolve, reject) => {
      try {
        this.#tabs.query(query, (tabs: readonly { readonly id?: number; readonly url?: string }[]) => {
          const message = this.#runtime.lastError?.message;
          if (message) reject(new Error(message));
          else resolve(tabs);
        });
      } catch (error) {
        reject(error);
      }
    });
  }

  async #usesNativeAccountAuthority(): Promise<boolean> {
    return await this.#nativePlatform() === "ios";
  }

  #nativePlatform(): Promise<NativePlatform> {
    this.#platform ??= (async () => {
      if (/iPhone|iPad|iPod/i.test(globalThis.navigator?.userAgent ?? "")) return "ios";
      if (typeof this.#runtime.getPlatformInfo !== "function") return "unknown";
      try {
        let value: unknown;
        if (this.#storageMode === "promise") {
          value = await this.#runtime.getPlatformInfo();
        } else {
          value = await new Promise((resolve, reject) => {
            this.#runtime.getPlatformInfo!((info: unknown) => {
              const message = this.#runtime.lastError?.message;
              if (message) reject(new Error(message));
              else resolve(info);
            });
          });
        }
        if (isRecord(value) && value.os === "ios") return "ios";
        if (isRecord(value) && ["mac", "win", "linux", "openbsd", "cros"].includes(value.os as string)) return "desktop";
        if (isRecord(value) && value.os === "android") return "android";
        return "unknown";
      } catch {
        return "unknown";
      }
    })();
    const platform = this.#platform;
    void platform.then((value) => { if (value === "unknown" && this.#platform === platform) this.#platform = null; });
    return platform;
  }
}

export interface StoryAdmissionHooks {
  modeFor(tabId: number, workKey: string): Promise<StorySaveMode | null>;
  pageSaveAdmitted(tabId: number, workKey: string): void;
}

export function installSessionRuntime(environment: RuntimeEnvironment): SessionRuntimeController {
  const controller = new SessionRuntimeController(environment);
  if (environment.mode === "kernel") {
    new PendingProgressAlarm(environment.alarms, environment.runtime, environment.storageMode)
      .listen(() => void controller.retryPendingProgress());
    new PendingProgressAlarm(environment.alarms, environment.runtime, environment.storageMode, PENDING_FINISH_ALARM)
      .listen(() => void controller.retryPendingFinish());
    const online = globalThis as unknown as {
      addEventListener?: (type: string, listener: () => void) => void;
    };
    try {
      online.addEventListener?.("online", () => {
        void controller.retryPendingProgress();
        void controller.retryPendingFinish();
      });
    } catch {
    }
    void SavedFilterSyncAlarm.install(
      environment.alarms,
      environment.runtime,
      () => controller.requestSavedFilterSync(),
      environment.storageMode,
    );
  }
  environment.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!isRecord(message) || (message.type !== POPUP_PAGE_RELAY && !Object.values(SESSION_MESSAGE_TYPES).includes(message.type as never))) {
      return false;
    }
    void controller.handle(message, sender).then(
      (response) => sendResponse(response),
      () => sendResponse({
        ok: false,
        snapshot: toPublicSessionSnapshot(DEGRADED_STORAGE_SNAPSHOT),
        error: "runtime_unavailable",
      }),
    );
    return true;
  });
  // Waking isn't a reason to ask Trace anything: whatever needs the account
  // starts it.
  if (environment.mode === "kernel") void controller.clearRetired().catch(() => undefined);
  else void controller.start();
  return controller;
}
