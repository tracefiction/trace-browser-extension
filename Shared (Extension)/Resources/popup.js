const USES_BROWSER_PROMISE_API = typeof browser !== "undefined";
const ext = USES_BROWSER_PROMISE_API ? browser : chrome;
const STATUS_KEY = "traceAuthState";
const PREF_AUTO_TRACK_KEY = "prefAutoTrackEnabled";
const PREF_LIBRARY_INLAY_KEY = "prefLibraryInlayEnabled";
const PREF_HIDE_READ_KEY = "prefHideReadEnabled";
// "Fold what I've read", which Hide stories I've read replaced.
const OLD_FOLD_KEY = "traceListFoldV1";
// The page reads the same list (trace-reading.js): { on, tags: [{ tag, loose }] }.
const HIDDEN_TAGS_KEY = "traceHiddenTagsV1";
const PREF_AO3_SAVED_FILTERS_KEY = "prefAo3SavedFiltersEnabled";
const PREF_METADATA_IMPROVE_KEY = "prefMetadataImproveEnabled";
const PREF_KEEP_A_COPY_KEY = "prefKeepACopyEnabled";
const KEEP_A_COPY_AVAILABLE =
  globalThis.TRACE_KEEP_A_COPY === true && globalThis.TRACE_KEEP_A_COPY_DOWNLOADS === true;
const KEEP_A_COPY_WISH_KEY = "keepACopyWantedAt";
// Long enough that the browser's question is answered or gone.
const KEEP_A_COPY_WISH_ANSWERED_MS = 60_000;
const KEEP_A_COPY_API_PERMISSIONS = ["downloads", "downloads.ui", "offscreen"];
const TRACE_USER_PRO_KEY = "traceUserPro";
const TRACE_FIRST_SAVE_SEEN_KEY = "traceFirstSaveSeen";
const TRACE_LIBRARY_COUNT_KEY = "traceLibraryCount";
const DEFAULT_TRACE_WEB_ORIGIN = "https://tracefiction.com";
const TRACE_WEB_ORIGIN = configuredTraceWebOrigin();
const TRACE_SESSION_MODE = globalThis.TRACE_SESSION_MODE;
const KERNEL_SESSION_ACTIVE = TRACE_SESSION_MODE === "kernel";
const SESSION_DISABLED = TRACE_SESSION_MODE === "disabled";
const TRACE_HOME_URL = `${TRACE_WEB_ORIGIN}/`;
const TRACE_UPGRADE_URL = `${TRACE_HOME_URL}?upgrade=1&source=extension_cap`;
const TRACE_IOS_SETUP_URL = `${DEFAULT_TRACE_WEB_ORIGIN}/apps#safari-ios-setup`;
const TRACE_IOS_APP_CONNECT_URL = "traceauth://open?destination=extension-connect";
const TRACE_IOS_APP_LIBRARY_URL = "traceauth://open?destination=library";
const TRACE_IOS_APP_UNLIMITED_URL = "traceauth://open?destination=unlimited";
const FREE_LIMIT_HEADS_UP_KEY = "traceFreeLimitHeadsUpV1";
const FREE_LIMIT_HEADS_UP_SHARE = 0.8;
const FREE_LIMIT_HEADS_UP_WINDOW_MS = 24 * 60 * 60 * 1000;
const ACCOUNT_PROJECTION_REVISION_KEY = "traceAccountProjectionRevisionV1";
const STORY_CONFIRMATION_PATIENCE_MS = 20000;
// E03–E06: every connection or save failure in the popup says the same thing,
// and only after Trace has retried (or reloaded the page) by itself.
const POPUP_FAILURE = Object.freeze({
  heading: "Trace couldn’t connect",
  saveBody: "Nothing changed. Try again.",
  loadBody: "Your Library hasn’t changed. Try again.",
});
const POPUP_RETRY_DELAYS_MS = Object.freeze([800, 2000]);
const POPUP_RETRY_QUICK_MS = 5000;
const LOST_PAGE_REREAD_MS = 400;
const LOST_PAGE_RELOAD_SETTLE_MS = 4500;
const AO3_WORKS_URL = "https://archiveofourown.org/works";
const FFN_HOME_URL = "https://www.fanfiction.net/";
const IOS_SIGN_IN_GUIDANCE =
  "In Safari, turn on Trace in Extensions and allow it on tracefiction.com, AO3 and FanFiction.net. Sign in on tracefiction.com, then go back to a story to use Add to Trace or import.";
const IOS_PERMISSION_GUIDANCE =
  "If Safari still blocks Trace, turn it on in Extensions and allow it on tracefiction.com, AO3 and FanFiction.net. Then reload the story and use Add to Trace or import.";

function configuredTraceWebOrigin() {
  const configured =
    typeof globalThis !== "undefined" &&
    typeof globalThis.TRACE_EXTENSION_WEB_ORIGIN === "string"
      ? globalThis.TRACE_EXTENSION_WEB_ORIGIN.trim()
      : "";
  try {
    const URLCtor =
      typeof URL !== "undefined"
        ? URL
        : typeof window !== "undefined"
          ? window.URL
          : null;
    if (!URLCtor) return DEFAULT_TRACE_WEB_ORIGIN;
    return new URLCtor(configured || DEFAULT_TRACE_WEB_ORIGIN).origin;
  } catch {
    return DEFAULT_TRACE_WEB_ORIGIN;
  }
}

const isLikelyIosExtensionUi = (() => {
  try {
    return /iPhone|iPad|iPod/i.test(navigator.userAgent || "");
  } catch {
    return false;
  }
})();

if (isLikelyIosExtensionUi) {
  document.body.dataset.tracePlatform = "ios";
  document.documentElement.dataset.tracePlatform = "ios";
}

function isSafariExtensionUi() {
  try {
    if (typeof location !== "undefined" && location.protocol === "safari-web-extension:") return true;
    const ua = navigator.userAgent || "";
    return /AppleWebKit/i.test(ua) && !/Chrome|Chromium|CriOS|Edg|OPR|Firefox|FxiOS/i.test(ua);
  } catch {
    return false;
  }
}

let upgradeOpensTraceApp = (() => {
  if (isLikelyIosExtensionUi) return true;
  try {
    return /Macintosh/i.test(navigator.userAgent || "") && (navigator.maxTouchPoints || 0) > 1;
  } catch {
    return false;
  }
})();
const upgradePlatformReady = (async () => {
  if (upgradeOpensTraceApp) return;
  let os = null;
  if (typeof ext?.runtime?.getPlatformInfo === "function") {
    try {
      const info = await extensionPromiseCall(ext.runtime, "getPlatformInfo");
      os = typeof info?.os === "string" ? info.os : null;
    } catch {
      os = null;
    }
  }
  if (os === "ios" || (os === null && isSafariExtensionUi())) upgradeOpensTraceApp = true;
})();

function openUnlimited(webUrl = TRACE_UPGRADE_URL) {
  return upgradePlatformReady.then(() =>
    openTraceApp(upgradeOpensTraceApp ? TRACE_IOS_APP_UNLIMITED_URL : webUrl));
}

function upgradeDestinationUrl() {
  return upgradeOpensTraceApp ? TRACE_IOS_APP_UNLIMITED_URL : TRACE_UPGRADE_URL;
}

function accountLibraryLimit(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

function libraryFullLead(limit) {
  const size = accountLibraryLimit(limit);
  return `${size === null ? "Nothing you’ve saved is removed." : `Free holds ${size} stories, and nothing you’ve saved is removed.`} To add more, remove a story or get Trace Unlimited.`;
}

function freePlanLine({ pro, libraryCount, limit, headsUpShownAt = null, now = Date.now() }) {
  if (pro !== false || !Number.isSafeInteger(libraryCount) || libraryCount < 0) return null;
  if (!Number.isSafeInteger(limit) || limit <= 0) return null;
  const nearLimit = libraryCount >= Math.ceil(limit * FREE_LIMIT_HEADS_UP_SHARE) && libraryCount < limit;
  const headsUp = nearLimit &&
    (headsUpShownAt == null || (now >= headsUpShownAt && now - headsUpShownAt < FREE_LIMIT_HEADS_UP_WINDOW_MS));
  return {
    text: headsUp
      ? `You’ve saved ${libraryCount} of ${limit} stories. Trace Unlimited has no story limit.`
      : `${libraryCount} of ${limit} stories kept`,
    headsUp,
    nearLimit,
  };
}

let freeLimitHeadsUpShownAt;
const freePlanSlots = { sheet: false, reader: false };

function currentFreePlanLine(model) {
  if (freeLimitHeadsUpShownAt === undefined) return null;
  const line = freePlanLine({
    pro: model.pro,
    libraryCount: model.libraryCount,
    limit: model.libraryLimit,
    headsUpShownAt: freeLimitHeadsUpShownAt,
  });
  if (!line) return null;
  if (line.headsUp && freeLimitHeadsUpShownAt === null) {
    freeLimitHeadsUpShownAt = Date.now();
    void extensionPromiseCall(ext.storage?.local, "set",
      [{ [FREE_LIMIT_HEADS_UP_KEY]: { shownAt: freeLimitHeadsUpShownAt } }]).catch(() => {});
  } else if (!line.nearLimit && freeLimitHeadsUpShownAt !== null && model.libraryCount < model.libraryLimit) {
    freeLimitHeadsUpShownAt = null;
    void extensionPromiseCall(ext.storage?.local, "set", [{ [FREE_LIMIT_HEADS_UP_KEY]: null }]).catch(() => {});
  }
  return line;
}

function renderFreePlanLines() {
  const visible = freePlanSlots.sheet || freePlanSlots.reader;
  const line = visible ? currentFreePlanLine(popupModel) : null;
  for (const [id, slot] of [["popup-plan", "sheet"], ["popup-earned-plan", "reader"]]) {
    const el = document.getElementById(id);
    if (!el) continue;
    const shown = Boolean(line && freePlanSlots[slot]);
    el.hidden = !shown;
    el.textContent = shown ? line.text : "";
    if (shown) el.dataset.headsUp = String(line.headsUp);
    else delete el.dataset.headsUp;
  }
}

void (async () => {
  try {
    const stored = await extensionPromiseCall(ext.storage?.local, "get", [[FREE_LIMIT_HEADS_UP_KEY]]);
    const shownAt = stored?.[FREE_LIMIT_HEADS_UP_KEY]?.shownAt;
    freeLimitHeadsUpShownAt = Number.isSafeInteger(shownAt) ? shownAt : null;
  } catch {
    freeLimitHeadsUpShownAt = null;
  }
  renderFreePlanLines();
})();

const EARNED_PERMISSION_ONBOARDING =
  globalThis.TRACE_IOS_EARNED_PERMISSION_ONBOARDING &&
  typeof globalThis.TRACE_IOS_EARNED_PERMISSION_ONBOARDING === "object"
    ? globalThis.TRACE_IOS_EARNED_PERMISSION_ONBOARDING
    : null;
const EARNED_PERMISSION_STATE_KEY = "traceEarnedPermissionOnboardingV1";
const SETUP_STEPS_KEY = "traceSetupStepsV1";
const OLD_SETUP_STEPS_KEY = "traceEarnedPermissionFunnelV1";
const ARCHIVE_READINESS_KEY = "traceArchiveReadiness";
const MAX_SETUP_STEPS = 32;
let earnedPreparedContext = null;
let earnedAwaitingStory = null;
let earnedCurrentPage = null;
let earnedSetupFinishedOnStory = false;
// Whether setup was still running when this popup opened (no completedAt yet).
let earnedSetupAtOpen = null;
let kernelPopupInitialized = false;
let nativeImportContinuation = null;
let openTabsBusy = false;
let nativeImportGeneration = 0;
let readerImportOffered = null;
let popupStorySavePending = false;
let lostPageRecovery = null;
// Tabs this popup has already reloaded. Trace never reloads a tab by itself a
// second time: a page that reloaded (after Allow, or after it lost Trace) and
// still doesn't answer gets the Reload page button instead.
const popupReloadedTabIds = new Set();

function popupPause(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Runs attempt() and, while it fails quickly with an error retryable()
// accepts, runs it again after each of POPUP_RETRY_DELAYS_MS. A failure that
// took longer than POPUP_RETRY_QUICK_MS (a page that timed out) isn't retried,
// so the reader never waits for several timeouts. attempt() returns { ok, error }.
async function withPopupRetries(attempt, retryable) {
  for (let tries = 0; ; tries += 1) {
    const started = Date.now();
    const result = await attempt();
    if (result?.ok || tries >= POPUP_RETRY_DELAYS_MS.length || !retryable(result?.error) ||
        Date.now() - started > POPUP_RETRY_QUICK_MS) return result;
    await popupPause(POPUP_RETRY_DELAYS_MS[tries]);
  }
}

const fallbackStatus = {
  state: "signed_out",
  message: isLikelyIosExtensionUi
    ? IOS_SIGN_IN_GUIDANCE
    : "Open Trace in this browser and sign in. Then go back to a story on AO3 or FanFiction.net to save your first story.",
  helpUrl: isLikelyIosExtensionUi
    ? TRACE_IOS_SETUP_URL
    : TRACE_HOME_URL,
};

const popupModel = {
  authState: fallbackStatus,
  firstSaveSeen: false,
  libraryCount: null,
  libraryLimit: null,
  pro: null,
  activeTab: { kind: "unknown" },
  capacity: null,
  nativeImport: false,
  keepACopy: false,
};

function usefulActionUrl(rawUrl) {
  try {
    const URLCtor = typeof URL !== "undefined" ? URL : window.URL;
    const url = new URLCtor(rawUrl || TRACE_HOME_URL, TRACE_HOME_URL);
    if (url.pathname === "/apps" && url.hash === "#safari-ios-setup") {
      return url.href;
    }
    if (url.pathname === "/apps" || url.pathname === "/apps/") {
      url.pathname = "/";
      url.search = "";
      url.hash = "";
    }
    return url.href;
  } catch {
    return TRACE_HOME_URL;
  }
}

function mergePopupModel(patch) {
  if (!patch || typeof patch !== "object") return;
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) popupModel[key] = value;
  }
}

function recoveryHeading(state) {
  switch (state) {
    case "unknown":
      return "Checking Trace…";
    case "upgrade_required":
      return "Your Library is full";
    case "reconnect_required":
      return "Sign in again";
    case "error":
      return "Check Trace connection";
    case "signed_out":
      return "Connect Trace";
    default:
      return "Connect Trace";
  }
}

function recoveryCtaLabel(state) {
  if (
    isLikelyIosExtensionUi &&
    (state === "signed_out" ||
      state === "reconnect_required" ||
      state === "error")
  ) {
    return "Safari setup help";
  }
  switch (state) {
    case "unknown":
      return "Open Trace";
    case "upgrade_required":
      return "See Trace Unlimited";
    case "reconnect_required":
      return "Open Trace to reconnect";
    case "error":
      return "Open Trace for help";
    case "signed_out":
      return isLikelyIosExtensionUi ? "Safari setup help" : "Open Trace to sign in";
    default:
      return "Open Trace";
  }
}

function recoveryLead(auth, message) {
  if (!isLikelyIosExtensionUi) return message || fallbackStatus.message;
  if (auth === "signed_out") return IOS_SIGN_IN_GUIDANCE;
  if (auth === "reconnect_required" || auth === "error") {
    return message
      ? `${message} ${IOS_PERMISSION_GUIDANCE}`
      : IOS_PERMISSION_GUIDANCE;
  }
  return message || fallbackStatus.message;
}

function recoveryCtaUrl(auth, helpUrl) {
  if (auth === "upgrade_required" && upgradeOpensTraceApp) return TRACE_IOS_APP_UNLIMITED_URL;
  if (
    isLikelyIosExtensionUi &&
    (auth === "signed_out" ||
      auth === "reconnect_required" ||
      auth === "error")
  ) {
    return TRACE_IOS_SETUP_URL;
  }
  return helpUrl || fallbackStatus.helpUrl;
}

function activeTabSiteName(activeTab) {
  if (!activeTab || activeTab.site === "ao3") return "AO3";
  if (activeTab.site === "ffn") return "FanFiction.net";
  return "AO3 or FanFiction.net";
}

function hasFirstSaveSignal(model) {
  const authState = model.authState || {};
  return Boolean(
    model.firstSaveSeen === true ||
      authState.firstSaveSeen === true ||
      authState.lastQuickAddAt ||
      authState.lastTrackSuccessAt ||
      authState.lastReaderStatusAt ||
      (typeof model.libraryCount === "number" && model.libraryCount > 0),
  );
}

function connectedImportLabel(activeTab) {
  if (!activeTab) return "Import from this page";
  if (activeTab.kind === "supported_story") return "Import this story";
  if (activeTab.kind === "supported_archive") return "Import this page";
  return "Import from this page";
}

function firstRunStoryLead(site) {
  const base = `Use Add to Trace on this ${site} page, or import it into Trace.`;
  return isLikelyIosExtensionUi
    ? `${base} If Add to Trace is missing in Safari, allow Trace for this site and refresh.`
    : base;
}

function firstRunArchiveLead(site) {
  const base = `Import this ${site} page, then save one story in Trace.`;
  return isLikelyIosExtensionUi
    ? `${base} If Safari prompts, allow Trace for this site.`
    : base;
}

function firstRunOpenArchiveLead() {
  return isLikelyIosExtensionUi
    ? "In Safari, allow Trace on AO3 and FanFiction.net, then open a story and use Add to Trace or import from here."
    : "Open a story on AO3 or FanFiction.net, then use Add to Trace or import from here.";
}

function buildPopupUi(model) {
  const authState = model.authState || fallbackStatus;
  const auth = authState.state || fallbackStatus.state;
  const activeTab = model.activeTab || { kind: "unknown" };

  if (auth === "connected" && model.capacity?.blocked === true) {
    return {
      visualState: "upgrade_required",
      statusState: "connected",
      eyebrow: "",
      heading: "Your Library is full",
      glyph: "tray",
      lead: libraryFullLead(model.libraryLimit),
      leadHidden: false,
      ctaHidden: false,
      ctaLabel: "See Trace Unlimited",
      ctaUrl: upgradeDestinationUrl(),
      ctaUnlimited: true,
      ctaEmphasis: "primary",
      archiveLinksHidden: true,
      importHidden: true,
      importDisabled: true,
      importLabel: "Import from this page",
      importTitle: `Your Library is full. ${libraryFullLead(model.libraryLimit)}`,
    };
  }

  if (auth !== "connected") {
    return {
      visualState: auth,
      statusState: auth,
      eyebrow: "",
      heading: recoveryHeading(auth),
      glyph: auth === "unknown" ? "" : auth === "upgrade_required" ? "tray" : "person",
      lead: auth === "upgrade_required"
        ? libraryFullLead(model.libraryLimit)
        : recoveryLead(auth, authState.message),
      leadHidden: false,
      ctaHidden: false,
      ctaLabel: recoveryCtaLabel(auth),
      ctaUrl: recoveryCtaUrl(auth, authState.helpUrl),
      ctaUnlimited: auth === "upgrade_required",
      ctaEmphasis: "primary",
      archiveLinksHidden: true,
      importHidden: true,
      importDisabled: true,
      importLabel: "Import from this page",
      importTitle: "Sign in to Trace before importing from AO3 or FanFiction.net.",
    };
  }

  const firstSaveSeen = hasFirstSaveSignal(model);
  if (!firstSaveSeen) {
    if (activeTab.kind === "supported_story") {
      const site = activeTabSiteName(activeTab);
      return {
        visualState: "connected_first_run",
        statusState: "connected",
        eyebrow: "",
        heading: "Save this story",
        lead: firstRunStoryLead(site),
        leadHidden: false,
        ctaHidden: false,
        ctaLabel: "Open Library",
        ctaUrl: TRACE_HOME_URL,
        ctaEmphasis: "secondary",
        archiveLinksHidden: true,
        importHidden: false,
        importDisabled: false,
        importLabel: "Import this story",
        importTitle: "Open Trace import for this story page.",
      };
    }
    if (activeTab.kind === "supported_archive") {
      const site = activeTabSiteName(activeTab);
      return {
        visualState: "connected_first_run",
        statusState: "connected",
        eyebrow: "",
        heading: "Import this page",
        lead: firstRunArchiveLead(site),
        leadHidden: false,
        ctaHidden: false,
        ctaLabel: "Open Library",
        ctaUrl: TRACE_HOME_URL,
        ctaEmphasis: "secondary",
        archiveLinksHidden: true,
        importHidden: false,
        importDisabled: false,
        importLabel: "Import this page",
        importTitle: "Open Trace import for this supported archive page.",
      };
    }
    if (activeTab.kind === "blocked_archive") {
      return {
        visualState: "connected_first_run",
        statusState: "connected",
        eyebrow: "",
        heading: "Open a story page",
        lead: "Trace saves from AO3 and FanFiction.net story and list pages.",
        leadHidden: false,
        ctaHidden: true,
        ctaLabel: "Open Library",
        ctaUrl: TRACE_HOME_URL,
        ctaEmphasis: "secondary",
        archiveLinksHidden: false,
        importHidden: true,
        importDisabled: true,
        importLabel: "Import from this page",
        importTitle: "Open a story on AO3 or FanFiction.net first.",
      };
    }
    return {
      visualState: "connected_first_run",
      statusState: "connected",
      eyebrow: "",
      heading: "Open AO3 or FanFiction.net",
      lead: firstRunOpenArchiveLead(),
      leadHidden: false,
      ctaHidden: true,
      ctaLabel: "Open Library",
      ctaUrl: TRACE_HOME_URL,
      ctaEmphasis: "secondary",
      archiveLinksHidden: false,
      importHidden: true,
      importDisabled: true,
      importLabel: "Import from this page",
      importTitle: "Open a story on AO3 or FanFiction.net first.",
    };
  }

  const canImport =
    activeTab.kind === "supported_story" ||
    activeTab.kind === "supported_archive" ||
    activeTab.kind === "unknown";

  return {
    visualState: "connected_saved",
    statusState: "connected",
    eyebrow: "",
    heading: "Trace is on",
    lead: "",
    leadHidden: true,
    ctaHidden: false,
    ctaLabel: "Open Library",
    ctaUrl: TRACE_HOME_URL,
    ctaEmphasis: "secondary",
    archiveLinksHidden: true,
    importHidden: !canImport,
    importDisabled: false,
    importLabel: connectedImportLabel(activeTab),
    importTitle: canImport
      ? "Open Trace import for this page."
      : "Open a story on AO3 or FanFiction.net first.",
  };
}

function importUiFor(model) {
  const ui = buildPopupUi(model);
  if (readerImportOffered === null) return ui;
  return {
    ...ui,
    importHidden: ui.importHidden || readerImportOffered !== true,
    importLabel: "Import from this page",
  };
}

function renderStatus(patch) {
  setImportRecoveryHelp();
  mergePopupModel(patch);
  const ui = buildPopupUi(popupModel);
  const importUi = importUiFor(popupModel);
  const statusEl = document.getElementById("popup-status");
  const leadEl = document.getElementById("popup-lead");
  const ctaEl = document.getElementById("popup-cta");
  const importEl = document.getElementById("popup-import");
  const archiveLinksEl = document.getElementById("popup-archive-links");
  const settingsEl = document.getElementById("popup-pro-settings");
  const preferencesEl = document.getElementById("popup-preferences");
  const eyebrowEl = document.querySelector(".popup-eyebrow");
  document.body.dataset.tracePopupState = ui.visualState;

  if (statusEl) {
    statusEl.dataset.state = ui.statusState;
    statusEl.textContent = ui.heading;
  }
  setStatusGlyph(ui.glyph || "", ui.glyphTone || "");

  if (eyebrowEl) {
    eyebrowEl.hidden = !ui.eyebrow;
    eyebrowEl.textContent = ui.eyebrow || "";
  }

  if (leadEl) {
    leadEl.hidden = ui.leadHidden;
    leadEl.textContent = ui.leadHidden ? "" : ui.lead;
  }

  if (ctaEl) {
    ctaEl.hidden = ui.ctaHidden;
    ctaEl.dataset.externalUrl = usefulActionUrl(ui.ctaUrl);
    if (ui.ctaUnlimited) ctaEl.dataset.unlimited = "1";
    else delete ctaEl.dataset.unlimited;
    delete ctaEl.dataset.sessionAction;
    ctaEl.textContent = ui.ctaLabel;
    ctaEl.dataset.emphasis = ui.ctaEmphasis;
  }

  if (archiveLinksEl) {
    archiveLinksEl.hidden = ui.archiveLinksHidden;
  }

  if (importEl) {
    importEl.hidden = importUi.importHidden;
    importEl.disabled = importUi.importDisabled;
    importEl.textContent = importUi.importLabel;
    importEl.title = importUi.importTitle || "";
  }

  if (settingsEl && ui.statusState !== "connected") {
    settingsEl.classList.add("hidden");
  }
  freePlanSlots.sheet = ui.visualState === "connected_saved";
  renderFreePlanLines();
  if (preferencesEl) preferencesEl.hidden = ui.statusState !== "connected";
  renderNativeImportContinuation(popupModel.authState);
}

function updatePreferenceSummary() {
  const countEl = document.getElementById("popup-preferences-count");
  if (!countEl) return;
  const inputs = Array.from(
    document.querySelectorAll("#popup-preferences .popup-switch-row input[type='checkbox']"),
  ).filter((input) => !input.closest(".popup-switch-row").hidden && !input.closest("section[hidden], section.hidden"));
  const enabled = inputs.filter((input) => input.checked).length;
  countEl.textContent = `${enabled} of ${inputs.length} on`;
}

function applyLocalUi(ao3SavedFilters) {
  const ao3SavedFiltersEl = document.getElementById("pref-ao3-saved-filters");
  if (!ao3SavedFiltersEl) return;
  ao3SavedFiltersEl.checked = ao3SavedFilters !== false;
  updatePreferenceSummary();
}

function applyProUi(pro, autoTrack, libraryInlay, hideRead, metadataImprove) {
  const section = document.getElementById("popup-pro-settings");
  const autoEl = document.getElementById("pref-auto-track");
  const inlayEl = document.getElementById("pref-library-inlay");
  const hideReadEl = document.getElementById("pref-hide-read");
  const metadataEl = document.getElementById("pref-metadata-improve");
  if (!section || !autoEl || !inlayEl || !hideReadEl || !metadataEl) return;
  if ((popupModel.authState || {}).state === "connected") {
    section.classList.remove("hidden");
  } else {
    section.classList.add("hidden");
  }
  autoEl.checked = Boolean(autoTrack);
  inlayEl.checked = Boolean(libraryInlay);
  hideReadEl.checked = Boolean(hideRead);
  metadataEl.checked = metadataImprove !== false;
  updatePreferenceSummary();
  renderKeepACopy();
}

// --- Hide stories by tag ---------------------------------------------------

// AO3's warnings, by the names it shows on a story.
const AO3_WARNING_TAGS = [
  ["Major Character Death", "Major character death"],
  ["Graphic Depictions Of Violence", "Graphic violence"],
  ["Rape/Non-Con", "Rape/non-con"],
  ["Underage Sex", "Underage sex"],
  ["Creator Chose Not To Use Archive Warnings", "Writer chose not to warn"],
];
const HIDDEN_TAG_CAP = 2000;
const TAG_LENGTH_CAP = 150;
let hiddenTags = { on: false, tags: [] };
// The list before the last removal, for Undo.
let hiddenTagsBefore = null;

function hiddenTagKey(tag) {
  return String(tag).normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[\u2018\u2019]/g, "'").toLowerCase().replace(/\s+/g, " ").trim();
}

function hasHiddenTag(tag) {
  return hiddenTags.tags.some((item) => hiddenTagKey(item.tag) === hiddenTagKey(tag));
}

function readHiddenTags(raw) {
  hiddenTags = {
    on: raw?.on === true,
    tags: (Array.isArray(raw?.tags) ? raw.tags : [])
      .filter((item) => typeof item?.tag === "string" && hiddenTagKey(item.tag))
      .map((item) => ({ tag: item.tag, loose: item.loose === true })),
  };
  renderHiddenTags();
}

function keepHiddenTags(next, said, before = null) {
  hiddenTags = next;
  hiddenTagsBefore = before;
  ext.storage.local.set({ [HIDDEN_TAGS_KEY]: next });
  renderHiddenTags(said);
}

const isWarningTag = (tag) => AO3_WARNING_TAGS.some(([warning]) => hiddenTagKey(warning) === hiddenTagKey(tag));
const countTags = (count) => `${count.toLocaleString("en-US")} ${count === 1 ? "tag" : "tags"}`;

function renderHiddenTags(said = "") {
  const input = document.getElementById("pref-hide-tags");
  const open = document.getElementById("popup-hide-tags-open");
  const warnings = document.getElementById("popup-hide-tags-warnings");
  const list = document.getElementById("popup-hide-tags-list");
  if (!input || !open || !warnings || !list) return;
  input.checked = hiddenTags.on;
  open.hidden = !hiddenTags.on;
  document.getElementById("popup-hide-tags-count").textContent = hiddenTags.tags.length ? countTags(hiddenTags.tags.length) : "None yet";
  if (!warnings.childElementCount) {
    for (const [tag, label] of AO3_WARNING_TAGS) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.dataset.tag = tag;
      button.addEventListener("click", () => (hasHiddenTag(tag) ? removeHiddenTag(tag) : addHiddenTags([tag])));
      warnings.appendChild(button);
    }
  }
  for (const button of warnings.children) button.setAttribute("aria-pressed", String(hasHiddenTag(button.dataset.tag)));
  // By name, so one can be found by eye. Drawing them again keeps the reader's place.
  const scroller = document.querySelector(".popup");
  const place = scroller.scrollTop;
  const compare = new Intl.Collator(undefined, { sensitivity: "base", numeric: true }).compare;
  list.replaceChildren(...hiddenTags.tags.filter(({ tag }) => !isWarningTag(tag)).sort((a, b) => compare(a.tag, b.tag)).map(hiddenTagRow));
  filterHiddenTags(said);
  scroller.scrollTop = place;
  updatePreferenceSummary();
}

