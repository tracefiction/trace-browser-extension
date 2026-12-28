import type {
  AccountDataV1,
  AccountScope,
  LibraryCommandFailure,
  LibraryMutationResult,
  LibraryOverlayEntry,
  LibraryWorkPreference,
  MetadataContributionFailure,
  MetadataContributionResult,
  SavedFilterSyncFailure,
  SavedFilterSyncResult,
  SessionActionResult,
  SessionSnapshot,
  StoryCommandFailure,
  StoryCommandResult,
  FinishQualificationResult,
} from "../extension-core/index.mjs";
import {
  archiveHostKindFromSender,
  isBlockedArchivePath,
} from "./archive-sender.mjs";
import type { RuntimeMessageSender, RuntimePort } from "./browser-platform.mjs";
import type {
  FirstStoryInitiationError,
} from "./first-story-initiation.mjs";
import type {
  ArchiveErrorKind,
  PublicArchiveReadiness,
} from "./archive-readiness-status.mjs";
import { SAVED_FILTER_SYNC_MESSAGE } from "./saved-filter-sync-sender.mjs";
import { TRACE_WEB_OPEN_MESSAGE } from "./trace-web-navigation.mjs";

export type SessionMode = "kernel" | "disabled";
export type SessionAction = "connect" | "cancel" | "disconnect" | "retry" | "reconnect";

export const SESSION_MESSAGE_TYPES = Object.freeze({
  snapshot: "TRACE_SESSION_GET_SNAPSHOT",
  action: "TRACE_SESSION_ACTION",
  archiveConnect: "TRACE_ARCHIVE_CONNECT",
  traceWebReady: "TRACE_WEB_READY",
  connectAndSave: "TRACE_CONNECT_AND_SAVE",
  quickAdd: "TRACE_QUICK_ADD",
  autoTrack: "TRACE_AUTO_TRACK",
  metadataBroadcast: "TRACE_METADATA_BROADCAST",
  libraryMetadataRefresh: "TRACE_LIBRARY_METADATA_REFRESH",
  savedFilterSync: SAVED_FILTER_SYNC_MESSAGE,
  projection: "TRACE_ACCOUNT_PROJECTION_GET",
  workState: "TRACE_WORK_STATE_GET",
  popupState: "TRACE_POPUP_GET_STATE",
  capacityRecovery: "TRACE_CAPACITY_RECOVERY_ACKNOWLEDGE",
  importTrigger: "TRACE_IMPORT_TRIGGER",
  importOpenTabs: "TRACE_IMPORT_OPEN_TABS",
  firstStoryAdd: "TRACE_FIRST_STORY_ADD",
  setHiddenWork: "TRACE_SET_HIDDEN_WORK",
  setReaderStatus: "TRACE_SET_READER_STATUS",
  patchLibraryEntry: "TRACE_PATCH_LIBRARY_ENTRY",
  finishQualification: "TRACE_FINISH_QUALIFICATION_SIGNAL",
  pendingFirstStory: "TRACE_IOS_PENDING_FIRST_STORY_GET",
  status: "TRACE_EXTENSION_STATUS_QUERY",
  openTraceUrl: TRACE_WEB_OPEN_MESSAGE,
});

export const ACCOUNT_PROJECTION_REVISION_KEY = "traceAccountProjectionRevisionV1";

export type PublicSessionSnapshot = Pick<
  SessionSnapshot,
  "state" | "reason" | "canExecuteAuthenticated"
> & {
  readonly neverConnected?: true;
  /** Present while a degraded session has an automatic retry coming. */
  readonly retrying?: true;
};

export interface PublicWorkState {
  readonly workKey: string;
  readonly status: "saved";
  readonly entryId?: string;
  readonly entry: LibraryOverlayEntry;
  readonly syncVersion: string;
  readonly askWhenRead?: boolean;
  readonly askWhenReadUntil?: number;
}

interface PublicProjection {
  readonly entries: Readonly<Record<string, LibraryOverlayEntry>>;
  readonly workPreferences: Readonly<Record<string, LibraryWorkPreference>>;
  readonly syncVersion: string | null;
  readonly capacity: PublicCapacityRecovery | null;
  readonly askWhenRead?: Readonly<Record<string, number>>;
}

export interface PublicCapacityRecovery {
  readonly blocked: true;
  readonly prompt: boolean;
}

export interface RuntimeResponse {
  readonly ok: boolean;
  readonly snapshot: PublicSessionSnapshot;
  readonly binding?: string | null;
  readonly action?: SessionActionResult;
  readonly command?:
    | StoryCommandResult
    | LibraryMutationResult
    | FinishQualificationResult
    | MetadataContributionResult;
  readonly entryId?: string;
  readonly state?: PublicWorkState;
  readonly capacity?: PublicCapacityRecovery | null;
  readonly traceOpened?: boolean;
  /** An automatic progress save couldn't reach Trace and will be sent later. */
  readonly queued?: true;
  readonly error?:
    | "commands_unavailable"
    | "runtime_unavailable"
    | "auto_track_disabled"
    | "private_browsing"
    | StoryCommandFailure
    | LibraryCommandFailure
    | MetadataContributionFailure;
}

