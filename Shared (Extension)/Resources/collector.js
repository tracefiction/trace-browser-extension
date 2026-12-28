(function () {
if (globalThis.__traceCollectorReconnect) {
  globalThis.__traceCollectorReconnect(true);
  return;
}
// COLLECTOR_CORE_START
const ext = globalThis.browser ?? globalThis.chrome;
const PRIVATE_TAG_DISPLAY_LIMIT = 3;
const TRACE_FIRST_STORY_FOCUS_ADD_MESSAGE = "TRACE_FIRST_STORY_FOCUS_ADD";
const TRACE_POPUP_QUICK_ADD_MESSAGE = "TRACE_POPUP_QUICK_ADD";
const TRACE_POPUP_SET_READER_STATUS_MESSAGE = "TRACE_POPUP_SET_READER_STATUS";
const TRACE_IOS_PENDING_FIRST_STORY_GET_MESSAGE = "TRACE_IOS_PENDING_FIRST_STORY_GET";
const TRACE_IOS_PENDING_FIRST_STORY_CLEAR_MESSAGE = "TRACE_IOS_PENDING_FIRST_STORY_CLEAR";
const TRACE_CONNECT_AND_SAVE_MESSAGE = "TRACE_CONNECT_AND_SAVE";
const TRACE_STORY_IDENTITY_MESSAGE = "TRACE_STORY_IDENTITY_GET";
const TRACE_IOS_AUTH_REFRESH_REQUEST_MESSAGE = "TRACE_IOS_AUTH_REFRESH_REQUEST";
const TRACE_SESSION_MODE = globalThis.TRACE_SESSION_MODE;
const KERNEL_SESSION_ACTIVE = TRACE_SESSION_MODE === "kernel";
const TRACE_EARNED_PERMISSION_GATE_ACTIVE =
  globalThis.TRACE_IOS_EARNED_PERMISSION_ONBOARDING?.registrationMode ===
  "static";
const TRACE_EARNED_PERMISSION_READY_EVENT =
  "trace-earned-permission-ready";
const TRACE_WEB_HOME_URL = configuredTraceWebHomeUrl();
const TRACE_WEB_UPGRADE_URL = traceUpgradeUrl();
const TRACE_IOS_APP_UNLIMITED_URL = "traceauth://open?destination=unlimited";
const TRACE_IOS_APP_LIBRARY_URL = "traceauth://open?destination=library";
const FIRST_STORY_FOCUS_MAX_ATTEMPTS = 30;
const FIRST_STORY_FOCUS_RETRY_MS = 150;
const FIRST_STORY_SAVE_TIMEOUT_MS = 18_000;
const COLLECTOR_MESSAGE_TIMEOUT_MS = 20_000;
const KERNEL_PROJECTION_RETRY_DELAYS_MS = [250, 750, 2_000, 5_000];
const TRACE_CAPACITY_NOTICE_ATTR = "data-trace-capacity-notice";

function configuredTraceWebHomeUrl() {
  var configured =
    typeof globalThis.TRACE_EXTENSION_WEB_ORIGIN === "string"
      ? globalThis.TRACE_EXTENSION_WEB_ORIGIN.trim()
      : "";
  try {
    return new URL(configured || "https://tracefiction.com").origin + "/";
  } catch (_) {
    return "https://tracefiction.com/";
  }
}

function traceUpgradeUrl() {
  try {
    var url = new URL(TRACE_WEB_HOME_URL);
    url.searchParams.set("upgrade", "1");
    url.searchParams.set("source", "extension_cap");
    return url.href;
  } catch (_) {
    return TRACE_WEB_HOME_URL + "?upgrade=1&source=extension_cap";
  }
}

var COLLECTOR_UNDELIVERED = Object.freeze({ undelivered: true, timedOut: false });
var COLLECTOR_TIMED_OUT = Object.freeze({ undelivered: false, timedOut: true });
var COLLECTOR_ANSWERED = Object.freeze({ undelivered: false, timedOut: false });
function collectorDeliveryFromError(error) {
  var text = "";
  try {
    text = String(error && typeof error.message === "string" ? error.message : error || "");
  } catch (_) {
    text = "";
  }
  return /receiving end does not exist|could not establish connection/i.test(text)
    ? COLLECTOR_UNDELIVERED
    : COLLECTOR_ANSWERED;
}
function tracePageManualMode() {
  return globalThis.TRACE_PAGE_MANUAL_MODE === true;
}

// Private Browsing tabs (once the reader allows Trace there): nothing is
// saved or moved on its own. "+ Add to Trace" and the sheet still work.
var TRACE_PRIVATE_BROWSING_ADD_LINE = "Private Browsing: Trace saves only when you tap Add.";
var TRACE_PRIVATE_BROWSING_PLACE_LINE = "Private Browsing: Trace doesn’t save your place here.";

function traceInPrivateBrowsing() {
  try {
    return !!(ext && ext.extension && ext.extension.inIncognitoContext === true);
  } catch (_) {
    return false;
  }
}

// #trace-look: Trace opened this story to look at, so nothing saves on its own, as in Private Browsing.
// If AO3 shows its adult-content notice there, the tab keeps the mark for the load its Continue leads to.
var TRACE_LOOK_MARK = "#trace-look";
var TRACE_LOOK_PAGE_KEY = "traceLookPage";
var TRACE_LOOK_PAGE_FOR_MS = 10 * 60 * 1000;
var TRACE_LOOK_TAB_MESSAGE = "TRACE_STORY_TAB_LOOK";

function traceLookWorkId() {
  var match = /\/works\/([1-9]\d{0,19})(?:\/|$)/.exec(location.pathname);
  return match ? match[1] : null;
}

function traceOnAdultNotice() {
  return !!document.querySelector("#main p.caution") && !!document.querySelector("#main a[href*='view_adult']");
}

function traceArrivedByRedirect() {
  try {
    var entry = performance.getEntriesByType("navigation")[0];
    return !!entry && entry.redirectCount > 0;
  } catch (_) {
    return false;
  }
}

var traceOpenedToLook = (function () {
  if (window.top !== window) return false;
  if (location.hash === TRACE_LOOK_MARK) {
    try {
      if (traceOnAdultNotice() && traceLookWorkId()) {
        window.sessionStorage.setItem(TRACE_LOOK_PAGE_KEY, JSON.stringify({ work: traceLookWorkId(), at: Date.now() }));
      }
    } catch (_) {
    }
    return true;
  }
  try {
    var page = JSON.parse(window.sessionStorage.getItem(TRACE_LOOK_PAGE_KEY) || "null");
    if (!page) return false;
    window.sessionStorage.removeItem(TRACE_LOOK_PAGE_KEY);
    var age = Date.now() - page.at;
    if (
      location.hash ||
      page.work !== traceLookWorkId() ||
      (new URLSearchParams(location.search).get("view_adult") !== "true" && !traceArrivedByRedirect()) ||
      !(age >= 0 && age < TRACE_LOOK_PAGE_FOR_MS)
    ) {
      return false;
    }
    history.replaceState(history.state, "", location.pathname + location.search + TRACE_LOOK_MARK);
    return true;
  } catch (_) {
    return false;
  }
})();

function traceSavesNothingHere() {
  return traceOpenedToLook || traceInPrivateBrowsing();
}

var TRACE_MANUAL_MODE_HELD_MESSAGES = [
  "TRACE_AUTO_TRACK",
  "TRACE_ARCHIVE_SEEN",
  "TRACE_METADATA_BROADCAST",
  "TRACE_LIBRARY_METADATA_REFRESH",
  "TRACE_FINISH_QUALIFICATION_SIGNAL",
];

var FFN_AUTHOR_HINT_MESSAGES = ["TRACE_AUTO_TRACK", "TRACE_QUICK_ADD", "TRACE_CONNECT_AND_SAVE"];

function ffnAuthorIdOnStoryPage() {
  try {
    if (!/^(?:www|m)\.fanfiction\.net$/i.test(location.hostname)) return null;
    if (!/^\/s\/\d+(?:\/|$)/.test(location.pathname || "")) return null;
    var block = one(document, "#profile_top") || one(document, "#content");
    var link = block ? one(block, 'a[href*="/u/"]') : null;
    var match = link ? String(link.getAttribute("href") || "").match(/\/u\/([1-9]\d{0,19})(?:[/?#]|$)/) : null;
    return match ? match[1] : null;
  } catch (_) {
    return null;
  }
}

function withFfnAuthorHint(message) {
  if (
    !message ||
    FFN_AUTHOR_HINT_MESSAGES.indexOf(message.type) === -1 ||
    message.ffnAuthorId !== undefined
  ) {
    return message;
  }
  var item = message.payload && message.payload.item;
  if (!item || item.src !== "ffn" || item.ctx !== "story" || (item.sm && String(item.sm).trim())) {
    return message;
  }
  var authorId = ffnAuthorIdOnStoryPage();
  if (!authorId) return message;
  var out = {};
  for (var key in message) {
    if (Object.prototype.hasOwnProperty.call(message, key)) out[key] = message[key];
  }
  out.ffnAuthorId = authorId;
  return out;
}

function sendCollectorMessage(message, onResponse, timeoutMs) {
  message = withFfnAuthorHint(message);
  var expectsResponse = typeof onResponse === "function";
  var respond = expectsResponse ? onResponse : function () {};
  if (
    tracePageManualMode() &&
    message &&
    TRACE_MANUAL_MODE_HELD_MESSAGES.indexOf(message.type) !== -1
  ) {
    if (expectsResponse) respond(null, COLLECTOR_UNDELIVERED);
    return;
  }
  var timeout = Number(timeoutMs);
  if (!Number.isFinite(timeout) || timeout <= 0) timeout = COLLECTOR_MESSAGE_TIMEOUT_MS;
  var settled = false;
  var timer = null;
  var finish = function (response, delivery) {
    if (settled) return;
    settled = true;
    if (timer !== null) clearTimeout(timer);
    noteStoryAccountBinding(response);
    respond(response == null ? null : response, delivery || COLLECTOR_ANSWERED);
  };
  var armTimeout = function () {
    if (settled || !expectsResponse) return;
    timer = setTimeout(function () {
      finish(null, COLLECTOR_TIMED_OUT);
    }, timeout);
  };
  if (typeof globalThis.browser !== "undefined" && ext === globalThis.browser) {
    var pending;
    try {
      pending = ext.runtime.sendMessage(message);
    } catch (_) {
      finish(null, COLLECTOR_UNDELIVERED);
      return;
    }
    armTimeout();
    Promise.resolve(pending).then(function (response) {
      finish(response);
    }, function (error) {
      finish(null, collectorDeliveryFromError(error));
    });
    return;
  }
  try {
    ext.runtime.sendMessage(message, function (response) {
      var lastError = ext.runtime.lastError;
      if (lastError) finish(null, collectorDeliveryFromError(lastError));
      else finish(response);
    });
  } catch (_) {
    finish(null, COLLECTOR_UNDELIVERED);
    return;
  }
  armTimeout();
}

function sendCollectorMessageBestEffort(message) {
  sendCollectorMessage(message);
}

function traceLeaveManualMode(reload) {
  if (!tracePageManualMode()) return;
  if (reload === true) {
    try {
      location.reload();
    } catch (_) {
    }
    return;
  }
  globalThis.TRACE_PAGE_MANUAL_MODE = false;
  try {
    document.dispatchEvent(new CustomEvent(TRACE_EARNED_PERMISSION_READY_EVENT));
  } catch (_) {
  }
}

var TRACE_MANUAL_MODE_ASK_GAP_MS = 2000;
var traceManualModeAskedAt = 0;

function traceAskWhetherManualModeEnded() {
  if (!tracePageManualMode()) return;
  var now = Date.now();
  if (now - traceManualModeAskedAt < TRACE_MANUAL_MODE_ASK_GAP_MS) return;
  traceManualModeAskedAt = now;
  sendCollectorMessage({ type: "TRACE_PAGE_MANUAL_MODE_QUERY" }, function (response) {
    if (response && response.ok === true && response.manual === false) {
      traceLeaveManualMode(response.reload === true);
    }
  });
}

if (tracePageManualMode()) {
  window.addEventListener("pageshow", traceAskWhetherManualModeEnded);
  window.addEventListener("focus", traceAskWhetherManualModeEnded);
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden) traceAskWhetherManualModeEnded();
  });
}

var kernelPendingFirstStory = null;
var kernelFirstStoryLookupPending = KERNEL_SESSION_ACTIVE;
var kernelProjectionRetryTimer = null;
var kernelProjectionRetryWorkKey = null;

function traceIsCredentialPageUrl() {
  var path = String(location && location.pathname ? location.pathname : "").toLowerCase();
  var host = String(location && location.hostname ? location.hostname : "").toLowerCase();
  if (host.indexOf("archiveofourown.org") >= 0) {
    return /\/users\/(?:login|signup|password)/.test(path);
  }
  if (host.indexOf("fanfiction.net") >= 0) {
    return /(?:^|\/)(?:m\/)?(?:login|signup)(?:\.php)?(?:\/|$)/.test(path);
  }
  return false;
}

function traceIsKnownHeaderPasswordField(input) {
  var form = input && input.closest ? input.closest("form") : null;
  if (!form) return false;
  var id = String(form.id || "");
  var action = String(form.getAttribute("action") || "");
  return id === "new_user_session_small" && action.indexOf("/users/login") >= 0;
}

function tracePageHasPasswordField(root) {
  if (traceIsCredentialPageUrl()) return true;
  try {
    const inputs = (root || document).querySelectorAll("input");
    for (const input of inputs) {
      if (String(input && input.type ? input.type : "").toLowerCase() === "password") {
        if (traceIsKnownHeaderPasswordField(input)) continue;
        return true;
      }
    }
  } catch (_) {
  }
  return false;
}

function shouldDisableTraceContentScript() {
  return tracePageHasPasswordField(document);
}

function traceEarnedPermissionReady() {
  if (globalThis.TRACE_EARNED_PERMISSION_COMPLETE === true) return true;
  return !TRACE_EARNED_PERMISSION_GATE_ACTIVE && !tracePageManualMode();
}

function tracePageIsPrerendering() {
  try {
    return document.prerendering === true;
  } catch (_) {
    return false;
  }
}

function whenTracePageActivates(callback) {
  if (!tracePageIsPrerendering()) return;
  document.addEventListener("prerenderingchange", callback, { once: true });
}

function runWhenTraceEarnedPermissionReady(start) {
  if (traceEarnedPermissionReady()) {
    start();
    return;
  }
  document.addEventListener(
    TRACE_EARNED_PERMISSION_READY_EVENT,
    function () {
      if (traceEarnedPermissionReady()) start();
    },
    { once: true },
  );
}

function authStateAllowsActions(authState, hasAuth) {
  if (!hasAuth) return false;
  var state = authState && authState.state ? authState.state : "connected";
  return state !== "signed_out" && state !== "reconnect_required";
}

function acknowledgeCapacityRecovery(action) {
  sendCollectorMessageBestEffort({
    type: "TRACE_CAPACITY_RECOVERY_ACKNOWLEDGE",
    action: action,
    surface: "story",
  });
}

function traceIsIosSafari() {
  try {
    var ua = navigator.userAgent || "";
    return /iPhone|iPad|iPod/i.test(ua) ||
      (/Macintosh/i.test(ua) && (navigator.maxTouchPoints || 0) > 1);
  } catch (_) {
    return false;
  }
}

// The Trace mark: the app icon as a 14 pt glyph, with "Trace" as a small
// secondary eyebrow, at the top-left of each card Trace puts on a page, so
// the card doesn't read as AO3 or FanFiction.net asking. The path is
// images/trace-icon.svg's glyph, rounded for small sizes.
var TRACE_MARK_GLYPH = "m1 32l-1-1l0-21l1-2c0-1 0-2 1-3c1-2 3-3 6-4l1 0l2-1l20 0l2 1c1 0 2 0 3 0c0 0 0 0 0 1c0 0-1 0-2 0c-1 0-3 1-4 1c-3 1-5 2-7 3c-1 1-2 2-3 2c-1 1-1 2-2 3c-1 0-1 1-2 1c0 1-1 1-1 1l1 0c1 0 1 0 2-1c2-1 5-3 7-4c6-2 12-3 18-3c6 0 12 0 18 2c5 1 10 3 15 5c2 1 4 3 6 4c0 0 1 0 1 1l1 0l0 8l-1 0c0 0-1-1-2-1c-1-1-2-2-3-3c-2-1-4-2-6-3c-5-3-10-4-15-6c-3 0-6-1-8-1c-4 0-7 0-10 0c-6 0-11 2-16 4c-4 2-9 4-13 7c-1 2-3 3-5 5c-1 1-1 2-2 3c-1 1-2 2-2 2zm82-19c-1 0-1-1-2-1c-1-1-1-1-2-1c-1-1-3-2-4-3c-3-1-6-2-9-3c-3 0-6-1-9-2c-2 0-4 0-6-1l-1 0c-1 0-1 0-1 0c0 0 0-1 1-1c1 0 2 0 3 0l2-1l19 0l1 1c1 0 3 0 3 0c2 1 3 2 4 3c0 1 1 1 1 2l1 2l0 5l-1 0zm-82 36l-1-1l0-9l1-2c0 0 1-1 1-2c3-3 5-5 8-8c7-5 14-9 22-11c10-2 20-1 29 2c5 1 9 3 13 5c1 1 3 2 5 3c2 1 3 2 4 4l1 1l0 6l-1 0c-1 1-1 0-2-1c-1 0-2-1-3-2c-3-3-6-5-10-7c-8-4-18-7-28-6c-8 1-17 5-24 11c-3 2-6 5-8 8c-2 2-3 3-4 5c-1 1-1 1-2 2c0 1-1 2-1 2zm0 24l-1 0l0-13l1-2c0-1 0-1 1-2c2-4 4-8 7-11c5-7 12-13 20-17c6-2 11-3 17-3c5 1 10 2 14 4c5 2 9 4 13 6c2 2 4 3 6 4c2 2 3 2 4 4l1 1l0 7l-1 0l-1 0c-1-1-3-3-5-5c-3-3-7-5-11-7c-4-2-9-5-13-6c-6-1-11-1-17 0c-8 2-16 8-22 16c-3 3-5 7-7 11c-1 3-2 5-3 7c-1 1-1 2-2 3c-1 2-1 3-1 3zm0 36l-1 0l0-20l1-2c1-6 3-12 6-17c4-10 10-20 19-27c5-3 11-6 17-6c6-1 13 2 19 4c4 3 9 6 13 9c2 2 4 4 6 6c1 1 1 2 2 3l1 1l0 10l-1 0c0 0 0 0-1 0c0 0 0-1-1-1c-1-2-1-3-2-5c-1-1-2-2-3-3c-3-4-7-8-12-10c-2-2-5-3-7-4c-3-2-6-3-9-3c-3-1-7-1-10 0c-3 1-5 3-7 4c-9 7-15 16-19 27c-3 5-5 11-7 17c-1 3-1 6-2 9c0 1-1 3-1 5c-1 1-1 3-1 3zm3 29c-1 1-3-1-3-2l-1-1l0-7l1-1c0-2 1-4 1-6c2-8 4-15 6-23c2-6 4-13 7-20c3-6 6-12 10-17c4-6 9-11 15-12c4-1 8 0 12 1c3 1 6 2 9 4c5 4 10 8 14 13c2 2 4 5 5 8c1 2 2 3 3 5l1 2l0 15l-1-1c-2-4-3-7-5-10c-2-6-6-12-10-17c-4-4-9-9-15-11c-4-2-8-4-11-3c-3 1-6 3-8 5c-5 5-9 11-12 17c-2 6-5 12-7 19c-2 7-3 14-5 21c-1 4-2 7-3 11c0 2-1 3-1 5c0 1 0 2-1 3c0 1 0 2-1 2zm77 0c-1 1-3 0-5-2c-2-1-3-2-5-3c-1 0-3-1-4-2c-2-1-3-2-4-4c-3-6-6-13-9-20c-1-3-3-6-4-9c-1-2-2-3-3-5c-2-1-4-1-5-1c-4 0-6 4-7 7c-1 4-1 8-2 11c-1 4-2 9-2 12c0 1 0 2 0 2c-1 1-2 1-3 1c-2 1-3 2-4 3c-1 0-1 0-2 0l1-1c0-1 1-2 1-3c0-2 1-4 1-6c1-4 2-8 3-12c1-4 2-8 3-11c1-4 3-7 5-9c2-1 4-2 6-2c2 0 4 1 5 2c3 2 5 5 7 8c4 6 6 13 9 20c1 3 3 6 5 9c3 3 5 5 8 7c1 0 0-1 0-1c-1-1-1-2-2-3c-1-1-2-3-2-4c-2-4-4-7-5-10c-2-3-3-7-5-10c-1-3-2-6-4-9c-2-3-3-6-6-9c-2-3-6-5-9-5c-4-1-8 1-10 4c-3 2-4 5-6 9c-1 3-2 7-3 11c-1 4-2 8-3 12c0 3-1 7-2 11c0 1 0 2 0 3c-1 1-1 1-1 2c-1 1-3 2-5 3c-1 0-3 2-5 2l-1 0l1 0c1-1 1-1 2-2c1-3 2-7 3-11c2-8 4-15 6-23c1-7 4-14 8-20c2-4 3-10 6-13c1-1 2-3 3-4c3-3 7-3 11-2c3 0 7 2 10 4c5 4 10 10 13 16c2 3 4 6 5 9c2 4 3 7 5 10c0 2 1 4 2 5c0 1 1 1 1 2l1 1l0 12l-1 0c-1 0-1-1-2-2c-2-3-4-7-5-10c-1-2-2-4-2-5c-1-2-2-4-2-5c-3-7-6-13-11-19c-4-6-9-11-16-12c-2 0-4 0-6 1c-1 1-2 2-3 4c-1 0-2 1-2 2l1 0c2-1 3-1 5-2c4-1 8 1 11 3c3 2 5 4 7 7c4 5 7 12 10 19c3 6 5 13 9 19c1 1 2 3 3 4c1 0 2 0 2 1c1 0 1 1 1 2l1 1l0 7l-1 1c0 1-1 2-1 2zm-22-12c0 0-1 0-2-1c0 0-1 0-1-1c-1 0-2-1-3-1c-2-1-4-2-5-4c-2-1-2-4-3-6c0-1-1-2-1-4c0 0 0-1-1-1c0 0 0 0 0 1c-1 2 0 5 0 8c0 0 1 0 0 0c0 1 0 1 0 1c-1 0-1 0-2 0c-1 1-2 1-2 2c-1 0-3 1-4 1c0 0 0 1 0 0c-1 0-1 0 0-1c0-2 1-4 1-7c1-1 1-4 2-6c1-2 0-5 1-7c1-1 2-2 3-3c0 0 1 0 2 1c2 1 3 3 3 5c2 4 4 8 6 12c1 2 2 4 3 5c0 2 1 3 2 4c1 1 1 2 1 2z";

function traceMarkEyebrow() {
  var ns = "http://www.w3.org/2000/svg";
  var row = document.createElement("div");
  row.setAttribute("data-trace-mark", "1");
  row.style.cssText = "display:flex;align-items:center;gap:6px;margin:0 0 6px;padding:0;color:var(--trace-page-secondary);font:600 calc(12px*var(--trace-page-scale,1))/1.2 -apple-system,BlinkMacSystemFont,system-ui,'Segoe UI',Roboto,sans-serif;letter-spacing:0;text-transform:none";
  var svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "-73.5 -46 231 231");
  svg.setAttribute("aria-hidden", "true");
  svg.style.cssText = "display:block;flex:0 0 auto;width:14px;height:14px";
  var field = document.createElementNS(ns, "rect");
  field.setAttribute("x", "-73.5");
  field.setAttribute("y", "-46");
  field.setAttribute("width", "231");
  field.setAttribute("height", "231");
  field.setAttribute("rx", "43");
  field.setAttribute("fill", "#C24C22");
  var glyph = document.createElementNS(ns, "path");
  glyph.setAttribute("fill", "#FBF3EA");
  glyph.setAttribute("d", TRACE_MARK_GLYPH);
  svg.appendChild(field);
  svg.appendChild(glyph);
  var name = document.createElement("span");
  name.textContent = "Trace";
  row.appendChild(svg);
  row.appendChild(name);
  return row;
}

function configureCapacityLink(link, kind) {
  if (traceIsIosSafari()) {
    link.href = kind === "upgrade" ? TRACE_IOS_APP_UNLIMITED_URL : TRACE_IOS_APP_LIBRARY_URL;
    link.removeAttribute("target");
    link.removeAttribute("rel");
    return;
  }
  link.href = kind === "upgrade" ? TRACE_WEB_UPGRADE_URL : TRACE_WEB_HOME_URL;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
}

// The Library-full card says "This story wasn’t added" only when a save on
// this page was just refused. The daily (or weekly, after "Not now") reminder
// that follows an earlier refusal says the Library is full instead.
function capacityNoticeCopy(reason) {
  if (reason === "reminder") {
    return {
      title: "Your Library is full",
      body: "New stories won’t be added until you make room or get Trace Unlimited.",
      announce: "Your Library is full.",
    };
  }
  return {
    title: "This story wasn’t added",
    body: "Your Library is full, and nothing you’ve saved is removed. To add more, remove a story or get Trace Unlimited.",
    announce: "This story wasn’t added. Your Library is full.",
  };
}

// The reminder is due once the account says so, but never on the page of a
// story that's already in the Library.
function capacityReminderDue(capacity, storyEntry) {
  if (!(capacity && capacity.blocked === true && capacity.prompt === true)) return false;
  return !(storyEntry && (storyEntry.entryId || entryStatus(storyEntry)));
}

function applyCapacityNoticeCopy(notice, reason) {
  var copy = capacityNoticeCopy(reason);
  notice.setAttribute("data-trace-capacity-reason", reason === "reminder" ? "reminder" : "refused");
  var title = notice.querySelector("[data-trace-capacity-title]");
  var body = notice.querySelector("[data-trace-capacity-copy]");
  if (title) title.textContent = copy.title;
  if (body) body.textContent = copy.body;
  return copy;
}

function showCapacityRecoveryNotice(capacity, force, reason) {
  traceRefreshPageTokens();
  if (!force && !(capacity && capacity.blocked === true && capacity.prompt === true)) {
    return;
  }
  var shownNotice = document.querySelector("[" + TRACE_CAPACITY_NOTICE_ATTR + "]");
  if (shownNotice) {
    // A save refused while the reminder is up turns it into the refusal.
    if (reason !== "reminder" && shownNotice.getAttribute("data-trace-capacity-reason") === "reminder") {
      var upgraded = applyCapacityNoticeCopy(shownNotice, "refused");
      if (typeof announceStorySheet === "function") announceStorySheet(upgraded.announce);
    }
    return;
  }

  var notice = document.createElement("section");
  notice.setAttribute(TRACE_CAPACITY_NOTICE_ATTR, "1");
  notice.setAttribute("aria-label", "Library full");
  notice.style.cssText = [
    "position:fixed",
    "right:max(16px,env(safe-area-inset-right))",
    "bottom:max(16px,env(safe-area-inset-bottom))",
    "z-index:2147483646",
    "box-sizing:border-box",
    "width:min(360px,calc(100vw - 32px))",
    "padding:14px 16px 6px",
    "border:0",
    "border-radius:14px",
    "background:var(--trace-page-surface)",
    "box-shadow:0 0 0 1px color-mix(in srgb,var(--trace-page-rule) 70%,transparent),0 14px 30px -12px rgba(0,0,0,.35)",
    "color:var(--trace-page-ink)",
    "font-family:-apple-system,BlinkMacSystemFont,system-ui,'Segoe UI',Roboto,sans-serif",
  ].join(";");

    var title = document.createElement("h2");
  title.setAttribute("data-trace-capacity-title", "1");
  title.style.cssText = "margin:0;font:600 calc(17px*var(--trace-page-scale,1))/1.3 -apple-system,BlinkMacSystemFont,system-ui,'Segoe UI',Roboto,sans-serif;color:var(--trace-page-ink)";
  var copy = document.createElement("p");
  copy.setAttribute("data-trace-capacity-copy", "1");
  copy.style.cssText = "margin:4px 0 2px;font:400 calc(13px*var(--trace-page-scale,1))/1.4 -apple-system,BlinkMacSystemFont,system-ui,'Segoe UI',Roboto,sans-serif;color:var(--trace-page-secondary)";
  var actions = document.createElement("div");
  actions.style.cssText = "display:flex;align-items:center;gap:4px 16px";
  actions.style.flexWrap = "wrap";
  var upgrade = document.createElement("a");
  upgrade.setAttribute("data-trace-open-trace", "1");
  configureCapacityLink(upgrade, "upgrade");
  upgrade.textContent = "See Trace Unlimited";
  upgrade.style.cssText = "display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:0 8px;margin-left:-8px;border-radius:8px;border:0;background:transparent;color:var(--trace-page-teal);text-decoration:none;font:500 calc(14px*var(--trace-page-scale,1))/1.2 -apple-system,BlinkMacSystemFont,system-ui,'Segoe UI',Roboto,sans-serif";
  upgrade.addEventListener("click", function (event) {
    event.stopPropagation();
  });
  var manage = document.createElement("a");
  manage.setAttribute("data-trace-open-trace", "1");
  configureCapacityLink(manage, "manage");
  manage.textContent = "Open Library";
  manage.style.cssText = "display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:0 8px;margin-left:-8px;border-radius:8px;border:0;background:transparent;color:var(--trace-page-teal);text-decoration:none;font:500 calc(14px*var(--trace-page-scale,1))/1.2 -apple-system,BlinkMacSystemFont,system-ui,'Segoe UI',Roboto,sans-serif";
  manage.addEventListener("click", function (event) {
    event.stopPropagation();
  });
  var dismiss = document.createElement("button");
  dismiss.type = "button";
  dismiss.textContent = "Not now";
  dismiss.style.cssText = "min-height:44px;padding:0 8px;margin-left:auto;border:0;background:transparent;color:var(--trace-page-secondary);font:500 calc(14px*var(--trace-page-scale,1))/1.2 -apple-system,BlinkMacSystemFont,system-ui,'Segoe UI',Roboto,sans-serif;cursor:pointer";
  dismiss.addEventListener("click", function () {
    acknowledgeCapacityRecovery("dismissed");
    notice.remove();
  });
  actions.appendChild(upgrade);
  actions.appendChild(manage);
  actions.appendChild(dismiss);
  notice.appendChild(traceMarkEyebrow());
  notice.appendChild(title);
  notice.appendChild(copy);
  notice.appendChild(actions);
  var noticeCopy = applyCapacityNoticeCopy(notice, reason);
  (document.body || document.documentElement).appendChild(notice);
  if (typeof announceStorySheet === "function") announceStorySheet(noticeCopy.announce);
  acknowledgeCapacityRecovery("shown");
}

function txt(el) {
  return el ? (el.textContent || "").trim() : null;
}

var TRACE_TEXT_BLOCK_TAGS = /^(ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|CENTER|DD|DETAILS|DIV|DL|DT|FIGCAPTION|FIGURE|FOOTER|H[1-6]|HEADER|HR|LI|OL|P|PRE|SECTION|TABLE|TR|UL)$/;

function blockText(el) {
  if (!el) return null;
  var out = "";
  (function walk(node) {
    for (var child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 3) {
        out += String(child.nodeValue || "").replace(/\s+/g, " ");
      } else if (child.nodeType === 1) {
        var tag = String(child.tagName || "").toUpperCase();
        if (tag === "BR") {
          out += "\n";
        } else if (tag !== "SCRIPT" && tag !== "STYLE") {
          var block = TRACE_TEXT_BLOCK_TAGS.test(tag);
          if (block) out += "\n\n";
          walk(child);
          if (block) out += "\n\n";
        }
      }
    }
  })(el);
  return out
    .split("\n")
    .map(function (line) { return line.replace(/[ \t\u00a0]+/g, " ").trim(); })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
function stripTraceUiFromClone(el) {
  if (!el || !el.cloneNode) return null;
  const clone = el.cloneNode(true);
  for (const node of qsa(
    clone,
    [
      "[data-trace-quick-add]",
      "[data-trace-quick-add-wrap]",
      "[data-trace-story-handle]",
      "[data-trace-story-sheet]",
      "[data-trace-status-choices]",
      "[data-trace-hidden-action]",
      "[data-trace-management-header]",
      "[data-trace-open-trace]",
      "[data-trace-bottom-sheet-grabber]",
      "[data-trace-finish-qualify]",
      "[data-trace-finish-done]",
      "[data-trace-finish-recovery]",
      "[data-trace-finish-toast]",
      "[data-trace-capacity-notice]",
      "[data-trace-saved-note]",
      "[data-trace-library-overlay-wrap]",
      "[data-trace-pace-estimate]"
    ].join(",")
  )) {
    node.remove();
  }
  return clone;
}
function txtWithoutTraceUi(el) {
  const clone = stripTraceUiFromClone(el);
  return clone ? (clone.textContent || "").trim() : txt(el);
}
function qsa(root, sel) {
  return Array.from((root || document).querySelectorAll(sel));
}
function one(root, sel) {
  return (root || document).querySelector(sel);
}
function num(s) {
  if (!s) return null;
  const n = parseInt(String(s).replace(/[\s,]/g, ""), 10);
  return Number.isFinite(n) ? n : null;
}
function parseCh(s) {
  if (!s) return { n: null, t: null };
  const m = String(s).match(/(\d+)\s*\/\s*(\d+|\?)/);
  return m ? { n: num(m[1]), t: m[2] === "?" ? "?" : num(m[2]) } : { n: num(s), t: null };
}

function ao3ImportChapters(chp) {
  const t = chp.t;
  const cht = typeof t === "number" ? t : null;
  return { chn: 1, cht };
}

function extractAo3ChapterNumber(text) {
  const normalized = String(text || "").trim();
  if (!normalized) return null;
  const leadingOrdinal = normalized.match(/^(\d+)\s*[.: -]/);
  if (leadingOrdinal) {
    const n = Number(leadingOrdinal[1]);
    return Number.isFinite(n) && n >= 1 ? n : null;
  }
  const match =
    normalized.match(/\bchapter\s+(\d+)\b/i);
  if (!match) return null;
  const n = Number(match[1]);
  return Number.isFinite(n) && n >= 1 ? n : null;
}

function detectAo3CurrentChapterFromSelect(chapterId) {
  if (!chapterId) return null;

  const selects = qsa(document, "#selected_id, #chapter_index select, select#selected_id");
  for (const select of selects) {
    const options = Array.from(select && select.options ? select.options : []);
    if (!options.length) continue;

    const matchIndex = options.findIndex((option) => String(option.value || "").trim() === chapterId);
    if (matchIndex < 0) continue;

    const matchedOption = options[matchIndex];
    const explicit = extractAo3ChapterNumber(txt(matchedOption));
    if (explicit != null) return explicit;

    let chapterOrdinal = 0;
    for (let i = 0; i <= matchIndex; i += 1) {
      const option = options[i];
      const value = String(option.value || "").trim().toLowerCase();
      if (!value || value === "all") continue;
      chapterOrdinal += 1;
    }
    if (chapterOrdinal >= 1) return chapterOrdinal;
  }

  return null;
}

function detectAo3CurrentChapterFromHeading(chapterId) {
  const selectors = chapterId
    ? [
        "#chapters .chapter.preface.group h3.title a[href*='/chapters/" + chapterId + "']",
        ".chapter.preface.group h3.title a[href*='/chapters/" + chapterId + "']",
        "#chapters .chapter.preface.group h3.title",
        ".chapter.preface.group h3.title",
      ]
    : [
        "#chapters .chapter.preface.group h3.title",
        ".chapter.preface.group h3.title",
      ];

  for (const selector of selectors) {
    const value = extractAo3ChapterNumber(txt(one(document, selector)));
    if (value != null) return value;
  }

  return null;
}

function hasStableAo3ChapterSignal() {
  const path = location.pathname || "";
  const currentChapterIdMatch = path.match(/\/chapters\/(\d+)/);
  const currentChapterId = currentChapterIdMatch ? currentChapterIdMatch[1] : null;
  if (!currentChapterId) return true;

  if (detectAo3CurrentChapterFromSelect(currentChapterId) != null) {
    return true;
  }

  if (detectAo3CurrentChapterFromHeading(currentChapterId) != null) {
    return true;
  }

  if (
    one(document, "#chapters .chapter[id^='chapter-']") ||
    one(document, ".chapter[id^='chapter-']")
  ) {
    return true;
  }

  if (
    one(document, "#chapters .chapter.preface.group h3.title a[href*='/chapters/" + currentChapterId + "']") ||
    one(document, ".chapter.preface.group h3.title a[href*='/chapters/" + currentChapterId + "']")
  ) {
    return true;
  }

  if (
    one(document, "#chapter_index form[action*='/chapters/" + currentChapterId + "']") ||
    one(document, "form[action*='/chapters/" + currentChapterId + "']")
  ) {
    return true;
  }

  return false;
}

function isAo3EntireWorkView() {
  var isEntireWork = false;
  try {
    isEntireWork = new URL(location.href).searchParams.get("view_full_work") === "true";
  } catch (_) {
    isEntireWork = /(?:\?|&)view_full_work=true(?:&|$)/.test(location.search || "");
  }
  if (isEntireWork) return true;
  // AO3's "Show the whole work by default" preference renders every chapter
  // at /works/<id>, with no view_full_work in the address.
  if (!/\/works\/\d+\/?$/.test(location.pathname || "")) return false;
  return qsa(document, "#chapters .chapter[id^='chapter-']").length > 1;
}

function ao3EntireWorkRenderedChapterCount() {
  if (!isAo3EntireWorkView()) return null;

  var articles = qsa(
    document,
    [
      "#chapters .userstuff.module[role='article']",
      "#chapters .userstuff[role='article']",
      "#chapters [role='article'].userstuff",
    ].join(",")
  );
  if (articles.length > 0) return articles.length;

  var chapterContainers = qsa(document, "#chapters .chapter[id^='chapter-']");
  return chapterContainers.length > 0 ? chapterContainers.length : null;
}

function detectAo3CurrentChapterNumber(publishedChapterCount) {
  const path = location.pathname || "";
  if (!/\/chapters\/\d+/.test(path)) {
    var renderedEntireWorkCount = ao3EntireWorkRenderedChapterCount();
    if (renderedEntireWorkCount != null) {
      var published = Number(publishedChapterCount);
      if (Number.isFinite(published) && published > 0) {
        return Math.min(Math.trunc(published), renderedEntireWorkCount);
      }
      return renderedEntireWorkCount;
    }
    return 1;
  }
  const currentChapterIdMatch = path.match(/\/chapters\/(\d+)/);
  const currentChapterId = currentChapterIdMatch ? currentChapterIdMatch[1] : null;

  const selectMatch = detectAo3CurrentChapterFromSelect(currentChapterId);
  if (typeof selectMatch === "number" && Number.isFinite(selectMatch) && selectMatch >= 1) {
    return selectMatch;
  }

  const headingMatch = detectAo3CurrentChapterFromHeading(currentChapterId);
  if (typeof headingMatch === "number" && Number.isFinite(headingMatch) && headingMatch >= 1) {
    return headingMatch;
  }

  const chapterContainer = one(document, "#chapters .chapter[id^='chapter-']") ||
    one(document, ".chapter[id^='chapter-']");
  if (chapterContainer && chapterContainer.id) {
    const idMatch = chapterContainer.id.match(/^chapter-(\d+)$/);
    if (idMatch) {
      const n = Number(idMatch[1]);
      if (Number.isFinite(n) && n >= 1) return n;
    }
  }

  const chapterTextSources = [
    txt(one(document, "#chapters .chapter.preface.group h3.title")),
    txt(one(document, ".chapter.preface.group h3.title")),
  ];

  for (const source of chapterTextSources) {
    const n = extractAo3ChapterNumber(source);
    if (n != null) return n;
  }

  return 1;
}

function currentAo3ChapterUrl(workId) {
  try {
    const url = new URL(location.href);
    const match = url.pathname.match(/^\/works\/(\d+)\/chapters\/(\d+)\/?$/);
    if (!match || match[1] !== String(workId || "")) return null;
    url.hash = "";
    url.search = "";
    url.pathname = url.pathname.replace(/\/+$/, "");
    return url.toString();
  } catch (_) {
    return null;
  }
}
function dedup(arr) {
  const seen = new Set();
  const out = [];
  for (const v of arr || []) {
    const k = (v || "").trim();
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(k);
  }
  return out;
}
function relPartsFromAO3(rels) {
  const out = [];
  const seen = new Set();
  for (const r of rels || []) {
    const parts = String(r || "").split(/\s*(?:\/|&\s*)\s*/);
    for (const p0 of parts) {
      const p = (p0 || "").trim();
      if (!p || seen.has(p)) continue;
      seen.add(p);
      out.push(p);
    }
  }
  return out;
}
function normalizeGenre(g) {
  if (!g) return null;
  return g.replace(/\s+&\s+/g, "/").trim() || null;
}

function ffnImportChapters(currentChapter, totalChapters) {
  const current =
    typeof currentChapter === "number" && Number.isFinite(currentChapter)
      ? currentChapter
      : null;
  const total =
    typeof totalChapters === "number" && Number.isFinite(totalChapters)
      ? totalChapters
      : null;
  return { chn: current, cht: total };
}

var AUTO_TRACK_DEDUPE_KEY = "trace:auto-track:last";
var AUTO_TRACK_DEDUPE_WINDOW_MS = 90 * 1000;
var METADATA_BROADCAST_DEDUPE_KEY = "trace:metadata-broadcast:last";
var LISTING_METADATA_REFRESH_DEDUPE_KEY = "trace:listing-metadata-refresh:last";
var LISTING_METADATA_REFRESH_ITEM_LIMIT = 100;
var LISTING_METADATA_REFRESH_RETRY_MS = 500;
var LISTING_METADATA_REFRESH_MAX_ATTEMPTS = 6;
var AUTO_TRACK_READY_RETRY_MS = 150;
var AUTO_TRACK_READY_MAX_ATTEMPTS = 12;
var OVERLAY_CACHE_KEY = "libraryOverlayCache";
var TRACE_ACCOUNT_ID_KEY = "traceAccountId";
var TRACE_API_BASE_STORAGE_KEY = "traceApiBase";
var WORK_STATE_STORAGE_KEY = "traceWorkStatesV1";
var ACCOUNT_PROJECTION_REVISION_KEY = "traceAccountProjectionRevisionV1";
var WORK_STATE_GET_MESSAGE = "TRACE_WORK_STATE_GET";
var ACCOUNT_PROJECTION_GET_MESSAGE = "TRACE_ACCOUNT_PROJECTION_GET";
var optimisticStoryPageEntries = Object.create(null);
// workKey → { entryId, ask, until }, as the background last said.
var storyAskWhenRead = Object.create(null);
var popupQuickAddPending = false;
var storyQuickAddUiReady = false;
var storyAuthRecoveryNeeded = false;
var storyAuthRefreshInFlight = false;
var storyAuthRefreshLastAttemptAt = 0;
var TRACE_READER_STATUS_CHOICES = [
  "SAVED",
  "READING",
  "CAUGHT_UP",
  "PAUSED",
  "FINISHED",
  "DROPPED",
];
var FINISH_QUALIFY_DISMISS_KEY = "trace:finish-qualify:dismissed";
var finishQualifyEvidenceState = Object.create(null);
var finishQualifyWatchState = Object.create(null);
var finishQualifyBandState = Object.create(null);
var finishQualifyDoneState = Object.create(null);
// Answers Trace kept to send when it can reach the Library: workKey → { decision, view, flowState }.
var finishQualifyWaitingState = Object.create(null);
var finishQualifyOnlineRetryInstalled = false;
var finishQualifyGeneration = 0;
var storyRereadHeldOn = Object.create(null);
var storyAccountBinding;
var storyAccountGeneration = 0;

function noteStoryAccountBinding(response) {
  if (
    !KERNEL_SESSION_ACTIVE ||
    !response ||
    typeof response !== "object" ||
    !Object.prototype.hasOwnProperty.call(response, "binding")
  ) return false;
  var binding = typeof response.binding === "string" ? response.binding : null;
  var previous = storyAccountBinding;
  storyAccountBinding = binding;
  if (previous === undefined) {
    if (binding !== null) settleRecentAutoTrack();
    payOwedAutoTrack();
  }
  if (previous === undefined || previous === binding) return false;
  resetStoryAccountState();
  payOwedAutoTrack();
  return true;
}

function resetStoryAccountState() {
  storyAccountGeneration += 1;
  // A jump ahead held for the old account mustn't stop this page logging
  // progress for the new one.
  autoTrackHold = null;
  Object.keys(finishQualifyWatchState).forEach(function (key) {
    finishQualifyClearFlow(key, true);
    delete finishQualifyWatchState[key];
  });
  Object.keys(finishQualifyBandState).forEach(function (key) {
    finishQualifyRemoveBand(key);
    delete finishQualifyBandState[key];
  });
  Object.keys(finishQualifyDoneState).forEach(function (key) {
    finishQualifyRemoveDone(key);
    delete finishQualifyDoneState[key];
  });
  Object.keys(finishQualifyWaitingState).forEach(function (key) {
    delete finishQualifyWaitingState[key];
  });
  Object.keys(finishQualifyEvidenceState).forEach(function (key) {
    var evidence = finishQualifyEvidenceState[key];
    if (evidence && typeof evidence.cleanup === "function") evidence.cleanup();
    delete finishQualifyEvidenceState[key];
  });
  Object.keys(optimisticStoryPageEntries).forEach(function (key) {
    delete optimisticStoryPageEntries[key];
  });
  Object.keys(storyAskWhenRead).forEach(function (key) {
    delete storyAskWhenRead[key];
  });
  try {
    if (window.sessionStorage) {
      window.sessionStorage.removeItem(AUTO_TRACK_DEDUPE_KEY);
    }
  } catch (_) {
  }
  var workKey = storyQuickAddUiReady ? getWorkKeyFromUrl() : null;
  if (workKey) ensureFinishQualifyEvidenceWatch(workKey);
}

function count(s) {
  if (!s) return null;
  const str = String(s).trim().toLowerCase();
  const m = str.match(/([\d.,]+)\s*([km])?\s*\+?/i);
  if (!m) return null;
  const base = parseFloat(m[1].replace(/,/g, ""));
  if (!Number.isFinite(base)) return null;
  const mult = m[2] === "k" ? 1_000 : m[2] === "m" ? 1_000_000 : 1;
  return Math.round(base * mult);
}

function normalizeStorageString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeStoredApiBase(value) {
  return normalizeStorageString(value).replace(/\/$/, "");
}

function overlayCacheMatchesRuntimeContext(cache, storage) {
  if (!cache || typeof cache !== "object") return false;
  var expectedApiBase = normalizeStoredApiBase(storage && storage[TRACE_API_BASE_STORAGE_KEY]);
  var cacheApiBase = normalizeStoredApiBase(cache.apiBase);
  if (!expectedApiBase || !cacheApiBase || expectedApiBase !== cacheApiBase) {
    return false;
  }
  var expectedAccountId = normalizeStorageString(storage && storage[TRACE_ACCOUNT_ID_KEY]);
  var cacheAccountId = normalizeStorageString(cache.accountId);
  if (expectedAccountId && cacheAccountId !== expectedAccountId) {
    return false;
  }
  if (!expectedAccountId && !cacheAccountId) {
    return false;
  }
  return true;
}

function overlayCacheForRuntimeContext(cache, storage) {
  return overlayCacheMatchesRuntimeContext(cache, storage) ? cache : null;
}

function overlayCacheContextPatch(storage) {
  var patch = {
    apiBase: normalizeStoredApiBase(storage && storage[TRACE_API_BASE_STORAGE_KEY]),
    accountId: normalizeStorageString(storage && storage[TRACE_ACCOUNT_ID_KEY]),
    contextVersion: 1,
  };
  if (!patch.apiBase) delete patch.apiBase;
  if (!patch.accountId) delete patch.accountId;
  return patch;
}

function overlayWorkKeyFromItem(item) {
  if (!item || !item.src || !item.u) return null;
  var url = String(item.u || "");
  if (item.src === "ao3") {
    var ao3 = url.match(/\/works\/(\d+)/);
    return ao3 ? "ao3:" + ao3[1] : null;
  }
  if (item.src === "ffn") {
    var ffn = url.match(/\/s\/(\d+)/);
    return ffn ? "ffn:" + ffn[1] : null;
  }
  return null;
}

function normalizeOverlayPreference(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (raw.browsePreference && typeof raw.browsePreference === "object") {
    return { hidden: raw.browsePreference.hidden === true };
  }
  if (raw.hidden === true) return { hidden: true };
  return null;
}

function normalizeOverlayChapters(raw) {
  if (!raw || typeof raw !== "object") return undefined;
  if (typeof raw.current !== "number" || !Number.isFinite(raw.current)) {
    return undefined;
  }
  var total =
    raw.total === null || raw.total === undefined ? null : Number(raw.total);
  return {
    current: raw.current,
    total: total !== null && Number.isFinite(total) ? total : null,
  };
}

function normalizeOverlayWorkMark(raw) {
  if (!raw || typeof raw !== "object") return null;
  var kind = typeof raw.kind === "string" ? raw.kind : null;
  if (kind !== "abandoned" && kind !== "hiatus") return null;
  var mark = { kind: kind };
  if (raw.challenge && typeof raw.challenge === "object") {
    var challengeKind =
      typeof raw.challenge.kind === "string" ? raw.challenge.kind : null;
    if (
      challengeKind === "source-updated" ||
      challengeKind === "chapter-count-changed"
    ) {
      mark.challenge = { kind: challengeKind };
      var chapterDelta = Number(raw.challenge.chapterDelta);
      if (Number.isFinite(chapterDelta) && chapterDelta > 0) {
        mark.challenge.chapterDelta = Math.trunc(chapterDelta);
      }
    }
  }
  return mark;
}

function normalizeOverlayPrivateContext(raw) {
  if (!raw || typeof raw !== "object") return null;
  var notePreview =
    typeof raw.notePreview === "string"
      ? raw.notePreview.replace(/\s+/g, " ").trim()
      : "";
  if (notePreview.length > 180) {
    notePreview = notePreview.slice(0, 177).trimEnd() + "…";
  }
  var tags = [];
  if (Array.isArray(raw.tags)) {
    var seen = new Set();
    raw.tags.forEach(function (value) {
      if (tags.length >= 5) return;
      if (typeof value !== "string") return;
      var tag = value.replace(/\s+/g, " ").trim();
      if (!tag) return;
      if (tag.length > 100) tag = tag.slice(0, 100).trimEnd();
      var key = tag.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      tags.push(tag);
    });
  }
  var hasNotes = raw.hasNotes === true || notePreview.length > 0;
  var tagCount = Number(raw.tagCount);
  if (!Number.isFinite(tagCount) || tagCount < 0) tagCount = 0;
  tagCount = Math.trunc(tagCount);
  if (tagCount === 0 && tags.length > 0) tagCount = tags.length;
  if (!hasNotes && tagCount === 0 && tags.length === 0) return null;
  return {
    hasNotes: hasNotes,
    tagCount: tagCount,
    notePreview: notePreview || undefined,
    tags: tags.length ? tags : undefined,
  };
}

function normalizeOverlayEntry(entry, preferenceRaw) {
  var preference = normalizeOverlayPreference(preferenceRaw);
  if (!entry) {
    return preference && preference.hidden
      ? { status: null, readerStatus: null, hidden: true }
      : {};
  }
  if (typeof entry === "string") {
    return {
      status: entry,
      readerStatus: entry,
      hidden: preference && preference.hidden === true,
    };
  }
  var entryPreference = normalizeOverlayPreference(entry);
  var status = typeof entry.status === "string" ? entry.status : null;
  var readerStatus =
    typeof entry.readerStatus === "string" ? entry.readerStatus : status;
  return Object.assign({}, entry, {
    status: status,
    readerStatus: readerStatus,
    chapters: normalizeOverlayChapters(entry.chapters),
    hidden:
      (entryPreference && entryPreference.hidden === true) ||
      (preference && preference.hidden === true),
    workMark: normalizeOverlayWorkMark(entry.workMark),
    privateContext: normalizeOverlayPrivateContext(entry.privateContext),
  });
}

function storyEntryChapterCurrent(entry) {
  var current = entry && entry.chapters && entry.chapters.current;
  return typeof current === "number" && Number.isFinite(current) ? current : null;
}

function storyEntrySyncTime(value) {
  var time = Date.parse(typeof value === "string" ? value : "");
  return Number.isFinite(time) ? time : null;
}

function storyOverlayTransientPatch(entry) {
  var patch = {};
  [
    "__traceStatusPending",
    "__traceStatusTarget",
    "__traceStatusError",
    "__traceStatusAlreadySet",
    "__traceAutoTrackPending",
    "__traceAutoTrackError",
    "__traceAutoTrackWaiting",
    "__traceAutoTrackHeld",
    "__traceObservedChapters",
  ].forEach(function (key) {
    if (entry && Object.prototype.hasOwnProperty.call(entry, key)) {
      patch[key] = entry[key];
    }
  });
  return patch;
}

function clearStoryOverlayTransientState(entry) {
  var next = Object.assign({}, entry || {});
  delete next.__traceAutoTrackPending;
  delete next.__traceAutoTrackError;
  delete next.__traceAutoTrackWaiting;
  delete next.__traceAutoTrackHeld;
  delete next.__traceObservedChapters;
  delete next.__traceStatusPending;
  delete next.__traceStatusTarget;
  delete next.__traceStatusError;
  delete next.__traceStatusAlreadySet;
  return next;
}

function mergeStoryOverlayEntries(cachedEntry, optimisticEntry, cacheSyncVersion) {
  if (!cachedEntry) return optimisticEntry || {};
  if (!optimisticEntry) return cachedEntry;

  var cachedCurrent = storyEntryChapterCurrent(cachedEntry);
  var optimisticCurrent = storyEntryChapterCurrent({
    chapters:
      optimisticEntry.__traceObservedChapters || optimisticEntry.chapters,
  });
  var optimisticIsFresher = false;
  if (optimisticCurrent != null && cachedCurrent != null) {
    if (optimisticCurrent > cachedCurrent) {
      optimisticIsFresher = true;
    } else if (optimisticCurrent === cachedCurrent) {
      var equalChapterCacheTime = storyEntrySyncTime(cacheSyncVersion);
      var equalChapterOptimisticTime = storyEntrySyncTime(
        optimisticEntry.__traceSyncVersion,
      );
      optimisticIsFresher =
        equalChapterOptimisticTime != null &&
        (equalChapterCacheTime == null ||
          equalChapterOptimisticTime > equalChapterCacheTime);
    }
  } else if (
    optimisticCurrent != null &&
    cachedCurrent == null &&
    (optimisticCurrent > 0 || !entryStatus(cachedEntry) || entryStatus(cachedEntry) === "SAVED")
  ) {
    optimisticIsFresher = true;
  } else if (cachedCurrent == null) {
    // Trace sends no chapter for a story that's at 0 and isn't Saved.
    var cacheTime = storyEntrySyncTime(cacheSyncVersion);
    var optimisticTime = storyEntrySyncTime(optimisticEntry.__traceSyncVersion);
    optimisticIsFresher =
      optimisticTime != null &&
      (cacheTime == null || optimisticTime > cacheTime);
  }

  if (optimisticIsFresher) {
    return Object.assign({}, cachedEntry, optimisticEntry, {
      chapters:
        optimisticEntry.__traceAutoTrackPending &&
        optimisticEntry.__traceObservedChapters
          ? cachedEntry.chapters || optimisticEntry.chapters
          : optimisticEntry.chapters || cachedEntry.chapters,
      entryId: optimisticEntry.entryId || cachedEntry.entryId,
    });
  }

  return Object.assign(
    {},
    cachedEntry,
    storyOverlayTransientPatch(optimisticEntry),
    {
      entryId: cachedEntry.entryId || optimisticEntry.entryId,
      statusChoicesAvailable:
        cachedEntry.statusChoicesAvailable === true ||
        optimisticEntry.statusChoicesAvailable === true,
    },
  );
}

function autoTrackFingerprint(item) {
  return JSON.stringify({
    src: item && item.src ? item.src : null,
    url: item && item.u ? item.u : null,
    chapterUrl: item && item.chu ? item.chu : null,
    chapter:
      item && typeof item.chn === "number" && Number.isFinite(item.chn)
        ? item.chn
        : null,
  });
}

function storyMetadataFingerprint(item) {
  var normalizeList = function (list) {
    return Array.isArray(list) ? list.slice().sort() : [];
  };

  return JSON.stringify({
    src: item && item.src ? item.src : null,
    url: item && item.u ? item.u : null,
    title: item && item.t ? item.t : null,
    author: item && item.a ? item.a : null,
    rating: item && item.r ? item.r : null,
    status: item && item.s ? item.s : null,
    language: item && item.l ? item.l : null,
    words:
      item && typeof item.w === "number" && Number.isFinite(item.w) ? item.w : null,
    kudos:
      item && typeof item.k === "number" && Number.isFinite(item.k) ? item.k : null,
    hits:
      item && typeof item.h === "number" && Number.isFinite(item.h) ? item.h : null,
    bookmarks:
      item && typeof item.bk === "number" && Number.isFinite(item.bk) ? item.bk : null,
    comments:
      item && typeof item.cc === "number" && Number.isFinite(item.cc) ? item.cc : null,
    published: item && item.pub ? item.pub : null,
    updated: item && item.upd ? item.upd : null,
    chapterTotal:
      item && typeof item.cht === "number" && Number.isFinite(item.cht)
        ? item.cht
        : null,
    chaptersPublished:
      item && typeof item.chPub === "number" && Number.isFinite(item.chPub)
        ? item.chPub
        : null,
    series:
      item && item.ser
        ? {
            name: item.ser.name || null,
            pos:
              typeof item.ser.pos === "number" && Number.isFinite(item.ser.pos)
                ? item.ser.pos
                : null,
            url: item.ser.url || null,
          }
        : null,
    fandoms: normalizeList(item && item.fms),
    warnings: normalizeList(item && item.wrn),
    categories: normalizeList(item && item.cat),
    relationships: normalizeList(item && item.ra),
    romanticRelationships: normalizeList(item && item.rels),
    characters: normalizeList(item && item.chars),
    tags: normalizeList(item && item.tags),
    summary: item && item.sm ? item.sm : null,
  });
}

function shouldBroadcastMetadata(item) {
  try {
    if (!window.sessionStorage) return true;
    var workKey = overlayWorkKeyFromItem(item);
    if (!workKey) return true;
    var raw = window.sessionStorage.getItem(METADATA_BROADCAST_DEDUPE_KEY);
    if (!raw) return true;
    var parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return true;
    return parsed[workKey] !== storyMetadataFingerprint(item);
  } catch (_) {
    return true;
  }
}

function rememberMetadataBroadcast(item) {
  try {
    if (!window.sessionStorage) return;
    var workKey = overlayWorkKeyFromItem(item);
    if (!workKey) return;
    var raw = window.sessionStorage.getItem(METADATA_BROADCAST_DEDUPE_KEY);
    var parsed = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== "object") {
      parsed = {};
    }
    parsed[workKey] = storyMetadataFingerprint(item);
    window.sessionStorage.setItem(
      METADATA_BROADCAST_DEDUPE_KEY,
      JSON.stringify(parsed),
    );
  } catch (_) {
  }
}

var WORK_SUMMARY_BACKFILL_KEY = "trace:work-summary-backfill:v1";
var WORK_SUMMARY_BACKFILL_DELAY_MS = 1_500;
var WORK_SUMMARY_BACKFILL_TIMEOUT_MS = 8_000;
var WORK_SUMMARY_BACKFILL_BACKOFF_MS = 10 * 60 * 1000;
var workSummaryBackfillInFlight = false;
var workSummaryBackfillBackoffUntil = 0;
var AO3_TURN_MESSAGE = "TRACE_AO3_TURN";
var AO3_TURN_WAIT_MAX_MS = 16 * 60 * 1000;

function workSummaryBackfillWorkId(item) {
  if (!item || item.src !== "ao3" || item.ctx !== "story") return null;
  if (item.sm) return null;
  if (!(typeof item.chn === "number" && item.chn > 1)) return null;
  var chapter = String(item.chu || "").match(/\/works\/(\d+)\/chapters\/\d+/);
  var work = String(item.u || "").match(/\/works\/(\d+)/);
  if (!chapter || !work || chapter[1] !== work[1]) return null;
  return work[1];
}

function workSummaryBackfillDay() {
  return new Date().toISOString().slice(0, 10);
}

function workSummaryBackfillTriedToday(workId) {
  try {
    if (!window.sessionStorage) return false;
    var parsed = JSON.parse(window.sessionStorage.getItem(WORK_SUMMARY_BACKFILL_KEY) || "{}");
    return !!parsed && parsed[workId] === workSummaryBackfillDay();
  } catch (_) {
    return false;
  }
}

function rememberWorkSummaryBackfill(workId) {
  try {
    if (!window.sessionStorage) return;
    var today = workSummaryBackfillDay();
    var parsed = JSON.parse(window.sessionStorage.getItem(WORK_SUMMARY_BACKFILL_KEY) || "{}");
    var next = {};
    if (parsed && typeof parsed === "object") {
      for (var key in parsed) {
        if (parsed[key] === today) next[key] = today;
      }
    }
    next[workId] = today;
    window.sessionStorage.setItem(WORK_SUMMARY_BACKFILL_KEY, JSON.stringify(next));
  } catch (_) {
  }
}

function workSummaryBackfillFetch() {
  if (typeof content !== "undefined" && content && typeof content.fetch === "function") {
    return content.fetch.bind(content);
  }
  return typeof fetch === "function" ? fetch : null;
}

function fetchAo3Html(url, done) {
  var fetchFn = workSummaryBackfillFetch();
  if (!fetchFn) {
    done(null, false);
    return;
  }
  var settled = false;
  var facts = null;
  var controller = typeof AbortController === "function" ? new AbortController() : null;
  var finish = function (summary, ok) {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    done(summary, ok, facts);
  };
  var timer = setTimeout(function () {
    if (controller) controller.abort();
    finish(null, false);
  }, WORK_SUMMARY_BACKFILL_TIMEOUT_MS);
  Promise.resolve()
    .then(function () {
      return fetchFn(url, {
        credentials: "include",
        redirect: "follow",
        headers: { Accept: "text/html" },
        signal: controller ? controller.signal : undefined,
      });
    })
    .then(function (response) {
      if (response) {
        var headers = response.headers && typeof response.headers.get === "function" ? response.headers : null;
        facts = {
          status: response.status,
          retryAfter: headers ? headers.get("retry-after") : null,
          cfMitigated: headers ? headers.get("cf-mitigated") : null,
        };
      }
      if (!response || !response.ok) {
        finish(null, false);
        return null;
      }
      return response.text();
    })
    .then(function (html) {
      if (html == null) return;
      finish(html, true);
    })
    .catch(function () {
      finish(null, false);
    });
}

function fetchAo3WorkListing(workId, done) {
  var id = String(workId || "");
  if (!/^\d+$/.test(id) || typeof DOMParser !== "function") {
    done(null, true);
    return;
  }
  var query = encodeURIComponent("id:" + id);
  fetchAo3Html(location.origin + "/works/search?work_search%5Bquery%5D=" + query, function (html, ok, facts) {
    if (!ok) {
      done(null, false, facts);
      return;
    }
    var item = null;
    try {
      var doc = new DOMParser().parseFromString(String(html || ""), "text/html");
      var row = doc.querySelector('li.work.blurb[id="work_' + id + '"]');
      item = row ? extractAO3BlurbData(row, id, "listing") : null;
    } catch (_) {
      item = null;
    }
    done(item && item.t ? item : null, true, facts);
  });
}

function fetchAo3WorkSummary(workId, done) {
  fetchAo3WorkListing(workId, function (item, ok, facts) {
    done(item ? item.sm : null, ok, facts);
  });
}

function takeAo3Turn(go) {
  sendCollectorMessage({ type: AO3_TURN_MESSAGE, action: "take" }, function (reply) {
    var wait = reply && typeof reply.wait === "number" && isFinite(reply.wait) ? reply.wait : 0;
    if (wait > 0) {
      setTimeout(function () {
        takeAo3Turn(go);
      }, Math.min(wait, AO3_TURN_WAIT_MAX_MS));
      return;
    }
    go(reply && reply.turn === true && typeof reply.token === "number" ? reply.token : null);
  });
}

function giveAo3Turn(token, facts) {
  sendCollectorMessageBestEffort({
    type: AO3_TURN_MESSAGE,
    action: "give",
    token: token,
    status: facts && typeof facts.status === "number" ? facts.status : null,
    retryAfter: facts && typeof facts.retryAfter === "string" ? facts.retryAfter : null,
    cfMitigated: facts && typeof facts.cfMitigated === "string" ? facts.cfMitigated : null,
  });
}

function readAo3WorkForSave(workId, done) {
  fetchAo3WorkListing(workId, function (item, ok) {
    if (item) done(item);
    else done(null, ok ? "not_found" : "unavailable");
  });
}
globalThis.__traceReadAo3WorkForSave = readAo3WorkForSave;

function workSummaryBackfillItem(item, summary) {
  var out = {};
  for (var key in item) {
    if (Object.prototype.hasOwnProperty.call(item, key)) out[key] = item[key];
  }
  out.sm = summary;
  out.chn = 1;
  out.chu = null;
  return out;
}

function backfillWorkSummaryNow(item, workId) {
  workSummaryBackfillInFlight = true;
  takeAo3Turn(function (turn) {
    fetchAo3WorkSummary(workId, function (summary, ok, facts) {
      if (turn !== null) giveAo3Turn(turn, facts);
      workSummaryBackfilled(item, summary, ok);
    });
  });
}

function workSummaryBackfilled(item, summary, ok) {
  workSummaryBackfillInFlight = false;
  if (!ok) {
    workSummaryBackfillBackoffUntil = Date.now() + WORK_SUMMARY_BACKFILL_BACKOFF_MS;
    return;
  }
  if (!summary) return;
  sendCollectorMessageBestEffort({
    type: "TRACE_METADATA_BROADCAST",
    payload: {
      s: "ao3",
      at: new Date().toISOString(),
      item: workSummaryBackfillItem(item, summary),
    },
  });
}

function maybeBackfillWorkSummary(item) {
  var workId = workSummaryBackfillWorkId(item);
  if (!workId) return false;
  if (workSummaryBackfillInFlight) return false;
  if (Date.now() < workSummaryBackfillBackoffUntil) return false;
  if (workSummaryBackfillTriedToday(workId)) return false;
  rememberWorkSummaryBackfill(workId);
  workSummaryBackfillInFlight = true;
  var start = function () {
    backfillWorkSummaryNow(item, workId);
  };
  try {
    ext.storage.local.get(["prefMetadataImproveEnabled"], function (res) {
      var enabled = !(res && res.prefMetadataImproveEnabled === false);
      if (!enabled || (ext.runtime && ext.runtime.lastError)) {
        workSummaryBackfillInFlight = false;
        return;
      }
      setTimeout(start, WORK_SUMMARY_BACKFILL_DELAY_MS);
    });
  } catch (_) {
    workSummaryBackfillInFlight = false;
  }
  return true;
}

function sourceStoryIdFromItem(item) {
  var workKey = overlayWorkKeyFromItem(item);
  if (!workKey) return null;
  var parts = workKey.split(":");
  return parts.length === 2 ? parts[1] : null;
}

function listingMetadataRefreshItemFromImportItem(item) {
  var sourceStoryId = sourceStoryIdFromItem(item);
  if (!sourceStoryId || item.src !== "ffn") return null;
  return {
    source: "ffn",
    sourceStoryId: sourceStoryId,
    url: item.u || undefined,
    title: item.t || undefined,
    author: item.a || undefined,
    summary: item.sm || undefined,
    chapters:
      typeof item.cht === "number" && Number.isFinite(item.cht)
        ? item.cht
        : undefined,
    words:
      typeof item.w === "number" && Number.isFinite(item.w)
        ? item.w
        : undefined,
    status: item.cmp || undefined,
    updatedAt: item.upd || undefined,
    publishedAt: item.pub || undefined,
    rating: item.r || undefined,
    language: item.l || undefined,
    fandoms: Array.isArray(item.fms) && item.fms.length ? item.fms : undefined,
    characters:
      Array.isArray(item.chars) && item.chars.length ? item.chars : undefined,
    relationships:
      Array.isArray(item.ra) && item.ra.length
        ? item.ra
        : Array.isArray(item.rels) && item.rels.length
          ? item.rels
          : undefined,
    genre: item.gen || undefined,
  };
}

function listingMetadataRefreshFingerprint(items) {
  return JSON.stringify(
    (items || []).map(function (item) {
      return {
        source: item.source,
        sourceStoryId: item.sourceStoryId,
        url: item.url || null,
        title: item.title || null,
        author: item.author || null,
        summary: item.summary || null,
        chapters:
          typeof item.chapters === "number" && Number.isFinite(item.chapters)
            ? item.chapters
            : null,
        words:
          typeof item.words === "number" && Number.isFinite(item.words)
            ? item.words
            : null,
        status: item.status || null,
        updatedAt: item.updatedAt || null,
        publishedAt: item.publishedAt || null,
        rating: item.rating || null,
        language: item.language || null,
        fandoms: Array.isArray(item.fandoms) ? item.fandoms.slice().sort() : [],
        characters: Array.isArray(item.characters)
          ? item.characters.slice().sort()
          : [],
        relationships: Array.isArray(item.relationships)
          ? item.relationships.slice().sort()
          : [],
        genre: item.genre || null,
      };
    }),
  );
}

function shouldSendListingMetadataRefresh(items) {
  try {
    if (!window.sessionStorage) return true;
    var fingerprint = listingMetadataRefreshFingerprint(items);
    var raw = window.sessionStorage.getItem(LISTING_METADATA_REFRESH_DEDUPE_KEY);
    if (raw === fingerprint) return false;
    window.sessionStorage.setItem(LISTING_METADATA_REFRESH_DEDUPE_KEY, fingerprint);
    return true;
  } catch (_) {
    return true;
  }
}

function collectTrackedListingMetadataRefreshItems(cacheEntries) {
  if (!isFFN()) return [];
  if (/\/s\/\d+(?:\/|$)/.test(location.pathname || "")) return [];
  if (!cacheEntries || typeof cacheEntries !== "object") return [];

  var rows = collectFFNListings();
  if (!rows.length) return [];

  var seen = Object.create(null);
  var out = [];
  for (var i = 0; i < rows.length; i += 1) {
    var item = rows[i];
    var workKey = overlayWorkKeyFromItem(item);
    if (!workKey || !cacheEntries[workKey] || seen[workKey]) continue;
    var refreshItem = listingMetadataRefreshItemFromImportItem(item);
    if (!refreshItem) continue;
    seen[workKey] = true;
    out.push(refreshItem);
    if (out.length >= LISTING_METADATA_REFRESH_ITEM_LIMIT) break;
  }
  return out;
}

function visibleListingWorkKeysForMetadataRefresh() {
  var seen = Object.create(null);
  return collectFFNListings()
    .map(function (item) {
      return overlayWorkKeyFromItem(item);
    })
    .filter(function (workKey) {
      if (!workKey || seen[workKey]) return false;
      seen[workKey] = true;
      return true;
    })
    .slice(0, 250);
}

function submitListingMetadataRefresh(cacheEntries) {
  var items = collectTrackedListingMetadataRefreshItems(cacheEntries);
  if (!items.length || !shouldSendListingMetadataRefresh(items)) return;
  sendCollectorMessageBestEffort({
    type: "TRACE_LIBRARY_METADATA_REFRESH",
    payload: { items: items },
  });
}

function sendListingMetadataRefreshForTrackedItems(attempt) {
  var retryCount =
    typeof attempt === "number" && Number.isFinite(attempt) ? attempt : 0;

  if (KERNEL_SESSION_ACTIVE) {
    var workKeys = visibleListingWorkKeysForMetadataRefresh();
    if (!workKeys.length) return;
    sendCollectorMessage(
      { type: ACCOUNT_PROJECTION_GET_MESSAGE, workKeys: workKeys },
      function (response) {
        if (!response || response.ok !== true) {
          if (retryCount < LISTING_METADATA_REFRESH_MAX_ATTEMPTS) {
            setTimeout(function () {
              sendListingMetadataRefreshForTrackedItems(retryCount + 1);
            }, LISTING_METADATA_REFRESH_RETRY_MS);
          }
          return;
        }
        var entries =
          response.projection &&
          response.projection.entries &&
          typeof response.projection.entries === "object"
            ? response.projection.entries
            : null;
        if (!entries) return;
        submitListingMetadataRefresh(entries);
      },
    );
    return;
  }

  try {
    ext.storage.local.get(
      [
        "authToken",
        OVERLAY_CACHE_KEY,
        TRACE_ACCOUNT_ID_KEY,
        TRACE_API_BASE_STORAGE_KEY,
      ],
      function (res) {
      if (ext.runtime.lastError || !res || !res.authToken) return;

      var cache = overlayCacheForRuntimeContext(res[OVERLAY_CACHE_KEY], res);
      var entries = cache && cache.entries;
      if (!entries || typeof entries !== "object") {
        if (retryCount < LISTING_METADATA_REFRESH_MAX_ATTEMPTS) {
          setTimeout(function () {
            sendListingMetadataRefreshForTrackedItems(retryCount + 1);
          }, LISTING_METADATA_REFRESH_RETRY_MS);
        }
        return;
      }

      submitListingMetadataRefresh(entries);
      },
    );
  } catch (_) {
  }
}

function scheduleListingMetadataRefreshForCurrentPage() {
  if (shouldDisableTraceContentScript()) return;
  if (!isFFN()) return;
  if (/\/s\/\d+(?:\/|$)/.test(location.pathname || "")) return;
  setTimeout(function () {
    sendListingMetadataRefreshForTrackedItems(0);
  }, 250);
}

function recentAutoTrackMarker(key) {
  try {
    if (!window.sessionStorage) return null;
    var raw = window.sessionStorage.getItem(AUTO_TRACK_DEDUPE_KEY);
    if (!raw) return null;
    var parsed = JSON.parse(raw);
    if (!parsed || parsed.key !== key) return null;
    var at = Number(parsed.at || 0);
    return Number.isFinite(at) && Date.now() - at < AUTO_TRACK_DEDUPE_WINDOW_MS ? parsed : null;
  } catch (_) {
    return null;
  }
}

function shouldSkipRecentAutoTrack(item) {
  var key = autoTrackFingerprint(item);
  if (autoTrackOwed && autoTrackOwed.inherited === key && typeof storyAccountBinding === "string") {
    return true;
  }
  return recentAutoTrackMarker(key) !== null;
}

var autoTrackSentHere = null;

function rememberRecentAutoTrack(item, open) {
  try {
    autoTrackSentHere = autoTrackFingerprint(item);
    if (!window.sessionStorage) return;
    var marker = { key: autoTrackSentHere, at: Date.now() };
    if (open === true) marker.open = true;
    window.sessionStorage.setItem(AUTO_TRACK_DEDUPE_KEY, JSON.stringify(marker));
  } catch (_) {
  }
}

function settleRecentAutoTrack() {
  try {
    if (autoTrackSentHere === null) return;
    var marker = recentAutoTrackMarker(autoTrackSentHere);
    if (!marker || marker.open !== true) return;
    window.sessionStorage.setItem(
      AUTO_TRACK_DEDUPE_KEY,
      JSON.stringify({ key: marker.key, at: marker.at }),
    );
  } catch (_) {
  }
}

function forgetRecentAutoTrack(item) {
  try {
    if (!window.sessionStorage) return;
    var raw = window.sessionStorage.getItem(AUTO_TRACK_DEDUPE_KEY);
    if (!raw) return;
    var parsed = JSON.parse(raw);
    if (!parsed || parsed.key !== autoTrackFingerprint(item)) return;
    window.sessionStorage.removeItem(AUTO_TRACK_DEDUPE_KEY);
  } catch (_) {
  }
}

var AUTO_TRACK_UNDELIVERED_RETRY_MS = [1_000, 3_000];

var AUTO_TRACK_TRANSIENT_ERRORS = ["unavailable", "stale"];
var AUTO_TRACK_TRANSIENT_RETRY_MS = 1_500;

var AUTO_TRACK_FAILURE_RECHECK_MS = 4_000;

function sendAutoTrackForStory(validStory, options) {
  if (tracePageManualMode() || traceSavesNothingHere()) return;
  var deliveryAttempt =
    options && Number.isInteger(options.deliveryAttempt) ? options.deliveryAttempt : 0;
  var accountGeneration = storyAccountGeneration;
  var sentWithAccount = typeof storyAccountBinding === "string";
  var sentFromPage = location.href;
  if (sentWithAccount) autoTrackOwed = null;
  autoTrackInFlight += 1;
  rememberRecentAutoTrack(validStory, !sentWithAccount);
  if (!options || options.pendingAlreadySet !== true) {
    updateAutoTrackPendingForStory(validStory);
  }
  sendCollectorMessage(
    {
      type: "TRACE_AUTO_TRACK",
      payload: {
        s: validStory.src,
        at: new Date().toISOString(),
        item: validStory,
      },
    },
    function (response, delivery) {
      autoTrackInFlight = Math.max(0, autoTrackInFlight - 1);
      noteAutoTrackOwed(response, delivery, {
        withAccount: sentWithAccount,
        generation: accountGeneration,
        href: sentFromPage,
      });
      if (!response) {
        if (
          delivery && delivery.undelivered === true &&
          deliveryAttempt < AUTO_TRACK_UNDELIVERED_RETRY_MS.length
        ) {
          var sentFromUrl = location.href;
          setTimeout(function () {
            if (location.href !== sentFromUrl || accountGeneration !== storyAccountGeneration) return;
            sendAutoTrackForStory(validStory, {
              pendingAlreadySet: true,
              deliveryAttempt: deliveryAttempt + 1,
            });
          }, AUTO_TRACK_UNDELIVERED_RETRY_MS[deliveryAttempt]);
          return;
        }
        forgetRecentAutoTrack(validStory);
        updateAutoTrackFailureForStory(validStory, "network_error");
        return;
      }
      if (response.ok !== true && response.queued === true) {
        // Trace in the background keeps this save and sends it once it can.
        forgetRecentAutoTrack(validStory);
        updateAutoTrackWaitingForStory(validStory);
        return;
      }
      if (
        response.ok !== true &&
        AUTO_TRACK_TRANSIENT_ERRORS.indexOf(response.error) >= 0 &&
        !(options && options.transientRetried === true)
      ) {
        var retryFromUrl = location.href;
        setTimeout(function () {
          if (location.href !== retryFromUrl || accountGeneration !== storyAccountGeneration) return;
          sendAutoTrackForStory(validStory, {
            pendingAlreadySet: true,
            deliveryAttempt: deliveryAttempt,
            transientRetried: true,
          });
        }, AUTO_TRACK_TRANSIENT_RETRY_MS);
        return;
      }
      if (response && response.error === "private_browsing") {
        forgetRecentAutoTrack(validStory);
        updateAutoTrackFailureForStory(validStory, "private_browsing");
        return;
      }
      if (!response || response.ok !== true) {
        if (!(response && response.error === "free_limit_reached")) {
          forgetRecentAutoTrack(validStory);
        }
        updateAutoTrackFailureForStory(validStory, response && response.error);
        if (response && response.error === "free_limit_reached") {
          showCapacityRecoveryNotice(response.capacity, false, "refused");
        }
        return;
      }
      applyConfirmedOverlayUpdateForStory(validStory, response);
    },
  );
}

function applyConfirmedOverlayUpdateForStory(item, response) {
  var workKey = overlayWorkKeyFromItem(item);
  if (!workKey) return;

  if (response && response.state && response.state.status === "saved") {
    applyBackgroundWorkStateForStory(workKey, response.state);
    if (response.state.entry && typeof response.state.entry === "object") {
      writeConfirmedOverlayEntryForStory(workKey, response.state.entry, function () {
        if (getWorkKeyFromUrl() === workKey) {
          renderQuickAddButton(workKey);
        }
      });
      return;
    }
    queryBackgroundWorkStateForStory(workKey);
    return;
  }

  queryBackgroundWorkStateForStory(workKey);
}

function rerenderStoryHandleForWorkKey(workKey) {
  if (!storyQuickAddUiReady) return;
  if (!workKey || getWorkKeyFromUrl() !== workKey) return;
  renderQuickAddButton(workKey);
}

function optimisticStoryEntryHasLibraryState(entry) {
  return !!(entry && (entry.readerStatus || entry.status || entry.hidden));
}

function pendingAutoTrackPatchForStaleEntry(entry, optimisticEntry) {
  if (
    !optimisticEntry ||
    optimisticEntry.__traceAutoTrackPending !== true ||
    !optimisticEntry.__traceObservedChapters
  ) {
    return {};
  }
  var observedChapter = storyEntryChapterCurrent({
    chapters: optimisticEntry.__traceObservedChapters,
  });
  var confirmedChapter = storyEntryChapterCurrent(entry);
  if (
    observedChapter == null ||
    (confirmedChapter != null && confirmedChapter >= observedChapter)
  ) {
    return {};
  }
  return {
    __traceAutoTrackPending: true,
    __traceAutoTrackError: null,
    __traceObservedChapters: optimisticEntry.__traceObservedChapters,
  };
}

function applyBackgroundWorkStateForStory(workKey, state, options) {
  if (!workKey || !state || state.workKey !== workKey) return false;
  if (state.status === "pending") {
    var prevPending = optimisticStoryPageEntries[workKey] || {};
    if (optimisticStoryEntryHasLibraryState(prevPending)) return false;
    optimisticStoryPageEntries[workKey] = Object.assign({}, prevPending, {
      __traceAutoTrackPending: true,
      __traceAutoTrackError: null,
    });
    return true;
  }

  if (state.status === "saved") {
    noteStoryAskWhenRead(workKey, state);
    var previousEntry = optimisticStoryPageEntries[workKey] || {};
    var entry =
      state.entry && typeof state.entry === "object"
        ? normalizeOverlayEntry(state.entry)
        : {};
    var pendingPatch =
      options && options.preservePendingIfUnacknowledged === true
        ? pendingAutoTrackPatchForStaleEntry(entry, previousEntry)
        : {};
    optimisticStoryPageEntries[workKey] = Object.assign(
      {},
      entry,
      {
        entryId: state.entryId || entry.entryId,
        statusChoicesAvailable: !!(state.entryId || entry.entryId),
        __traceSyncVersion:
          typeof state.syncVersion === "string" ? state.syncVersion : null,
        __traceAutoTrackPending: false,
        __traceAutoTrackError: null,
        __traceAutoTrackWaiting: !!(options && options.waitingToSave === true),
      },
      pendingPatch,
    );
    return true;
  }

  if (state.status === "error") {
    var prevError = optimisticStoryPageEntries[workKey] || {};
    if (optimisticStoryEntryHasLibraryState(prevError)) return false;
    optimisticStoryPageEntries[workKey] = Object.assign({}, prevError, {
      __traceAutoTrackPending: false,
      __traceAutoTrackError: state.error || "network_error",
    });
    return true;
  }

  return false;
}

function writeConfirmedOverlayEntryForStory(workKey, entry, cb, expectedAccountId) {
  if (!workKey || !entry || typeof entry !== "object") {
    if (typeof cb === "function") cb(false);
    return;
  }
  if (KERNEL_SESSION_ACTIVE) {
    if (typeof cb === "function") cb(true);
    return;
  }

  ext.storage.local.get(
    [
      "authToken",
      OVERLAY_CACHE_KEY,
      TRACE_ACCOUNT_ID_KEY,
      TRACE_API_BASE_STORAGE_KEY,
    ],
    function (res) {
    if (ext.runtime.lastError || !res || !res.authToken) {
      if (typeof cb === "function") cb(false);
      return;
    }

    var activeAccountId = normalizeStorageString(res[TRACE_ACCOUNT_ID_KEY]);
    if (
      expectedAccountId &&
      (!activeAccountId || activeAccountId !== normalizeStorageString(expectedAccountId))
    ) {
      if (typeof cb === "function") cb(false);
      return;
    }

    var cache = overlayCacheForRuntimeContext(res[OVERLAY_CACHE_KEY], res) || {};
    var entries = Object.assign({}, cache.entries || {});
    entries[workKey] = entry;
    ext.storage.local.set(
      {
        [OVERLAY_CACHE_KEY]: Object.assign(
          {},
          cache,
          overlayCacheContextPatch(res),
          { entries: entries },
        ),
      },
      function () {
        if (typeof cb === "function") cb(!ext.runtime.lastError);
      },
    );
    },
  );
}

function noteStoryAskWhenRead(workKey, state) {
  var entryId = state && (state.entryId || (state.entry && state.entry.entryId));
  if (
    !entryId ||
    typeof state.askWhenRead !== "boolean" ||
    typeof state.askWhenReadUntil !== "number" ||
    !Number.isFinite(state.askWhenReadUntil)
  ) {
    delete storyAskWhenRead[workKey];
    return;
  }
  storyAskWhenRead[workKey] = { entryId: entryId, ask: state.askWhenRead, until: state.askWhenReadUntil };
}

function storyAsksWhenRead(workKey, entry, status) {
  var kept = storyAskWhenRead[workKey];
  var current = entryStatus(entry);
  return !!kept && kept.ask === true &&
    kept.entryId === (entry && entry.entryId) &&
    Date.now() <= kept.until &&
    (status === "FINISHED" || status === "DROPPED") &&
    current !== status && current !== "FINISHED";
}

function whenReadChoices(now) {
  var date = now || new Date();
  var year = date.getFullYear();
  var asked = date.getMonth() === 0 ? year - 1 : year;
  return [
    { label: "Just now", readEarlier: null },
    { label: date.getMonth() === 0 ? "Last year" : "Earlier this year", readEarlier: { year: asked } },
    { label: "Longer ago", readEarlier: { beforeYear: asked } },
  ];
}

// Moving a Finished story on: a new read, or it was never finished.
function leaveFinishedQuestion(status) {
  var label = readerStatusChoiceLabel(status);
  return {
    title: "Change Finished to " + label + "?",
    lines: [
      (status === "READING"
        ? "Read it again starts a new read from the beginning."
        : "Read it again starts a new read, marked " + label + ".") + " This finish stays in your history.",
      "I didn’t finish it marks the story " + label + " and removes this finish.",
    ],
    choices: [
      { key: "readAgain", label: "Read it again", answer: { leaveFinished: "readAgain" } },
      { key: "didNotFinish", label: "I didn’t finish it", answer: { leaveFinished: "didNotFinish" } },
    ],
  };
}

function storyStatusQuestion(workKey, entry, status) {
  if (entryStatus(entry) === "FINISHED" && status !== "FINISHED") return leaveFinishedQuestion(status);
  if (!storyAsksWhenRead(workKey, entry, status)) return null;
  return {
    title: "When did you read it?",
    lines: [],
    choices: whenReadChoices().map(function (choice) {
      return {
        key: choice.readEarlier ? (choice.readEarlier.year ? "year" : "before") : "now",
        label: choice.label,
        answer: choice.readEarlier ? { readEarlier: choice.readEarlier } : null,
      };
    }),
  };
}

function whenReadStatusLabel(status, readEarlier) {
  var label = readerStatusChoiceLabel(status);
  if (status !== "FINISHED" || !readEarlier) return label;
  return readEarlier.year ? label + ", in " + readEarlier.year : label + ", before " + readEarlier.beforeYear;
}

function queryBackgroundWorkStateForStory(workKey) {
  if (!workKey) return;
  sendCollectorMessage(
    { type: WORK_STATE_GET_MESSAGE, workKey: workKey },
    function (response) {
      if (!response || response.ok !== true) return;
      var waitingToSave = response.waitingToSave === true;
      if (!response.state) {
        if (applyAutoTrackWaitingForStory(workKey, waitingToSave)) {
          rerenderStoryHandleForWorkKey(workKey);
        }
        return;
      }
      if (
        applyBackgroundWorkStateForStory(workKey, response.state, {
          preservePendingIfUnacknowledged: true,
          waitingToSave: waitingToSave,
        })
      ) {
        rerenderStoryHandleForWorkKey(workKey);
      }
    },
  );
}

// A story that isn't in the Library yet can still have a save waiting to be sent.
function applyAutoTrackWaitingForStory(workKey, waitingToSave) {
  var prev = optimisticStoryPageEntries[workKey];
  if (waitingToSave) {
    if (prev && (prev.__traceAutoTrackPending === true || prev.__traceAutoTrackWaiting === true)) {
      return false;
    }
    optimisticStoryPageEntries[workKey] = Object.assign({}, prev || {}, {
      __traceAutoTrackPending: false,
      __traceAutoTrackError: null,
      __traceAutoTrackWaiting: true,
    });
    return true;
  }
  if (!prev || prev.__traceAutoTrackWaiting !== true) return false;
  if (!optimisticStoryEntryHasLibraryState(prev)) {
    delete optimisticStoryPageEntries[workKey];
  } else {
    optimisticStoryPageEntries[workKey] = Object.assign({}, prev, { __traceAutoTrackWaiting: false });
  }
  return true;
}

function clearStoryAuthError(workKey) {
  var entry = optimisticStoryPageEntries[workKey];
  if (
    !entry ||
    (entry.__traceAutoTrackError !== "auth_expired" &&
      entry.__traceAutoTrackError !== "not_authenticated")
  ) {
    return;
  }
  if (!optimisticStoryEntryHasLibraryState(entry)) {
    delete optimisticStoryPageEntries[workKey];
    return;
  }
  optimisticStoryPageEntries[workKey] = Object.assign({}, entry, {
    __traceAutoTrackError: null,
  });
}

function requestStoryAuthRefreshOnResume(workKey) {
  if (KERNEL_SESSION_ACTIVE) return;
  if (!storyAuthRecoveryNeeded || storyAuthRefreshInFlight) return;
  var now = Date.now();
  if (now - storyAuthRefreshLastAttemptAt < 1500) return;
  storyAuthRefreshLastAttemptAt = now;
  storyAuthRefreshInFlight = true;
  sendCollectorMessage(
    { type: TRACE_IOS_AUTH_REFRESH_REQUEST_MESSAGE },
    function (response) {
      storyAuthRefreshInFlight = false;
      if (!response || response.ok !== true) return;
      clearStoryAuthError(workKey);
      renderQuickAddButton(workKey);
    },
  );
}

function updateAutoTrackPendingForStory(item) {
  var workKey = overlayWorkKeyFromItem(item);
  if (!workKey) return;
  var prev = optimisticStoryPageEntries[workKey] || {};
  var observedChapter =
    item && typeof item.chn === "number" && Number.isFinite(item.chn)
      ? Math.max(1, Math.trunc(item.chn))
      : null;
  var observedTotal =
    item && typeof item.cht === "number" && Number.isFinite(item.cht)
      ? Math.max(observedChapter || 1, Math.trunc(item.cht))
      : null;
  var pending = Object.assign({}, prev, {
    __traceAutoTrackPending: true,
    __traceAutoTrackError: null,
  });
  if (observedChapter != null) {
    pending.__traceObservedChapters = {
      current: observedChapter,
      total: observedTotal,
    };
  }
  optimisticStoryPageEntries[workKey] = pending;
  rerenderStoryHandleForWorkKey(workKey);
}

function clearAutoTrackPendingForStory(item) {
  var workKey = overlayWorkKeyFromItem(item);
  if (!workKey) return;
  var prev = optimisticStoryPageEntries[workKey];
  if (!prev || prev.__traceAutoTrackPending !== true) return;
  var next = Object.assign({}, prev);
  delete next.__traceAutoTrackPending;
  delete next.__traceAutoTrackError;
  delete next.__traceObservedChapters;
  if (Object.keys(next).length === 0) {
    delete optimisticStoryPageEntries[workKey];
  } else {
    optimisticStoryPageEntries[workKey] = next;
  }
  rerenderStoryHandleForWorkKey(workKey);
}

var autoTrackAwaitingLink = false;

var autoTrackOwed = null;
var autoTrackInFlight = 0;
var AUTO_TRACK_INHERITED_GRACE_MS = 4_000;

function noteAutoTrackOwed(response, delivery, sent) {
  var refused = !!response && response.ok !== true && response.error === "unavailable";
  var neverLeft = !response && !!delivery && delivery.undelivered === true;
  if (!refused && !neverLeft) {
    autoTrackOwed = null;
    return;
  }
  if (refused && !sent.withAccount) {
    autoTrackOwed = { href: sent.href, generation: sent.generation };
  }
  payOwedAutoTrack();
}

function inheritOpenAutoTrack(item) {
  if (autoTrackOwed) return;
  var key = autoTrackFingerprint(item);
  var marker = recentAutoTrackMarker(key);
  if (!marker || marker.open !== true) return;
  autoTrackOwed = { href: location.href, inherited: key, account: null, item: item };
  payOwedAutoTrack();
}

function payOwedAutoTrack() {
  var owed = autoTrackOwed;
  if (!owed) return;
  if (owed.inherited) {
    if (owed.account === null) {
      if (typeof storyAccountBinding !== "string") return;
      owed.account = storyAccountBinding;
    } else if (storyAccountBinding !== owed.account) {
      autoTrackOwed = null;
      return;
    }
  } else {
    if (typeof storyAccountBinding !== "string") return;
    if (storyAccountGeneration !== owed.generation + 1) {
      autoTrackOwed = null;
      return;
    }
  }
  if (owed.href !== location.href) {
    autoTrackOwed = null;
    return;
  }
  if (autoTrackInFlight > 0) return;
  if (shouldDelayAutoTrackUntilVisible()) return;
  if (owed.inherited) {
    confirmInheritedAutoTrack(owed);
    return;
  }
  scheduleAutoTrackForCurrentPage();
}

function confirmInheritedAutoTrack(owed) {
  if (owed.waiting === true) return;
  owed.waiting = true;
  updateAutoTrackPendingForStory(owed.item);
  setTimeout(function () {
    if (autoTrackOwed !== owed) return;
    var workKey = getWorkKeyFromUrl();
    sendCollectorMessage(
      { type: WORK_STATE_GET_MESSAGE, workKey: workKey },
      function (response) {
        if (autoTrackOwed !== owed) return;
        var saved = !!response && !!response.state && response.state.status === "saved";
        try {
          if (saved) {
            window.sessionStorage.setItem(
              AUTO_TRACK_DEDUPE_KEY,
              JSON.stringify({ key: owed.inherited, at: Date.now() }),
            );
          } else if (recentAutoTrackMarker(owed.inherited)) {
            window.sessionStorage.removeItem(AUTO_TRACK_DEDUPE_KEY);
          }
        } catch (_) {
        }
        if (saved) {
          autoTrackOwed = null;
          if (applyBackgroundWorkStateForStory(workKey, response.state)) {
            rerenderStoryHandleForWorkKey(workKey);
          }
          return;
        }
        autoTrackOwed = { href: owed.href, generation: storyAccountGeneration - 1 };
        payOwedAutoTrack();
      },
    );
  }, AUTO_TRACK_INHERITED_GRACE_MS);
}

function retryAutoTrackAfterLink() {
  if (!autoTrackAwaitingLink) return;
  autoTrackAwaitingLink = false;
  setTimeout(scheduleAutoTrackForCurrentPage, 800);
}

function browserIsOffline() {
  try {
    return typeof navigator !== "undefined" && navigator.onLine === false;
  } catch (_) {
    return false;
  }
}

// Offline, the save waits for the connection; online, Trace itself couldn't be
// reached (or asked to wait), so it only says the save is coming.
function autoTrackWaitingLabel() {
  return browserIsOffline() ? "Will save when online" : "Will save soon";
}

// Trace in the background sent a waiting save, or dropped it: the page shows
// the story as the Library now holds it, without asking again.
function applyWaitingSaveCleared(workKey, state) {
  if (state && typeof state === "object" && state.workKey === workKey) {
    return applyBackgroundWorkStateForStory(workKey, state, {
      preservePendingIfUnacknowledged: true,
      waitingToSave: false,
    });
  }
  return applyAutoTrackWaitingForStory(workKey, false);
}

function updateAutoTrackWaitingForStory(item) {
  var workKey = overlayWorkKeyFromItem(item);
  if (!workKey) return;
  var prev = optimisticStoryPageEntries[workKey] || {};
  var waiting = Object.assign({}, prev, {
    __traceAutoTrackPending: false,
    __traceAutoTrackError: null,
    __traceAutoTrackWaiting: true,
  });
  if (waiting.__traceObservedChapters) {
    delete waiting.__traceObservedChapters;
  }
  optimisticStoryPageEntries[workKey] = waiting;
  rerenderStoryHandleForWorkKey(workKey);
}

function updateAutoTrackFailureForStory(item, error) {
  if (error === "not_authenticated" || error === "auth_expired" || error === "reconnect_required") {
    autoTrackAwaitingLink = true;
  }
  var workKey = overlayWorkKeyFromItem(item);
  if (!workKey) return;
  var prev = optimisticStoryPageEntries[workKey] || {};
  if (error === "ignored_sender" || error === "private_browsing") {
    delete optimisticStoryPageEntries[workKey];
    rerenderStoryHandleForWorkKey(workKey);
    return;
  }
  var failed = Object.assign({}, prev, {
    __traceAutoTrackPending: false,
    __traceAutoTrackError: error || "network_error",
  });
  if (failed.__traceObservedChapters) {
    delete failed.__traceObservedChapters;
  }
  optimisticStoryPageEntries[workKey] = failed;
  rerenderStoryHandleForWorkKey(workKey);
  if (error !== "free_limit_reached") {
    var failedFromUrl = location.href;
    setTimeout(function () {
      if (location.href !== failedFromUrl) return;
      recheckAutoTrackFailureForStory(workKey);
    }, AUTO_TRACK_FAILURE_RECHECK_MS);
  }
}

function recheckAutoTrackFailureForStory(workKey) {
  var shown = optimisticStoryPageEntries[workKey];
  if (!shown || !(shown.__traceAutoTrackError || shown.__traceAutoTrackWaiting)) return;
  queryBackgroundWorkStateForStory(workKey);
}

function isAO3() {
  const h = location.hostname.toLowerCase();
  return (
    h === "archiveofourown.org" || h.endsWith(".archiveofourown.org") ||
    h === "archiveofourown.gay" || h.endsWith(".archiveofourown.gay") ||
    h === "archive.transformativeworks.org" ||
    h === "ao3.org"
  );
}
function isFFN() {
  return /(^|\.)fanfiction\.net$/i.test(location.hostname);
}
function isFFNMobile() {
  return /^m\.fanfiction\.net$/i.test(location.hostname);
}
function isFFNDesktop() {
  return /(^|\.)fanfiction\.net$/i.test(location.hostname) && !isFFNMobile();
}

function absAo3Url(href) {
  const h = String(href || "").trim();
  if (!h) return null;
  if (/^https?:\/\//i.test(h)) return h;
  const path = h.startsWith("/") ? h : `/${h}`;
  try {
    return new URL(path, location.origin).href;
  } catch {
    return null;
  }
}

function ao3StatsRoot(scope) {
  return one(scope, "dd.stats dl.stats") || one(scope, "dl.stats");
}

function parseAO3Series(scope) {
  if (!scope) return null;
  const ddSeries = one(scope, "dd.series");
  if (ddSeries) {
    const posSpan = one(ddSeries, "span.position");
    const seriesA =
      (posSpan && one(posSpan, "a[href*='/series/']")) || one(ddSeries, "a[href*='/series/']");
    if (seriesA) {
      const name = txt(seriesA);
      const url = absAo3Url(seriesA.getAttribute("href"));
      let pos = null;
      const probe = (posSpan && posSpan.textContent) || ddSeries.textContent || "";
      const m = probe.match(/Part\s+(\d+)\s+of/i);
      if (m) pos = parseInt(m[1], 10);
      return { name, pos, url };
    }
  }
  const liSer = one(scope, "ul.series li");
  if (liSer) {
    const seriesA = one(liSer, "a[href*='/series/']");
    if (seriesA) {
      const name = txt(seriesA);
      const url = absAo3Url(seriesA.getAttribute("href"));
      const strong = one(liSer, "strong");
      const pos = strong ? num(txt(strong)) : null;
      return { name, pos, url };
    }
  }
  return null;
}

function ao3ListingWarnings(row) {
  const selectors = [
    "ul.tags.commas li.warnings a.tag",
    "ul.tags.commas li[class*='warning'] a.tag",
    "dd.warning.tags a.tag",
    ".work .tags li.warnings a.tag",
  ];
  const out = [];
  for (const sel of selectors) {
    for (const t of qsa(row, sel).map(txt).filter(Boolean)) out.push(t);
  }
  if (out.length) return dedup(out);
  const req = one(row, "ul.required-tags");
  if (!req) return [];
  for (const span of qsa(req, "span.warnings[title], .warnings[title]")) {
    const title = span.getAttribute("title");
    if (!title) continue;
    for (const part of title.split(/\s*,\s*/)) {
      const s = part.trim();
      if (s) out.push(s);
    }
  }
  return dedup(out);
}

function ao3ListingCategories(row) {
  const fromDd = dedup(qsa(row, "dd.category.tags a.tag").map(txt).filter(Boolean));
  if (fromDd.length) return fromDd;
  const sym = one(row, ".required-tags .category");
  const title = sym && sym.getAttribute("title");
  if (title) return dedup(title.split(/\s*,\s*/).map((s) => s.trim()).filter(Boolean));
  return [];
}

function extractFFNFandomMobile() {
  const root = one(document, "#content") || document;
  const links = qsa(root, 'a[href*="/book/"]');
  for (const link of links) {
    const href = link.getAttribute("href") || "";
    if (/\/book\/?$/.test(href)) continue;
    if (/\/(communities|forums|crossovers)\//.test(href)) continue;
    if (/[?&]/.test(href)) continue;
    const t = (link.textContent || "").trim();
    if (t) return t;
  }
  const booksLink = links.find(l => /\/book\/?$/.test(l.getAttribute("href") || ""));
  if (booksLink) {
    let n = booksLink.nextSibling;
    while (n) {
      if (n.nodeType === 3) {
        const raw = (n.nodeValue || "").replace(/[»]/g, "").trim();
        if (raw && raw.length >= 2) return raw;
      }
      n = n.nextSibling;
    }
  }
  return null;
}

function extractFFNXutimes(html) {
  if (!html) return { pub: null, upd: null };
  const pubM = html.match(/Published:\s*<span[^>]*\bdata-xutime="(\d+)"/i);
  const updM = html.match(/Updated:\s*<span[^>]*\bdata-xutime="(\d+)"/i);
  return {
    pub: pubM ? pubM[1] : null,
    upd: updM ? updM[1] : null,
  };
}

function parseFFNMetaMobile(text, html) {
  const meta = String(text || "").replace(/\s+/g, " ").trim();
  const out = {};
  let m;

  m = meta.match(/Rated:\s*([^,]+)/i);
  if (m) {
    const rt = m[1].trim().replace(/^Fiction\s+/i, "").trim();
    const rm = rt.match(/^([A-Z]\+?)\b/i);
    out.r = rm ? rm[1] : rt;
  }

  const lang = extractFFNLanguageFromMeta(meta);
  if (lang) out.l = lang;

  m = meta.match(/Words:\s*([\d.,]+\s*[km]?\+?)/i);
  if (m) out.w = count(m[1]);

  m = meta.match(/Favs:\s*([\d.,]+\s*[km]?\+?)/i);
  if (m) out.fav = count(m[1]);

  m = meta.match(/Follows:\s*([\d.,]+\s*[km]?\+?)/i);
  if (m) out.fol = count(m[1]);

  m = meta.match(/Reviews:\s*([\d.,]+\s*[km]?\+?)/i);
  if (m) out.rev = count(m[1]);

  const commaStyle = parseFFNCommaGenreAndChars(meta);
  if (commaStyle.genre) out.gen = commaStyle.genre;

  m = meta.match(/Chapters:\s*(\d+)/i);
  if (m) out.chn = num(m[1]);

  const xu = extractFFNXutimes(html || "");
  if (xu.pub) out.pub = xu.pub;
  else {
    m = meta.match(/Published:\s*([A-Za-z]{3}\s+\d{1,2},\s*\d{4}[^,]*)/i);
    if (m) out.pub = m[1].trim();
  }
  if (xu.upd) out.upd = xu.upd;
  else {
    m = meta.match(/Updated:\s*([A-Za-z]{3}\s+\d{1,2},\s*\d{4}[^,]*)/i);
    if (m) out.upd = m[1].trim();
  }

  if (looksLikeFFNCommaSeparatedMeta(meta)) {
    out.chars = commaStyle.chars;
    out.rels = commaStyle.rels;
  } else {
    const cr = extractFFNDesktopCharsAndRels(meta);
    out.chars = cr.chars;
    out.rels = cr.rels;
  }

  return out;
}

function parseFFNMobileListingMeta(text, html) {
  const meta = String(text || "").replace(/\s+/g, " ").trim();
  const out = {};

  const parts = splitFFNCommaMetaTokens(meta);
  if (parts.length >= 1) {
    const ratingToken = String(parts[0] || "").replace(/^Rated:\s*/i, "");
    const rm = ratingToken.match(/(?:Fiction\s*)?([A-Z]\+?)/i);
    out.r = rm ? rm[1] : ratingToken || null;
  }

  const lang = extractFFNLanguageFromMeta(meta);
  if (lang) out.l = lang;

  let m;
  const commaStyle = parseFFNCommaGenreAndChars(meta);
  if (commaStyle.genre) out.gen = commaStyle.genre;

  m = meta.match(/chapters:\s*(\d+)/i);
  if (m) out.chn = num(m[1]);

  m = meta.match(/words:\s*([\d.,]+\s*[km]?\+?)/i);
  if (m) out.w = count(m[1]);

  m = meta.match(/favs:\s*([\d.,]+\s*[km]?\+?)/i);
  if (m) out.fav = count(m[1]);

  m = meta.match(/follows:\s*([\d.,]+\s*[km]?\+?)/i);
  if (m) out.fol = count(m[1]);

  const xu = extractFFNXutimes(html || "");
  if (xu.upd) out.upd = xu.upd;
  else {
    m = meta.match(/updated:\s*([^,]+?)(?=\s+published:|\s*,\s*[A-Za-z]|$)/i);
    if (m) out.upd = m[1].trim();
  }
  if (xu.pub) out.pub = xu.pub;
  else {
    m = meta.match(/published:\s*([^,]+?)(?=\s*,\s*[A-Za-z]|$)/i);
    if (m) out.pub = m[1].trim();
  }

  if (/status:\s*complete\b/i.test(meta) || /,\s*complete\s*$/i.test(meta)) {
    out.cmp = "complete";
  }

  const lineChars = parseFFNCommaCharsFromWholeLine(meta);
  out.chars = lineChars.chars;
  out.rels = lineChars.rels;

  return out;
}

function extractMobileRowSummary(row, authorLink, grayDiv) {
  if (!row) return null;
  var startNode = authorLink || null;
  if (!startNode) {
    var storyLinks = qsa(row, 'a[href*="/s/"]');
    startNode = storyLinks.length ? storyLinks[storyLinks.length - 1] : null;
  }
  if (!startNode) return null;
  let out = "";
  let n = startNode.nextSibling;
  while (n) {
    if (grayDiv && n === grayDiv) break;
    if (n.nodeType === 3) {
      out += " " + (n.nodeValue || "");
    } else if (n.nodeType === 1) {
      const el = n;
      out += " " + (el.textContent || "");
    }
    n = n.nextSibling;
  }
  out = out.replace(/\s+/g, " ").trim();
  return out || null;
}

function canonicalFFN(href) {
  const h = String(href || "").trim();
  if (!h) return null;
  if (/^https?:\/\//i.test(h)) {
    try {
      const u = new URL(h);
      return `https://www.fanfiction.net${u.pathname}`;
    } catch { }
  }
  const path = h.startsWith("/") ? h : `/${h}`;
  return `https://www.fanfiction.net${path}`;
}

function ffnMobileListFandom() {
  const isAuthorPage = /\/u\/\d+(?:\/|$)/.test(location.pathname || "");
  return isAuthorPage ? null : extractFFNFandomMobile() || extractFFNFandom() || null;
}

// A phone row's line without the fandom it starts with where a list mixes
// them (an author's page, a search): "Pride and Prejudice, T, English, …".
function ffnMobileRowFacts(meta) {
  const tokens = splitFFNCommaMetaTokens(meta);
  const isRating = (token) => /^(?:Rated:\s*)?(?:Fiction\s*)?(?:K\+?|T|MA?)$/.test(token || "");
  // "K" is a fandom too, so the rating is the last of them in a row.
  const at = tokens.findIndex((token, i) => isRating(token) && !isRating(tokens[i + 1]));
  return at > 0
    ? { facts: tokens.slice(at).join(", "), ownFandom: true }
    : { facts: meta, ownFandom: false };
}

function ffnMobileListingItem(listedRow, listFandom) {
  const row = stripTraceUiFromClone(listedRow);
  const titleA = one(row, 'a[href*="/s/"]');
  if (!titleA) return null;

  const href = titleA.getAttribute("href") || "";
  if (!/\/s\/\d+/.test(href)) return null;

  const title = (titleA.textContent || "").trim();
  const authorA = one(row, 'a[href*="/u/"]');
  const author = txt(authorA);

  const gray = one(row, "div.gray");
  const { facts, ownFandom } = ffnMobileRowFacts(txt(gray) || "");
  const metaHtml = gray ? gray.innerHTML || "" : "";
  const p = parseFFNMobileListingMeta(facts, metaHtml);
  const fandom = ownFandom ? null : listFandom;
  const summary = extractMobileRowSummary(row, authorA, gray);
  const revA = one(row, 'a[href*="/r/"]');
  const rev = count(txt(revA));

  const chapters = ffnImportChapters(1, p.chn ?? null);

  return {
    src: "ffn",
    ctx: "listing",
    u: canonicalFFN(href)?.split("#")[0],
    t: title,
    a: author,
    sm: summary,
    w: p.w ?? null,
    chn: chapters.chn,
    cht: chapters.cht,
    l: p.l ?? null,
    upd: p.upd ?? null,
    pub: p.pub ?? null,
    rev: rev ?? p.rev ?? null,
    fav: p.fav ?? null,
    fol: p.fol ?? null,
    gen: normalizeGenre(p.gen) ?? null,
    cmp: p.cmp ?? null,
    fms: fandom ? [fandom] : [],
    chars: p.chars ?? [],
    rels: p.rels ?? [],
    ra: p.rels ?? [],
    r: p.r ?? null
  };
}

function collectFFNListingsMobile() {
  const root = one(document, "#content") || document;
  const rows = qsa(root, "div.bs.brb");
  if (!rows.length) return [];

  const fandom = ffnMobileListFandom();
  return rows.map((row) => ffnMobileListingItem(row, fandom)).filter(Boolean);
}

function collectFFNStoryMobile() {
  const urlMatch = (location.pathname || "").match(/\/s\/(\d+)(?:\/(\d+))?/);
  if (!urlMatch) return null;
  const id = urlMatch[1];
  const currentChapter = urlMatch[2] ? parseInt(urlMatch[2], 10) : 1;

  const root = one(document, "#content") || document;
  const title = (document.title || "")
    .replace(/\s*[-|]\s*FanFiction(?:\.net)?\s*$/i, "")
    .replace(/^Fanfic:\s*/i, "")
    .replace(/\s+Ch\s+\d+,.*$/i, "")
    .trim();
  const author = txt(root.querySelector('a[href*="/u/"]')) || null;
  let summary = null;
  let summaryLen = 0;
  const tn = (title || "").trim();
  const an = (author || "").trim();
  for (const el of qsa(root, "div.xcontrast_txt")) {
    if (el.closest && el.closest("#storycontent, .storycontent, #storytext, .storytext")) continue;
    const s = txt(el);
    if (!s || s.length < 40) continue;
    if (tn && s === tn) continue;
    if (an && s === an) continue;
    if (/^Rated:\s*/i.test(s)) continue;
    if (s.length > summaryLen) {
      summary = s;
      summaryLen = s.length;
    }
  }
  if (!summary) {
    const oneTxt = txt(root.querySelector(".xcontrast_txt"));
    if (
      oneTxt &&
      oneTxt.length >= 40 &&
      oneTxt !== tn &&
      oneTxt !== an &&
      !/^Rated:\s*/i.test(oneTxt)
    ) {
      summary = oneTxt;
    }
  }

  const text = (root.textContent || "").replace(/\s+/g, " ").trim();
  const ratedIdx = text.toLowerCase().indexOf("rated:");
  const metaStr = ratedIdx >= 0 ? text.slice(ratedIdx) : "";
  const metaHtml = root.innerHTML || "";
  const p = parseFFNMetaMobile(metaStr, metaHtml);

  const fandom = extractFFNFandomMobile() || extractFFNFandom();

  const bodyText = (document.body.textContent || "").replace(/\s+/g, " ");
  const chOfMatch = bodyText.match(/Ch\s+\d+\s+of\s+(\d+)/i);
  const totalFromChOf = chOfMatch ? parseInt(chOfMatch[1], 10) : null;
  const totalChapters = p.chn || totalFromChOf || (p.w ? 1 : null);

  const revLink = one(root, 'a[href*="/r/"]');
  const rev = p.rev ?? (revLink ? count(txt(revLink)) : null);

  const chapters = ffnImportChapters(currentChapter, totalChapters);

  return {
    src: "ffn",
    ctx: "story",
    u: `https://www.fanfiction.net/s/${id}/`,
    t: title || "",
    a: author,
    sm: summary,
    w: p.w ?? null,
    chn: chapters.chn,
    cht: chapters.cht,
    l: p.l ?? null,
    upd: p.upd ?? null,
    pub: p.pub ?? null,
    rev: rev,
    fav: p.fav ?? null,
    fol: p.fol ?? null,
    gen: normalizeGenre(p.gen) ?? null,
    cmp: ffnCompletionFromFacts(readFFNPhoneFacts(), /,| -(?= |$)/),
    fms: fandom ? [fandom] : [],
    chars: p.chars ?? [],
    rels: p.rels ?? [],
    ra: p.rels ?? [],
    r: p.r ?? null
  };
}

// Every rel="author" link joined ("A, B"); with none, the byline's own text
// ("Anonymous"). In a list row the byline follows the title and may end in
// "for <recipient>".
function ao3AuthorNames(container) {
  return dedup(qsa(container, 'a[rel="author"]').map(function (link) {
    return (link.textContent || "").replace(/\s+/g, " ").trim();
  }).filter(Boolean)).join(", ");
}

function ao3StoryAuthor() {
  const byline = one(document, "h3.byline");
  if (!byline) return null;
  const names = ao3AuthorNames(byline);
  if (names) return names;
  const text = String(txtWithoutTraceUi(byline) || "").replace(/\s+/g, " ").trim();
  return text && text.length <= 200 ? text : null;
}

function ao3ListingAuthor(row, titleLink) {
  const heading = one(row, "h4.heading");
  if (!heading) return null;
  const names = ao3AuthorNames(heading);
  if (names) return names;
  let text = "";
  let seenTitle = !titleLink || !heading.contains(titleLink);
  for (let node = heading.firstChild; node; node = node.nextSibling) {
    if (node === titleLink) {
      seenTitle = true;
      continue;
    }
    if (!seenTitle) continue;
    if (node.nodeType === 3) text += node.nodeValue || "";
    else if (node.nodeType === 1) text += txtWithoutTraceUi(node) || "";
  }
  const match = text.replace(/\s+/g, " ").trim().match(/^by\s+(.+?)(?:\s+for\s+.*)?$/i);
  const byline = match ? match[1].trim() : "";
  return byline && byline.length <= 200 ? byline : null;
}

function collectAO3Work() {
  const m = (location.pathname || "").match(/\/works\/(\d+)/);
  if (!m) return null;
  const id = m[1];

  const meta = one(document, "dl.work.meta.group, dl.meta.group");
  const ddTags = (sel) => dedup(qsa(meta, sel + " a.tag").map(txt).filter(Boolean));

  let title = txt(one(document, "h2.title.heading")) || txt(one(document, "#workskin h2.title")) || txt(one(document, "h2.title")) || "";
  const author = ao3StoryAuthor();
  const ratingEl = one(document, ".required-tags .rating");
  const rating =
    (ratingEl && ratingEl.getAttribute("title")) ||
    txt(one(ratingEl, ".text")) ||
    txt(one(document, "dd.rating.tags a.tag, dd.rating.tags .tag"));

  const language = txt(one(meta, "dd.language")) || txt(one(document, "dd.language"));
  const words = num(txt(one(meta, "dd.words")) || txt(one(document, "dd.words")));

  const chRaw = txt(one(meta, "dd.chapters")) || txt(one(document, "dd.chapters"));
  const chp = parseCh(chRaw);
  const { cht } = ao3ImportChapters(chp);
  const chPub =
    typeof chp.n === "number" && Number.isFinite(chp.n) ? chp.n : null;
  const chn = detectAo3CurrentChapterNumber(chPub);

  const status = (() => {
    const req = one(document, ".required-tags");
    const t = req ? req.textContent || "" : "";
    if (/Complete Work/i.test(t)) return "complete";
    if (/Work in Progress/i.test(t)) return "wip";
    if (typeof chp.t === "number" && chp.n === chp.t) return "complete";
    if (typeof chp.t === "number" && typeof chp.n === "number" && chp.n < chp.t) return "wip";
    return null;
  })();

  let fandoms = ddTags("dd.fandom.tags");
  let relationships = ddTags("dd.relationship.tags");
  let characters = ddTags("dd.character.tags");
  let tags = ddTags("dd.freeform.tags");

  if (!fandoms.length) fandoms = dedup(qsa(document, "h5.fandoms a.tag, .fandoms a.tag").map(txt).filter(Boolean));
  if (!relationships.length) relationships = dedup(qsa(document, "li.relationships a.tag, .relationships a.tag").map(txt).filter(Boolean));
  if (!characters.length) characters = dedup(qsa(document, "li.characters a.tag, .characters a.tag").map(txt).filter(Boolean));
  if (!tags.length) tags = dedup(qsa(document, "li.freeforms a.tag, .freeforms a.tag, ul.tags li a.tag").map(txt).filter(Boolean));

  const stats = ao3StatsRoot(meta);
  const statDd = (cls) => {
    const el = stats ? one(stats, `dd.${cls}`) : one(meta, `dd.${cls}`);
    return el;
  };
  const kudos = num(txt(statDd("kudos")) || txt(one(document, "dd.kudos")));
  const hits = num(txt(statDd("hits")));
  const bookmarks = num(txt(statDd("bookmarks")));
  const comments = num(txt(statDd("comments")));
  const published = txt(statDd("published")) || null;
  const updated = txt(statDd("status")) || null;
  const warnings = ddTags("dd.warning.tags");
  const categories = ddTags("dd.category.tags");
  const series = parseAO3Series(meta);

  const summary =
    blockText(one(document, "#workskin > .preface.group:not(.chapter) > .summary blockquote.userstuff")) ||
    null;
  const relParts = relPartsFromAO3(relationships);
  const charsUnion = dedup((characters || []).concat(relParts || []));
  const romanticRels = relationships.filter(r => r.includes("/"));

  return {
    src: "ao3",
    ctx: "story",
    u: `${location.origin}/works/${id}`,
    chu: currentAo3ChapterUrl(id),
    t: title,
    a: author,
    r: rating,
    s: status,
    l: language,
    w: words,
    k: kudos,
    h: hits,
    bk: bookmarks,
    cc: comments,
    wrn: warnings,
    cat: categories,
    pub: published,
    upd: updated,
    ser: series,
    chn,
    cht,
    chPub,
    fms: fandoms,
    rels: romanticRels,
    ra: relationships,
    chars: charsUnion,
    tags,
    sm: summary
  };
}

function extractAO3BlurbData(row, id, ctx) {
  const titleA = one(row, 'h4.heading a[href*="/works/"]');
  const title = txt(titleA) || "";
  const author = ao3ListingAuthor(row, titleA);
  const rating = (one(row, ".required-tags .rating")?.getAttribute("title")) || txt(one(row, ".required-tags .rating .text")) || null;

  const status = (() => {
    const rt = one(row, ".required-tags");
    const t = rt ? rt.textContent || "" : "";
    if (/Complete Work/i.test(t)) return "complete";
    if (/Work in Progress/i.test(t)) return "wip";
    return null;
  })();

  const fandoms = dedup(qsa(row, "h5.fandoms a.tag, .fandoms a.tag").map(txt).filter(Boolean)).slice(0, 20);
  const relationships = dedup(qsa(row, "ul.tags.commas li.relationships a.tag").map(txt).filter(Boolean)).slice(0, 20);
  const characters = dedup(qsa(row, "ul.tags.commas li.characters a.tag").map(txt).filter(Boolean));
  const tags = dedup(qsa(row, "ul.tags.commas li.freeforms a.tag").map(txt).filter(Boolean)).slice(0, 20);
  const stats = ao3StatsRoot(row);
  const statDd = (cls) => (stats ? one(stats, `dd.${cls}`) : one(row, `dl.stats dd.${cls}, dd.${cls}`));
  const language = txt(statDd("language")) || null;
  const words = num(txt(statDd("words")));
  const chRaw = txt(statDd("chapters"));
  const chp = parseCh(chRaw);
  const { chn, cht } = ao3ImportChapters(chp);
  const chPub =
    typeof chp.n === "number" && Number.isFinite(chp.n) ? chp.n : null;
  const kudos = num(txt(statDd("kudos")));
  const hits = num(txt(statDd("hits")));
  const bookmarks = num(txt(statDd("bookmarks")));
  const comments = num(txt(statDd("comments")));
  const published = txt(statDd("published")) || null;
  let updated = txt(statDd("status")) || null;
  if (!updated) updated = txt(one(row, ".header p.datetime, p.datetime")) || null;
  const warnings = ao3ListingWarnings(row);
  const categories = ao3ListingCategories(row);
  const series = parseAO3Series(row);
  const summary = blockText(one(row, "blockquote.userstuff.summary, .userstuff.summary")) || null;

  const relParts = relPartsFromAO3(relationships);
  const extra = characters.filter((c) => !relParts.includes(c));
  const cap = 20;
  const charsFinal = relParts.length > cap ? relParts : dedup(relParts.concat(extra)).slice(0, cap);
  const romanticRels = relationships.filter(r => r.includes("/"));

  return {
    src: "ao3",
    ctx,
    u: `${location.origin}/works/${id}`,
    t: title,
    a: author,
    r: rating,
    s: status,
    l: language,
    w: words,
    k: kudos,
    h: hits,
    bk: bookmarks,
    cc: comments,
    wrn: warnings,
    cat: categories,
    pub: published,
    upd: updated,
    ser: series,
    chn,
    cht,
    chPub,
    fms: fandoms,
    rels: romanticRels,
    ra: relationships,
    chars: charsFinal,
    tags,
    sm: summary
  };
}

const AO3_MONTHS = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12
};

function isAO3HistoryPage() {
  if (!/^\/users\/[^/]+\/readings\/?$/.test(location.pathname || "")) return false;
  return !/[?&]show=to-read(?:&|$)/.test(location.search || "");
}

function parseAO3HistoryDate(text) {
  const m = String(text || "").match(/\b(\d{1,2})\s+([A-Za-z]{3,9})\.?\s+(\d{4})\b/);
  if (!m) return null;
  const month = AO3_MONTHS[m[2].slice(0, 3).toLowerCase()];
  const day = parseInt(m[1], 10);
  const year = parseInt(m[3], 10);
  if (!month || year < 2000) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return null;
  }
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function ao3HistoryVisit(row) {
  if (!isAO3HistoryPage()) return null;
  const heading = one(row, "h4.viewed");
  if (!heading) return null;
  const text = (heading.textContent || "").replace(/\s+/g, " ").trim();
  if (/Marked for Later/i.test(text)) return null;
  const visited = text.match(/Last visited:\s*(.+?)(?:\(|\bVisited\b|$)/i);
  const lv = visited ? parseAO3HistoryDate(visited[1]) : null;
  let vc = null;
  if (/\bVisited once\b/i.test(text)) {
    vc = 1;
  } else {
    const count = text.match(/\bVisited\s+([\d,]+)\s+times?\b/i);
    const n = count ? num(count[1]) : null;
    if (n != null && n > 0) vc = n;
  }
  if (!lv && vc == null) return null;
  const visit = {};
  if (lv) visit.lv = lv;
  if (vc != null) visit.vc = vc;
  return visit;
}

function collectAO3Listings() {
  const rows = qsa(document, 'li.work.blurb[id^="work_"], li.work[id^="work_"], .work.blurb[id^="work_"]');
  if (!rows.length) return [];
  const items = [];
  for (const row of rows) {
    const idm = (row.id || "").match(/work_(\d+)/);
    const id = idm ? idm[1] : null;
    if (!id) continue;
    const item = extractAO3BlurbData(row, id, "listing");
    const visit = ao3HistoryVisit(row);
    if (visit) Object.assign(item, visit);
    items.push(item);
  }
  return items;
}

// Reads one AO3 list or bookmark row the way collect() reads the whole page,
// so a list Add keeps series and History visit data without walking every row.
function readAO3ListingRowForSave(row, workId) {
  if (!row || typeof row.matches !== "function") return null;
  const id = String(workId || "");
  if (!/^\d+$/.test(id)) return null;
  if (row.matches("li.bookmark.blurb")) {
    // A bookmark's summary or notes can link another story; only read the
    // row for the story it bookmarks, as collectAO3Bookmarks() does.
    if (ao3BookmarkRowWorkId(row) !== id) return null;
    return extractAO3BlurbData(row, id, "bookmark");
  }
  const idm = (row.id || "").match(/work_(\d+)/);
  if (idm && idm[1] !== id) return null;
  const item = extractAO3BlurbData(row, id, "listing");
  const visit = ao3HistoryVisit(row);
  if (visit) Object.assign(item, visit);
  return item;
}
globalThis.__traceReadAo3ListingRow = readAO3ListingRowForSave;

function ao3BookmarkRowWorkId(row) {
  const classMatch = (row.className || "").match(/\bwork-(\d+)\b/);
  if (classMatch) return classMatch[1];
  const titleA = one(row, 'h4.heading a[href*="/works/"]');
  const hrefMatch = titleA && (titleA.getAttribute("href") || "").match(/\/works\/(\d+)/);
  return hrefMatch ? hrefMatch[1] : null;
}

function collectAO3Bookmarks() {
  const rows = qsa(document, "li.bookmark.blurb");
  if (!rows.length) return [];
  const items = [];
  for (const row of rows) {
    const id = ao3BookmarkRowWorkId(row);
    if (!id) continue;
    items.push(extractAO3BlurbData(row, id, "bookmark"));
  }
  return items;
}

function extractFFNDesktopStorySummary(profileTop, title) {
  if (!profileTop) return null;
  const tnorm = (title || "").trim();
  let best = null;
  let bestLen = 0;
  for (const d of qsa(profileTop, "div.xcontrast_txt")) {
    const s = txtWithoutTraceUi(d);
    if (!s || s.length < 40) continue;
    if (tnorm && s === tnorm) continue;
    if (/^Rated:\s*/i.test(s)) continue;
    if (s.length > bestLen) {
      best = s;
      bestLen = s.length;
    }
  }
  return best;
}

function ffnPlainFacts(text) {
  return String(text || "")
    .replace(/[\u200b-\u200d\u2060\ufeff]/g, "")
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

// The text from a "Rated:" label to the next break or block, or null when it
// isn't FanFiction.net's own line about a story.
function ffnFactsLine(label, root) {
  let text = label.nodeValue.slice(label.nodeValue.search(/\bRated\s*:/i));
  let node = label;
  while (node !== root) {
    if (!node.nextSibling) {
      node = node.parentNode;
      if (!node || TRACE_TEXT_BLOCK_TAGS.test(node.tagName || "")) break;
      continue;
    }
    node = node.nextSibling;
    if (node.nodeType === 3) text += node.nodeValue || "";
    else if (node.nodeType === 1) {
      if (node.tagName === "BR" || TRACE_TEXT_BLOCK_TAGS.test(node.tagName)) break;
      text += node.textContent || "";
    }
  }
  const line = ffnPlainFacts(text);
  return /^Rated ?: ?(?:Fiction ?)?(?:K\+?|T|MA?)(?![A-Za-z+])/i.test(line) &&
    /\b(?:Chapters|Words|Reviews|Favs|Follows|Updated|Published|id): ?\w/i.test(line)
    ? line
    : null;
}

function ffnFactsLabels(root) {
  const labels = [];
  const walker = document.createTreeWalker(root, 4);
  while (walker.nextNode()) {
    if (/\bRated\s*:/i.test(walker.currentNode.nodeValue || "")) labels.push(walker.currentNode);
  }
  return labels;
}

// On a desktop page the line comes last in #profile_top, after the title and
// summary, which are the author's own words.
function readFFNDesktopFacts(profileTop) {
  const root = stripTraceUiFromClone(profileTop);
  if (!root) return null;
  for (const label of ffnFactsLabels(root).reverse()) {
    if (label.parentElement.closest("b.xcontrast_txt, div.xcontrast_txt:not(.xgray)")) continue;
    const line = ffnFactsLine(label, root);
    if (line) return { line, label, root };
  }
  return null;
}

// On a phone page it's between the first two rules in #content: the title is
// above them, and the chapter's title and the story below.
function readFFNPhoneFacts() {
  const root = one(document, "#content");
  if (!root) return null;
  const rules = qsa(root, "hr");
  for (const label of ffnFactsLabels(root)) {
    const above = rules.filter((rule) => rule.compareDocumentPosition(label) & 4).length;
    const line = above === 1 ? ffnFactsLine(label, root) : null;
    if (line) return line;
  }
  return null;
}

// Complete has to stand on its own: a character can be a "Complete Stranger".
function ffnCompletionFromFacts(line, separator) {
  if (!line) return null;
  if (/(?:^|[ ,])Status ?: ?Complete(?= ?(?:$|[,.;(|]|- )| [A-Za-z]+:)/i.test(line)) return "complete";
  return line.split(separator).some((part) => /^ ?Complete ?$/i.test(part)) ? "complete" : null;
}

function extractFFNFandomFromStoryBreadcrumb() {
  const root = document.querySelector("#pre_story_links .lc-left") || document.querySelector("#pre_story_links") || document.querySelector(".lc-left");
  if (!root) return null;
  const links = Array.from(root.querySelectorAll("a"));
  if (links.length >= 2) {
    const t = (links[links.length - 1].textContent || "").trim();
    return t || null;
  }
  return null;
}

function extractFFNFandomFromListingBreadcrumb() {
  const chevron = document.querySelector(".xicon-section-arrow, .icon-chevron-right");
  if (!chevron) return null;
  let n = chevron.nextSibling;
  while (n) {
    if (n.nodeType === 3) {
      const t = String(n.nodeValue || "").replace(/\s+/g, " ").trim();
      if (t) return t;
    } else if (n.nodeType === 1) {
      const t = (n.textContent || "").replace(/\s+/g, " ").trim();
      if (t) return t;
    }
    n = n.nextSibling;
  }
  return null;
}

function extractFFNFandom() {
  return (
    extractFFNFandomFromStoryBreadcrumb() ||
    extractFFNFandomFromListingBreadcrumb() ||
    extractFFNFandomFromTitle() ||
    null
  );
}

function extractFFNFandomFromTitle() {
  const raw = (document.title || "")
    .replace(/\s*\|\s*FanFiction(\.net)?\s*$/i, "")
    .trim();
  if (!raw) return null;

  const noPrefix = raw.replace(/^Fanfic:\s*/i, "").trim();
  const chapterFandom = noPrefix.match(
    /\bCh(?:apter)?\s*\d+\b[^,]*,\s*([^,|]+)$/i,
  );
  if (chapterFandom) {
    const fandom = (chapterFandom[1] || "").trim();
    if (fandom && fandom.length < 80) return fandom;
  }

  if (/\bCh(?:apter)?\s*\d+\b/i.test(noPrefix)) return null;
  return noPrefix && noPrefix.length < 80 ? noPrefix : null;
}

const FFN_META_LANGS = new Set([
  "English", "Spanish", "French", "German", "Italian", "Portuguese",
  "Dutch", "Russian", "Polish", "Chinese", "Japanese", "Korean",
]);
const FFN_META_LANG_LOOKUP = new Map(
  [...FFN_META_LANGS].map((language) => [language.toLowerCase(), language]),
);

function canonicalFFNLanguage(value) {
  const next = String(value || "").trim().toLowerCase();
  if (!next) return null;
  return FFN_META_LANG_LOOKUP.get(next) || null;
}

function extractFFNLanguageFromMeta(meta) {
  const normalized = String(meta || "").replace(/[\u2013\u2014]/g, "-").replace(/\s+/g, " ").trim();
  if (!normalized) return null;

  const langPattern = [...FFN_META_LANGS].join("|");
  let m = normalized.match(
    new RegExp(
      `^Rated:\\s*(?:Fiction\\s*)?[^,]+,\\s*(${langPattern})\\b`,
      "i",
    ),
  );
  if (m) return canonicalFFNLanguage(m[1]);

  m = normalized.match(new RegExp(`^[A-Z]\\+?\\s*,\\s*(${langPattern})\\b`, "i"));
  if (m) return canonicalFFNLanguage(m[1]);

  const dashSegs = normalized.split(/\s+-\s+/).map((s) => s.trim()).filter(Boolean);
  for (const seg of dashSegs) {
    const lang = canonicalFFNLanguage(seg);
    if (lang) return lang;
  }

  m = normalized.match(new RegExp(`\\b(${langPattern})\\b`, "i"));
  return m ? canonicalFFNLanguage(m[1]) : null;
}

function parseFFNCharSegments(charSegments) {
  const chars = [];
  const rels = [];
  const raw = charSegments.join(", ");
  const bracketRe = /\[([^\]]+)\]/g;
  let m;
  while ((m = bracketRe.exec(raw)) !== null) {
    const inside = m[1].split(/\s*,\s*/).map(s => s.trim()).filter(Boolean);
    chars.push(...inside);
    if (inside.length >= 2) rels.push(inside.join("/"));
  }
  const remainder = raw.replace(/\[[^\]]*\]/g, "");
  for (const piece of remainder.split(/\s*,\s*|\s+&\s+/)) {
    const t = piece.trim();
    if (t) chars.push(t);
  }
  return { chars: dedup(chars), rels: dedup(rels) };
}

function extractFFNDesktopCharsAndRelsFromDashes(meta) {
  const normalized = String(meta || "").replace(/[\u2013\u2014]/g, "-").replace(/\s+/g, " ").trim();
  if (!normalized) return { chars: [], rels: [] };

  const segments = normalized.split(/\s+-\s+/).map((s) => s.trim()).filter(Boolean);
  const cut = segments.findIndex((s) => /^(Chapters|Words):/i.test(s));
  const endIdx = cut < 0 ? segments.length : cut;

  let start = 0;
  if (segments[start] && /^Rated:/i.test(segments[start])) start++;
  if (start < endIdx && segments[start] && FFN_META_LANGS.has(segments[start])) start++;

  if (start >= endIdx) return { chars: [], rels: [] };
  if (endIdx - start < 2) return { chars: [], rels: [] };

  return parseFFNCharSegments(segments.slice(start + 1, endIdx));
}

function extractFFNCharsAfterPublished(meta) {
  const normalized = String(meta || "").replace(/[\u2013\u2014]/g, "-").replace(/\s+/g, " ").trim();
  if (!normalized) return { chars: [], rels: [] };

  const segments = normalized.split(/\s+-\s+/).map((s) => s.trim()).filter(Boolean);
  const pubIdx = segments.findIndex((s) => /^Published:/i.test(s));
  if (pubIdx < 0 || pubIdx >= segments.length - 1) return { chars: [], rels: [] };

  let tail = segments.slice(pubIdx + 1);
  tail = tail.filter((s) => {
    if (/^id:\s*\d+/i.test(s)) return false;
    if (/^Status:/i.test(s)) return false;
    if (/^Complete$/i.test(s)) return false;
    return true;
  });
  if (!tail.length) return { chars: [], rels: [] };

  return parseFFNCharSegments(tail);
}

function looksLikeFFNCommaSeparatedMeta(meta) {
  return /^(?:Rated:\s*(?:Fiction\s*)?[^,]+|[A-Z]\+?)\s*,\s*(English|Spanish|French|German|Italian|Portuguese|Dutch|Russian|Polish|Chinese|Japanese|Korean)\b/i.test(
    String(meta || "").trim(),
  );
}

function splitFFNCommaMetaTokens(input) {
  const text = String(input || "").trim();
  if (!text) return [];

  const out = [];
  let start = 0;
  let bracketDepth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "[") bracketDepth += 1;
    if (ch === "]" && bracketDepth > 0) bracketDepth -= 1;
    if (ch === "," && bracketDepth === 0) {
      out.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  out.push(text.slice(start).trim());

  return out.filter(Boolean);
}

function isLikelyFFNCharacterToken(token) {
  const t = String(token || "").trim();
  if (!t) return false;
  if (/\[[^\]]+\]/.test(t)) return true;
  if (/\./.test(t)) return true;
  if (/^(?:OC|OOC|SI|Self-Insert|Reader)$/i.test(t)) return true;
  return false;
}

function parseFFNCommaGenreAndChars(meta) {
  const normalized = String(meta || "").replace(/[\u2013\u2014]/g, "-").replace(/\s+/g, " ").trim();
  if (!looksLikeFFNCommaSeparatedMeta(normalized)) {
    return { genre: null, chars: [], rels: [] };
  }

  let body = normalized.replace(
    /^(?:Rated:\s*(?:Fiction\s*)?[^,]+|[A-Z]\+?)\s*,\s*/i,
    "",
  );

  const lang = extractFFNLanguageFromMeta(normalized);
  if (lang) {
    const escapedLang = lang.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    body = body.replace(new RegExp(`^${escapedLang}\\s*,\\s*`, "i"), "");
  }

  const statsStart = body.match(
    /(?:^|,\s*)(Words|Chapters|Reviews|Favs|Follows|Published|Updated|Status)\s*:/i,
  );
  if (statsStart && statsStart.index != null && statsStart.index >= 0) {
    body = body.slice(0, statsStart.index).trim();
  }

  body = body.replace(/,\s*$/, "").trim();
  if (!body) return { genre: null, chars: [], rels: [] };

  const tokens = splitFFNCommaMetaTokens(body);
  if (!tokens.length) return { genre: null, chars: [], rels: [] };

  const genreParts = [];
  const charTokens = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (i === 0 && !isLikelyFFNCharacterToken(token)) {
      genreParts.push(token);
      continue;
    }
    if (isLikelyFFNCharacterToken(token)) {
      charTokens.push(token);
    } else if (genreParts.length > 0) {
      genreParts.push(token);
    } else {
      charTokens.push(token);
    }
  }

  const cr = parseFFNCharSegments(charTokens);
  const genre = genreParts.join(", ").trim() || null;
  return { genre, chars: cr.chars, rels: cr.rels };
}

function parseFFNCommaCharsFromWholeLine(meta) {
  const tokens = splitFFNCommaMetaTokens(meta);
  const charTokens = tokens.filter((token) => {
    const t = String(token || "").trim();
    if (!t) return false;
    if (/^Rated:/i.test(t)) return false;
    if (/^[A-Z]\+?$/i.test(t)) return false;
    if (canonicalFFNLanguage(t)) return false;
    if (/:/.test(t)) return false;
    return isLikelyFFNCharacterToken(t);
  });
  return parseFFNCharSegments(charTokens);
}

function extractFFNCommaStyleCharsAndRels(meta) {
  const parsed = parseFFNCommaGenreAndChars(meta);
  return { chars: parsed.chars, rels: parsed.rels };
}

function extractFFNDesktopCharsAndRels(meta) {
  const normalized = String(meta || "").replace(/[\u2013\u2014]/g, "-").replace(/\s+/g, " ").trim();
  if (!normalized) return { chars: [], rels: [] };

  const fromDash = extractFFNDesktopCharsAndRelsFromDashes(normalized);
  if (fromDash.chars.length || fromDash.rels.length) return fromDash;

  const fromComma = extractFFNCommaStyleCharsAndRels(normalized);
  if (fromComma.chars.length || fromComma.rels.length) return fromComma;

  return extractFFNCharsAfterPublished(normalized);
}

function extractFFNDesktopCharacters(meta) {
  return extractFFNDesktopCharsAndRels(meta).chars;
}

function extractFFNDesktopGenre(meta) {
  const normalized = String(meta || "").replace(/[\u2013\u2014]/g, "-").replace(/\s+/g, " ").trim();
  if (!normalized) return null;
  const segments = normalized.split(/\s+-\s+/).map((s) => s.trim()).filter(Boolean);
  const cut = segments.findIndex((s) => /^(Chapters|Words):/i.test(s));
  const endIdx = cut < 0 ? segments.length : cut;
  let start = 0;
  if (segments[start] && /^Rated:/i.test(segments[start])) start++;
  if (start >= endIdx) {
    return extractFFNDesktopGenreCommaBeforeBracket(normalized);
  }
  if (segments[start] && FFN_META_LANGS.has(segments[start])) start++;
  if (start >= endIdx) {
    return extractFFNDesktopGenreCommaBeforeBracket(normalized);
  }
  const g = segments[start];
  if (!g || /^(Chapters|Words|Reviews|Favs|Follows|Updated|Published|Status):/i.test(g)) {
    return extractFFNDesktopGenreCommaBeforeBracket(normalized);
  }
  return g;
}

function extractFFNDesktopGenreCommaBeforeBracket(meta) {
  return parseFFNCommaGenreAndChars(meta).genre;
}

function parseFFNMeta(meta, metaHtml) {
  meta = String(meta || "").replace(/[\u2013\u2014]/g, "-").replace(/\s+/g, " ").trim();
  const out = {};
  let m;

  m = meta.match(/Rated:\s*(?:Fiction\s*)?([A-Z]\+?)/i);
  if (m) out.r = m[1];

  m = meta.match(/Words:\s*([\d.,]+\s*[km]?\+?)/i);
  if (m) out.w = count(m[1]);

  m = meta.match(/Chapters:\s*(\d+)/i);
  if (m) out.chn = num(m[1]);

  m = meta.match(/Reviews:\s*([\d,]+)/i);
  if (m) out.rev = num(m[1]);

  m = meta.match(/Favs:\s*([\d,]+)/i);
  if (m) out.fav = num(m[1]);

  m = meta.match(/Follows:\s*([\d,]+)/i);
  if (m) out.fol = num(m[1]);

  const gen = extractFFNDesktopGenre(meta);
  if (gen) out.gen = gen;

  if (ffnCompletionFromFacts(ffnPlainFacts(meta), / -(?= |$)/)) out.cmp = "complete";

  const xu = extractFFNXutimes(metaHtml || "");
  if (xu.upd) {
    out.upd = xu.upd;
  } else {
    m = meta.match(/Updated:\s*([^ -][^-]*?)(?=\s+-\s+Published:|\s+-\s+id:|$)/i);
    if (m) out.upd = m[1].trim();
  }
  if (xu.pub) {
    out.pub = xu.pub;
  } else {
    m = meta.match(
      /Published:\s*(.+?)(?=\s+-\s*(?:Status:|Updated:|id:|\[|[A-Za-z])|$)/i
    );
    if (m) out.pub = m[1].trim();
  }

  out.l = extractFFNLanguageFromMeta(meta);

  const cr = extractFFNDesktopCharsAndRels(meta);
  out.chars = cr.chars;
  out.rels = cr.rels;

  return out;
}

function collectFFNStory() {
  const urlMatch = (location.pathname || "").match(/\/s\/(\d+)(?:\/(\d+))?/);
  if (!urlMatch) return null;
  if (isFFNMobile()) return collectFFNStoryMobile();

  const id = urlMatch[1];
  const currentChapter = urlMatch[2] ? parseInt(urlMatch[2], 10) : 1;

  const metaNode = one(document, "#profile_top span.xgray.xcontrast_txt, #profile_top .xgray.xcontrast_txt, #profile_top .xgray");
  const meta = metaNode ? metaNode.textContent || "" : "";
  const metaHtml = metaNode ? metaNode.innerHTML || "" : "";
  const p = parseFFNMeta(meta, metaHtml);

  const title =
    txt(one(document, "#profile_top b.xcontrast_txt")) ||
    txt(one(document, "#profile_top .xcontrast_txt")) ||
    (document.title || "").replace(/\s*[-|].*?FanFiction(?:\.net)?\s*$/i, "").trim();
  const author =
    txt(one(document, '#profile_top a[href*="/u/"]')) ||
    txt(one(document, 'a[href*="/u/"]')) ||
    null;
  const profileTop = one(document, "#profile_top");
  const facts = readFFNDesktopFacts(profileTop);
  const summary =
    extractFFNDesktopStorySummary(profileTop, title) ||
    txtWithoutTraceUi(one(document, "#profile_top div.xcontrast_txt")) ||
    null;
  const fandom = extractFFNFandom();
  const totalChapters = p.chn ?? (p.w ? 1 : null);

  const chapters = ffnImportChapters(currentChapter, totalChapters);

  return {
    src: "ffn",
    ctx: "story",
    u: `https://www.fanfiction.net/s/${id}/`,
    t: title || "",
    a: author,
    sm: summary,
    w: p.w ?? null,
    chn: chapters.chn,
    cht: chapters.cht,
    l: p.l ?? null,
    upd: p.upd ?? null,
    pub: p.pub ?? null,
    rev: p.rev ?? null,
    fav: p.fav ?? null,
    fol: p.fol ?? null,
    gen: normalizeGenre(p.gen) ?? null,
    cmp: ffnCompletionFromFacts(facts && facts.line, / -(?= |$)/),
    fms: fandom ? [fandom] : [],
    chars: p.chars ?? [],
    rels: p.rels ?? [],
    ra: p.rels ?? [],
    r: p.r ?? null
  };
}

const FFN_ROW_FACTS = ".z-padtop2.xgray, .xgray.xcontrast_txt, .xgray";

// A row's line, and the fandoms it starts with where a list mixes them (an
// author's page, a search): "Pride and Prejudice - Rated: T - English - …" or
// "Crossover - Emma & Persuasion - Rated: T - …". A third "&" leaves it
// unclear where one fandom ends, so none is given.
function ffnDesktopRowFacts(meta) {
  const at = meta.search(/\bRated:/i);
  const lead = at > 0
    ? meta.slice(0, at).replace(/\s+/g, " ").replace(/\s*[-\u2013\u2014]\s*$/, "").trim()
    : "";
  if (!lead) return { facts: meta, fandoms: null };
  const crossover = lead.match(/^Crossover\s+[-\u2013\u2014]\s+(.+)$/i);
  const names = crossover ? crossover[1].split(/\s+&\s+/) : [lead];
  return { facts: meta.slice(at), fandoms: names.length === (crossover ? 2 : 1) ? names : [] };
}

function ffnDesktopListingItem(a, listedRow, listFandom) {
  const h = a.getAttribute("href") || "";
  if (!/\/s\/\d+/.test(h)) return null;

  const row = stripTraceUiFromClone(listedRow);
  const title = (a.textContent || "").trim();
  const author = txt(one(row, 'a[href*="/u/"]'));
  const metaNode = one(row, FFN_ROW_FACTS);
  const { facts, fandoms } = ffnDesktopRowFacts(metaNode ? metaNode.textContent || "" : "");
  const p = parseFFNMeta(facts, metaNode ? metaNode.innerHTML || "" : "");
  const indent = one(row, ".z-indent, .zindent");
  const indentFacts = indent && one(indent, FFN_ROW_FACTS);
  if (indentFacts) indentFacts.remove();
  const summary = txt(indent) || null;

  const chapters = ffnImportChapters(1, p.chn ?? null);

  return {
    src: "ffn",
    ctx: "listing",
    u: canonicalFFN(h)?.split("#")[0],
    t: title,
    a: author,
    sm: summary,
    w: p.w ?? null,
    chn: chapters.chn,
    cht: chapters.cht,
    l: p.l ?? null,
    upd: p.upd ?? null,
    pub: p.pub ?? null,
    rev: p.rev ?? null,
    fav: p.fav ?? null,
    fol: p.fol ?? null,
    gen: normalizeGenre(p.gen) ?? null,
    cmp: p.cmp ?? null,
    fms: fandoms || (listFandom ? [listFandom] : []),
    chars: p.chars ?? [],
    rels: p.rels ?? [],
    ra: p.rels ?? [],
    r: p.r ?? null
  };
}

function collectFFNListings() {
  if (isFFNMobile()) return collectFFNListingsMobile();
  
  const anchors = qsa(document, 'a.stitle[href*="/s/"]');
  if (!anchors.length) return [];
  const fandom = extractFFNFandom();
  const containerOf = (a) => (a.closest && a.closest(".z-list")) || (a.parentElement && a.parentElement.closest && a.parentElement.closest(".z-list")) || a.parentElement || document;
  return anchors.map((a) => ffnDesktopListingItem(a, containerOf(a), fandom)).filter(Boolean);
}

// Reads one FanFiction.net list row the way collect() reads the whole page,
// for a list Add. Null when the row is another story's.
function readFFNListingRowForSave(row, storyId) {
  if (!row || typeof row.matches !== "function") return null;
  const titleA = one(row, 'a.stitle[href*="/s/"]');
  const item = row.matches("div.bs.brb")
    ? ffnMobileListingItem(row, ffnMobileListFandom())
    : titleA && ffnDesktopListingItem(titleA, row, extractFFNFandom());
  const idm = item && String(item.u || "").match(/\/s\/(\d+)/);
  if (!idm || idm[1] !== String(storyId || "")) return null;
  // The site leaves "Chapters:" out for a single one, as on a story's page. Not
  // in a listing refresh: it would move the date of stories already saved.
  return { ...item, cht: item.cht ?? (item.w ? 1 : null) };
}
globalThis.__traceReadFfnListingRow = readFFNListingRowForSave;

function collect() {
  if (isAO3()) {
    const work = collectAO3Work();
    if (work) return { source: "ao3", items: [work] };
    const bookmarks = collectAO3Bookmarks();
    if (bookmarks.length) return { source: "ao3", items: bookmarks };
    const list = collectAO3Listings();
    return { source: "ao3", items: list };
  }
  if (isFFN()) {
    const story = collectFFNStory();
    if (story) return { source: "ffn", items: [story] };
    const list = collectFFNListings();
    return { source: "ffn", items: list };
  }
  return { source: "ao3", items: [] };
}

function collectForSave() {
  var collected = collect();
  if (
    isAO3() &&
    isAo3EntireWorkView() &&
    collected.items.length === 1 &&
    collected.items[0] &&
    collected.items[0].ctx === "story"
  ) {
    return {
      source: collected.source,
      items: [Object.assign({}, collected.items[0], { chn: 1, chu: null })],
    };
  }
  return collected;
}
// COLLECTOR_READ_END

function canonicalReaderStatus(status) {
  if (
    typeof status !== "string" &&
    typeof status !== "number" &&
    typeof status !== "boolean"
  ) {
    return null;
  }
  var raw = String(status).trim().toUpperCase();
  if (!raw) return null;
  if (raw === "PLANNING") return "SAVED";
  if (raw === "COMPLETED") return "FINISHED";
  if (
    raw === "SAVED" ||
    raw === "READING" ||
    raw === "CAUGHT_UP" ||
    raw === "PAUSED" ||
    raw === "FINISHED" ||
    raw === "DROPPED"
  ) {
    return raw;
  }
  return null;
}

function legacyReaderStatus(status) {
  var canonical = canonicalReaderStatus(status);
  if (canonical === "SAVED") return "PLANNING";
  if (canonical === "CAUGHT_UP") return "READING";
  if (canonical === "FINISHED") return "COMPLETED";
  return canonical;
}

function quickAddStatusLabel(status) {
  var canonical = canonicalReaderStatus(status);
  var labels = {
    SAVED: "Saved",
    READING: "Reading",
    CAUGHT_UP: "Caught up",
    PAUSED: "Paused",
    FINISHED: "Finished",
    DROPPED: "Dropped",
  };
  return labels[canonical] || status;
}

function displayChaptersForStatus(status, chapters) {
  if (!chapters || typeof chapters.current !== "number") return chapters;
  var canonical = canonicalReaderStatus(status);
  if (canonical === "SAVED") return null;
  return chapters.current > 0 ? chapters : null;
}

function quickAddStatusDisplay(info) {
  var status =
    info && typeof info.readerStatus === "string"
      ? info.readerStatus
      : info && typeof info.status === "string"
        ? info.status
        : null;
  var label = quickAddStatusLabel(status);
  if (!label) label = "In Library";
  if (
    canonicalReaderStatus(status) !== "SAVED" &&
    displayChaptersForStatus(status, info && info.chapters) &&
    typeof displayChaptersForStatus(status, info && info.chapters).current === "number"
  ) {
    var chapters = displayChaptersForStatus(status, info && info.chapters);
    var total = chapters.total;
    label += " \u00b7 " + chapters.current + "/" + (total == null ? "?" : total);
  }
  return String(label).toUpperCase();
}

function storyInlineStatusDisplay(info) {
  var status =
    info && typeof info.readerStatus === "string"
      ? info.readerStatus
      : info && typeof info.status === "string"
        ? info.status
        : null;
  var label = quickAddStatusLabel(status);
  if (!label) label = "Saved";
  if (canonicalReaderStatus(status) === "SAVED") return storySavedRecordLabel(info);
  var progress = storyInlineProgressDisplay(info);
  return progress ? label + " " + progress : label;
}

function storySavedRecordPlace(info) {
  var chapters = info && info.chapters;
  var current = chapters && chapters.current;
  var total = chapters && chapters.total;
  if (!Number.isInteger(current) || current <= 0) return "";
  return Number.isInteger(total) && total > 0
    ? "Chapter " + current + " of " + total
    : "Chapter " + current;
}

function storySavedRecordLabel(info) {
  var place = storySavedRecordPlace(info);
  var label = storyHasNoStatusYet(info) ? "No status yet" : "Saved";
  return place ? label + " · " + place : label;
}

function storyInlineDisplayChapters(info, status) {
  var chapters =
    info && info.__traceAutoTrackPending && info.__traceObservedChapters
      ? info.__traceObservedChapters
      : info && info.chapters;
  return displayChaptersForStatus(status, chapters);
}

function storyInlineProgressDisplay(info, statusOverride) {
  var status =
    canonicalReaderStatus(statusOverride) ||
    (info && typeof info.readerStatus === "string"
      ? info.readerStatus
      : info && typeof info.status === "string"
        ? info.status
        : null);
  var chapters = info && storyInlineDisplayChapters(info, status);
  if (
    canonicalReaderStatus(status) !== "SAVED" &&
    chapters &&
    typeof chapters.current === "number"
  ) {
    var total = chapters.total;
    return chapters.current + "/" + (total == null ? "?" : total);
  }
  return null;
}

function storyPendingAutoTrackStatus(entry) {
  var status = entryStatus(entry);
  if (status !== "SAVED" || !entry || !entry.__traceObservedChapters) {
    return status;
  }
  var observedChapter = storyEntryChapterCurrent({
    chapters: entry.__traceObservedChapters,
  });
  return observedChapter != null && observedChapter > 1 ? "READING" : status;
}

function shouldDelayAutoTrackUntilVisible() {
  try {
    if (document.prerendering === true) return true;
  } catch (_) {
  }

  try {
    if (document.visibilityState !== "hidden") return false;
  } catch (_) {
    return false;
  }

  try {
    if (typeof document.hasFocus === "function" && document.hasFocus()) {
      return false;
    }
  } catch (_) {
  }

  return true;
}

function traceHostPageTokens() {
  var light = {
    ground: "#F8FAFC", surface: "#FFFFFF", raised: "#E9EEF3", rule: "#D8E0E7", control: "#D8E0E7",
    ink: "#18232D", secondary: "#5F6B76", tertiary: "#7B8792",
    teal: "#176E72", warning: "#9B4146", authored: "#9C6212",
    "record-well": "#F1F4F7", "record-well-edge": "#E4EAEF", "private-record": "#696D65",
    "status-saved": "#666E68", "status-reading": "#246DCC",
    "status-caught-up": "#4C6F88", "status-paused": "#82651E",
    "status-finished": "#197A5B", "status-dropped": "#7C5282",
    // The saved-filters sheet's scrim (ao3-saved-filters.js pageTokens).
    scrim: "rgba(13, 20, 26, 0.32)",
  };
  var dark = {
    ground: "#07090C", surface: "#121418", raised: "#1D1F23", rule: "#212429", control: "#686D75",
    ink: "#F2F5F8", secondary: "#B4BCC6", tertiary: "#9AA3AE",
    teal: "#8BCDC8", warning: "#E7A19F", authored: "#DDA74E",
    "record-well": "#0D0F12", "record-well-edge": "#212429", "private-record": "#B4BCC6",
    "status-saved": "#B5B9C0", "status-reading": "#86B8EC",
    "status-caught-up": "#93BCCB", "status-paused": "#C9BE96",
    "status-finished": "#8ACDB2", "status-dropped": "#BBA6CB",
    scrim: "rgba(0, 0, 0, 0.5)",
  };
  function background(element) {
    if (!element || typeof window.getComputedStyle !== "function") return null;
    var value = window.getComputedStyle(element).backgroundColor;
    var channels = value && value.match(/rgba?\(([^)]+)\)/i);
    if (!channels) return null;
    var parts = channels[1].split(",").map(Number);
    if (parts.length > 3 && parts[3] === 0) return null;
    return parts.slice(0, 3);
  }
  var rgb = background(document.body) || background(document.documentElement) || [255, 255, 255];
  var linear = rgb.map(function (channel) {
    var value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4);
  });
  var luminance = linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
  var tone = luminance < 0.18 ? dark : light;
  // Increase Contrast (prefers-contrast: more), as in the popup: control
  // edges darken (light #6B7681, 4.6:1 on white; dark #9AA3AE, 7.2:1 on the
  // dark surface) and secondary and tertiary ink take the app's Increase
  // Contrast greys (#4A5561; dark #CBD2DA and #B8C0CA). Dividers stay.
  if (tracePrefersMoreContrast()) {
    tone.control = tone === dark ? "#9AA3AE" : "#6B7681";
    tone.secondary = tone === dark ? "#CBD2DA" : "#4A5561";
    tone.tertiary = tone === dark ? "#B8C0CA" : "#4A5561";
  }
  return tone;
}

function tracePrefersMoreContrast() {
  try {
    return !!(window.matchMedia && window.matchMedia("(prefers-contrast: more)").matches);
  } catch (_) {
    return false;
  }
}

// iOS only: the reader's text size as a multiple of the default 17 px system
// body (Safari resolves -apple-system-body to the Dynamic Type size). Page
// panels multiply their font sizes by it, so the default draws exactly as
// before and desktop, where this is null, never changes.
function traceMeasureSystemTextScale() {
  try {
    var ua = navigator.userAgent || "";
    var ios = /iPhone|iPad|iPod/i.test(ua) ||
      (/Macintosh/i.test(ua) && (navigator.maxTouchPoints || 0) > 1);
    if (!ios || !document.body || typeof window.getComputedStyle !== "function") return null;
    var probe = document.createElement("span");
    probe.setAttribute("aria-hidden", "true");
    // A browser without -apple-system-body drops the font declaration and
    // leaves 0px, which reads as unknown.
    probe.style.cssText = "all:initial;position:absolute;visibility:hidden;font-size:0;font:-apple-system-body";
    document.body.appendChild(probe);
    var size = parseFloat(window.getComputedStyle(probe).fontSize);
    probe.parentNode.removeChild(probe);
    // Smaller text sizes keep the default: AO3's own text doesn't shrink,
    // and form fields under 16 px make Safari zoom. The largest
    // accessibility sizes stop at twice the default, so panel text stays
    // readable without overflowing its sheet.
    return size > 0 ? String(Math.min(2, Math.max(1, Math.round((size / 17) * 1000) / 1000))) : null;
  } catch (_) {
    return null;
  }
}

// Measured once per page (rows ask for it on every render), and again when
// the page comes back, since the reader may have changed Text Size meanwhile.
var traceCachedTextScale;
var traceTextScaleWatching;

function traceSystemTextScale() {
  if (traceCachedTextScale === undefined) {
    if (!document.body) return null;
    traceCachedTextScale = traceMeasureSystemTextScale();
    traceWatchTextScale();
  }
  return traceCachedTextScale;
}

function traceRecomputeTextScale() {
  if (!document.body) return;
  var next = traceMeasureSystemTextScale();
  if (next === traceCachedTextScale) return;
  traceCachedTextScale = next;
  // Panels on screen read the scale from the page root, so they follow.
  [document.documentElement, document.body].forEach(function (node) {
    if (next) node.style.setProperty("--trace-page-scale", next);
    else node.style.removeProperty("--trace-page-scale");
  });
}

function traceWatchTextScale() {
  if (traceTextScaleWatching) return;
  traceTextScaleWatching = true;
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "visible") traceRecomputeTextScale();
  });
  window.addEventListener("pageshow", traceRecomputeTextScale);
}

function traceRefreshPageTokens() {
  if (!document.body) return;
  var tokens = traceHostPageTokens();
  var scale = traceSystemTextScale();
  if (scale) tokens.scale = scale;
  Object.keys(tokens).forEach(function (name) {
    document.documentElement.style.setProperty("--trace-page-" + name, tokens[name]);
    document.body.style.setProperty("--trace-page-" + name, tokens[name]);
  });
}

var TRACE_OPEN_MARK = "#trace-open";
var TRACE_STORY_TAB_REUSE_MESSAGE = "TRACE_STORY_TAB_REUSE";
var TRACE_STORY_TAB_REUSE_WITHIN_MS = 10000;
var TRACE_STORY_TAB_REUSE_TIMEOUT_MS = 8000;
var TRACE_OPEN_VEIL_ID = "trace-open-veil";

function liftTraceOpenVeil() {
  try {
    var veils = document.querySelectorAll("style#" + TRACE_OPEN_VEIL_ID);
    for (var index = 0; index < veils.length; index += 1) {
      if (veils[index].parentNode) veils[index].parentNode.removeChild(veils[index]);
    }
  } catch (_) {
  }
}

function takeTraceOpenMark() {
  try {
    if (window.top !== window || location.hash !== TRACE_OPEN_MARK) return false;
    history.replaceState(history.state, "", location.pathname + location.search);
    return true;
  } catch (_) {
    return false;
  }
}

function traceTabJustOpenedForLink() {
  try {
    if (history.length > 1 || document.referrer) return false;
    var since = typeof performance !== "undefined" && performance && typeof performance.now === "function"
      ? performance.now()
      : NaN;
    return Number.isFinite(since) && since <= TRACE_STORY_TAB_REUSE_WITHIN_MS;
  } catch (_) {
    return false;
  }
}

function reuseOpenStoryTabForTraceLink() {
  if (
    !takeTraceOpenMark() ||
    !traceTabJustOpenedForLink() ||
    tracePageManualMode() ||
    tracePageIsPrerendering() ||
    shouldDisableTraceContentScript()
  ) {
    liftTraceOpenVeil();
    return;
  }
  sendCollectorMessage(
    { type: TRACE_STORY_TAB_REUSE_MESSAGE, payload: { url: location.href } },
    function (response) {
      if (response && response.reused === true && response.closed === true) return;
      liftTraceOpenVeil();
    },
    TRACE_STORY_TAB_REUSE_TIMEOUT_MS,
  );
}

reuseOpenStoryTabForTraceLink();

function handleCollectorMessage(msg, sender, sendResponse, relayCommand) {
  if (msg?.type === TRACE_LOOK_TAB_MESSAGE) {
    if (!sender || !sender.id || sender.id !== ext.runtime.id || sender.tab) return false;
    sendResponse({ look: traceOpenedToLook });
    return false;
  }
  if (msg?.type === "TRACE_FINISH_WAITING_CLEARED") {
    // Only the background may say so, and only for this page's story.
    if (!sender || !sender.id || sender.id !== ext.runtime.id || sender.tab) return false;
    var finishedWorkKey = null;
    try {
      finishedWorkKey = getWorkKeyFromUrl();
    } catch (_) {
      finishedWorkKey = null;
    }
    if (!finishedWorkKey || finishedWorkKey !== msg.workKey) return false;
    if (applyFinishWaitingCleared(finishedWorkKey, msg.finish || null)) {
      rerenderStoryHandleForWorkKey(finishedWorkKey);
    }
    return false;
  }
  if (msg?.type === "TRACE_AUTO_TRACK_WAITING_CLEARED") {
    // Only the background may say so, and only for this page's story.
    if (!sender || !sender.id || sender.id !== ext.runtime.id || sender.tab) return false;
    var clearedWorkKey = null;
    try {
      clearedWorkKey = getWorkKeyFromUrl();
    } catch (_) {
      clearedWorkKey = null;
    }
    if (!clearedWorkKey || clearedWorkKey !== msg.workKey) return false;
    if (applyWaitingSaveCleared(clearedWorkKey, msg.state)) {
      rerenderStoryHandleForWorkKey(clearedWorkKey);
    }
    return false;
  }
  if (
    msg?.type === "TRACE_FIRST_TAP_COLLECT" ||
    msg?.type === "TRACE_FIRST_TAP_MARK" ||
    msg?.type === "TRACE_PAGE_MANUAL_MODE_END"
  ) {
    if (
      !sender || !sender.id || sender.id !== ext.runtime.id || sender.tab ||
      !tracePageManualMode()
    ) {
      sendResponse({ ok: false, error: "refused" });
      return false;
    }
    if (msg.type === "TRACE_PAGE_MANUAL_MODE_END") {
      traceLeaveManualMode(msg.reload === true);
      sendResponse({ ok: true });
      return false;
    }
    if (shouldDisableTraceContentScript()) {
      sendResponse({ ok: false, error: "blocked_page" });
      return false;
    }
    var firstTapWorkKey = null;
    try {
      firstTapWorkKey = getWorkKeyFromUrl();
    } catch (_) {
      firstTapWorkKey = null;
    }
    if (msg.type === "TRACE_FIRST_TAP_MARK") {
      if (!firstTapWorkKey || firstTapWorkKey !== msg.workKey) {
        sendResponse({ ok: false, error: "refused" });
        return false;
      }
      initQuickAdd();
      sendResponse({ ok: true });
      return false;
    }
    var firstTapCollected = null;
    var firstTapStory = null;
    try {
      firstTapStory = collectStoryForAutoTrack();
      firstTapCollected = firstTapStory ? collectForSave() : null;
    } catch (_) {
      firstTapCollected = null;
    }
    var firstTapItem =
      firstTapCollected && firstTapCollected.items && firstTapCollected.items.length === 1
        ? firstTapCollected.items[0]
        : null;
    if (
      !firstTapWorkKey || !firstTapStory || !firstTapStory.t ||
      !firstTapItem || firstTapItem.ctx !== "story"
    ) {
      sendResponse({ ok: false, error: "story_unavailable" });
      return false;
    }
    var firstTapPrivate = null;
    try {
      firstTapPrivate =
        ext.extension && typeof ext.extension.inIncognitoContext === "boolean"
          ? ext.extension.inIncognitoContext
          : null;
    } catch (_) {
      firstTapPrivate = null;
    }
    var firstTapReply = {
      ok: true,
      workKey: firstTapWorkKey,
      private: firstTapPrivate,
      title: firstTapItem.t ? String(firstTapItem.t).slice(0, 300) : null,
      author: firstTapItem.a ? String(firstTapItem.a).slice(0, 200) : null,
      payload: {
        s: firstTapCollected.source,
        at: new Date().toISOString(),
        item: firstTapItem,
      },
    };
    var firstTapHinted = withFfnAuthorHint({
      type: "TRACE_CONNECT_AND_SAVE",
      payload: firstTapReply.payload,
    });
    if (firstTapHinted.ffnAuthorId) firstTapReply.ffnAuthorId = firstTapHinted.ffnAuthorId;
    sendResponse(firstTapReply);
    return false;
  }

  if (!traceEarnedPermissionReady()) {
    if (
      msg?.type === "TRACE_COLLECT" ||
      msg?.type === "TRACE_SCHEDULE_AUTO_TRACK" ||
      msg?.type === TRACE_FIRST_STORY_FOCUS_ADD_MESSAGE ||
      msg?.type === TRACE_POPUP_QUICK_ADD_MESSAGE ||
      msg?.type === TRACE_POPUP_SET_READER_STATUS_MESSAGE
    ) {
      sendResponse({ ok: false, error: "website_access_incomplete" });
    }
    return false;
  }

  if (shouldDisableTraceContentScript()) {
    if (
      msg?.type === "TRACE_COLLECT" ||
      msg?.type === "TRACE_SCHEDULE_AUTO_TRACK" ||
      msg?.type === TRACE_FIRST_STORY_FOCUS_ADD_MESSAGE ||
      msg?.type === TRACE_POPUP_QUICK_ADD_MESSAGE ||
      msg?.type === TRACE_POPUP_SET_READER_STATUS_MESSAGE
    ) {
      sendResponse({ ok: false, error: "page_contains_password_field" });
    }
    return false;
  }

  if (msg?.type === "TRACE_SAVED_NOTE_DISMISS") {
    if (sender && sender.id && sender.id === ext.runtime.id && !sender.tab) {
      sendResponse({ ok: true });
    } else {
      sendResponse({ ok: false });
    }
    return false;
  }

  if (msg?.type === TRACE_STORY_IDENTITY_MESSAGE) {
    if (!sender || !sender.id || sender.id !== ext.runtime.id || sender.tab) {
      sendResponse({ ok: false });
      return false;
    }
    try {
      const story = collectStoryForAutoTrack();
      sendResponse(
        story && story.t
          ? {
              ok: true,
              title: String(story.t).slice(0, 300),
              author: story.a ? String(story.a).slice(0, 200) : null,
              site: story.src === "ffn" ? "FanFiction.net" : "AO3",
            }
          : {
              ok: false,
              unavailable:
                isFFN() &&
                /\/s\/[1-9][0-9]*/.test(location.pathname) &&
                document.readyState === "complete" &&
                !one(document, "#storytext, #storytextp, #storycontent"),
            },
      );
    } catch (_) {
      sendResponse({ ok: false });
    }
    return false;
  }

  if (msg?.type === "TRACE_SCHEDULE_AUTO_TRACK") {
    try {
      scheduleAutoTrackForCurrentPage();
      sendResponse({ ok: true });
    } catch (e) {
      sendResponse({ ok: false, error: String(e?.message || e) });
    }
    return false;
  }
  if (msg?.type === TRACE_FIRST_STORY_FOCUS_ADD_MESSAGE) {
    handleFirstStoryFocusAdd(sendResponse);
    return true;
  }
  if (msg?.type === TRACE_POPUP_QUICK_ADD_MESSAGE) {
    var popupWorkKey = getWorkKeyFromUrl();
    if (!popupWorkKey) { sendResponse({ ok: false, error: "unsupported_page" }); return false; }
    if (popupQuickAddPending) { sendResponse({ ok: false, error: "save_pending" }); return false; }
    var popupPayload;
    try { popupPayload = quickAddPayloadForCurrentPage(); }
    catch (error) { sendResponse({ ok: false, error: String(error && error.message || error) }); return false; }
    popupQuickAddPending = true;
    (relayCommand || sendCollectorMessage)(withFfnAuthorHint({ type: "TRACE_QUICK_ADD", payload: popupPayload }), function (response) {
      popupQuickAddPending = false;
      if (response && response.ok) {
        renderQuickAddButton(popupWorkKey);
        queryBackgroundWorkStateForStory(popupWorkKey);
      }
      sendResponse(response || { ok: false, error: "runtime_error" });
    });
    return true;
  }
  if (msg?.type === TRACE_POPUP_SET_READER_STATUS_MESSAGE) {
    var statusWorkKey = getWorkKeyFromUrl();
    var status = msg.status;
    var entry = msg.entry;
    var readEarlier = msg.readEarlier && typeof msg.readEarlier === "object" ? msg.readEarlier : null;
    var leaveFinished = msg.leaveFinished;
    if (!statusWorkKey || !TRACE_READER_STATUS_CHOICES.includes(status) ||
        !entry || typeof entry.entryId !== "string") {
      sendResponse({ ok: false, error: "invalid_status_request" });
      return false;
    }
    var patch = readerStatusProgressPatch(entry, status);
    (relayCommand || sendCollectorMessage)({
      type: "TRACE_SET_READER_STATUS",
      payload: Object.assign(
        { workKey: statusWorkKey, entryId: entry.entryId, status: status },
        readEarlier ? { readEarlier: readEarlier } : {},
        leaveFinished ? { leaveFinished: leaveFinished } : {},
        patch && patch.progress ? { progress: patch.progress } : {},
      ),
    }, function (response) {
      if (response && response.ok) {
        if (leaveFinished === "readAgain") delete optimisticStoryPageEntries[statusWorkKey];
        if (leaveFinished) storyLeftFinished(statusWorkKey, entry.entryId, leaveFinished);
        delete storyAskWhenRead[statusWorkKey];
        if (readEarlier && optimisticStoryPageEntries[statusWorkKey]) {
          delete optimisticStoryPageEntries[statusWorkKey].lastReadAt;
        }
        renderQuickAddButton(statusWorkKey);
      } else if (leaveFinished === "readAgain" || readerStatusAlreadySet(response && response.error)) {
        queryBackgroundWorkStateForStory(statusWorkKey);
      }
      sendResponse(response || { ok: false, error: "runtime_error" });
    });
    return true;
  }
  if (msg?.type !== "TRACE_COLLECT") return false;
  try {
    const res = collectForSave();
    const payload = {
      s: res.source,
      at: new Date().toISOString(),
      items: res.items
    };
    sendResponse({ ok: true, payload });
    if (Array.isArray(res.items) && res.items.length === 1) {
      maybeBackfillWorkSummary(res.items[0]);
    }
  } catch (e) {
    sendResponse({ ok: false, error: String(e?.message || e) });
  }
  return false;
}
ext.runtime.onMessage.addListener(handleCollectorMessage);

var popupPagePort = null;
var popupPageReconnectTimer = null;
var popupPageStopped = false;
var popupPageCallbacks = new Map();
var POPUP_PAGE_RECONNECT_BASE_MS = 1_000;
var POPUP_PAGE_RECONNECT_MAX_MS = 30_000;
var POPUP_PAGE_RECONNECT_MAX_ATTEMPTS = 6;
var POPUP_PAGE_PORT_STABLE_MS = 5_000;
var popupPageReconnectDelayMs = POPUP_PAGE_RECONNECT_BASE_MS;
var popupPageReconnectAttempts = 0;
var popupPagePortOpenedAt = 0;
function resetPopupPageReconnectBackoff() {
  popupPageReconnectDelayMs = POPUP_PAGE_RECONNECT_BASE_MS;
  popupPageReconnectAttempts = 0;
}
function connectPopupPagePort() {
  if (!KERNEL_SESSION_ACTIVE || popupPageStopped ||
      popupPagePort || !ext.runtime.connect || window.top !== window ||
      tracePageIsPrerendering()) return;
  try {
    var port = ext.runtime.connect({ name: "trace-popup-page-v1" });
    popupPagePort = port;
    popupPagePortOpenedAt = Date.now();
    port.onMessage.addListener(function (envelope) {
      if (popupPagePort !== port || !envelope || !Number.isSafeInteger(envelope.id)) return;
      resetPopupPageReconnectBackoff();
      if (envelope.kind === "commandResult") {
        var callback = popupPageCallbacks.get(envelope.id);
        popupPageCallbacks.delete(envelope.id);
        if (callback) callback(envelope.response);
        return;
      }
      if (envelope.kind !== "request" || ![
        TRACE_STORY_IDENTITY_MESSAGE, "TRACE_SAVED_NOTE_DISMISS",
        TRACE_POPUP_QUICK_ADD_MESSAGE, TRACE_POPUP_SET_READER_STATUS_MESSAGE, "TRACE_SCHEDULE_AUTO_TRACK",
        "TRACE_COLLECT",
      ].includes(envelope.command && envelope.command.type)) return;
      var reply = function (response) {
        try { port.postMessage({ kind: "response", id: envelope.id, response: response }); } catch (_) {}
      };
      handleCollectorMessage(envelope.command, { id: ext.runtime.id }, reply,
        function (command, callback) {
          var timer = setTimeout(function () {
            var pending = popupPageCallbacks.get(envelope.id);
            popupPageCallbacks.delete(envelope.id);
            if (pending) pending({ ok: false });
          }, COLLECTOR_MESSAGE_TIMEOUT_MS);
          var complete = function (response) { clearTimeout(timer); callback(response); };
          popupPageCallbacks.set(envelope.id, complete);
          try { port.postMessage({ kind: "command", id: envelope.id, command: command }); }
          catch (_) { popupPageCallbacks.delete(envelope.id); complete({ ok: false }); }
        });
    });
    port.onDisconnect.addListener(function () {
      if (popupPagePort !== port) return;
      popupPagePort = null;
      if (Date.now() - popupPagePortOpenedAt >= POPUP_PAGE_PORT_STABLE_MS) {
        resetPopupPageReconnectBackoff();
      }
      for (var callback of popupPageCallbacks.values()) callback({ ok: false });
      popupPageCallbacks.clear();
      schedulePopupPageReconnect();
    });
  } catch (_) { schedulePopupPageReconnect(); }
}
function schedulePopupPageReconnect() {
  if (popupPageStopped || popupPageReconnectTimer !== null) return;
  if (document.hidden || popupPageReconnectAttempts >= POPUP_PAGE_RECONNECT_MAX_ATTEMPTS) return;
  var delayMs = popupPageReconnectDelayMs;
  popupPageReconnectAttempts += 1;
  popupPageReconnectDelayMs = Math.min(delayMs * 2, POPUP_PAGE_RECONNECT_MAX_MS);
  popupPageReconnectTimer = setTimeout(function () {
    popupPageReconnectTimer = null;
    if (document.hidden) return;
    connectPopupPagePort();
  }, delayMs);
}
function resumePopupPagePort() {
  if (document.hidden || popupPageStopped || popupPagePort) return;
  clearTimeout(popupPageReconnectTimer);
  popupPageReconnectTimer = null;
  resetPopupPageReconnectBackoff();
  connectPopupPagePort();
}
document.addEventListener("visibilitychange", resumePopupPagePort);
window.addEventListener("focus", resumePopupPagePort);
window.addEventListener("pagehide", function () {
  popupPageStopped = true;
  clearTimeout(popupPageReconnectTimer);
  popupPageReconnectTimer = null;
  var port = popupPagePort;
  popupPagePort = null;
  for (var callback of popupPageCallbacks.values()) callback({ ok: false });
  popupPageCallbacks.clear();
  try { if (port) port.disconnect(); } catch (_) {}
});
globalThis.__traceCollectorReconnect = function (replacePort) {
  clearTimeout(popupPageReconnectTimer);
  popupPageReconnectTimer = null;
  if (replacePort === true) {
    var oldPort = popupPagePort;
    popupPagePort = null;
    for (var callback of popupPageCallbacks.values()) callback({ ok: false });
    popupPageCallbacks.clear();
    try { if (oldPort) oldPort.disconnect(); } catch (_) {}
  }
  popupPageStopped = false;
  resetPopupPageReconnectBackoff();
  connectPopupPagePort();
};
window.addEventListener("pageshow", function (event) {
  globalThis.__traceCollectorReconnect(!!(event && event.persisted === true));
});
whenTracePageActivates(function () {
  globalThis.__traceCollectorReconnect(true);
});
connectPopupPagePort();

function collectStoryForAutoTrack() {
  if (isAO3()) {
    if (!/\/works\/\d+/.test(location.href)) return null;
    if (!hasStableAo3ChapterSignal()) return null;
    var ao3Story = collectAO3Work();
    if (ao3Story && isAo3EntireWorkView()) {
      return Object.assign({}, ao3Story, { chn: 1, chu: null });
    }
    return ao3Story;
  }
  if (isFFN()) {
    if (!/\/s\/\d+/.test(location.href)) return null;
    if (!one(document, "#storytext, #storytextp, #storycontent")) return null;
    return collectFFNStory();
  }
  return null;
}

var autoTrackVisibilityWaitAttached = false;

function queueAutoTrackWhenVisible(attempt) {
  if (!shouldDelayAutoTrackUntilVisible()) {
    startDwellTimer(attempt);
    return;
  }

  if (autoTrackVisibilityWaitAttached) return;
  autoTrackVisibilityWaitAttached = true;

  const resume = function () {
    if (shouldDelayAutoTrackUntilVisible()) return;
    autoTrackVisibilityWaitAttached = false;
    document.removeEventListener("visibilitychange", resume);
    document.removeEventListener("prerenderingchange", resume);
    window.removeEventListener("pageshow", resume);
    startDwellTimer(attempt);
  };

  document.addEventListener("visibilitychange", resume);
  document.addEventListener("prerenderingchange", resume);
  window.addEventListener("pageshow", resume);
}

function startDwellTimer(attempt) {
  const retryCount =
    typeof attempt === "number" && Number.isFinite(attempt) ? attempt : 0;
  let validStory = null;

  validStory = collectStoryForAutoTrack();

  if (!validStory || !validStory.t || !validStory.u) {
    if (
      isAO3() &&
      /\/works\/\d+/.test(location.href) &&
      retryCount < AUTO_TRACK_READY_MAX_ATTEMPTS
    ) {
      setTimeout(function () {
        queueAutoTrackWhenVisible(retryCount + 1);
      }, AUTO_TRACK_READY_RETRY_MS);
    }
    return;
  }
  if (traceSavesNothingHere()) {
    clearAutoTrackPendingForStory(validStory);
    return;
  }
  if (shouldBroadcastMetadata(validStory)) {
    rememberMetadataBroadcast(validStory);
    sendCollectorMessageBestEffort({
      type: "TRACE_METADATA_BROADCAST",
      payload: {
        s: validStory.src,
        at: new Date().toISOString(),
        item: validStory,
      },
    });
  }
  maybeBackfillWorkSummary(validStory);
  watchEntireWorkChapters(validStory);
  if (shouldSkipRecentAutoTrack(validStory)) {
    inheritOpenAutoTrack(validStory);
    return;
  }
  var preferenceReadSettled = false;
  var pendingAlreadySet = false;
  ext.storage.local.get(
    ["prefAutoTrackEnabled"],
    (prefRes) => {
      preferenceReadSettled = true;
      if (ext.runtime.lastError) {
        if (shouldSkipRecentAutoTrack(validStory)) {
          return;
        }
        sendOrHoldAutoTrackForStory(validStory, {
          pendingAlreadySet: pendingAlreadySet,
        });
        return;
      }
      if (prefRes.prefAutoTrackEnabled === false) {
        clearAutoTrackPendingForStory(validStory);
        return;
      }
      if (shouldSkipRecentAutoTrack(validStory)) {
        return;
      }
      sendOrHoldAutoTrackForStory(validStory, {
        pendingAlreadySet: pendingAlreadySet,
      });
    },
  );
  if (!preferenceReadSettled) {
    pendingAlreadySet = true;
    updateAutoTrackPendingForStory(validStory);
  }
}

function scheduleAutoTrackForCurrentPage(attempt) {
  if (shouldDisableTraceContentScript()) return;
  queueAutoTrackWhenVisible(attempt);
}

// Reading progress. A chapter is logged as soon as it opens only when it's the
// reader's next chapter or an earlier one, or the story has no place yet. A
// jump further ahead (a "new chapter" link, a peek at the ending) waits for
// reading evidence first, and the handle says "Opened ch 12" meanwhile.
// Whether Trace's server keeps the furthest chapter or follows a move back is
// decided there, not here.
var ENTIRE_WORK_NEXT_CHAPTER_SETTLE_MS = 10_000;
var ENTIRE_WORK_JUMP_SETTLE_MS = 30_000;
var autoTrackHold = null;
var readingEvidenceState = Object.create(null);
var entireWorkChapterWatch = null;
var chapterOneReadState = Object.create(null);

function storyReadingPlace(entry) {
  if (!entry || typeof entry !== "object" || !entryStatus(entry)) return null;
  var current = storyEntryChapterCurrent(entry);
  if (current != null && current >= 1) return Math.trunc(current);
  // A Saved story Trace saw opened was opened at chapter 1.
  return storyEntrySyncTime(entry.lastReadAt) != null ? 1 : null;
}

function storyReadingPlaceWithPage(workKey, entry) {
  var place = storyReadingPlace(entry);
  var pageEntry = optimisticStoryPageEntries[workKey];
  var pagePlace =
    pageEntry && optimisticStoryEntryHasLibraryState(pageEntry)
      ? storyReadingPlace(pageEntry)
      : null;
  if (pagePlace != null && (place == null || pagePlace > place)) return pagePlace;
  return place;
}

// Calls back with the story's place (a chapter number), null when the story
// has none, or undefined when Trace couldn't say.
function readStoryReadingPlace(workKey, cb) {
  var settled = false;
  function settle(place) {
    if (settled) return;
    settled = true;
    cb(place);
  }
  if (KERNEL_SESSION_ACTIVE) {
    sendCollectorMessage(
      { type: ACCOUNT_PROJECTION_GET_MESSAGE, workKeys: [workKey] },
      function (response) {
        var entries =
          response && response.ok === true && response.projection && response.projection.entries;
        if (!entries || typeof entries !== "object") {
          settle(undefined);
          return;
        }
        settle(storyReadingPlaceWithPage(workKey, entries[workKey]));
      },
    );
    return;
  }
  try {
    ext.storage.local.get(
      [OVERLAY_CACHE_KEY, "authToken", TRACE_ACCOUNT_ID_KEY, TRACE_API_BASE_STORAGE_KEY],
      function (res) {
        if (ext.runtime.lastError || !res) {
          settle(undefined);
          return;
        }
        var cache = overlayCacheForRuntimeContext(res[OVERLAY_CACHE_KEY], res);
        var entries = cache && cache.entries;
        settle(storyReadingPlaceWithPage(workKey, entries && entries[workKey]));
      },
    );
  } catch (_) {
    settle(undefined);
  }
}

function autoTrackJumpsAhead(chapter, place) {
  return (
    typeof place === "number" &&
    Number.isSafeInteger(chapter) &&
    chapter > place + 1
  );
}

function sendOrHoldAutoTrackForStory(validStory, options) {
  var chapter = validStory && validStory.chn;
  var workKey = overlayWorkKeyFromItem(validStory);
  // Chapters 1 and 2 are never more than one past a place.
  if (!workKey || !Number.isSafeInteger(chapter) || chapter <= 2) {
    sendAutoTrackForStory(validStory, options);
    return;
  }
  var key = autoTrackFingerprint(validStory);
  if (autoTrackHold && autoTrackHold.key === key) {
    if (options && options.pendingAlreadySet === true) clearAutoTrackPendingForStory(validStory);
    return;
  }
  readStoryReadingPlace(workKey, function (place) {
    if (!autoTrackJumpsAhead(chapter, place)) {
      sendAutoTrackForStory(validStory, options);
      return;
    }
    holdAutoTrackUntilRead(validStory, workKey);
  });
}

function setStoryAutoTrackHeld(workKey, chapter) {
  var next = Object.assign({}, optimisticStoryPageEntries[workKey] || {});
  if (chapter == null) delete next.__traceAutoTrackHeld;
  else next.__traceAutoTrackHeld = { chapter: chapter };
  if (Object.keys(next).length === 0) delete optimisticStoryPageEntries[workKey];
  else optimisticStoryPageEntries[workKey] = next;
  rerenderStoryHandleForWorkKey(workKey);
}

function holdAutoTrackUntilRead(item, workKey) {
  clearAutoTrackPendingForStory(item);
  var hold = { key: autoTrackFingerprint(item), workKey: workKey };
  autoTrackHold = hold;
  setStoryAutoTrackHeld(workKey, item.chn);
  waitForReadingEvidence(workKey, function () {
    if (autoTrackHold !== hold) return;
    autoTrackHold = null;
    var pageEntry = optimisticStoryPageEntries[workKey];
    // Something else (an account change) already dropped the hold.
    if (!pageEntry || !pageEntry.__traceAutoTrackHeld) return;
    setStoryAutoTrackHeld(workKey, null);
    sendAutoTrackIfStillEnabled(item);
  });
}

function sendAutoTrackIfStillEnabled(item) {
  if (tracePageManualMode()) return;
  try {
    ext.storage.local.get(["prefAutoTrackEnabled"], function (res) {
      if (!ext.runtime.lastError && res && res.prefAutoTrackEnabled === false) return;
      if (shouldSkipRecentAutoTrack(item)) return;
      sendAutoTrackForStory(item);
    });
  } catch (_) {
  }
}

function ensureReadingEvidenceWatch(workKey) {
  var state = readingEvidenceState[workKey];
  if (state) return state;
  var detector = window.TraceFinishQualify && window.TraceFinishQualify.onReadingEvidence;
  var bodyEl = finishQualifyBodyElement();
  if (typeof detector !== "function" || !bodyEl) return null;
  state = { met: false, subscribers: [], cleanup: null };
  readingEvidenceState[workKey] = state;
  var cleanup = detector(bodyEl, function () {
    state.met = true;
    state.cleanup = null;
    var subscribers = state.subscribers.splice(0);
    subscribers.forEach(function (subscriber) { subscriber(); });
  });
  if (!state.met) state.cleanup = cleanup;
  return state;
}

// Returns a cancel function, or null when this page can't watch for reading.
function waitForReadingEvidence(workKey, onRead) {
  var state = ensureReadingEvidenceWatch(workKey);
  if (!state) return null;
  if (state.met) {
    onRead();
    return function () {};
  }
  state.subscribers.push(onRead);
  return function () {
    var index = state.subscribers.indexOf(onRead);
    if (index >= 0) state.subscribers.splice(index, 1);
  };
}

// The automatic Finished (or Caught up) on a story's last chapter needs the
// same reading evidence when the reader jumped straight there.
function finishQualifyJumpedToEnd(decision) {
  return autoTrackJumpsAhead(
    finishQualifyCurrentChapterCount(decision && decision.item),
    storyReadingPlace(decision && decision.entry),
  );
}

function waitForFinishQualifyEvidenceAndReading(workKey, needsReading, onReady) {
  if (!needsReading) return waitForFinishQualifyEvidence(workKey, onReady);
  var cancelled = false;
  var cancelReading = null;
  if (!ensureReadingEvidenceWatch(workKey)) return waitForFinishQualifyEvidence(workKey, onReady);
  var cancelEnd = waitForFinishQualifyEvidence(workKey, function () {
    if (cancelled) return;
    cancelReading = waitForReadingEvidence(workKey, function () {
      if (!cancelled) onReady();
    });
  });
  return function () {
    cancelled = true;
    if (typeof cancelEnd === "function") cancelEnd();
    if (typeof cancelReading === "function") cancelReading();
  };
}

// AO3's Entire Work view shows every chapter on one page. Trace sends the
// chapter the reader has settled in (its heading scrolled past the top for
// about 10 s, 30 s when it's more than one past their place), and again as
// they move on. A fast scroll sends nothing, and nothing goes backwards.
function watchEntireWorkChapters(item) {
  if (!isAO3() || !isAo3EntireWorkView() || tracePageManualMode()) return;
  if (entireWorkChapterWatch && entireWorkChapterWatch.href === location.href) return;
  var detector = window.TraceFinishQualify && window.TraceFinishQualify.onChapterSettled;
  var workKey = overlayWorkKeyFromItem(item);
  var chapters = qsa(document, "#chapters .chapter[id^='chapter-']");
  if (typeof detector !== "function" || !workKey || chapters.length < 2 || storyRereadHeld(workKey)) return;
  if (entireWorkChapterWatch && typeof entireWorkChapterWatch.cleanup === "function") {
    entireWorkChapterWatch.cleanup();
  }
  var watch = { href: location.href, workKey: workKey, place: null, sent: 1, cleanup: null };
  entireWorkChapterWatch = watch;
  readStoryReadingPlace(workKey, function (place) {
    if (typeof place === "number") watch.place = place;
  });
  watch.cleanup = detector(chapters, function (chapter) {
    if (entireWorkChapterWatch !== watch || getWorkKeyFromUrl() !== workKey) return;
    if (chapter <= entireWorkBaseChapter(watch)) return;
    watch.sent = Math.max(watch.sent, chapter);
    var story = collectStoryForAutoTrack() || item;
    sendAutoTrackIfStillEnabled(Object.assign({}, story, { chn: chapter, chu: null }));
  }, {
    settleMsFor: function (chapter) {
      var base = entireWorkBaseChapter(watch);
      if (chapter <= base) return -1;
      return chapter === base + 1
        ? ENTIRE_WORK_NEXT_CHAPTER_SETTLE_MS
        : ENTIRE_WORK_JUMP_SETTLE_MS;
    },
  });
}

function entireWorkBaseChapter(watch) {
  var pagePlace = storyReadingPlaceWithPage(watch.workKey, null) || 0;
  return Math.max(watch.place || 1, watch.sent, pagePlace);
}

// Reading to the end of chapter 1 of a longer story counts it as Reading,
// chapter 1, using the end-of-chapter check the finish question uses.
// Opening chapter 1 without reading it leaves the story Saved.
function setupChapterOneRead(view, workKey) {
  var state = chapterOneReadState[workKey];
  if (state) {
    state.view = view;
    return;
  }
  if (storyRereadHeld(workKey)) return;
  // Private Browsing: chapter 1 doesn't move the story on its own either.
  if (!view || !view.hasAuth || !view.canMutate || tracePageManualMode() || traceSavesNothingHere()) return;
  var entry = view.entry;
  if (!entry || !entry.entryId || !chapterOneReadPatch(entry, null)) return;
  var item = storySheetCurrentItem();
  if (!item || item.ctx !== "story" || (isAO3() && isAo3EntireWorkView())) return;
  var posted = finishQualifyPostedChapterCount(item);
  if (finishQualifyCurrentChapterCount(item) !== 1 || posted == null || posted < 2) return;
  if (!window.TraceFinishQualify || typeof window.TraceFinishQualify.onReachEnd !== "function") return;
  var bodyEl = finishQualifyBodyElement();
  if (!bodyEl) return;
  state = { view: view, done: false, cleanup: null, chapters: entry.chapters };
  chapterOneReadState[workKey] = state;
  var cleanup = watchFinishQualifyEnd(
    {
      bodyEl: bodyEl,
      fallbackEndEl: isAO3() ? finishQualifyAo3FallbackEndElement(bodyEl) : null,
    },
    function () {
      state.cleanup = null;
      markChapterOneRead(workKey, state);
    },
  );
  if (!state.done) state.cleanup = cleanup;
}

// Saved, or Reading was picked without a chapter. Trace may then send no
// chapter at all, so the 0 this page opened with stands in.
function chapterOneReadPatch(entry, openedWith) {
  var status = entryStatus(entry);
  if (status !== "SAVED" && status !== "READING") return null;
  return readerStatusProgressPatch({ status: "SAVED", chapters: entry.chapters || openedWith }, "READING");
}

function markChapterOneRead(workKey, state) {
  if (state.done || getWorkKeyFromUrl() !== workKey || tracePageManualMode() || traceSavesNothingHere()) return;
  var view = state.view;
  var entry = view && view.entry;
  var patch = entry && entry.entryId ? chapterOneReadPatch(entry, state.chapters) : null;
  if (!patch || !view.hasAuth || !view.canMutate) return;
  state.done = true;
  try {
    ext.storage.local.get(["prefAutoTrackEnabled"], function (res) {
      if (!ext.runtime.lastError && res && res.prefAutoTrackEnabled === false) return;
      sendCollectorMessage(
        {
          type: "TRACE_SET_READER_STATUS",
          payload: {
            workKey: workKey,
            entryId: entry.entryId,
            status: "READING",
            progress: patch.progress,
            onlyFromStart: true,
          },
        },
        function (response) {
          if (!response || response.ok !== true) return;
          updateOptimisticReaderStatus(workKey, "READING", patch.chapters);
          renderQuickAddButton(workKey);
        },
      );
    });
  } catch (_) {
  }
}

if (!shouldDisableTraceContentScript()) {
  runWhenTraceEarnedPermissionReady(function () {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", function () {
        scheduleAutoTrackForCurrentPage();
        scheduleListingMetadataRefreshForCurrentPage();
      });
    } else {
      scheduleAutoTrackForCurrentPage();
      scheduleListingMetadataRefreshForCurrentPage();
    }

    window.addEventListener("pageshow", function () {
      scheduleAutoTrackForCurrentPage();
      scheduleListingMetadataRefreshForCurrentPage();
    });
    whenTracePageActivates(scheduleListingMetadataRefreshForCurrentPage);
  });
}

var QUICK_ADD_ATTR = "data-trace-quick-add";
var QUICK_ADD_WRAP_ATTR = "data-trace-quick-add-wrap";
var TRACE_STORY_HANDLE_ATTR = "data-trace-story-handle";
var TRACE_STORY_SHEET_ATTR = "data-trace-story-sheet";
var TRACE_STORY_SHEET_CLOSE_ATTR = "data-trace-story-sheet-close";
var TRACE_STATUS_CHOICE_ATTR = "data-trace-status-choice";
var TRACE_STATUS_CHOICE_ERROR_ATTR = "data-trace-status-choice-error";
var TRACE_STORY_SHEET_ID = "trace-story-sheet";
var storySheetOpener = null;
var storySheetViewportFrame = null;
var storySheetLiveAnnouncementTimer = null;

var TRACE_PAGE_SHEET_SHADOW =
  "0 0 0 1px color-mix(in srgb,var(--trace-page-rule) 70%,transparent),0 14px 30px -12px rgba(0,0,0,.35)";

var TRACE_UI = {
  font: "-apple-system,BlinkMacSystemFont,system-ui,'Segoe UI',Roboto,sans-serif",
  paper: "var(--trace-page-surface)",
  paperRaised: "var(--trace-page-raised)",
  paperSoft: "var(--trace-page-raised)",
  ink: "var(--trace-page-ink)",
  muted: "var(--trace-page-secondary)",
  subtle: "var(--trace-page-tertiary)",
  border: "var(--trace-page-rule)",
  borderStrong: "var(--trace-page-rule)",
  forest: "var(--trace-page-teal)",
  forestOn: "var(--trace-page-surface)",
  gold: "var(--trace-page-raised)",
  goldOn: "var(--trace-page-ink)",
  rust: "var(--trace-page-warning)",
  danger: "var(--trace-page-warning)",
  radiusXs: "7px",
  radiusSm: "8px",
  radiusMd: "10px",
  shadowLow: "0 1px 2px rgba(28,28,23,0.08)",
  shadowSheet: "0 18px 48px rgba(28,28,23,0.24)",
};

var TRACE_THEMES = {
  add: { fg: "var(--trace-page-teal)" },
};

var TRACE_STATUS_TOKENS = {
  SAVED:     { accent: "var(--trace-page-status-saved)", container: "var(--trace-page-raised)", onContainer: "var(--trace-page-ink)", border: "var(--trace-page-rule)" },
  READING:   { accent: "var(--trace-page-status-reading)", container: "var(--trace-page-raised)", onContainer: "var(--trace-page-ink)", border: "var(--trace-page-rule)" },
  CAUGHT_UP: { accent: "var(--trace-page-status-caught-up)", container: "var(--trace-page-raised)", onContainer: "var(--trace-page-ink)", border: "var(--trace-page-rule)" },
  PAUSED:    { accent: "var(--trace-page-status-paused)", container: "var(--trace-page-raised)", onContainer: "var(--trace-page-ink)", border: "var(--trace-page-rule)" },
  FINISHED:  { accent: "var(--trace-page-status-finished)", container: "var(--trace-page-raised)", onContainer: "var(--trace-page-ink)", border: "var(--trace-page-rule)" },
  DROPPED:   { accent: "var(--trace-page-status-dropped)", container: "var(--trace-page-raised)", onContainer: "var(--trace-page-ink)", border: "var(--trace-page-rule)" },
};
TRACE_STATUS_TOKENS.PLANNING = TRACE_STATUS_TOKENS.SAVED;
TRACE_STATUS_TOKENS.COMPLETED = TRACE_STATUS_TOKENS.FINISHED;

function traceStatusToken(status) {
  traceRefreshPageTokens();
  return TRACE_STATUS_TOKENS[canonicalReaderStatus(status) || status] || TRACE_STATUS_TOKENS.READING;
}

var TRACE_INLINE_THEMES = {
  add: { fg: "var(--trace-page-teal)", label: "var(--trace-page-teal)", border: "transparent", accent: "var(--trace-page-teal)", weight: 500 },
  added: { fg: "var(--trace-page-ink)", label: "var(--trace-page-ink)", border: "transparent", accent: "var(--trace-page-status-saved)", weight: 500 },
  muted: { fg: "var(--trace-page-ink)", label: "var(--trace-page-ink)", border: "transparent", accent: "var(--trace-page-secondary)", weight: 500 },
  action: { fg: "var(--trace-page-teal)", label: "var(--trace-page-teal)", border: "transparent", accent: "var(--trace-page-teal)", weight: 500 },
  hidden: { fg: "var(--trace-page-secondary)", label: "var(--trace-page-secondary)", border: "transparent", accent: "var(--trace-page-secondary)", weight: 500 },
  saving: { fg: "var(--trace-page-secondary)", label: "var(--trace-page-secondary)", border: "transparent", accent: "var(--trace-page-secondary)", weight: 500 },
  error: { fg: "var(--trace-page-warning)", label: "var(--trace-page-warning)", border: "transparent", accent: "var(--trace-page-warning)", weight: 500 },
  // A plan limit, not an error: secondary ink with an info glyph, not red.
  full: { fg: "var(--trace-page-secondary)", label: "var(--trace-page-secondary)", border: "transparent", accent: "var(--trace-page-secondary)", weight: 500 },
  READING: { fg: "var(--trace-page-ink)", label: "var(--trace-page-ink)", border: "transparent", accent: TRACE_STATUS_TOKENS.READING.accent, weight: 500 },
  PLANNING: { fg: "var(--trace-page-ink)", label: "var(--trace-page-ink)", border: "transparent", accent: TRACE_STATUS_TOKENS.PLANNING.accent, weight: 500 },
  PAUSED: { fg: "var(--trace-page-ink)", label: "var(--trace-page-ink)", border: "transparent", accent: TRACE_STATUS_TOKENS.PAUSED.accent, weight: 500 },
  COMPLETED: { fg: "var(--trace-page-ink)", label: "var(--trace-page-ink)", border: "transparent", accent: TRACE_STATUS_TOKENS.COMPLETED.accent, weight: 500 },
  DROPPED: { fg: "var(--trace-page-ink)", label: "var(--trace-page-ink)", border: "transparent", accent: TRACE_STATUS_TOKENS.DROPPED.accent, weight: 500 },
  SAVED: { fg: "var(--trace-page-ink)", label: "var(--trace-page-ink)", border: "transparent", accent: TRACE_STATUS_TOKENS.SAVED.accent, weight: 500 },
  CAUGHT_UP: { fg: "var(--trace-page-ink)", label: "var(--trace-page-ink)", border: "transparent", accent: TRACE_STATUS_TOKENS.CAUGHT_UP.accent, weight: 500 },
  FINISHED: { fg: "var(--trace-page-ink)", label: "var(--trace-page-ink)", border: "transparent", accent: TRACE_STATUS_TOKENS.FINISHED.accent, weight: 500 },
};

function isCompactTraceInline() {
  try {
    return !!(
      window.matchMedia &&
      window.matchMedia("(max-width: 640px)").matches
    );
  } catch (_) {
    return false;
  }
}

function isMobileStorySheet() {
  try {
    return !!(
      window.matchMedia &&
      window.matchMedia("(max-width: 640px)").matches
    );
  } catch (_) {
    return false;
  }
}

function traceInlineHandleCss(theme) {
  traceRefreshPageTokens();
  return [
    "display:inline-flex",
    "align-items:center",
    "justify-content:flex-start",
    "gap:7px",
    "box-sizing:border-box",
    "min-height:44px",
    "padding:2px 0",
    "border:0",
    "border-radius:0",
    "background:transparent",
    "color:" + theme.fg,
    "font:500 calc(14px*min(var(--trace-page-scale,1),1.647))/1.3 " + TRACE_UI.font,
    "letter-spacing:0",
    "text-transform:none",
    "white-space:nowrap",
    "cursor:pointer",
    "appearance:none",
    "-webkit-appearance:none",
    "vertical-align:baseline",
  ].join(";");
}

function traceStoryHandleDotCss(theme, hollow) {
  return [
    "display:inline-block",
    "width:8px",
    "height:8px",
    "border-radius:999px",
    hollow ? "box-shadow:inset 0 0 0 1.25px var(--trace-page-secondary)" : "background:" + theme.accent,
    "flex:0 0 auto",
  ].join(";");
}

function traceStoryHandleLabelCss(theme) {
  return [
    "display:inline-block",
    "color:" + theme.label,
    "font:inherit",
    "line-height:1.3",
    "margin-left:1px",
  ].join(";");
}

function traceStoryHandleProgressCss() {
  return [
    "display:inline-block",
    "color:var(--trace-page-secondary)",
    "font:500 calc(14px*min(var(--trace-page-scale,1),1.647))/1.3 -apple-system,system-ui,'Segoe UI',sans-serif",
    "font-variant-numeric:tabular-nums",
  ].join(";");
}

function traceStoryHandleChevronCss() {
  return [
    "display:inline-flex",
    "align-items:center",
    "justify-content:center",
    "width:10px",
    "height:7px",
    "margin-left:2px",
    "color:var(--trace-page-tertiary)",
    "flex:0 0 auto",
  ].join(";");
}

function traceStoryHandleSpinnerCss() {
  return [
    traceStoryHandleChevronCss(),
    "color:var(--trace-page-secondary)",
  ].join(";");
}

function createTraceChevronSvg() {
  var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 10 7");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  var path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "M1 1.5 5 5.5l4-4");
  svg.appendChild(path);
  svg.style.cssText = "display:block;width:10px;height:7px";
  return svg;
}

// A small circled "i": marks a plan limit, as opposed to an error.
function createTraceInfoSvg() {
  var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 14 14");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.4");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("aria-hidden", "true");
  var ring = document.createElementNS("http://www.w3.org/2000/svg", "circle");
  ring.setAttribute("cx", "7");
  ring.setAttribute("cy", "7");
  ring.setAttribute("r", "5.8");
  svg.appendChild(ring);
  var stem = document.createElementNS("http://www.w3.org/2000/svg", "path");
  stem.setAttribute("d", "M7 6.3v3.6M7 4.3v.1");
  svg.appendChild(stem);
  return svg;
}

function createTraceSpinnerSvg() {
  var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 14 14");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  svg.setAttribute("stroke-linecap", "round");
  var group = document.createElementNS("http://www.w3.org/2000/svg", "g");
  var track = document.createElementNS("http://www.w3.org/2000/svg", "circle");
  track.setAttribute("cx", "7");
  track.setAttribute("cy", "7");
  track.setAttribute("r", "4.9");
  track.setAttribute("opacity", "0.22");
  group.appendChild(track);
  var path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "M7 2.1a4.9 4.9 0 0 1 4.6 3.1");
  path.setAttribute("opacity", "0.95");
  group.appendChild(path);
  var spin = document.createElementNS("http://www.w3.org/2000/svg", "animateTransform");
  spin.setAttribute("attributeName", "transform");
  spin.setAttribute("type", "rotate");
  spin.setAttribute("from", "0 7 7");
  spin.setAttribute("to", "360 7 7");
  spin.setAttribute("dur", "0.8s");
  spin.setAttribute("repeatCount", "indefinite");
  group.appendChild(spin);
  svg.appendChild(group);
  svg.style.cssText = "display:block;width:12px;height:12px";
  return svg;
}

function getWorkKeyFromUrl() {
  if (isAO3()) {
    var m = location.pathname.match(/\/works\/(\d+)/);
    return m ? "ao3:" + m[1] : null;
  }
  if (isFFN()) {
    var m = location.pathname.match(/\/s\/(\d+)/);
    return m ? "ffn:" + m[1] : null;
  }
  return null;
}

function findQuickAddAnchor() {
  if (isAO3()) {
    return one(document, "h3.byline.heading") ||
           one(document, "h2.title.heading");
  }
  if (isFFN()) {
    if (isFFNMobile()) {
      var mobileHeader = one(document, "#content > div[align='center']");
      if (mobileHeader) return mobileHeader;
      return (
        one(document, "#content .xcontrast_txt") ||
        one(document, "#content")
      );
    }
    return one(document, "#profile_top") || one(document, "#content_wrapper_inner");
  }
  return null;
}

function storyTraceOpenUrl(authState, entry) {
  var fallback = TRACE_WEB_HOME_URL;
  var raw = authState && authState.helpUrl ? authState.helpUrl : fallback;
  try {
    var url = new URL(raw, fallback);
    if (url.pathname === "/apps" || url.pathname === "/apps/") {
      url.pathname = "/";
      url.search = "";
      url.hash = "";
    }
    var entryId = entry && typeof entry.entryId === "string" ? entry.entryId.trim() : "";
    if (entryId) {
      url.pathname = "/";
      url.search = "";
      url.hash = "";
      url.searchParams.set("panel", "details");
      url.searchParams.set("entryId", entryId);
    }
    return url.href;
  } catch (_) {
    return fallback;
  }
}

function openTraceUrlInBrowserTab(url) {
  if (!url) return;
  sendCollectorMessageBestEffort({
    type: "TRACE_OPEN_TRACE_URL",
    payload: { url: url },
  });
}

var TRACE_ENTRY_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function storyTraceAppUrl(entry) {
  var entryId = entry && typeof entry.entryId === "string" ? entry.entryId.trim() : "";
  if (!TRACE_ENTRY_ID_PATTERN.test(entryId)) return TRACE_IOS_APP_LIBRARY_URL;
  return "traceauth://open?destination=story&entryId=" + entryId.toLowerCase();
}

function configureStoryTraceOpenLink(link, authState, entry) {
  if (traceIsIosSafari()) {
    link.href = storyTraceAppUrl(entry);
    link.removeAttribute("target");
    link.removeAttribute("rel");
    return;
  }
  link.href = storyTraceOpenUrl(authState, entry);
  link.target = "_blank";
  link.rel = "noopener noreferrer";
}

function followTraceAppLink(url) {
  try {
    window.location.href = url;
  } catch (_) {
  }
}

function openStoryInTrace(authState, entry) {
  if (traceIsIosSafari()) {
    followTraceAppLink(storyTraceAppUrl(entry));
    return;
  }
  openTraceUrlInBrowserTab(storyTraceOpenUrl(authState, entry));
}

var storyArchiveConnectState = null;
var STORY_ARCHIVE_CONNECT_TIMEOUT_MS = 45_000;

function storyUsesArchiveConnect() {
  return KERNEL_SESSION_ACTIVE && !traceIsIosSafari();
}

function requestStoryArchiveConnect(workKey, onSettled) {
  if (storyArchiveConnectState === "connecting") return;
  storyArchiveConnectState = "connecting";
  rerenderStoryHandleForWorkKey(workKey);
  sendCollectorMessage({ type: "TRACE_ARCHIVE_CONNECT" }, function (response) {
    var connected = !!(
      response &&
      response.snapshot &&
      response.snapshot.state === "connected"
    );
    storyArchiveConnectState = !connected && response && response.traceOpened === true
      ? "opened"
      : null;
    if (!response) openTraceUrlInBrowserTab(storyTraceOpenUrl(null, null));
    if (typeof onSettled === "function") onSettled(connected);
    rerenderStoryHandleForWorkKey(workKey);
    if (connected) retryAutoTrackAfterLink();
  }, STORY_ARCHIVE_CONNECT_TIMEOUT_MS);
}

function bindTraceOpenLink(link) {
  if (!link) return;
  link.addEventListener("click", function (event) {
    event.stopPropagation();
  });
}

function entryStatus(entry) {
  if (!entry) return null;
  return (
    canonicalReaderStatus(entry.canonicalReaderStatus) ||
    canonicalReaderStatus(entry.readerStatus) ||
    canonicalReaderStatus(entry.status)
  );
}

// Brought in from an AO3 History and not given a status yet. Trace keeps it
// as Saved underneath, and the mark says nobody chose that.
function storyHasNoStatusYet(entry) {
  return !!entry && (entry.statusMark === "unset" || entry.statusMark === "unknown") &&
    entryStatus(entry) === "SAVED";
}

function storyReadWhenText(entry, now) {
  var time = storyEntrySyncTime(entry && entry.lastReadAt);
  if (time == null) return null;
  var read = new Date(time);
  var today = now || new Date();
  var days = Math.round(
    (Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()) -
      Date.UTC(read.getFullYear(), read.getMonth(), read.getDate())) / 86400000,
  );
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 7) return days + " days ago";
  if (days < 14) return "a week ago";
  if (days < 28) return Math.floor(days / 7) + " weeks ago";
  var options = { day: "numeric", month: "short" };
  if (read.getFullYear() !== today.getFullYear()) options.year = "numeric";
  return read.toLocaleDateString(undefined, options);
}

// A Saved story Trace saw opened, with no chapter yet: "Opened chapter 1 · today".
function storyOpenedPlaceText(entry, now) {
  if (!entry || entryStatus(entry) !== "SAVED" || storySavedRecordPlace(entry)) return null;
  var when = storyReadWhenText(entry, now);
  if (!when) return null;
  return (storyHasNoStatusYet(entry) ? "Last opened on AO3 " : "Opened chapter 1 · ") + when;
}

function storyLastReadText(entry, now) {
  if (!entry || storyOpenedPlaceText(entry, now)) return null;
  var when = storyReadWhenText(entry, now);
  return when ? "Last read " + when : null;
}

function progressDisplay(entry) {
  var status = entryStatus(entry);
  var chapters = displayChaptersForStatus(status, entry && entry.chapters);
  if (!chapters || typeof chapters.current !== "number") return null;
  return chapters.current + "/" + (chapters.total == null ? "?" : chapters.total);
}

var TRACE_IOS_APP_SETUP_URL = "traceauth://open?destination=extension-connect";

function needsReconnect(authState) {
  return Boolean(authState && authState.state === "reconnect_required" && authState.neverConnected !== true);
}

function awaitingAppLink(view) {
  return !view.hasAuth && traceIsIosSafari() &&
    !(view.authState && (view.authState.state === "reconnect_required" || view.authState.state === "error"));
}

function storyStatusFailed(entry) {
  return !!(entry && entry.__traceStatusError && !entry.__traceStatusAlreadySet);
}

function storyHeadline(view) {
  if (awaitingAppLink(view)) return "Finish setup in the Trace app";
  if (!view.hasAuth) {
    if (needsReconnect(view.authState)) return "Reconnect Trace";
    if (view.authState && view.authState.state === "error") return "Trace unavailable";
    return "Connect Trace";
  }
  if (view.entry && view.entry.__traceStatusPending) return "Saving…";
  if (storyStatusFailed(view.entry)) return "Update failed";
  if (view.entry && view.entry.hidden) return "Hidden";
  var status = entryStatus(view.entry);
  if (status) return storyHasNoStatusYet(view.entry) ? "No status yet" : quickAddStatusLabel(status);
  return "Not in Trace";
}

// What the sheet says in a Private Browsing tab, where nothing saves itself.
function storyPrivateBrowsingLine(entry) {
  return entry && (entry.entryId || entryStatus(entry))
    ? TRACE_PRIVATE_BROWSING_PLACE_LINE
    : TRACE_PRIVATE_BROWSING_ADD_LINE;
}

function storyCaption(view) {
  if (awaitingAppLink(view)) {
    return "Open Trace and finish Safari setup there, signing in first if asked. Then come back; nothing has been saved yet.";
  }
  if (!view.hasAuth) {
    if (needsReconnect(view.authState)) {
      return storyUsesArchiveConnect() ? "Reconnect Trace to keep saving." : "Open Trace to reconnect.";
    }
    if (view.authState && view.authState.state === "error") {
      return "Trace couldn’t update just now. You can keep reading here.";
    }
    if (storyUsesArchiveConnect()) {
      return storyArchiveConnectState === "opened"
        ? "Sign in to Trace in the tab that opened. This page updates once you’re connected."
        : "Connect the extension to your Trace account to save this story.";
    }
    return "Sign in to Trace to see your Library on this page.";
  }
  if (view.entry && view.entry.__traceStatusPending) {
    return view.entry.__traceStatusTarget
      ? "Saving " + quickAddStatusLabel(view.entry.__traceStatusTarget)
      : "Saving reading status";
  }
  if (view.entry && view.entry.__traceStatusError) return view.entry.__traceStatusError;
  if (!entryStatus(view.entry) && !(view.entry && view.entry.hidden)) {
    return "One tap saves this to your Library.";
  }
  if (view.entry && view.entry.hidden) return "Hidden from browsing";
  var progress = progressDisplay(view.entry);
  if (progress) return "Chapter " + progress;
  return "In your Library";
}

function handleDisplay(view) {
  if (awaitingAppLink(view)) return "Finish setup in Trace";
  if (!view.hasAuth) {
    if (needsReconnect(view.authState)) return "Reconnect Trace";
    if (view.authState && view.authState.state === "reconnect_required") return "Connect Trace";
    if (view.authState && view.authState.state === "error") return "Try again";
    return "Connect";
  }
  if (view.entry && view.entry.__traceAutoTrackPending) return "Adding…";
  if (view.entry && view.entry.__traceAutoTrackError === "free_limit_reached") return "Library full";
  if (
    view.entry &&
    (view.entry.__traceAutoTrackError === "auth_expired" ||
      view.entry.__traceAutoTrackError === "not_authenticated")
  ) {
    return "Reconnect";
  }
  if (view.entry && view.entry.__traceAutoTrackError && !storyChapterSaveFailed(view.entry)) return "Not saved";
  if (view.entry && view.entry.__traceAutoTrackWaiting) return autoTrackWaitingLabel();
  if (view.entry && view.entry.__traceStatusPending) return "Saving…";
  if (storyStatusFailed(view.entry)) return "Update failed";
  if (view.entry && view.entry.hidden) return "Hidden";
  var status = entryStatus(view.entry);
  if (status) return storyInlineStatusDisplay(view.entry);
  return "+ Add to Trace";
}

function storyHandlePresentation(view) {
  var entry = view && view.entry;
  if (!view || !view.hasAuth) {
    var authTheme =
      view && view.authState && view.authState.state === "error"
        ? TRACE_INLINE_THEMES.error
        : TRACE_INLINE_THEMES.action;
    return {
      kind: "auth",
      label: handleDisplay(view || {}),
      theme: authTheme,
      dot: false,
      spinner: false,
      status: null,
      progress: null,
    };
  }
  if (entry && entry.__traceAutoTrackPending) {
    var pendingStatus = storyPendingAutoTrackStatus(entry);
    var pendingProgress = storyInlineProgressDisplay(entry, pendingStatus);
    if (pendingStatus && pendingProgress) {
      return {
        kind: "tracking",
        label: quickAddStatusLabel(pendingStatus) || "Reading",
        theme: TRACE_INLINE_THEMES[pendingStatus] || TRACE_INLINE_THEMES.saving,
        dot: false,
        spinner: true,
        status: pendingStatus,
        progress: pendingProgress,
      };
    }
    return {
      kind: "adding",
      label: "Adding…",
      theme: TRACE_INLINE_THEMES.saving,
      dot: false,
      spinner: true,
      status: null,
      progress: null,
    };
  }
  if (entry && entry.__traceAutoTrackError === "free_limit_reached") {
    return { kind: "full", label: "Library full", icon: "info", theme: TRACE_INLINE_THEMES.full, dot: false, spinner: false, status: null, progress: null };
  }
  if (
    entry &&
    (entry.__traceAutoTrackError === "auth_expired" ||
      entry.__traceAutoTrackError === "not_authenticated")
  ) {
    return { kind: "auth-expired", label: "Reconnect", theme: TRACE_INLINE_THEMES.action, dot: false, spinner: false, status: null, progress: null };
  }
  var chapterNotSaved = storyChapterSaveFailed(entry);
  if (entry && entry.__traceAutoTrackError && !chapterNotSaved) {
    return { kind: "error", label: "Not saved", theme: TRACE_INLINE_THEMES.error, dot: false, spinner: false, status: null, progress: null };
  }
  if (entry && entry.__traceAutoTrackWaiting) {
    return { kind: "waiting", label: autoTrackWaitingLabel(), theme: TRACE_INLINE_THEMES.saving, dot: false, spinner: false, status: null, progress: null };
  }
  if (entry && entry.__traceStatusPending) {
    return { kind: "saving", label: "Saving…", theme: TRACE_INLINE_THEMES.saving, dot: false, spinner: true, status: null, progress: null };
  }
  if (storyStatusFailed(entry)) {
    return { kind: "update-error", label: "Update failed", theme: TRACE_INLINE_THEMES.error, dot: false, spinner: false, status: null, progress: null };
  }
  if (entry && entry.hidden) {
    return { kind: "hidden", label: "Hidden", theme: TRACE_INLINE_THEMES.hidden, dot: false, spinner: false, status: null, progress: null };
  }
  var status = entryStatus(entry);
  var heldChapter = entry && entry.__traceAutoTrackHeld && entry.__traceAutoTrackHeld.chapter;
  if (status && Number.isSafeInteger(heldChapter)) {
    return {
      kind: "opened",
      label: "Opened ch " + heldChapter,
      accessibleLabel: "Trace: opened chapter " + heldChapter + ". Your place moves here once you’ve read some of it.",
      theme: TRACE_INLINE_THEMES[status] || TRACE_INLINE_THEMES.muted,
      dot: true,
      spinner: false,
      status: null,
      progress: null,
    };
  }
  if (status) {
    var savedPlace = status === "SAVED" ? storySavedRecordPlace(entry) : "";
    return {
      kind: "status",
      label: status === "SAVED" ? storySavedRecordLabel(entry) : quickAddStatusLabel(status) || "Saved",
      noStatusYet: storyHasNoStatusYet(entry),
      place: savedPlace || null,
      theme: TRACE_INLINE_THEMES[status] || TRACE_INLINE_THEMES.muted,
      dot: true,
      spinner: false,
      status: status,
      progress: storyInlineProgressDisplay(entry),
      newChapters: storyNewChapterCount(entry),
      workMark: entry && entry.workMark ? entry.workMark : null,
      chapterNotSaved: chapterNotSaved,
    };
  }
  return {
    kind: "add",
    label: "+ Add to Trace",
    theme: TRACE_INLINE_THEMES.add,
    dot: false,
    spinner: false,
    status: null,
    progress: null,
  };
}

// New chapters are counted from the reader's place. A story that's only
// saved hasn't been started, so every posted chapter would count as new the
// moment it's saved ("+20 new" on a 20-chapter story). Saved stories show
// no new-chapter count or catch-up state.
function storyCatchupState(entry) {
  if (!entry || entryStatus(entry) === "SAVED") return null;
  return entry.catchupState || null;
}

// Chapters posted since the reader caught up, when Trace knows how many.
// Partway through a story, the chapters after the place are unread, not
// new, and the fraction (3/52) already says how many are left.
function storyNewChapterCount(entry) {
  if (storyCatchupState(entry) !== "BEHIND") return 0;
  var status = entryStatus(entry);
  if (status !== "CAUGHT_UP" && status !== "FINISHED") return 0;
  var count = entry.newChapterCount;
  if (typeof count !== "number" || !Number.isFinite(count) || count <= 0) return 0;
  return Math.trunc(count);
}

function storyNewChaptersSpoken(count) {
  return count + (count === 1 ? " new chapter" : " new chapters");
}

// The hiatus/abandoned challenge's "+N new" is left out when the handle
// already shows the story's own +N new (Caught up or Finished).
function storyWorkMarkChallengeText(presentation) {
  var challenge = presentation && presentation.workMark && presentation.workMark.challenge;
  if (!challenge || presentation.newChapters > 0) return null;
  return challenge.chapterDelta ? "+" + challenge.chapterDelta + " new" : "Updated";
}

function storyHandleSpokenExtras(presentation) {
  var parts = [];
  if (!presentation) return "";
  if (presentation.newChapters > 0) parts.push(storyNewChaptersSpoken(presentation.newChapters));
  var mark = presentation.workMark;
  if (mark && (mark.kind === "hiatus" || mark.kind === "abandoned")) {
    parts.push(mark.kind === "hiatus" ? "marked on hiatus" : "marked abandoned");
    if (storyWorkMarkChallengeText(presentation)) {
      parts.push(mark.challenge.chapterDelta
        ? storyNewChaptersSpoken(mark.challenge.chapterDelta) + " since you marked it"
        : "updated since you marked it");
    }
  }
  return parts.length ? ", " + parts.join(", ") : "";
}

function applyStoryInlineHandleState(handle, presentation) {
  var theme = (presentation && presentation.theme) || TRACE_INLINE_THEMES.muted;
  clearElement(handle);
  handle.style.cssText = traceInlineHandleCss(theme);
  var accessible = "Trace: " + ((presentation && presentation.label) || "Story");
  if (presentation && presentation.status === "SAVED") {
    accessible = presentation.noStatusYet ? "Trace: No status yet" : "Trace: Saved to your Library";
    if (presentation.place) {
      accessible += ", " + presentation.place.charAt(0).toLowerCase() + presentation.place.slice(1);
    }
  } else if (presentation && presentation.status && presentation.progress) {
    var chapters = String(presentation.progress).match(/^(\d+)\/(\d+|\?)$/);
    if (chapters) accessible += ", chapter " + chapters[1] + (chapters[2] === "?" ? "" : " of " + chapters[2]);
  }
  accessible += storyHandleSpokenExtras(presentation);
  if (presentation && presentation.chapterNotSaved) accessible += ". This chapter isn’t saved yet";
  if (presentation && presentation.accessibleLabel) accessible = presentation.accessibleLabel;
  handle.setAttribute("aria-label", accessible);
  handle.setAttribute("data-trace-story-handle-state", presentation && presentation.kind ? presentation.kind : "unknown");
  if (presentation && presentation.status) {
    handle.setAttribute("data-trace-story-status", presentation.status);
  } else {
    handle.removeAttribute("data-trace-story-status");
  }

  if (presentation && presentation.spinner) {
    var spin = document.createElement("span");
    spin.setAttribute("aria-hidden", "true");
    spin.style.cssText = traceStoryHandleSpinnerCss();
    spin.appendChild(createTraceSpinnerSvg());
    handle.appendChild(spin);
  } else if (presentation && presentation.icon === "info") {
    var info = createTraceInfoSvg();
    info.style.cssText = "display:block;flex:0 0 auto;width:13px;height:13px;color:" + theme.accent;
    handle.appendChild(info);
  } else if (presentation && presentation.dot) {
    var dot = document.createElement("span");
    dot.setAttribute("aria-hidden", "true");
    dot.style.cssText = traceStoryHandleDotCss(theme, presentation.noStatusYet);
    handle.appendChild(dot);
  }

  var label = document.createElement("span");
  label.textContent = (presentation && presentation.label) || "";
  label.style.cssText = traceStoryHandleLabelCss(theme);
  handle.appendChild(label);

  if (presentation && presentation.progress) {
    var progress = document.createElement("span");
    progress.textContent = presentation.progress;
    progress.style.cssText = traceStoryHandleProgressCss();
    handle.appendChild(progress);
  }

  if (presentation && presentation.newChapters > 0) {
    var fresh = document.createElement("span");
    fresh.setAttribute("data-trace-inline-new-chapters", String(presentation.newChapters));
    fresh.textContent = "+" + presentation.newChapters + " new";
    fresh.style.cssText = "color:var(--trace-page-ink);font:600 calc(14px*min(var(--trace-page-scale,1),1.647))/1.3 " + TRACE_UI.font + ";font-variant-numeric:tabular-nums";
    handle.appendChild(fresh);
  }

  if (presentation && presentation.workMark) {
    var mark = document.createElement("span");
    mark.setAttribute("data-trace-inline-work-mark", presentation.workMark.kind);
    mark.textContent = presentation.workMark.kind === "hiatus" ? "Hiatus" : "Abandoned";
    mark.style.cssText = "padding-left:7px;border-left:1px solid var(--trace-page-rule);color:var(--trace-page-secondary);font:600 calc(12px*min(var(--trace-page-scale,1),1.647))/1.2 " + TRACE_UI.font;
    handle.appendChild(mark);
    var challengeText = storyWorkMarkChallengeText(presentation);
    if (challengeText) {
      var challenge = document.createElement("span");
      challenge.setAttribute("data-trace-inline-work-mark-challenge", "1");
      challenge.textContent = challengeText;
      challenge.style.cssText = "color:var(--trace-page-ink);font:600 calc(12px*min(var(--trace-page-scale,1),1.647))/1.2 " + TRACE_UI.font;
      handle.appendChild(challenge);
    }
  }

  var kind = presentation && presentation.kind;
  if (["status", "saved", "opened", "hidden", "full", "error", "update-error", "waiting"].indexOf(kind) >= 0) {
    var chev = document.createElement("span");
    chev.setAttribute("aria-hidden", "true");
    chev.style.cssText = traceStoryHandleChevronCss();
    chev.appendChild(createTraceChevronSvg());
    handle.appendChild(chev);
  }
  ensureTracePageFocusStyles();
}

function ensureTracePageFocusStyles() {
  if (document.querySelector("style[data-trace-page-focus-styles]")) return;
  var style = document.createElement("style");
  style.setAttribute("data-trace-page-focus-styles", "1");
  style.textContent =
    "[data-trace-story-handle]:focus-visible,[data-trace-quick-add]:focus-visible," +
    "[data-trace-capacity-notice] :focus-visible,[data-trace-finish-qualify] :focus-visible," +
    "[data-trace-finish-recovery] :focus-visible,[data-trace-finish-done] :focus-visible," +
    "[data-trace-finish-toast] :focus-visible{" +
      "outline:3px solid var(--trace-page-teal)!important;outline-offset:2px!important}";
  (document.head || document.documentElement).appendChild(style);
}

function autoTrackHandleDisabled(entry) {
  if (!entry) return false;
  return entry.__traceAutoTrackPending === true;
}

function ensureStorySheetModalStyles() {
  if (document.querySelector("style[data-trace-story-modal-styles]")) return;
  var style = document.createElement("style");
  style.setAttribute("data-trace-story-modal-styles", "1");
  style.textContent =
    "[" + TRACE_STORY_SHEET_ATTR + "] :focus-visible{" +
      "outline:3px solid var(--trace-page-teal)!important;outline-offset:2px!important}" +
    "[" + TRACE_STORY_SHEET_ATTR + "] [tabindex='-1']:focus," +
    "[" + TRACE_STORY_SHEET_ATTR + "] [tabindex='-1']:focus-visible{outline:none!important}" +
    "@media (max-width:640px),(pointer:coarse){" +
      "[" + TRACE_STORY_SHEET_CLOSE_ATTR + "]{min-width:44px!important;min-height:44px!important}}" +
    "@media (prefers-reduced-motion:reduce){" +
      "[" + TRACE_STORY_SHEET_ATTR + "] *{" +
        "animation-duration:0.001ms!important;animation-iteration-count:1!important;" +
        "transition-duration:0.001ms!important;scroll-behavior:auto!important}}";
  (document.head || document.documentElement).appendChild(style);
}

function ensureStorySheetLiveRegion() {
  if (!document.body) return null;
  var live = document.querySelector("[data-trace-page-live-region]");
  if (!live) {
    live = document.createElement("div");
    live.setAttribute("data-trace-page-live-region", "1");
    live.setAttribute("role", "status");
    live.setAttribute("aria-live", "polite");
    live.setAttribute("aria-atomic", "true");
    live.style.cssText = "position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap";
  }
  live.setAttribute("data-trace-story-live-region", "1");
  if (live.parentElement !== document.body || live !== document.body.lastElementChild) document.body.appendChild(live);
  return live;
}

if (document.body) ensureStorySheetLiveRegion();
else document.addEventListener("DOMContentLoaded", ensureStorySheetLiveRegion, { once: true });

function announceStorySheet(message) {
  var live = ensureStorySheetLiveRegion();
  if (!live) return;
  if (storySheetLiveAnnouncementTimer !== null) {
    clearTimeout(storySheetLiveAnnouncementTimer);
  }
  live.textContent = "";
  storySheetLiveAnnouncementTimer = setTimeout(function () {
    storySheetLiveAnnouncementTimer = null;
    live.textContent = message || "";
  }, 0);
}

function storySheetPrefersReducedMotion() {
  try {
    return !!window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch (_) {
    return false;
  }
}

function storySheetFocusable(sheet) {
  if (!sheet) return [];
  return Array.prototype.slice.call(
    sheet.querySelectorAll(
      "button:not([disabled]),a[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex='-1'])",
    ),
  ).filter(function (element) {
    return element.getAttribute("aria-hidden") !== "true";
  });
}

// The sheet opens with focus on its title, so VoiceOver starts at the
// story's name and the selected status chip never shows a focus ring over
// its selection ring. Tab goes on from there to the controls. When the
// sheet redraws while a status chip had focus (a status was just chosen),
// focus stays with the chosen status.
function focusStorySheet(sheet, redraw) {
  if (!sheet || !sheet.isConnected || sheet.getAttribute("data-trace-open") !== "1") return;
  // Two redraws in a row each ask for focus; once one has put it back in
  // the sheet, the next leaves it there.
  var active = document.activeElement;
  if (redraw === true && active && active !== sheet && sheet.contains(active)) return;
  var chosen = redraw === true && sheet.__traceStatusHadFocus === true
    ? sheet.querySelector("[data-trace-status-selected='1']")
    : null;
  // While the chosen status saves, its chip is disabled and can't take
  // focus, so the flag stays for the redraw after the save.
  sheet.__traceStatusHadFocus = !!(chosen && chosen.disabled);
  var target =
    (chosen && !chosen.disabled ? chosen : null) ||
    sheet.querySelector("#trace-story-sheet-title[tabindex='-1']") ||
    sheet.querySelector("[" + TRACE_STORY_SHEET_CLOSE_ATTR + "]") ||
    storySheetFocusable(sheet)[0] ||
    sheet;
  if (target === sheet && !sheet.hasAttribute("tabindex")) sheet.setAttribute("tabindex", "-1");
  try {
    target.focus({ preventScroll: true });
  } catch (_) {
    try { target.focus(); } catch (_) {}
  }
}

function setStoryHandleDialogTrigger(handle, sheet, enabled) {
  if (!handle) return;
  if (!enabled) {
    handle.removeAttribute("aria-haspopup");
    handle.removeAttribute("aria-controls");
    handle.removeAttribute("aria-expanded");
    return;
  }
  handle.setAttribute("aria-haspopup", "dialog");
  handle.setAttribute("aria-controls", (sheet && sheet.id) || TRACE_STORY_SHEET_ID);
  handle.setAttribute(
    "aria-expanded",
    sheet && sheet.getAttribute("data-trace-open") === "1" ? "true" : "false",
  );
}

function storySheetOutsideClick(event) {
  var sheet = document.querySelector("[" + TRACE_STORY_SHEET_ATTR + "]");
  if (!sheet || sheet.getAttribute("data-trace-open") !== "1") return;
  var target = event && event.target;
  if (
    sheet.contains(target) ||
    (target && target.closest && target.closest("[" + TRACE_STORY_HANDLE_ATTR + "]"))
  ) {
    return;
  }
  if (event && event.cancelable) event.preventDefault();
  if (event && event.stopPropagation) event.stopPropagation();
  requestStorySheetClose(sheet);
}

function storySheetKeydown(event) {
  var sheet = document.querySelector("[" + TRACE_STORY_SHEET_ATTR + "]");
  if (!sheet || sheet.getAttribute("data-trace-open") !== "1" || !event) return;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    requestStorySheetClose(sheet);
    return;
  }
  if (event.key !== "Tab") return;
  var focusable = storySheetFocusable(sheet);
  if (!focusable.length) {
    event.preventDefault();
    focusStorySheet(sheet);
    return;
  }
  var first = focusable[0];
  var last = focusable[focusable.length - 1];
  // The title is focused on open but isn't in the Tab order, so Shift-Tab
  // from it wraps to the last control too.
  if (event.shiftKey && focusable.indexOf(document.activeElement) <= 0) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

function scheduleStorySheetPosition() {
  if (storySheetViewportFrame !== null) return;
  var schedule = window.requestAnimationFrame || function (callback) {
    return setTimeout(callback, 0);
  };
  storySheetViewportFrame = schedule(function () {
    storySheetViewportFrame = null;
    var sheet = document.querySelector("[" + TRACE_STORY_SHEET_ATTR + "]");
    if (!sheet || sheet.getAttribute("data-trace-open") !== "1") return;
    if (sheet.getAttribute("data-trace-story-sheet-placement") !== "popover") return;
    positionDesktopStorySheet(
      sheet,
      document.querySelector("[" + TRACE_STORY_HANDLE_ATTR + "]"),
    );
  });
}

function storySheetAnchorScroll() {
  var sheet = document.querySelector("[" + TRACE_STORY_SHEET_ATTR + "]");
  if (!sheet || sheet.getAttribute("data-trace-open") !== "1") return;
  if (sheet.getAttribute("data-trace-story-sheet-placement") !== "popover") return;
  var handle = document.querySelector("[" + TRACE_STORY_HANDLE_ATTR + "]");
  if (!handle || !handle.getBoundingClientRect) return;
  var rect = handle.getBoundingClientRect();
  var height = window.innerHeight || document.documentElement.clientHeight || 0;
  if (rect.bottom <= 0 || (height > 0 && rect.top >= height)) requestStorySheetClose(sheet);
}

function addStorySheetModalListeners() {
  document.addEventListener("click", storySheetOutsideClick, true);
  document.addEventListener("keydown", storySheetKeydown, true);
  window.addEventListener("resize", scheduleStorySheetPosition);
  window.addEventListener("scroll", storySheetAnchorScroll, { passive: true });
  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", scheduleStorySheetPosition);
  }
}

function removeStorySheetModalListeners() {
  document.removeEventListener("click", storySheetOutsideClick, true);
  document.removeEventListener("keydown", storySheetKeydown, true);
  window.removeEventListener("resize", scheduleStorySheetPosition);
  window.removeEventListener("scroll", storySheetAnchorScroll, { passive: true });
  if (window.visualViewport) {
    window.visualViewport.removeEventListener("resize", scheduleStorySheetPosition);
  }
}

function applySheetVisibility(sheet, open, options) {
  if (!sheet) return;
  var wasOpen = sheet.getAttribute("data-trace-open") === "1";
  var handle = document.querySelector("[" + TRACE_STORY_HANDLE_ATTR + "]");
  var bottomPlacement = sheet.getAttribute("data-trace-story-sheet-placement") === "bottom";
  if (open) {
    var bottomSheet = bottomPlacement;
    sheet.style.display = "block";
    sheet.style.pointerEvents = "";
    if (bottomSheet) {
      presentTraceSheetFrame(sheet, "story", { animate: !wasOpen, zIndex: 2147483646 });
    } else {
      dismissTraceSheetFrame(sheet, "story");
    }
    sheet.setAttribute("aria-hidden", "false");
    sheet.setAttribute("aria-modal", bottomSheet ? "true" : "false");
    sheet.setAttribute("data-trace-open", "1");
    setStoryHandleDialogTrigger(handle, sheet, true);
    if (!wasOpen) {
      storySheetOpener = handle || document.activeElement;
      if (bottomSheet) lockStoryBottomSheetPageScroll();
      addStorySheetModalListeners();
    }
    if (sheet.getAttribute("data-trace-story-sheet-placement") === "popover") {
      positionDesktopStorySheet(
        sheet,
        document.querySelector("[" + TRACE_STORY_HANDLE_ATTR + "]"),
      );
    }
    if (!wasOpen || !sheet.contains(document.activeElement)) {
      setTimeout(function () { focusStorySheet(sheet, wasOpen); }, 0);
    }
    return;
  }
  if (wasOpen && bottomPlacement && options && options.animate === true && sheet.isConnected) {
    // The sheet slides away (from the finger, after a drag) while it is
    // already closed for everything else, then leaves the page.
    sheet.style.pointerEvents = "none";
    dismissTraceSheetFrame(sheet, "story", {
      animate: true,
      fromOffset: options.fromOffset,
      done: function () {
        if (sheet.getAttribute("data-trace-open") !== "1") {
          sheet.style.display = "none";
          sheet.style.pointerEvents = "";
        }
      },
    });
  } else {
    dismissTraceSheetFrame(sheet, "story");
    sheet.style.display = "none";
  }
  sheet.setAttribute("aria-hidden", "true");
  sheet.setAttribute("aria-modal", "false");
  sheet.setAttribute("data-trace-open", "0");
  if (handle) handle.setAttribute("aria-expanded", "false");
  if (!wasOpen) return;
  removeStorySheetModalListeners();
  unlockStoryBottomSheetPageScroll();
  var opener = storySheetOpener;
  storySheetOpener = null;
  if (opener && opener.isConnected && typeof opener.focus === "function") {
    try {
      opener.focus({ preventScroll: true });
    } catch (_) {
      try { opener.focus(); } catch (_) {}
    }
  }
}

function requestStorySheetClose(sheet, options) {
  if (sheet && sheet.getAttribute("data-trace-modal-pending") === "1") {
    announceStorySheet("Saving is still in progress.");
    return false;
  }
  applySheetVisibility(sheet, false, {
    animate: true,
    fromOffset: options && options.fromOffset,
  });
  return true;
}

function toggleStorySheet(sheet) {
  if (!sheet) return;
  if (sheet.getAttribute("data-trace-open") === "1") {
    requestStorySheetClose(sheet);
  } else {
    applySheetVisibility(sheet, true);
  }
}

function setStorySheetControlPending(control, pending, announcement) {
  var sheet = control && control.closest
    ? control.closest("[" + TRACE_STORY_SHEET_ATTR + "]")
    : null;
  if (!sheet || !sheet.isConnected) {
    sheet = document.querySelector("[" + TRACE_STORY_SHEET_ATTR + "][data-trace-open='1']");
  }
  if (sheet) {
    if (pending) {
      sheet.setAttribute("data-trace-modal-pending", "1");
      sheet.setAttribute("aria-busy", "true");
    } else {
      sheet.removeAttribute("data-trace-modal-pending");
      sheet.removeAttribute("aria-busy");
    }
  }
  if (announcement) announceStorySheet(announcement);
}

function storySheetMutationBlocked(control) {
  var sheet = control && control.closest
    ? control.closest("[" + TRACE_STORY_SHEET_ATTR + "]")
    : null;
  if (!sheet || sheet.getAttribute("data-trace-modal-pending") !== "1") return false;
  announceStorySheet("Saving is still in progress.");
  return true;
}

var storyBottomSheetScrollLock = null;

function lockStoryBottomSheetPageScroll() {
  if (storyBottomSheetScrollLock) return;
  var html = document.documentElement;
  var body = document.body;
  storyBottomSheetScrollLock = {
    scrollX: window.scrollX || 0,
    scrollY: window.scrollY || 0,
    htmlOverflow: html ? html.style.overflow : "",
    htmlOverscroll: html ? html.style.overscrollBehavior : "",
    bodyOverflow: body ? body.style.overflow : "",
    bodyOverscroll: body ? body.style.overscrollBehavior : "",
    bodyPosition: body ? body.style.position : "",
    bodyTop: body ? body.style.top : "",
    bodyLeft: body ? body.style.left : "",
    bodyRight: body ? body.style.right : "",
    bodyWidth: body ? body.style.width : "",
    bodyPaddingRight: body ? body.style.paddingRight : "",
    bodyHadInert: body ? body.hasAttribute("inert") : false,
  };
  if (html) {
    html.style.overflow = "hidden";
    html.style.overscrollBehavior = "none";
  }
  if (body) {
    body.style.overflow = "hidden";
    body.style.overscrollBehavior = "none";
    body.style.position = "fixed";
    body.style.top = -storyBottomSheetScrollLock.scrollY + "px";
    body.style.left = -storyBottomSheetScrollLock.scrollX + "px";
    body.style.right = "0";
    body.style.width = "100%";
    var innerWidth = window.innerWidth || 0;
    var layoutWidth = document.documentElement.clientWidth || innerWidth;
    var scrollbarWidth = Math.max(0, innerWidth - layoutWidth);
    if (scrollbarWidth > 0 && typeof window.getComputedStyle === "function") {
      var currentPadding = parseFloat(window.getComputedStyle(body).paddingRight) || 0;
      body.style.paddingRight = currentPadding + scrollbarWidth + "px";
    }
    body.setAttribute("inert", "");
    try { body.inert = true; } catch (_) {}
  }
}

function unlockStoryBottomSheetPageScroll() {
  if (!storyBottomSheetScrollLock) return;
  var lock = storyBottomSheetScrollLock;
  var html = document.documentElement;
  var body = document.body;
  if (html) {
    html.style.overflow = lock.htmlOverflow;
    html.style.overscrollBehavior = lock.htmlOverscroll;
  }
  if (body) {
    body.style.overflow = lock.bodyOverflow;
    body.style.overscrollBehavior = lock.bodyOverscroll;
    body.style.position = lock.bodyPosition;
    body.style.top = lock.bodyTop;
    body.style.left = lock.bodyLeft;
    body.style.right = lock.bodyRight;
    body.style.width = lock.bodyWidth;
    body.style.paddingRight = lock.bodyPaddingRight;
    if (!lock.bodyHadInert) {
      body.removeAttribute("inert");
      try { body.inert = false; } catch (_) {}
    }
  }
  storyBottomSheetScrollLock = null;
  if (
    typeof window.scrollTo === "function" &&
    ((window.scrollX || 0) !== lock.scrollX || (window.scrollY || 0) !== lock.scrollY)
  ) {
    try { window.scrollTo(lock.scrollX, lock.scrollY); } catch (_) {}
  }
}

// One sheet frame for Trace's page sheets on a phone: the story sheet here
// and the list action sheet in library-overlay.js (which reaches it through
// globalThis.__traceSheetFrame). It matches the saved-filters sheet: full
// width up to 430 px, 20 pt top corners, the 32% page scrim (a tap on it
// closes the sheet), a 340 ms slide on the iOS sheet curve with the scrim
// fading alongside, and a 150 ms fade under Reduce Motion.
var TRACE_SHEET_MOTION_ATTR = "data-trace-sheet-motion";
var TRACE_SHEET_SCRIM_ATTR = "data-trace-sheet-scrim";
var TRACE_SHEET_MOTION_MS = 340;
var TRACE_SHEET_REDUCED_MOTION_MS = 150;
var TRACE_SHEET_CURVE = "cubic-bezier(.32,.72,0,1)";

function traceSheetMotionMs() {
  return storySheetPrefersReducedMotion() ? TRACE_SHEET_REDUCED_MOTION_MS : TRACE_SHEET_MOTION_MS;
}

function ensureTraceSheetFrameStyles() {
  if (document.querySelector("style[data-trace-sheet-frame-styles]")) return;
  var style = document.createElement("style");
  style.setAttribute("data-trace-sheet-frame-styles", "1");
  var motion = "[" + TRACE_SHEET_MOTION_ATTR + "='in']";
  var motionOut = "[" + TRACE_SHEET_MOTION_ATTR + "='out']";
  var scrim = "[" + TRACE_SHEET_SCRIM_ATTR + "]";
  style.textContent =
    "@keyframes trace-sheet-in{from{transform:translateY(100%)}to{transform:translateY(0)}}" +
    "@keyframes trace-sheet-out{from{transform:translateY(var(--trace-sheet-drag,0px))}to{transform:translateY(100%)}}" +
    "@keyframes trace-sheet-fade-in{from{opacity:0}to{opacity:1}}" +
    "@keyframes trace-sheet-fade-out{from{opacity:1}to{opacity:0}}" +
    motion + "{animation:trace-sheet-in " + TRACE_SHEET_MOTION_MS + "ms " + TRACE_SHEET_CURVE + " both}" +
    motionOut + "{animation:trace-sheet-out " + TRACE_SHEET_MOTION_MS + "ms " + TRACE_SHEET_CURVE + " both}" +
    scrim + motion + "{animation:trace-sheet-fade-in " + TRACE_SHEET_MOTION_MS + "ms " + TRACE_SHEET_CURVE + " both}" +
    scrim + motionOut + "{animation:trace-sheet-fade-out " + TRACE_SHEET_MOTION_MS + "ms " + TRACE_SHEET_CURVE + " both}" +
    "@media (prefers-reduced-motion:reduce){" +
      motion + "," + scrim + motion + "{animation:trace-sheet-fade-in " + TRACE_SHEET_REDUCED_MOTION_MS + "ms ease both!important}" +
      motionOut + "," + scrim + motionOut + "{animation:trace-sheet-fade-out " + TRACE_SHEET_REDUCED_MOTION_MS + "ms ease both!important}}";
  (document.head || document.documentElement).appendChild(style);
}

// The scrim sits right under its sheet: the page shows through at 32%
// (50% on a dark page), and a tap on it reaches the sheet's outside-click
// handler, which closes the sheet.
function traceSheetScrim(owner, zIndex) {
  var scrim = document.querySelector("[" + TRACE_SHEET_SCRIM_ATTR + "='" + owner + "']");
  if (!scrim) {
    scrim = document.createElement("div");
    scrim.setAttribute(TRACE_SHEET_SCRIM_ATTR, owner);
    scrim.setAttribute("aria-hidden", "true");
  }
  scrim.style.cssText = [
    "position:fixed",
    "inset:0",
    "z-index:" + zIndex,
    "margin:0",
    "padding:0",
    "border:0",
    "background:var(--trace-page-scrim,rgba(13,20,26,0.32))",
    "-webkit-tap-highlight-color:transparent",
  ].join(";");
  if (scrim.parentElement !== document.documentElement) document.documentElement.appendChild(scrim);
  return scrim;
}

function removeTraceSheetScrim(owner) {
  var scrim = document.querySelector("[" + TRACE_SHEET_SCRIM_ATTR + "='" + owner + "']");
  if (scrim) scrim.remove();
}

function clearTraceSheetMotion(element) {
  if (!element) return;
  if (element.__traceSheetMotionTimer) {
    clearTimeout(element.__traceSheetMotionTimer);
    element.__traceSheetMotionTimer = null;
  }
  element.removeAttribute(TRACE_SHEET_MOTION_ATTR);
}

// Shows the scrim and, when the sheet was closed before, slides it up.
function presentTraceSheetFrame(surface, owner, options) {
  if (!surface) return;
  ensureTraceSheetFrameStyles();
  var zIndex = (options && options.zIndex) || 2147483646;
  var scrim = traceSheetScrim(owner, zIndex - 1);
  if (!options || options.animate !== true) return;
  var ms = traceSheetMotionMs();
  // Reopened while a drag-close was still sliding away: start clean.
  surface.style.removeProperty("--trace-sheet-drag");
  surface.style.transform = "";
  surface.style.transition = "";
  [surface, scrim].forEach(function (element) {
    clearTraceSheetMotion(element);
    element.setAttribute(TRACE_SHEET_MOTION_ATTR, "in");
    // The finished animation holds its end frame, which would override a
    // drag's inline transform, so it comes off as soon as it ends.
    element.__traceSheetMotionTimer = setTimeout(function () {
      element.__traceSheetMotionTimer = null;
      if (element.getAttribute(TRACE_SHEET_MOTION_ATTR) === "in") {
        element.removeAttribute(TRACE_SHEET_MOTION_ATTR);
      }
    }, ms + 40);
  });
}

// Slides the sheet down (from where a drag let go, when it did) while the
// scrim fades, then calls done. Without animate, it is immediate.
function dismissTraceSheetFrame(surface, owner, options) {
  var done = options && typeof options.done === "function" ? options.done : null;
  var scrim = document.querySelector("[" + TRACE_SHEET_SCRIM_ATTR + "='" + owner + "']");
  if (!surface || !options || options.animate !== true) {
    clearTraceSheetMotion(surface);
    removeTraceSheetScrim(owner);
    if (done) done();
    return;
  }
  ensureTraceSheetFrameStyles();
  var ms = traceSheetMotionMs();
  var from = options && Number.isFinite(options.fromOffset) ? Math.max(0, options.fromOffset) : 0;
  surface.style.setProperty("--trace-sheet-drag", from + "px");
  [surface, scrim].forEach(function (element) {
    if (!element) return;
    clearTraceSheetMotion(element);
    element.setAttribute(TRACE_SHEET_MOTION_ATTR, "out");
  });
  // A sheet reopened mid-fade gets a fresh scrim; this one goes on its
  // own timer whatever happens to the sheet.
  if (scrim) {
    scrim.setAttribute(TRACE_SHEET_SCRIM_ATTR, owner + "-closing");
    scrim.__traceSheetMotionTimer = setTimeout(function () { scrim.remove(); }, ms);
  }
  surface.__traceSheetMotionTimer = setTimeout(function () {
    surface.__traceSheetMotionTimer = null;
    if (surface.getAttribute(TRACE_SHEET_MOTION_ATTR) === "out") {
      surface.removeAttribute(TRACE_SHEET_MOTION_ATTR);
      surface.style.removeProperty("--trace-sheet-drag");
      surface.style.transform = "";
      surface.style.transition = "";
    }
    if (done) done();
  }, ms);
}

globalThis.__traceSheetFrame = {
  present: presentTraceSheetFrame,
  dismiss: dismissTraceSheetFrame,
  removeScrim: removeTraceSheetScrim,
};

function createStoryBottomSheetGrabber() {
  var zone = document.createElement("div");
  zone.className = "grab";
  zone.setAttribute("data-trace-bottom-sheet-grabber", "1");
  zone.setAttribute("aria-hidden", "true");
  zone.style.cssText = [
    "display:flex",
    "align-items:center",
    "justify-content:center",
    "height:28px",
    "margin:0",
    "touch-action:none",
    "cursor:grab",
    "user-select:none",
  ].join(";");
  var bar = document.createElement("span");
  bar.style.cssText = "display:block;width:38px;height:4px;border-radius:999px;background:var(--trace-page-tertiary)";
  zone.appendChild(bar);
  return zone;
}

function bindStoryBottomSheetDragClose(sheet, handle) {
  if (!sheet || !handle) return;
  var startY = 0;
  var dragging = false;
  var restingTransform = "";
  function pointerY(e) {
    if (e && e.touches && e.touches.length) return e.touches[0].clientY;
    if (e && e.changedTouches && e.changedTouches.length) return e.changedTouches[0].clientY;
    return e && typeof e.clientY === "number" ? e.clientY : 0;
  }
  function resetDrag() {
    dragging = false;
    sheet.style.transition = "";
    sheet.style.transform = restingTransform;
  }
  function start(e) {
    dragging = true;
    startY = pointerY(e);
    if (e && e.cancelable) e.preventDefault();
    if (e && e.stopPropagation) e.stopPropagation();
    clearTraceSheetMotion(sheet);
    sheet.style.transition = "none";
    if (handle.setPointerCapture && e && e.pointerId != null) {
      try { handle.setPointerCapture(e.pointerId); } catch (_) {}
    }
  }
  function move(e) {
    if (!dragging) return;
    var delta = Math.max(0, pointerY(e) - startY);
    if (e && e.cancelable) e.preventDefault();
    if (e && e.stopPropagation) e.stopPropagation();
    sheet.style.transform = "translateY(" + delta + "px)";
  }
  function end(e) {
    if (!dragging) return;
    if (e && e.cancelable) e.preventDefault();
    if (e && e.stopPropagation) e.stopPropagation();
    var delta = Math.max(0, pointerY(e) - startY);
    // Past the threshold the sheet keeps going down from the finger.
    if (delta >= 56) {
      dragging = false;
      sheet.style.transition = "";
      if (requestStorySheetClose(sheet, { fromOffset: delta })) return;
    }
    if (storySheetPrefersReducedMotion()) {
      resetDrag();
    } else {
      sheet.style.transition = "transform 160ms ease";
      sheet.style.transform = "translateY(0)";
      window.setTimeout(resetDrag, 180);
    }
  }
  handle.style.cursor = "grab";
  handle.style.touchAction = "none";
  handle.addEventListener("pointerdown", start);
  handle.addEventListener("pointermove", move);
  handle.addEventListener("pointerup", end);
  handle.addEventListener("pointercancel", resetDrag);
  handle.addEventListener("touchstart", start, { passive: false });
  handle.addEventListener("touchmove", move, { passive: false });
  handle.addEventListener("touchend", end);
  handle.addEventListener("touchcancel", resetDrag);
}

function storySheetCss(mobile) {
  var base = [
    "z-index:2147483646",
    "box-sizing:border-box",
    "max-height:" + (mobile ? "calc(100dvh - 8px)" : "min(78vh,680px)"),
    "overflow:auto",
    "overscroll-behavior:contain",
    "padding:0",
    "border-radius:" + (mobile ? "20px 20px 0 0" : "20px"),
    "border:0",
    "background:var(--trace-page-surface)",
    "color:var(--trace-page-ink)",
    "box-shadow:" + TRACE_PAGE_SHEET_SHADOW,
    "font:500 calc(13px*var(--trace-page-scale,1))/1.4 " + TRACE_UI.font,
    "-webkit-font-smoothing:antialiased",
  ];
  if (mobile) {
    // The shared sheet frame: edge to edge on a phone, like the
    // saved-filters sheet, centred at 430 px on anything wider.
    return [
      "position:fixed",
      "left:0",
      "right:0",
      "bottom:0",
      "width:100%",
      "margin:0 auto",
      "max-width:430px",
      "padding-bottom:env(safe-area-inset-bottom,0px)",
    ].concat(base).join(";");
  }
  return [
    "position:absolute",
    "margin:0",
    "max-width:360px",
    "text-align:left",
  ].concat(base).join(";");
}

function storySheetViewportBounds() {
  var visual = window.visualViewport;
  var width = visual && Number.isFinite(visual.width)
    ? visual.width
    : window.innerWidth || document.documentElement.clientWidth || 430;
  var height = visual && Number.isFinite(visual.height)
    ? visual.height
    : window.innerHeight || document.documentElement.clientHeight || 640;
  return {
    left: visual && Number.isFinite(visual.offsetLeft) ? visual.offsetLeft : 0,
    top: visual && Number.isFinite(visual.offsetTop) ? visual.offsetTop : 0,
    width: Math.max(320, width),
    height: Math.max(240, height),
  };
}

function positionDesktopStorySheet(sheet, handle) {
  if (!sheet || !handle || !handle.getBoundingClientRect) return;
  var viewport = storySheetViewportBounds();
  var margin = 10;
  var gap = 8;
  var rect = handle.getBoundingClientRect();
  var panelWidth = Math.min(360, Math.max(280, viewport.width - margin * 2));
  sheet.style.width = panelWidth + "px";
  sheet.style.maxWidth = panelWidth + "px";
  sheet.style.maxHeight = Math.max(120, viewport.height - margin * 2) + "px";
  var surfaceRect = sheet.getBoundingClientRect();
  var measuredHeight = Math.min(
    Math.max(0, surfaceRect.height || sheet.scrollHeight || 0),
    viewport.height - margin * 2,
  );
  var viewportBottom = viewport.top + viewport.height;
  var belowTop = rect.bottom + gap;
  var belowSpace = viewportBottom - margin - belowTop;
  var aboveSpace = rect.top - gap - (viewport.top + margin);
  var side = measuredHeight > belowSpace && aboveSpace > belowSpace ? "above" : "below";
  var top = side === "above" ? rect.top - gap - measuredHeight : belowTop;
  top = Math.max(
    viewport.top + margin,
    Math.min(top, viewportBottom - margin - measuredHeight),
  );
  var left = rect.left + rect.width / 2 - panelWidth / 2;
  left = Math.max(
    viewport.left + margin,
    Math.min(left, viewport.left + viewport.width - panelWidth - margin),
  );

  sheet.style.left = Math.round(left + (window.scrollX || 0)) + "px";
  sheet.style.top = Math.round(top + (window.scrollY || 0)) + "px";
  sheet.style.right = "auto";
  sheet.style.bottom = "auto";
  sheet.setAttribute("data-trace-popover-side", side);
}

function placeStorySheet(sheet, wrap, handle) {
  if (!sheet) return;
  var mobile = isMobileStorySheet();
  var parent = document.documentElement;
  if (parent && sheet.parentElement !== parent) {
    parent.appendChild(sheet);
  }
  sheet.style.cssText = storySheetCss(mobile);
  sheet.style.display = sheet.getAttribute("data-trace-open") === "1" ? "block" : "none";
  if (!mobile) {
    removeTraceSheetScrim("story");
    positionDesktopStorySheet(sheet, handle);
  } else {
    sheet.removeAttribute("data-trace-popover-side");
  }
  sheet.setAttribute("data-trace-story-sheet-placement", mobile ? "bottom" : "popover");
}

function storySheetSourceLine() {
  return (isAO3() ? "AO3" : "FanFiction.net");
}

function storySheetCurrentItem() {
  try {
    var collected = collect();
    return collected && collected.items && collected.items[0] ? collected.items[0] : null;
  } catch (_) {
    return null;
  }
}

function storySheetBylineText(item) {
  var author = item && item.a ? String(item.a).replace(/^by\s+/i, "") : "";
  return author ? author + " · " + storySheetSourceLine() : storySheetSourceLine();
}

function storySheetCloseButton() {
  var close = document.createElement("button");
  close.className = "x-close";
  close.type = "button";
  close.style.cssText = "display:inline-flex;align-items:center;justify-content:center;width:44px;height:44px;margin:-7px -7px 0 0;padding:0;border:0;border-radius:22px;background:transparent;color:var(--trace-page-secondary);cursor:pointer";
  var disc = document.createElement("span");
  disc.setAttribute("aria-hidden", "true");
  disc.style.cssText = "display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;border-radius:15px;background:var(--trace-page-raised)";
  var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 12 12");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.7");
  svg.setAttribute("stroke-linecap", "round");
  svg.style.cssText = "display:block;width:10px;height:10px";
  var path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "M1.5 1.5l9 9M10.5 1.5l-9 9");
  svg.appendChild(path);
  disc.appendChild(svg);
  close.appendChild(disc);
  return close;
}

// The story sheet uses three sizes (before Dynamic Type scales them): 17
// semibold for the title, 15 for anything read or tapped, 13 for labels
// and captions.
function storySheetLabelCss() {
  return "font:600 calc(13px*var(--trace-page-scale,1))/1.3 -apple-system,system-ui,'Segoe UI',sans-serif;color:var(--trace-page-secondary)";
}

function storySheetTextActionCss(color) {
  return [
    "display:inline-flex",
    "align-items:center",
    "justify-content:center",
    "gap:6px",
    "box-sizing:border-box",
    "min-height:44px",
    "padding:0 8px",
    "border-radius:8px",
    "border:0",
    "background:transparent",
    "color:" + (color || "var(--trace-page-teal)"),
    "font:500 calc(14px*var(--trace-page-scale,1))/1.2 " + TRACE_UI.font,
    "text-decoration:none",
    "white-space:nowrap",
    "cursor:pointer",
  ].join(";");
}

// Sheet actions read at 15; the page's own "+ Add to Trace" keeps its 14.
function storySheetPrimaryButtonCss() {
  return storySheetTextActionCss("var(--trace-page-teal)") + ";font-size:calc(15px*var(--trace-page-scale,1))";
}

function storySheetGhostButtonCss() {
  return storySheetTextActionCss("var(--trace-page-secondary)") + ";font-size:calc(15px*var(--trace-page-scale,1))";
}

function storySheetIconButtonCss() {
  return [
    storySheetGhostButtonCss(),
    "flex:0 0 auto",
    "width:44px",
    "padding:12px 0",
  ].join(";");
}

function storyStatusAccent(status) {
  return traceStatusToken(status).accent;
}

function storySheetSvgIcon(kind) {
  var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.6");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.style.cssText = "display:block;width:16px;height:16px";
  var path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  if (kind === "tag") {
    path.setAttribute("d", "M2.5 3.5v4.2c0 .4.2.8.5 1.1l4.8 4.8a1.4 1.4 0 0 0 2 0l3.8-3.8a1.4 1.4 0 0 0 0-2L8.8 3a1.6 1.6 0 0 0-1.1-.5H3.5a1 1 0 0 0-1 1Z");
    svg.appendChild(path);
    var dot = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    dot.setAttribute("cx", "5.7");
    dot.setAttribute("cy", "5.7");
    dot.setAttribute("r", "0.8");
    svg.appendChild(dot);
    return svg;
  }
  if (kind === "eyeoff") {
    path.setAttribute("d", "M2 2l12 12M6.4 6.4A2.3 2.3 0 0 0 9.6 9.6M4.8 4.3C3.5 5 2.5 6.2 1.8 8c1.2 3 3.3 4.5 6.2 4.5 1.1 0 2.1-.2 2.9-.7M8 3.5c2.9 0 5 1.5 6.2 4.5-.3.8-.8 1.5-1.3 2.1");
    svg.appendChild(path);
    return svg;
  }
  if (kind === "open") {
    path.setAttribute("d", "M6 4h6v6M12 4 5 11M3.5 6.5v6h6");
    svg.appendChild(path);
    return svg;
  }
  path.setAttribute("d", "M4 2.5h5.5L12 5v8.5H4zM6 7h4M6 10h4");
  svg.appendChild(path);
  return svg;
}

function storySheetNoteText(text) {
  var note = document.createElement("span");
  note.className = "note";
  note.textContent = text;
  note.style.cssText = "display:block;flex:1;min-width:0;text-align:left;padding-left:10px;box-shadow:inset 2px 0 0 var(--trace-page-authored);font:400 calc(15px*var(--trace-page-scale,1))/1.4 " + TRACE_UI.font + ";color:var(--trace-page-ink);overflow-wrap:anywhere";
  return note;
}

function storySheetTagPill(text, collectionTone) {
  var tag = document.createElement("span");
  tag.className = collectionTone ? "x-utag coll" : "x-utag";
  if (text && String(text).length > 24) tag.title = text;
  // One line per tag: a long tag ends in an ellipsis instead of taking two.
  tag.style.cssText = [
    "display:inline-block",
    "box-sizing:border-box",
    "flex:0 1 auto",
    "min-width:0",
    "max-width:100%",
    "padding:2px 0",
    "border:0",
    "font:500 calc(15px*var(--trace-page-scale,1))/1.25 " + TRACE_UI.font,
    "white-space:nowrap",
    "overflow:hidden",
    "text-overflow:ellipsis",
    "background:transparent",
    "color:var(--trace-page-ink)",
  ].join(";");
  var mark = document.createElement("span");
  mark.setAttribute("aria-hidden", "true");
  mark.textContent = "#";
  mark.style.cssText = "font-weight:600;color:var(--trace-page-authored)";
  tag.appendChild(mark);
  tag.appendChild(document.createTextNode(text));
  return tag;
}

function storySheetTagMore(text) {
  var more = document.createElement("span");
  more.className = "x-utag-more";
  more.textContent = text;
  more.style.cssText = "display:inline-block;flex:0 0 auto;padding:2px 0;font:500 calc(15px*var(--trace-page-scale,1))/1.25 " + TRACE_UI.font + ";color:var(--trace-page-secondary)";
  return more;
}

function traceRecordWell() {
  var well = document.createElement("div");
  well.className = "x-meta";
  well.setAttribute("data-trace-record-well", "1");
  well.setAttribute("role", "group");
  well.setAttribute("aria-label", "Your record, only you can see it");
  well.style.cssText = "display:flex;flex-direction:column;gap:8px;padding:12px 14px;border-radius:14px;background:var(--trace-page-record-well);box-shadow:inset 0 0 0 1px var(--trace-page-record-well-edge)";
  var head = document.createElement("div");
  head.style.cssText = "display:flex;align-items:center;gap:5px;font:500 calc(13px*var(--trace-page-scale,1))/1.3 " + TRACE_UI.font + ";color:var(--trace-page-private-record)";
  head.appendChild(traceLockSvg());
  var label = document.createElement("span");
  label.textContent = "Your record";
  var only = document.createElement("span");
  only.textContent = "Only you";
  only.style.cssText = "margin-left:auto;font-weight:400";
  head.appendChild(label);
  head.appendChild(only);
  well.appendChild(head);
  return well;
}

function traceStatedRating(rating) {
  var line = document.createElement("div");
  line.setAttribute("data-trace-rating-stated", String(rating));
  line.style.cssText = "display:flex;align-items:center;gap:6px;font:500 calc(15px*var(--trace-page-scale,1))/1.3 " + TRACE_UI.font + ";color:var(--trace-page-ink)";
  var star = document.createElement("span");
  star.setAttribute("aria-hidden", "true");
  star.style.cssText = "color:var(--trace-page-authored)";
  var svg = traceStarSvg(true);
  svg.style.width = "14px";
  svg.style.height = "14px";
  star.appendChild(svg);
  line.appendChild(star);
  line.appendChild(document.createTextNode("Rated " + rating + " of 5"));
  return line;
}

function visiblePrivateTags(context) {
  if (!context || !context.tags || !context.tags.length) return [];
  return context.tags.slice(0, PRIVATE_TAG_DISPLAY_LIMIT);
}

function sheetRowEl(label, value, emphasis) {
  var row = document.createElement("div");
  row.setAttribute("data-trace-story-sheet-row", label);
  row.style.cssText = [
    "display:flex",
    "align-items:center",
    "justify-content:space-between",
    "gap:12px",
    "box-sizing:border-box",
    "min-height:32px",
    "padding:8px 0",
    "border-top:1px solid rgba(28,39,34,0.10)",
    "background:transparent",
  ].join(";");
  var labelEl = document.createElement("span");
  labelEl.textContent = label;
  labelEl.style.cssText = storySheetLabelCss();
  var valueEl = document.createElement("span");
  valueEl.textContent = value;
  valueEl.style.cssText = "font:600 calc(12.5px*var(--trace-page-scale,1))/1.3 " + TRACE_UI.font + ";color:" + (emphasis ? "var(--trace-page-warning)" : "var(--trace-page-ink)") + ";text-align:right";
  row.appendChild(labelEl);
  row.appendChild(valueEl);
  return row;
}

function readerStatusChoiceLabel(status) {
  return quickAddStatusLabel(status);
}

function readerStatusChoiceErrorCopy(error) {
  if (error === "auth_expired" || error === "not_authenticated") {
    return "Reconnect Trace, then try again.";
  }
  if (error === "rate_limited") return "Trace is busy. Try again in a moment.";
  if (error === "free_limit_reached") return "Your Library is full. See Trace Unlimited for no limit.";
  if (error === "finish_qualification_disabled") {
    return "Trace can’t mark stories finished from here right now. Open Trace to change the status.";
  }
  if (error === "already_finished") return "This story is already Finished. Open Trace to change its finish date.";
  if (error === "already_dropped") return "This story is already Dropped. Your answer wasn’t saved.";
  if (error === "finished_elsewhere") return "This story is Finished now. Pick a status again to change it.";
  if (error === "future_year") return "That year hasn’t started yet. Check your device’s date, then try again.";
  return "Couldn’t update. Try again.";
}

function readerStatusAlreadySet(error) {
  if (error === "already_finished" || error === "finished_elsewhere") return "FINISHED";
  return error === "already_dropped" ? "DROPPED" : null;
}

function readerStatusProgressPatch(entry, nextStatus) {
  // Picking Reading for a story with no status yet doesn't say which chapter.
  if (storyHasNoStatusYet(entry)) return null;
  var currentStatus = entryStatus(entry);
  var chapters = entry && entry.chapters;
  if (
    nextStatus !== "READING" ||
    canonicalReaderStatus(currentStatus) !== "SAVED" ||
    !chapters ||
    typeof chapters.current !== "number" ||
    chapters.current > 0
  ) {
    return null;
  }
  var total = chapters.total == null ? null : chapters.total;
  return {
    progress: { unit: "CHAPTER", value: 1, total: total },
    chapters: { current: 1, total: total },
  };
}

function storyEntryRatingValue(entry) {
  var rating = Number(entry && entry.rating);
  if (!Number.isFinite(rating)) return 0;
  return Math.max(0, Math.min(5, Math.trunc(rating)));
}

function storyCatchupProgressPatch(entry) {
  if (storyCatchupState(entry) !== "BEHIND") return null;
  var count = Number(entry.newChapterCount);
  if (!Number.isFinite(count) || count <= 0) return null;
  var chapters = entry.chapters;
  if (!chapters || typeof chapters.current !== "number") return null;
  var target = Math.trunc(chapters.current + count);
  if (!Number.isFinite(target) || target < 0) return null;
  var total =
    typeof chapters.total === "number" && Number.isFinite(chapters.total)
      ? Math.max(Math.trunc(chapters.total), target)
      : target;
  return {
    progress: { unit: "CHAPTER", value: target, total: total },
    chapters: { current: target, total: total },
  };
}

// Where the story sheet can take the reader, from their saved place and the
// chapter this page shows: the first unread chapter when new chapters are
// out, otherwise their saved chapter when this page is earlier than it.
function storySheetChapterJump(entry, pageChapter, postedChapters) {
  if (!entry || !entryStatus(entry)) return null;
  var page = Number(pageChapter);
  if (!Number.isFinite(page) || page < 1) return null;
  page = Math.trunc(page);
  var chapters = entry.chapters;
  var saved = chapters && typeof chapters.current === "number" ? Math.trunc(chapters.current) : 0;
  if (!Number.isFinite(saved) || saved < 1) return null;
  var posted = Number(postedChapters);
  var known = Number.isFinite(posted) && posted >= 1 ? Math.trunc(posted) : null;
  var newCount = Number(entry.newChapterCount);
  if (storyCatchupState(entry) === "BEHIND" && Number.isFinite(newCount) && newCount > 0) {
    var firstUnread = saved + 1;
    if (known != null && firstUnread > known) return null;
    return page < firstUnread ? { kind: "read", chapter: firstUnread } : null;
  }
  if (canonicalReaderStatus(entryStatus(entry)) === "FINISHED") return null;
  if (known != null && saved > known) return null;
  return page < saved ? { kind: "continue", chapter: saved } : null;
}

function storySheetChapterJumpLabel(jump) {
  if (!jump) return "";
  return (jump.kind === "read" ? "Read chapter " : "Continue at chapter ") + jump.chapter;
}

// The chapter's address, built from the page alone: AO3's chapter menu
// holds each chapter's id; FanFiction.net numbers chapters in the path.
function storySheetChapterUrl(chapter) {
  var n = Math.trunc(Number(chapter));
  if (!Number.isFinite(n) || n < 1) return null;
  if (isFFN()) {
    var ffn = location.pathname.match(/^\/s\/(\d+)(?:\/\d+)?(?:\/([^/?#]+))?/);
    if (!ffn) return null;
    return location.origin + "/s/" + ffn[1] + "/" + n + "/" + (ffn[2] || "");
  }
  var work = location.pathname.match(/\/works\/(\d+)/);
  if (!work) return null;
  var selects = qsa(document, "#selected_id, #chapter_index select");
  for (var i = 0; i < selects.length; i += 1) {
    var options = Array.prototype.slice.call((selects[i] && selects[i].options) || []).filter(function (option) {
      var value = String(option.value || "").trim().toLowerCase();
      return value && value !== "all";
    });
    var option = options[n - 1];
    var id = option ? String(option.value || "").trim() : "";
    if (/^\d+$/.test(id)) return location.origin + "/works/" + work[1] + "/chapters/" + id;
  }
  return null;
}

// An automatic save that failed for a story already in the Library only
// missed this chapter: the story keeps its status, with a quiet note.
// Sign-in and Library-full failures keep their own handling.
function storyChapterSaveFailed(entry) {
  if (!entry || !entry.__traceAutoTrackError) return false;
  var error = entry.__traceAutoTrackError;
  if (error === "free_limit_reached" || error === "auth_expired" || error === "not_authenticated") return false;
  return !!entryStatus(entry);
}

function storyChapterNotSavedText(entry, pageChapter) {
  var saved = storyEntryChapterCurrent(entry);
  var page = Number(pageChapter);
  if (Number.isFinite(page) && page >= 1 && (saved == null || Math.trunc(page) > saved)) {
    return "Chapter " + Math.trunc(page) + " not saved yet";
  }
  return "This visit isn’t saved yet";
}

function storyRatingButtonStyle(active, disabled) {
  return [
    "appearance:none",
    "display:inline-flex",
    "align-items:center",
    "justify-content:center",
    "width:44px",
    "height:44px",
    "margin:0 -6px",
    "padding:0",
    "border:0",
    "border-radius:8px",
    "background:transparent",
    "color:var(--trace-page-authored)",
    "cursor:" + (disabled ? "wait" : "pointer"),
    disabled ? "opacity:0.62" : "",
  ].join(";");
}

function traceStarSvg(filled) {
  var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("fill", filled ? "currentColor" : "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", filled ? "0" : "1.6");
  svg.setAttribute("stroke-linejoin", "round");
  svg.style.cssText = "display:block;width:22px;height:22px";
  var path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "M12 2.8l2.8 5.9 6.4.8-4.7 4.4 1.2 6.4L12 17.2l-5.7 3.1 1.2-6.4-4.7-4.4 6.4-.8z");
  svg.appendChild(path);
  return svg;
}

function traceLockSvg() {
  var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 12 12");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("fill", "currentColor");
  svg.style.cssText = "display:block;width:11px;height:11px;flex:0 0 auto";
  var body = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  body.setAttribute("x", "2"); body.setAttribute("y", "5.2");
  body.setAttribute("width", "8"); body.setAttribute("height", "5.8"); body.setAttribute("rx", "1.3");
  svg.appendChild(body);
  var shackle = document.createElementNS("http://www.w3.org/2000/svg", "path");
  shackle.setAttribute("d", "M3.8 5.4V4a2.2 2.2 0 0 1 4.4 0v1.4");
  shackle.setAttribute("fill", "none");
  shackle.setAttribute("stroke", "currentColor");
  shackle.setAttribute("stroke-width", "1.3");
  svg.appendChild(shackle);
  return svg;
}

function traceAlertSvg(size) {
  var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.style.cssText = "display:block;flex:0 0 auto;width:" + (size || 14) + "px;height:" + (size || 14) + "px";
  var path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "M8 2l6.5 11.5h-13zM8 6.5v3.2M8 11.7v.2");
  svg.appendChild(path);
  return svg;
}

function traceFailureLine(text, attrs) {
  var line = document.createElement("div");
  if (attrs) Object.keys(attrs).forEach(function (name) { line.setAttribute(name, attrs[name]); });
  line.style.cssText = "display:flex;align-items:flex-start;gap:6px;font:500 calc(13px*var(--trace-page-scale,1))/1.35 " + TRACE_UI.font + ";color:var(--trace-page-ink)";
  var glyph = document.createElement("span");
  glyph.setAttribute("aria-hidden", "true");
  glyph.style.cssText = "display:inline-flex;margin-top:1px;color:var(--trace-page-warning)";
  glyph.appendChild(traceAlertSvg(14));
  var copy = document.createElement("span");
  copy.textContent = text;
  line.appendChild(glyph);
  line.appendChild(copy);
  return line;
}

function applyOptimisticLibraryEntryPatch(workKey, entry, patch, nextChapters) {
  var next = snapshotStoryEntry(entry);
  if (Object.prototype.hasOwnProperty.call(patch, "rating")) {
    next.rating = patch.rating;
  }
  if (patch.status) {
    delete storyAskWhenRead[workKey];
    next.status = legacyReaderStatus(patch.status);
    next.readerStatus = legacyReaderStatus(patch.status);
    next.canonicalReaderStatus = canonicalReaderStatus(patch.status);
    next.statusMark = undefined;
    next.statusChoicesAvailable = true;
  }
  if (nextChapters) {
    next.chapters = nextChapters;
    next.catchupState = "UP";
    next.newChapterCount = 0;
  }
  optimisticStoryPageEntries[workKey] = next;
}

function updateOptimisticReaderStatus(workKey, status, chapters, readEarlier) {
  var prev = optimisticStoryPageEntries[workKey] || {};
  var next = Object.assign({}, prev, {
    status: legacyReaderStatus(status),
    readerStatus: legacyReaderStatus(status),
    canonicalReaderStatus: canonicalReaderStatus(status),
    statusMark: undefined,
    statusChoicesAvailable: true,
  });
  if (chapters) next.chapters = chapters;
  // Trace moves the last-read date back when the reader says it was earlier.
  if (readEarlier) delete next.lastReadAt;
  delete storyAskWhenRead[workKey];
  delete next.__traceStatusPending;
  delete next.__traceStatusTarget;
  delete next.__traceStatusError;
  delete next.__traceAutoTrackPending;
  delete next.__traceAutoTrackError;
  delete next.__traceObservedChapters;
  optimisticStoryPageEntries[workKey] = next;
}

// A new read starts before chapter 1, with nothing to catch up on yet.
function takeStoryRereadPlace(workKey, entry, response) {
  var saved = response.command && response.command.entry;
  var next = optimisticStoryPageEntries[workKey];
  next.chapters = (saved && saved.chapters) ||
    { current: 0, total: entry.chapters ? entry.chapters.total : null };
  next.catchupState = saved && saved.catchupState;
  next.newChapterCount = saved && saved.newChapterCount;
}

function snapshotStoryEntry(entry) {
  return Object.assign({}, entry || {}, {
    chapters: entry && entry.chapters
      ? {
          current: entry.chapters.current,
          total: entry.chapters.total,
        }
      : undefined,
  });
}

function updateOptimisticReaderStatusPending(workKey, entry, status) {
  var next = snapshotStoryEntry(entry);
  next.__traceStatusPending = true;
  next.__traceStatusTarget = status;
  delete next.__traceStatusError;
  optimisticStoryPageEntries[workKey] = next;
}

function updateOptimisticReaderStatusError(workKey, entry, error, alreadySet) {
  var next = snapshotStoryEntry(entry);
  delete next.__traceStatusPending;
  delete next.__traceStatusTarget;
  next.__traceStatusError = error || "update_failed";
  next.__traceStatusAlreadySet = !!alreadySet;
  if (alreadySet) {
    next.status = legacyReaderStatus(alreadySet);
    next.readerStatus = legacyReaderStatus(alreadySet);
    next.canonicalReaderStatus = canonicalReaderStatus(alreadySet);
  }
  optimisticStoryPageEntries[workKey] = next;
}

function bindReaderStatusChoice(btn, workKey, entry, status, errorEl) {
  btn.addEventListener("click", function (e) {
    e.preventDefault();
    e.stopPropagation();
    if (!entry || !entry.entryId || entry.__traceStatusPending || storySheetMutationBlocked(btn)) return;
    var question = storyStatusQuestion(workKey, entry, status);
    if (question) {
      showStoryStatusQuestion(btn, workKey, entry, status, errorEl, question);
      return;
    }
    sendReaderStatusChoice(btn, workKey, entry, status, errorEl, null);
  });
}

function sendReaderStatusChoice(btn, workKey, entry, status, errorEl, answer) {
  var readEarlier = answer && answer.readEarlier;
  var leaveFinished = answer && answer.leaveFinished;
  var entryId = entry.entryId;
  var statusPatch = readerStatusProgressPatch(entry, status);
  var previousEntry = snapshotStoryEntry(entry);
  var label = whenReadStatusLabel(status, readEarlier);
  if (errorEl) errorEl.textContent = "";
  setStorySheetControlPending(btn, true, "Saving reading status as " + label + ".");
  updateOptimisticReaderStatusPending(workKey, entry, status);
  renderQuickAddButton(workKey);

  sendCollectorMessage(
    {
      type: "TRACE_SET_READER_STATUS",
      payload: Object.assign(
        { workKey: workKey, entryId: entryId, status: status },
        answer,
        statusPatch && statusPatch.progress ? { progress: statusPatch.progress } : {},
      ),
    },
    function (response) {
      if (!response || !response.ok) {
        var error = response && response.error;
        var copy = readerStatusChoiceErrorCopy(error);
        setStorySheetControlPending(
          btn,
          false,
          ["already_finished", "already_dropped", "finished_elsewhere", "future_year"].indexOf(error) !== -1 ? copy : "Couldn’t save reading status. Try again.",
        );
        // The new read may have started before this failed, so Trace's own copy says where the story is.
        if (leaveFinished === "readAgain") delete previousEntry.chapters;
        updateOptimisticReaderStatusError(workKey, previousEntry, copy, readerStatusAlreadySet(error));
        renderQuickAddButton(workKey);
        return;
      }
      setStorySheetControlPending(btn, false, "Reading status saved as " + label + ".");
      updateOptimisticReaderStatus(workKey, status, statusPatch && statusPatch.chapters, readEarlier);
      if (leaveFinished === "readAgain") takeStoryRereadPlace(workKey, entry, response);
      if (leaveFinished) storyLeftFinished(workKey, entryId, leaveFinished);
      renderQuickAddButton(workKey);
    },
  );
}

function openStoryStatusQuestion(sheet) {
  var panel = sheet.querySelector("[data-trace-status-question]");
  if (!panel) return null;
  var active = document.activeElement;
  return Object.assign({}, panel.__traceQuestion, {
    focus: panel.contains(active) ? active.getAttribute("data-trace-status-answer") || "cancel" : null,
  });
}

function storyQuestionUntil(workKey) {
  return storyAskWhenRead[workKey] && storyAskWhenRead[workKey].until;
}

function restoreStoryStatusQuestion(sheet, open, workKey, entry) {
  if (
    !open || open.workKey !== workKey ||
    !entry || open.entryId !== entry.entryId || entry.__traceStatusPending
  ) return;
  var question = storyStatusQuestion(workKey, entry, open.status);
  if (!question || question.title !== open.title) return;
  if (!question.lines.length && open.until !== storyQuestionUntil(workKey)) return;
  var btn = sheet.querySelector("[" + TRACE_STATUS_CHOICE_ATTR + "='" + open.status + "']");
  if (!btn) return;
  showStoryStatusQuestion(btn, workKey, entry, open.status, sheet.querySelector("[" + TRACE_STATUS_CHOICE_ERROR_ATTR + "]"), question, open.focus);
}

function showStoryStatusQuestion(btn, workKey, entry, status, errorEl, question, focus) {
  var wrap = btn.closest("[data-trace-status-choices]");
  var row = btn.closest("[role='radiogroup']");
  var label = wrap.querySelector(".x-sheet-label");
  var panel = document.createElement("div");
  panel.setAttribute("data-trace-status-question", status);
  panel.__traceQuestion = { workKey: workKey, entryId: entry.entryId, status: status, title: question.title, until: storyQuestionUntil(workKey) };
  panel.setAttribute("role", "group");
  panel.setAttribute("aria-labelledby", "trace-story-status-question");
  panel.style.cssText = "display:flex;flex-direction:column;gap:8px";
  var title = document.createElement("div");
  title.className = "x-sheet-label";
  title.id = "trace-story-status-question";
  title.textContent = question.title;
  title.style.cssText = storySheetLabelCss();
  panel.appendChild(title);
  if (question.lines.length) panel.setAttribute("aria-describedby", "trace-story-status-question-lines");
  var lines = document.createElement("div");
  lines.id = "trace-story-status-question-lines";
  question.lines.forEach(function (text) {
    var line = document.createElement("p");
    line.textContent = text;
    line.style.cssText = "margin:0 0 4px;font:400 calc(13px*var(--trace-page-scale,1))/1.4 " + TRACE_UI.font + ";color:var(--trace-page-secondary)";
    lines.appendChild(line);
  });
  if (question.lines.length) panel.appendChild(lines);
  var choices = document.createElement("div");
  choices.style.cssText = "display:grid;grid-template-columns:repeat(auto-fit,minmax(max(calc(var(--trace-page-scale,1)*104px),calc((100% - 16px)/" + question.choices.length + ")),1fr));gap:8px";

  function close() {
    panel.remove();
    if (label) label.style.display = "";
    row.style.display = "grid";
  }

  question.choices.forEach(function (choice) {
    var answer = document.createElement("button");
    answer.type = "button";
    answer.setAttribute("data-trace-status-answer", choice.key);
    answer.textContent = choice.label;
    answer.style.cssText = storyWhenReadChoiceCss();
    answer.addEventListener("click", function (event) {
      event.preventDefault();
      event.stopPropagation();
      if (storySheetMutationBlocked(answer)) return;
      close();
      btn.focus();
      sendReaderStatusChoice(btn, workKey, entry, status, errorEl, choice.answer);
    });
    choices.appendChild(answer);
  });
  panel.appendChild(choices);

  var cancel = document.createElement("button");
  cancel.type = "button";
  cancel.setAttribute("data-trace-status-question-cancel", "1");
  cancel.textContent = "Cancel";
  cancel.style.cssText = storySheetGhostButtonCss() + ";align-self:flex-start;margin-left:-8px";
  cancel.addEventListener("click", function (event) {
    event.preventDefault();
    event.stopPropagation();
    close();
    btn.focus();
  });
  panel.appendChild(cancel);

  if (label) label.style.display = "none";
  row.style.display = "none";
  row.parentNode.insertBefore(panel, row.nextSibling);
  if (focus === null) return;
  var target = focus === "cancel"
    ? cancel
    : choices.querySelector(focus ? "[data-trace-status-answer='" + focus + "']" : "button");
  if (target) target.focus();
}

function storyWhenReadChoiceCss() {
  return [
    "box-sizing:border-box",
    "min-width:0",
    "min-height:44px",
    "border:0",
    "box-shadow:inset 0 0 0 1px var(--trace-page-control)",
    "background:var(--trace-page-surface)",
    "border-radius:12px",
    "padding:8px",
    "font:500 calc(15px*var(--trace-page-scale,1))/1.15 " + TRACE_UI.font,
    "color:var(--trace-page-ink)",
    "cursor:pointer",
    "text-align:center",
  ].join(";");
}

function appendStoryRatingControls(body, view, workKey) {
  var entry = view.entry || {};
  if (!view.hasAuth || !view.canMutate || !entry.entryId) return;
  var current = storyEntryRatingValue(entry);
  var wrap = document.createElement("div");
  wrap.setAttribute("data-trace-rating-control", "1");
  wrap.style.cssText = "display:flex;flex-direction:column;gap:0;margin-top:2px";

  var label = document.createElement("div");
  label.className = "x-sheet-label";
  label.id = "trace-story-rating-label";
  label.textContent = "Your rating";
  label.style.cssText = "position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap";
  wrap.appendChild(label);

  var row = document.createElement("div");
  row.setAttribute("role", "group");
  row.setAttribute("aria-labelledby", label.id);
  // Each star sits in a 44 pt box around a 22 pt glyph, so the row pulls
  // 11 pt left to put the first glyph on the text edge of the well.
  row.style.cssText = "display:flex;align-items:center;gap:0;padding-left:0;margin-left:-5px";
  var message = document.createElement("span");
  message.setAttribute("data-trace-rating-message", "1");
  message.style.cssText = "margin-left:14px;font:500 calc(13px*var(--trace-page-scale,1))/1.3 " + TRACE_UI.font + ";color:var(--trace-page-secondary)";

  function renderStars(disabled) {
    clearElement(row);
    for (var i = 1; i <= 5; i += 1) {
      var star = document.createElement("button");
      star.type = "button";
      star.setAttribute("data-trace-rating-choice", String(i));
      star.setAttribute(
        "aria-label",
        current === i
          ? "Clear rating of " + i + " out of 5"
          : "Set rating to " + i + " out of 5",
      );
      star.setAttribute("aria-pressed", current === i ? "true" : "false");
      star.appendChild(traceStarSvg(i <= current));
      star.style.cssText = storyRatingButtonStyle(i <= current, disabled);
      star.disabled = disabled === true;
      star.addEventListener("click", function (event) {
        event.preventDefault();
        event.stopPropagation();
        if (this.disabled || storySheetMutationBlocked(this)) return;
        var selected = Number(this.getAttribute("data-trace-rating-choice"));
        if (!Number.isFinite(selected)) return;
        var previous = current;
        var nextRating = current === selected ? 0 : selected;
        setStorySheetControlPending(this, true, "Saving rating.");
        current = nextRating;
        entry.rating = nextRating;
        message.textContent = "Saving…";
        renderStars(true);
        sendCollectorMessage(
          {
            type: "TRACE_PATCH_LIBRARY_ENTRY",
            payload: {
              workKey: workKey,
              entryId: entry.entryId,
              patch: { rating: nextRating },
            },
          },
          function (response) {
            if (!response || !response.ok) {
              setStorySheetControlPending(message, false, "Couldn’t save rating. Try again.");
              current = previous;
              entry.rating = previous;
              message.textContent = "Couldn’t save rating";
              message.style.color = "var(--trace-page-warning)";
              renderStars(false);
              return;
            }
            current = nextRating;
            applyOptimisticLibraryEntryPatch(workKey, entry, { rating: nextRating });
            setStorySheetControlPending(
              message,
              false,
              nextRating > 0 ? "Rating saved as " + nextRating + " of 5." : "Rating cleared.",
            );
            message.style.color = "var(--trace-page-secondary)";
            message.textContent = nextRating > 0 ? "Saved" : "Cleared";
            renderStars(false);
          },
        );
      });
      row.appendChild(star);
    }
    row.appendChild(message);
  }

  renderStars(false);
  wrap.appendChild(row);
  body.appendChild(wrap);
}

// Reading a complete story to its last chapter finishes it; one still going
// is Caught up. The page can know better than Trace, unless the reader has
// said themselves whether the story is complete.
function storyMarkReadStatus(entry, chapter) {
  // New chapters of a story they've finished: it stays Finished, on the day it was.
  if (entryStatus(entry) === "FINISHED") return "FINISHED";
  var item = storySheetCurrentItem();
  var published = finishQualifyPostedChapterCount(item);
  if (published != null && published > chapter) return "CAUGHT_UP";
  var complete = entry.workStatus === "complete" ||
    (entry.workStatusProvenance !== "override" && published === chapter && finishQualifySourceWorkState(item) === "complete");
  return complete ? "FINISHED" : "CAUGHT_UP";
}

function appendStoryCatchupAction(body, view, workKey) {
  var entry = view.entry || {};
  if (!view.hasAuth || !view.canMutate || !entry.entryId) return;
  var patch = storyCatchupProgressPatch(entry);
  if (!patch) return;
  var wrap = document.createElement("div");
  wrap.setAttribute("data-trace-catchup-action", "1");
  wrap.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:-8px";
  var text = document.createElement("div");
  text.style.cssText = "min-width:0;font:400 calc(13px*var(--trace-page-scale,1))/1.35 " + TRACE_UI.font + ";color:var(--trace-page-secondary)";
  var count = Number(entry.newChapterCount);
  var title = document.createElement("span");
  title.textContent = count === 1 ? "1 more chapter" : count + " more chapters";
  title.style.cssText = "font-weight:500;color:var(--trace-page-ink)";
  text.appendChild(title);
  text.appendChild(document.createTextNode(" after your place"));

  var button = document.createElement("button");
  button.type = "button";
  // It marks chapters read; it doesn't go to them ("Read chapter N" does).
  button.textContent = "Mark read to " + patch.chapters.current;
  button.setAttribute("aria-label", "Mark read to " + patch.chapters.current + ". Set progress to chapter " + patch.chapters.current + ".");
  button.style.cssText = storySheetPrimaryButtonCss() + ";flex:0 0 auto;margin-right:-8px";
  button.addEventListener("click", function (event) {
    event.preventDefault();
    event.stopPropagation();
    if (storySheetMutationBlocked(button)) return;
    var status = storyMarkReadStatus(entry, patch.chapters.current);
    if (storyAsksWhenRead(workKey, entry, status)) {
      // Just added: Finished asks when it was read, then goes to the last chapter too.
      button.closest("[data-trace-story-sheet]").querySelector("[" + TRACE_STATUS_CHOICE_ATTR + "='" + status + "']").click();
      return;
    }
    setStorySheetControlPending(button, true, "Saving reading progress.");
    button.disabled = true;
    button.textContent = "Saving…";
    sendCollectorMessage(
      {
        type: "TRACE_PATCH_LIBRARY_ENTRY",
        payload: {
          workKey: workKey,
          entryId: entry.entryId,
          patch: { status: status, progress: patch.progress },
        },
      },
      function (response) {
        if (response && response.error === "finished_elsewhere") {
          var copy = readerStatusChoiceErrorCopy(response.error);
          setStorySheetControlPending(button, false, copy);
          updateOptimisticReaderStatusError(workKey, entry, copy, "FINISHED");
          renderQuickAddButton(workKey);
          return;
        }
        if (!response || !response.ok) {
          setStorySheetControlPending(button, false, "Couldn’t save reading progress. Try again.");
          button.disabled = false;
          button.textContent = "Try again";
          return;
        }
        setStorySheetControlPending(button, false, "Reading progress saved.");
        applyOptimisticLibraryEntryPatch(workKey, entry, { status: status, progress: patch.progress }, patch.chapters);
        renderQuickAddButton(workKey);
      },
    );
  });

  wrap.appendChild(text);
  wrap.appendChild(button);
  body.appendChild(wrap);
}

function appendReaderStatusChoices(actions, view, workKey) {
  var entry = view.entry || {};
  if (!view.hasAuth || !view.canMutate) return;
  if (!entry.entryId) return;

  var wrap = document.createElement("div");
  wrap.setAttribute("data-trace-status-choices", "1");
  wrap.style.cssText = "display:flex;flex-direction:column;gap:8px";

  var label = document.createElement("div");
  label.className = "x-sheet-label";
  label.id = "trace-story-status-label";
  label.textContent = "Reading status";
  label.style.cssText = storySheetLabelCss();
  wrap.appendChild(label);

  var row = document.createElement("div");
  row.className = "x-seg";
  row.setAttribute("role", "radiogroup");
  row.setAttribute("aria-labelledby", label.id);
  // Laid out like the app's status grid (TraceReaderStatusControl): 8 pt
  // gaps, three columns while each cell holds "Caught up" on one line at
  // the reader's text size (104 pt, scaled), then two, then one.
  row.style.cssText = "display:grid;grid-template-columns:repeat(auto-fit,minmax(max(calc(var(--trace-page-scale,1)*104px),calc((100% - 16px)/3)),1fr));gap:8px";
  var error = document.createElement("div");
  error.setAttribute(TRACE_STATUS_CHOICE_ERROR_ATTR, "1");
  error.id = "trace-story-status-error";
  error.style.cssText = "min-height:0";
  if (entry.__traceStatusError) {
    var errorLine = traceFailureLine(String(entry.__traceStatusError));
    errorLine.style.marginTop = "2px";
    error.appendChild(errorLine);
    row.setAttribute("aria-describedby", error.id);
  }

  TRACE_READER_STATUS_CHOICES.forEach(function (status) {
    var choice = document.createElement("button");
    choice.type = "button";
    choice.setAttribute(TRACE_STATUS_CHOICE_ATTR, status);
    choice.disabled = entry.__traceStatusPending === true;
    var chosen = storyHasNoStatusYet(entry) ? null : entryStatus(entry);
    var selected = chosen === status;
    choice.className = selected ? "on" : "";
    choice.setAttribute("role", "radio");
    choice.setAttribute("aria-checked", selected ? "true" : "false");
    choice.tabIndex = selected || (!chosen && status === TRACE_READER_STATUS_CHOICES[0]) ? 0 : -1;
    if (selected) choice.setAttribute("data-trace-status-selected", "1");
    choice.style.cssText = [
      "--sc:" + storyStatusAccent(status),
      "box-sizing:border-box",
      "min-width:0",
      "min-height:44px",
      "border:0",
      "box-shadow:inset 0 0 0 " + (selected ? "2px var(--trace-page-ink)" : "1px var(--trace-page-control)"),
      "background:" + (selected ? "var(--trace-page-raised)" : "var(--trace-page-surface)"),
      "border-radius:12px",
      "padding:8px",
      "overflow:visible",
      "font:" + (selected ? "600" : "500") + " calc(15px*var(--trace-page-scale,1))/1.15 " + TRACE_UI.font,
      "color:var(--trace-page-ink)",
      "cursor:pointer",
      "display:flex",
      "flex-direction:row",
      "align-items:center",
      "justify-content:flex-start",
      "gap:7px",
      "text-align:left",
    ].join(";");
    var dot = document.createElement("span");
    dot.setAttribute("aria-hidden", "true");
    dot.className = "d";
    dot.style.cssText = [
      "display:block",
      "flex:0 0 auto",
      "width:8px",
      "height:8px",
      "border-radius:999px",
      "background:" + storyStatusAccent(status),
      "box-shadow:none",
    ].join(";");
    var text = document.createElement("span");
    text.textContent = readerStatusChoiceLabel(status);
    choice.appendChild(dot);
    choice.appendChild(text);
    bindReaderStatusChoice(choice, workKey, entry, status, error);
    row.appendChild(choice);
  });
  bindTraceRadioGroupKeys(row);
  wrap.appendChild(row);
  wrap.appendChild(error);
  actions.appendChild(wrap);
}

function bindTraceRadioGroupKeys(group) {
  group.addEventListener("keydown", function (event) {
    var keys = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
    if (!keys[event.key]) return;
    var radios = Array.prototype.slice.call(group.querySelectorAll("[role='radio']"));
    var index = radios.indexOf(document.activeElement);
    if (index < 0) return;
    event.preventDefault();
    var next = radios[(index + keys[event.key] + radios.length) % radios.length];
    radios.forEach(function (radio) { radio.tabIndex = radio === next ? 0 : -1; });
    next.focus();
  });
}

function ensureQuickAddElements(workKey, anchor) {
  var wrap = document.querySelector("[" + QUICK_ADD_WRAP_ATTR + "]");
  var handle = document.querySelector("[" + TRACE_STORY_HANDLE_ATTR + "]");
  var sheet = document.querySelector("[" + TRACE_STORY_SHEET_ATTR + "]");

  if (!wrap) {
    wrap = document.createElement("div");
    wrap.setAttribute(QUICK_ADD_WRAP_ATTR, workKey);
  }
  wrap.style.cssText = [
    "display:flex",
    "flex-direction:column",
    "align-items:center",
    "justify-content:center",
    "box-sizing:border-box",
    "clear:both",
    "margin:" + (isAO3() ? "4px auto 8px auto" : "6px 0 8px 0"),
    "min-height:26px",
    "text-align:center",
  ].join(";");

  if (!handle) {
    handle = document.createElement("button");
    handle.setAttribute(TRACE_STORY_HANDLE_ATTR, workKey);
    handle.type = "button";
    wrap.appendChild(handle);
  } else if (handle.parentElement !== wrap) {
    wrap.appendChild(handle);
  }

  if (!sheet) {
    sheet = document.createElement("aside");
    sheet.id = TRACE_STORY_SHEET_ID;
    sheet.setAttribute(TRACE_STORY_SHEET_ATTR, workKey);
    sheet.setAttribute("role", "dialog");
    sheet.setAttribute("aria-modal", "false");
    sheet.setAttribute("aria-labelledby", "trace-story-sheet-title");
    sheet.setAttribute("aria-describedby", "trace-story-sheet-description");
    ensureStorySheetModalStyles();
  } else if (!sheet.id) {
    sheet.id = TRACE_STORY_SHEET_ID;
  }

  if (!wrap.isConnected) {
    try {
      anchor.insertAdjacentElement("afterend", wrap);
    } catch (_) {
      if (anchor.parentNode) anchor.parentNode.appendChild(wrap);
    }
  }
  placeStorySheet(sheet, wrap, handle);

  return { wrap: wrap, handle: handle, sheet: sheet };
}

function reserveQuickAddSlot(workKey) {
  var anchor = findQuickAddAnchor();
  if (!anchor) return false;
  var els = ensureQuickAddElements(workKey, anchor);
  els.handle.setAttribute("data-trace-story-handle-state", "loading");
  els.handle.style.cssText = traceInlineHandleCss(TRACE_INLINE_THEMES.muted) +
    ";visibility:hidden;pointer-events:none";
  els.handle.textContent = "Trace";
  els.handle.disabled = true;
  applySheetVisibility(els.sheet, false);
  return true;
}

function removeQuickAddElements() {
  var sheet = document.querySelector("[" + TRACE_STORY_SHEET_ATTR + "]");
  if (sheet) {
    applySheetVisibility(sheet, false);
    sheet.remove();
  }
  var wrap = document.querySelector("[" + QUICK_ADD_WRAP_ATTR + "]");
  if (wrap) {
    wrap.remove();
  }
}

function applyQuickAddActionState(btn, addTheme, compact) {
  btn.style.cssText = storySheetTextActionCss("var(--trace-page-teal)");
  btn.textContent = "+ Add to Trace";
  btn.title = "Add to your Library";
  btn.disabled = false;
}

function quickAddPayloadForCurrentPage() {
  if (!collectStoryForAutoTrack()) throw new Error("story_unavailable");
  var collected = collectForSave();
  if (!collected.items.length) throw new Error("collect_failed");
  return { s: collected.source, at: new Date().toISOString(), item: collected.items[0] };
}

function sendQuickAddAction(btn, workKey, addTheme, compact, done) {
  var notifyDone = function (result) {
    if (typeof done === "function") done(result);
  };
  var payload;
  try { payload = quickAddPayloadForCurrentPage(); }
  catch (e) {
    notifyDone({ ok: false, error: String(e && e.message ? e.message : e) });
    return;
  }

  if (compact) {
    applyStoryInlineHandleState(btn, storyHandlePresentation({ hasAuth: true, entry: { __traceAutoTrackPending: true } }));
    btn.style.cursor = "wait";
  } else {
    btn.style.cssText = storySheetTextActionCss("var(--trace-page-secondary)") + ";cursor:wait";
    btn.textContent = "Adding…";
  }
  btn.disabled = true;

  sendCollectorMessage(
    { type: "TRACE_QUICK_ADD", payload: payload },
    function (response) {
      if (!response) {
        if (compact) {
          applyStoryInlineHandleState(btn, {
            kind: "error",
            label: "Couldn’t add",
            theme: TRACE_INLINE_THEMES.error,
            dot: false,
            spinner: false,
          });
          btn.style.cursor = "pointer";
        } else {
          btn.style.cssText = storySheetTextActionCss("var(--trace-page-warning)");
          btn.textContent = "Couldn’t add";
        }
        btn.disabled = false;
        setTimeout(function () {
          if (compact) {
            applyStoryInlineHandleState(btn, storyHandlePresentation({ hasAuth: true, entry: null }));
          } else {
            applyQuickAddActionState(btn, addTheme, compact);
          }
        }, 2500);
        notifyDone({ ok: false, error: "runtime_error" });
        return;
      }

      if (response.ok) {
        noteStoryAskWhenRead(workKey, response.state);
        if (compact) {
          applyStoryInlineHandleState(btn, {
            kind: "saved",
            label: "Saved",
            theme: TRACE_INLINE_THEMES.added,
            dot: true,
            spinner: false,
          });
        } else {
          btn.style.cssText = storySheetTextActionCss("var(--trace-page-ink)") + ";cursor:default";
          btn.textContent = "Saved to your Library";
        }
        btn.disabled = true;
        setTimeout(function () {
          var item = payload.item || {};
          var startedStoryPage =
            item.ctx === "story" &&
            typeof item.chn === "number" &&
            Number.isFinite(item.chn) &&
            item.chn > 1;
          var nextCanonical = startedStoryPage ? "READING" : "SAVED";
          var nextLegacy = legacyReaderStatus(nextCanonical);
          var next = { status: nextLegacy, readerStatus: nextLegacy, canonicalReaderStatus: nextCanonical };
          if (response.entryId) {
            next.entryId = response.entryId;
            next.statusChoicesAvailable = true;
          }
          if (startedStoryPage) {
            next.chapters = {
              current: item.chn,
              total:
                typeof item.cht === "number" && Number.isFinite(item.cht)
                  ? item.cht
                  : null,
            };
          }
          optimisticStoryPageEntries[workKey] = next;
          renderQuickAddButton(workKey);
        }, compact ? 450 : 1500);
        notifyDone({
          ok: true,
          state: "saved",
          entryId: response.entryId || null,
        });
      } else if (response.error === "free_limit_reached") {
        var capacityEntry = optimisticStoryPageEntries[workKey] || {};
        if (!optimisticStoryEntryHasLibraryState(capacityEntry)) {
          optimisticStoryPageEntries[workKey] = Object.assign({}, capacityEntry, {
            __traceAutoTrackPending: false,
            __traceAutoTrackError: "free_limit_reached",
          });
        }
        if (compact) {
          applyStoryInlineHandleState(btn, storyHandlePresentation({ hasAuth: true, entry: { __traceAutoTrackError: "free_limit_reached" } }));
        } else {
          btn.style.cssText = storySheetTextActionCss("var(--trace-page-secondary)");
          btn.textContent = "Library full";
        }
        btn.title = "Your Library is full. See Trace Unlimited for no limit.";
        btn.disabled = false;
        showCapacityRecoveryNotice(response.capacity, true, "refused");
        renderQuickAddButton(workKey);
        setTimeout(function () {
          var capacitySheet = document.querySelector("[" + TRACE_STORY_SHEET_ATTR + "]");
          if (capacitySheet) applySheetVisibility(capacitySheet, true);
        }, 0);
        notifyDone({ ok: false, error: "free_limit_reached" });
      } else if (
        response.error === "auth_expired" ||
        response.error === "not_authenticated"
      ) {
        var authErrorEntry = optimisticStoryPageEntries[workKey] || {};
        optimisticStoryPageEntries[workKey] = Object.assign({}, authErrorEntry, {
          __traceAutoTrackPending: false,
          __traceAutoTrackError: response.error,
        });
        if (compact) {
          applyStoryInlineHandleState(btn, storyHandlePresentation({ hasAuth: true, entry: { __traceAutoTrackError: response.error } }));
        } else {
          btn.style.cssText = storySheetTextActionCss("var(--trace-page-teal)");
          btn.textContent = "Reconnect";
        }
        btn.disabled = false;
        renderQuickAddButton(workKey);
        notifyDone({ ok: false, error: response.error });
      } else {
        if (compact) {
          applyStoryInlineHandleState(btn, {
            kind: "error",
            label: "Couldn’t add",
            theme: TRACE_INLINE_THEMES.error,
            dot: false,
            spinner: false,
          });
          btn.style.cursor = "pointer";
        } else {
          btn.style.cssText = storySheetTextActionCss("var(--trace-page-warning)");
          btn.textContent = "Couldn’t add";
        }
        btn.disabled = false;
        setTimeout(function () {
          if (compact) {
            applyStoryInlineHandleState(btn, storyHandlePresentation({ hasAuth: true, entry: null }));
          } else {
            applyQuickAddActionState(btn, addTheme, compact);
          }
        }, 2500);
        notifyDone({ ok: false, error: response.error || "quick_add_failed" });
      }
    },
  );
}

function findTraceStoryHandle(workKey) {
  var handle = document.querySelector("[" + TRACE_STORY_HANDLE_ATTR + "]");
  if (!handle) return null;
  var handleWorkKey = handle.getAttribute(TRACE_STORY_HANDLE_ATTR);
  return !handleWorkKey || handleWorkKey === workKey ? handle : null;
}

function focusFirstStoryTraceControl(handle) {
  if (!handle) return;
  var target = handle.closest("[" + QUICK_ADD_WRAP_ATTR + "]") || handle;
  try {
    target.scrollIntoView({ block: "center", behavior: "smooth" });
  } catch (_) {
    try {
      target.scrollIntoView();
    } catch (_) {
    }
  }
  try {
    handle.focus({ preventScroll: true });
  } catch (_) {
    try {
      handle.focus();
    } catch (_) {
    }
  }
}

function firstStoryControlErrorForState(state) {
  if (state === "auth" || state === "auth-expired") return "not_authenticated";
  if (state === "full") return "free_limit_reached";
  return "save_failed";
}

function firstStoryStateAllowsQuickAddRetry(state) {
  return state === "add" || state === "auth" || state === "auth-expired" || state === "error";
}

function parseFirstStoryUrlForMatch(rawUrl) {
  var url;
  try {
    url = new URL(rawUrl);
  } catch (_) {
    return null;
  }
  if (String(url.protocol).toLowerCase() !== "https:") return null;
  var host = String(url.hostname || "").toLowerCase();
  var parts = String(url.pathname || "")
    .split("/")
    .filter(Boolean);

  var isAo3Host =
    host === "archiveofourown.org" ||
    /\.archiveofourown\.org$/.test(host) ||
    host === "archiveofourown.gay" ||
    /\.archiveofourown\.gay$/.test(host) ||
    host === "archive.transformativeworks.org" ||
    host === "ao3.org" ||
    /\.ao3\.org$/.test(host);
  if (isAo3Host && parts[0] === "works" && /^\d+$/.test(parts[1] || "")) {
    if (parts.length === 2) {
      return { source: "ao3", storyId: parts[1], chapterId: null, chapterNumber: null };
    }
    if (
      parts.length === 4 &&
      parts[2] === "chapters" &&
      /^\d+$/.test(parts[3] || "")
    ) {
      return { source: "ao3", storyId: parts[1], chapterId: parts[3], chapterNumber: null };
    }
  }

  if (
    (host === "www.fanfiction.net" || host === "m.fanfiction.net") &&
    parts[0] === "s" &&
    /^\d+$/.test(parts[1] || "")
  ) {
    var chapterNumber =
      parts.length >= 3 && /^\d+$/.test(parts[2] || "")
        ? Number(parts[2])
        : null;
    return { source: "ffn", storyId: parts[1], chapterId: null, chapterNumber: chapterNumber };
  }

  return null;
}

function pendingFirstStoryMatchesCurrentPage(pendingUrl) {
  var pending = parseFirstStoryUrlForMatch(pendingUrl);
  var current = parseFirstStoryUrlForMatch(location.href);
  if (!pending || !current) return false;
  if (pending.source !== current.source || pending.storyId !== current.storyId) {
    return false;
  }
  if (pending.chapterId) {
    return current.chapterId === pending.chapterId;
  }
  if (typeof pending.chapterNumber === "number" && pending.chapterNumber > 1) {
    return current.chapterNumber === pending.chapterNumber;
  }

  try {
    var collected = collectForSave();
    var item = collected && collected.items && collected.items[0];
    if (
      item &&
      typeof item.chn === "number" &&
      Number.isFinite(item.chn) &&
      item.chn > 1
    ) {
      return false;
    }
  } catch (_) {
    if (typeof current.chapterNumber === "number" && current.chapterNumber > 1) {
      return false;
    }
  }

  return true;
}

function sendIosPendingFirstStoryClear() {
  sendCollectorMessageBestEffort({
    type: TRACE_IOS_PENDING_FIRST_STORY_CLEAR_MESSAGE,
  });
}

function applyKernelConnectAndSavePresentation(handle, label, kind, disabled) {
  applyStoryInlineHandleState(handle, {
    kind: kind,
    label: label,
    theme: disabled ? TRACE_INLINE_THEMES.saving : TRACE_INLINE_THEMES.add,
    dot: false,
    spinner: kind === "connecting-and-saving",
    status: null,
    progress: null,
  });
  handle.disabled = disabled;
}

function runKernelConnectAndSave(handle, workKey) {
  if (!kernelPendingFirstStory || kernelPendingFirstStory.workKey !== workKey) return;
  if (kernelPendingFirstStory.commandInFlight) return;
  kernelPendingFirstStory.commandInFlight = true;
  var collected;
  try {
    collected = collectForSave();
  } catch (_) {
    collected = null;
  }
  if (!collected || !collected.items || !collected.items.length) {
    kernelPendingFirstStory.commandInFlight = false;
    applyKernelConnectAndSavePresentation(handle, "Try again", "connect-and-save", false);
    handle.title = "Trace couldn’t read this story yet. Reload the page and try again.";
    return;
  }
  var payload = {
    s: collected.source,
    at: new Date().toISOString(),
    item: collected.items[0],
  };
  var pendingHandoffId = kernelPendingFirstStory.handoffId;
  applyKernelConnectAndSavePresentation(
    handle,
    "Connecting…",
    "connecting-and-saving",
    true,
  );
  sendCollectorMessage({
    type: TRACE_CONNECT_AND_SAVE_MESSAGE,
    workKey: workKey,
    handoffId: pendingHandoffId,
    payload: payload,
  }, function (response) {
    if (response && response.ok === true) {
      var item = payload.item || {};
      var startedStoryPage =
        item.ctx === "story" &&
        typeof item.chn === "number" &&
        Number.isFinite(item.chn) &&
        item.chn > 1;
      var canonicalStatus = startedStoryPage ? "READING" : "SAVED";
      var legacyStatus = legacyReaderStatus(canonicalStatus);
      var entry = response.command && response.command.confirmation
        ? response.command.confirmation.entry
        : null;
      optimisticStoryPageEntries[workKey] = entry || {
        status: legacyStatus,
        readerStatus: legacyStatus,
        canonicalReaderStatus: canonicalStatus,
        entryId: response.entryId || undefined,
      };
      kernelPendingFirstStory = null;
      var anchor = findQuickAddAnchor();
      if (anchor) {
        renderQuickAddFromSnapshot(workKey, anchor, {
          libraryOverlayCache: {
            entries: {},
            workPreferences: {},
            syncVersion:
              response.command && response.command.confirmation
                ? response.command.confirmation.syncVersion || null
                : null,
          },
          traceAuthState: response.snapshot || {
            state: "connected",
            reason: "none",
            canExecuteAuthenticated: true,
          },
          authToken: "kernel-session",
        });
      }
      focusFirstStoryTraceControl(findTraceStoryHandle(workKey) || handle);
      return;
    }
    if (kernelPendingFirstStory && kernelPendingFirstStory.workKey === workKey) {
      kernelPendingFirstStory.commandInFlight = false;
    }
    var connected = response && response.snapshot && response.snapshot.state === "connected";
    applyKernelConnectAndSavePresentation(
      handle,
      connected ? "Retry save" : "Connect and save",
      "connect-and-save",
      false,
    );
    handle.title = connected
      ? "Trace didn’t confirm this was saved. Try again."
      : "Connect Trace to save this story.";
  });
}

function processIosPendingFirstStoryAdd() {
  var processResponse = function (response) {
    try {
      if (
        (!KERNEL_SESSION_ACTIVE && ext.runtime.lastError) ||
        !response ||
        response.ok !== true
      ) return;
      var pendingUrl = typeof response.url === "string" ? response.url.trim() : "";
      var mode = response.mode === "browse" ? "browse" : "story";
      var handoffId =
        typeof response.handoffId === "string" &&
        /^[A-Za-z0-9_-]{1,128}$/.test(response.handoffId.trim())
          ? response.handoffId.trim()
          : "";

      if (mode === "browse") {
        var current = parseFirstStoryUrlForMatch(location.href);
        var expectedHost =
          response.hostKind === "ao3" || response.hostKind === "ffn"
            ? response.hostKind
            : "";
        if (!current || !expectedHost || current.source !== expectedHost) {
          return;
        }
      } else if (!pendingUrl || !pendingFirstStoryMatchesCurrentPage(pendingUrl)) {
        if (!KERNEL_SESSION_ACTIVE) sendIosPendingFirstStoryClear();
        return;
      }
      if (handoffId) {
        announceArchivePageToBackground(handoffId);
      }
      if (KERNEL_SESSION_ACTIVE) {
        var workKey = getWorkKeyFromUrl();
        if (!workKey) return;
        if (
          !kernelPendingFirstStory ||
          kernelPendingFirstStory.workKey !== workKey ||
          kernelPendingFirstStory.handoffId !== handoffId
        ) {
          kernelPendingFirstStory = {
            workKey: workKey,
            handoffId: handoffId,
            automaticAttempted: false,
            commandInFlight: false,
          };
        }
        renderQuickAddButton(workKey);
        return;
      }
      handleFirstStoryFocusAdd(function (result) {
        if (result && result.ok) {
          sendIosPendingFirstStoryClear();
        }
      });
    } finally {
      if (KERNEL_SESSION_ACTIVE) {
        kernelFirstStoryLookupPending = false;
        var currentWorkKey = getWorkKeyFromUrl();
        if (currentWorkKey) renderQuickAddButton(currentWorkKey);
      }
    }
  };
  sendCollectorMessage(
    { type: TRACE_IOS_PENDING_FIRST_STORY_GET_MESSAGE },
    processResponse,
  );
}

function handleFirstStoryFocusAdd(sendResponse, attempt) {
  var workKey = getWorkKeyFromUrl();
  if (!workKey) {
    sendResponse({ ok: false, error: "unsupported_page" });
    return;
  }

  renderQuickAddButton(workKey);
  setTimeout(function () {
    var handle = findTraceStoryHandle(workKey);
    if (!handle) {
      if ((attempt || 0) < FIRST_STORY_FOCUS_MAX_ATTEMPTS) {
        handleFirstStoryFocusAdd(sendResponse, (attempt || 0) + 1);
        return;
      }
      sendResponse({ ok: false, error: "trace_control_not_found" });
      return;
    }

    focusFirstStoryTraceControl(handle);
    var state = handle.getAttribute("data-trace-story-handle-state");
    if (state === "status") {
      sendResponse({ ok: true, state: "already_saved" });
      return;
    }
    if (state === "adding") {
      if ((attempt || 0) < FIRST_STORY_FOCUS_MAX_ATTEMPTS) {
        handleFirstStoryFocusAdd(sendResponse, (attempt || 0) + 1);
        return;
      }
    }
    if (state !== "adding" && !firstStoryStateAllowsQuickAddRetry(state)) {
      sendResponse({
        ok: false,
        error: firstStoryControlErrorForState(state),
      });
      return;
    }

    var finished = false;
    var timeout = setTimeout(function () {
      if (finished) return;
      finished = true;
      sendResponse({ ok: false, error: "save_failed" });
    }, FIRST_STORY_SAVE_TIMEOUT_MS);
    sendQuickAddAction(handle, workKey, TRACE_THEMES.add, true, function (result) {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      if (result && result.ok) {
        focusFirstStoryTraceControl(handle);
        sendResponse({ ok: true, state: result.state || "saved" });
        return;
      }
      sendResponse({
        ok: false,
        error: (result && result.error) || "save_failed",
      });
    });
  }, FIRST_STORY_FOCUS_RETRY_MS);
}

function storyHiddenListsSite() {
  return isFFN() ? "FanFiction.net" : "AO3";
}

// On the story's own sheet, beside Close, a bare "Hide" reads as "hide
// this sheet", so it says where: "Hide in lists". Once hidden, the footer
// says so with an Undo (storyHiddenConfirmation).
function resetStoryHiddenPreferenceBtn(btn, hidden) {
  clearElement(btn);
  btn.className = "x-pbtn x-pbtn-ghost";
  btn.style.cssText = hidden
    ? storySheetPrimaryButtonCss() + ";flex:0 0 auto;margin-left:-8px"
    : storySheetGhostButtonCss() + ";flex:0 0 auto";
  btn.title = hidden
    ? "Show this story in lists on " + storyHiddenListsSite() + " again"
    : "Hide this story in lists on " + storyHiddenListsSite();
  if (hidden) {
    btn.textContent = "Undo";
    btn.setAttribute("aria-label", "Undo: show this story in " + storyHiddenListsSite() + " lists again");
  } else {
    btn.setAttribute("aria-label", "Hide this story in " + storyHiddenListsSite() + " lists");
    btn.appendChild(storySheetSvgIcon("eyeoff"));
    btn.appendChild(document.createTextNode("Hide in lists"));
  }
  btn.disabled = false;
  btn.setAttribute("data-trace-hidden-action", hidden ? "undo" : "hide");
  btn.removeAttribute("data-trace-connect-action");
  btn.removeAttribute("data-trace-connect-error");
  btn.removeAttribute("data-trace-connect-checking");
}

function storyHiddenConfirmation(btn) {
  var wrap = document.createElement("span");
  wrap.setAttribute("data-trace-hidden-confirmation", "1");
  wrap.style.cssText = "display:inline-flex;align-items:center;flex:0 0 auto;margin-left:auto;white-space:nowrap";
  var text = document.createElement("span");
  text.textContent = "Hidden from " + storyHiddenListsSite() + " lists";
  text.style.cssText = "font:400 calc(13px*var(--trace-page-scale,1))/1.35 " + TRACE_UI.font + ";color:var(--trace-page-secondary)";
  var dot = document.createElement("span");
  dot.setAttribute("aria-hidden", "true");
  dot.textContent = "·";
  dot.style.cssText = "padding:0 8px 0 6px;color:var(--trace-page-secondary)";
  wrap.appendChild(text);
  wrap.appendChild(dot);
  wrap.appendChild(btn);
  return wrap;
}

function updateOptimisticStoryHiddenPreference(workKey, entry, hidden) {
  var next = snapshotStoryEntry(entry);
  next.hidden = hidden === true;
  next.browsePreference = { hidden: hidden === true };
  next.status = entry && typeof entry.status === "string" ? entry.status : next.status;
  next.readerStatus = entry && typeof entry.readerStatus === "string" ? entry.readerStatus : next.readerStatus;
  if (entry && entry.entryId) next.entryId = entry.entryId;
  if (entry && entry.privateContext) next.privateContext = entry.privateContext;
  if (entry && entry.workMark) next.workMark = entry.workMark;
  optimisticStoryPageEntries[workKey] = next;
}

function bindStoryHiddenPreferenceAction(btn, workKey, entry) {
  var hidden = entry && entry.hidden === true;
  btn.addEventListener("click", function (e) {
    e.preventDefault();
    e.stopPropagation();
    if (btn.getAttribute("data-trace-connect-action") === "1") {
      setStoryHiddenPreferenceCheckingAction(btn);
      if (storyUsesArchiveConnect()) {
        requestStoryArchiveConnect(workKey, function (connected) {
          if (!connected) {
            setStoryHiddenPreferenceAuthAction(btn, btn.getAttribute("data-trace-connect-error") || "not_authenticated");
          }
        });
        return;
      }
      if (traceIsIosSafari()) followTraceAppLink(TRACE_IOS_APP_SETUP_URL);
      else openTraceUrlInBrowserTab(storyTraceOpenUrl(null, entry));
      setTimeout(function () {
        if (btn.getAttribute("data-trace-connect-checking") === "1") {
          setStoryHiddenPreferenceAuthAction(btn, btn.getAttribute("data-trace-connect-error") || "not_authenticated");
        }
      }, 3000);
      return;
    }

    var nextHidden = !hidden;
    if (storySheetMutationBlocked(btn)) return;
    setStorySheetControlPending(
      btn,
      true,
      nextHidden ? "Hiding…" : "Unhiding…",
    );
    btn.style.cssText = storySheetGhostButtonCss() + ";cursor:wait;color:var(--trace-page-secondary)";
    btn.textContent = "Saving…";
    btn.disabled = true;
    sendCollectorMessage(
      {
        type: "TRACE_SET_HIDDEN_WORK",
        payload: { key: workKey, hidden: nextHidden },
      },
      function (response) {
        if (!response) {
          setStorySheetControlPending(btn, false, "Couldn’t save that. Try again.");
          btn.style.cssText = storySheetGhostButtonCss() + ";cursor:pointer;color:var(--trace-page-warning)";
          btn.textContent = "Not saved";
          btn.disabled = false;
          setTimeout(function () {
            resetStoryHiddenPreferenceBtn(btn, hidden);
          }, 2500);
          return;
        }
        if (!response.ok) {
          if (response.error === "auth_expired" || response.error === "not_authenticated") {
            setStorySheetControlPending(btn, false, "Trace needs to reconnect before saving this preference.");
            setStoryHiddenPreferenceAuthAction(btn, response.error);
            return;
          }
          setStorySheetControlPending(
            btn,
            false,
            response.error === "rate_limited"
              ? "Trace is busy. Try again in a moment."
              : "Couldn’t save that. Try again.",
          );
          btn.style.cssText = storySheetGhostButtonCss() + ";cursor:pointer;color:var(--trace-page-warning)";
          btn.textContent = response.error === "rate_limited" ? "Wait" : "Not saved";
          btn.disabled = false;
          setTimeout(function () {
            resetStoryHiddenPreferenceBtn(btn, hidden);
          }, 2500);
          return;
        }
        setStorySheetControlPending(
          btn,
          false,
          nextHidden ? "Hidden from " + (isFFN() ? "FanFiction.net" : "AO3") + " lists." : "Shown in " + (isFFN() ? "FanFiction.net" : "AO3") + " lists again.",
        );
        updateOptimisticStoryHiddenPreference(workKey, entry, nextHidden);
        renderQuickAddButton(workKey);
      },
    );
  });
}

function setStoryHiddenPreferenceAuthAction(btn, error) {
  var expired = error === "auth_expired";
  btn.style.cssText = storySheetPrimaryButtonCss();
  btn.textContent = expired ? "Sign in" : "Connect";
  btn.title = storyUsesArchiveConnect()
    ? "Connect the extension to your Trace account"
    : expired ? "Open Trace to sign in again" : "Open Trace to connect the extension";
  btn.setAttribute("data-trace-connect-action", "1");
  btn.setAttribute("data-trace-connect-error", error || "not_authenticated");
  btn.removeAttribute("data-trace-connect-checking");
  btn.disabled = false;
}

function setStoryHiddenPreferenceCheckingAction(btn) {
  btn.style.cssText = storySheetGhostButtonCss() + ";cursor:wait;color:var(--trace-page-secondary)";
  btn.textContent = "Checking";
  btn.title = "Checking Trace connection";
  btn.setAttribute("data-trace-connect-checking", "1");
  btn.disabled = true;
}

function clearElement(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
}

function storyWorkMarkCopy(entry) {
  var mark = entry && entry.workMark;
  if (!mark) return null;
  var label = mark.kind === "hiatus" ? "Marked hiatus" : "Marked abandoned";
  var detail = null;
  if (mark.challenge) {
    if (mark.challenge.chapterDelta) {
      detail = mark.challenge.chapterDelta + (mark.challenge.chapterDelta === 1 ? " new chapter" : " new chapters") + " since you marked it.";
    } else if (mark.challenge.kind === "source-updated") {
      detail = "The story has been updated since you marked it.";
    } else {
      detail = "The chapter count has changed since you marked it.";
    }
  }
  return { label: label, detail: detail };
}

function appendStoryWorkMark(body, entry) {
  var copy = storyWorkMarkCopy(entry);
  if (!copy) return;
  var block = document.createElement("section");
  block.setAttribute("data-trace-work-mark", entry.workMark.kind);
  block.style.cssText = "display:block;margin-top:-6px;font:400 calc(13px*var(--trace-page-scale,1))/1.35 " + TRACE_UI.font + ";color:var(--trace-page-secondary)";
  var title = document.createElement("strong");
  title.textContent = copy.label;
  title.style.cssText = "font-weight:500;color:var(--trace-page-ink)";
  block.appendChild(title);
  if (copy.detail) {
    block.appendChild(document.createTextNode(" · " + copy.detail));
  }
  body.appendChild(block);
}

function renderStorySheet(sheet, view, workKey) {
  traceRefreshPageTokens();
  var wasOpen = sheet.getAttribute("data-trace-open") === "1";
  var wasPending = sheet.getAttribute("data-trace-modal-pending") === "1";
  var placement = sheet.getAttribute("data-trace-story-sheet-placement");
  var item = storySheetCurrentItem();
  sheet.className = "x x-sheet" + (placement === "bottom" ? " is-bottom" : "");
  var focused = document.activeElement;
  // Set here, cleared by focusStorySheet once focus is back on the chip:
  // a second redraw before then (the save's answer) must not forget it.
  if (
    focused && sheet.contains(focused) && focused.hasAttribute &&
    focused.hasAttribute(TRACE_STATUS_CHOICE_ATTR)
  ) {
    sheet.__traceStatusHadFocus = true;
  }
  clearElement(sheet);
  if (wasPending || (view.entry && view.entry.__traceStatusPending)) {
    sheet.setAttribute("data-trace-modal-pending", "1");
    sheet.setAttribute("aria-busy", "true");
  } else {
    sheet.removeAttribute("data-trace-modal-pending");
    sheet.removeAttribute("aria-busy");
  }

  var description = document.createElement("p");
  description.id = "trace-story-sheet-description";
  description.textContent = "Change your reading status or hide this story.";
  description.style.cssText = "position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap;border:0";
  sheet.appendChild(description);

  if (placement === "bottom") {
    var grab = createStoryBottomSheetGrabber();
    sheet.appendChild(grab);
    bindStoryBottomSheetDragClose(sheet, grab);
  }

  var header = document.createElement("div");
  header.className = "x-sheet-head";
  header.setAttribute("data-trace-management-header", "1");
  header.style.cssText = [
    "display:grid",
    "grid-template-columns:1fr auto",
    "gap:10px",
    "align-items:start",
    "padding:16px 16px 12px",
    "background:var(--trace-page-surface)",
  ].join(";");
  var headText = document.createElement("div");
  headText.style.cssText = "min-width:0";
  var title = document.createElement("div");
  title.className = "ti";
  title.id = "trace-story-sheet-title";
  title.tabIndex = -1;
  title.textContent = (item && item.t) || storyHeadline(view);
  title.style.cssText = "font:600 calc(17px*var(--trace-page-scale,1))/1.25 " + TRACE_UI.font + ";letter-spacing:0;color:var(--trace-page-ink);overflow-wrap:anywhere";
  var author = document.createElement("div");
  author.className = "au";
  author.textContent = storySheetBylineText(item);
  author.style.cssText = "margin-top:2px;font:400 calc(15px*var(--trace-page-scale,1))/1.35 " + TRACE_UI.font + ";color:var(--trace-page-secondary);overflow-wrap:anywhere";
  // The Trace mark, as on Trace's other page cards (P26).
  headText.appendChild(traceMarkEyebrow());
  headText.appendChild(title);
  if (author.textContent) headText.appendChild(author);
  var close = storySheetCloseButton();
  close.setAttribute(TRACE_STORY_SHEET_CLOSE_ATTR, "1");
  close.setAttribute("aria-label", "Close Trace sheet");
  close.addEventListener("click", function () {
    requestStorySheetClose(sheet);
  });
  header.appendChild(headText);
  header.appendChild(close);
  sheet.appendChild(header);

  var status = entryStatus(view.entry);
  var progress = progressDisplay(view.entry);
  if (!view.hasAuth) {
    var connect = document.createElement("div");
    connect.className = "x-sheet-connect";
    connect.style.cssText = "padding:4px 16px 12px;display:flex;flex-direction:column;gap:4px";
    var connectTitle = document.createElement("h4");
    connectTitle.textContent = storyHeadline(view);
    connectTitle.style.cssText = "margin:0;font:600 calc(15px*var(--trace-page-scale,1))/1.3 " + TRACE_UI.font + ";color:var(--trace-page-ink)";
    var connectCopy = document.createElement("p");
    connectCopy.textContent = storyCaption(view);
    connectCopy.style.cssText = "margin:0;font:400 calc(13px*var(--trace-page-scale,1))/1.4 " + TRACE_UI.font + ";color:var(--trace-page-secondary)";
    var connectOpen = document.createElement("a");
    connectOpen.className = "x-pbtn x-pbtn-primary";
    connectOpen.setAttribute("data-trace-open-trace", "1");
    if (!awaitingAppLink(view) && storyUsesArchiveConnect() &&
        !(view.authState && view.authState.state === "error")) {
      connectOpen = document.createElement("button");
      connectOpen.type = "button";
      connectOpen.className = "x-pbtn x-pbtn-primary";
      connectOpen.setAttribute("data-trace-story-connect", "1");
      connectOpen.textContent = storyArchiveConnectState === "connecting"
        ? "Connecting…"
        : needsReconnect(view.authState)
          ? "Reconnect"
          : "Connect";
      connectOpen.disabled = storyArchiveConnectState === "connecting";
      connectOpen.addEventListener("click", function (event) {
        event.preventDefault();
        event.stopPropagation();
        requestStoryArchiveConnect(workKey);
      });
    } else if (awaitingAppLink(view) ||
        (traceIsIosSafari() && view.authState && view.authState.state === "reconnect_required")) {
      connectOpen.href = TRACE_IOS_APP_SETUP_URL;
      connectOpen.textContent = "Open Trace app";
    } else {
      configureStoryTraceOpenLink(connectOpen, view.authState, view.entry);
      connectOpen.textContent = "Open Trace";
    }
    connectOpen.style.cssText = storySheetPrimaryButtonCss() + ";align-self:flex-start;margin-left:-8px";
    if (connectOpen.tagName === "A") bindTraceOpenLink(connectOpen);
    connect.appendChild(connectTitle);
    connect.appendChild(connectCopy);
    connect.appendChild(connectOpen);
    sheet.appendChild(connect);
    description.textContent = connectCopy.textContent;
    applySheetVisibility(sheet, wasOpen);
    return;
  }

  var body = document.createElement("div");
  body.className = "x-sheet-body";
  body.style.cssText = "padding:4px 16px 16px;display:flex;flex-direction:column;gap:14px;background:var(--trace-page-surface)";
  if (view.entry && view.entry.__traceAutoTrackError === "free_limit_reached") {
    var capacityTitle = document.createElement("h4");
    capacityTitle.textContent = "This story wasn’t added";
    capacityTitle.style.cssText = "margin:0;font:600 calc(17px*var(--trace-page-scale,1))/1.3 " + TRACE_UI.font + ";color:var(--trace-page-ink)";
    var capacityCopy = document.createElement("p");
    capacityCopy.textContent = "Your Library is full, and nothing you’ve saved is removed. To add more, remove a story or get Trace Unlimited.";
    capacityCopy.style.cssText = "margin:0;font:400 calc(13px*var(--trace-page-scale,1))/1.4 " + TRACE_UI.font + ";color:var(--trace-page-secondary)";
    body.appendChild(capacityTitle);
    body.appendChild(capacityCopy);
    sheet.appendChild(body);

    var capacityActions = document.createElement("div");
    capacityActions.className = "x-sheet-foot";
    capacityActions.style.cssText = "display:flex;flex-wrap:wrap;gap:4px 12px;padding:0 8px 10px";
    var capacityUpgrade = document.createElement("a");
    capacityUpgrade.className = "x-pbtn x-pbtn-primary";
    capacityUpgrade.setAttribute("data-trace-open-trace", "1");
    configureCapacityLink(capacityUpgrade, "upgrade");
    capacityUpgrade.textContent = "See Trace Unlimited";
    capacityUpgrade.style.cssText = storySheetPrimaryButtonCss();
    bindTraceOpenLink(capacityUpgrade);
    capacityActions.appendChild(capacityUpgrade);
    var capacityManage = document.createElement("a");
    capacityManage.className = "x-pbtn";
    capacityManage.setAttribute("data-trace-open-trace", "1");
    configureCapacityLink(capacityManage, "manage");
    capacityManage.textContent = "Open Library";
    capacityManage.style.cssText = storySheetPrimaryButtonCss();
    bindTraceOpenLink(capacityManage);
    capacityActions.appendChild(capacityManage);
    sheet.appendChild(capacityActions);
    applySheetVisibility(sheet, wasOpen);
    return;
  }
  appendReaderStatusChoices(body, view, workKey);
  var gridShown = !!(view.canMutate && view.entry && view.entry.entryId);
  var chapterNotSaved = storyChapterSaveFailed(view.entry);
  if (view.entry && view.entry.__traceAutoTrackError && !chapterNotSaved) {
    var autoError = view.entry.__traceAutoTrackError;
    var authFailure = autoError === "auth_expired" || autoError === "not_authenticated";
    body.appendChild(traceFailureLine(
      authFailure
        ? "This story wasn’t saved. Reconnect Trace, then try again."
        : "This story wasn’t saved. Trace couldn’t reach your Library.",
      { "data-trace-story-sheet-notice": "auto-track-error" },
    ));
  } else if (view.entry && view.entry.__traceStatusError && !gridShown) {
    body.appendChild(traceFailureLine("Status wasn’t changed. " + String(view.entry.__traceStatusError),
      { "data-trace-story-sheet-notice": "status-error" }));
  } else if (view.entry && view.entry.__traceStatusPending) {
    var pendingNotice = document.createElement("div");
    pendingNotice.setAttribute("data-trace-story-sheet-notice", "status-pending");
    pendingNotice.textContent = storyCaption(view) + "…";
    pendingNotice.style.cssText = "font:400 calc(13px*var(--trace-page-scale,1))/1.35 " + TRACE_UI.font + ";color:var(--trace-page-secondary)";
    body.appendChild(pendingNotice);
  }
  if (traceInPrivateBrowsing()) {
    var privateLine = document.createElement("div");
    privateLine.setAttribute("data-trace-story-sheet-notice", "private-browsing");
    privateLine.textContent = storyPrivateBrowsingLine(view.entry);
    privateLine.style.cssText = "font:400 calc(13px*var(--trace-page-scale,1))/1.35 " + TRACE_UI.font + ";color:var(--trace-page-secondary)";
    body.appendChild(privateLine);
  }

  var position = document.createElement("section");
  position.className = "x-pos";
  position.setAttribute("data-trace-story-position", "1");
  position.style.cssText = "display:grid;gap:7px;padding:12px 0;border-top:1px solid var(--trace-page-rule);border-bottom:1px solid var(--trace-page-rule)";
  var chapters = displayChaptersForStatus(status, view.entry && view.entry.chapters);
  var positionPercent = null;
  if (
    chapters &&
    typeof chapters.current === "number" &&
    typeof chapters.total === "number" &&
    chapters.total > 0
  ) {
    positionPercent = Math.max(0, Math.min(100, Math.round((chapters.current / chapters.total) * 100)));
  }
  var placeUnknown = !!status && status !== "SAVED" && !chapters;
  var positionTop = document.createElement("div");
  positionTop.className = "top";
  positionTop.style.cssText = "display:flex;align-items:baseline;justify-content:space-between;gap:10px";
  var positionValue = document.createElement("span");
  positionValue.className = "chap";
  positionValue.style.cssText = "font:500 calc(15px*var(--trace-page-scale,1))/1.25 " + TRACE_UI.font + ";letter-spacing:0;color:var(--trace-page-ink);font-variant-numeric:tabular-nums";
  var positionSmall = document.createElement("span");
  positionSmall.className = "sm";
  positionSmall.style.cssText = "font-weight:400;color:var(--trace-page-secondary)";
  var positionStatus = document.createElement("span");
  positionStatus.className = "pct";
  positionStatus.style.cssText = "font:400 calc(13px*var(--trace-page-scale,1))/1.2 " + TRACE_UI.font + ";color:var(--trace-page-secondary);text-align:right;font-variant-numeric:tabular-nums";
  if (chapters && typeof chapters.current === "number") {
    var positionBig = document.createElement("span");
    positionBig.className = "big";
    positionBig.textContent = "Chapter " + chapters.current;
    positionValue.appendChild(positionBig);
    positionValue.appendChild(document.createTextNode(" "));
    positionSmall.textContent = "of " + (chapters.total == null ? "?" : chapters.total);
    positionValue.appendChild(positionSmall);
  } else {
    positionValue.textContent =
      progress ||
      storySavedRecordPlace(view.entry) ||
      storyOpenedPlaceText(view.entry) ||
      (storyHasNoStatusYet(view.entry) ? "Opened on AO3" : placeUnknown ? "" : "Not started");
  }
  positionStatus.textContent = positionPercent == null ? "" : positionPercent + "%";
  positionTop.appendChild(positionValue);
  if (positionStatus.textContent) positionTop.appendChild(positionStatus);
  if (positionTop.textContent) position.appendChild(positionTop);
  var lastRead = storyLastReadText(view.entry);
  if (lastRead) {
    var positionWhen = document.createElement("div");
    positionWhen.className = "when";
    positionWhen.setAttribute("data-trace-story-last-read", "1");
    positionWhen.textContent = lastRead;
    positionWhen.style.cssText = "font:400 calc(13px*var(--trace-page-scale,1))/1.35 " + TRACE_UI.font + ";color:var(--trace-page-secondary)";
    position.appendChild(positionWhen);
  }
  if (chapterNotSaved) {
    // Quiet, under the place it didn't move: the story is still in the
    // Library, only this chapter is missing.
    var notSaved = document.createElement("div");
    notSaved.setAttribute("data-trace-story-sheet-notice", "chapter-not-saved");
    notSaved.textContent = storyChapterNotSavedText(view.entry, item && item.chn);
    notSaved.style.cssText = "font:400 calc(13px*var(--trace-page-scale,1))/1.35 " + TRACE_UI.font + ";color:var(--trace-page-secondary)";
    position.appendChild(notSaved);
  }
  var jump = view.canMutate
    ? storySheetChapterJump(view.entry, item && item.chn, item && item.cht)
    : null;
  var jumpUrl = jump ? storySheetChapterUrl(jump.chapter) : null;
  if (jumpUrl) {
    var jumpLink = document.createElement("a");
    jumpLink.href = jumpUrl;
    jumpLink.setAttribute("data-trace-chapter-jump", jump.kind);
    jumpLink.appendChild(document.createTextNode(storySheetChapterJumpLabel(jump)));
    var jumpChevron = createTraceChevronSvg();
    jumpChevron.setAttribute("aria-hidden", "true");
    jumpChevron.style.transform = "rotate(-90deg)";
    jumpLink.appendChild(jumpChevron);
    jumpLink.style.cssText = storySheetPrimaryButtonCss() + ";align-self:flex-start;justify-self:start;margin:-4px 0 -8px -8px;font-weight:600";
    position.appendChild(jumpLink);
  }
  if (position.childNodes.length) body.appendChild(position);
  if (!placeUnknown) traceReadingDecoratePosition(position, workKey);
  appendStoryWorkMark(body, view.entry);
  appendStoryCatchupAction(body, view, workKey);

  var meta = traceRecordWell();
  var wellHeaderCount = meta.childNodes.length;
  var privateContext = view.entry && view.entry.privateContext;
  appendStoryRatingControls(meta, view, workKey);
  if (!meta.querySelector("[data-trace-rating-control]")) {
    var statedRating = storyEntryRatingValue(view.entry);
    if (statedRating > 0) meta.appendChild(traceStatedRating(statedRating));
  }
  if (privateContext && privateContext.hasNotes) {
    meta.appendChild(storySheetNoteText(privateContext.notePreview || "Private note saved \u00b7 edit in Trace"));
  }
  if (privateContext && privateContext.tagCount) {
    var tags = document.createElement("span");
    tags.className = "tags";
    tags.style.cssText = "display:flex;flex:1;min-width:0;flex-wrap:wrap;column-gap:12px;row-gap:4px;text-align:left";
    if (privateContext.tags && privateContext.tags.length) {
      var visibleTags = visiblePrivateTags(privateContext);
      visibleTags.forEach(function (tag) {
        tags.appendChild(storySheetTagPill(tag, false));
      });
      if (privateContext.tagCount > visibleTags.length) {
        tags.appendChild(storySheetTagMore("+" + (privateContext.tagCount - visibleTags.length)));
      }
    } else {
      tags.appendChild(storySheetTagMore(
        privateContext.tagCount === 1 ? "1 private tag" : privateContext.tagCount + " private tags",
      ));
    }
    meta.appendChild(tags);
  }
  if (meta.childNodes.length > wellHeaderCount) body.appendChild(meta);
  sheet.appendChild(body);

  var actions = document.createElement("div");
  actions.className = "x-sheet-foot";
  actions.style.cssText = "display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:0 8px;padding:6px 8px 6px 8px;background:var(--trace-page-surface);border-top:1px solid var(--trace-page-rule)";
  var open = document.createElement("a");
  open.className = "x-pbtn x-pbtn-primary";
  open.setAttribute("data-trace-open-trace", "1");
  configureStoryTraceOpenLink(open, view.authState, view.entry);
  open.appendChild(document.createTextNode("Open in Trace"));
  open.appendChild(storySheetSvgIcon("open"));
  open.style.cssText = storySheetPrimaryButtonCss() + ";margin-right:auto";
  bindTraceOpenLink(open);
  actions.appendChild(open);

  if (view.hasAuth && !status && !(view.entry && view.entry.hidden)) {
    var addBtn = document.createElement("button");
    addBtn.className = "x-pbtn x-pbtn-ghost";
    addBtn.setAttribute(QUICK_ADD_ATTR, workKey);
    addBtn.type = "button";
    addBtn.textContent = "+ Add to Trace";
    addBtn.title = "Add to your Library";
    addBtn.style.cssText = storySheetPrimaryButtonCss() + ";flex:0 0 auto";
    addBtn.addEventListener("click", function (e) {
      e.preventDefault();
      e.stopPropagation();
      if (addBtn.disabled) return;
      sendQuickAddAction(addBtn, workKey, TRACE_THEMES.add, false);
    });
    actions.appendChild(addBtn);
  }
  if (view.canMutate) {
    var hiddenBtn = document.createElement("button");
    hiddenBtn.type = "button";
    var storyHidden = !!(view.entry && view.entry.hidden === true);
    resetStoryHiddenPreferenceBtn(hiddenBtn, storyHidden);
    bindStoryHiddenPreferenceAction(hiddenBtn, workKey, view.entry || {});
    actions.appendChild(storyHidden ? storyHiddenConfirmation(hiddenBtn) : hiddenBtn);
  }
  sheet.appendChild(actions);

  applySheetVisibility(sheet, wasOpen);
}

function finishQualifyAo3BodyElement() {
  var articles = qsa(
    document,
    [
      "#chapters .userstuff.module[role='article']",
      "#chapters .userstuff[role='article']",
      "#chapters [role='article'].userstuff",
    ].join(",")
  );
  if (articles.length) return articles[articles.length - 1];
  return one(document, "#chapters") || one(document, ".chapter[id^='chapter-']") || one(document, ".chapter");
}

function finishQualifyAo3FallbackEndElement(bodyEl) {
  var chapters = one(document, "#chapters");
  return chapters && chapters !== bodyEl ? chapters : null;
}

function finishQualifyAo3AnchorElement() {
  return finishQualifyAo3BodyElement();
}

function finishQualifyBodyElement() {
  if (isAO3()) return finishQualifyAo3BodyElement();
  if (isFFN()) {
    return one(document, "#storytextp") || one(document, "#storycontent");
  }
  return null;
}

function finishQualifyAnchorElement() {
  if (isAO3()) return finishQualifyAo3AnchorElement();
  if (isFFNDesktop()) return one(document, "#storytextp") || finishQualifyBodyElement();
  if (isFFNMobile()) {
    var content = one(document, "#storycontent");
    return (content && content.parentElement) || content || finishQualifyBodyElement();
  }
  return null;
}

function finishQualifyPostedChapterCount(item) {
  if (!item) return null;
  var published = Number(item.chPub);
  if (Number.isSafeInteger(published) && published > 0) return published;
  var total = Number(item.cht);
  if (Number.isSafeInteger(total) && total > 0) return total;
  return null;
}

function finishQualifyCurrentChapterCount(item) {
  var current = Number(item && item.chn);
  if (!Number.isSafeInteger(current) || current <= 0) return null;
  return current;
}

function finishQualifyIsLastPostedChapter(item) {
  var current = finishQualifyCurrentChapterCount(item);
  var posted = finishQualifyPostedChapterCount(item);
  return current != null && posted != null && current === posted;
}

function finishQualifySourceWorkState(item) {
  var raw = String((item && (item.s || item.cmp)) || "").trim().toLowerCase();
  if (raw === "complete") return "complete";
  if (raw === "wip") return "wip";
  if (raw === "hiatus" || raw === "on_hiatus" || raw === "paused") return "hiatus";
  return null;
}

function finishQualifySessionKey(workKey, entryId, item) {
  return [
    workKey,
    entryId || "no-entry",
    finishQualifyCurrentChapterCount(item) || "x",
    finishQualifyPostedChapterCount(item) || "x",
  ].join(":");
}

function finishQualifyWasDismissed(key) {
  try {
    var raw = window.sessionStorage && window.sessionStorage.getItem(FINISH_QUALIFY_DISMISS_KEY);
    if (!raw) return false;
    var parsed = JSON.parse(raw);
    return !!(parsed && parsed[key]);
  } catch (_) {
    return false;
  }
}

function finishQualifyForgetDismissed(workKey) {
  try {
    var raw = window.sessionStorage && window.sessionStorage.getItem(FINISH_QUALIFY_DISMISS_KEY);
    if (!raw) return;
    var parsed = JSON.parse(raw);
    Object.keys(parsed).forEach(function (key) {
      if (key.indexOf(workKey + ":") === 0) delete parsed[key];
    });
    window.sessionStorage.setItem(FINISH_QUALIFY_DISMISS_KEY, JSON.stringify(parsed));
  } catch (_) {
  }
}

// Where the page is in its text: at the start, already past it, or neither.
function storyTextPosition() {
  var bodyEl = finishQualifyBodyElement();
  if (!bodyEl) return null;
  var firstEl = (isAO3() && isAo3EntireWorkView() && one(document, "#chapters")) || bodyEl;
  var top = firstEl.getBoundingClientRect().top;
  if (top >= 0) return "start";
  return bodyEl.getBoundingClientRect().bottom <= window.innerHeight + 60 || top < -window.innerHeight ? "past" : null;
}

function storyRereadHeld(workKey) {
  return storyRereadHeldOn[workKey] === location.pathname;
}

function dropStoryWatch(states, workKey) {
  var state = states[workKey];
  if (state && typeof state.cleanup === "function") state.cleanup();
  delete states[workKey];
}

// A new read counts from the start, not from where the last one got to.
function startStoryWatchesAgain(workKey) {
  dropStoryWatch(finishQualifyEvidenceState, workKey);
  dropStoryWatch(readingEvidenceState, workKey);
  dropStoryWatch(chapterOneReadState, workKey);
  if (autoTrackHold) {
    autoTrackHold = null;
    setStoryAutoTrackHeld(workKey, null);
  }
  if (entireWorkChapterWatch && typeof entireWorkChapterWatch.cleanup === "function") entireWorkChapterWatch.cleanup();
  entireWorkChapterWatch = null;
  var story = collectStoryForAutoTrack();
  if (story) watchEntireWorkChapters(story);
}

// The reader took this story off Finished here. A new read counts once they're
// back at the start of the page, not from wherever they'd scrolled to.
function storyLeftFinished(workKey, entryId, answer) {
  finishQualifyClearFlow(workKey, true);
  finishQualifyRemoveDone(workKey);
  finishQualifyForgetDismissed(workKey);
  dropStoryWatch(finishQualifyEvidenceState, workKey);
  var past = storyTextPosition() === "past";
  if (answer === "didNotFinish") {
    var item = past ? storySheetCurrentItem() : null;
    if (item) finishQualifyRememberDismissed(finishQualifySessionKey(workKey, entryId, item));
    return;
  }
  if (past) storyRereadHeldOn[workKey] = location.pathname;
  startStoryWatchesAgain(workKey);
  if (!past) return;
  window.addEventListener("scroll", function onScroll() {
    if (storyTextPosition() !== "start") return;
    window.removeEventListener("scroll", onScroll);
    delete storyRereadHeldOn[workKey];
    startStoryWatchesAgain(workKey);
    renderQuickAddButton(workKey);
  }, { passive: true });
}

function finishQualifyRememberDismissed(key) {
  try {
    if (!window.sessionStorage) return;
    var raw = window.sessionStorage.getItem(FINISH_QUALIFY_DISMISS_KEY);
    var parsed = raw ? JSON.parse(raw) : {};
    parsed[key] = Date.now();
    window.sessionStorage.setItem(FINISH_QUALIFY_DISMISS_KEY, JSON.stringify(parsed));
  } catch (_) {
  }
}

function finishQualifySignalPayload(decision, state, workState) {
  var entryId = decision && decision.entry && decision.entry.entryId;
  var chapter = finishQualifyCurrentChapterCount(decision && decision.item);
  var total = finishQualifyPostedChapterCount(decision && decision.item);
  if (!entryId || chapter == null || total == null) return null;
  var payload = {
    entryId: entryId,
    workKey: decision.workKey,
    source: isAO3() ? "ao3" : "ffn",
    chapter: chapter,
    total: total,
    state: state,
  };
  if (state === "resolved") {
    payload.workStatus = workState;
    payload.resolutionSource = decision.requiresWorkStateChoice ? "reader" : "source";
  }
  return payload;
}

function finishQualifySignalResult(response) {
  var result = null;
  if (
    response &&
    response.command &&
    response.command.kind === "acknowledged" &&
    typeof response.command.state === "string"
  ) {
    result = response.command;
  } else if (response && response.data && typeof response.data.state === "string") {
    result = response.data;
  }
  if (
    !result ||
    (result.state !== "open" && result.state !== "resolved" && result.state !== "ignored")
  ) {
    return null;
  }
  return {
    state: result.state,
    eventId: typeof result.eventId === "string" ? result.eventId : null,
    workKey:
      result.workKey === null
        ? null
        : typeof result.workKey === "string"
          ? result.workKey
          : undefined,
    entry:
      result.entry === null
        ? null
        : result.entry && typeof result.entry === "object"
          ? result.entry
          : undefined,
  };
}

function sendFinishQualifySignal(decision, state, workState, done) {
  var payload = finishQualifySignalPayload(decision, state, workState);
  if (!payload) {
    if (typeof done === "function") done(false, "invalid_request");
    return;
  }
  var message = {
    type: "TRACE_FINISH_QUALIFICATION_SIGNAL",
    payload: payload,
  };
  if (typeof decision.binding === "string") message.binding = decision.binding;
  sendCollectorMessage(message, function (response) {
      if (response && response.ok !== true && response.error === "stale") {
        rerenderStoryHandleForWorkKey(decision.workKey);
      }
      if (typeof done !== "function") return;
      if (!response || response.ok !== true) {
        done(false, response && response.error, response);
        return;
      }
      var result = finishQualifySignalResult(response);
      if (!result) {
        done(false, "confirmation_missing");
        return;
      }
      done(true, result);
    },
  );
}

function finishQualifyResultMatchesDecision(decision, result) {
  var entry = result && result.entry;
  var expectedEntryId = decision && decision.entry && decision.entry.entryId;
  if (!expectedEntryId) return false;
  if (
    result &&
    (result.state === "resolved" || result.state === "ignored") &&
    result.workKey === null &&
    result.entry === null
  ) {
    return true;
  }
  if (!entry || typeof entry !== "object") return false;
  if (entry.entryId !== expectedEntryId) return false;
  return !result.workKey || result.workKey === decision.workKey;
}

function refreshFinishQualifyProjection(decision, result) {
  if (!finishQualifyResultMatchesDecision(decision, result)) return false;
  delete storyAskWhenRead[decision.workKey];
  var entry = result.entry;

  if (entry === null && result.workKey === null) {
    renderQuickAddButton(decision.workKey);
    return true;
  }

  if (KERNEL_SESSION_ACTIVE) {
    renderQuickAddButton(decision.workKey);
    return true;
  }

  writeConfirmedOverlayEntryForStory(
    decision.workKey,
    clearStoryOverlayTransientState(snapshotStoryEntry(entry)),
    function () {
      if (getWorkKeyFromUrl() === decision.workKey) {
        renderQuickAddButton(decision.workKey);
      }
    },
    decision.accountId || null,
  );
  return true;
}

// The status an answer leads to: "Finished" or "Caught up".
function finishQualifyTargetLabel(workState) {
  return workState === "complete" || workState === "abandoned" ? "Finished" : "Caught up";
}

// A failure that names what didn't happen ("Couldn’t mark this Finished"),
// not a vague "Couldn’t update".
function finishQualifyFailureCopy(error, workState) {
  var specific = readerStatusChoiceErrorCopy(error);
  if (specific !== readerStatusChoiceErrorCopy(null)) return specific;
  return "Couldn’t mark this " + finishQualifyTargetLabel(workState) + ". Try again.";
}

// Trace kept the answer and sends it when it can reach the Library.
function finishQualifyWaitingCopy(workState) {
  var label = finishQualifyTargetLabel(workState);
  var offline = false;
  try {
    offline = typeof navigator !== "undefined" && navigator.onLine === false;
  } catch (_) {
    offline = false;
  }
  if (offline) {
    return {
      title: "You’re offline",
      message: "Trace will mark this " + label + " when you’re back online.",
    };
  }
  return {
    title: "Couldn’t reach Trace",
    message: "Trace will mark this " + label + " as soon as it can.",
  };
}

function sendFinishQualifyResolution(decision, workState, done) {
  if (!decision.entry || !decision.entry.entryId) {
    done(false, finishQualifyFailureCopy(null, workState));
    return;
  }
  sendFinishQualifySignal(
    decision,
    "resolved",
    workState,
    function (ok, result, response) {
      if (!ok && response && response.queued === true) {
        done(false, null, null, { queued: true, copy: finishQualifyWaitingCopy(workState) });
        return;
      }
      if (!ok || !result || (result.state !== "resolved" && result.state !== "ignored")) {
        done(false, finishQualifyFailureCopy(ok ? "confirmation_missing" : result, workState), null, {
          // Worth sending again when the page comes back online.
          retryable: !ok && (!result || result === "unavailable" || result === "rate_limited"),
        });
        return;
      }
      if (!finishQualifyResultMatchesDecision(decision, result)) {
        done(false, finishQualifyFailureCopy("confirmation_missing", workState));
        return;
      }
      done(true, null, result);
    },
  );
}

function finishQualifyPageCandidate(workKey) {
  var item = storySheetCurrentItem();
  if (!item || item.ctx !== "story" || !finishQualifyIsLastPostedChapter(item)) return null;
  var sourceWorkState = finishQualifySourceWorkState(item);
  var anchorEl = finishQualifyAnchorElement();
  var bodyEl = finishQualifyBodyElement();
  if (!anchorEl || !bodyEl) return null;
  return {
    workKey: workKey,
    item: item,
    sourceWorkState: sourceWorkState,
    requiresWorkStateChoice: !sourceWorkState,
    anchorEl: anchorEl,
    bodyEl: bodyEl,
    fallbackEndEl: isAO3() ? finishQualifyAo3FallbackEndElement(bodyEl) : null,
  };
}

function finishQualifyEvidenceSignature(candidate) {
  if (!candidate || !candidate.item) return "";
  return [
    candidate.workKey,
    candidate.item.src || "unknown",
    candidate.item.u || location.href,
    finishQualifyCurrentChapterCount(candidate.item),
    finishQualifyPostedChapterCount(candidate.item),
  ].join(":");
}

function ensureFinishQualifyEvidenceWatch(workKey) {
  var candidate = finishQualifyPageCandidate(workKey);
  if (
    !candidate ||
    !window.TraceFinishQualify ||
    typeof window.TraceFinishQualify.onReachEnd !== "function"
  ) return null;

  var signature = finishQualifyEvidenceSignature(candidate);
  var current = finishQualifyEvidenceState[workKey];
  if (current && current.signature === signature) return current;
  if (current && typeof current.cleanup === "function") current.cleanup();

  var state = {
    signature: signature,
    reached: false,
    cleanup: null,
    subscribers: [],
  };
  finishQualifyEvidenceState[workKey] = state;
  var cleanup = watchFinishQualifyEnd(candidate, function () {
    if (finishQualifyEvidenceState[workKey] !== state || state.reached) return;
    state.reached = true;
    state.cleanup = null;
    var subscribers = state.subscribers.slice();
    state.subscribers.length = 0;
    subscribers.forEach(function (subscriber) {
      subscriber();
    });
  });
  if (finishQualifyEvidenceState[workKey] === state && !state.reached) {
    state.cleanup = cleanup;
  } else if (typeof cleanup === "function") {
    cleanup();
  }
  return state;
}

function waitForFinishQualifyEvidence(workKey, onReachEnd) {
  var evidence = ensureFinishQualifyEvidenceWatch(workKey);
  if (!evidence) return function () {};
  if (evidence.reached) {
    onReachEnd();
    return function () {};
  }
  evidence.subscribers.push(onReachEnd);
  return function () {
    var index = evidence.subscribers.indexOf(onReachEnd);
    if (index >= 0) evidence.subscribers.splice(index, 1);
  };
}

function finishQualifyDecision(view, workKey) {
  var entry = view && view.entry;
  if (!view || !view.hasAuth || !view.canMutate || !entry || !entry.entryId) return null;
  if (storyRereadHeld(workKey)) return null;
  var candidate = finishQualifyPageCandidate(workKey);
  if (!candidate) return null;
  var status = canonicalReaderStatus(entryStatus(entry));
  if (status === "FINISHED" || status === "DROPPED") return null;
  if (status === "CAUGHT_UP" && candidate.sourceWorkState !== "complete") return null;
  return Object.assign({}, candidate, {
    entry: entry,
    accountId: view.accountId || null,
    binding: typeof storyAccountBinding === "string" ? storyAccountBinding : null,
    sessionKey: finishQualifySessionKey(workKey, entry.entryId, candidate.item),
  });
}

function watchFinishQualifyEnd(decision, onReachEnd) {
  var elements = [decision.bodyEl];
  if (
    decision.fallbackEndEl &&
    decision.fallbackEndEl !== decision.bodyEl
  ) {
    elements.push(decision.fallbackEndEl);
  }
  var cleanups = [];
  var reached = false;

  function cleanupAll() {
    while (cleanups.length) {
      var cleanup = cleanups.pop();
      if (typeof cleanup === "function") cleanup();
    }
  }

  function settleReach() {
    if (reached) return;
    reached = true;
    cleanupAll();
    onReachEnd();
  }

  for (var i = 0; i < elements.length; i += 1) {
    if (reached) break;
    var cleanup = window.TraceFinishQualify.onReachEnd(elements[i], settleReach);
    if (typeof cleanup !== "function") continue;
    if (reached) cleanup();
    else cleanups.push(cleanup);
  }

  return cleanupAll;
}

function finishQualifyRemoveBand(workKey) {
  if (finishQualifyBandState[workKey] && typeof finishQualifyBandState[workKey].remove === "function") {
    finishQualifyBandState[workKey].remove();
  }
  finishQualifyBandState[workKey] = null;
}

function finishQualifyClearFlow(workKey, removeBand) {
  var current = finishQualifyWatchState[workKey];
  if (current && typeof current.cleanup === "function") current.cleanup();
  finishQualifyWatchState[workKey] = null;
  if (removeBand !== false) finishQualifyRemoveBand(workKey);
}

function finishQualifySettleFlow(workKey, flowState, removeBand) {
  if (!finishQualifyFlowIsCurrent(workKey, flowState)) return false;
  if (typeof flowState.cleanup === "function") flowState.cleanup();
  flowState.cleanup = null;
  flowState.settled = true;
  if (removeBand !== false) finishQualifyRemoveBand(workKey);
  return true;
}

function finishQualifyFlowIsCurrent(workKey, flowState) {
  return (
    !!flowState &&
    finishQualifyWatchState[workKey] === flowState &&
    getWorkKeyFromUrl() === workKey
  );
}

function finishQualifyStoryDescriptor(decision) {
  return {
    src: storySheetSourceLine(),
    title: decision.item.t,
    chapter: finishQualifyCurrentChapterCount(decision.item),
    total: finishQualifyPostedChapterCount(decision.item),
  };
}

function finishQualifyRemoveDone(workKey) {
  var current = finishQualifyDoneState[workKey];
  if (current && typeof current.remove === "function") current.remove();
  finishQualifyDoneState[workKey] = null;
}

function finishQualifyPreviousStatus(decision) {
  var status = entryStatus(decision && decision.entry);
  if (
    status &&
    TRACE_READER_STATUS_CHOICES.indexOf(status) >= 0 &&
    status !== "FINISHED" &&
    status !== "DROPPED"
  ) {
    return status;
  }
  return "READING";
}

function undoFinishQualify(decision, workKey, previousStatus, undoneStatus, controls) {
  var entryId = decision && decision.entry && decision.entry.entryId;
  if (!entryId || getWorkKeyFromUrl() !== workKey) {
    controls.fail("This page changed. Open Trace to change the status.");
    return;
  }
  finishQualifyRememberDismissed(decision.sessionKey);
  sendCollectorMessage(
    {
      type: "TRACE_SET_READER_STATUS",
      payload: Object.assign(
        { workKey: workKey, entryId: entryId, status: previousStatus },
        undoneStatus === "FINISHED" ? { leaveFinished: "didNotFinish" } : {},
      ),
    },
    function (response) {
      if (!response || !response.ok) {
        var generic = "Couldn’t undo. Try again.";
        var specific = readerStatusChoiceErrorCopy(response && response.error);
        controls.fail(specific === readerStatusChoiceErrorCopy(null) ? generic : specific);
        return;
      }
      updateOptimisticReaderStatus(workKey, previousStatus);
      var tokens = TRACE_STATUS_TOKENS[previousStatus];
      controls.resolve(readerStatusChoiceLabel(previousStatus), tokens && tokens.accent);
      renderQuickAddButton(workKey);
    },
  );
}

// Undo for a confirmed finish: puts back the status the story had before.
function finishQualifyUndoOptions(decision, workKey, result) {
  var authoritativeStatus = entryStatus(result && result.entry);
  var previousStatus = finishQualifyPreviousStatus(decision);
  if (!authoritativeStatus || previousStatus === authoritativeStatus) return null;
  return {
    previousLabel: readerStatusChoiceLabel(previousStatus),
    onUndo: function (controls) {
      undoFinishQualify(decision, workKey, previousStatus, authoritativeStatus, controls);
    },
  };
}

// The answer is kept by Trace; the background says when it's sent (or dropped).
function finishQualifyNoteWaiting(decision, view, workKey, flowState) {
  finishQualifyWaitingState[workKey] = { decision: decision, view: view, flowState: flowState };
  if (typeof flowState.cleanup === "function") flowState.cleanup();
  flowState.cleanup = null;
  flowState.settled = true;
}

function showFinishQualifyWaiting(decision, view, workKey, flowState, copy) {
  if (
    !finishQualifyFlowIsCurrent(workKey, flowState) ||
    !window.TraceFinishQualify ||
    typeof window.TraceFinishQualify.waiting !== "function"
  ) return;
  finishQualifyRememberDismissed(decision.sessionKey);
  finishQualifyRemoveBand(workKey);
  traceRefreshPageTokens();
  finishQualifyBandState[workKey] = window.TraceFinishQualify.waiting({
    anchorEl: decision.anchorEl,
    align: isAO3() ? "start" : "center",
    story: finishQualifyStoryDescriptor(decision),
    title: copy && copy.title,
    message: copy && copy.message,
  });
  finishQualifyNoteWaiting(decision, view, workKey, flowState);
}

// Background → page: a kept answer for this story was sent (finish: its
// acknowledgement) or dropped because the status changed elsewhere (finish: null).
function applyFinishWaitingCleared(workKey, finish) {
  var waiting = finishQualifyWaitingState[workKey];
  if (!waiting) return false;
  delete finishQualifyWaitingState[workKey];
  if (!finishQualifyFlowIsCurrent(workKey, waiting.flowState)) return false;
  var result = finish ? finishQualifySignalResult({ ok: true, command: finish }) : null;
  finishQualifyRemoveBand(workKey);
  if (
    result &&
    finishQualifyResultMatchesDecision(waiting.decision, result) &&
    refreshFinishQualifyProjection(waiting.decision, result)
  ) {
    if (result.state === "resolved" && result.entry) {
      showFinishQualifyDone(waiting.decision, waiting.view, workKey, result);
    }
  }
  return true;
}

// Back online: an answer that failed (and wasn't kept) is sent again.
function retryFinishQualifyOnline() {
  var workKey = null;
  try {
    workKey = getWorkKeyFromUrl();
  } catch (_) {
    workKey = null;
  }
  if (!workKey || finishQualifyWaitingState[workKey]) return;
  var flowState = finishQualifyWatchState[workKey];
  if (!flowState || flowState.retryOnline !== true) return;
  var band = finishQualifyBandState[workKey];
  if (band && typeof band.retry === "function") {
    flowState.retryOnline = false;
    band.retry();
  }
}

function installFinishQualifyOnlineRetry() {
  if (finishQualifyOnlineRetryInstalled) return;
  finishQualifyOnlineRetryInstalled = true;
  try {
    window.addEventListener("online", retryFinishQualifyOnline);
  } catch (_) {
  }
}

function showFinishQualifyDone(decision, view, workKey, result) {
  if (!window.TraceFinishQualify) return;
  var authoritativeStatus = entryStatus(result && result.entry);
  var kind = authoritativeStatus === "FINISHED" ? "finished" : "caughtup";
  var previousStatus = finishQualifyPreviousStatus(decision);
  var openInTrace = function () {
    openStoryInTrace(view.authState, decision.entry);
  };
  traceRefreshPageTokens();
  if (typeof window.TraceFinishQualify.done !== "function") {
    if (typeof window.TraceFinishQualify.toast === "function") {
      window.TraceFinishQualify.toast({
        kind: kind,
        story: finishQualifyStoryDescriptor(decision),
        onOpenInTrace: openInTrace,
      });
    }
    return;
  }
  var options = {
    anchorEl: decision.anchorEl,
    align: isAO3() ? "start" : "center",
    kind: kind,
    story: finishQualifyStoryDescriptor(decision),
    previousLabel: readerStatusChoiceLabel(previousStatus),
    onOpenInTrace: openInTrace,
  };
  var undo = finishQualifyUndoOptions(decision, workKey, result);
  if (undo) options.onUndo = undo.onUndo;
  finishQualifyRemoveDone(workKey);
  finishQualifyDoneState[workKey] = window.TraceFinishQualify.done(options);
  traceReadingAttachEndCard(finishQualifyDoneState[workKey], decision, workKey, kind, result);
}

// Reading extras live in trace-reading.js (your place in a chapter, your
// pace, the card under the last line). The page works the same without it.
function traceReading() {
  var reading = window.TraceReading;
  return reading && typeof reading === "object" ? reading : null;
}

function traceReadingStoryView(view, workKey) {
  var reading = traceReading();
  if (!reading || typeof reading.storyView !== "function") return;
  var entry = view && view.entry;
  var chapters = entry && entry.chapters;
  reading.storyView({
    workKey: workKey,
    status: entryStatus(entry),
    chapters: chapters ? { current: chapters.current, total: chapters.total } : null,
    readAgain: storyReadAgain(view, workKey),
  });
}

function storyReadAgain(view, workKey) {
  var entry = view && view.entry;
  if (
    !entry || !entry.entryId || entryStatus(entry) !== "FINISHED" ||
    !view.hasAuth || !view.canMutate || tracePageManualMode() || traceSavesNothingHere()
  ) return null;
  return function (done) {
    sendCollectorMessage(
      {
        type: "TRACE_SET_READER_STATUS",
        payload: { workKey: workKey, entryId: entry.entryId, status: "READING", leaveFinished: "readAgain" },
      },
      function (response) {
        if (!response || !response.ok) {
          done(readerStatusChoiceErrorCopy(response && response.error));
          return;
        }
        updateOptimisticReaderStatus(workKey, "READING");
        takeStoryRereadPlace(workKey, entry, response);
        storyLeftFinished(workKey, entry.entryId, "readAgain");
        done(null);
        renderQuickAddButton(workKey);
      },
    );
  };
}

function traceReadingDecoratePosition(position, workKey) {
  var reading = traceReading();
  if (reading && typeof reading.decorateSheetPosition === "function") {
    reading.decorateSheetPosition(position, workKey);
  }
}

function traceReadingAttachEndCard(handle, decision, workKey, kind, result) {
  var reading = traceReading();
  var entry = (result && result.entry && result.entry.entryId ? result.entry : null) || decision.entry;
  if (!reading || typeof reading.attachEndCard !== "function" || !handle || !handle.node) return;
  if (!entry || !entry.entryId) return;
  reading.attachEndCard(handle.node, {
    kind: kind,
    workKey: workKey,
    rating: storyEntryRatingValue(entry) || storyEntryRatingValue(decision.entry),
    rate: function (rating, done) {
      if (getWorkKeyFromUrl() !== workKey) {
        done(false);
        return;
      }
      sendCollectorMessage(
        {
          type: "TRACE_PATCH_LIBRARY_ENTRY",
          payload: { workKey: workKey, entryId: entry.entryId, patch: { rating: rating } },
        },
        function (response) {
          var ok = !!(response && response.ok);
          if (ok) {
            entry.rating = rating;
            applyOptimisticLibraryEntryPatch(workKey, entry, { rating: rating });
          }
          done(ok);
        },
      );
    },
  });
}

function mountFinishQualifyBand(decision, view, workKey, flowState) {
  if (!finishQualifyFlowIsCurrent(workKey, flowState)) return;
  finishQualifyRemoveBand(workKey);
  traceRefreshPageTokens();
  installFinishQualifyOnlineRetry();
  finishQualifyBandState[workKey] = window.TraceFinishQualify.mount({
    anchorEl: decision.anchorEl,
    placement: "inline",
    align: isAO3() ? "start" : "center",
    story: finishQualifyStoryDescriptor(decision),
    onQualify: function (workState, controls) {
      if (!finishQualifyFlowIsCurrent(workKey, flowState)) {
        if (controls && typeof controls.fail === "function") {
          controls.fail("This page changed. Reopen the story and try again.");
        }
        return false;
      }
      sendFinishQualifyResolution(decision, workState, function (ok, message, result, waiting) {
        if (!finishQualifyFlowIsCurrent(workKey, flowState)) return;
        if (!ok && waiting && waiting.queued && controls && typeof controls.wait === "function") {
          finishQualifyRememberDismissed(decision.sessionKey);
          controls.wait(waiting.copy);
          finishQualifyNoteWaiting(decision, view, workKey, flowState);
          return;
        }
        if (ok) {
          finishQualifyRememberDismissed(decision.sessionKey);
          if (result && result.state === "resolved" && result.entry && controls && typeof controls.resolve === "function") {
            controls.resolve(finishQualifyUndoOptions(decision, workKey, result));
            finishQualifyRemoveDone(workKey);
            finishQualifyDoneState[workKey] = finishQualifyBandState[workKey];
            finishQualifyBandState[workKey] = null;
          } else {
            finishQualifyRemoveBand(workKey);
          }
          finishQualifySettleFlow(workKey, flowState, false);
          refreshFinishQualifyProjection(decision, result);
        } else if (controls && typeof controls.fail === "function") {
          flowState.retryOnline = !!(waiting && waiting.retryable);
          controls.fail(message);
        }
      });
      return false;
    },
    onDismiss: function () {
      finishQualifyRememberDismissed(decision.sessionKey);
      finishQualifyClearFlow(workKey, false);
      finishQualifyBandState[workKey] = null;
    },
    onOpenInTrace: function () {
      openStoryInTrace(view.authState, decision.entry);
    },
  });
}

// The card's title already says what failed; its line says what to do.
function finishQualifyRecoveryMessage(decision, message, again) {
  if (message && message !== finishQualifyFailureCopy(null, decision.sourceWorkState)) return message;
  return again ? "Your status wasn’t changed. Try again or open Trace." : "Your status wasn’t changed.";
}

function mountFinishQualifyRecovery(decision, view, workKey, flowState, message) {
  if (
    !finishQualifyFlowIsCurrent(workKey, flowState) ||
    !window.TraceFinishQualify ||
    typeof window.TraceFinishQualify.recovery !== "function"
  ) return;
  finishQualifyRemoveBand(workKey);
  traceRefreshPageTokens();
  installFinishQualifyOnlineRetry();
  finishQualifyBandState[workKey] = window.TraceFinishQualify.recovery({
    anchorEl: decision.anchorEl,
    align: isAO3() ? "start" : "center",
    story: finishQualifyStoryDescriptor(decision),
    title: "Couldn’t mark this " + finishQualifyTargetLabel(decision.sourceWorkState),
    message: finishQualifyRecoveryMessage(decision, message),
    onRetry: function (controls) {
      if (!finishQualifyFlowIsCurrent(workKey, flowState)) {
        controls.fail("This page changed. Reopen the story and try again.");
        return;
      }
      sendFinishQualifyResolution(
        decision,
        decision.sourceWorkState,
        function (ok, nextMessage, result, waiting) {
          if (!finishQualifyFlowIsCurrent(workKey, flowState)) return;
          if (!ok && waiting && waiting.queued && typeof controls.wait === "function") {
            finishQualifyRememberDismissed(decision.sessionKey);
            controls.wait(waiting.copy);
            finishQualifyNoteWaiting(decision, view, workKey, flowState);
            return;
          }
          if (!ok || !result) {
            flowState.retryOnline = !!(waiting && waiting.retryable);
            controls.fail(finishQualifyRecoveryMessage(decision, nextMessage, true));
            return;
          }
          controls.resolve();
          finishQualifyBandState[workKey] = null;
          finishQualifyRememberDismissed(decision.sessionKey);
          finishQualifySettleFlow(workKey, flowState, false);
          refreshFinishQualifyProjection(decision, result);
          if (result.state === "resolved" && result.entry) showFinishQualifyDone(decision, view, workKey, result);
        },
      );
    },
    onOpenInTrace: function () {
      openStoryInTrace(view.authState, decision.entry);
    },
  });
}

function setupFinishQualify(view, workKey) {
  // Private Browsing: a story isn't marked Finished on its own either.
  if (traceSavesNothingHere()) return;
  var decision = finishQualifyDecision(view, workKey);
  var signature = decision
    ? [
        decision.sessionKey,
        decision.sourceWorkState || "unknown",
        decision.accountId || "account-scoped",
      ].join(":")
    : "";
  if (finishQualifyWatchState[workKey] && finishQualifyWatchState[workKey].signature === signature) return;
  finishQualifyClearFlow(workKey, true);
  if (!decision || finishQualifyWasDismissed(decision.sessionKey)) return;
  if (!window.TraceFinishQualify || typeof window.TraceFinishQualify.onReachEnd !== "function") return;

  finishQualifyGeneration += 1;
  var watchState = {
    signature: signature,
    generation: finishQualifyGeneration,
    cleanup: null,
  };
  finishQualifyWatchState[workKey] = watchState;
  var needsReading = !!decision.sourceWorkState && finishQualifyJumpedToEnd(decision);
  var cleanup = waitForFinishQualifyEvidenceAndReading(workKey, needsReading, function () {
    if (
      !finishQualifyFlowIsCurrent(workKey, watchState) ||
      finishQualifyWasDismissed(decision.sessionKey)
    ) return;
    if (decision.sourceWorkState) {
      sendFinishQualifyResolution(decision, decision.sourceWorkState, function (ok, message, result, waiting) {
        if (!finishQualifyFlowIsCurrent(workKey, watchState)) return;
        if (!ok && waiting && waiting.queued) {
          showFinishQualifyWaiting(decision, view, workKey, watchState, waiting.copy);
          return;
        }
        if (!ok || !result) {
          watchState.retryOnline = !!(waiting && waiting.retryable);
          mountFinishQualifyRecovery(decision, view, workKey, watchState, message);
          return;
        }
        finishQualifyRememberDismissed(decision.sessionKey);
        finishQualifySettleFlow(workKey, watchState, true);
        refreshFinishQualifyProjection(decision, result);
        if (result.state === "resolved" && result.entry) showFinishQualifyDone(decision, view, workKey, result);
      });
      return;
    }
    sendFinishQualifySignal(decision, "open", null, function (ok, result) {
      if (!finishQualifyFlowIsCurrent(workKey, watchState)) return;
      if (!ok || !result || result.state === "open") {
        mountFinishQualifyBand(decision, view, workKey, watchState);
        return;
      }
      if (result.state !== "open" && refreshFinishQualifyProjection(decision, result)) {
        finishQualifySettleFlow(workKey, watchState, true);
        return;
      }
      mountFinishQualifyBand(decision, view, workKey, watchState);
    });
  });
  if (finishQualifyWatchState[workKey] === watchState) {
    watchState.cleanup = cleanup;
  } else if (typeof cleanup === "function") {
    cleanup();
  }
}

function renderQuickAddFromSnapshot(workKey, anchor, res) {
    var cache = KERNEL_SESSION_ACTIVE
      ? res[OVERLAY_CACHE_KEY]
      : overlayCacheForRuntimeContext(res[OVERLAY_CACHE_KEY], res);
    var entries = cache && cache.entries;
    var workPreferences = cache && cache.workPreferences;
    var entry = entries && entries[workKey];
    var preference = workPreferences && workPreferences[workKey];
    var optimisticEntry = optimisticStoryPageEntries[workKey];
    var els = ensureQuickAddElements(workKey, anchor);
    var handle = els.handle;
    var sheet = els.sheet;
    var authState = res.traceAuthState || { state: res.authToken ? "connected" : "signed_out" };
    var accountId = normalizeStorageString(
      res[TRACE_ACCOUNT_ID_KEY] ||
      (cache && cache.accountId) ||
      (authState && authState.accountId),
    );
    var info = normalizeOverlayEntry(entry, preference);

    if (entry || optimisticEntry) {
      if (!entry && optimisticEntry) {
        info = optimisticEntry;
      } else if (info && optimisticEntry) {
        var optimisticEntryForMerge = optimisticEntry;
        if (
          optimisticStoryEntryHasLibraryState(info) &&
          optimisticEntry.__traceAutoTrackPending
        ) {
          var projectedChapter = storyEntryChapterCurrent(info);
          var observedChapter = storyEntryChapterCurrent({
            chapters:
              optimisticEntry.__traceObservedChapters || optimisticEntry.chapters,
          });
          if (projectedChapter == null && entryStatus(info) === "SAVED") {
            projectedChapter = 1;
          }
          if (
            observedChapter == null ||
            (projectedChapter != null && projectedChapter >= observedChapter)
          ) {
            optimisticEntryForMerge = Object.assign({}, optimisticEntry);
            delete optimisticEntryForMerge.__traceAutoTrackPending;
            delete optimisticEntryForMerge.__traceObservedChapters;
          }
        }
        info = mergeStoryOverlayEntries(
          info,
          optimisticEntryForMerge,
          cache && cache.syncVersion,
        );
      }
    }

    var view = {
      hasAuth: authStateAllowsActions(authState, !!res.authToken),
      authState: authState,
      entry: info,
      canMutate: true,
      accountId: accountId,
    };
    var hasEntryAuthError = !!(
      info &&
      (info.__traceAutoTrackError === "auth_expired" ||
        info.__traceAutoTrackError === "not_authenticated")
    );
    storyAuthRecoveryNeeded = !view.hasAuth || hasEntryAuthError;
    if (view.hasAuth && storyArchiveConnectState !== "connecting") {
      storyArchiveConnectState = null;
    }

    if (KERNEL_SESSION_ACTIVE && kernelFirstStoryLookupPending) {
      applyStoryInlineHandleState(handle, kernelCheckingPresentation());
      handle.title = "Checking this story in Trace";
      handle.disabled = true;
      applySheetVisibility(sheet, false);
      setStoryHandleDialogTrigger(handle, sheet, false);
      return;
    }

    if (
      KERNEL_SESSION_ACTIVE &&
      kernelPendingFirstStory &&
      kernelPendingFirstStory.workKey === workKey
    ) {
      var pendingFirstStory = kernelPendingFirstStory;
      applyKernelConnectAndSavePresentation(
        handle,
        pendingFirstStory.commandInFlight ? "Connecting…" : "Connect and save",
        pendingFirstStory.commandInFlight
          ? "connecting-and-saving"
          : "connect-and-save",
        pendingFirstStory.commandInFlight,
      );
      handle.title = pendingFirstStory.commandInFlight
        ? "Trace is connecting and saving this story."
        : "Connect Trace to save this story.";
      if (!handle.__traceStoryHandleBound) {
        handle.__traceStoryHandleBound = true;
        handle.addEventListener("click", function (e) {
          e.preventDefault();
          e.stopPropagation();
          if (handle.disabled) return;
          if (typeof handle.__traceStoryHandleAction === "function") {
            handle.__traceStoryHandleAction();
          }
        });
      }
      handle.__traceStoryHandleAction = function () {
        runKernelConnectAndSave(handle, workKey);
      };
      applySheetVisibility(sheet, false);
      setStoryHandleDialogTrigger(handle, sheet, false);
      if (
        !pendingFirstStory.automaticAttempted &&
        typeof pendingFirstStory.handoffId === "string" &&
        pendingFirstStory.handoffId.length > 0
      ) {
        pendingFirstStory.automaticAttempted = true;
        focusFirstStoryTraceControl(handle);
        setTimeout(function () {
          if (
            kernelPendingFirstStory === pendingFirstStory &&
            !pendingFirstStory.commandInFlight
          ) {
            runKernelConnectAndSave(handle, workKey);
          }
        }, 0);
      }
      return;
    }

    applyStoryInlineHandleState(handle, storyHandlePresentation(view));
    handle.title = info && info.__traceAutoTrackWaiting && !info.__traceAutoTrackError
      ? (browserIsOffline()
        ? "Trace will save this chapter when you’re online."
        : "Trace will save this chapter soon.")
      : storyChapterSaveFailed(info)
        ? "Trace couldn’t save this chapter yet. Open Trace story sheet"
        : "Open Trace story sheet";
    if (traceInPrivateBrowsing() && !entryStatus(info)) handle.title = TRACE_PRIVATE_BROWSING_ADD_LINE;
    handle.disabled = autoTrackHandleDisabled(info);
    var opensStorySheet = !!(
      info && info.__traceAutoTrackError === "free_limit_reached"
    ) || !(
      view.hasAuth &&
      !hasEntryAuthError &&
      !entryStatus(info) &&
      !(info && info.hidden)
    );
    if (!opensStorySheet && sheet.getAttribute("data-trace-open") === "1") {
      applySheetVisibility(sheet, false);
    }
    setStoryHandleDialogTrigger(handle, sheet, opensStorySheet);
    if (!handle.__traceStoryHandleBound) {
      handle.__traceStoryHandleBound = true;
      handle.addEventListener("click", function (e) {
        e.preventDefault();
        e.stopPropagation();
        if (handle.disabled) return;
        if (typeof handle.__traceStoryHandleAction === "function") {
          handle.__traceStoryHandleAction();
        }
      });
    }
    handle.__traceStoryHandleAction = function () {
      if (info && info.__traceAutoTrackPending) return;
      if (info && info.__traceAutoTrackError === "free_limit_reached") {
        toggleStorySheet(sheet);
        return;
      }
      if (
        view.hasAuth &&
        !hasEntryAuthError &&
        !entryStatus(info) &&
        !(info && info.hidden)
      ) {
        applySheetVisibility(sheet, false);
        sendQuickAddAction(handle, workKey, TRACE_THEMES.add, true);
        return;
      }
      toggleStorySheet(sheet);
    };

    var openQuestion = sheet.getAttribute("data-trace-open") === "1" ? openStoryStatusQuestion(sheet) : null;
    renderStorySheet(sheet, view, workKey);
    restoreStoryStatusQuestion(sheet, openQuestion, workKey, view.entry);
    setupFinishQualify(view, workKey);
    setupChapterOneRead(view, workKey);
    traceReadingStoryView(view, workKey);
}

function clearKernelProjectionRetry(workKey) {
  if (
    kernelProjectionRetryTimer === null ||
    (kernelProjectionRetryWorkKey !== null &&
      kernelProjectionRetryWorkKey !== workKey)
  ) {
    return;
  }
  clearTimeout(kernelProjectionRetryTimer);
  kernelProjectionRetryTimer = null;
  kernelProjectionRetryWorkKey = null;
}

function scheduleKernelProjectionRetry(workKey, attempt) {
  if (kernelProjectionRetryTimer !== null) return true;
  if (
    attempt >= KERNEL_PROJECTION_RETRY_DELAYS_MS.length ||
    getWorkKeyFromUrl() !== workKey
  ) {
    return false;
  }
  kernelProjectionRetryWorkKey = workKey;
  kernelProjectionRetryTimer = setTimeout(function () {
    kernelProjectionRetryTimer = null;
    kernelProjectionRetryWorkKey = null;
    if (getWorkKeyFromUrl() === workKey) {
      renderQuickAddButton(workKey, attempt + 1);
    }
  }, KERNEL_PROJECTION_RETRY_DELAYS_MS[attempt]);
  return true;
}

function kernelCheckingPresentation() {
  return {
    kind: "checking",
    label: "Checking…",
    theme: TRACE_INLINE_THEMES.saving,
    dot: false,
    spinner: true,
    status: null,
    progress: null,
  };
}

function renderKernelProjectionUnavailable(workKey, anchor) {
  if (getWorkKeyFromUrl() !== workKey) return;
  var els = ensureQuickAddElements(workKey, anchor);
  var handle = els.handle;
  var shown = handle.getAttribute("data-trace-story-handle-state");
  if (shown && shown !== "loading" && shown !== "checking" && shown !== "unavailable") return;
  applyStoryInlineHandleState(handle, {
    kind: "unavailable",
    label: "Try again",
    theme: TRACE_INLINE_THEMES.error,
    dot: false,
    spinner: false,
    status: null,
    progress: null,
  });
  handle.title = "Trace didn’t answer. Tap to check this story again.";
  handle.disabled = false;
  applySheetVisibility(els.sheet, false);
  setStoryHandleDialogTrigger(handle, els.sheet, false);
  if (!handle.__traceStoryHandleBound) {
    handle.__traceStoryHandleBound = true;
    handle.addEventListener("click", function (e) {
      e.preventDefault();
      e.stopPropagation();
      if (handle.disabled) return;
      if (typeof handle.__traceStoryHandleAction === "function") {
        handle.__traceStoryHandleAction();
      }
    });
  }
  handle.__traceStoryHandleAction = function () {
    clearKernelProjectionRetry(workKey);
    applyStoryInlineHandleState(handle, kernelCheckingPresentation());
    handle.title = "Checking this story in Trace";
    handle.disabled = true;
    renderQuickAddButton(workKey, 0);
  };
}

var storyArrivalState = { workKey: null, knownAtLoad: null, emphasized: false };

function noteStoryProjection(workKey, projection) {
  var entries = projection && projection.entries ? projection.entries : {};
  var known = !!entries[workKey];
  if (storyArrivalState.workKey !== workKey) {
    storyArrivalState = { workKey: workKey, knownAtLoad: known, emphasized: false };
    return;
  }
  if (storyArrivalState.knownAtLoad !== false || !known || storyArrivalState.emphasized) return;
  storyArrivalState.emphasized = true;
  emphasizeStoryHandle(workKey);
}

function emphasizeStoryHandle(workKey) {
  if (storySheetPrefersReducedMotion()) return;
  var handle = document.querySelector("[" + TRACE_STORY_HANDLE_ATTR + "]");
  if (!handle || handle.getAttribute(TRACE_STORY_HANDLE_ATTR) !== workKey) return;
  if (typeof handle.animate !== "function") return;
  try {
    handle.animate(
      [{ opacity: 0.35, transform: "scale(0.96)" }, { opacity: 1, transform: "none" }],
      { duration: 420, easing: "ease-out" },
    );
  } catch (_) {
  }
}

function renderQuickAddButton(workKey, projectionAttempt) {
  if (!collectStoryForAutoTrack()) { removeQuickAddElements(); return; }
  var anchor = findQuickAddAnchor();
  if (!anchor) {
    clearKernelProjectionRetry(workKey);
    removeQuickAddElements();
    return;
  }

  if (KERNEL_SESSION_ACTIVE && kernelFirstStoryLookupPending) {
    renderQuickAddFromSnapshot(workKey, anchor, {
      libraryOverlayCache: {
        entries: {},
        workPreferences: {},
        syncVersion: null,
      },
      traceAuthState: {
        state: "signed_out",
        reason: "credential_missing",
        canExecuteAuthenticated: false,
      },
      authToken: null,
    });
    return;
  }

  if (KERNEL_SESSION_ACTIVE) {
    var attempt = Number.isInteger(projectionAttempt) && projectionAttempt >= 0
      ? projectionAttempt
      : 0;
    sendCollectorMessage(
      { type: ACCOUNT_PROJECTION_GET_MESSAGE, workKeys: [workKey] },
      function (response, delivery) {
        if (!response || response.ok !== true) {
          var retrying = scheduleKernelProjectionRetry(workKey, attempt);
          if (!retrying || (delivery && delivery.timedOut === true)) {
            renderKernelProjectionUnavailable(workKey, anchor);
          }
          return;
        }
        clearKernelProjectionRetry(workKey);
        var snapshot = response.snapshot || { state: "signed_out" };
        if (snapshot.state !== "connected" && storyArrivalState.workKey !== workKey) {
          storyArrivalState = { workKey: workKey, knownAtLoad: false, emphasized: false };
        }
        var reminderCapacity = response.projection && response.projection.capacity;
        if (
          capacityReminderDue(
            reminderCapacity,
            response.projection && response.projection.entries ? response.projection.entries[workKey] : null,
          )
        ) {
          showCapacityRecoveryNotice(reminderCapacity, false, "reminder");
        }
        renderQuickAddFromSnapshot(workKey, anchor, {
          libraryOverlayCache: response.projection || {
            entries: {},
            workPreferences: {},
            syncVersion: null,
          },
          traceAuthState: snapshot,
          authToken: snapshot.state === "connected" ? "kernel-session" : null,
        });
        if (snapshot.state === "connected") {
          try {
            noteStoryProjection(workKey, response.projection);
          } catch (_) {
          }
        }
      },
    );
    return;
  }

  ext.storage.local.get(
    [
      OVERLAY_CACHE_KEY,
      "authToken",
      "traceAuthState",
      TRACE_ACCOUNT_ID_KEY,
      TRACE_API_BASE_STORAGE_KEY,
    ],
    function (res) {
      if (ext.runtime.lastError) return;
      renderQuickAddFromSnapshot(workKey, anchor, res);
    },
  );
}

function initQuickAdd() {
  if (shouldDisableTraceContentScript()) return;
  var workKey = getWorkKeyFromUrl();
  if (!workKey) return;
  if (storyQuickAddUiReady) {
    renderQuickAddButton(workKey);
    return;
  }
  reserveQuickAddSlot(workKey);
  storyQuickAddUiReady = true;
  ensureFinishQualifyEvidenceWatch(workKey);
  queryBackgroundWorkStateForStory(workKey);
  renderQuickAddButton(workKey);
  processIosPendingFirstStoryAdd();

  try {
    ext.storage.onChanged.addListener(function (changes, area) {
      if (area !== "local") return;
      if (changes.prefAutoTrackEnabled) {
        if (changes.prefAutoTrackEnabled.newValue !== false) scheduleAutoTrackForCurrentPage();
        renderQuickAddButton(workKey);
      }
      if (
        !changes[OVERLAY_CACHE_KEY] &&
        !changes[WORK_STATE_STORAGE_KEY] &&
        !changes[ACCOUNT_PROJECTION_REVISION_KEY] &&
        !changes.authToken &&
        !changes.traceAuthState &&
        !changes[TRACE_ACCOUNT_ID_KEY] &&
        !changes[TRACE_API_BASE_STORAGE_KEY]
      ) return;
      if (changes[WORK_STATE_STORAGE_KEY]) {
        queryBackgroundWorkStateForStory(workKey);
      } else if (changes[ACCOUNT_PROJECTION_REVISION_KEY] || changes[OVERLAY_CACHE_KEY]) {
        recheckAutoTrackFailureForStory(workKey);
      }
      renderQuickAddButton(workKey);
      if (
        (changes.authToken ||
          changes.traceAuthState ||
          changes[TRACE_ACCOUNT_ID_KEY] ||
          (KERNEL_SESSION_ACTIVE && changes[ACCOUNT_PROJECTION_REVISION_KEY])) &&
        !document.hidden
      ) {
        retryAutoTrackAfterLink();
      }
    });
  } catch (_) {
  }

  try {
    // Back online: asking for the story's state lets Trace send a save that was waiting.
    window.addEventListener("online", function () {
      queryBackgroundWorkStateForStory(workKey);
    });
    window.addEventListener("focus", function () {
      requestStoryAuthRefreshOnResume(workKey);
      queryBackgroundWorkStateForStory(workKey);
      renderQuickAddButton(workKey);
      retryAutoTrackAfterLink();
    });
    window.addEventListener("pageshow", function () {
      requestStoryAuthRefreshOnResume(workKey);
      queryBackgroundWorkStateForStory(workKey);
      renderQuickAddButton(workKey);
    });
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) {
        requestStoryAuthRefreshOnResume(workKey);
        queryBackgroundWorkStateForStory(workKey);
        renderQuickAddButton(workKey);
        retryAutoTrackAfterLink();
        payOwedAutoTrack();
      }
    });
    whenTracePageActivates(function () {
      requestStoryAuthRefreshOnResume(workKey);
      queryBackgroundWorkStateForStory(workKey);
      renderQuickAddButton(workKey);
    });
  } catch (_) {
  }
}

if (!shouldDisableTraceContentScript()) {
  runWhenTraceEarnedPermissionReady(function () {
    if (document.readyState === "loading") {
      var initialQuickAddWorkKey = getWorkKeyFromUrl();
      if (initialQuickAddWorkKey) reserveQuickAddSlot(initialQuickAddWorkKey);
      document.addEventListener("DOMContentLoaded", initQuickAdd);
    } else {
      initQuickAdd();
    }
  });
}

function announceArchivePageToBackground(handoffId) {
  var message = { type: "TRACE_ARCHIVE_SEEN" };
  if (
    typeof handoffId === "string" &&
    /^[A-Za-z0-9_-]{1,128}$/.test(handoffId)
  ) {
    message.handoffId = handoffId;
  }
  sendCollectorMessageBestEffort(message);
}

if (!shouldDisableTraceContentScript()) {
  runWhenTraceEarnedPermissionReady(function () {
    announceArchivePageToBackground();
    whenTracePageActivates(function () { announceArchivePageToBackground(); });
  });
}

})();