// The box finds as it's typed in, and adds when it's sent.
function filterHiddenTags(said = "") {
  const typed = document.getElementById("popup-hide-tags-input").value;
  const find = /[,，、\n]/.test(typed) ? "" : hiddenTagKey(typed);
  let found = 0;
  const rows = document.getElementById("popup-hide-tags-list").children;
  for (const row of rows) {
    row.hidden = Boolean(find) && !row.dataset.key.includes(find);
    if (!row.hidden) found += 1;
  }
  document.getElementById("popup-hide-tags-warnings-block").hidden = Boolean(find);
  document.getElementById("popup-hide-tags-kinds").hidden = !found;
  document.getElementById("popup-hide-tags-undo").hidden = !said || !hiddenTagsBefore;
  document.getElementById("popup-hide-tags-said").textContent = said
    || (find ? (found ? `${countTags(found)} found` : "Not on your list. Press Add to hide it.") : countTags(hiddenTags.tags.length));
}

function hiddenTagRow(item) {
  const row = document.createElement("li");
  row.dataset.key = hiddenTagKey(item.tag);
  const name = document.createElement("span");
  name.textContent = item.tag;
  const kind = document.createElement("button");
  kind.type = "button";
  const drawKind = () => {
    kind.textContent = item.loose ? "Contains" : "Exact";
    kind.setAttribute("aria-pressed", String(item.loose));
  };
  drawKind();
  kind.setAttribute("aria-label", `Also hide longer tags containing ${item.tag}`);
  kind.addEventListener("click", () => {
    // Kept without drawing the list again, which would take the keyboard's place.
    item.loose = !item.loose;
    drawKind();
    ext.storage.local.set({ [HIDDEN_TAGS_KEY]: hiddenTags });
  });
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "popup-hide-tags-remove";
  remove.textContent = "×";
  remove.setAttribute("aria-label", `Remove ${item.tag}`);
  remove.addEventListener("click", () => {
    const shown = [...row.parentNode.children].filter((other) => !other.hidden);
    const at = shown.indexOf(row);
    const next = (shown[at + 1] || shown[at - 1])?.dataset.key;
    removeHiddenTag(item.tag);
    const nextRow = [...document.getElementById("popup-hide-tags-list").children].find((other) => other.dataset.key === next);
    (nextRow?.querySelector(".popup-hide-tags-remove") || document.getElementById("popup-hide-tags-input")).focus({ preventScroll: true });
  });
  row.append(name, kind, remove);
  return row;
}

function removeHiddenTag(tag) {
  keepHiddenTags(
    { on: hiddenTags.on, tags: hiddenTags.tags.filter((item) => hiddenTagKey(item.tag) !== hiddenTagKey(tag)) },
    `${tag} removed.`,
    hiddenTags.tags,
  );
}

function showHiddenTags() {
  const view = document.getElementById("popup-hide-tags");
  const box = document.getElementById("popup-hide-tags-input");
  view.hidden = false;
  document.body.dataset.traceHideTags = "open";
  box.value = "";
  filterHiddenTags();
  document.querySelector(".popup").scrollTop = 0;
  window.scrollTo?.(0, 0);
  // On an iPhone the box would bring up the keyboard over the list.
  (isLikelyIosExtensionUi ? document.getElementById("popup-hide-tags-back") : box).focus({ preventScroll: true });
}

function closeHiddenTags() {
  document.getElementById("popup-hide-tags").hidden = true;
  delete document.body.dataset.traceHideTags;
  const open = document.getElementById("popup-hide-tags-open");
  open.scrollIntoView?.({ block: "center" });
  open.focus({ preventScroll: true });
}

function addHiddenTags(typed) {
  const tags = [...hiddenTags.tags];
  const keys = new Set(tags.map((item) => hiddenTagKey(item.tag)));
  let added = 0;
  let tooLong = false;
  let full = false;
  for (const part of typed) {
    const tag = part.replace(/\s+/g, " ").trim();
    if (!hiddenTagKey(tag) || keys.has(hiddenTagKey(tag))) continue;
    if (tag.length > TAG_LENGTH_CAP) { tooLong = true; continue; }
    if (tags.length >= HIDDEN_TAG_CAP) { full = true; break; }
    keys.add(hiddenTagKey(tag));
    tags.push({ tag, loose: false });
    added += 1;
  }
  let said = added === 1 ? `${tags.at(-1).tag} added.` : added ? `${added} tags added.` : "";
  if (full) said = `${said} Your list is full: it holds ${countTags(HIDDEN_TAG_CAP)}.`.trim();
  else if (tooLong) said = `${said} AO3 has no tags longer than ${TAG_LENGTH_CAP} characters. Put commas between tags.`.trim();
  else if (!added) said = typed.some((part) => hiddenTagKey(part)) ? "That’s already on your list." : "";
  if (added) keepHiddenTags({ on: hiddenTags.on, tags }, said);
  else renderHiddenTags(said);
  return added > 0;
}

function bindHiddenTags() {
  const input = document.getElementById("pref-hide-tags");
  const form = document.getElementById("popup-hide-tags-form");
  const box = document.getElementById("popup-hide-tags-input");
  if (!input || !form || !box) return;
  input.addEventListener("change", () => {
    keepHiddenTags({ on: input.checked, tags: hiddenTags.tags });
    // Turned on with no tags it does nothing yet, so go straight to choosing some.
    if (input.checked && !hiddenTags.tags.length) showHiddenTags();
  });
  document.getElementById("popup-hide-tags-open").addEventListener("click", showHiddenTags);
  document.getElementById("popup-hide-tags-back").addEventListener("click", closeHiddenTags);
  document.getElementById("popup-hide-tags-undo").addEventListener("click", () => {
    keepHiddenTags({ on: hiddenTags.on, tags: hiddenTagsBefore }, "Put back.");
    box.focus({ preventScroll: true });
  });
  box.addEventListener("input", () => filterHiddenTags());
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const typed = box.value;
    box.value = "";
    if (!addHiddenTags(typed.split(/[,，、\n]/))) {
      const said = document.getElementById("popup-hide-tags-said").textContent;
      box.value = typed;
      filterHiddenTags(said);
    }
    box.focus();
  });
  ext.storage.local.get([HIDDEN_TAGS_KEY], (result) => {
    if (!ext.runtime.lastError) readHiddenTags(result?.[HIDDEN_TAGS_KEY]);
  });
}

const KEEP_A_COPY_OFF_LINE = "Keep AO3’s EPUB of your Library stories, in Downloads › Trace";
const KEEP_A_COPY_DECLINED_LINE = "Keep a Copy needs your browser’s permission to save downloads. Turn it on again to allow it.";
let keepACopyPreview = null;
let keepACopyDeclined = false;
let keepACopyAsking = false;
let keepACopyOnAndroid = null;
// Not offered on Firefox for Android until it has been tried there.
if (KEEP_A_COPY_AVAILABLE) {
  (async () => {
    if (typeof ext?.runtime?.getPlatformInfo !== "function") return false;
    try {
      return (await extensionPromiseCall(ext.runtime, "getPlatformInfo"))?.os === "android";
    } catch {
      return false;
    }
  })().then((android) => {
    keepACopyOnAndroid = android;
    renderKeepACopy();
  });
}

function keepACopyTime(at) {
  return new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

function keepACopyWhen(at) {
  const then = new Date(at);
  const today = new Date();
  const day = (d) => d.toDateString();
  if (day(then) === day(today)) return keepACopyTime(at);
  today.setDate(today.getDate() - 1);
  if (day(then) === day(today)) return `yesterday, ${keepACopyTime(at)}`;
  return `${then.toLocaleDateString("en-GB", { day: "numeric", month: "short" })}, ${keepACopyTime(at)}`;
}

function keepACopyDuration(ms) {
  const minutes = Math.max(0, Math.round(Number(ms) / 60_000));
  if (minutes < 5) return "a few minutes";
  if (minutes < 55) return `about ${Math.round(minutes / 5) * 5} minutes`;
  const hours = Math.max(1, Math.round(minutes / 60));
  return `about ${hours} ${hours === 1 ? "hour" : "hours"}`;
}

function keepACopyOffLine() {
  if (keepACopyDeclined) return KEEP_A_COPY_DECLINED_LINE;
  const stories = Math.max(0, Number(keepACopyPreview?.stories) || 0);
  if (stories === 0) return KEEP_A_COPY_OFF_LINE;
  const count = `${stories.toLocaleString("en-US")} AO3 ${stories === 1 ? "story" : "stories"}`;
  return `Keep AO3’s EPUB of your ${count}, in Downloads › Trace. Copying ${stories === 1 ? "it" : "them"} the first time takes ${keepACopyDuration(keepACopyPreview.estimateMs)}.`;
}

function keepACopyLine(view) {
  const kept = Math.max(0, Number(view.kept) || 0);
  const withCopy = Math.min(kept, Math.max(0, Number(view.withCopy) || 0));
  const count = `${withCopy.toLocaleString("en-US")} of ${kept.toLocaleString("en-US")}`;
  if (view.held === true) return `Paused · ${count} ${kept === 1 ? "story" : "stories"}`;
  if (view.stopped?.code === "save_failed") return "Paused: several files could not be saved. Trace tries again later.";
  if (view.stopped?.code === "unreadable") return `Several stories in a row couldn’t be copied. Copying starts again at ${keepACopyTime(view.stopped.until)}.`;
  if (view.stopped?.code === "format_off") return "AO3 isn’t offering EPUB downloads right now";
  if (view.stopped?.unavailable) return `Waiting for AO3 · ${count}`;
  if (view.stopped) return `Paused by AO3 until ${keepACopyTime(view.stopped.until)}`;
  if (kept === 0) return KEEP_A_COPY_OFF_LINE;
  if (view.htmlInstead === true) return `Saving HTML copies while AO3 isn’t offering EPUB · ${count}`;
  const swaps = Math.max(0, Number(view.swap?.left) || 0);
  if (swaps > 0) return `AO3 is offering EPUB again · swapping ${swaps.toLocaleString("en-US")} HTML ${swaps === 1 ? "copy" : "copies"}`;
  const left = Number(view.first?.estimateMs);
  if (view.first && Number.isFinite(left) && left > 0) return `${count} ${kept === 1 ? "story" : "stories"} · ${keepACopyDuration(left)} left`;
  const last = Number(view.lastCopyAt) > 0 ? ` · last copy ${keepACopyWhen(view.lastCopyAt)}` : "";
  return `${count} ${kept === 1 ? "story" : "stories"}${last}`;
}

function keepACopyShown() {
  return KEEP_A_COPY_AVAILABLE && popupModel.keepACopy === true && keepACopyOnAndroid === false;
}

function renderKeepACopyActions(view) {
  const actions = document.getElementById("popup-keep-a-copy-actions");
  const pause = document.getElementById("popup-keep-a-copy-pause");
  if (!actions || !pause) return;
  const held = view?.held === true;
  actions.hidden = !view || !(held || view.first || view.swap);
  pause.textContent = held ? "Resume" : "Pause";
  pause.dataset.action = held ? "resume" : "pause";
}

function renderKeepACopy() {
  const row = document.getElementById("popup-keep-a-copy-row");
  const input = document.getElementById("pref-keep-a-copy");
  const detail = document.getElementById("popup-keep-a-copy-detail");
  if (!row || !input || !detail) return;
  const shown = keepACopyShown();
  row.hidden = !shown;
  if (!shown) {
    renderKeepACopyActions(null);
    return;
  }
  ext.storage.local.get([PREF_KEEP_A_COPY_KEY, KEEP_A_COPY_WISH_KEY], (r) => {
    if (ext.runtime.lastError) return;
    input.checked = r?.[PREF_KEEP_A_COPY_KEY] === true;
    updatePreferenceSummary();
    if (!input.checked) {
      renderKeepACopyActions(null);
      detail.textContent = keepACopyOffLine();
      const wish = r?.[KEEP_A_COPY_WISH_KEY];
      if (typeof wish === "number" && Date.now() - wish > KEEP_A_COPY_WISH_ANSWERED_MS && !keepACopyAsking) keepACopyLeftWish(input, detail);
      if (keepACopyPreview === null) {
        ext.runtime.sendMessage({ type: "KEEP_A_COPY_PREVIEW" }, (preview) => {
          if (ext.runtime.lastError || !preview || typeof preview !== "object") return;
          keepACopyPreview = preview;
          if (!input.checked) detail.textContent = keepACopyOffLine();
        });
      }
      return;
    }
    keepACopyDeclined = false;
    ext.runtime.sendMessage({ type: "KEEP_A_COPY_VIEW" }, (view) => {
      if (ext.runtime.lastError || !view || typeof view !== "object") return;
      detail.textContent = keepACopyLine(view);
      renderKeepACopyActions(view);
    });
  });
}

function keepACopyPermissions() {
  let optional = [];
  try {
    optional = ext.runtime.getManifest?.().optional_permissions || [];
  } catch {
    optional = [];
  }
  return KEEP_A_COPY_API_PERMISSIONS.filter((permission) => optional.includes(permission));
}

// A wish left a minute ago from a popup the browser closed to ask, and no
// permission: the reader most likely said no. The wish stays, so an Allow
// that still comes turns Keep a Copy on.
function keepACopyLeftWish(input, detail) {
  const permissions = keepACopyPermissions();
  if (permissions.length === 0) return;
  extensionPromiseCall(ext.permissions, "contains", [{ permissions }]).then((granted) => {
    if (granted === true || keepACopyAsking) return;
    keepACopyDeclined = true;
    if (!input.checked) detail.textContent = keepACopyOffLine();
  }, () => undefined);
}

// The browser asks for the permission only from inside the click, so the
// request is the first thing done. The background also turns Keep a Copy on
// when the permission arrives, in case the browser closes the popup to ask.
function switchKeepACopy(input) {
  if (!input.checked) {
    ext.storage.local.set({ [PREF_KEEP_A_COPY_KEY]: false, [KEEP_A_COPY_WISH_KEY]: null });
    updatePreferenceSummary();
    renderKeepACopy();
    return;
  }
  const permissions = keepACopyPermissions();
  const request = permissions.length > 0
    ? extensionPromiseCall(ext.permissions, "request", [{ permissions }])
    : Promise.resolve(true);
  ext.storage.local.set({ [KEEP_A_COPY_WISH_KEY]: Date.now() });
  keepACopyDeclined = false;
  keepACopyAsking = true;
  request.then((granted) => granted === true, () => false).then((granted) => {
    keepACopyAsking = false;
    if (granted) {
      ext.storage.local.set({ [PREF_KEEP_A_COPY_KEY]: true, [KEEP_A_COPY_WISH_KEY]: null });
    } else {
      ext.storage.local.set({ [KEEP_A_COPY_WISH_KEY]: null });
      keepACopyDeclined = true;
      input.checked = false;
    }
    updatePreferenceSummary();
    renderKeepACopy();
  });
}

function bindKeepACopyControls() {
  const input = document.getElementById("pref-keep-a-copy");
  const pause = document.getElementById("popup-keep-a-copy-pause");
  input?.addEventListener("change", () => switchKeepACopy(input));
  pause?.addEventListener("click", () => {
    const type = pause.dataset.action === "resume" ? "KEEP_A_COPY_RESUME" : "KEEP_A_COPY_PAUSE";
    ext.runtime.sendMessage({ type }, () => {
      if (ext.runtime.lastError) return;
      renderKeepACopy();
    });
  });
}

function fetchPopupState() {
  ext.runtime.sendMessage({ type: "TRACE_POPUP_GET_STATE" }, (s) => {
    if (ext.runtime.lastError || !s) return;
    renderStatus({
      authState: s.authState || undefined,
      firstSaveSeen: s.firstSaveSeen === true,
      libraryCount:
        typeof s.libraryCount === "number" ? s.libraryCount : undefined,
      libraryLimit: accountLibraryLimit(s.libraryLimit),
      pro: typeof s.pro === "boolean" ? s.pro : undefined,
      activeTab: s.activeTab || undefined,
      capacity: s.capacity ?? null,
      keepACopy: s.keepACopy === true,
    });
    applyLocalUi(s.ao3SavedFiltersEnabled);
    applyProUi(
      s.pro,
      s.autoTrackEnabled,
      s.libraryInlayEnabled,
      s.hideReadEnabled,
      s.metadataImproveEnabled,
    );
  });
}

function applyProUiFromStorage() {
  ext.storage.local.get(
    [
      TRACE_USER_PRO_KEY,
      PREF_AUTO_TRACK_KEY,
      PREF_LIBRARY_INLAY_KEY,
      PREF_HIDE_READ_KEY,
      OLD_FOLD_KEY,
      PREF_AO3_SAVED_FILTERS_KEY,
      PREF_METADATA_IMPROVE_KEY,
    ],
    (r) => {
      if (ext.runtime.lastError) return;
      const pro = r[TRACE_USER_PRO_KEY] === true;
      applyLocalUi(r[PREF_AO3_SAVED_FILTERS_KEY] !== false);
      applyProUi(
        pro,
        r[PREF_AUTO_TRACK_KEY] !== false,
        r[PREF_LIBRARY_INLAY_KEY] !== false,
        typeof r[PREF_HIDE_READ_KEY] === "boolean" ? r[PREF_HIDE_READ_KEY] : r[OLD_FOLD_KEY]?.on === true,
        r[PREF_METADATA_IMPROVE_KEY] !== false,
      );
    },
  );
}

function readAndRender() {
  ext.storage.local.get(
    [STATUS_KEY, TRACE_FIRST_SAVE_SEEN_KEY, TRACE_LIBRARY_COUNT_KEY],
    (result) => {
      renderStatus({
        authState: result?.[STATUS_KEY] || fallbackStatus,
        firstSaveSeen: result?.[TRACE_FIRST_SAVE_SEEN_KEY] === true,
        libraryCount:
          typeof result?.[TRACE_LIBRARY_COUNT_KEY] === "number"
            ? result[TRACE_LIBRARY_COUNT_KEY]
            : null,
      });
    },
  );
}

function resetImportButtonAfterFailure(button, error) {
  renderStatus();
  button.title =
    error ||
    "Open an AO3 or FanFiction.net tab and refresh it after updating the extension.";
}

function currentImportLabel() {
  return importUiFor(popupModel).importLabel || "Import from this page";
}

function currentImportTitle() {
  return importUiFor(popupModel).importTitle || "";
}

function isImportCurrentlyAvailable() {
  const ui = importUiFor(popupModel);
  return !ui.importHidden && !ui.importDisabled;
}

function restoreImportButton(button) {
  setImportRecoveryHelp();
  const ui = importUiFor(popupModel);
  button.hidden = ui.importHidden;
  button.disabled = ui.importDisabled;
  button.textContent = ui.importLabel;
  button.title = ui.importTitle || "";
}

function classifyStoryUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);
    const host = url.hostname.toLowerCase();
    const ao3Host =
      host === "archiveofourown.org" ||
      host.endsWith(".archiveofourown.org") ||
      host === "archiveofourown.gay" ||
      host.endsWith(".archiveofourown.gay") ||
      host === "archive.transformativeworks.org";
    const ao3Path = url.pathname.replace(/^\/collections\/[A-Za-z0-9_]{1,255}(?=\/works\/)/, "");
    if (ao3Host && /^\/works\/[1-9][0-9]*(?:\/chapters\/[1-9][0-9]*)?\/?$/.test(ao3Path)) {
      return { ok: true, site: "AO3" };
    }
    const ffnHost = host === "www.fanfiction.net" || host === "m.fanfiction.net";
    if (ffnHost && /^\/s\/[1-9][0-9]*(?:\/[1-9][0-9]*)?(?:\/[^/]+)?\/?$/.test(url.pathname)) {
      return { ok: true, site: "FanFiction.net" };
    }
  } catch {
  }
  return { ok: false, site: null };
}

function classifyEarnedPage(rawUrl) {
  const story = classifyStoryUrl(rawUrl);
  if (story.ok) return { ...story, kind: "story" };
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== "https:") return { ok: false, site: null };
    const host = url.hostname.toLowerCase();
    const ao3Host =
      host === "archiveofourown.org" ||
      host.endsWith(".archiveofourown.org") ||
      host === "archiveofourown.gay" ||
      host.endsWith(".archiveofourown.gay") ||
      host === "archive.transformativeworks.org";
    if (ao3Host && !/^\/users\/(?:login|sign_up|password|auth\/|logout)/i.test(url.pathname)) {
      return { ok: true, kind: "archive", site: "AO3" };
    }
    if (
      (host === "www.fanfiction.net" || host === "m.fanfiction.net") &&
      !/^\/(?:login\.php|signup\.php|account\/(?:login|signup)|auth\/)/i.test(url.pathname)
    ) {
      return { ok: true, kind: "archive", site: "FanFiction.net" };
    }
  } catch {
  }
  return { ok: false, site: null };
}

async function queryActiveTab() {
  if (!ext?.tabs?.query) throw new Error("active_tab_unavailable");
  if (USES_BROWSER_PROMISE_API) {
    const tabs = await ext.tabs.query({ active: true, currentWindow: true });
    return Array.isArray(tabs) ? tabs[0] : null;
  }
  return await new Promise((resolve, reject) => {
    ext.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (ext.runtime.lastError) reject(new Error("active_tab_unavailable"));
      else resolve(Array.isArray(tabs) ? tabs[0] : null);
    });
  });
}

async function sendTabMessage(tabId, message) {
  if (KERNEL_SESSION_ACTIVE) {
    return extensionPromiseCall(ext.runtime, "sendMessage", [{
      type: "TRACE_POPUP_PAGE_RELAY", tabId, command: message,
    }]);
  }
  if (!ext?.tabs?.sendMessage) throw new Error("message_unavailable");
  if (USES_BROWSER_PROMISE_API) return await ext.tabs.sendMessage(tabId, message);
  return await new Promise((resolve, reject) => {
    ext.tabs.sendMessage(tabId, message, (response) => {
      if (ext.runtime.lastError) reject(new Error("message_unavailable"));
      else resolve(response);
    });
  });
}

function setStepCheck(id, state, label) {
  const row = document.getElementById(id);
  if (!row) return;
  row.dataset.state = state;
  const value = row.querySelector(".popup-step-check-value");
  if (value) value.textContent = label;
}

function extensionPromiseCall(target, method, args = []) {
  if (!target || typeof target[method] !== "function") {
    return Promise.reject(new Error(`${method}_unavailable`));
  }
  if (USES_BROWSER_PROMISE_API) {
    try {
      return Promise.resolve(target[method](...args));
    } catch (error) {
      return Promise.reject(error);
    }
  }
  return new Promise((resolve, reject) => {
    try {
      target[method](...args, (value) => {
        const message = ext.runtime.lastError?.message;
        if (message) reject(new Error(message));
        else resolve(value);
      });
    } catch (error) {
      reject(error);
    }
  });
}

function earnedStorageGet(keys) {
  return extensionPromiseCall(ext.storage?.local, "get", [keys]);
}

function earnedStorageSet(patch) {
  return extensionPromiseCall(ext.storage?.local, "set", [patch]);
}

let setupStepsWrite = Promise.resolve();

function recordEarnedEvent(event) {
  const at = Date.now();
  setupStepsWrite = setupStepsWrite.then(() => writeSetupStep(event, at));
  return setupStepsWrite;
}

async function writeSetupStep(event, at) {
  try {
    const values = await earnedStorageGet([SETUP_STEPS_KEY, OLD_SETUP_STEPS_KEY]);
    const hasOld = values && Object.prototype.hasOwnProperty.call(values, OLD_SETUP_STEPS_KEY);
    const stepsAt = (key) => (Array.isArray(values?.[key]) ? values[key] : []);
    const previous = Array.isArray(values?.[SETUP_STEPS_KEY])
      ? values[SETUP_STEPS_KEY]
      : stepsAt(OLD_SETUP_STEPS_KEY);
    const next = [
      ...previous.filter(
        (entry) =>
          entry &&
          typeof entry.event === "string" &&
          typeof entry.at === "number",
      ),
      { event, at },
    ].slice(-MAX_SETUP_STEPS);
    await earnedStorageSet({ [SETUP_STEPS_KEY]: next });
    if (hasOld) await extensionPromiseCall(ext.storage?.local, "remove", [OLD_SETUP_STEPS_KEY]);
  } catch {
  }
}

function normalizedEarnedState(value) {
  if (!value || typeof value !== "object") return {};
  return {
    firstSaveAt:
      typeof value.firstSaveAt === "number" && value.firstSaveAt > 0
        ? value.firstSaveAt
        : null,
    grantAt:
      typeof value.grantAt === "number" && value.grantAt > 0
        ? value.grantAt
        : null,
    registrationVersion:
      Number.isInteger(value.registrationVersion) && value.registrationVersion > 0
        ? value.registrationVersion
        : null,
    promptResult:
      value.promptResult === "granted" || value.promptResult === "declined"
        ? value.promptResult
        : null,
    completedAt:
      typeof value.completedAt === "number" && value.completedAt > 0
        ? value.completedAt
        : null,
  };
}

function earnedGrantPredatesThisVersion(onboarding) {
  const version = EARNED_PERMISSION_ONBOARDING?.version;
  return EARNED_PERMISSION_ONBOARDING?.registrationMode === "dynamic" && Number.isInteger(version) &&
    onboarding?.promptResult === "granted" && Number.isInteger(onboarding.registrationVersion) &&
    onboarding.registrationVersion < version;
}

async function readEarnedState() {
  const values = await earnedStorageGet([
    EARNED_PERMISSION_STATE_KEY,
    ARCHIVE_READINESS_KEY,
  ]);
  return {
    onboarding: normalizedEarnedState(values?.[EARNED_PERMISSION_STATE_KEY]),
    readiness:
      values?.[ARCHIVE_READINESS_KEY] &&
      typeof values[ARCHIVE_READINESS_KEY] === "object"
        ? values[ARCHIVE_READINESS_KEY]
        : {},
  };
}

async function writeEarnedState(patch) {
  const current = await readEarnedState();
  const next = { ...current.onboarding, ...patch };
  await earnedStorageSet({ [EARNED_PERMISSION_STATE_KEY]: next });
  return next;
}

function earnedOrigins() {
  return Array.isArray(EARNED_PERMISSION_ONBOARDING?.origins)
    ? EARNED_PERMISSION_ONBOARDING.origins.filter(
        (origin) => typeof origin === "string" && origin.length > 0,
      )
    : [];
}

async function readGrantedOrigins() {
  try {
    const response = await extensionPromiseCall(ext.permissions, "getAll");
    return Array.isArray(response?.origins)
      ? response.origins.filter((origin) => typeof origin === "string")
      : [];
  } catch {
    return [];
  }
}

function hasCompleteEarnedGrant(grantedOrigins) {
  const granted = new Set(grantedOrigins);
  const required = earnedOrigins();
  return required.length > 0 && required.every((origin) => granted.has(origin));
}

async function readCompleteEarnedGrant(grantedOrigins = null) {
  const required = earnedOrigins();
  if (required.length === 0) return false;
  if (typeof ext.permissions?.contains === "function") {
    try {
      return (
        (await extensionPromiseCall(ext.permissions, "contains", [
          { origins: required },
        ])) === true
      );
    } catch {
    }
  }
  const snapshot = Array.isArray(grantedOrigins)
    ? grantedOrigins
    : await readGrantedOrigins();
  return hasCompleteEarnedGrant(snapshot);
}

function setEarnedCheck(id, state, label, rowLabel = null) {
  setStepCheck(id, state, label);
  if (rowLabel) {
    const labelEl = document
      .getElementById(id)
      ?.querySelector(".popup-step-check-label");
    if (labelEl) labelEl.textContent = rowLabel;
  }
}

const POPUP_GLYPHS = Object.freeze({
  check: { viewBox: "0 0 15 12", width: "2.2", path: ["M1.5 6.5 5.5 10.5 13.5 1.5"] },
  globe: { viewBox: "0 0 16 16", width: "1.4", circle: ["8", "8", "6.5"],
    path: ["M1.5 8h13M8 1.5c2 2 2 11 0 13M8 1.5c-2 2-2 11 0 13"] },
  alert: { viewBox: "0 0 20 18", width: "1.6", path: [
    "M8.7 1.8a1.5 1.5 0 0 1 2.6 0l7.4 13a1.5 1.5 0 0 1-1.3 2.2H2.6a1.5 1.5 0 0 1-1.3-2.2z",
    "M10 6.3v4.6",
  ], dot: ["10", "13.4", ".6"] },
  info: { viewBox: "0 0 16 16", width: "1.5", circle: ["8", "8", "6.3"], path: ["M8 7.2v4"], dot: ["8", "4.9", ".7"] },
  person: { viewBox: "0 0 16 16", width: "1.5", circle: ["8", "5.3", "2.7"],
    path: ["M2.8 14c.6-2.8 2.7-4.3 5.2-4.3s4.6 1.5 5.2 4.3"] },
  tray: { viewBox: "0 0 16 16", width: "1.5", path: ["M2 9.5l1.8-6h8.4l1.8 6v3.5H2z", "M2 9.5h3.5l1 1.5h3l1-1.5H14"] },
  wifiOff: { viewBox: "0 0 16 16", width: "1.5", path: [
    "M1.5 6a9.5 9.5 0 0 1 13 0M4 8.7a6 6 0 0 1 8 0M6.4 11.2a2.5 2.5 0 0 1 3.2 0", "M2 2l12 12",
  ] },
  menuCheck: { viewBox: "0 0 16 16", width: "2", path: ["M3 8.5l3.2 3.2L13 4.8"] },
  progress: { viewBox: "0 0 16 16", width: "1.8", path: ["M8 1.8a6.2 6.2 0 1 1-6.2 6.2"] },
});