export interface ProjectionResponse {
  readonly ok: true;
  readonly snapshot: PublicSessionSnapshot;
  readonly binding?: string | null;
  readonly projection: PublicProjection;
}

export interface WorkStateResponse {
  readonly ok: true;
  readonly snapshot: PublicSessionSnapshot;
  readonly binding?: string | null;
  readonly state: PublicWorkState | null;
  /** A later chapter of this story is waiting to be sent. */
  readonly waitingToSave?: true;
}

export interface SavedFilterRuntimeResponse {
  readonly ok: boolean;
  readonly snapshot: PublicSessionSnapshot;
  readonly sync: SavedFilterSyncResult;
  readonly error?: SavedFilterSyncFailure;
}

export interface TraceWebNavigationResponse {
  readonly ok: boolean;
  readonly error?: "commands_unavailable" | "invalid_trace_url" | "open_failed";
}

export interface FirstStoryResponse {
  readonly ok: boolean;
  readonly snapshot: PublicSessionSnapshot;
  readonly action?: SessionActionResult;
  readonly state?: "opened" | "saved" | "already_saved" | "ready_to_open";
  readonly handoffID?: string;
  readonly expiresAtMs?: number;
  readonly found?: OpenStoryTabsFound;
  readonly error?: FirstStoryInitiationError;
}

export interface OpenStoryTabsFound {
  readonly stories: number;
  readonly tabs: number;
}

export interface PopupStateResponse {
  readonly ok: true;
  readonly authState: PublicSessionSnapshot;
  readonly firstSaveSeen: boolean;
  readonly libraryCount: number | null;
  readonly libraryLimit: number | null;
  readonly activeTab: Readonly<Record<string, unknown>>;
  readonly pro: boolean;
  readonly capacity: PublicCapacityRecovery | null;
  readonly autoTrackEnabled: boolean;
  readonly libraryInlayEnabled: boolean;
  readonly hideReadEnabled: boolean;
  readonly ao3SavedFiltersEnabled: boolean;
  readonly metadataImproveEnabled: boolean;
  readonly activeWork: PublicWorkState | null;
  readonly activeWorkWaitingToSave: boolean;
  readonly activeStoryUnavailable: boolean;
  readonly nativeImport: boolean;
}

export interface ExtensionStatusResponse {
  readonly installed: true;
  readonly connected: boolean;
  readonly authState: "connected" | "signed_out" | "reconnect_required" | "error" | "unknown";
  readonly firstSaveSeen?: boolean;
  readonly browserKind?: "chrome" | "firefox" | "safari" | "unknown";
  readonly capabilities?: Readonly<{ firstStoryAdd: true }>;
  readonly lastArchiveSeenAt?: number;
  readonly lastArchiveHostKind?: "ao3" | "ffn" | "unknown";
  readonly lastArchiveActionAt?: number;
  readonly lastArchiveActionKind?: "track" | "quick_add" | "import" | "metadata";
  readonly lastArchiveErrorKind?: ArchiveErrorKind;
}

export const WORK_KEY_PATTERN = /^(ao3|ffn):[1-9][0-9]{0,19}$/;
const MAX_PROJECTION_WORK_KEYS = 250;

export const POPUP_PREFERENCE_KEYS = Object.freeze([
  "prefAutoTrackEnabled",
  "prefLibraryInlayEnabled",
  "prefHideReadEnabled",
  "traceListFoldV1",
  "prefAo3SavedFiltersEnabled",
  "prefMetadataImproveEnabled",
] as const);

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Hide stories I've read replaced "Fold what I've read". A reader who had
 * folding on keeps it on until they change the new setting.
 */
export function hideReadEnabled(preferences: Readonly<Record<string, unknown>>): boolean {
  if (typeof preferences.prefHideReadEnabled === "boolean") return preferences.prefHideReadEnabled;
  const folding = preferences.traceListFoldV1;
  return isRecord(folding) && folding.on === true;
}

export function isSessionAction(value: unknown): value is SessionAction {
  return (
    value === "connect" ||
    value === "cancel" ||
    value === "disconnect" ||
    value === "retry" ||
    value === "reconnect"
  );
}