function setGlyphSlot(slot, name, tone) {
  if (!slot) return;
  slot.hidden = !name;
  if (tone) slot.dataset.tone = tone;
  else delete slot.dataset.tone;
  slot.replaceChildren(...(name ? [popupGlyph(name)] : []));
}

function setStatusGlyph(name, tone) {
  setGlyphSlot(document.getElementById("popup-status-glyph"), name, tone);
}

function popupSvg(viewBox, width = "1.8") {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", viewBox);
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", width);
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  return svg;
}

function popupSvgShape(svg, name, attributes) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  svg.appendChild(node);
}

function popupGlyph(name) {
  const definition = POPUP_GLYPHS[name] || POPUP_GLYPHS.check;
  const svg = popupSvg(definition.viewBox, definition.width);
  if (definition.circle) {
    const [cx, cy, r] = definition.circle;
    popupSvgShape(svg, "circle", { cx, cy, r });
  }
  for (const d of definition.path) popupSvgShape(svg, "path", { d });
  if (definition.dot) {
    const [cx, cy, r] = definition.dot;
    popupSvgShape(svg, "circle", { cx, cy, r, fill: "currentColor" });
  }
  return svg;
}

function setEarnedEmphasizedCopy(element, markup) {
  element.replaceChildren();
  const parts = String(markup).split(/(<b>[^<]*<\/b>)/g);
  for (const part of parts) {
    if (!part) continue;
    if (part.startsWith("<b>") && part.endsWith("</b>")) {
      const bold = document.createElement("b");
      bold.textContent = part.slice(3, -4);
      element.appendChild(bold);
    } else {
      element.appendChild(document.createTextNode(part));
    }
  }
}

let lastEarnedAnnouncement = "";
let earnedAnnouncementTimer = null;

function storyNameForAnnouncement() {
  const headingEl = document.getElementById("popup-earned-heading");
  const title = headingEl?.dataset.recordTitle === "true" ? headingEl.textContent?.trim() || "" : "";
  const byline = document.getElementById("popup-earned-record-byline")?.textContent?.trim() || "";
  const author = byline.includes(" · ") ? byline.split(" · ")[0].trim() : "";
  if (!title) return "";
  return author ? `${title} by ${author}` : title;
}

function earnedAnnouncementForState(code, heading, detail) {
  switch (code) {
    case "saving-story": return `Saving this story. ${FIRST_TAP_WORDS.savingBody}`;
    case "story-saved": {
      const already = heading.startsWith("Already");
      const name = storyNameForAnnouncement();
      const said = `${already ? "Already in your Library" : "Saved to your Library"}${name ? `: ${name}` : ""}.`;
      return already ? said : `${said} Trace will update your chapter as you read.`;
    }
    case "still-saving": return "Still saving. Keep reading. If it’s not in your Library in a minute, reload this page.";
    case "finish-setup": return "Finish setup in the Trace app. Create an account or sign in, then come back.";
    case "connecting-account": return "Connecting to your account.";
    case "account-unreachable": return `${POPUP_FAILURE.heading}. Your Library hasn’t changed. Open Trace, then come back.`;
    case "open-a-story": return [heading, detail].filter(Boolean).join(" ");
    case "story-unavailable": return "This story isn’t available. Nothing was saved.";
    case "auto-save-off": return `${FIRST_TAP_WORDS.automaticSavingOffHeading}. ${document.getElementById("popup-earned-record-title")?.textContent?.trim() || "This story"} is not in your Library.`;
    case "in-library": return "";
    default: return [heading, detail].filter(Boolean).join(" ");
  }
}

function setEarnedResult(state, heading, detail) {
  const result = document.getElementById("popup-earned-result");
  if (!result) return;
  result.dataset.state = state;
  const code = document.body.dataset.tracePopupStateCode || "";
  const announcement = earnedAnnouncementForState(code, heading || "", detail || "");
  const signature = `${code}\u0000${announcement}`;
  if (signature === lastEarnedAnnouncement) return;
  lastEarnedAnnouncement = signature;
  if (earnedAnnouncementTimer !== null) clearTimeout(earnedAnnouncementTimer);
  result.textContent = "";
  if (announcement) {
    earnedAnnouncementTimer = setTimeout(() => {
      earnedAnnouncementTimer = null;
      result.textContent = announcement;
    }, 0);
  }
}

function focusEarnedHeadingIfLost(element) {
  if (!element || element === document.body) return;
  if (element.isConnected && !element.hidden && !element.disabled && !element.closest("[hidden]")) return;
  document.getElementById("popup-earned-heading")?.focus({ preventScroll: true });
}

function refreshEarnedLayout() {
  const section = document.getElementById("popup-earned-permission");
  const pin = document.getElementById("popup-earned-pin");
  if (!section || section.hidden || !pin) return;
  section.classList.remove("popup-earned-fixed-pin");
  const bodySize = parseFloat(window.getComputedStyle(document.body).fontSize) || 17;
  const textAx = bodySize >= 28;
  const scroll = section.querySelector(".popup-earned-scroll");
  const shortSheet = Boolean(document.body.dataset.traceFirstTapState) &&
    placeFirstTapSecondary(scroll, pin, textAx);
  const pinHeight = pin.getBoundingClientRect().height;
  const ax = !shortSheet && (textAx || pinHeight > window.innerHeight * 0.3);
  section.classList.toggle("popup-earned-ax", ax);
  section.classList.toggle("popup-earned-text-ax", textAx);
  const needsPin = shortSheet || (!ax && !pin.hidden && scroll &&
    scroll.scrollHeight + pinHeight > window.innerHeight + 1);
  section.style.setProperty("--trace-pin-height", `${Math.ceil(pinHeight)}px`);
  section.classList.toggle("popup-earned-fixed-pin", Boolean(needsPin));
}

// E03, E06, E11 (P3): the imports are one-time tools, so the reader view keeps them
// one push away, under "Add stories to Trace" (list pages and Settings). The AO3
// History panel places its own entry in the same list (ao3-history-import-panel.js).
const READER_IMPORT_IDS = Object.freeze([
  "popup-import", "popup-import-recovery-help", "popup-import-open-tabs", "popup-open-tabs-help", "popup-import-open-native",
]);
let readerAddStoriesOffered = false;
let addStoriesReturnTo = "true";

function placeImportInReaderView() {
  const list = document.getElementById("popup-add-stories-list");
  if (!list) return;
  const history = document.getElementById("popup-history");
  const before = history && history.parentNode === list ? history : null;
  for (const id of READER_IMPORT_IDS) {
    const element = document.getElementById(id);
    if (element && element.parentNode !== list) list.insertBefore(element, before);
  }
}

function addStoriesAvailable() {
  const shown = (id) => {
    const element = document.getElementById(id);
    return Boolean(element && !element.hidden);
  };
  return shown("popup-import") || shown("popup-import-open-tabs") || shown("popup-import-open-native") ||
    shown("popup-history");
}

function renderAddStoriesRows() {
  const available = addStoriesAvailable();
  const view = document.body.dataset.traceReaderView;
  const row = document.getElementById("popup-earned-add-row");
  if (row) row.hidden = !(readerAddStoriesOffered && available);
  const settingsRow = document.getElementById("popup-settings-add-row");
  if (settingsRow) settingsRow.hidden = !(view === "settings" && available);
}

function watchAddStoriesChoices() {
  if (typeof MutationObserver === "undefined" || !document.body) return;
  const isHistory = (node) => node?.id === "popup-history";
  new MutationObserver((changes) => {
    if (changes.some((change) => isHistory(change.target) || [...(change.addedNodes || [])].some(isHistory))) {
      renderAddStoriesRows();
    }
  }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["hidden"] });
}

function setReaderImport(offered) {
  placeImportInReaderView();
  const next = offered === true && popupModel.nativeImport === true;
  const changed = readerImportOffered !== next;
  readerImportOffered = next;
  const button = document.getElementById("popup-import");
  const link = document.getElementById("popup-import-open-native");
  if (!button) return false;
  if (!next) {
    setImportRecoveryHelp();
    button.hidden = true;
  } else if (changed || (button.hidden && (!link || link.hidden))) {
    restoreImportButton(button);
  }
  renderNativeImportContinuation(popupModel.authState);
  return addStoriesAvailable();
}

function earnedLeadRow() {
  return document.getElementById("popup-earned-lead-row") || document.getElementById("popup-earned-lead");
}

function placeEarnedRecord(afterBody, afterKicker = false) {
  const record = document.getElementById("popup-earned-record");
  const anchor = afterKicker
    ? document.getElementById("popup-earned-kicker")
    : afterBody ? earnedLeadRow() : document.getElementById("popup-earned-heading-row");
  if (record && anchor && anchor.nextElementSibling !== record) anchor.after(record);
}

function resetEarnedSheetExtras() {
  placeEarnedRecord(false);
  for (const id of ["popup-earned-ask", "popup-earned-note", "popup-earned-prompt"]) {
    const box = document.getElementById(id);
    if (box) box.hidden = true;
  }
  document.getElementById("popup-earned-primary")?.removeAttribute("aria-describedby");
}

function setEarnedCopy({
  stateCode = "",
  kicker = "",
  kickerIcon = "",
  glyph = "",
  glyphTone = "",
  failure = null,
  heading = "",
  headingMarkup = "",
  lead = "",
  leadMarkup = "",
  record = null,
  ruleMarkup = "",
  duplicateRule = false,
  helpLabel = "Need another way?",
  disclosure = "",
  returning = false,
  importable = false,
}) {
  const previouslyFocused = document.activeElement;
  document.body.dataset.tracePopupStateCode = stateCode;
  freePlanSlots.reader = false;
  renderFreePlanLines();
  setEarnedRecord(record);
  resetEarnedSheetExtras();
  const section = document.getElementById("popup-earned-permission");
  const kickerEl = document.getElementById("popup-earned-kicker");
  const kickerText = document.getElementById("popup-earned-kicker-text");
  const kickerGlyph = document.getElementById("popup-earned-kicker-icon");
  const headingEl = document.getElementById("popup-earned-heading");
  const leadEl = document.getElementById("popup-earned-lead");
  const ruleEl = document.getElementById("popup-earned-rule");
  const helpEl = document.getElementById("popup-earned-help");
  const extrasEl = document.getElementById("popup-earned-extras");
  if (kickerEl) kickerEl.hidden = !kicker;
  if (kickerText) kickerText.textContent = kicker;
  if (kickerGlyph) kickerGlyph.replaceChildren(...(kickerIcon ? [popupGlyph(kickerIcon)] : []));
  setGlyphSlot(document.getElementById("popup-earned-heading-glyph"), glyph, glyphTone);
  const headingRow = document.getElementById("popup-earned-heading-row");
  if (headingRow) headingRow.dataset.recordTitle = record && record.heading ? "true" : "false";
  if (headingEl) {
    if (headingMarkup) setEarnedEmphasizedCopy(headingEl, headingMarkup);
    else headingEl.textContent = heading;
    headingEl.dataset.recordTitle = record && record.heading ? "true" : "false";
  }
  setEarnedFailure(failure);
  if (leadEl) {
    leadEl.hidden = !(lead || leadMarkup);
    if (leadMarkup) setEarnedEmphasizedCopy(leadEl, leadMarkup);
    else leadEl.textContent = lead;
  }
  if (ruleEl) {
    ruleEl.hidden = !ruleMarkup;
    setEarnedEmphasizedCopy(ruleEl, ruleMarkup);
    if (duplicateRule) ruleEl.setAttribute("aria-hidden", "true");
    else ruleEl.removeAttribute("aria-hidden");
  }
  setReaderImport(importable);
  if (extrasEl) extrasEl.hidden = !returning;
  const helpSummaryEl = document.getElementById("popup-earned-help-summary");
  const disclosureEl = document.getElementById("popup-earned-disclosure");
  if (helpSummaryEl) helpSummaryEl.textContent = helpLabel;
  if (disclosureEl) disclosureEl.textContent = disclosure;
  if (helpEl) {
    helpEl.hidden = !disclosure;
    if (!disclosure) helpEl.open = false;
  }
  if (section) section.hidden = false;
  refreshEarnedLayout();
  focusEarnedHeadingIfLost(previouslyFocused);
}

const POPUP_STATUS_CHOICES = Object.freeze(["SAVED", "READING", "CAUGHT_UP", "PAUSED", "FINISHED", "DROPPED"]);
let popupStatusPending = false;

const RECORD_STATUS_LABELS = Object.freeze({
  PLANNING: "Saved",
  SAVED: "Saved",
  READING: "Reading",
  CAUGHT_UP: "Caught up",
  PAUSED: "Paused",
  COMPLETED: "Finished",
  FINISHED: "Finished",
  DROPPED: "Dropped",
  UNSET: "No status yet",
});

function recordStatusKey(entry) {
  const raw =
    entry?.canonicalReaderStatus || entry?.readerStatus || entry?.status || "SAVED";
  const canonical = raw === "PLANNING" ? "SAVED" : raw === "COMPLETED" ? "FINISHED" : raw;
  // Brought in from an AO3 History and not given a status yet.
  if (canonical === "SAVED" && ["unset", "unknown"].includes(entry?.statusMark)) return "UNSET";
  return RECORD_STATUS_LABELS[canonical] ? canonical : "SAVED";
}

// The entry a picked status changes. Picking Reading for a story with no
// status yet doesn't say which chapter, so it goes without one.
function entryToChange(entry) {
  if (recordStatusKey(entry) !== "UNSET") return entry;
  const { statusMark, chapters, ...rest } = entry;
  return chapters?.current > 0 ? { ...rest, chapters } : rest;
}

function recordLine(entry) {
  const key = recordStatusKey(entry);
  const label = RECORD_STATUS_LABELS[key];
  const current = entry?.chapters?.current;
  const total = entry?.chapters?.total;
  if (!Number.isInteger(current) || current <= 0) return { key, label, place: "" };
  const place = Number.isInteger(total) && total > 0
    ? `Chapter ${current} of ${total}`
    : `Chapter ${current}`;
  return { key, label: `${label} · ${place}`, place };
}

function setEarnedRecord(record) {
  const box = document.getElementById("popup-earned-record");
  if (!box) return;
  box.hidden = !record;
  if (!record) return;
  const title = document.getElementById("popup-earned-record-title");
  const byline = document.getElementById("popup-earned-record-byline");
  const label = document.getElementById("popup-earned-record-label");
  const dot = document.getElementById("popup-earned-record-dot");
  const stateLine = box.querySelector(".popup-earned-record-state");
  if (title) {
    title.hidden = !record.title;
    title.textContent = record.title || "";
  }
  if (byline) {
    byline.textContent = record.byline || "";
    byline.hidden = !record.byline;
  }
  if (label) label.textContent = record.label || "";
  if (dot) dot.dataset.status = record.status || "SAVED";
  if (stateLine) {
    stateLine.hidden = !record.label;
    if (record.tone) stateLine.dataset.tone = record.tone;
    else delete stateLine.dataset.tone;
  }
}

function setEarnedFailure(failure) {
  const section = document.getElementById("popup-earned-permission");
  const scroll = section?.querySelector(".popup-earned-scroll");
  let box = document.getElementById("popup-earned-failure");
  if (!failure) {
    if (box) box.hidden = true;
    return;
  }
  if (!box && scroll) {
    box = document.createElement("p");
    box.id = "popup-earned-failure";
    box.className = "popup-earned-failure";
    const lead = earnedLeadRow();
    scroll.insertBefore(box, lead ? lead.nextSibling : null);
  }
  if (!box) return;
  const glyph = document.createElement("span");
  glyph.className = "popup-earned-failure-glyph";
  glyph.setAttribute("aria-hidden", "true");
  glyph.appendChild(popupGlyph("alert"));
  const text = document.createElement("span");
  const title = document.createElement("strong");
  title.textContent = failure.title || "";
  text.appendChild(title);
  if (failure.detail) {
    const detail = document.createElement("span");
    detail.textContent = failure.detail;
    text.appendChild(detail);
  }
  box.replaceChildren(glyph, text);
  box.hidden = false;
}

function earnedGrantCoverage(grantedOrigins) {
  const granted = new Set(grantedOrigins || []);
  const required = earnedOrigins();
  const grantedCount = required.filter((origin) => granted.has(origin)).length;
  return {
    required: required.length,
    granted: grantedCount,
    complete: required.length > 0 && grantedCount === required.length,
  };
}

async function readActiveStoryIdentity() {
  let timer;
  try {
    const response = await Promise.race([
      (async () => {
        const tab = await queryActiveTab();
        if (!tab || !Number.isInteger(tab.id)) return { error: "page_unavailable" };
        return sendTabMessage(tab.id, { type: "TRACE_STORY_IDENTITY_GET" });
      })(),
      new Promise(resolve => { timer = setTimeout(() => resolve({ error: "page_unavailable" }), 1500); }),
    ]);
    if (!response || response.error === "page_unavailable") return { pageUnavailable: true };
    if (response.ok !== true || typeof response.title !== "string") return null;
    return {
      title: response.title,
      author: typeof response.author === "string" ? response.author : null,
      site: typeof response.site === "string" ? response.site : null,
    };
  } catch {
    return { pageUnavailable: true };
  } finally {
    clearTimeout(timer);
  }
}

function storyByline(identity, story) {
  const rawSite = identity?.site || story?.site || "";
  const site = rawSite === "ffn" || rawSite === "FFN" ? "FanFiction.net" : rawSite === "ao3" ? "AO3" : rawSite;
  return identity?.author ? `${identity.author} · ${site}` : site;
}

function setEarnedAction(button, { hidden = false, disabled = false, label = "", action = "", emphasis = "primary" }) {
  if (!button) return;
  const hadFocus = document.activeElement === button;
  button.hidden = hidden;
  button.disabled = disabled;
  if (hadFocus && (hidden || disabled)) focusEarnedHeadingIfLost(button);
  button.textContent = label;
  button.dataset.earnedAction = action;
  button.dataset.emphasis = emphasis;
  refreshEarnedLayout();
}

function configureEarnedActions(primary, secondary = null) {
  setEarnedAction(document.getElementById("popup-earned-primary"), primary);
  setEarnedAction(
    document.getElementById("popup-earned-secondary"),
    secondary || { hidden: true },
  );
  const pin = document.getElementById("popup-earned-pin");
  const rule = document.getElementById("popup-earned-rule");
  if (pin) pin.hidden = Boolean(primary.hidden && (!secondary || secondary.hidden) && (!rule || rule.hidden));
  refreshEarnedLayout();
}

function resetEarnedLedger() {
  setEarnedCheck("popup-earned-story", "checking", "Checking", "Story page");
  setEarnedCheck("popup-earned-access", "waiting", "Waiting", "Site access");
  setEarnedCheck("popup-earned-save", "waiting", "Waiting", "Saved to Trace");
}

async function reloadEarnedStory() {
  try {
    const tab = await queryActiveTab();
    if (!tab || !Number.isInteger(tab.id)) throw new Error("no_active_tab");
    popupReloadedTabIds.add(tab.id);
    await extensionPromiseCall(ext.tabs, "reload", [tab.id]);
    void recordEarnedEvent("automation_verification_reload");
  } catch {
    setEarnedCopy({
      stateCode: "reload",
      glyph: "alert",
      glyphTone: "warning",
      heading: "Reload this page",
      lead: "Trace couldn’t reload it for you. Reload the page to save this story. Nothing is saved yet.",
    });
    setEarnedResult(
      "failure",
      "Reload this page.",
      "Trace couldn’t reload it for you. Reload the page to save this story. Nothing is saved yet.",
    );
    configureEarnedActions({
      label: "Try again",
      action: "reload_to_verify",
    });
  }
}

function showSafariPrompt(after) {
  let picture = document.getElementById("popup-earned-prompt");
  if (!picture) {
    picture = document.createElement("div");
    picture.id = "popup-earned-prompt";
    picture.className = "popup-earned-prompt";
    picture.setAttribute("aria-hidden", "true");
    const sheet = document.createElement("div");
    sheet.className = "popup-earned-prompt-sheet";
    for (const kind of ["title", "line", "line short"]) {
      const bar = document.createElement("span");
      bar.className = `popup-earned-prompt-bar ${kind}`;
      sheet.append(bar);
    }
    const allBlue = safariQuestionButtonsAreAllBlue();
    for (const [label, kind] of [
      ["Allow for One Day", "blue"],
      ["Always Allow", allBlue ? "chosen blue" : "chosen"],
      ["Don’t Allow", allBlue ? "blue" : "plain"],
    ]) {
      const button = document.createElement("span");
      button.className = `popup-earned-prompt-button ${kind}`;
      button.textContent = label;
      sheet.append(button);
    }
    picture.append(sheet);
  }
  if (!after) return;
  if (after.nextElementSibling !== picture) after.after(picture);
  picture.hidden = false;
}

function drawEarnedAsk(stateCode, {
  kicker = "", kickerIcon = "", heading, body = "", bodyMarkup = "", spokenBody = "", rule = false, prompt = false,
  primary, secondary = null, result = "checking",
}) {
  leaveFirstTapSheet();
  setEarnedCopy({
    stateCode,
    kicker,
    kickerIcon,
    heading,
    lead: body,
    leadMarkup: bodyMarkup,
    ruleMarkup: rule
      ? (safariQuestionButtonsAreAllBlue() ? FIRST_TAP_WORDS.ruleEveryButtonBlue : FIRST_TAP_WORDS.rule)
      : "",
  });
  if (rule) {
    setSpokenAlternative(document.getElementById("popup-earned-rule"), FIRST_TAP_WORDS.ruleSpoken);
    document.getElementById("popup-earned-primary")?.setAttribute("aria-describedby", "popup-earned-rule");
  }
  if (prompt) {
    showSafariPrompt(document.getElementById("popup-earned-lead"));
    document.getElementById("popup-earned-primary")?.setAttribute("aria-describedby", "popup-earned-lead");
  }
  setEarnedResult(result, [kicker, heading, spokenBody || body].map(firstTapSpoken).filter(Boolean).join(" "), "");
  configureEarnedActions(primary, secondary);
}

function earnedAllow() {
  return { label: FIRST_TAP_WORDS.allow, action: "allow_and_add", emphasis: "primary" };
}

function setEarnedAskLedger(story, access) {
  const onStory = story?.kind === "story";
  setEarnedCheck("popup-earned-story", onStory ? "pass" : "waiting", onStory ? story.site : "Open a story", "Story page");
  setEarnedCheck("popup-earned-access", access === "fail" ? "fail" : "waiting", access === "fail" ? "Not allowed" : "Needed", "Site access");
  setEarnedCheck("popup-earned-save", "waiting", access === "fail" ? "Not added" : "After access", "Saved to Trace");
}

function renderEarnedPermissionInvitation(story) {
  setEarnedAskLedger(story, "waiting");
  const onStory = story.kind === "story";
  if (earnedAllowedBeforeUpdate) {
    drawEarnedAsk(onStory ? "ask-again-on-story" : "ask-again-on-list", {
      kicker: FIRST_TAP_WORDS.againKicker,
      kickerIcon: "alert",
      heading: FIRST_TAP_WORDS.againHeading,
      body: FIRST_TAP_WORDS.againBody,
      rule: true,
      primary: earnedAllow(),
      secondary: firstTapButton.notNow,
    });
    return;
  }
  drawEarnedAsk(onStory ? "ask-on-story" : "ask-on-list", {
    heading: onStory ? FIRST_TAP_WORDS.askHeading : FIRST_TAP_WORDS.listAskHeading,
    ...(onStory
      ? { bodyMarkup: FIRST_TAP_WORDS.askBody, spokenBody: FIRST_TAP_WORDS.askBodySpoken, prompt: true }
      : { body: FIRST_TAP_WORDS.listAskBody, rule: true }),
    primary: earnedAllow(),
    secondary: firstTapButton.notNow,
  });
}

function renderEarnedSiteReady({ allowed = false } = {}) {
  leaveFirstTapSheet();
  setEarnedCopy({
    stateCode: "open-a-story",
    ...(allowed ? { kicker: FIRST_TAP_WORDS.allowedKicker, kickerIcon: "check" } : {}),
    heading: FIRST_TAP_WORDS.listReadyHeading,
    lead: FIRST_TAP_WORDS.listReadyBody,
  });
  setEarnedCheck("popup-earned-story", "waiting", "Open a story", "Story page");
  setEarnedCheck("popup-earned-access", "pass", "Allowed", "Site access");
  setEarnedCheck("popup-earned-save", "waiting", "Not saved", "Saved to Trace");
  setEarnedResult("success", FIRST_TAP_WORDS.listReadyHeading, FIRST_TAP_WORDS.listReadyBody);
  configureEarnedActions({ hidden: true });
}

// E03, E08 (P19): "AO3 and FanFiction.net allowed" belongs to setup. A reader
// who finished setup long ago sees only the save, and the sheet changes to the
// saved story by itself when it lands (watchForConfirmedStory).
function renderEarnedAccessPending(story) {
  leaveFirstTapSheet();
  setEarnedCopy({
    stateCode: "saving-story",
    ...(earnedSetupAtOpen === true ? { kicker: FIRST_TAP_WORDS.allowedKicker, kickerIcon: "check" } : {}),
    heading: FIRST_TAP_WORDS.savingHeading,
    lead: FIRST_TAP_WORDS.savingBody,
  });
  setEarnedCheck("popup-earned-story", "pass", story.site, "Story page");
  setEarnedCheck("popup-earned-access", "pass", "Allowed", "Site access");
  setEarnedCheck("popup-earned-save", "checking", "Reloading", "Saved to Trace");
  setEarnedResult("checking", "Saving this story.", FIRST_TAP_WORDS.savingBody);
  configureEarnedActions({ label: "Keep reading", action: "close", emphasis: "secondary" });
}

function renderEarnedAskWaiting() {
  configureEarnedActions(firstTapButton.waiting, firstTapButton.notNow);
  setEarnedResult("checking", firstTapSpoken(FIRST_TAP_WORDS.waitingForSafari), "");
}

function renderEarnedPartialAccess() {
  drawEarnedAsk("access-partial", {
    heading: FIRST_TAP_WORDS.partialHeading,
    body: FIRST_TAP_WORDS.partialBody,
    rule: true,
    primary: earnedAllow(),
    secondary: firstTapButton.notNow,
  });
}

function renderEarnedPermissionDeclined(story) {
  setEarnedAskLedger(story, "fail");
  const onRequest = !FIRST_TAP_SAVES_ON_OPEN;
  drawEarnedAsk("access-not-allowed", {
    heading: onRequest ? FIRST_TAP_WORDS.notAllowedOnRequestHeading : FIRST_TAP_WORDS.notAllowedHeading,
    body: onRequest ? FIRST_TAP_WORDS.notAllowedOnRequestBody : FIRST_TAP_WORDS.notAllowedBody,
    primary: firstTapButton.keepReading,
    secondary: { label: FIRST_TAP_WORDS.tryAgain, action: "prepare", emphasis: "tertiary" },
  });
}

function renderEarnedRegistrationFailure() {
  drawEarnedAsk("access-registration-failed", {
    kicker: FIRST_TAP_WORDS.allowedKicker,
    kickerIcon: "check",
    heading: FIRST_TAP_WORDS.registrationFailedHeading,
    body: FIRST_TAP_WORDS.registrationFailedBody,
    primary: { label: FIRST_TAP_WORDS.tryAgain, action: "allow_and_add", emphasis: "primary" },
    result: "failure",
  });
}

function renderEarnedUnsupportedStory() {
  setEarnedCopy({
    stateCode: "no-story",
    glyph: "info",
    heading: "Open a story to finish",
    lead: "Go to any story on AO3 or FanFiction.net, then tap Trace in Safari’s page menu again.",
  });
  setEarnedCheck("popup-earned-story", "fail", "Not found", "Story page");
  setEarnedCheck(
    "popup-earned-access",
    "waiting",
    "Not requested",
    "Site access",
  );
  setEarnedCheck(
    "popup-earned-save",
    "waiting",
    "Not added",
    "Saved to Trace",
  );
  setEarnedResult(
    "failure",
    "This page isn’t a story.",
    "Open a story on AO3 or FanFiction.net.",
  );
  configureEarnedActions({ label: "Close", action: "close", emphasis: "tertiary" });
}

async function deliverFirstStoryConfirmation() {
  try {
    await earnedStorageSet({ traceSavedNoteFirstStoryShownV1: true });
  } catch {
  }
  try {
    const tab = await queryActiveTab();
    if (tab && Number.isInteger(tab.id)) {
      await sendTabMessage(tab.id, { type: "TRACE_SAVED_NOTE_DISMISS" });
    }
  } catch {
  }
}

const SAVED_TITLE_RETRY_DELAYS_MS = Object.freeze([400, 1200, 2500]);
let savedTitleLookup = null;

function stopSavedTitleLookup() {
  if (savedTitleLookup?.timer) clearTimeout(savedTitleLookup.timer);
  savedTitleLookup = null;
}

function lookUpSavedTitle(story, work, alreadyInLibrary, attempt = 0) {
  const delay = SAVED_TITLE_RETRY_DELAYS_MS[attempt];
  if (delay === undefined) return;
  const lookup = { timer: null };
  savedTitleLookup = lookup;
  lookup.timer = setTimeout(() => {
    void readActiveStoryIdentity().then((identity) => {
      if (savedTitleLookup !== lookup || document.body.dataset.tracePopupStateCode !== "story-saved") return;
      if (storyTitle(identity)) renderEarnedSaved(story, work, identity, alreadyInLibrary);
      else lookUpSavedTitle(story, work, alreadyInLibrary, attempt + 1);
    });
  }, delay);
}

function storyTitle(identity) {
  return typeof identity?.title === "string" ? identity.title.trim() : "";
}

function renderEarnedSaved(story, work, identity, alreadyInLibrary = false, confirmationText = null) {
  stopSavedTitleLookup();
  void deliverFirstStoryConfirmation();
  const line = recordLine(work?.entry);
  const confirmation = confirmationText ??
    (alreadyInLibrary ? "Already in your Library" : "Saved to your Library");
  const title = storyTitle(identity);
  const lead = "Trace will update your chapter as you read. Find it in your Library in the Trace app.";
  if (title) {
    setEarnedCopy({
      stateCode: "story-saved",
      kicker: confirmation,
      kickerIcon: alreadyInLibrary ? "" : "check",
      heading: title,
      record: { heading: true, byline: storyByline(identity, story), label: line.label, status: line.key },
      lead,
    });
  } else {
    setEarnedCopy({
      stateCode: "story-saved",
      glyph: "check",
      heading: confirmation,
      record: { byline: storyByline(null, story), label: line.label, status: line.key },
      lead,
    });
    lookUpSavedTitle(story, work, alreadyInLibrary);
  }
  setEarnedCheck("popup-earned-save", "pass", "Saved", "Saved to Trace");
  setEarnedResult("success", `${confirmation}.`, "Trace will update your chapter as you read.");
  configureEarnedActions({ label: "Keep reading", action: "close", emphasis: "secondary" });
}

function renderEarnedDelayed(story) {
  setEarnedCopy({
    stateCode: "still-saving",
    heading: "Still saving…",
    lead: "Keep reading. If it’s not in your Library in a minute, reload this page.",
  });
  setEarnedResult("checking", "Still saving.",
    "Keep reading. If it’s not in your Library in a minute, reload this page.");
  configureEarnedActions(
    { label: "Keep reading", action: "close", emphasis: "secondary" },
    { label: "Check again", action: "check_story", emphasis: "tertiary" },
  );
}

function renderEarnedUnavailable(story) {
  setEarnedCopy({
    stateCode: "story-unavailable",
    heading: "This story isn’t available",
    lead: "It may be deleted or locked. Nothing was saved.",
  });
  setEarnedCheck("popup-earned-story", "fail", "Unavailable", "Story page");
  setEarnedCheck("popup-earned-access", "pass", "Allowed", "Site access");
  setEarnedCheck("popup-earned-save", "waiting", "Not saved", "Saved to Trace");
  setEarnedResult("failure", "This story isn’t available.", "Nothing was saved.");
  configureEarnedActions({ label: "Close", action: "close", emphasis: "tertiary" });
}

function renderEarnedConnectAccount(story) {
  setEarnedCopy({
    stateCode: "finish-setup",
    heading: "Finish setup in the Trace app",
    lead: `Create an account or sign in, then come back to ${story?.kind === "archive" ? "any story" : "this story"}. Trace saves it as you read.`,
  });
  setEarnedResult("failure", "Finish setup in the Trace app.", "");
  configureEarnedActions({ label: "Open Trace", action: "open_connect", emphasis: "primary" });
}

function renderEarnedConnectingAccount() {
  setEarnedCopy({
    stateCode: "connecting-account",
    heading: "Connecting to your account…",
    lead: "Checking the Trace app for your account.",
  });
  setEarnedResult("checking", "Connecting to your account.", "");
  configureEarnedActions({ hidden: true });
}

function renderEarnedAccountUnreachable(story) {
  setEarnedCopy({
    stateCode: "account-unreachable",
    glyph: "alert",
    glyphTone: "warning",
    heading: POPUP_FAILURE.heading,
    lead: `Your Library hasn’t changed. Open Trace and check you’re signed in, then come back to ${story?.kind === "archive" ? "any story" : "this story"}.`,
  });
  setEarnedResult("failure", `${POPUP_FAILURE.heading}.`, "Your Library hasn’t changed.");
  configureEarnedActions(
    { label: "Open Trace", action: "open_connect", emphasis: "primary" },
    { label: "Try again", action: "connect_account", emphasis: "tertiary" },
  );
}

function renderEarnedOtherAccount() {
  setEarnedCopy({
    stateCode: "other-account",
    glyph: "person",
    heading: "Safari was signed in to another account",
    lead: "Trace signed Safari out so your two accounts don’t mix. Open Trace to link Safari to the account you use there. Nothing was saved.",
  });
  setEarnedResult("failure", "Safari was signed in to another account.", "Nothing was saved.");
  configureEarnedActions({ label: "Open Trace", action: "open_connect", emphasis: "primary" });
}

function renderEarnedCheckingLibrary() {
  setEarnedCopy({
    stateCode: "checking",
    heading: "This story",
    record: { heading: true, label: "Checking your Library…", status: "CHECKING", tone: "secondary" },
  });
  const heading = document.getElementById("popup-earned-heading");
  void readActiveStoryIdentity().then((identity) => {
    if (document.body.dataset.tracePopupStateCode !== "checking" || !identity?.title || !heading) return;
    heading.textContent = identity.title;
    const byline = document.getElementById("popup-earned-record-byline");
    if (byline) {
      byline.textContent = storyByline(identity, earnedCurrentPage);
      byline.hidden = !byline.textContent;
    }
  });
  setEarnedResult("checking", "Checking your Library.", "");
  configureEarnedActions({ hidden: true });
}

function renderEarnedLibraryFull(onUnsavedStory) {
  setEarnedCopy({
    stateCode: "library-full",
    glyph: "tray",
    heading: "Your Library is full",
    lead: onUnsavedStory
      ? `${libraryFullLead(popupModel.libraryLimit)} This story wasn’t added.`
      : libraryFullLead(popupModel.libraryLimit),
  });
  setEarnedResult("failure", "Your Library is full.", onUnsavedStory ? "This story wasn’t added." : "");
  configureEarnedActions(
    { label: "See Trace Unlimited", action: "open_upgrade", emphasis: "primary" },
    { label: "Open Library", action: "open_app", emphasis: "tertiary" },
  );
}

const APP_ACCOUNT_RETRY_DELAYS_MS = Object.freeze([1000, 2000, 4000]);
const APP_ACCOUNT_RECHECK_MS = 1200;
const APP_ACCOUNT_WAIT_LIMIT_MS = 10000;

function appAccountAnswer(snapshot) {
  const state = snapshot?.state;
  const reason = snapshot?.reason || "none";
  if (state === "connected") return "connected";
  if (state === "initializing" || state === "connecting" || state === "verifying") return "pending";
  if (state === "signed_out") return reason === "credential_absent" ? "none" : "unknown";
  if (state === "reconnect_required") {
    if (reason === "identity_conflict") return "other_account";
    if (reason === "credential_absent" || reason === "credential_rejected") return "refused";
  }
  return state ? "other" : "unknown";
}

let accountWait = null;

function accountWaitSettled(wait) {
  return wait.view === "none" || wait.view === "unreachable" || wait.view === "other_account";
}

function clearAccountWaitTimers(wait) {
  if (wait.timer !== null) clearTimeout(wait.timer);
  if (wait.limit !== null) clearTimeout(wait.limit);
  wait.timer = null;
  wait.limit = null;
}

function endAccountWait() {
  if (accountWait) clearAccountWaitTimers(accountWait);
  accountWait = null;
}

function showAccountWaitView(wait, view) {
  wait.view = view;
  if (wait.generalView && !showAppLinkView()) return;
  if (view === "connecting") renderEarnedConnectingAccount();
  else if (view === "none") renderEarnedConnectAccount(wait.story);
  else if (view === "other_account") renderEarnedOtherAccount();
  else renderEarnedAccountUnreachable(wait.story);
}

function settleAccountWait(wait, view) {
  clearAccountWaitTimers(wait);
  showAccountWaitView(wait, view);
}

function armAccountWaitLimit(wait) {
  if (wait.limit !== null) clearTimeout(wait.limit);
  wait.limit = setTimeout(() => {
    wait.limit = null;
    if (accountWait !== wait) return;
    if (!accountWaitSettled(wait)) settleAccountWait(wait, "unreachable");
  }, APP_ACCOUNT_WAIT_LIMIT_MS);
}

function waitForAppAccount(story, { connected, other = null, generalView = false, settled = null }, firstReply) {
  if (accountWait) return;
  const wait = {
    story, connected, other, generalView,
    attempt: 0, timer: null, limit: null, asking: false, recheckedNone: false, view: null,
  };
  accountWait = wait;
  if (settled) {
    settleAccountWait(wait, settled);
    return;
  }
  armAccountWaitLimit(wait);
  if (firstReply !== undefined) takeAccountAnswer(wait, firstReply);
  else askForAppAccount(wait);
}

function askForAppAccount(wait, { again = false } = {}) {
  if (accountWait !== wait || (wait.asking && !again)) return;
  if (wait.timer !== null) clearTimeout(wait.timer);
  wait.timer = null;
  wait.asking = true;
  wait.reads = (wait.reads ?? 0) + 1;
  const read = wait.reads;
  const sequence = nextSessionSequence();
  sendKernelRuntimeMessage({ type: "TRACE_SESSION_GET_SNAPSHOT" }, (response) => {
    if (accountWait !== wait) return;
    const latest = read === wait.reads;
    if (!latest && ["unknown", "pending"].includes(appAccountAnswer(response?.snapshot))) return;
    wait.asking = false;
    sessionReplyTaken(sequence, response);
    takeAccountAnswer(wait, response);
  });
}

function takeAccountAnswer(wait, response) {
  const answer = appAccountAnswer(response?.snapshot);
  if (answer === "connected") {
    endAccountWait();
    wait.connected(response);
    return;
  }
  if (answer === "other" && wait.other) {
    endAccountWait();
    wait.other(response);
    return;
  }
  if (answer === "unknown" || answer === "pending") {
    if (accountWaitSettled(wait)) return;
    const delay = APP_ACCOUNT_RETRY_DELAYS_MS[wait.attempt];
    if (delay === undefined) {
      settleAccountWait(wait, "unreachable");
      return;
    }
    wait.attempt += 1;
    showAccountWaitView(wait, "connecting");
    wait.timer = setTimeout(() => askForAppAccount(wait), delay);
    return;
  }
  if (answer === "none") {
    settleAccountWait(wait, "none");
    if (!wait.recheckedNone) {
      wait.recheckedNone = true;
      wait.timer = setTimeout(() => askForAppAccount(wait), APP_ACCOUNT_RECHECK_MS);
    }
    return;
  }
  settleAccountWait(wait, answer === "other_account" ? "other_account" : "unreachable");
}

function accountMayHaveConnected() {
  if (accountWait && !accountWait.asking && !accountWaitSettled(accountWait) && accountWait.attempt > 0) accountWait.attempt -= 1;
  if (accountWait) askForAppAccount(accountWait);
}

const ACCOUNT_RESOLUTION_LIMIT = 2;
let accountResolutions = 0;

function resolveAccountForStory(story, onConnected) {
  stopStoryConfirmation();
  if (accountWait) return;
  const general = kernelPopupInitialized;
  const handlers = general
    ? { connected: kernelAccountConnected, other: kernelAccountOther, generalView: true }
    : { connected: onConnected };
  accountResolutions += 1;
  if (accountResolutions > ACCOUNT_RESOLUTION_LIMIT) {
    waitForAppAccount(story, { ...handlers, settled: "unreachable" });
    return;
  }
  if (general) {
    kernelSnapshotProviderAttempt = 0;
    requestKernelSnapshot();
    return;
  }
  waitForAppAccount(story, handlers);
}

function retryAppAccount() {
  accountResolutions = 0;
  const wait = accountWait;
  if (!wait) {
    renderEarnedConnectingAccount();
    kernelSnapshotProviderAttempt = 0;
    requestKernelSnapshot();
    return;
  }
  clearAccountWaitTimers(wait);
  wait.attempt = 0;
  wait.recheckedNone = false;
  showAccountWaitView(wait, "connecting");
  armAccountWaitLimit(wait);
  askForAppAccount(wait, { again: true });
}

let storyConfirmation = null;

function stopStoryConfirmation() {
  if (storyConfirmation?.timer) clearTimeout(storyConfirmation.timer);
  storyConfirmation = null;
}

async function checkConfirmedStory() {
  const watch = storyConfirmation;
  if (!watch) return;
  const state = await new Promise((resolve) =>
    sendKernelRuntimeMessage({ type: "TRACE_POPUP_GET_STATE" }, resolve),
  );
  if (storyConfirmation !== watch) return;
  if (!state || state.ok !== true) return;
  if (state.authState?.state && state.authState.state !== "connected" && state.authState.state !== "connecting" && state.authState.state !== "verifying") {
    watch.render.connect();
    return;
  }
  if (state.activeWork && state.activeWork.status === "saved") {
    const identity = watch.identity?.title ? watch.identity : await readActiveStoryIdentity();
    if (storyConfirmation !== watch) return;
    stopStoryConfirmation();
    void recordEarnedEvent("story_confirmed_in_popup");
    watch.render.saved(state.activeWork, identity, watch.firstCheck);
    return;
  }
  if (state.activeStoryUnavailable === true) {
    stopStoryConfirmation();
    watch.render.unavailable();
    return;
  }
  watch.firstCheck = false;
}

function watchForConfirmedStory(story, render, { firstCheck = true } = {}) {
  stopStoryConfirmation();
  storyConfirmation = { story, render, identity: null, timer: null, firstCheck };
  const watch = storyConfirmation;
  void readActiveStoryIdentity().then((identity) => {
    if (storyConfirmation === watch) watch.identity = identity;
  });
  watch.timer = setTimeout(() => {
    if (storyConfirmation !== watch) return;
    void checkConfirmedStory().then(() => {
      if (storyConfirmation !== watch) return;
      void recordEarnedEvent("story_confirmation_delayed");
      render.delayed();
    });
  }, STORY_CONFIRMATION_PATIENCE_MS);
  void checkConfirmedStory();
}

function earnedStoryRender(story) {
  return {
    saved: (work, identity, already) => renderEarnedSaved(story, work, identity, already),
    delayed: () => renderEarnedDelayed(story),
    unavailable: () => renderEarnedUnavailable(story),
    connect: () => resolveAccountForStory(story, () => {
      renderEarnedAccessPending(story);
      watchForConfirmedStory(story, earnedStoryRender(story), { firstCheck: false });
    }),
  };
}

function earnedRunVerified(onboarding, readiness) {
  const lastArchiveSeenAt = readiness?.lastArchiveSeenAt;
  if (typeof lastArchiveSeenAt !== "number" || lastArchiveSeenAt <= 0) {
    return false;
  }

  return !onboarding.grantAt || lastArchiveSeenAt > onboarding.grantAt;
}

async function reconcileEarnedRegistration() {
  return extensionPromiseCall(ext.runtime, "sendMessage", [
    { type: "TRACE_EARNED_PERMISSION_RECONCILE" },
  ]);
}

function earnedWorkKey(rawUrl) {
  try {
    const url = new URL(rawUrl);
    const ao3 = url.pathname.match(/\/works\/(\d+)/);
    if (ao3 && !/fanfiction\.net$/i.test(url.hostname)) return `ao3:${ao3[1]}`;
    const ffn = url.pathname.match(/\/s\/(\d+)/);
    if (ffn && /fanfiction\.net$/i.test(url.hostname)) return `ffn:${ffn[1]}`;
  } catch {
  }
  return null;
}

async function readKnownInLibrary(rawUrl) {
  const workKey = earnedWorkKey(rawUrl);
  if (!workKey) return false;
  try {
    const stored = await earnedStorageGet(["libraryOverlayCache"]);
    const entry = stored?.libraryOverlayCache?.entries?.[workKey];
    return Boolean(entry && typeof entry.entryId === "string" && entry.entryId);
  } catch {
    return false;
  }
}

const FIRST_TAP_SHEET = EARNED_PERMISSION_ONBOARDING?.registrationMode === "dynamic";
const FIRST_TAP_SAVES_ON_OPEN = FIRST_TAP_SHEET && EARNED_PERMISSION_ONBOARDING?.firstTapSave === true;
const FIRST_TAP_POPUP_PORT = "trace-first-tap-popup-v1";
const SETUP_STEP_MESSAGE = "TRACE_SETUP_STEP";
let setupSheetOpenedSent = false;
let firstTapPort = null;
let firstTapStory = null;
let firstTapTab = null;
let firstTapPatience = null;
let firstTapBusy = null;
let firstTapLooks = 0;
let firstTapSaveDelivery = null;
const FIRST_TAP_SAVE_ANSWER_MS = 4_000;
const FIRST_TAP_BUSY_LIMIT_MS = 30_000;
const FIRST_TAP_PIN_SHARE = 0.6;
const FIRST_TAP_SCROLL_FOOT = 8;
const FIRST_TAP_UNPINNED_GAP = 16;
let firstTapButtonGap = 0;
let firstTapSetAside = false;
let firstTapLastView = null;
let firstTapAccess = null;
let firstTapAsk = null;
let firstTapAccessWatched = false;
const FIRST_TAP_ASK_REREAD_MS = 2_000;
const FIRST_TAP_YES_LOOKS_MS = Object.freeze([1_000, 2_000, 4_000]);
let firstTapAccessHeard = 0;
let firstTapOrder = 0;
let firstTapAccessTaken = 0;
const firstTapPassingLooks = new Set();
let firstTapAccessChecking = 0;
const FIRST_TAP_ACCESS_CHECKING_MS = 12_000;
let firstTapAnswerWait = null;
const FIRST_TAP_ASK_DEADLINE_MS = 60_000;
let firstTapSavedDrawn = false;
let earnedAllowedBeforeUpdate = false;
let firstTapDrawn = null;
let firstTapConfirmationDelivered = false;

const FIRST_TAP_WORDS = Object.freeze({
  storyStandIn: "This story",
  connecting: "Connecting to your account…",
  accountMissingHeading: "Open the Trace app first",
  accountMissingBody: "Safari doesn’t have your Trace sign-in yet. Open the Trace app, then come back and tap Trace again.",
  accountUnreachableHeading: POPUP_FAILURE.heading,
  accountUnreachableBody: POPUP_FAILURE.loadBody,
  reconnectHeading: "Sign in again in the Trace app",
  reconnectBody: "Your Trace sign-in in Safari has expired. Open the Trace app, then come back and tap Trace again.",
  saveThisStory: "Save this story",
  // E07 (P11): the Settings switch "Save as you read" both saves stories you open and
  // moves your chapter. Every sheet names it the same way.
  automaticSavingOffHeading: "Save as you read is off",
  turnAutomaticSavingOn: "Turn Save as you read on",
  saving: "Saving to your Library…",
  stillConfirmingHeading: "Still confirming your story",
  stillConfirmingBody: "Trace hasn’t heard back yet. It may already be saved.",
  savedKicker: "Saved to your Library",
  alreadyKicker: "Already in your Library",
  inLibraryKicker: "In your Library",
  askHeading: "Let Trace save stories automatically",
  askBody: "Tap Allow below, then <b>Always Allow</b>. Safari needs your permission before Trace can save as you read.",
  askBodySpoken: "Tap Allow below, then Always Allow. Safari needs your permission before Trace can save as you read.",
  rule: "Tap <b>Always Allow</b>, not the blue <b>Allow for One Day</b>.",
  ruleEveryButtonBlue: "Tap <b>Always Allow</b>, not <b>Allow for One Day</b>.",
  ruleSpoken: "Tap Always Allow, not Allow for One Day.",
  allow: "Allow AO3 and FanFiction.net",
  notNow: "Not now",
  waitingForSafari: "Waiting for Safari…",
  keepReading: "Keep reading",
  tryAgain: "Try again",
  checkAgain: "Check again",
  checking: "Checking…",
  close: "Close",
  unconfirmedHeading: "Trace couldn’t confirm this save",
  unconfirmedBody: "It may have saved anyway. Check again to find out.",
  stillUnknownHeading: "Trace still couldn’t check",
  stillUnknownBody: "Look for it in your Library in the Trace app, or check again later.",
  unavailableHeading: "This story isn’t available",
  unavailableBody: "It may be deleted or locked, so Trace can’t read it.",
  notSentHeading: POPUP_FAILURE.heading,
  notSentBody: POPUP_FAILURE.saveBody,
  notInLibraryHeading: "This story isn’t in your Library",
  notInLibraryBody: "Trace checked and didn’t find it.",
  refusedHeading: POPUP_FAILURE.heading,
  refusedBody: POPUP_FAILURE.saveBody,
  allowedKicker: "AO3 and FanFiction.net allowed",
  allowedHeading: "Trace now saves as you read",
  allowedBody: "Any story you open on AO3 or FanFiction.net is saved, with the chapter you’re on. Find them in the Trace app.",
  allowedOffHeading: "Save as you read is off",
  allowedOffBody: "Right now Trace only saves a story when you tap Save this story.",
  registrationFailedHeading: "Automatic saving didn’t start",
  registrationFailedBody: "Safari said yes, but Trace couldn’t start saving. Try again.",
  notAllowedHeading: "Trace will save when you tap it",
  notAllowedBody: "To save another story, open Trace from the Page Menu on it. You can let it save by itself any time.",
  notAllowedOnRequestHeading: "Trace saves when you ask",
  notAllowedOnRequestBody: "To save another story, open Trace from the Page Menu on it and tap Save this story.",
  listAskHeading: "Let Trace save stories as you read",
  listAskBody: "This page isn’t a story. Allow AO3 and FanFiction.net, then open any story and Trace saves it.",
  listReadyHeading: "Open a story to save it",
  listReadyBody: "Trace saves any story you open on AO3 or FanFiction.net.",
  partialHeading: "Safari didn’t allow every page",
  partialBody: "Tap Allow again and choose Always Allow, so Trace can save on every AO3 and FanFiction.net page.",
  againKicker: "Safari needs your OK again",
  againHeading: "Let Trace save by itself again",
  againBody: "After the update, Safari asks once more. It lists AO3 and FanFiction.net’s 5 addresses.",
  notKnownHeading: "Trace couldn’t tell what you chose",
  notKnownBody: "You may have allowed AO3 and FanFiction.net already. Tap Check again, or Allow to ask again.",
  openTrace: "Open Trace",
  letTraceSaveByItself: "Let Trace save by itself…",
  savingHeading: "Saving this story…",
  savingBody: "Keep reading. The Trace label under the title changes once it’s saved.",
});

function firstTapSend(command, detail = {}) {
  if (!firstTapPort) return false;
  try {
    const order = firstTapOrder + 1;
    firstTapPort.postMessage({ command, ...firstTapTab, ...detail, order });
    firstTapOrder = order;
    if (command === "access_waiting") firstTapPassingLooks.add(order);
    return true;
  } catch {
    firstTapPort = null;
    return false;
  }
}

function firstTapTabIsPrivate(tab) {
  const said = [tab?.incognito, ext.extension?.inIncognitoContext].filter(
    (value) => typeof value === "boolean",
  );
  return said.length === 0 ? null : said.includes(true);
}

function setFirstTapState(name) {
  document.body.dataset.traceFirstTapState = name;
}

function firstTapSpoken(words) {
  const said = String(words || "").replace(/…$/, "").trim();
  return !said || /[.!?]$/.test(said) ? said : `${said}.`;
}

function safariQuestionButtonsAreAllBlue() {
  const agent = navigator.userAgent || "";
  const safari = agent.match(/\bVersion\/(\d+)/);
  if (safari) return Number(safari[1]) < 26;
  const system = agent.match(/\bOS (\d+)_/);
  return Boolean(system) && Number(system[1]) < 18;
}

function setSpokenAlternative(element, spoken) {
  if (!element || !spoken) return;
  const shown = document.createElement("span");
  shown.setAttribute("aria-hidden", "true");
  shown.append(...element.childNodes);
  const said = document.createElement("span");
  said.className = "popup-earned-internal";
  said.textContent = spoken;
  element.replaceChildren(shown, said);
}

function firstTapTextBox(name) {
  const box = document.createElement("div");
  box.id = `popup-earned-${name}`;
  box.className = `popup-earned-${name}`;
  const heading = document.createElement("h2");
  heading.id = `popup-earned-${name}-heading`;
  heading.className = `popup-earned-${name}-heading`;
  const body = document.createElement("p");
  body.id = `popup-earned-${name}-body`;
  body.className = `popup-earned-${name}-body`;
  box.append(heading, body);
  return box;
}

function firstTapAskBox(create) {
  let box = document.getElementById("popup-earned-ask");
  if (box || !create) return box;
  const before = document.getElementById("popup-earned-note") || earnedLeadRow();
  if (!before) return null;
  box = firstTapTextBox("ask");
  box.firstElementChild.tabIndex = -1;
  before.after(box);
  return box;
}

function firstTapNoteBox(create) {
  let box = document.getElementById("popup-earned-note");
  if (box || !create) return box;
  const lead = earnedLeadRow();
  if (!lead) return null;
  box = firstTapTextBox("note");
  const action = document.createElement("button");
  action.id = "popup-earned-note-action";
  action.type = "button";
  action.addEventListener("click", () => runEarnedAction(action));
  box.append(action);
  lead.after(box);
  return box;
}

function firstTapScrollActions(scroll, create) {
  let holder = document.getElementById("popup-earned-scroll-actions");
  if (holder || !create || !scroll) return holder;
  holder = document.createElement("div");
  holder.id = "popup-earned-scroll-actions";
  holder.className = "popup-earned-actions";
  scroll.append(holder);
  return holder;
}

function moveKeepingFocus(element, parent) {
  if (!element || !parent || element.parentNode === parent) return;
  const focused = document.activeElement === element;
  parent.append(element);
  if (focused) element.focus({ preventScroll: true });
}

function returnFirstTapSecondary() {
  const pin = document.getElementById("popup-earned-pin");
  moveKeepingFocus(document.getElementById("popup-earned-secondary"), pin?.querySelector(".popup-earned-actions"));
  const holder = document.getElementById("popup-earned-scroll-actions");
  if (holder) holder.hidden = true;
}

function placeFirstTapSecondary(scroll, pin, textAx) {
  const primary = document.getElementById("popup-earned-primary");
  const secondary = document.getElementById("popup-earned-secondary");
  const home = pin.querySelector(".popup-earned-actions");
  if (!scroll || !primary || !secondary || !home) return false;
  const away = secondary.parentNode !== home;
  const shown = (element) => !element.hidden && !element.closest("[hidden]");
  let short = false;
  if (!textAx && !pin.hidden && !primary.hidden) {
    const second = shown(secondary) ? secondary.offsetHeight : 0;
    if (!away && second > 0) {
      firstTapButtonGap = Math.max(0, secondary.offsetTop - (primary.offsetTop + primary.offsetHeight));
    }
    const between = second > 0 ? firstTapButtonGap : 0;
    const pinned = pin.offsetHeight - (away ? 0 : second + between);
    const together = pinned + between + second;
    const content = [...scroll.children].filter((child) => child.id !== "popup-earned-scroll-actions" && shown(child)).at(-1);
    const contentHeight = content ? content.offsetTop + content.offsetHeight - scroll.offsetTop : 0;
    const ordinary = contentHeight + FIRST_TAP_SCROLL_FOOT +
      (together > window.innerHeight * 0.3 ? FIRST_TAP_UNPINNED_GAP : 0) + together;
    short = ordinary > window.innerHeight + 1 && pinned <= window.innerHeight * FIRST_TAP_PIN_SHARE;
  }
  if (!short) {
    if (away) returnFirstTapSecondary();
    return false;
  }
  const holder = firstTapScrollActions(scroll, true);
  if (secondary.hidden) {
    if (holder) holder.hidden = true;
    return true;
  }
  if (holder) {
    holder.hidden = false;
    moveKeepingFocus(secondary, holder);
  }
  return true;
}

const FIRST_TAP_MOTIONS = Object.freeze(["popup-first-tap-fade", "popup-first-tap-rise"]);

function clearFirstTapMotion() {
  for (const element of document.querySelectorAll(FIRST_TAP_MOTIONS.map((name) => `.${name}`).join(","))) {
    element.classList.remove(...FIRST_TAP_MOTIONS);
  }
}

function playFirstTapMotion(motion, elements) {
  for (const element of elements) {
    if (!element) continue;
    void element.offsetWidth;
    element.classList.add(motion);
  }
}

function firstTapRecord(view) {
  const identity = view?.story ? { ok: true, ...view.story } : null;
  const title = storyTitle(identity) || FIRST_TAP_WORDS.storyStandIn;
  const author = typeof identity?.author === "string" ? identity.author.trim() : "";
  const site = storyByline(null, { site: identity?.site || firstTapStory?.site || "" });
  const byline = author ? `${author} · ${site}` : site;
  const record = {
    title,
    byline,
    spokenByline: site ? (author ? `by ${author}, on ${site}.` : `on ${site}.`) : "",
    spokenName: [title, author ? `by ${author}` : "", site ? `on ${site}` : ""].filter(Boolean).join(", "),
  };
  if (view?.state !== "confirmed") return record;
  const line = recordLine(view.entry);
  const status = RECORD_STATUS_LABELS[line.key];
  return {
    ...record,
    label: line.label,
    status: line.key,
    spokenLabel: line.place ? `${status}. ${line.place}.` : `${status}.`,
  };
}