export function pageAccountBinding(scope: AccountScope | null): string | null {
  if (scope === null) return null;
  let hash = 0x811c9dc5;
  const input = `${scope.epoch}:${scope.accountId}`;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${scope.epoch.toString(36)}.${hash.toString(36)}`;
}

export const PAGE_BINDING_PATTERN = /^[0-9a-z]{1,12}\.[0-9a-z]{1,8}$/;

export function toPublicSessionSnapshot(
  snapshot: SessionSnapshot,
  options: { readonly hasVerifiedAccount?: boolean; readonly retryPending?: boolean } = {},
): PublicSessionSnapshot {
  return Object.freeze({
    state: snapshot.state,
    reason: snapshot.reason,
    canExecuteAuthenticated: snapshot.canExecuteAuthenticated,
    ...(snapshot.state === "reconnect_required" && options.hasVerifiedAccount === false
      ? { neverConnected: true as const }
      : {}),
    ...(snapshot.state === "degraded" && options.retryPending === true
      ? { retrying: true as const }
      : {}),
  });
}

export function toExtensionStatus(
  snapshot: SessionSnapshot,
  options: {
    readonly firstSaveSeen?: boolean;
    readonly browserKind?: ExtensionStatusResponse["browserKind"];
    readonly readiness?: PublicArchiveReadiness;
  } = {},
): ExtensionStatusResponse {
  const authState: ExtensionStatusResponse["authState"] =
    snapshot.state === "connected"
      ? "connected"
      : snapshot.state === "signed_out"
        ? "signed_out"
        : snapshot.state === "reconnect_required"
          ? "reconnect_required"
          : "unknown";
  return Object.freeze({
    installed: true,
    connected: snapshot.state === "connected",
    authState,
    ...(options.firstSaveSeen === undefined
      ? {}
      : { firstSaveSeen: options.firstSaveSeen }),
    ...(options.browserKind === undefined
      ? {}
      : { browserKind: options.browserKind }),
    capabilities: Object.freeze({ firstStoryAdd: true as const }),
    ...(options.readiness ?? {}),
  });
}

export function browserKind(runtime: RuntimePort): ExtensionStatusResponse["browserKind"] {
  if (typeof runtime.getURL !== "function") return "unknown";
  try {
    const value = runtime.getURL("");
    if (typeof value !== "string") return "unknown";
    if (value.startsWith("chrome-extension://")) return "chrome";
    if (value.startsWith("moz-extension://")) return "firefox";
    if (value.startsWith("safari-web-extension://")) return "safari";
  } catch {
  }
  return "unknown";
}

export function boundedProjectionWorkKeys(
  value: unknown,
  sender: RuntimeMessageSender | undefined,
): readonly string[] | null {
  const host = archiveHostKindFromSender(sender);
  if (host === null || !Array.isArray(value) || value.length > MAX_PROJECTION_WORK_KEYS) {
    return null;
  }
  const senderUrl = sender?.tab?.url ?? sender?.url;
  if (isBlockedArchivePath(senderUrl, host)) return null;
  const keys: string[] = [];
  const seen = new Set<string>();
  for (const candidate of value) {
    if (
      typeof candidate !== "string" ||
      !WORK_KEY_PATTERN.test(candidate) ||
      !candidate.startsWith(`${host}:`)
    ) {
      return null;
    }
    if (!seen.has(candidate)) {
      seen.add(candidate);
      keys.push(candidate);
    }
  }
  return Object.freeze(keys);
}

export function publicProjection(
  accountData: AccountDataV1 | null,
  workKeys: readonly string[],
  now = Date.now(),
): PublicProjection {
  const entries: Record<string, LibraryOverlayEntry> = {};
  const workPreferences: Record<string, LibraryWorkPreference> = {};
  const overlay = accountData?.overlay;
  if (overlay !== null && overlay !== undefined) {
    for (const workKey of workKeys) {
      const entry = overlay.entries[workKey];
      const preference = overlay.workPreferences[workKey];
      if (entry !== undefined) entries[workKey] = entry;
      if (preference !== undefined) workPreferences[workKey] = preference;
    }
  }
  return Object.freeze({
    entries: Object.freeze(entries),
    workPreferences: Object.freeze(workPreferences),
    syncVersion: overlay?.syncVersion ?? null,
    capacity: publicCapacityRecovery(accountData, now),
  });
}

export function publicCapacityRecovery(
  accountData: AccountDataV1 | null,
  now = Date.now(),
): PublicCapacityRecovery | null {
  const capacity = accountData?.capacityRecovery;
  if (capacity === null || capacity === undefined) return null;
  return Object.freeze({
    blocked: true,
    prompt: now >= capacity.nextPromptAt,
  });
}

export function publicWorkState(
  accountData: AccountDataV1 | null,
  workKey: string,
): PublicWorkState | null {
  const overlay = accountData?.overlay;
  const entry = overlay?.entries[workKey];
  if (overlay === null || overlay === undefined || entry === undefined) return null;
  return Object.freeze({
    workKey,
    status: "saved",
    ...(entry.entryId === undefined ? {} : { entryId: entry.entryId }),
    entry,
    syncVersion: overlay.syncVersion,
  });
}