function firstTapSaveKicker(view) {
  if (view?.state !== "confirmed") return {};
  if (view.provenance === "saved_now") return { kicker: FIRST_TAP_WORDS.savedKicker, kickerIcon: "check" };
  if (view.provenance === "already") return { kicker: FIRST_TAP_WORDS.alreadyKicker };
  return { kicker: FIRST_TAP_WORDS.inLibraryKicker, kickerIcon: "check" };
}

function drawFirstTapSheet(name, {
  kicker = "",
  kickerIcon = "",
  heading,
  glyph = "",
  glyphTone = "",
  body = "",
  bodyMarkup = "",
  prompt = false,
  record = null,
  recordAfterBody = false,
  recordAfterKicker = false,
  note = null,
  ask = null,
  rule = false,
  primary = { hidden: true },
  secondary = null,
  result = "checking",
  announce = null,
  motion = "",
}) {
  const drawn = `${name}${ask ? "+ask" : ""}`;
  const changed = firstTapDrawn !== drawn;
  firstTapDrawn = drawn;
  setFirstTapState(name);
  setEarnedCopy({
    stateCode: `first-tap-${name}`,
    kicker,
    kickerIcon,
    glyph,
    glyphTone,
    heading,
    lead: body,
    leadMarkup: bodyMarkup,
    record,
    ruleMarkup: rule
      ? (safariQuestionButtonsAreAllBlue() ? FIRST_TAP_WORDS.ruleEveryButtonBlue : FIRST_TAP_WORDS.rule)
      : "",
  });
  placeEarnedRecord(recordAfterBody, recordAfterKicker);
  if (record) {
    setSpokenAlternative(document.getElementById("popup-earned-record-byline"), record.spokenByline);
    setSpokenAlternative(document.getElementById("popup-earned-record-label"), record.spokenLabel);
  }
  const noteBox = firstTapNoteBox(Boolean(note));
  if (noteBox) {
    noteBox.hidden = !note;
    document.getElementById("popup-earned-note-heading").textContent = note?.heading || "";
    document.getElementById("popup-earned-note-body").textContent = note?.body || "";
    setEarnedAction(document.getElementById("popup-earned-note-action"), note?.action || { hidden: true });
  }
  const askBox = firstTapAskBox(Boolean(ask));
  if (askBox) {
    askBox.hidden = !ask;
    document.getElementById("popup-earned-ask-heading").textContent = ask?.heading || "";
    const askBody = document.getElementById("popup-earned-ask-body");
    setEarnedEmphasizedCopy(askBody, ask?.body || "");
    if (ask) {
      showSafariPrompt(askBody);
      document.getElementById("popup-earned-primary")?.setAttribute("aria-describedby", "popup-earned-ask-body");
    }
  }
  if (prompt) {
    showSafariPrompt(document.getElementById("popup-earned-lead"));
    document.getElementById("popup-earned-primary")?.setAttribute("aria-describedby", "popup-earned-lead");
  }
  const ruleEl = document.getElementById("popup-earned-rule");
  const primaryButton = document.getElementById("popup-earned-primary");
  if (rule) {
    setSpokenAlternative(ruleEl, FIRST_TAP_WORDS.ruleSpoken);
    primaryButton?.setAttribute("aria-describedby", "popup-earned-rule");
  }
  setEarnedResult(result, announce ?? [heading, body].map(firstTapSpoken).filter(Boolean).join(" "), "");
  configureEarnedActions(primary, secondary);
  showFirstTapBusy();
  if (!changed) return;
  clearFirstTapMotion();
  const section = document.getElementById("popup-earned-permission");
  const pin = document.getElementById("popup-earned-pin");
  if (motion === "settled") {
    playFirstTapMotion("popup-first-tap-fade", [section?.querySelector(".popup-earned-scroll"), pin]);
  }
}

function leaveFirstTapSheet() {
  firstTapDrawn = null;
  endFirstTapBusy();
  clearFirstTapMotion();
  resetEarnedSheetExtras();
  returnFirstTapSecondary();
  delete document.body.dataset.traceFirstTapState;
}

function holdFirstTapButton(button, work, label = "", resend = null) {
  if (firstTapBusy || !button) return;
  firstTapLooks += 1;
  const busy = {
    look: firstTapLooks, timer: null, resendTimer: null, button: button.id, action: button.dataset.earnedAction, label,
  };
  firstTapBusy = busy;
  busy.timer = setTimeout(() => {
    busy.timer = null;
    if (firstTapBusy === busy && !firstTapSetAside) redrawFirstTapAloud();
  }, FIRST_TAP_BUSY_LIMIT_MS);
  if (resend) {
    busy.resendTimer = setTimeout(() => {
      busy.resendTimer = null;
      if (firstTapBusy === busy && !firstTapSetAside) resend(busy.look);
    }, FIRST_TAP_SAVE_ANSWER_MS);
  }
  showFirstTapBusy();
  if (label) setEarnedResult("checking", firstTapSpoken(label), "");
  work(busy.look);
}

function showFirstTapBusy() {
  const busy = firstTapBusy;
  const button = busy ? document.getElementById(busy.button) : null;
  if (!button || button.hidden || button.dataset.earnedAction !== busy.action) return;
  setEarnedAction(button, {
    label: busy.label || button.textContent, action: "", disabled: true, emphasis: button.dataset.emphasis,
  });
}

function endFirstTapBusy() {
  const busy = firstTapBusy;
  if (!busy) return false;
  if (busy.timer !== null) clearTimeout(busy.timer);
  if (busy.resendTimer) clearTimeout(busy.resendTimer);
  firstTapBusy = null;
  return true;
}

function redrawFirstTapAloud() {
  endFirstTapBusy();
  lastEarnedAnnouncement = "";
  drawFirstTap();
}

function firstTapLook(command, look) {
  if (!firstTapPort && firstTapStory && firstTapTab) {
    endFirstTapBusy();
    startFirstTap(firstTapStory, firstTapTab);
    return;
  }
  firstTapSend(command, { look });
}

function resendFirstTapLook(command, look) {
  if (!firstTapStory || !firstTapTab) return;
  dropFirstTapPort();
  if (!connectFirstTapPort()) return;
  if (command !== "open") firstTapSend("open");
  firstTapSend(command, { look });
}

function focusFirstTapAsk() {
  const ask = document.getElementById("popup-earned-ask");
  const heading = ask && !ask.hidden
    ? document.getElementById("popup-earned-ask-heading")
    : document.getElementById("popup-earned-heading");
  heading?.focus();
}

// E01, E14 (P18): after a reader says Don't Allow, a manual save confirms the
// save and offers the ask as a quiet text button. The full ask comes back after
// 5 more manual saves or 14 days, then the quiet period starts over.
const SITE_ACCESS_DECLINED_KEY = "traceSiteAccessDeclinedV1";
const SITE_ACCESS_ASK_AGAIN_SAVES = 5;
const SITE_ACCESS_ASK_AGAIN_MS = 14 * 24 * 60 * 60 * 1000;
let siteAccessDecline = null;
let siteAccessDeclineAnswer = null;
let siteAccessSavesCounted = new Set();
let firstTapFullAskWanted = false;

function normalizedSiteAccessDecline(value) {
  if (!value || typeof value !== "object" || !Number.isFinite(value.at) || value.at <= 0) return null;
  return { at: value.at, saves: Number.isSafeInteger(value.saves) && value.saves > 0 ? value.saves : 0 };
}

async function readSiteAccessDecline() {
  try {
    siteAccessDecline = normalizedSiteAccessDecline((await earnedStorageGet([SITE_ACCESS_DECLINED_KEY]))?.[SITE_ACCESS_DECLINED_KEY]);
  } catch {
    siteAccessDecline = null;
  }
  return siteAccessDecline;
}

function writeSiteAccessDecline(value) {
  siteAccessDecline = value;
  try {
    void Promise.resolve(earnedStorageSet({ [SITE_ACCESS_DECLINED_KEY]: value })).catch(() => {});
  } catch {
  }
}

function recordSiteAccessDecline(now = Date.now()) {
  writeSiteAccessDecline({ at: now, saves: 0 });
}

function forgetSiteAccessDecline() {
  if (siteAccessDecline !== null) writeSiteAccessDecline(null);
}

function siteAccessAskIsQuiet(now = Date.now()) {
  const decline = siteAccessDecline;
  return Boolean(decline) && decline.saves < SITE_ACCESS_ASK_AGAIN_SAVES && now - decline.at < SITE_ACCESS_ASK_AGAIN_MS;
}

function countManualSaveAfterDecline(view) {
  if (!siteAccessDecline || view?.provenance !== "saved_now") return;
  const key = view.workKey || "";
  if (siteAccessSavesCounted.has(key)) return;
  siteAccessSavesCounted.add(key);
  writeSiteAccessDecline({ ...siteAccessDecline, saves: siteAccessDecline.saves + 1 });
}

const firstTapButton = Object.freeze({
  keepReading: Object.freeze({ label: FIRST_TAP_WORDS.keepReading, action: "close", emphasis: "secondary" }),
  notNow: Object.freeze({ label: FIRST_TAP_WORDS.notNow, action: "close", emphasis: "tertiary" }),
  allow: Object.freeze({ label: FIRST_TAP_WORDS.allow, action: "first_tap_allow", emphasis: "primary" }),
  waiting: Object.freeze({ label: FIRST_TAP_WORDS.waitingForSafari, action: "", disabled: true, emphasis: "secondary" }),
  openTrace: Object.freeze({ label: FIRST_TAP_WORDS.openTrace, action: "open_connect", emphasis: "primary" }),
});

function drawFirstTapConfirmed(view, { waiting = false } = {}) {
  const name = view.provenance === "saved_now" ? "saved"
    : view.provenance === "already" ? "already-in-library" : "in-library";
  const confirmation = firstTapSaveKicker(view);
  const arriving = !firstTapSavedDrawn && !waiting;
  firstTapSavedDrawn = true;
  if (!firstTapConfirmationDelivered) {
    firstTapConfirmationDelivered = true;
    void deliverFirstStoryConfirmation();
  }
  setEarnedCheck("popup-earned-save", "pass", "Saved", "Saved to Trace");
  countManualSaveAfterDecline(view);
  if (!waiting && !firstTapFullAskWanted && siteAccessDecline) {
    if (siteAccessAskIsQuiet()) {
      drawFirstTapSavedQuietly(name, view, confirmation, arriving);
      return;
    }
    // The quiet period is over: show the ask in this sheet, then start it again.
    firstTapFullAskWanted = true;
    recordSiteAccessDecline();
  }
  if (earnedAllowedBeforeUpdate) {
    drawFirstTapSheet(waiting ? "access-waiting" : `${name}-again`, {
      kicker: FIRST_TAP_WORDS.againKicker,
      kickerIcon: "alert",
      record: firstTapRecord(view),
      recordAfterKicker: true,
      heading: FIRST_TAP_WORDS.againHeading,
      body: FIRST_TAP_WORDS.againBody,
      rule: true,
      primary: waiting ? firstTapButton.waiting : firstTapButton.allow,
      secondary: firstTapButton.notNow,
      result: "success",
      announce: waiting
        ? firstTapSpoken(FIRST_TAP_WORDS.waitingForSafari)
        : [FIRST_TAP_WORDS.againKicker, FIRST_TAP_WORDS.againHeading, FIRST_TAP_WORDS.againBody].map(firstTapSpoken).join(" "),
      motion: arriving ? "settled" : "",
    });
    return;
  }
  drawFirstTapSheet(waiting ? "access-waiting" : name, {
    ...confirmation,
    heading: FIRST_TAP_WORDS.askHeading,
    bodyMarkup: FIRST_TAP_WORDS.askBody,
    prompt: true,
    primary: waiting ? firstTapButton.waiting : firstTapButton.allow,
    secondary: firstTapButton.notNow,
    result: "success",
    announce: waiting
      ? firstTapSpoken(FIRST_TAP_WORDS.waitingForSafari)
      : `${firstTapSpoken(confirmation.kicker)} ${firstTapSpoken(FIRST_TAP_WORDS.askHeading)} ${FIRST_TAP_WORDS.askBodySpoken}`,
    motion: arriving ? "settled" : "",
  });
}

function drawFirstTapSavedQuietly(name, view, confirmation, arriving) {
  const record = firstTapRecord(view);
  drawFirstTapSheet(`${name}-quiet`, {
    ...confirmation,
    heading: record.title,
    record: { ...record, title: "", heading: true },
    primary: { label: FIRST_TAP_WORDS.keepReading, action: "close", emphasis: "primary" },
    secondary: { label: FIRST_TAP_WORDS.letTraceSaveByItself, action: "first_tap_show_full_ask", emphasis: "tertiary" },
    result: "success",
    announce: [confirmation.kicker, record.spokenName, record.spokenLabel].map(firstTapSpoken).filter(Boolean).join(" "),
    motion: arriving ? "settled" : "",
  });
}

function renderFirstTapAccess(access, view) {
  const confirmation = firstTapSaveKicker(view);
  const allowedKicker = { kicker: FIRST_TAP_WORDS.allowedKicker, kickerIcon: "check" };
  const savedRecord = view?.state === "confirmed" ? firstTapRecord(view) : null;
  switch (access.state) {
    case "waiting":
      if (view?.state === "confirmed" || view?.state === "saving") {
        renderFirstTapView(view, { waiting: true });
        return;
      }
      setFirstTapState("access-waiting");
      configureEarnedActions(firstTapButton.waiting, firstTapButton.notNow);
      setEarnedResult("checking", firstTapSpoken(FIRST_TAP_WORDS.waitingForSafari), "");
      return;
    case "allowed":
      forgetSiteAccessDecline();
      if (access.account === "connected" && access.automaticSaving === "on") {
        drawFirstTapSheet("access-allowed", {
          ...allowedKicker,
          heading: FIRST_TAP_WORDS.allowedHeading,
          body: FIRST_TAP_WORDS.allowedBody,
          record: savedRecord,
          recordAfterBody: true,
          primary: firstTapButton.keepReading,
          result: "success",
          announce: [FIRST_TAP_WORDS.allowedKicker, FIRST_TAP_WORDS.allowedHeading, FIRST_TAP_WORDS.allowedBody]
            .map(firstTapSpoken).join(" "),
          motion: "settled",
        });
      } else if (access.account === "missing" || access.account === "reconnect_required") {
        const missing = access.account === "missing";
        const heading = missing ? FIRST_TAP_WORDS.accountMissingHeading : FIRST_TAP_WORDS.reconnectHeading;
        const body = missing ? FIRST_TAP_WORDS.accountMissingBody : FIRST_TAP_WORDS.reconnectBody;
        drawFirstTapSheet(missing ? "access-allowed-account-missing" : "access-allowed-account-reconnect", {
          ...allowedKicker,
          heading,
          body,
          primary: firstTapButton.openTrace,
          secondary: { label: FIRST_TAP_WORDS.tryAgain, action: "first_tap_access_check", emphasis: "tertiary" },
          result: "failure",
          announce: [FIRST_TAP_WORDS.allowedKicker, heading, body].map(firstTapSpoken).join(" "),
          motion: "settled",
        });
      } else if (access.automaticSaving === "off") {
        drawFirstTapSheet("access-allowed-automatic-saving-off", {
          ...allowedKicker,
          heading: FIRST_TAP_WORDS.allowedOffHeading,
          body: FIRST_TAP_WORDS.allowedOffBody,
          primary: { label: FIRST_TAP_WORDS.turnAutomaticSavingOn, action: "first_tap_automatic_saving_on", emphasis: "primary" },
          secondary: firstTapButton.keepReading,
          announce: [FIRST_TAP_WORDS.allowedKicker, FIRST_TAP_WORDS.allowedOffHeading, FIRST_TAP_WORDS.allowedOffBody]
            .map(firstTapSpoken).join(" "),
          motion: "settled",
        });
      } else {
        drawFirstTapAllowedOnly("access-allowed-unconfirmed", savedRecord, null);
      }
      return;
    case "registration_unknown":
      drawFirstTapAllowedOnly("access-registration-unknown", savedRecord, {
        label: FIRST_TAP_WORDS.checkAgain, action: "first_tap_access_check", emphasis: "tertiary",
      });
      return;
    case "registration_failed":
      drawFirstTapSheet("access-registration-failed", {
        ...allowedKicker,
        heading: FIRST_TAP_WORDS.registrationFailedHeading,
        body: FIRST_TAP_WORDS.registrationFailedBody,
        primary: { label: FIRST_TAP_WORDS.tryAgain, action: "first_tap_access_check", emphasis: "primary" },
        result: "failure",
      });
      return;
    case "partial":
      drawFirstTapSheet("access-partial", {
        ...confirmation,
        heading: FIRST_TAP_WORDS.partialHeading,
        body: FIRST_TAP_WORDS.partialBody,
        rule: true,
        primary: firstTapButton.allow,
        secondary: firstTapButton.notNow,
      });
      return;
    case "not_allowed":
    case "could_not_ask": {
      if (access.state === "not_allowed" && siteAccessDeclineAnswer !== access) {
        siteAccessDeclineAnswer = access;
        recordSiteAccessDecline();
      }
      const onRequest = access.automaticSaving === "off" || !FIRST_TAP_SAVES_ON_OPEN;
      drawFirstTapSheet("access-not-allowed", {
        ...confirmation,
        heading: onRequest ? FIRST_TAP_WORDS.notAllowedOnRequestHeading : FIRST_TAP_WORDS.notAllowedHeading,
        body: onRequest ? FIRST_TAP_WORDS.notAllowedOnRequestBody : FIRST_TAP_WORDS.notAllowedBody,
        primary: firstTapButton.keepReading,
        secondary: { label: FIRST_TAP_WORDS.tryAgain, action: "first_tap_show_ask", emphasis: "tertiary" },
      });
      return;
    }
    default:
      drawFirstTapSheet("access-not-known", {
        ...confirmation,
        heading: FIRST_TAP_WORDS.notKnownHeading,
        body: FIRST_TAP_WORDS.notKnownBody,
        rule: true,
        primary: firstTapButton.allow,
        secondary: { label: FIRST_TAP_WORDS.checkAgain, action: "first_tap_access_check", emphasis: "tertiary" },
      });
  }
}

function drawFirstTapAllowedOnly(name, savedRecord, secondary) {
  drawFirstTapSheet(name, savedRecord
    ? {
        kicker: FIRST_TAP_WORDS.allowedKicker,
        kickerIcon: "check",
        heading: savedRecord.title,
        record: { ...savedRecord, title: "", heading: true },
        primary: firstTapButton.keepReading,
        secondary,
        announce: firstTapSpoken(FIRST_TAP_WORDS.allowedKicker),
        motion: "settled",
      }
    : {
        glyph: "check",
        heading: FIRST_TAP_WORDS.allowedKicker,
        primary: firstTapButton.keepReading,
        secondary,
        motion: "settled",
      });
}

function renderFirstTapView(view, { waiting = false } = {}) {
  const story = firstTapStory;
  if (!view || !story) return;
  if (view.state !== "confirmed") {
    firstTapSavedDrawn = false;
  }
  stopStoryConfirmation();
  const record = firstTapRecord(view);
  // E01, E04 (P17): when the sheet says to open the Trace app, its button opens it.
  const tryAgainAccount = { label: FIRST_TAP_WORDS.tryAgain, action: "first_tap_open", emphasis: "tertiary" };
  const checkAgain = { label: FIRST_TAP_WORDS.checkAgain, action: "first_tap_check", emphasis: "primary" };
  switch (view.state) {
    case "opening":
    case "account_changed":
      drawFirstTapSheet("connecting", {
        glyph: "progress",
        glyphTone: "progress",
        heading: FIRST_TAP_WORDS.connecting,
      });
      if (view.state === "account_changed") firstTapSend("open");
      return;
    case "account_missing":
      drawFirstTapSheet("account-missing", {
        heading: FIRST_TAP_WORDS.accountMissingHeading,
        body: FIRST_TAP_WORDS.accountMissingBody,
        primary: firstTapButton.openTrace,
        secondary: tryAgainAccount,
        result: "failure",
      });
      return;
    case "account_unknown":
      drawFirstTapSheet("account-unreachable", {
        heading: FIRST_TAP_WORDS.accountUnreachableHeading,
        body: FIRST_TAP_WORDS.accountUnreachableBody,
        primary: { ...tryAgainAccount, emphasis: "primary" },
      });
      return;
    case "account_reconnect_required":
      drawFirstTapSheet("account-reconnect", {
        heading: FIRST_TAP_WORDS.reconnectHeading,
        body: FIRST_TAP_WORDS.reconnectBody,
        primary: firstTapButton.openTrace,
        secondary: tryAgainAccount,
        result: "failure",
      });
      return;
    case "awaiting_request": {
      const save = { label: FIRST_TAP_WORDS.saveThisStory, action: "first_tap_save", emphasis: "primary" };
      if (view.preference === "off") {
        drawFirstTapSheet("automatic-saving-off", {
          heading: FIRST_TAP_WORDS.automaticSavingOffHeading,
          record,
          primary: save,
          secondary: { label: FIRST_TAP_WORDS.turnAutomaticSavingOn, action: "first_tap_automatic_saving_on", emphasis: "tertiary" },
          announce: `${firstTapSpoken(FIRST_TAP_WORDS.automaticSavingOffHeading)} ${firstTapSpoken(record.spokenName)}`,
        });
      } else {
        drawFirstTapSheet("save-on-request", {
          heading: record.title,
          record: { ...record, title: "", heading: true },
          primary: save,
          announce: firstTapSpoken(record.spokenName),
        });
      }
      return;
    }
    case "saving":
      if (waiting || firstTapPatienceFor(view.startedAt).spent) {
        drawFirstTapSheet(waiting ? "access-waiting" : "still-confirming", {
          heading: record.title,
          record: { ...record, title: "", heading: true },
          note: {
            heading: FIRST_TAP_WORDS.stillConfirmingHeading,
            body: FIRST_TAP_WORDS.stillConfirmingBody,
            action: { label: FIRST_TAP_WORDS.checkAgain, action: "first_tap_check", emphasis: "tertiary" },
          },
          ask: earnedAllowedBeforeUpdate
            ? { heading: FIRST_TAP_WORDS.againHeading, body: FIRST_TAP_WORDS.againBody }
            : { heading: FIRST_TAP_WORDS.askHeading, body: FIRST_TAP_WORDS.askBody },
          rule: earnedAllowedBeforeUpdate,
          primary: waiting ? firstTapButton.waiting : firstTapButton.allow,
          secondary: firstTapButton.keepReading,
          announce: waiting
            ? firstTapSpoken(FIRST_TAP_WORDS.waitingForSafari)
            : `${firstTapSpoken(FIRST_TAP_WORDS.stillConfirmingHeading)} ${FIRST_TAP_WORDS.stillConfirmingBody}`,
        });
        return;
      }
      drawFirstTapSheet("saving", {
        heading: record.title,
        record: {
          ...record, title: "", heading: true, label: FIRST_TAP_WORDS.saving, status: "CHECKING", tone: "secondary",
          spokenLabel: firstTapSpoken(FIRST_TAP_WORDS.saving),
        },
        announce: firstTapSpoken(FIRST_TAP_WORDS.saving),
      });
      return;
    case "confirmed":
      drawFirstTapConfirmed(view, { waiting });
      return;
    case "failed": {
      if (view.reason === "story_unavailable") {
        drawFirstTapSheet("story-unavailable", {
          heading: FIRST_TAP_WORDS.unavailableHeading,
          body: FIRST_TAP_WORDS.unavailableBody,
          primary: { label: FIRST_TAP_WORDS.close, action: "close", emphasis: "tertiary" },
          result: "failure",
        });
        return;
      }
      if (view.reason === "free_limit_reached") {
        leaveFirstTapSheet();
        setFirstTapState("library-full");
        renderEarnedLibraryFull(true);
        return;
      }
      if (view.dispatch === "sent_unconfirmed") {
        drawFirstTapSheet("save-unconfirmed", {
          heading: FIRST_TAP_WORDS.unconfirmedHeading,
          body: FIRST_TAP_WORDS.unconfirmedBody,
          primary: checkAgain,
        });
        return;
      }
      if (view.reason === "not_authenticated") {
        drawFirstTapSheet("save-reconnect", {
          heading: FIRST_TAP_WORDS.reconnectHeading,
          body: FIRST_TAP_WORDS.reconnectBody,
          primary: firstTapButton.openTrace,
          secondary: { label: FIRST_TAP_WORDS.tryAgain, action: "first_tap_save", emphasis: "tertiary" },
          result: "failure",
        });
        return;
      }
      if (view.dispatch === "not_in_library") {
        drawFirstTapSheet("save-not-in-library", {
          heading: FIRST_TAP_WORDS.notInLibraryHeading,
          body: FIRST_TAP_WORDS.notInLibraryBody,
          primary: { label: FIRST_TAP_WORDS.tryAgain, action: "first_tap_save", emphasis: "primary" },
          result: "failure",
        });
        return;
      }
      const added = view.dispatch !== "never_sent";
      drawFirstTapSheet(added ? "save-refused" : "save-not-sent", {
        heading: added ? FIRST_TAP_WORDS.refusedHeading : FIRST_TAP_WORDS.notSentHeading,
        body: added ? FIRST_TAP_WORDS.refusedBody : FIRST_TAP_WORDS.notSentBody,
        primary: { label: FIRST_TAP_WORDS.tryAgain, action: "first_tap_save", emphasis: "primary" },
        secondary: firstTapButton.notNow,
        result: "failure",
      });
      return;
    }
    case "presence_unknown":
      drawFirstTapSheet("still-unknown", {
        heading: FIRST_TAP_WORDS.stillUnknownHeading,
        body: FIRST_TAP_WORDS.stillUnknownBody,
        primary: checkAgain,
        secondary: { label: FIRST_TAP_WORDS.tryAgain, action: "first_tap_save", emphasis: "tertiary" },
      });
      return;
    default:
      firstTapSetAside = true;
      if (firstTapPatience && firstTapPatience.timer !== null) clearTimeout(firstTapPatience.timer);
      firstTapPatience = null;
      stopWaitOnAnswer();
      leaveFirstTapSheet();
      void prepareEarnedPermissionFlow();
  }
}

function firstTapPatienceFor(startedAt) {
  if (firstTapPatience?.startedAt === startedAt) return firstTapPatience;
  if (firstTapPatience && firstTapPatience.timer !== null) clearTimeout(firstTapPatience.timer);
  const patience = { startedAt, spent: false, timer: null };
  patience.timer = setTimeout(() => {
    patience.timer = null;
    patience.spent = true;
    const view = firstTapLastView;
    if (
      firstTapPatience === patience && view?.state === "saving" && view.startedAt === startedAt &&
      !firstTapAccess && !firstTapSetAside
    ) {
      drawFirstTap();
    }
  }, STORY_CONFIRMATION_PATIENCE_MS);
  firstTapPatience = patience;
  return patience;
}

async function turnOnAutomaticSavingFromFirstTap(look) {
  try {
    await earnedStorageSet({ [PREF_AUTO_TRACK_KEY]: true, prefAutoTrackSetAt: Date.now() });
  } catch {
  }
  let stored = null;
  try {
    stored = (await earnedStorageGet([PREF_AUTO_TRACK_KEY]))?.[PREF_AUTO_TRACK_KEY];
  } catch {
  }
  const input = document.getElementById("pref-auto-track");
  if (input && typeof stored === "boolean") input.checked = stored;
  if (stored !== true) {
    if (!firstTapSetAside) redrawFirstTapAloud();
    return;
  }
  if (firstTapAccess) void observeStorySiteAccess("access_check", { look });
  else firstTapLook("open", look);
}

function drawFirstTap() {
  const view = firstTapLastView;
  const access = firstTapAccess;
  if (!access || access.state === "not_asked") {
    firstTapAccess = null;
    if (view) renderFirstTapView(view);
    return;
  }
  if (firstTapSaveFailed(view) && !FIRST_TAP_ALLOWED_STATES.includes(access.state)) {
    if (access.state !== "waiting") firstTapAccess = null;
    renderFirstTapView(view);
    return;
  }
  renderFirstTapAccess(access, view);
}

const FIRST_TAP_ALLOWED_STATES = Object.freeze(["allowed", "registration_failed", "registration_unknown"]);

function firstTapSaveFailed(view) {
  return view?.state === "failed" || view?.state === "presence_unknown";
}

function endFirstTapAsk(ask) {
  if (ask.timer !== null) clearTimeout(ask.timer);
  ask.timer = null;
  if (firstTapAsk === ask) firstTapAsk = null;
}

function askForStorySites() {
  if (firstTapAsk) return;
  const ask = { timer: null, waitedMs: 0 };
  firstTapAsk = ask;
  const request = extensionPromiseCall(ext.permissions, "request", [{ origins: earnedOrigins() }]);
  firstTapSend("access_asking");
  void recordEarnedEvent("website_access_requested");

  const lookAgain = () => {
    ask.timer = null;
    if (firstTapAsk !== ask) return;
    ask.waitedMs += FIRST_TAP_ASK_REREAD_MS;
    if (ask.waitedMs >= FIRST_TAP_ASK_DEADLINE_MS) {
      endFirstTapAsk(ask);
      firstTapAccess = { state: "not_known" };
      drawFirstTap();
      void observeStorySiteAccess("access_unanswered");
      return;
    }
    void observeStorySiteAccess("access_waiting", {}, { onlyIfAllowed: true });
    ask.timer = setTimeout(lookAgain, FIRST_TAP_ASK_REREAD_MS);
  };
  ask.timer = setTimeout(lookAgain, FIRST_TAP_ASK_REREAD_MS);

  void request
    .then(
      (returned) => ({ returned }),
      () => ({ threw: true }),
    )
    .then((answer) => {
      if (firstTapAsk && firstTapAsk !== ask) {
        return observeStorySiteAccess("access_waiting", {}, { onlyIfAllowed: true });
      }
      if (answer.threw !== true && answer.returned !== true && answer.returned !== false) {
        setTimeout(() => {
          if (!firstTapAsk && firstTapAccess?.state === "not_known") {
            void observeStorySiteAccess("access_unanswered");
          }
        }, FIRST_TAP_ASK_REREAD_MS);
      }
      if (answer.returned === true) lookAgainAfterYes();
      return observeStorySiteAccess("access_answered", answer).then((order) => {
        waitOnAnswer(order, answer);
      });
    })
    .catch(() => undefined);
}

function waitOnAnswer(order, answer) {
  stopWaitOnAnswer();
  const heard = firstTapAccessHeard;
  const port = firstTapPort;
  const wait = { order, timer: null, checking: false };
  wait.unheard = () => firstTapAnswerWait === wait &&
    firstTapAccessHeard === heard && firstTapPort === port && !firstTapSetAside;
  wait.sendAgain = (final) => {
    wait.timer = null;
    if (!wait.unheard()) return;
    const stillWanted = () => final || (!wait.checking && wait.unheard());
    void observeStorySiteAccess("access_answered", answer, { freshPort: true, stillWanted }).then(() => {
      if (firstTapAnswerWait === wait && (final || !wait.checking)) firstTapAnswerWait = null;
    });
  };
  wait.timer = setTimeout(() => wait.sendAgain(false), FIRST_TAP_SAVE_ANSWER_MS);
  firstTapAnswerWait = wait;
  if (order !== null && firstTapAccessChecking >= order) answerIsBeingChecked(order);
}

function answerIsBeingChecked(order) {
  const wait = firstTapAnswerWait;
  if (!wait || wait.checking || wait.order === null || order < wait.order || !wait.unheard()) return;
  wait.checking = true;
  if (wait.timer !== null) clearTimeout(wait.timer);
  wait.timer = setTimeout(() => wait.sendAgain(true), FIRST_TAP_ACCESS_CHECKING_MS);
}

function stopWaitOnAnswer() {
  const wait = firstTapAnswerWait;
  firstTapAnswerWait = null;
  if (wait && wait.timer !== null) clearTimeout(wait.timer);
}

function lookAgainAfterYes() {
  let at = 0;
  const look = () => {
    if (firstTapSetAside) return;
    const state = firstTapAccess?.state ?? null;
    if (state !== null && state !== "not_known" && state !== "waiting") return;
    if (!firstTapAsk && state === "not_known") void observeStorySiteAccess("access_unanswered");
    at += 1;
    if (at < FIRST_TAP_YES_LOOKS_MS.length) setTimeout(look, FIRST_TAP_YES_LOOKS_MS[at]);
  };
  setTimeout(look, FIRST_TAP_YES_LOOKS_MS[0]);
}

async function observeStorySiteAccess(
  command, answer = {}, { onlyIfAllowed = false, freshPort = false, stillWanted = null } = {},
) {
  if (await readCompleteEarnedGrant().catch(() => false)) {
    await reconcileEarnedRegistration().catch(() => null);
  } else if (onlyIfAllowed) {
    return null;
  }
  if (stillWanted && !stillWanted()) return null;
  if (freshPort && firstTapStory && firstTapTab) {
    dropFirstTapPort();
    if (connectFirstTapPort()) firstTapSend("open");
  }
  if (!firstTapPort && firstTapStory && firstTapTab) startFirstTap(firstTapStory, firstTapTab);
  return firstTapSend(command, answer) ? firstTapOrder : null;
}

function reobserveStorySiteAccess(permissionChanged) {
  if (!firstTapPort || firstTapSetAside) return;
  if (firstTapAsk) {
    void observeStorySiteAccess("access_waiting", {}, { onlyIfAllowed: true });
    return;
  }
  const state = firstTapAccess?.state ?? null;
  if (state === "not_known") {
    void observeStorySiteAccess("access_unanswered");
  } else if (state === "allowed" || state === "registration_failed" || state === "registration_unknown") {
    void observeStorySiteAccess("access_check");
  } else if (permissionChanged && (state !== null || firstTapLastView?.state === "confirmed")) {
    void observeStorySiteAccess("access_check");
  }
}

function watchStorySiteAccess() {
  if (firstTapAccessWatched) return;
  firstTapAccessWatched = true;
  try {
    ext.permissions?.onAdded?.addListener(() => reobserveStorySiteAccess(true));
    ext.permissions?.onRemoved?.addListener(() => reobserveStorySiteAccess(true));
  } catch {
  }
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) reobserveStorySiteAccess(false);
  });
  window.addEventListener("focus", () => reobserveStorySiteAccess(false));
}

function receiveStorySiteAccess(access, order) {
  if (Number.isSafeInteger(order)) {
    const passing = firstTapPassingLooks.delete(order);
    if (order < firstTapAccessTaken) return false;
    if (!passing || access.state === "allowed") {
      firstTapAccessTaken = order;
      for (const look of firstTapPassingLooks) if (look < order) firstTapPassingLooks.delete(look);
    }
  }
  const asked = firstTapAsk;
  if (!asked && access.state === "waiting") return false;
  if (asked && access.state !== "waiting") endFirstTapAsk(asked);
  if (access.state === "not_asked" && firstTapAccess === null) return false;
  firstTapAccess = access;
  return true;
}

function startFirstTap(story, tab) {
  firstTapStory = story;
  firstTapTab = Number.isInteger(tab?.tabId)
    ? tab
    : { tabId: tab.id, url: tab.url, private: firstTapTabIsPrivate(tab) };
  if (!firstTapPort) {
    if (!connectFirstTapPort()) return false;
    watchStorySiteAccess();
    renderFirstTapView({ state: "opening" });
  }
  firstTapSend("open");
  return true;
}

function connectFirstTapPort() {
  let port = null;
  try {
    port = ext.runtime.connect({ name: FIRST_TAP_POPUP_PORT });
  } catch {
    port = null;
  }
  if (!port?.postMessage || !port.onMessage) return false;
  firstTapPort = port;
  port.onMessage.addListener((message) => {
    if (message && port === firstTapPort) receiveFirstTapMessage(message);
  });
  port.onDisconnect?.addListener(() => {
    if (firstTapPort === port) firstTapPort = null;
  });
  return true;
}

function dropFirstTapPort() {
  const port = firstTapPort;
  firstTapPort = null;
  try {
    port?.disconnect?.();
  } catch {
  }
}

function receiveFirstTapMessage(message) {
  if (Number.isSafeInteger(message.checking)) {
    firstTapAccessChecking = Math.max(firstTapAccessChecking, message.checking);
    answerIsBeingChecked(message.checking);
    return;
  }
  const delivery = firstTapSaveDelivery;
  const view = message.view?.state === "awaiting_request" && firstTapLastView?.state === "confirmed" &&
    firstTapLastView.workKey === message.view.workKey
    ? undefined
    : message.view;
  if (delivery && (message.answered === delivery.look || (view && view.state !== "awaiting_request"))) {
    endFirstTapSaveDelivery(delivery);
    if (firstTapBusy?.look === delivery.look && message.answered !== delivery.look) endFirstTapBusy();
  }
  if (message.access) firstTapAccessHeard += 1;
  const accessChanged = message.access ? receiveStorySiteAccess(message.access, message.order) : false;
  if (view) firstTapLastView = view;
  if (firstTapBusy && message.answered === firstTapBusy.look) redrawFirstTapAloud();
  else if (accessChanged || view) drawFirstTap();
}

function endFirstTapSaveDelivery(delivery) {
  if (delivery.timer !== null) clearTimeout(delivery.timer);
  delivery.timer = null;
  if (firstTapSaveDelivery === delivery) firstTapSaveDelivery = null;
}

function sendFirstTapSave(look) {
  if (firstTapSaveDelivery) endFirstTapSaveDelivery(firstTapSaveDelivery);
  const delivery = { look, timer: null, sends: 0 };
  firstTapSaveDelivery = delivery;
  const send = () => {
    if (!firstTapPort) connectFirstTapPort();
    if (firstTapPort && firstTapSend("save", { look })) {
      delivery.sends += 1;
      return true;
    }
    dropFirstTapPort();
    if (connectFirstTapPort() && firstTapSend("save", { look })) {
      delivery.sends += 1;
      return true;
    }
    return false;
  };
  const unanswered = () => {
    endFirstTapSaveDelivery(delivery);
    if (firstTapBusy?.look !== look) return;
    endFirstTapBusy();
    dropFirstTapPort();
    const last = firstTapLastView;
    firstTapLastView = Object.freeze({
      state: "failed",
      workKey: last?.workKey ?? "",
      reason: "unavailable",
      dispatch: delivery.sends === 0 ? "never_sent" : "sent_unconfirmed",
      story: last?.story ?? null,
    });
    lastEarnedAnnouncement = "";
    if (!firstTapSetAside) drawFirstTap();
  };
  if (!send()) {
    unanswered();
    return;
  }
  const wait = () => {
    delivery.timer = setTimeout(() => {
      delivery.timer = null;
      if (firstTapSaveDelivery !== delivery) return;
      if (firstTapBusy?.look !== look) {
        endFirstTapSaveDelivery(delivery);
        return;
      }
      if (delivery.sends < 2) {
        dropFirstTapPort();
        if (send()) {
          wait();
          return;
        }
      }
      unanswered();
    }, FIRST_TAP_SAVE_ANSWER_MS);
  };
  wait();
}

function boundEarnedRunWait(story) {
  setTimeout(() => {
    if (earnedAwaitingStory !== story || storyConfirmation || accountWait) return;
    if (document.body.dataset.tracePopupStateCode !== "saving-story") return;
    watchForConfirmedStory(story, earnedStoryRender(story), { firstCheck: false });
    renderEarnedDelayed(story);
  }, STORY_CONFIRMATION_PATIENCE_MS);
}

async function prepareEarnedPermissionFlow() {
  resetEarnedLedger();
  const [{ onboarding, readiness }, grantedOrigins] = await Promise.all([
    readEarnedState(),
    readGrantedOrigins(),
    readSiteAccessDecline(),
  ]);
  if (earnedSetupAtOpen === null) earnedSetupAtOpen = !onboarding.completedAt;
  const hasGrant = await readCompleteEarnedGrant(grantedOrigins);
  if (hasGrant) forgetSiteAccessDecline();
  earnedAllowedBeforeUpdate = !hasGrant && earnedGrantCoverage(grantedOrigins).granted === 0 &&
    earnedGrantPredatesThisVersion(onboarding);
  const tab = await queryActiveTab().catch(() => null);
  const story = classifyEarnedPage(tab?.url);
  sendSetupSheetOpened(story);
  earnedCurrentPage = story.ok ? story : null;
  if (earnedCurrentPage?.kind === "story") {
    earnedCurrentPage = { ...earnedCurrentPage, knownInLibrary: await readKnownInLibrary(tab?.url) };
  }
  if (
    FIRST_TAP_SHEET && !firstTapSetAside && story.ok && story.kind === "story" &&
    (!hasGrant || (!onboarding.completedAt && !earnedRunVerified(onboarding, readiness)))
  ) {
    earnedPreparedContext = Object.freeze({ story, hasGrant });
    endAccountWait();
    if (hasGrant) await reconcileEarnedRegistration().catch(() => null);
    if (Number.isInteger(tab?.id) && typeof tab?.url === "string" && startFirstTap(story, tab)) return;
  }
  if (onboarding.completedAt && story.ok && !hasGrant) {
    earnedPreparedContext = Object.freeze({ story, hasGrant: false });
    stopStoryConfirmation();
    endAccountWait();
    renderEarnedPermissionInvitation(story);
    return;
  }

  if (onboarding.completedAt && !earnedAwaitingStory) {
    activateKernelPopupAfterEarnedPermission();
    return;
  }
  if (onboarding.completedAt || earnedRunVerified(onboarding, readiness)) {
    if (!onboarding.completedAt) {
      await writeEarnedState({ completedAt: Date.now() });
      if (story.ok && story.kind === "story") earnedSetupFinishedOnStory = true;
    }
    if (earnedAwaitingStory) {
      if (accountWait) return;
      if (!storyConfirmation) {
        watchForConfirmedStory(earnedAwaitingStory, earnedStoryRender(earnedAwaitingStory));
      } else {
        void checkConfirmedStory();
      }
      return;
    }
    activateKernelPopupAfterEarnedPermission();
    return;
  }

  if (!tab || !Number.isInteger(tab.id) || !story.ok) {
    earnedPreparedContext = null;
    renderEarnedUnsupportedStory();
    return;
  }
  earnedPreparedContext = Object.freeze({ story, hasGrant });
  if (hasGrant) {
    if (earnedAwaitingStory) {
      renderEarnedAccessPending(story);
      return;
    }
    const registration = await reconcileEarnedRegistration().catch(() => null);
    if (registration?.ok !== true || registration?.registered !== true) {
      renderEarnedRegistrationFailure();
      return;
    }
    void recordEarnedEvent("website_access_registration_ready");
    if (story.kind === "archive") {
      await writeEarnedState({ completedAt: Date.now() });
      renderEarnedSiteReady({ allowed: true });
      return;
    }
    earnedAwaitingStory = story;
    renderEarnedAccessPending(story);
    boundEarnedRunWait(story);
    await reloadEarnedStory();
    return;
  }
  renderEarnedPermissionInvitation(story);
}

function sendSetupStep(detail) {
  if (!FIRST_TAP_SHEET) return;
  sendKernelRuntimeMessage({ type: SETUP_STEP_MESSAGE, ...detail }, () => {});
}

function sendSetupSheetOpened(page) {
  if (setupSheetOpenedSent) return;
  setupSheetOpenedSent = true;
  sendSetupStep({ step: "sheet_opened", page: page?.ok && page.kind === "story" ? "story" : "other" });
}

function earnedSetupAnswer(returned, complete, coverage) {
  if (complete) return "granted";
  if (coverage.granted > 0) return "partial";
  if (returned === false) return "declined";
  return "unanswered";
}

async function allowAccessAndAddEarnedStory() {
  const prepared = earnedPreparedContext;
  if (!prepared?.story?.ok) {
    await prepareEarnedPermissionFlow();
    return;
  }
  const permissionRequest = prepared.hasGrant
    ? null
    : extensionPromiseCall(ext.permissions, "request", [
        { origins: earnedOrigins() },
      ]);
  if (permissionRequest) renderEarnedAskWaiting();
  const story = prepared.story;
  void recordEarnedEvent("website_access_action_started");
  let answered = false;
  try {
    if (permissionRequest) {
      void recordEarnedEvent("website_access_requested");
    }
    const granted = permissionRequest ? await permissionRequest : true;
    const grantedOrigins = await readGrantedOrigins();
    const complete = await readCompleteEarnedGrant(grantedOrigins);
    if (permissionRequest) {
      answered = true;
      sendSetupStep({
        step: "access_answered",
        answer: earnedSetupAnswer(granted, complete, earnedGrantCoverage(grantedOrigins)),
      });
    }
    if (granted !== true || !complete) {
      await writeEarnedState({ promptResult: "declined" });
      const coverage = earnedGrantCoverage(grantedOrigins);
      if (coverage.granted === 0) recordSiteAccessDecline();
      if (coverage.granted > 0 && granted === true) {
        void recordEarnedEvent("website_access_partial");
        renderEarnedPartialAccess();
      } else {
        void recordEarnedEvent("website_access_not_allowed");
        renderEarnedPermissionDeclined(story);
      }
      return;
    }
    earnedPreparedContext = Object.freeze({ story, hasGrant: true });
    earnedAwaitingStory = story.kind === "story" ? story : null;
    const registration = await reconcileEarnedRegistration();
    if (registration?.ok !== true || registration?.registered !== true) {
      throw new Error("registration_failed");
    }
    void recordEarnedEvent("website_access_registered");
    if (story.kind === "archive") {
      await writeEarnedState({ completedAt: Date.now() });
      renderEarnedSiteReady({ allowed: true });
      return;
    }
    renderEarnedAccessPending(story);
    boundEarnedRunWait(story);
    await reloadEarnedStory();
  } catch {
    void recordEarnedEvent("website_access_setup_failed");
    const grantedOrigins = await readGrantedOrigins();
    if (permissionRequest && !answered) sendSetupStep({ step: "access_answered", answer: "unanswered" });
    if (await readCompleteEarnedGrant(grantedOrigins)) {
      renderEarnedRegistrationFailure();
    } else {
      renderEarnedPermissionDeclined(story);
    }
  }
}

async function initializeEarnedPermissionFlow() {
  document.body.dataset.traceEarnedPermission = "true";
  const section = document.getElementById("popup-earned-permission");
  if (section) section.hidden = true;
  bindEarnedActionButtons();
  ext.storage?.onChanged?.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes[ACCOUNT_PROJECTION_REVISION_KEY] && storyConfirmation) {
      void checkConfirmedStory();
    }
    if (changes[ACCOUNT_PROJECTION_REVISION_KEY]) {
      if (firstTapPort && ["connecting", "account-missing", "account-unreachable", "account-reconnect"].includes(document.body.dataset.traceFirstTapState)) {
        firstTapSend("open");
      }
      if (accountWait) accountMayHaveConnected();
      else if (kernelSnapshotTimer !== null && kernelSnapshotProviderAttempt > 0) requestKernelSnapshot();
    }
    if (!changes[ARCHIVE_READINESS_KEY]) return;
    if (firstTapPort && !firstTapSetAside) return;
    void prepareEarnedPermissionFlow();
  });
  void recordEarnedEvent("popup_opened");
  sendKernelRuntimeMessage({ type: "TRACE_ARCHIVE_ACCESS_REPORT" }, () => {});
  await prepareEarnedPermissionFlow();
}

function setArchiveLinks() {
  const ao3 = document.getElementById("popup-open-ao3");
  const ffn = document.getElementById("popup-open-ffn");
  if (ao3) ao3.href = AO3_WORKS_URL;
  if (ffn) ffn.href = FFN_HOME_URL;
}

setArchiveLinks();
watchAddStoriesChoices();
window.addEventListener("resize", refreshEarnedLayout);
window.visualViewport?.addEventListener("resize", refreshEarnedLayout);
if (typeof ResizeObserver !== "undefined") {
  const earnedLayoutObserver = new ResizeObserver(refreshEarnedLayout);
  for (const id of ["popup-earned-pin", "popup-earned-scroll"]) {
    const element = document.getElementById(id);
    if (element) earnedLayoutObserver.observe(element);
  }
}

const OPEN_TABS_HELP = "Trace lists the stories in your open AO3 and FanFiction.net tabs so you can pick which ones to add in Trace. It won’t close any tabs.";

function openTabsFoundLine(found) {
  if (!Number.isSafeInteger(found?.stories) || !Number.isSafeInteger(found?.tabs)) return null;
  const count = (value, one, many) => `${value} ${value === 1 ? one : many}`;
  return `Found ${count(found.stories, "story", "stories")} in ${count(found.tabs, "tab", "tabs")}.`;
}

function renderOpenTabsImport(snapshot) {
  const button = document.getElementById("popup-import-open-tabs");
  const help = document.getElementById("popup-open-tabs-help");
  if (!button || !help) return;
  const available = popupModel.nativeImport === true && snapshot?.state === "connected";
  button.hidden = !available;
  help.hidden = !available;
  button.disabled = openTabsBusy;
  if (!available) {
    help.textContent = OPEN_TABS_HELP;
  }
}

function runOpenTabsImport() {
  if (openTabsBusy || popupModel.nativeImport !== true || popupModel.authState?.state !== "connected") return;
  const button = document.getElementById("popup-import-open-tabs");
  const help = document.getElementById("popup-open-tabs-help");
  const generation = nativeImportGeneration;
  openTabsBusy = true;
  nativeImportContinuation = null;
  renderNativeImportContinuation(popupModel.authState);
  button.textContent = "Reading your tabs…";
  help.textContent = "Keep this open while Trace reads your tabs.";
  renderOpenTabsImport(popupModel.authState);
  sendKernelRuntimeMessage({ type: "TRACE_IMPORT_OPEN_TABS" }, (response) => {
    openTabsBusy = false;
    button.textContent = "Import open tabs";
    renderOpenTabsImport(popupModel.authState);
    if (generation !== nativeImportGeneration) return;
    if (response?.ok && showNativeImportContinuation(response, generation)) {
      help.textContent = openTabsFoundLine(response.found) ?? OPEN_TABS_HELP;
      document.getElementById("popup-import-open-native").textContent = "Review in Trace";
    } else {
      const pageImport = document.getElementById("popup-import");
      if (pageImport) restoreImportButton(pageImport);
      help.textContent = response?.error === "no_readable_tabs"
        ? "No story pages could be read. Allow Trace on your story sites, open any sleeping story tabs, then try again."
        : "Trace couldn’t prepare these stories. Return to Trace to check your connection, then try again.";
    }
  });
}

document.getElementById("popup-import-open-tabs")?.addEventListener("click", runOpenTabsImport);

function renderNativeImportContinuation(snapshot) {
  renderOpenTabsImport(snapshot);
  const link = document.getElementById("popup-import-open-native");
  const button = document.getElementById("popup-import");
  if (!link) return;
  if (!nativeImportContinuation || snapshot?.state !== "connected" ||
      Date.now() >= nativeImportContinuation.expiresAtMs) {
    nativeImportContinuation = null;
    link.hidden = true;
    link.removeAttribute("href");
    renderAddStoriesRows();
    return;
  }
  link.href = `traceauth://open?destination=library-import&handoff=${nativeImportContinuation.handoffID}`;
  link.hidden = false;
  if (button) button.hidden = true;
  renderAddStoriesRows();
}

function showNativeImportContinuation(response, generation) {
  if (response?.state !== "ready_to_open" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(response.handoffID || "") ||
      !Number.isSafeInteger(response.expiresAtMs) || response.expiresAtMs <= Date.now() ||
      response.expiresAtMs > Date.now() + 630000 ||
      response.snapshot?.state !== "connected" || popupModel.authState?.state !== "connected" ||
      generation !== nativeImportGeneration) return false;
  nativeImportContinuation = { handoffID: response.handoffID,
    expiresAtMs: response.expiresAtMs };
  renderNativeImportContinuation(popupModel.authState);
  setTimeout(() => {
    renderNativeImportContinuation(popupModel.authState);
    if (!nativeImportContinuation) restoreImportButton(document.getElementById("popup-import"));
  }, Math.max(0, response.expiresAtMs - Date.now()));
  return true;
}

document.getElementById("popup-import-open-native")?.addEventListener("click", (event) => {
  renderNativeImportContinuation(popupModel.authState);
  event.preventDefault();
  if (!nativeImportContinuation) return;
  openTraceApp(event.currentTarget.href);
});

function setImportBusy(button) {
  setImportRecoveryHelp();
  button.disabled = true;
  button.textContent = "Opening import…";
  button.title = currentImportTitle();
}

function setImportSuccess(button, response) {
  setImportRecoveryHelp();
  button.textContent =
    response?.state === "saved" || response?.state === "already_saved"
      ? "Saved to your Library"
      : "Opened import tab";
  button.title = "";
}

function importFailureCopy(error) {
  if (error === "native_import_unavailable") {
    return { label: "Import unavailable. Try again.",
      title: "Return to Trace to check your connection, then start a new Import." };
  }
  if (error === "permission_required") {
    return {
      label: "Allow site access, then try again",
      title:
        "Allow Trace on this AO3 or FanFiction.net site in your browser’s extension settings, refresh the page, then retry.",
    };
  }
  if (error === "not_authenticated" || error === "auth_expired") {
    return {
      label: "Reconnect Trace, then try again",
      title: "Connect Trace again, then import.",
    };
  }
  if (error === "unsupported_page" || error === "no_active_tab") {
    return {
      label: "Open a supported page",
      title: "Open a supported AO3 or FanFiction.net story or listing page, then retry.",
    };
  }
  return {
    label: "Import failed. Try again.",
    title:
      error ||
      "Open an AO3 or FanFiction.net tab and refresh it after updating the extension.",
  };
}

function setImportRecoveryHelp(error) {
  const help = document.getElementById("popup-import-recovery-help");
  const button = document.getElementById("popup-import");
  if (!help || !button) return;
  const visible = error === "collect_failed" &&
    (isLikelyIosExtensionUi || window.location.protocol === "safari-web-extension:");
  help.hidden = !visible;
  const onStory = (popupModel.activeTab || {}).kind !== "supported_archive";
  help.textContent = !visible
    ? ""
    : onStory
      ? "Reload this story. If importing still fails, restart Safari and reopen the story."
      : "Reload this page. If importing still fails, restart Safari and reopen the page.";
  if (visible) button.setAttribute("aria-describedby", help.id);
  else button.removeAttribute("aria-describedby");
}

function setImportFailure(button, error) {
  const copy = importFailureCopy(error);
  button.textContent = copy.label;
  button.disabled = false;
  resetImportButtonAfterFailure(button, copy.title);
  if (!isImportCurrentlyAvailable()) {
    restoreImportButton(button);
  } else {
    button.textContent = copy.label;
    button.title = copy.title;
    setImportRecoveryHelp(error);
  }
}

function setImportUnavailable(button) {
  setImportRecoveryHelp();
  button.disabled = true;
  button.textContent = currentImportLabel();
  button.title = currentImportTitle();
}

function setImportInitial(button) {
  restoreImportButton(button);
}

function runImport(button) {
  if (openTabsBusy) return;
  if (!isImportCurrentlyAvailable()) {
    setImportUnavailable(button);
    return;
  }

  const generation = nativeImportGeneration;
  setImportBusy(button);

  sendKernelRuntimeMessage({ type: "TRACE_IMPORT_TRIGGER" }, (res) => {
    if (res?.ok && res.state === "ready_to_open") {
      if (!showNativeImportContinuation(res, generation)) setImportFailure(button, "native_import_unavailable");
    } else if (res?.ok) {
      setImportSuccess(button, res);
      setTimeout(() => window.close(), 600);
    } else {
      setImportFailure(
        button,
        res?.error ||
          "Open an AO3 or FanFiction.net tab and refresh it after updating the extension.",
      );
    }
  });
}

function kernelActionsForState(state) {
  if (state === "signed_out") return { primary: "connect", secondary: null };
  if (state === "connecting" || state === "verifying") {
    return { primary: "cancel", secondary: null };
  }
  if (state === "connected") return { primary: null, secondary: "disconnect" };
  if (state === "degraded") return { primary: "retry", secondary: "disconnect" };
  if (state === "reconnect_required") {
    return { primary: "reconnect", secondary: "disconnect" };
  }
  return { primary: null, secondary: null };
}

let kernelSessionState = "initializing";

function renderKernelSnapshot(snapshot) {
  kernelSessionState = snapshot?.state || "initializing";
  setImportRecoveryHelp();
  nativeImportGeneration += 1;
  nativeImportContinuation = null;
  const state = snapshot?.state || "initializing";
  const reason = snapshot?.reason || "none";
  if (EARNED_PERMISSION_ONBOARDING && isLikelyIosExtensionUi && earnedCurrentPage?.ok &&
      ["initializing", "connecting", "verifying"].includes(state)) {
    document.body.dataset.traceEarnedPermission = "true";
    document.body.dataset.tracePopupState = state;
    const section = document.getElementById("popup-earned-permission");
    if (section) section.hidden = false;
    if (earnedCurrentPage.kind === "story" && earnedCurrentPage.knownInLibrary) renderEarnedCheckingLibrary();
    else if (earnedCurrentPage.kind === "story") renderEarnedAccessPending(earnedCurrentPage);
    else renderEarnedSiteReady();
    return;
  }
  if (EARNED_PERMISSION_ONBOARDING && state === "connected") delete document.body.dataset.traceEarnedPermission;
  const statusEl = document.getElementById("popup-status");
  const leadEl = document.getElementById("popup-lead");
  const ctaEl = document.getElementById("popup-cta");
  const secondaryActionEl = document.getElementById("popup-session-secondary");
  const sessionHelpEl = document.getElementById("popup-session-help");
  const localSettingsEl = document.getElementById("popup-local-settings");
  const proSettingsEl = document.getElementById("popup-pro-settings");
  const preferencesEl = document.getElementById("popup-preferences");
  const importEl = document.getElementById("popup-import");
  const archiveLinksEl = document.getElementById("popup-archive-links");
  const actions = SESSION_DISABLED
    ? { primary: null, secondary: null }
    : kernelActionsForState(state);
  const credentialRecovery =
    state === "signed_out" ||
    (state === "reconnect_required" &&
      ["credential_absent", "credential_rejected", "identity_conflict"].includes(reason));
  const connectVerb = snapshot?.neverConnected === true ? "Connect" : "Reconnect";
  const labels = {
    connect: "Connect",
    cancel: "Cancel",
    disconnect: "Disconnect",
    retry: "Try again",
    reconnect: connectVerb,
  };
  const otherAccount = state === "reconnect_required" && reason === "identity_conflict";
  const headings = {
    initializing: "Checking Trace…",
    signed_out: "Connect Trace",
    connecting: "Checking Trace…",
    verifying: "Checking Trace…",
    connected: "Trace is on",
    degraded: POPUP_FAILURE.heading,
    reconnect_required: otherAccount ? "This browser was signed in to another account" : `${connectVerb} Trace`,
  };
  const glyphs = {
    signed_out: ["person", ""],
    degraded: ["wifiOff", ""],
    reconnect_required: ["person", ""],
  };
  let lead = "";
  if (SESSION_DISABLED) {
    lead = "Trace can’t sign in or save stories in this version of the extension for now.";
  } else if (state === "signed_out" && isLikelyIosExtensionUi) {
    lead =
      "Sign in in the Trace app, then come back and tap Connect. Signing in on the Trace website doesn’t connect Safari.";
  } else if (otherAccount) {
    lead = `Trace signed this browser out so your two accounts don’t mix. Sign in to Trace in this browser with the account you use, then press ${connectVerb}. Nothing was saved.`;
  } else if (state === "reconnect_required" && isLikelyIosExtensionUi && credentialRecovery) {
    lead =
      `Sign in to the Trace app, then come back and tap ${connectVerb}. Signing in on the Trace website doesn’t connect Safari.`;
  } else if (state === "signed_out" && reason === "credential_absent") {
    lead =
      "Trace couldn't get your sign-in from the Trace website. It's open in a new tab: sign in there if you need to, and Trace connects and takes you back to your story.";
  } else if (state === "signed_out" && reason === "provider_unavailable") {
    lead =
      "Trace couldn't read your sign-in from the Trace website. Reload it, then press Connect again.";
  } else if (state === "signed_out") {
    lead =
      "Open Trace in this browser and sign in, then return here and press Connect.";
  } else if (state === "reconnect_required") {
    if (reason === "storage_write_failed" || reason === "storage_unavailable") {
      lead = `Trace couldn’t save its sign-in in this browser. Wait a moment, then press ${connectVerb} again.`;
    } else if (reason === "account_unavailable" || reason === "invalid_account_response") {
      lead = `Trace could not safely verify this account. Press ${connectVerb} to try again.`;
    } else if (reason === "malformed_envelope" || reason === "unsupported_envelope") {
      lead = `Trace’s saved sign-in in this browser can’t be used. Press ${connectVerb} to replace it.`;
    } else {
      lead = `Sign in to Trace in this browser if needed, then press ${connectVerb}.`;
    }
  } else if (state === "degraded") {
    if (reason === "storage_unavailable") {
      lead = "Trace couldn’t read its saved settings in this browser. Try again in a moment.";
    } else if (reason === "runtime_unavailable") {
      lead = "Trace couldn’t start properly in this browser. Try again in a moment.";
    } else {
      lead = POPUP_FAILURE.loadBody;
    }
  } else if (state === "connected") {
    lead = "Trace saves the chapter you’re on for stories you read on AO3 and FanFiction.net in this browser.";
  } else if (state === "connecting" || state === "verifying") {
    lead = "Keep this popup open while Trace checks your account.";
  } else {
    lead = reason === "storage_unavailable"
      ? "Trace couldn’t read its saved settings in this browser. Try again in a moment."
      : "Checking your Trace sign-in…";
  }

  document.body.dataset.tracePopupState = state;
  if (
    EARNED_PERMISSION_ONBOARDING &&
    isLikelyIosExtensionUi &&
    !SESSION_DISABLED &&
    (state === "signed_out" || (state === "reconnect_required" && credentialRecovery))
  ) {
    renderAwaitingAppLink(snapshot);
    return;
  }
  if (EARNED_PERMISSION_ONBOARDING && isLikelyIosExtensionUi) {
    renderEarnedSessionState(snapshot, {
      heading: SESSION_DISABLED ? "Trace unavailable" : headings[state] || "Trace",
      lead,
      glyph: SESSION_DISABLED ? ["", ""] : glyphs[state] || ["", ""],
      primary: actions.primary && actions.primary !== "cancel"
        ? { label: labels[actions.primary], action: `session:${actions.primary}` }
        : null,
    });
    return;
  }
  if (["link", "settings", "add-stories"].includes(document.body.dataset.traceReaderView)) {
    delete document.body.dataset.traceReaderView;
    closeReaderSubviews();
    const section = document.getElementById("popup-earned-permission");
    if (section) section.hidden = true;
  }
  if (statusEl) statusEl.textContent = SESSION_DISABLED ? "Trace unavailable" : headings[state] || "Trace";
  const [glyphName, glyphTone] = SESSION_DISABLED ? ["", ""] : glyphs[state] || ["", ""];
  setStatusGlyph(glyphName, glyphTone);
  if (leadEl) {
    leadEl.hidden = false;
    leadEl.textContent = lead;
  }
  if (ctaEl) {
    ctaEl.hidden = actions.primary == null;
    delete ctaEl.dataset.externalUrl;
    delete ctaEl.dataset.unlimited;
    ctaEl.textContent = actions.primary ? labels[actions.primary] : "";
    ctaEl.dataset.sessionAction = actions.primary || "";
    ctaEl.dataset.emphasis = actions.primary === "cancel" ? "tertiary" : "primary";
  }
  if (secondaryActionEl) {
    secondaryActionEl.hidden = actions.secondary == null;
    secondaryActionEl.textContent = actions.secondary ? labels[actions.secondary] : "";
    secondaryActionEl.dataset.sessionAction = actions.secondary || "";
    secondaryActionEl.dataset.emphasis = "secondary";
  }
  if (sessionHelpEl) {
    sessionHelpEl.hidden =
      SESSION_DISABLED || !credentialRecovery;
    sessionHelpEl.dataset.externalUrl = isLikelyIosExtensionUi
      ? TRACE_IOS_APP_CONNECT_URL
      : TRACE_HOME_URL;
    sessionHelpEl.textContent = isLikelyIosExtensionUi
      ? "Open Trace app"
      : "Open Trace to sign in";
  }
  // Saved filters and hiding by tag work without an account, so their
  // settings are there whenever Trace has finished checking for one.
  const settled = !SESSION_DISABLED && ["signed_out", "reconnect_required", "degraded"].includes(state);
  if (localSettingsEl) localSettingsEl.hidden = !settled;
  if (proSettingsEl) proSettingsEl.hidden = true;
  if (preferencesEl) preferencesEl.hidden = !settled;
  if (settled) applyProUiFromStorage();
  if (importEl) importEl.hidden = true;
  if (archiveLinksEl) archiveLinksEl.hidden = true;
  renderNativeImportContinuation(snapshot);
}

// E03, E04, E06, E07 (P28, UI-11): on iPhone every session state is drawn in the
// reader sheet's own layout (one primary button), never the older grey sheet.
function renderEarnedSessionState(snapshot, { heading, lead, glyph, primary }) {
  const state = snapshot?.state || "initializing";
  const section = document.getElementById("popup-earned-permission");
  // Connected: the reader view follows (requestKernelPopupState); keep what the
  // sheet already shows rather than flash a second message.
  if (state === "connected") {
    if (!section) return;
    const view = document.body.dataset.traceReaderView;
    if (["settings", "add-stories"].includes(view)) return;
    document.body.dataset.traceReaderView = "true";
    // A check drawn while Trace connected (the story or list placeholder) stays.
    if (!section.hidden && view !== "link" && document.body.dataset.tracePopupStateCode) return;
    section.hidden = false;
  } else if (!showAppLinkView()) {
    return;
  }
  const checking = ["initializing", "connecting", "verifying"].includes(state);
  const failed = state === "degraded" || state === "reconnect_required";
  setEarnedCopy({
    stateCode: `session-${state}`,
    glyph: checking ? "progress" : glyph[0],
    glyphTone: checking ? "progress" : failed ? "warning" : glyph[1],
    heading,
    lead: checking ? "" : lead,
  });
  setEarnedResult(failed ? "failure" : checking ? "checking" : "success", heading, checking ? "" : lead);
  configureEarnedActions(primary
    ? { label: primary.label, action: primary.action, emphasis: "primary" }
    : { hidden: true });
}

function showAppLinkView() {
  const section = document.getElementById("popup-earned-permission");
  if (!section) return false;
  closeReaderSubviews();
  document.body.dataset.traceReaderView = "link";
  section.hidden = false;
  for (const id of ["popup-import", "popup-cta", "popup-session-help", "popup-session-secondary", "popup-preferences"]) {
    const el = document.getElementById(id);
    if (el) el.hidden = true;
  }
  return true;
}

function renderAwaitingAppLink(snapshot) {
  if (!showAppLinkView()) return;
  const answer = appAccountAnswer(snapshot);
  const story = { kind: earnedCurrentPage?.kind === "story" ? "story" : "archive" };
  if (answer === "other_account") renderEarnedOtherAccount();
  else if (answer === "none") renderEarnedConnectAccount(story);
  else renderEarnedAccountUnreachable(story);
}

function sendKernelRuntimeMessage(message, onResponse) {
  if (USES_BROWSER_PROMISE_API) {
    try {
      Promise.resolve(ext.runtime.sendMessage(message)).then(
        (response) => onResponse(response),
        () => onResponse(null),
      );
    } catch {
      onResponse(null);
    }
    return;
  }
  try {
    ext.runtime.sendMessage(message, (response) => {
      const failed = Boolean(ext.runtime.lastError);
      onResponse(failed ? null : response);
    });
  } catch {
    onResponse(null);
  }
}

const KERNEL_SNAPSHOT_RETRY_DELAYS_MS = Object.freeze([180, 650]);
const KERNEL_SNAPSHOT_TRANSIENT_RETRY_LIMIT = 31;
const KERNEL_SNAPSHOT_REPLY_MS = 4_000;
let kernelSnapshotAttempt = 0;
let kernelSnapshotTransientAttempt = 0;
let kernelSnapshotProviderAttempt = 0;
let kernelSnapshotTimer = null;
let kernelSnapshotRequest = 0;
let sessionSequence = 0;
let sessionTaken = 0;
let sessionTakenAt = 0;

function nextSessionSequence() {
  sessionSequence += 1;
  return sessionSequence;
}

function sessionReplyTaken(sequence, response) {
  if (!kernelSnapshotSettles(response)) return;
  sessionTaken = Math.max(sessionTaken, sequence);
  sessionTakenAt = sessionSequence;
}

function settleKernelHandover() {
  if (!(EARNED_PERMISSION_ONBOARDING && isLikelyIosExtensionUi && earnedCurrentPage?.ok)) return false;
  kernelSnapshotTransientAttempt = 0;
  kernelSnapshotAttempt = 0;
  const story = { kind: earnedCurrentPage.kind === "story" ? "story" : "archive" };
  waitForAppAccount(story,
    { connected: kernelAccountConnected, other: kernelAccountOther, generalView: true, settled: "unreachable" });
  return true;
}

function requestKernelSnapshotAfter(delayMs) {
  if (kernelSnapshotTimer !== null) clearTimeout(kernelSnapshotTimer);
  kernelSnapshotTimer = setTimeout(() => {
    kernelSnapshotTimer = null;
    requestKernelSnapshot();
  }, delayMs);
}

function kernelAccountConnected(response) {
  kernelSnapshotProviderAttempt = 0;
  renderKernelSnapshot(response?.snapshot);
  requestKernelPopupState();
}

function kernelAccountOther(response) {
  kernelSnapshotProviderAttempt = 0;
  renderKernelSnapshot(response?.snapshot);
}

function requestKernelSnapshot() {
  if (kernelSnapshotTimer !== null) clearTimeout(kernelSnapshotTimer);
  kernelSnapshotTimer = null;
  kernelSnapshotRequest += 1;
  const request = kernelSnapshotRequest;
  const sequence = nextSessionSequence();
  let answered = false;
  let late = false;
  const deadline = setTimeout(() => {
    late = true;
    if (!answered && request === kernelSnapshotRequest && sessionTakenAt < sequence) takeKernelSnapshot(null);
  }, KERNEL_SNAPSHOT_REPLY_MS);
  sendKernelRuntimeMessage({ type: "TRACE_SESSION_GET_SNAPSHOT" }, (response) => {
    if (answered || (!late && request !== kernelSnapshotRequest)) return;
    if (sequence <= sessionTaken) return;
    if (!late) {
      answered = true;
      clearTimeout(deadline);
      sessionReplyTaken(sequence, response);
      takeKernelSnapshot(response);
      return;
    }
    if (!kernelSnapshotSettles(response)) return;
    answered = true;
    sessionReplyTaken(sequence, response);
    if (kernelSnapshotTimer !== null) clearTimeout(kernelSnapshotTimer);
    kernelSnapshotTimer = null;
    kernelSnapshotAttempt = 0;
    if (accountWait) takeAccountAnswer(accountWait, response);
    else takeKernelSnapshot(response);
  });
}

function kernelSnapshotSettles(response) {
  return Boolean(response) && !["unknown", "pending"].includes(appAccountAnswer(response.snapshot));
}

function takeKernelSnapshot(response) {
  if (!response) {
    const retryDelay = KERNEL_SNAPSHOT_RETRY_DELAYS_MS[kernelSnapshotAttempt];
    kernelSnapshotAttempt += 1;
    if (retryDelay !== undefined) {
      requestKernelSnapshotAfter(retryDelay);
      return;
    }
    if (settleKernelHandover()) return;
    renderKernelSnapshot({ state: "degraded", reason: "runtime_unavailable" });
    return;
  }
  kernelSnapshotAttempt = 0;
  const state = response?.snapshot?.state;
  const accountRead = isLikelyIosExtensionUi || response?.action !== undefined;
  const answer = accountRead && !SESSION_DISABLED ? appAccountAnswer(response?.snapshot) : "other";
  if (EARNED_PERMISSION_ONBOARDING && isLikelyIosExtensionUi &&
      ["unknown", "none", "refused", "other_account"].includes(answer)) {
    const story = { kind: earnedCurrentPage?.kind === "story" ? "story" : "archive" };
    waitForAppAccount(story,
      { connected: kernelAccountConnected, other: kernelAccountOther, generalView: true }, response);
    return;
  }
  if (answer === "unknown") {
    const retryDelay = APP_ACCOUNT_RETRY_DELAYS_MS[kernelSnapshotProviderAttempt];
    if (retryDelay !== undefined) {
      kernelSnapshotProviderAttempt += 1;
      renderKernelSnapshot({ state: "initializing", reason: "none" });
      requestKernelSnapshotAfter(retryDelay);
      return;
    }
  }
  kernelSnapshotProviderAttempt = 0;
  renderKernelSnapshot(response?.snapshot);
  if (state === "initializing" || state === "connecting" || state === "verifying") {
    if (kernelSnapshotTransientAttempt < KERNEL_SNAPSHOT_TRANSIENT_RETRY_LIMIT) {
      kernelSnapshotTransientAttempt += 1;
      requestKernelSnapshotAfter(kernelSnapshotTransientAttempt === 1 ? 250 : 1000);
      return;
    }
    settleKernelHandover();
    return;
  }
  kernelSnapshotTransientAttempt = 0;
  if (state === "connected") requestKernelPopupState();
}

function requestKernelPopupState() {
  sendKernelRuntimeMessage({ type: "TRACE_POPUP_GET_STATE" }, (state) => {
    if (
      !state ||
      state.ok !== true ||
      state.authState?.state !== "connected" ||
      kernelSessionState !== "connected"
    ) {
      return;
    }
    renderStatus({
      authState: state.authState,
      firstSaveSeen: state.firstSaveSeen === true,
      libraryCount:
        typeof state.libraryCount === "number" ? state.libraryCount : undefined,
      libraryLimit: accountLibraryLimit(state.libraryLimit),
      pro: typeof state.pro === "boolean" ? state.pro : undefined,
      activeTab: state.activeTab || undefined,
      capacity: state.capacity ?? null,
      nativeImport: state.nativeImport === true,
      keepACopy: state.keepACopy === true,
    });
    applyLocalUi(state.ao3SavedFiltersEnabled);
    applyProUi(
      state.pro,
      state.autoTrackEnabled,
      state.libraryInlayEnabled,
      state.hideReadEnabled,
      state.metadataImproveEnabled,
    );
    const localSettings = document.getElementById("popup-local-settings");
    const proSettings = document.getElementById("popup-pro-settings");
    const preferences = document.getElementById("popup-preferences");
    const importButton = document.getElementById("popup-import");
    if (localSettings) localSettings.hidden = false;
    if (proSettings) proSettings.hidden = false;
    if (preferences) preferences.hidden = false;
    if (importButton) restoreImportButton(importButton);
    updatePreferenceSummary();
    if (EARNED_PERMISSION_ONBOARDING) void renderReaderView(state);
  });
}

function closePopupStatusMenu(returnFocus = false) {
  const menu = document.getElementById("popup-earned-status-menu");
  const control = document.getElementById("popup-earned-status-control");
  if (menu) menu.hidden = true;
  if (control) control.setAttribute("aria-expanded", "false");
  if (returnFocus) control?.focus({ preventScroll: true });
}

function popupStatusErrorCopy(error) {
  if (error === "auth_expired" || error === "not_authenticated") return "Status wasn’t changed. Reconnect Trace, then try again.";
  if (error === "already_finished") return "This story is already Finished. Open Trace to change its finish date.";
  if (error === "already_dropped") return "This story is already Dropped. Your answer wasn’t saved.";
  if (error === "future_year") return "That year hasn’t started yet. Check your device’s date, then try again.";
  if (error === "free_limit_reached") return "Status wasn’t changed. Your Library is full.";
  if (error === "finish_qualification_disabled") return "Trace can’t mark stories finished from here right now. Open Trace to change the status.";
  return `${POPUP_FAILURE.heading}. ${POPUP_FAILURE.saveBody}`;
}

// Setting a status twice lands the same way, so any failure that isn't about
// the account, the Library limit or the request itself is retried.
function popupStatusRetryable(error) {
  return !["auth_expired", "not_authenticated", "free_limit_reached",
    "finish_qualification_disabled", "invalid_status_request", "already_finished", "already_dropped", "future_year"].includes(error);
}

function setPopupStatusError(copy) {
  const error = document.getElementById("popup-earned-status-error");
  if (!error) return;
  const text = document.getElementById("popup-earned-status-error-text");
  const glyph = document.getElementById("popup-earned-status-error-glyph");
  if (text) text.textContent = copy || "";
  if (glyph) glyph.replaceChildren(...(copy ? [popupGlyph("alert")] : []));
  error.hidden = !copy;
}

function announcePopupStatusChange(message) {
  const result = document.getElementById("popup-earned-result");
  if (!result) return;
  lastEarnedAnnouncement = `status-change\u0000${message}`;
  if (earnedAnnouncementTimer !== null) clearTimeout(earnedAnnouncementTimer);
  result.textContent = "";
  earnedAnnouncementTimer = setTimeout(() => {
    earnedAnnouncementTimer = null;
    result.textContent = message;
  }, 0);
}

function popupStatusEntry(entry) {
  return { entryId: entry.entryId, status: entry.status, readerStatus: entry.readerStatus,
    canonicalReaderStatus: entry.canonicalReaderStatus, chapters: entry.chapters };
}

function popupWhenReadChoices(now = new Date()) {
  const january = now.getMonth() === 0;
  const year = january ? now.getFullYear() - 1 : now.getFullYear();
  return [
    { label: "Just now", readEarlier: null },
    { label: january ? "Last year" : "Earlier this year", readEarlier: { year } },
    { label: "Longer ago", readEarlier: { beforeYear: year } },
  ];
}

function popupAsksWhenRead(state, status) {
  const work = state.activeWork;
  const current = recordStatusKey(work?.entry);
  return (status === "FINISHED" || status === "DROPPED") &&
    work?.askWhenRead === true && Number.isFinite(work.askWhenReadUntil) && Date.now() <= work.askWhenReadUntil &&
    current !== status && current !== "FINISHED";
}

async function pickPopupReaderStatus(state, status) {
  if (popupStatusPending) return;
  if (popupAsksWhenRead(state, status)) {
    showPopupWhenReadQuestion(state, status);
    return;
  }
  await choosePopupReaderStatus(state, status, null);
}

function showPopupWhenReadQuestion(state, status) {
  const menu = document.getElementById("popup-earned-status-menu");
  if (!menu) return;
  menu.replaceChildren();
  menu.setAttribute("aria-label", "When did you read it?");
  const title = document.createElement("p");
  title.className = "popup-earned-menu-title";
  title.setAttribute("aria-hidden", "true");
  title.textContent = "When did you read it?";
  menu.appendChild(title);
  const options = [...popupWhenReadChoices(), { label: "Cancel", cancel: true }];
  for (const option of options) {
    const item = document.createElement("button");
    item.type = "button";
    item.setAttribute("role", "menuitem");
    item.dataset.whenRead = option.cancel ? "cancel" : option.readEarlier ? (option.readEarlier.year ? "year" : "before") : "now";
    item.textContent = option.label;
    item.tabIndex = -1;
    item.addEventListener("click", (event) => {
      if (option.cancel) { openPopupStatusMenu(state, event.detail === 0); return; }
      void choosePopupReaderStatus(state, status, option.readEarlier);
    });
    menu.appendChild(item);
  }
  const first = menu.querySelector('[role="menuitem"]');
  if (first) {
    first.tabIndex = 0;
    first.focus({ preventScroll: true });
  }
  announcePopupStatusChange("When did you read it?");
}

function popupStatusChangeLabel(status, readEarlier) {
  const label = RECORD_STATUS_LABELS[status];
  if (status !== "FINISHED" || !readEarlier) return label;
  return readEarlier.year ? `${label}, in ${readEarlier.year}` : `${label}, before ${readEarlier.beforeYear}`;
}

function latestPopupWork(entryId) {
  return new Promise((resolve) => {
    setTimeout(() => resolve(null), 1500);
    sendKernelRuntimeMessage({ type: "TRACE_POPUP_GET_STATE" }, (reply) => {
      const work = reply?.ok === true ? reply.activeWork : null;
      resolve(work?.status === "saved" && work.entry?.entryId === entryId ? work : null);
    });
  });
}

async function choosePopupReaderStatus(state, nextStatus, readEarlier = null) {
  if (popupStatusPending) return;
  const entry = entryToChange(state.activeWork?.entry || {});
  const control = document.getElementById("popup-earned-status-control");
  const menu = document.getElementById("popup-earned-status-menu");
  setPopupStatusError("");
  popupStatusPending = true;
  if (control) control.disabled = true;
  menu?.querySelectorAll("button").forEach((item) => { item.disabled = true; });
  try {
    const response = await withPopupRetries(async () => {
      try {
        const tab = await queryActiveTab();
        if (!tab || !Number.isInteger(tab.id) || !entry.entryId) return { ok: false, error: "invalid_status_request" };
        return (await sendTabMessage(tab.id, {
          type: "TRACE_POPUP_SET_READER_STATUS",
          status: nextStatus,
          entry: popupStatusEntry(entry),
          ...(readEarlier ? { readEarlier } : {}),
        })) || { ok: false, error: "update_failed" };
      } catch (failure) {
        return { ok: false, error: failure?.message || "update_failed" };
      }
    }, popupStatusRetryable);
    if (!response || !response.ok) throw new Error(response?.error || "update_failed");
    // Finished goes to the last chapter, so show the place Trace saved.
    const saved = nextStatus === "FINISHED" ? await latestPopupWork(entry.entryId) : null;
    const place = saved?.entry?.chapters || entry.chapters;
    const chapters = place ? { ...place } : null;
    if (nextStatus === "READING" && recordStatusKey(entry) === "SAVED" &&
        chapters && (!Number.isInteger(chapters.current) || chapters.current <= 0)) chapters.current = 1;
    const { askWhenRead: _asked, askWhenReadUntil: _until, ...work } = state.activeWork;
    state.activeWork = { ...work, entry: { ...entry,
      canonicalReaderStatus: nextStatus, readerStatus: nextStatus, status: nextStatus,
      ...(chapters ? { chapters } : {}) } };
    closePopupStatusMenu();
    await renderReaderView(state);
    announcePopupStatusChange(`Status changed to ${popupStatusChangeLabel(nextStatus, readEarlier)}.`);
  } catch (failure) {
    const alreadySet = failure?.message === "already_finished" ? "FINISHED"
      : failure?.message === "already_dropped" ? "DROPPED" : null;
    if (alreadySet) {
      const latest = await latestPopupWork(entry.entryId);
      state.activeWork = latest || { ...state.activeWork, entry: { ...entry,
        canonicalReaderStatus: alreadySet, readerStatus: alreadySet, status: alreadySet } };
      await renderReaderView(state);
    }
    closePopupStatusMenu(true);
    const copy = popupStatusErrorCopy(failure?.message);
    setPopupStatusError(copy);
    announcePopupStatusChange(copy);
  } finally {
    popupStatusPending = false;
    if (control) control.disabled = false;
    menu?.querySelectorAll("button").forEach((item) => { item.disabled = false; });
  }
}

function openPopupStatusMenu(state, focusSelected = true) {
  const menu = document.getElementById("popup-earned-status-menu");
  const control = document.getElementById("popup-earned-status-control");
  if (!menu || !control) return;
  menu.replaceChildren();
  menu.setAttribute("aria-label", "Reading status");
  const selected = recordStatusKey(state.activeWork?.entry);
  for (const status of POPUP_STATUS_CHOICES) {
    const item = document.createElement("button");
    item.type = "button";
    item.setAttribute("role", "menuitemradio");
    item.setAttribute("aria-checked", String(status === selected));
    const choice = document.createElement("span");
    choice.className = "popup-earned-menu-choice";
    const dot = document.createElement("span");
    dot.className = "popup-earned-record-dot";
    dot.dataset.status = status;
    dot.setAttribute("aria-hidden", "true");
    const label = document.createElement("span");
    label.textContent = RECORD_STATUS_LABELS[status];
    choice.append(dot, label);
    item.appendChild(choice);
    item.tabIndex = status === (selected === "UNSET" ? POPUP_STATUS_CHOICES[0] : selected) ? 0 : -1;
    if (status === selected) {
      const check = document.createElement("span");
      check.className = "popup-earned-menu-check";
      check.setAttribute("aria-hidden", "true");
      check.appendChild(popupGlyph("menuCheck"));
      item.appendChild(check);
    }
    item.addEventListener("click", (event) => {
      if (status === selected) { closePopupStatusMenu(event.detail === 0); return; }
      void pickPopupReaderStatus(state, status);
    });
    menu.appendChild(item);
  }
  menu.onkeydown = (event) => {
    const items = [...menu.querySelectorAll('[role^="menuitem"]')];
    const index = items.indexOf(document.activeElement);
    let next = -1;
    if (event.key === "ArrowDown") next = (index + 1) % items.length;
    else if (event.key === "ArrowUp") next = (index - 1 + items.length) % items.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = items.length - 1;
    if (next < 0) return;
    event.preventDefault();
    items.forEach((item, position) => { item.tabIndex = position === next ? 0 : -1; });
    items[next].focus({ preventScroll: true });
  };
  menu.hidden = false;
  control.setAttribute("aria-expanded", "true");
  if (focusSelected) {
    (menu.querySelector('[aria-checked="true"]') || menu.firstElementChild)?.focus({ preventScroll: true });
  }
}

function showReaderSubview(view, title) {
  closePopupStatusMenu();
  document.body.dataset.traceReaderView = view;
  const section = document.getElementById("popup-earned-permission");
  const header = document.getElementById("popup-earned-settings-header");
  const titleEl = document.getElementById("popup-earned-settings-title");
  const addStories = document.getElementById("popup-add-stories");
  if (section) section.setAttribute("aria-labelledby", "popup-earned-settings-title");
  if (header) header.hidden = false;
  if (titleEl) titleEl.textContent = title;
  if (addStories) addStories.hidden = view !== "add-stories";
  resetSignOut();
  const signOut = document.getElementById("popup-sign-out");
  if (signOut) signOut.hidden = view !== "settings";
  renderAddStoriesRows();
  globalThis.__traceAo3HistoryImportPanel?.render?.();
  window.scrollTo?.(0, 0);
  document.getElementById("popup-earned-settings-back")?.focus({ preventScroll: true });
}

// Leaves Settings or Add stories without moving focus (a new state is drawn).
function closeReaderSubviews() {
  const header = document.getElementById("popup-earned-settings-header");
  const addStories = document.getElementById("popup-add-stories");
  const signOut = document.getElementById("popup-sign-out");
  const section = document.getElementById("popup-earned-permission");
  if (header) header.hidden = true;
  if (addStories) addStories.hidden = true;
  resetSignOut();
  if (signOut) signOut.hidden = true;
  if (section) section.setAttribute("aria-labelledby", "popup-earned-heading");
  const settingsRow = document.getElementById("popup-settings-add-row");
  if (settingsRow) settingsRow.hidden = true;
}

function showPopupSettings() {
  const preferences = document.getElementById("popup-preferences");
  if (preferences) { preferences.hidden = false; preferences.open = true; }
  showReaderSubview("settings", "Settings");
}

function showAddStories() {
  const from = document.body.dataset.traceReaderView;
  addStoriesReturnTo = from === "settings" ? "settings" : "true";
  placeImportInReaderView();
  showReaderSubview("add-stories", "Add stories to Trace");
}

function hidePopupSettings() {
  document.body.dataset.traceReaderView = "true";
  closeReaderSubviews();
  globalThis.__traceAo3HistoryImportPanel?.render?.();
  document.getElementById("popup-earned-settings-row")?.focus({ preventScroll: true });
}

function readerViewBack() {
  const view = document.body.dataset.traceReaderView;
  if (view === "add-stories" && addStoriesReturnTo === "settings") {
    showPopupSettings();
    document.getElementById("popup-settings-add-row")?.focus({ preventScroll: true });
    return;
  }
  if (view === "add-stories") {
    document.body.dataset.traceReaderView = "true";
    closeReaderSubviews();
    globalThis.__traceAo3HistoryImportPanel?.render?.();
    document.getElementById("popup-earned-add-row")?.focus({ preventScroll: true });
    return;
  }
  hidePopupSettings();
}

document.getElementById("popup-earned-settings-back")?.addEventListener("click", readerViewBack);
document.getElementById("popup-earned-add-row")?.addEventListener("click", showAddStories);
document.getElementById("popup-settings-add-row")?.addEventListener("click", showAddStories);
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (document.body.dataset.traceHideTags) {
    event.preventDefault();
    closeHiddenTags();
    return;
  }
  const menu = document.getElementById("popup-earned-status-menu");
  if (menu && !menu.hidden) { event.preventDefault(); closePopupStatusMenu(true); }
  else if (["settings", "add-stories"].includes(document.body.dataset.traceReaderView)) {
    event.preventDefault();
    readerViewBack();
  }
});

// E07 (P28, UI-11): signing Safari out sits at the foot of Settings, says what it
// does, and asks once more before it happens.
function resetSignOut() {
  const ask = document.getElementById("popup-sign-out-ask");
  const question = document.getElementById("popup-sign-out-question");
  const confirm = document.getElementById("popup-sign-out-confirm");
  if (ask) ask.hidden = false;
  if (question) question.hidden = true;
  if (confirm) confirm.hidden = true;
  for (const id of ["popup-sign-out-yes", "popup-sign-out-cancel"]) {
    const button = document.getElementById(id);
    if (button) button.disabled = false;
  }
}

document.getElementById("popup-sign-out-ask")?.addEventListener("click", () => {
  document.getElementById("popup-sign-out-ask").hidden = true;
  document.getElementById("popup-sign-out-confirm").hidden = false;
  const question = document.getElementById("popup-sign-out-question");
  question.hidden = false;
  question.focus({ preventScroll: true });
});
document.getElementById("popup-sign-out-cancel")?.addEventListener("click", () => {
  resetSignOut();
  document.getElementById("popup-sign-out-ask")?.focus({ preventScroll: true });
});
document.getElementById("popup-sign-out-yes")?.addEventListener("click", (event) => {
  const yes = event.currentTarget;
  const cancel = document.getElementById("popup-sign-out-cancel");
  yes.disabled = true;
  if (cancel) cancel.disabled = true;
  runSessionAction("disconnect", yes, () => {
    yes.disabled = false;
    if (cancel) cancel.disabled = false;
  });
});

function renderPageReconnect() {
  stopStoryConfirmation();
  closePopupStatusMenu();
  setEarnedCopy({ stateCode: "reconnect-page", glyph: "alert", glyphTone: "warning",
    heading: POPUP_FAILURE.heading,
    lead: "Nothing changed. Reload the page to try again." });
  setEarnedResult("failure", `${POPUP_FAILURE.heading}.`, "Nothing changed. Reload the page to try again.");
  configureEarnedActions({ label: "Reload page", action: "reconnect_page", emphasis: "primary" });
  const importButton = document.getElementById("popup-import");
  if (importButton) importButton.hidden = true;
  const control = document.getElementById("popup-earned-status-control");
  if (control) control.hidden = true;
  const progress = document.getElementById("popup-earned-progress");
  if (progress) progress.hidden = true;
}

async function reloadDisconnectedPage() {
  configureEarnedActions({ label: "Reloading…", disabled: true });
  try {
    const tab = await queryActiveTab();
    if (!Number.isInteger(tab?.id) || !classifyEarnedPage(tab.url).ok) throw new Error("no_page");
    popupReloadedTabIds.add(tab.id);
    await extensionPromiseCall(ext.tabs, "reload", [tab.id]);
    requestKernelPopupState();
    for (const ms of [500, 1500, 3000]) setTimeout(requestKernelPopupState, ms);
  } catch {
    renderPageReconnect();
  }
}

// A typed comment or search would be lost on reload, so Trace reloads by
// itself only when it can see the page holds no typed text.
async function pageHasTypedText(tabId) {
  try {
    const results = await extensionPromiseCall(ext.scripting, "executeScript", [{
      target: { tabId },
      func: () => Array.from(document.querySelectorAll(
        "textarea, input:not([type]), input[type='text'], input[type='search'], input[type='email'], " +
          "[contenteditable]:not([contenteditable='false'])",
      )).some((field) => String(field.value ?? field.textContent ?? "").trim() !== ""),
    }]);
    return !(Array.isArray(results) && results[0] && results[0].result === false);
  } catch {
    return true;
  }
}

// The page stopped answering (after an update, or from the back-forward
// cache). Ask again, then reload it once without asking, before saying so.
// "Stopped answering" only means no answer within 1.5 s, so a page that is
// still loading, or that this popup has already reloaded, isn't reloaded by
// itself: the reader gets the Reload page button.
async function recoverLostPage(state) {
  if (lostPageRecovery) {
    if (lostPageRecovery.settling) renderEarnedCheckingLibrary();
    else renderPageReconnect();
    return;
  }
  const recovery = { settling: true };
  lostPageRecovery = recovery;
  renderEarnedCheckingLibrary();
  await popupPause(LOST_PAGE_REREAD_MS);
  if (lostPageRecovery !== recovery) return;
  const again = await readActiveStoryIdentity();
  if (lostPageRecovery !== recovery) return;
  if (!again?.pageUnavailable) {
    recovery.settling = false;
    void renderReaderView(state);
    return;
  }
  try {
    const tab = await queryActiveTab();
    if (!Number.isInteger(tab?.id) || !classifyEarnedPage(tab.url).ok) throw new Error("no_page");
    if (tab.status === "loading") throw new Error("page_loading");
    if (popupReloadedTabIds.has(tab.id)) throw new Error("already_reloaded");
    if (await pageHasTypedText(tab.id)) throw new Error("typed_text");
    if (lostPageRecovery !== recovery) return;
    // One last ask just before reloading: the page may have answered by now.
    const last = await readActiveStoryIdentity();
    if (lostPageRecovery !== recovery) return;
    if (!last?.pageUnavailable) {
      recovery.settling = false;
      void renderReaderView(state);
      return;
    }
    popupReloadedTabIds.add(tab.id);
    await extensionPromiseCall(ext.tabs, "reload", [tab.id]);
  } catch {
    recovery.settling = false;
    if (lostPageRecovery === recovery) renderPageReconnect();
    return;
  }
  for (const ms of [500, 1500, 3000]) setTimeout(requestKernelPopupState, ms);
  setTimeout(() => {
    recovery.settling = false;
    if (lostPageRecovery === recovery) requestKernelPopupState();
  }, LOST_PAGE_RELOAD_SETTLE_MS);
}

const TRACE_ENTRY_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The same story link the page's story sheet uses (collector.js storyTraceAppUrl).
function storyInTraceUrl(entry) {
  const entryId = typeof entry?.entryId === "string" ? entry.entryId.trim() : "";
  const known = TRACE_ENTRY_ID_PATTERN.test(entryId);
  if (isLikelyIosExtensionUi) {
    return known ? `traceauth://open?destination=story&entryId=${entryId.toLowerCase()}` : TRACE_IOS_APP_LIBRARY_URL;
  }
  if (!known) return TRACE_HOME_URL;
  const url = new URL(TRACE_HOME_URL);
  url.searchParams.set("panel", "details");
  url.searchParams.set("entryId", entryId);
  return url.toString();
}

function setReaderOpen(label, url) {
  const button = document.getElementById("popup-earned-open");
  if (!button) return;
  button.hidden = !label;
  button.textContent = label || "";
  button.onclick = label ? () => openTraceApp(url) : null;
}

async function renderReaderView(state) {
  const section = document.getElementById("popup-earned-permission");
  if (!section) return;
  if (!["settings", "add-stories"].includes(document.body.dataset.traceReaderView)) {
    document.body.dataset.traceReaderView = "true";
  }
  section.hidden = false;
  const setupResult = document.getElementById("popup-earned-result");
  if (setupResult) setupResult.hidden = false;
  const activeTab = state.activeTab || { kind: "unknown" };
  const importButton = document.getElementById("popup-import");
  const site = activeTab.site === "ffn" ? "FanFiction.net" : activeTab.site === "ao3" ? "AO3" : null;
  const story = { ok: true, site: site || "AO3" };

  const identity = ["supported_story", "supported_archive"].includes(activeTab.kind)
    ? await readActiveStoryIdentity() : null;
  if (identity?.pageUnavailable) { void recoverLostPage(state); return; }
  const storySaved = activeTab.kind === "supported_story" && state.activeWork?.status === "saved";
  if (state.capacity?.blocked === true && !storySaved) {
    stopStoryConfirmation();
    renderEarnedLibraryFull(activeTab.kind === "supported_story");
    if (importButton) importButton.hidden = true;
    return;
  }
  if (activeTab.kind === "supported_story") {
    if (state.activeWork?.status === "saved" && earnedSetupFinishedOnStory) {
      stopStoryConfirmation();
      renderEarnedSaved(story, state.activeWork, identity, true);
      return;
    }
    if (state.activeWork?.status === "saved") {
      const line = recordLine(state.activeWork.entry);
      setEarnedCopy({
        stateCode: "in-library",
        heading: identity?.title || "This story",
        record: { heading: true, byline: storyByline(identity, story), label: "", status: line.key },
        returning: true,
        importable: false,
      });
      setReaderOpen("Open in Trace", storyInTraceUrl(state.activeWork.entry));
      readerAddStoriesOffered = false;
      renderAddStoriesRows();
      const progressEl = document.getElementById("popup-earned-progress");
      if (progressEl) {
        // A later chapter couldn't reach Trace yet; the saved place would be out of date.
        // Offline it waits for the connection; online, Trace couldn't be reached yet.
        const waitingLine = navigator.onLine === false ? "Will save when online" : "Will save soon";
        const place = state.activeWorkWaitingToSave === true ? waitingLine : line.place;
        progressEl.textContent = place || "";
        progressEl.hidden = !place;
      }
      setEarnedResult("success", "", "");
      const control = document.getElementById("popup-earned-status-control");
      const settings = document.getElementById("popup-earned-settings-row");
      const status = RECORD_STATUS_LABELS[recordStatusKey(state.activeWork.entry)];
      if (control) {
        control.hidden = false;
        control.setAttribute("aria-label", `Reading status: ${status}`);
        const dot = document.createElement("span");
        dot.className = "popup-earned-record-dot";
        dot.dataset.status = line.key;
        dot.setAttribute("aria-hidden", "true");
        const label = document.createElement("span");
        label.textContent = status;
        const chevron = popupSvg("0 0 10 7");
        popupSvgShape(chevron, "path", { d: "M1 1.5 5 5.5l4-4" });
        control.replaceChildren(dot, label, chevron);
      }
      if (settings) settings.hidden = false;
      const menu = document.getElementById("popup-earned-status-menu");
      if (menu) menu.hidden = true;
      if (control) {
        control.setAttribute("aria-expanded", "false");
        control.onclick = (event) => openPopupStatusMenu(state, event.detail === 0);
      }
      if (settings) settings.onclick = showPopupSettings;
      configureEarnedActions({ hidden: true });
      freePlanSlots.reader = true;
      renderFreePlanLines();
      return;
    }
    if (state.activeStoryUnavailable === true) {
      stopStoryConfirmation();
      renderEarnedUnavailable(story);
      if (importButton) importButton.hidden = true;
      return;
    }
    if (state.autoTrackEnabled !== false) {
      renderEarnedAccessPending(story);
      if (importButton) importButton.hidden = true;
      watchForConfirmedStory(story, {
        saved: (work, found, already) => renderEarnedSaved(story, work, found?.title ? found : identity, already),
        delayed: () => renderEarnedDelayed(story),
        unavailable: () => renderEarnedUnavailable(story),
        connect: () => resolveAccountForStory({ kind: "story" }, requestKernelPopupState),
      });
      return;
    }
    renderPopupSaveStory({ identity, story }, "ready");
    return;
  }
  const onArchive = activeTab.kind === "supported_archive" || activeTab.kind === "blocked_archive";
  const awaitingFirstStory = activeTab.kind === "supported_archive" && state.firstSaveSeen !== true;
  const heading = awaitingFirstStory
    ? FIRST_TAP_WORDS.listReadyHeading
    : onArchive ? "Trace is on here" : "Trace works on AO3 and FanFiction.net";
  const lead = awaitingFirstStory
    ? FIRST_TAP_WORDS.listReadyBody
    : onArchive
      ? "Any story you open here is saved to your Library, and story lists show which ones are already in your Library."
      : "Open a story there and Trace will save the chapter you’re on.";
  setEarnedCopy({
    stateCode: awaitingFirstStory ? "open-a-story" : onArchive ? "on-list" : "other-site",
    heading,
    lead,
    returning: true,
    importable: activeTab.kind === "supported_archive",
  });
  // E03 (P3, UI-12): a list page always has a way into the app. The imports are
  // offered here (and in Settings), never on a story already in the Library.
  setReaderOpen(onArchive && !awaitingFirstStory ? "Open Trace" : "",
    isLikelyIosExtensionUi ? TRACE_IOS_APP_LIBRARY_URL : TRACE_HOME_URL);
  readerAddStoriesOffered = true;
  renderAddStoriesRows();
  const listControl = document.getElementById("popup-earned-status-control");
  if (listControl) listControl.hidden = true;
  const listProgress = document.getElementById("popup-earned-progress");
  if (listProgress) listProgress.hidden = true;
  const listSettings = document.getElementById("popup-earned-settings-row");
  if (listSettings) {
    listSettings.hidden = !(onArchive && !awaitingFirstStory);
    listSettings.onclick = showPopupSettings;
  }
  setEarnedResult("success", heading + ".", "");
  configureEarnedActions({ hidden: true });
  freePlanSlots.reader = !awaitingFirstStory;
  renderFreePlanLines();
}

function bindPreferenceControls() {
  const controls = [
    ["pref-auto-track", PREF_AUTO_TRACK_KEY],
    ["pref-library-inlay", PREF_LIBRARY_INLAY_KEY],
    ["pref-hide-read", PREF_HIDE_READ_KEY],
    ["pref-ao3-saved-filters", PREF_AO3_SAVED_FILTERS_KEY],
    ["pref-metadata-improve", PREF_METADATA_IMPROVE_KEY],
  ];
  for (const [id, key] of controls) {
    const input = document.getElementById(id);
    if (!input) continue;
    input.addEventListener("change", () => {
      ext.storage.local.set({ [key]: input.checked,
        ...(key === PREF_AUTO_TRACK_KEY ? { prefAutoTrackSetAt: Date.now() } : {}) });
      updatePreferenceSummary();
    });
  }
  bindHiddenTags();
  bindKeepACopyControls();
}

let popupSaveStoryContext = null;

// The save went to the page and no answer came back, so it may have landed.
function popupSaveOutcomeUnknown(error) {
  return error === "page_unavailable" || error === "unavailable";
}

function popupSaveFailure(error) {
  if (popupSaveOutcomeUnknown(error)) {
    return { title: FIRST_TAP_WORDS.unconfirmedHeading, detail: FIRST_TAP_WORDS.unconfirmedBody };
  }
  if (error === "free_limit_reached") return { title: "Your Library is full", detail: "This story wasn’t added." };
  if (error === "auth_expired" || error === "not_authenticated") {
    return { title: "Trace needs to reconnect", detail: "Nothing changed. Open Trace to reconnect." };
  }
  return { title: POPUP_FAILURE.heading, detail: POPUP_FAILURE.saveBody };
}

// Only errors where the save never reached Trace, or Trace turned it away
// before saving, are sent again: an unknown outcome is never re-sent.
function popupSaveRetryable(error) {
  return error === "rate_limited" || error === "no_active_tab" || error === "message_unavailable";
}

function renderPopupSaveStory(context, phase, error = "") {
  popupSaveStoryContext = context;
  const { identity, story } = context;
  const failed = phase === "failed";
  setEarnedCopy({
    stateCode: phase === "saving" ? "auto-save-off-saving" : failed ? "auto-save-off-failed" : "auto-save-off",
    heading: FIRST_TAP_WORDS.automaticSavingOffHeading,
    record: { title: identity?.title || "This story", byline: storyByline(identity, story),
      label: "Not in your Library", status: "SAVED" },
    failure: failed ? popupSaveFailure(error) : null,
  });
  if (phase === "saving") {
    setEarnedResult("checking", "Saving this story.", "");
    configureEarnedActions(
      { label: "Saving…", action: "", disabled: true, emphasis: "primary" },
      { label: FIRST_TAP_WORDS.turnAutomaticSavingOn, action: "enable_auto_track", emphasis: "tertiary" },
    );
    return;
  }
  setEarnedResult(failed ? "failure" : "checking", failed ? `${popupSaveFailure(error).title}.` : "",
    failed ? popupSaveFailure(error).detail : "");
  // An unknown outcome is checked, never sent again: Check again reads the
  // Library and shows either the saved story or "Save this story".
  const primary = failed && popupSaveOutcomeUnknown(error)
    ? { label: FIRST_TAP_WORDS.checkAgain, action: "check_save", emphasis: "primary" }
    : { label: failed ? "Try again" : "Save this story", action: "save_story", emphasis: "primary" };
  configureEarnedActions(
    primary,
    { label: FIRST_TAP_WORDS.turnAutomaticSavingOn, action: "enable_auto_track", emphasis: "tertiary" },
  );
}

async function saveStoryFromPopup() {
  if (popupStorySavePending) return;
  popupStorySavePending = true;
  const context = popupSaveStoryContext || { identity: null, story: { ok: true, site: "AO3" } };
  renderPopupSaveStory(context, "saving");
  try {
    let tab = null;
    const response = await withPopupRetries(async () => {
      try {
        tab = await queryActiveTab();
        if (!tab || !Number.isInteger(tab.id)) return { ok: false, error: "no_active_tab" };
        return (await sendTabMessage(tab.id, { type: "TRACE_POPUP_QUICK_ADD" })) || { ok: false, error: "save_failed" };
      } catch (failure) {
        return { ok: false, error: failure?.message || "save_failed" };
      }
    }, popupSaveRetryable);
    if (!response || !response.ok) throw new Error(response?.error || "save_failed");
    const story = classifyEarnedPage(tab.url);
    watchForConfirmedStory(story, {
      saved: () => { popupStorySavePending = false; requestKernelPopupState(); },
      delayed: () => { popupStorySavePending = false; renderEarnedDelayed(story); },
      unavailable: () => { popupStorySavePending = false; renderEarnedUnavailable(story); },
      connect: () => { popupStorySavePending = false; resolveAccountForStory(story, requestKernelPopupState); },
    });
  } catch (failure) {
    popupStorySavePending = false;
    renderPopupSaveStory(context, "failed", failure?.message || "save_failed");
  }
}

async function enableAutomaticSavingFromPopup() {
  await earnedStorageSet({ [PREF_AUTO_TRACK_KEY]: true, prefAutoTrackSetAt: Date.now() });
  const input = document.getElementById("pref-auto-track");
  if (input) input.checked = true;
  const tab = await queryActiveTab();
  if (Number.isInteger(tab?.id)) {
    await sendTabMessage(tab.id, { type: "TRACE_SCHEDULE_AUTO_TRACK" });
  }
  requestKernelPopupState();
}

function bindEarnedActionButtons() {
  for (const button of [
    document.getElementById("popup-earned-primary"),
    document.getElementById("popup-earned-secondary"),
  ]) {
    if (!button || button.dataset.traceBound === "true") continue;
    button.dataset.traceBound = "true";
    button.addEventListener("click", () => runEarnedAction(button));
  }
}

function runEarnedAction(button) {
  const action = button.dataset.earnedAction;
  if (action === "prepare") void prepareEarnedPermissionFlow();
  if (action === "allow_and_add") void allowAccessAndAddEarnedStory();
  if (action === "reconnect_page") void reloadDisconnectedPage();
  if (action === "reload_to_verify") void reloadEarnedStory();
  if (action === "close") window.close();
  if (action === "check_story") void checkConfirmedStory();
  if (action === "first_tap_open") {
    holdFirstTapButton(button, (look) => firstTapLook("open", look), FIRST_TAP_WORDS.checking,
      (look) => resendFirstTapLook("open", look));
  }
  if (action === "first_tap_save") holdFirstTapButton(button, (look) => sendFirstTapSave(look));
  if (action === "first_tap_check") {
    holdFirstTapButton(button, (look) => firstTapLook("check", look), FIRST_TAP_WORDS.checking,
      (look) => resendFirstTapLook("check", look));
  }
  if (action === "first_tap_allow") askForStorySites();
  if (action === "first_tap_access_check") {
    holdFirstTapButton(button, (look) => void observeStorySiteAccess("access_check", { look }), FIRST_TAP_WORDS.checking,
      (look) => void observeStorySiteAccess("access_check", { look }, { freshPort: true }));
  }
  if (action === "first_tap_show_ask" || action === "first_tap_show_full_ask") {
    if (action === "first_tap_show_ask") firstTapAccess = null;
    firstTapFullAskWanted = true;
    drawFirstTap();
    focusFirstTapAsk();
  }
  if (action === "first_tap_automatic_saving_on") {
    holdFirstTapButton(button, (look) => void turnOnAutomaticSavingFromFirstTap(look));
  }
  if (action === "save_story") void saveStoryFromPopup();
  if (action === "check_save") requestKernelPopupState();
  if (action === "enable_auto_track") void enableAutomaticSavingFromPopup();
  if (action === "open_app") openTraceApp(isLikelyIosExtensionUi ? TRACE_IOS_APP_LIBRARY_URL : TRACE_HOME_URL);
  if (action === "open_upgrade") void openUnlimited();
  if (action === "open_connect") openTraceApp(TRACE_IOS_APP_CONNECT_URL);
  if (action === "connect_account") retryAppAccount();
  if (typeof action === "string" && action.startsWith("session:")) runSessionAction(action.slice(8), button);
  if (action === "check_link") {
    const sequence = nextSessionSequence();
    sendKernelRuntimeMessage({ type: "TRACE_SESSION_ACTION", action: "connect" }, (response) => {
      sessionReplyTaken(sequence, response);
      if (response?.snapshot) renderKernelSnapshot(response.snapshot);
      if (response?.snapshot?.state === "connected") requestKernelPopupState();
    });
  }
}

function connectFoundNoWebsiteSignIn(action, snapshot) {
  return (action === "connect" || action === "reconnect") &&
    !isLikelyIosExtensionUi &&
    snapshot?.state === "signed_out" &&
    snapshot?.reason === "credential_absent";
}

function showCheckingWhileConnecting(action) {
  if ((action !== "connect" && action !== "reconnect") || isLikelyIosExtensionUi) return false;
  renderKernelSnapshot({ state: "connecting", reason: "none" });
  const ctaEl = document.getElementById("popup-cta");
  if (ctaEl) ctaEl.hidden = true;
  return true;
}

function initializeKernelPopup() {
  if (kernelPopupInitialized) return;
  kernelPopupInitialized = true;
  if (EARNED_PERMISSION_ONBOARDING) bindEarnedActionButtons();
  renderKernelSnapshot({ state: "initializing", reason: "none" });
  for (const actionControl of [
    document.getElementById("popup-cta"),
    document.getElementById("popup-session-secondary"),
  ]) {
    actionControl?.addEventListener("click", (event) => {
      const action = actionControl.dataset.sessionAction;
      if (!action) return;
      event.preventDefault();
      runSessionAction(action, actionControl);
    });
  }
  requestKernelSnapshot();
}

// onDone runs once the action has an answer (or none came), so a control that
// held itself disabled can be used again if the sheet stayed where it was.
function runSessionAction(action, actionControl, onDone = null) {
  if (actionControl.getAttribute("aria-disabled") === "true") return;
  actionControl.setAttribute("aria-disabled", "true");
  const sequence = nextSessionSequence();
  const showsChecking = showCheckingWhileConnecting(action);
  sendKernelRuntimeMessage(
    { type: "TRACE_SESSION_ACTION", action },
    (response) => {
      actionControl.removeAttribute("aria-disabled");
      if (!response) {
        if (showsChecking) requestKernelSnapshot();
        onDone?.();
        return;
      }
      sessionReplyTaken(sequence, response);
      renderKernelSnapshot(response?.snapshot);
      onDone?.();
      if (response?.snapshot?.state === "connected") requestKernelPopupState();
      else if (response?.traceOpened !== true && connectFoundNoWebsiteSignIn(action, response?.snapshot)) {
        openTraceApp(TRACE_HOME_URL);
      }
    },
  );
}

for (const id of ["popup-cta", "popup-session-help"]) {
  document.getElementById(id)?.addEventListener("click", (event) => {
    const control = event.currentTarget;
    const url = control.dataset.externalUrl;
    if (!url) return;
    event.preventDefault();
    if (control.dataset.unlimited === "1") void openUnlimited(url);
    else openTraceApp(url);
  });
}

function openTraceApp(url) {
  if (isTraceAppLink(url)) {
    void openTraceAppLink(url);
    return;
  }
  try {
    if (ext.tabs?.create) {
      void extensionPromiseCall(ext.tabs, "create", [{ url }]).catch(() => {
        window.location.href = url;
      });
    } else {
      window.location.href = url;
    }
  } catch {
  }
}

function isTraceAppLink(url) {
  return typeof url === "string" && url.startsWith("traceauth:");
}

async function openTraceAppLink(url) {
  try {
    const tabs = await extensionPromiseCall(ext.tabs, "query", [{ active: true, currentWindow: true }]);
    const tab = Array.isArray(tabs) ? tabs[0] : null;
    if (Number.isInteger(tab?.id)) {
      await extensionPromiseCall(ext.tabs, "update", [tab.id, { url }]);
      return;
    }
  } catch {
  }
  try {
    window.location.href = url;
  } catch {
  }
}

function activateKernelPopupAfterEarnedPermission() {
  earnedPreparedContext = null;
  earnedAwaitingStory = null;
  if (kernelPopupInitialized) return;
  delete document.body.dataset.traceEarnedPermission;
  const section = document.getElementById("popup-earned-permission");
  if (section) section.hidden = true;
  initializeKernelPopup();
}

if (EARNED_PERMISSION_ONBOARDING) {
  void initializeEarnedPermissionFlow();
} else if (KERNEL_SESSION_ACTIVE || SESSION_DISABLED) {
  initializeKernelPopup();
} else {
readAndRender();

try {
  ext.runtime.sendMessage({ type: "TRACE_POPUP_OPEN" }, () => {
    if (ext.runtime.lastError) {
    }
    readAndRender();
    fetchPopupState();
  });
} catch {
}

ext.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (
    changes[STATUS_KEY] ||
    changes[TRACE_FIRST_SAVE_SEEN_KEY] ||
    changes[TRACE_LIBRARY_COUNT_KEY]
  ) {
    readAndRender();
  }
  if (
    changes[TRACE_USER_PRO_KEY] ||
    changes[PREF_AUTO_TRACK_KEY] ||
    changes[PREF_LIBRARY_INLAY_KEY] ||
    changes[PREF_HIDE_READ_KEY] ||
    changes[PREF_AO3_SAVED_FILTERS_KEY] ||
    changes[PREF_METADATA_IMPROVE_KEY]
  ) {
    applyProUiFromStorage();
  }
  // Changed on a page, or in another window. The popup's own change is already drawn.
  if (changes[HIDDEN_TAGS_KEY] && JSON.stringify(changes[HIDDEN_TAGS_KEY].newValue) !== JSON.stringify(hiddenTags)) {
    readHiddenTags(changes[HIDDEN_TAGS_KEY].newValue);
  }
  if (changes[PREF_KEEP_A_COPY_KEY]) renderKeepACopy();
});

}

const importBtn = document.getElementById("popup-import");
if (importBtn) {
  setImportInitial(importBtn);
  importBtn.addEventListener("click", () => {
    runImport(importBtn);
  });
}

bindPreferenceControls();

if (KERNEL_SESSION_ACTIVE && !isLikelyIosExtensionUi && !EARNED_PERMISSION_ONBOARDING && globalThis.TraceArchiveAccess) {
  const section = document.getElementById("popup-host-access");
  const button = document.getElementById("popup-host-access-allow");
  const result = document.getElementById("popup-host-access-result");
  let access = [];
  let selected = null;
  let requesting = false;
  TraceArchiveAccess.watchPopup();
  const renderAccess = items => {
    access = Array.isArray(items) ? items : [];
    const missing = access.filter(item => item.granted === false);
    selected = missing[0] || null;
    section.hidden = !selected;
    if (!selected) {
      delete document.body.dataset.traceHostAccess;
      return;
    }
    document.body.dataset.traceHostAccess = "missing";
    document.getElementById("popup-host-access-lead").textContent = `Allow site access so Trace can save stories and keep your place on ${selected.label} without opening this popup each time.`;
    button.textContent = `Allow Trace on ${selected.label}`;
    button.disabled = requesting;
  };
  TraceArchiveAccess.onChanged(items => renderAccess(items));
  void TraceArchiveAccess.read().then(response => { if (response?.ok) renderAccess(response.access); }, () => {});
  button.addEventListener("click", () => {
    if (!selected || requesting) return;
    const pending = TraceArchiveAccess.request();
    requesting = true;
    button.disabled = true;
    result.textContent = "";
    void pending.catch(() => {});
    window.close();
  });
}
