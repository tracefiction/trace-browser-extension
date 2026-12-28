(function () {
  "use strict";
  if (globalThis.__traceLibraryOverlayInitialized) return;
  globalThis.__traceLibraryOverlayInitialized = true;
  const ext = globalThis.browser ?? globalThis.chrome;
  const ATTR = "data-trace-library-overlay";
  const WRAP_ATTR = "data-trace-library-overlay-wrap";
  const PAGE_ONLY_ACCESS_ATTR = "data-trace-page-only-access";
  var persistentAccessMissing = false;
  var accessPopupOpen = false;
  var hostAccessRevision = 0;
  const CONNECT_NOTICE_ATTR = "data-trace-connect-notice";
  const CONNECT_NOTICE_DISMISS_KEY = "trace:connect-notice:dismissed";
  const CAPACITY_NOTICE_ATTR = "data-trace-capacity-notice";
  const LENS_ATTR = "data-trace-library-lens";
  const ACTION_SURFACE_ATTR = "data-trace-action-surface";
  const ACTION_SURFACE_CLOSE_ATTR = "data-trace-action-surface-close";
  const ACTION_SURFACE_ID = "trace-listing-action-surface";
  const TRACE_SESSION_MODE = globalThis.TRACE_SESSION_MODE;
  const KERNEL_SESSION_ACTIVE = TRACE_SESSION_MODE === "kernel";
  const TRACE_EARNED_PERMISSION_GATE_ACTIVE =
    globalThis.TRACE_IOS_EARNED_PERMISSION_ONBOARDING?.registrationMode ===
    "static";
  const TRACE_WEB_HOME_URL = configuredTraceWebHomeUrl();
  const TRACE_WEB_UPGRADE_URL = traceUpgradeUrl();
  const TRACE_IOS_APP_UNLIMITED_URL = "traceauth://open?destination=unlimited";
  const TRACE_IOS_APP_LIBRARY_URL = "traceauth://open?destination=library";
  const TRACE_IOS_APP_SETUP_URL = "traceauth://open?destination=extension-connect";
  const ACCOUNT_PROJECTION_GET_MESSAGE = "TRACE_ACCOUNT_PROJECTION_GET";
  const ACCOUNT_PROJECTION_REVISION_KEY = "traceAccountProjectionRevisionV1";
  const MAX_PROJECTION_WORK_KEYS = 250;
  const HIDE_READ_KEYS = ["prefHideReadEnabled", "traceListFoldV1"];
  const TRACE_ACCOUNT_ID_KEY = "traceAccountId";
  const TRACE_API_BASE_STORAGE_KEY = "traceApiBase";
  var currentTraceAuthState = null;
  var confirmedQuickAddEntries = new Map();
  var addedOnThisPage = new Set();
  var listingActionSurfaceOpener = null;
  var listingActionSurfaceTrigger = null;
  var listingViewportFrame = null;
  var listingLiveAnnouncementTimer = null;
  var listingActionSurfacePending = false;
  var archiveConnectState = null;

  function runWhenTraceEarnedPermissionReady(start) {
    if (
      !TRACE_EARNED_PERMISSION_GATE_ACTIVE ||
      globalThis.TRACE_EARNED_PERMISSION_COMPLETE === true
    ) {
      start();
      return;
    }
    document.addEventListener(
      "trace-earned-permission-ready",
      function () {
        if (globalThis.TRACE_EARNED_PERMISSION_COMPLETE === true) start();
      },
      { once: true },
    );
  }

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

  function usefulTraceUrl(rawUrl) {
    var fallback = TRACE_WEB_HOME_URL;
    if (!rawUrl) return fallback;
    try {
      var url = new URL(rawUrl, fallback);
      if (url.pathname === "/apps" || url.pathname === "/apps/") {
        return url.origin + "/";
      }
      return url.href;
    } catch (_) {
      return fallback;
    }
  }

  function traceOpenUrl() {
    return usefulTraceUrl(currentTraceAuthState && currentTraceAuthState.helpUrl);
  }

  function traceEntryOpenUrl(entry) {
    var base = traceOpenUrl();
    var entryId = entry && typeof entry.entryId === "string" ? entry.entryId.trim() : "";
    if (!entryId) return base;
    try {
      var url = new URL(base, TRACE_WEB_HOME_URL);
      url.pathname = "/";
      url.search = "";
      url.hash = "";
      url.searchParams.set("panel", "details");
      url.searchParams.set("entryId", entryId);
      return url.href;
    } catch (_) {
      return base;
    }
  }

  var TRACE_ENTRY_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  function traceEntryAppUrl(entry) {
    var entryId = entry && typeof entry.entryId === "string" ? entry.entryId.trim() : "";
    if (!TRACE_ENTRY_ID_PATTERN.test(entryId)) return TRACE_IOS_APP_LIBRARY_URL;
    return "traceauth://open?destination=story&entryId=" + entryId.toLowerCase();
  }

  function configureTraceEntryOpenLink(link, entry) {
    if (isIosSafari()) {
      link.href = traceEntryAppUrl(entry);
      link.removeAttribute("target");
      link.removeAttribute("rel");
      return;
    }
    link.href = traceEntryOpenUrl(entry);
    link.target = "_blank";
    link.rel = "noopener noreferrer";
  }

  function followTraceAppLink(url) {
    try {
      window.location.href = url;
    } catch (_) {
    }
  }

  function openTraceUrlInBrowserTab(url) {
    if (!url) return;
    try {
      ext.runtime.sendMessage({
        type: "TRACE_OPEN_TRACE_URL",
        payload: { url: url },
      });
    } catch {
    }
  }

  function usesArchiveConnect() {
    return KERNEL_SESSION_ACTIVE && !isIosSafari();
  }

  function requestArchiveConnect(onSettled) {
    if (archiveConnectState === "connecting") return;
    archiveConnectState = "connecting";
    scheduleRun(0);
    var settled = false;
    var finish = function (response) {
      if (settled) return;
      settled = true;
      var connected = !!(
        response &&
        response.snapshot &&
        response.snapshot.state === "connected"
      );
      archiveConnectState = !connected && response && response.traceOpened === true
        ? "opened"
        : null;
      if (!response) openTraceUrlInBrowserTab(traceOpenUrl());
      if (typeof onSettled === "function") onSettled(connected);
      projectionRetryAttempt = 0;
      scheduleRun(0);
    };
    try {
      var pending = ext.runtime.sendMessage(
        { type: "TRACE_ARCHIVE_CONNECT" },
        function (response) {
          finish(ext.runtime.lastError ? null : response);
        },
      );
      if (pending && typeof pending.then === "function") {
        pending.then(finish, function () { finish(null); });
      }
    } catch (_) {
      finish(null);
    }
  }

  function bindTraceOpenLink(link) {
    if (!link) return;
    link.addEventListener("click", function (event) {
      event.stopPropagation();
    });
  }

  function acknowledgeCapacityRecovery(action) {
    try {
      ext.runtime.sendMessage(
        {
          type: "TRACE_CAPACITY_RECOVERY_ACKNOWLEDGE",
          action: action,
          surface: "listing",
        },
        function () {
          void ext.runtime.lastError;
        },
      );
    } catch (_) {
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
    if (isIosSafari()) {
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
  // this page was just refused. The daily (or weekly, after "Not now")
  // reminder after an earlier refusal says the Library is full instead.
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
    var shownNotice = document.querySelector("[" + CAPACITY_NOTICE_ATTR + "]");
    if (shownNotice) {
      // A save refused while the reminder is up turns it into the refusal.
      if (reason !== "reminder" && shownNotice.getAttribute("data-trace-capacity-reason") === "reminder") {
        var upgraded = applyCapacityNoticeCopy(shownNotice, "refused");
        if (typeof announceListingSurface === "function") announceListingSurface(upgraded.announce);
      }
      return;
    }
    var notice = document.createElement("section");
    notice.setAttribute(CAPACITY_NOTICE_ATTR, "1");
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
    bindTraceOpenLink(upgrade);
    var manage = document.createElement("a");
    manage.setAttribute("data-trace-open-trace", "1");
    configureCapacityLink(manage, "manage");
    manage.textContent = "Open Library";
    manage.style.cssText = "display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:0 8px;margin-left:-8px;border-radius:8px;border:0;background:transparent;color:var(--trace-page-teal);text-decoration:none;font:500 calc(14px*var(--trace-page-scale,1))/1.2 -apple-system,BlinkMacSystemFont,system-ui,'Segoe UI',Roboto,sans-serif";
    bindTraceOpenLink(manage);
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
    positionPageNotices();
    if (typeof announceListingSurface === "function") announceListingSurface(noticeCopy.announce);
    acknowledgeCapacityRecovery("shown");
  }

  function authStateAllowsActions(authState, hasAuth) {
    if (!hasAuth) return false;
    var state = authState && authState.state ? authState.state : "connected";
    return state !== "signed_out" && state !== "reconnect_required";
  }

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

  function tracePageHasPasswordField() {
    if (traceIsCredentialPageUrl()) return true;
    try {
      var inputs = document.querySelectorAll("input");
      for (var i = 0; i < inputs.length; i++) {
        if (String(inputs[i] && inputs[i].type ? inputs[i].type : "").toLowerCase() === "password") {
          if (traceIsKnownHeaderPasswordField(inputs[i])) continue;
          return true;
        }
      }
    } catch (_) {
    }
    return false;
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

  if (tracePageHasPasswordField()) return;

  const TRACE_UI = {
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
    shadowPopover: "0 18px 44px rgba(28,28,23,0.22)",
  };
  const OVERLAY_TONES = {
    font: "-apple-system,BlinkMacSystemFont,system-ui,'Segoe UI',Roboto,sans-serif",
        paper: "var(--trace-page-surface)",
    paper2: "var(--trace-page-raised)",
    card: "var(--trace-page-surface)",
    card2: "var(--trace-page-raised)",
    ink: "var(--trace-page-ink)",
    ink2: "var(--trace-page-ink)",
    ink3: "var(--trace-page-secondary)",
    ink4: "var(--trace-page-secondary)",
    ink5: "var(--trace-page-secondary)",
    line: "var(--trace-page-rule)",
    lineStrong: "var(--trace-page-rule)",
    forest: "var(--trace-page-teal)",
    forestDeep: "var(--trace-page-teal)",
    rust: "var(--trace-page-warning)",
    honey: "var(--trace-page-authored)",
    forestLine: "var(--trace-page-teal)",
    mutedLine: "var(--trace-page-rule)",
    rustLine: "var(--trace-page-rule)",
    honeyLine: "var(--trace-page-rule)",
  };
  const PRIVATE_TAG_DISPLAY_LIMIT = 3;

  const STATUS_TOKENS = {
    SAVED:     { accent: "var(--trace-page-status-saved)", container: "var(--trace-page-raised)", onContainer: "var(--trace-page-ink)", border: "var(--trace-page-rule)" },
    READING:   { accent: "var(--trace-page-status-reading)", container: "var(--trace-page-raised)", onContainer: "var(--trace-page-ink)", border: "var(--trace-page-rule)" },
    CAUGHT_UP: { accent: "var(--trace-page-status-caught-up)", container: "var(--trace-page-raised)", onContainer: "var(--trace-page-ink)", border: "var(--trace-page-rule)" },
    PAUSED:    { accent: "var(--trace-page-status-paused)", container: "var(--trace-page-raised)", onContainer: "var(--trace-page-ink)", border: "var(--trace-page-rule)" },
    FINISHED:  { accent: "var(--trace-page-status-finished)", container: "var(--trace-page-raised)", onContainer: "var(--trace-page-ink)", border: "var(--trace-page-rule)" },
    DROPPED:   { accent: "var(--trace-page-status-dropped)", container: "var(--trace-page-raised)", onContainer: "var(--trace-page-ink)", border: "var(--trace-page-rule)" },
  };
  STATUS_TOKENS.PLANNING = STATUS_TOKENS.SAVED;
  STATUS_TOKENS.COMPLETED = STATUS_TOKENS.FINISHED;

  const STATUS_THEME = {
    READING: {
      bg: STATUS_TOKENS.READING.container,
      fg: STATUS_TOKENS.READING.onContainer,
      border: STATUS_TOKENS.READING.border,
    },
    PLANNING: {
      bg: STATUS_TOKENS.PLANNING.container,
      fg: STATUS_TOKENS.PLANNING.onContainer,
      border: STATUS_TOKENS.PLANNING.border,
    },
    PAUSED: {
      bg: STATUS_TOKENS.PAUSED.container,
      fg: STATUS_TOKENS.PAUSED.onContainer,
      border: STATUS_TOKENS.PAUSED.border,
    },
    COMPLETED: {
      bg: STATUS_TOKENS.COMPLETED.container,
      fg: STATUS_TOKENS.COMPLETED.onContainer,
      border: STATUS_TOKENS.COMPLETED.border,
    },
    DROPPED: {
      bg: STATUS_TOKENS.DROPPED.container,
      fg: STATUS_TOKENS.DROPPED.onContainer,
      border: STATUS_TOKENS.DROPPED.border,
    },
    SAVED: {
      bg: STATUS_TOKENS.SAVED.container,
      fg: STATUS_TOKENS.SAVED.onContainer,
      border: STATUS_TOKENS.SAVED.border,
    },
    CAUGHT_UP: {
      bg: STATUS_TOKENS.CAUGHT_UP.container,
      fg: STATUS_TOKENS.CAUGHT_UP.onContainer,
      border: STATUS_TOKENS.CAUGHT_UP.border,
    },
    FINISHED: {
      bg: STATUS_TOKENS.FINISHED.container,
      fg: STATUS_TOKENS.FINISHED.onContainer,
      border: STATUS_TOKENS.FINISHED.border,
    },
  };

  const UPDATED_THEME = {
    bg: "var(--trace-page-surface)",
    fg: "var(--trace-page-teal)",
    border: "rgba(11, 79, 108, 0.22)",
  };

  const HIDDEN_THEME = {
    bg: "var(--trace-page-surface)",
    fg: "var(--trace-page-ink)",
    border: "rgba(91, 81, 66, 0.28)",
  };

  const CONTEXT_THEME = {
    bg: "var(--trace-page-surface)",
    fg: "var(--trace-page-ink)",
    border: "rgba(65, 80, 76, 0.18)",
  };

  const INLINE_STATUS_THEME = {
    READING: {
      bg: STATUS_TOKENS.READING.container,
      fg: STATUS_TOKENS.READING.onContainer,
      border: STATUS_TOKENS.READING.border,
      accent: STATUS_TOKENS.READING.accent,
    },
    PLANNING: {
      bg: STATUS_TOKENS.PLANNING.container,
      fg: STATUS_TOKENS.PLANNING.onContainer,
      border: STATUS_TOKENS.PLANNING.border,
      accent: STATUS_TOKENS.PLANNING.accent,
    },
    PAUSED: {
      bg: STATUS_TOKENS.PAUSED.container,
      fg: STATUS_TOKENS.PAUSED.onContainer,
      border: STATUS_TOKENS.PAUSED.border,
      accent: STATUS_TOKENS.PAUSED.accent,
    },
    COMPLETED: {
      bg: STATUS_TOKENS.COMPLETED.container,
      fg: STATUS_TOKENS.COMPLETED.onContainer,
      border: STATUS_TOKENS.COMPLETED.border,
      accent: STATUS_TOKENS.COMPLETED.accent,
    },
    DROPPED: {
      bg: STATUS_TOKENS.DROPPED.container,
      fg: STATUS_TOKENS.DROPPED.onContainer,
      border: STATUS_TOKENS.DROPPED.border,
      accent: STATUS_TOKENS.DROPPED.accent,
    },
    SAVED: {
      bg: STATUS_TOKENS.SAVED.container,
      fg: STATUS_TOKENS.SAVED.onContainer,
      border: STATUS_TOKENS.SAVED.border,
      accent: STATUS_TOKENS.SAVED.accent,
    },
    CAUGHT_UP: {
      bg: STATUS_TOKENS.CAUGHT_UP.container,
      fg: STATUS_TOKENS.CAUGHT_UP.onContainer,
      border: STATUS_TOKENS.CAUGHT_UP.border,
      accent: STATUS_TOKENS.CAUGHT_UP.accent,
    },
    FINISHED: {
      bg: STATUS_TOKENS.FINISHED.container,
      fg: STATUS_TOKENS.FINISHED.onContainer,
      border: STATUS_TOKENS.FINISHED.border,
      accent: STATUS_TOKENS.FINISHED.accent,
    },
  };

  const STATUS_ACCENT = {
    READING: STATUS_TOKENS.READING.accent,
    PLANNING: STATUS_TOKENS.PLANNING.accent,
    PAUSED: STATUS_TOKENS.PAUSED.accent,
    COMPLETED: STATUS_TOKENS.COMPLETED.accent,
    DROPPED: STATUS_TOKENS.DROPPED.accent,
    SAVED: STATUS_TOKENS.SAVED.accent,
    CAUGHT_UP: STATUS_TOKENS.CAUGHT_UP.accent,
    FINISHED: STATUS_TOKENS.FINISHED.accent,
  };
  const INLINE_HIDDEN_THEME = {
    bg: "rgba(91, 81, 66, 0.055)",
    fg: "var(--trace-page-ink)",
    border: "rgba(91, 81, 66, 0.16)",
    accent: "var(--trace-page-tertiary)",
  };

  const INLINE_CONTEXT_THEME = {
    bg: "rgba(65, 80, 76, 0.045)",
    fg: "var(--trace-page-ink)",
    border: "rgba(65, 80, 76, 0.14)",
    accent: "var(--trace-page-secondary)",
  };

  const INLINE_ADD_THEME = {
    bg: "rgba(45, 75, 67, 0.08)",
    fg: TRACE_UI.forest,
    border: "rgba(45, 75, 67, 0.22)",
    hoverBg: "rgba(45, 75, 67, 0.12)",
  };

  const LABEL = {
    PLANNING: "Saved",
    SAVED: "Saved",
    READING: "Reading",
    CAUGHT_UP: "Caught up",
    PAUSED: "Paused",
    COMPLETED: "Finished",
    FINISHED: "Finished",
    DROPPED: "Dropped",
  };
  const MANAGEMENT_STATUS_CHOICES = [
    "SAVED",
    "READING",
    "CAUGHT_UP",
    "PAUSED",
    "FINISHED",
    "DROPPED",
  ];

  var ADD_THEME = {
    bg: INLINE_ADD_THEME.bg,
    fg: INLINE_ADD_THEME.fg,
    border: INLINE_ADD_THEME.border,
    hoverBg: INLINE_ADD_THEME.hoverBg,
  };
  var ADDING_THEME = {
    bg: TRACE_UI.paperSoft,
    fg: TRACE_UI.subtle,
    border: "rgba(148, 163, 184, 0.3)",
  };
  var ERROR_THEME = {
    bg: "var(--trace-page-surface)",
    fg: "var(--trace-page-warning)",
    border: "rgba(220, 38, 38, 0.25)",
  };
  var HIDE_ACTION_THEME = {
    bg: "transparent",
    fg: "var(--trace-page-secondary)",
    border: "transparent",
    hoverBg: "transparent",
  };
  var SAVING_INLINE_THEME = {
    bg: "rgba(65, 80, 76, 0.045)",
    fg: TRACE_UI.subtle,
    border: "rgba(65, 80, 76, 0.14)",
    accent: TRACE_UI.subtle,
  };
  var FULL_THEME = {
    bg: "var(--trace-page-surface)",
    fg: "var(--trace-page-warning)",
    border: "rgba(180, 83, 9, 0.25)",
  };

  function preferenceActionStyle(theme) {
    return textActionStyle(theme);
  }

  function preferenceButtonStyle(btn, theme) {
    if (btn && btn.getAttribute("data-trace-surface-action") === "1") {
      return surfaceGhostButtonStyle(theme) + ";cursor:pointer";
    }
    return preferenceStyle(btn, theme);
  }

  function textActionStyle(theme, borderStyle) {
    var color = theme && theme.fg ? theme.fg : OVERLAY_TONES.forest;
    var line = theme && theme.border ? theme.border : OVERLAY_TONES.forestLine;
    return [
      "display:inline-flex",
      "align-items:center",
      "gap:4px",
      "box-sizing:border-box",
      "max-width:min(240px,100%)",
      "padding:2px 0",
      "border:0",
      "border-bottom:0",
      "border-radius:0",
      "background:transparent",
      "color:" + color,
      "box-shadow:none",
      "font:500 calc(12.5px*min(var(--trace-page-scale,1),1.647))/1.3 " + OVERLAY_TONES.font,
      "letter-spacing:0",
      "text-transform:none",
      "text-decoration:none",
      "white-space:nowrap",
      "cursor:pointer",
      "vertical-align:middle",
    ].join(";");
  }

  function actionTheme(kind) {
    if (kind === "hide") {
      return { fg: OVERLAY_TONES.ink3, border: OVERLAY_TONES.mutedLine };
    }
    if (kind === "busy") {
      return { fg: OVERLAY_TONES.ink4, border: OVERLAY_TONES.mutedLine };
    }
    if (kind === "error") {
      return { fg: OVERLAY_TONES.rust, border: OVERLAY_TONES.rustLine };
    }
    if (kind === "full") {
      // A plan limit, not an error: secondary ink, not red.
      return { fg: OVERLAY_TONES.ink3, border: OVERLAY_TONES.mutedLine };
    }
    if (kind === "saved") {
      return { fg: OVERLAY_TONES.forest, border: OVERLAY_TONES.forestLine };
    }
    return { fg: OVERLAY_TONES.forest, border: OVERLAY_TONES.forestLine };
  }

  function quickAddStyle(kind) {
    return textActionStyle(actionTheme(kind), kind === "busy" ? "dashed" : "solid");
  }

  function preferenceStyle(btn, theme) {
    var action = btn && btn.getAttribute ? btn.getAttribute("data-trace-hidden-action") : "";
    if (theme === ADDING_THEME) return textActionStyle(actionTheme("busy"), "dashed");
    if (theme === ERROR_THEME) return textActionStyle(actionTheme("error"));
    if (theme === FULL_THEME) return textActionStyle(actionTheme("full"));
    if (action === "undo") return textActionStyle(actionTheme("saved"));
    return textActionStyle(actionTheme("hide"));
  }

  function traceIconEl(kind) {
    var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 14 14");
    svg.setAttribute("fill", "none");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-linecap", "round");
    svg.style.cssText = "width:12px;height:12px;flex:0 0 auto";
    if (kind === "plus") {
      svg.setAttribute("stroke-width", "1.7");
      var v = document.createElementNS("http://www.w3.org/2000/svg", "path");
      v.setAttribute("d", "M7 2v10M2 7h10");
      svg.appendChild(v);
      return svg;
    }
    if (kind === "eyeoff") {
      svg.style.cssText = "width:13px;height:13px;flex:0 0 auto";
      svg.setAttribute("stroke-width", "1.4");
      var a = document.createElementNS("http://www.w3.org/2000/svg", "path");
      a.setAttribute("d", "M1 7s2.2-4 6-4c1 0 1.9.3 2.7.6M13 7s-2.2 4-6 4c-1 0-1.9-.3-2.7-.6M2 2l10 10");
      svg.appendChild(a);
      return svg;
    }
    if (kind === "note") {
      svg.setAttribute("stroke-width", "1.4");
      var n = document.createElementNS("http://www.w3.org/2000/svg", "path");
      n.setAttribute("d", "M4 2.5h5L12 5.5v6H4zM9 2.5v3h3M5.8 8h4.4M5.8 10h3.2");
      svg.appendChild(n);
      return svg;
    }
    if (kind === "tag") {
      svg.setAttribute("stroke-width", "1.4");
      var t = document.createElementNS("http://www.w3.org/2000/svg", "path");
      t.setAttribute("d", "M2.5 3.5v3.7c0 .4.1.7.4 1l4.2 4.2a1.2 1.2 0 0 0 1.8 0l3.5-3.5a1.2 1.2 0 0 0 0-1.8L8.2 2.9a1.4 1.4 0 0 0-1-.4H3.5a1 1 0 0 0-1 1Z");
      svg.appendChild(t);
      var c = document.createElementNS("http://www.w3.org/2000/svg", "circle");
      c.setAttribute("cx", "5.3");
      c.setAttribute("cy", "5.3");
      c.setAttribute("r", "0.7");
      svg.appendChild(c);
      return svg;
    }
    if (kind === "open") {
      svg.setAttribute("stroke-width", "1.5");
      var o = document.createElementNS("http://www.w3.org/2000/svg", "path");
      o.setAttribute("d", "M5.5 3h5.5v5.5M11 3 4 10M3 6.5V12h5.5");
      svg.appendChild(o);
      return svg;
    }
    svg.setAttribute("stroke-width", "1.5");
    var g = document.createElementNS("http://www.w3.org/2000/svg", "g");
    var track = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    track.setAttribute("cx", "7");
    track.setAttribute("cy", "7");
    track.setAttribute("r", "4.9");
    track.setAttribute("opacity", "0.22");
    g.appendChild(track);
    var p = document.createElementNS("http://www.w3.org/2000/svg", "path");
    p.setAttribute("d", "M7 2.1a4.9 4.9 0 0 1 4.6 3.1");
    p.setAttribute("opacity", "0.95");
    g.appendChild(p);
    var spin = document.createElementNS("http://www.w3.org/2000/svg", "animateTransform");
    spin.setAttribute("attributeName", "transform");
    spin.setAttribute("type", "rotate");
    spin.setAttribute("from", "0 7 7");
    spin.setAttribute("to", "360 7 7");
    spin.setAttribute("dur", "0.8s");
    spin.setAttribute("repeatCount", "indefinite");
    g.appendChild(spin);
    svg.appendChild(g);
    return svg;
  }

  function setButtonInlineContent(btn, icon, text) {
    removeWrapChildren(btn);
    if (icon) btn.appendChild(traceIconEl(icon));
    btn.appendChild(document.createTextNode(text));
  }

  // The failed "+ Add to Trace" when the Library is full: same text action,
  // in secondary ink with an info glyph. Tapping it explains the limit.
  function setQuickAddLibraryFull(btn) {
    btn.style.cssText = quickAddStyle("full");
    removeWrapChildren(btn);
    var info = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    info.setAttribute("viewBox", "0 0 14 14");
    info.setAttribute("fill", "none");
    info.setAttribute("stroke", "currentColor");
    info.setAttribute("stroke-width", "1.4");
    info.setAttribute("stroke-linecap", "round");
    info.setAttribute("aria-hidden", "true");
    info.style.cssText = "display:block;flex:0 0 auto;width:12px;height:12px";
    var ring = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    ring.setAttribute("cx", "7");
    ring.setAttribute("cy", "7");
    ring.setAttribute("r", "5.8");
    info.appendChild(ring);
    var stem = document.createElementNS("http://www.w3.org/2000/svg", "path");
    stem.setAttribute("d", "M7 6.3v3.6M7 4.3v.1");
    info.appendChild(stem);
    var label = document.createElement("span");
    label.textContent = "Library full";
    btn.appendChild(info);
    btn.appendChild(label);
    btn.title = "Your Library is full. See Trace Unlimited for no limit.";
    btn.setAttribute("aria-label", "Library full. This story wasn’t added.");
    btn.setAttribute("data-trace-capacity-blocked", "1");
  }

  function setInlineStatusContent(btn, entry) {
    var status = entryDisplayStatusValue(entry);
    removeWrapChildren(btn);
    var dot = document.createElement("span");
    dot.setAttribute("aria-hidden", "true");
    dot.style.cssText = [
      "width:7px",
      "height:7px",
      "border-radius:999px",
      hasNoStatusYet(entry)
        ? "box-shadow:inset 0 0 0 1.25px var(--trace-page-secondary)"
        : "background:" + (STATUS_ACCENT[status] || OVERLAY_TONES.ink3),
      "flex:0 0 auto",
    ].join(";");
    var label = document.createElement("span");
    label.textContent = entryStatusLabel(entry);
    label.style.cssText = "color:" + OVERLAY_TONES.ink2;
    btn.appendChild(dot);
    btn.appendChild(label);
  }

  function surfaceButtonStyle(theme, filled) {
    var color = theme.fg;
    return [
      "display:inline-flex",
      "align-items:center",
      "justify-content:center",
      "gap:8px",
      "box-sizing:border-box",
      "min-height:44px",
      "padding:0 8px",
      "border-radius:8px",
      "border:0",
      "background:transparent",
      "color:" + color,
      "font:500 calc(14px*var(--trace-page-scale,1))/1.2 " + OVERLAY_TONES.font,
      "letter-spacing:0",
      "text-transform:none",
      "text-decoration:none",
      "white-space:nowrap",
      "cursor:pointer",
    ].join(";");
  }

  function surfacePrimaryButtonStyle() {
    return surfaceButtonStyle(
      { bg: "transparent", fg: "var(--trace-page-teal)", border: "transparent" },
      true,
    );
  }

  function surfaceGhostButtonStyle(theme) {
    var t = theme || { fg: OVERLAY_TONES.ink2, border: OVERLAY_TONES.lineStrong };
    return surfaceButtonStyle(
      { bg: "transparent", fg: t.fg || OVERLAY_TONES.ink2, border: t.border || OVERLAY_TONES.lineStrong },
      false,
    );
  }

  function surfaceIconButtonStyle(theme) {
    return [
      surfaceGhostButtonStyle(theme),
      "flex:0 0 auto",
      "width:44px",
      "padding:12px 0",
    ].join(";");
  }

  function isCompactOverlayLayout() {
    try {
      return !!(
        window.matchMedia &&
        window.matchMedia("(max-width: 640px)").matches
      );
    } catch {
      return false;
    }
  }

  function compactAo3HeadingTarget(anchor) {
    var header = anchor && anchor.closest ? anchor.closest(".header.module") : null;
    if (!header) return anchor;
    return (
      header.querySelector('h4.heading a[rel="author"]') ||
      header.querySelector("h4.heading") ||
      anchor
    );
  }

  function isIosSafari() {
    try {
      var ua = navigator.userAgent || "";
      return /iPhone|iPad|iPod/i.test(ua) ||
        (/Macintosh/i.test(ua) && (navigator.maxTouchPoints || 0) > 1);
    } catch (_) {
      return false;
    }
  }

  function noticeSignature(authState, hasAuth) {
    return JSON.stringify({
      state: authState && authState.state ? authState.state : hasAuth ? "connected" : "signed_out",
      updatedAt: authState && authState.updatedAt ? authState.updatedAt : null,
      message: authState && authState.message ? authState.message : null,
      hasAuth: !!hasAuth,
    });
  }

  function shouldShowConnectNotice(authState, hasAuth) {
    var state = authState && authState.state ? authState.state : hasAuth ? "connected" : "signed_out";
    if (state === "upgrade_required") return false;
    if (state === "connected" && hasAuth) return false;
    return state === "signed_out" || state === "reconnect_required" || state === "error" || !hasAuth;
  }

  function dismissConnectNotice(signature) {
    try {
      if (!window.sessionStorage) return;
      window.sessionStorage.setItem(CONNECT_NOTICE_DISMISS_KEY, signature);
    } catch (_) {
    }
  }

  function isConnectNoticeDismissed(signature) {
    try {
      if (!window.sessionStorage) return false;
      return window.sessionStorage.getItem(CONNECT_NOTICE_DISMISS_KEY) === signature;
    } catch (_) {
      return false;
    }
  }

  function removeConnectNotice() {
    var existing = document.querySelector("[" + CONNECT_NOTICE_ATTR + "]");
    if (existing) existing.remove();
  }

  function positionPageNotices() {
    var line = document.querySelector("[" + PAGE_ONLY_ACCESS_ATTR + "]");
    var bottom = line
      ? "calc(max(16px,env(safe-area-inset-bottom)) + " + (line.getBoundingClientRect().height + 8) + "px)"
      : "max(16px,env(safe-area-inset-bottom))";
    document.querySelectorAll("[" + CONNECT_NOTICE_ATTR + "],[" + CAPACITY_NOTICE_ATTR + "]").forEach(function (notice) {
      notice.style.bottom = bottom;
    });
  }

  function renderPageOnlyAccess() {
    var line = document.querySelector("[" + PAGE_ONLY_ACCESS_ATTR + "]");
    if (!persistentAccessMissing || accessPopupOpen) {
      if (line) line.remove();
      positionPageNotices();
      return;
    }
    traceRefreshPageTokens();
    if (!line) {
      line = document.createElement("aside");
      line.setAttribute(PAGE_ONLY_ACCESS_ATTR, "1");
      line.setAttribute("role", "status");
      line.style.cssText = [
        "position:fixed", "right:max(16px,env(safe-area-inset-right))",
        "bottom:max(16px,env(safe-area-inset-bottom))", "z-index:2147483647",
        "box-sizing:border-box", "width:min(360px,calc(100vw - 32px))",
        "padding:14px 16px", "border-radius:14px", "border:0",
        "background:var(--trace-page-surface)", "color:var(--trace-page-ink)",
        "box-shadow:0 0 0 1px color-mix(in srgb,var(--trace-page-rule) 70%,transparent),0 14px 30px -12px rgba(0,0,0,.35)",
        "font:400 calc(13px*var(--trace-page-scale,1))/1.4 " + OVERLAY_TONES.font,
      ].join(";");
      var label = location.hostname.indexOf("fanfiction.net") >= 0 ? "FanFiction.net" : "AO3";
      line.textContent = "Trace is only on for this page. Allow it on " + label + " to keep it on. Click the Trace icon.";
      document.documentElement.appendChild(line);
    }
    positionPageNotices();
  }

  function acceptPersistentAccess(granted, popupOpen) {
    if (typeof popupOpen === "boolean") accessPopupOpen = popupOpen;
    if (typeof granted === "boolean") persistentAccessMissing = !granted;
    renderPageOnlyAccess();
  }

  function checkPersistentAccess() {
    var revision = hostAccessRevision;
    var settled = false;
    function finish(response) {
      if (settled) return;
      settled = true;
      if (revision === hostAccessRevision && response && response.ok) acceptPersistentAccess(response.granted, response.popupOpen);
    }
    try {
      var pending = ext.runtime.sendMessage({ type: "TRACE_ARCHIVE_HOST_ACCESS_GET" }, function (response) {
        finish(ext.runtime.lastError ? null : response);
      });
      if (pending && typeof pending.then === "function") pending.then(finish, function () { finish(null); });
    } catch (_) { }
  }

  function ensureListingFocusStyles() {
    if (document.querySelector("style[data-trace-listing-focus-styles]")) return;
    var style = document.createElement("style");
    style.setAttribute("data-trace-listing-focus-styles", "1");
    style.textContent =
      "[data-trace-library-overlay-wrap] :focus-visible,[data-trace-hidden-placeholder] :focus-visible," +
      "[" + CONNECT_NOTICE_ATTR + "] :focus-visible,[" + CAPACITY_NOTICE_ATTR + "] :focus-visible{" +
        "outline:3px solid var(--trace-page-teal)!important;outline-offset:2px!important}";
    (document.head || document.documentElement).appendChild(style);
  }

  // List-row "+ Add to Trace" and "Hide" keep their look and get a pressed
  // state. In AO3's own action row (margin 7px above, 10px below) their tap
  // area, and the In Library badge's, also grows into that empty space: 7px
  // up toward AO3's fandom links, 10px down toward its tags (about 37px tall
  // in all), and 8px to each side so two never overlap across the 16px gap
  // between them. Other placements sit closer to titles and links, so they
  // keep the button's own hit area.
  var LISTING_ROW_ACTION_SELECTORS = [
    "[" + WRAP_ATTR + "] > button[data-trace-quick-add]",
    "[" + WRAP_ATTR + "] > button[data-trace-hidden-action]",
  ];
  var LISTING_ROW_HIT_AREA_SELECTORS = [
    "[" + WRAP_ATTR + "][data-trace-placement=\"ao3-action-row\"] > button[data-trace-quick-add]",
    "[" + WRAP_ATTR + "][data-trace-placement=\"ao3-action-row\"] > button[data-trace-hidden-action]",
    "[" + WRAP_ATTR + "][data-trace-placement=\"ao3-action-row\"] > button[" + LENS_ATTR + "]",
  ];

  function listingRowActionRule(suffix, body, selectors) {
    return (selectors || LISTING_ROW_ACTION_SELECTORS).map(function (selector) {
      return selector + suffix;
    }).join(",") + "{" + body + "}";
  }

  function ensureListingActionStyles() {
    if (document.querySelector("style[data-trace-listing-action-styles]")) return;
    var style = document.createElement("style");
    style.setAttribute("data-trace-listing-action-styles", "1");
    style.textContent =
      listingRowActionRule("", "position:relative!important") +
      listingRowActionRule("", "position:relative!important", LISTING_ROW_HIT_AREA_SELECTORS.slice(2)) +
      listingRowActionRule(
        "::before",
        "content:\"\"!important;position:absolute!important;" +
          "top:-7px!important;bottom:-10px!important;left:-8px!important;right:-8px!important;" +
          "background:transparent!important;border:0!important;pointer-events:auto!important",
        LISTING_ROW_HIT_AREA_SELECTORS,
      ) +
      listingRowActionRule(":active:not(:disabled)", "opacity:.55!important") +
      listingRowActionRule("[data-trace-pressed=\"1\"]:not(:disabled)", "opacity:.55!important");
    (document.head || document.documentElement).appendChild(style);
  }

  // iOS Safari applies :active only with touch listeners, so mark the press
  // on pointerdown as well.
  function bindPressedLook(btn, onPress) {
    function release() {
      btn.removeAttribute("data-trace-pressed");
    }
    btn.addEventListener("pointerdown", function () {
      if (btn.disabled) return;
      btn.setAttribute("data-trace-pressed", "1");
      if (typeof onPress === "function") onPress();
    });
    btn.addEventListener("pointerup", release);
    btn.addEventListener("pointercancel", release);
    btn.addEventListener("pointerleave", release);
    btn.addEventListener("click", release, true);
  }

  // Runs fn after the browser has painted the current state: rAF fires
  // before the next paint, and a 0ms timeout queued from it runs after. A
  // hidden tab may not run rAF at all, so a 50ms timeout races it and fn
  // runs once, whichever comes first.
  var AFTER_PAINT_FALLBACK_MS = 50;

  function afterNextPaint(fn) {
    var done = false;
    function runOnce() {
      if (done) return;
      done = true;
      fn();
    }
    var raf = typeof window.requestAnimationFrame === "function" ? window.requestAnimationFrame : null;
    if (!raf) {
      setTimeout(runOnce, 0);
      return;
    }
    setTimeout(runOnce, AFTER_PAINT_FALLBACK_MS);
    try {
      raf.call(window, function () {
        setTimeout(runOnce, 0);
      });
    } catch (_) {
      setTimeout(runOnce, 0);
    }
  }

  // Debug timing for list Add. Off unless the AO3 page's localStorage has
  // traceDebugAddTiming = "1" (set it from Web Inspector's console). Marks:
  // press, tap, painted, read, sent, answered; tap is measured from press and
  // the rest from tap.
  var QUICK_ADD_TIMING_FLAG = "traceDebugAddTiming";
  var QUICK_ADD_TIMING_PREFIX = "trace-add:";

  function quickAddTimingEnabled() {
    try {
      return !!(window.localStorage && window.localStorage.getItem(QUICK_ADD_TIMING_FLAG) === "1");
    } catch (_) {
      return false;
    }
  }

  function quickAddTimingMark(name) {
    if (!quickAddTimingEnabled()) return;
    var perf = window.performance;
    if (!perf || typeof perf.mark !== "function") return;
    try {
      perf.mark(QUICK_ADD_TIMING_PREFIX + name);
      if (name === "press") return;
      var from = name === "tap" ? "press" : "tap";
      var measure = perf.measure(
        QUICK_ADD_TIMING_PREFIX + from + "→" + name,
        QUICK_ADD_TIMING_PREFIX + from,
        QUICK_ADD_TIMING_PREFIX + name,
      );
      if (measure && typeof measure.duration === "number" && window.console) {
        window.console.info("[Trace] Add " + from + "→" + name + ": " + Math.round(measure.duration) + " ms");
      }
    } catch (_) {
    }
  }

  function renderConnectNotice(authState, hasAuth) {
    traceRefreshPageTokens();
    ensureListingFocusStyles();
    var signature = noticeSignature(authState, hasAuth);
    if (!shouldShowConnectNotice(authState, hasAuth) || isConnectNoticeDismissed(signature)) {
      removeConnectNotice();
      return;
    }

    var state = authState && authState.state ? authState.state : hasAuth ? "connected" : "signed_out";
    var helpUrl = usefulTraceUrl(authState && authState.helpUrl);
    var appLink = state !== "reconnect_required" && state !== "error" && isIosSafari();
    var reconnect = state === "reconnect_required" && !(authState && authState.neverConnected === true);
    var heading =
      reconnect
        ? "Sign in again"
        : state === "error"
          ? "Check Trace connection"
          : "Connect Trace";
    var connectFlow = usesArchiveConnect() && state !== "error";
    var message =
      (authState && authState.message) ||
      (connectFlow
        ? "Connect the extension to your Trace account to see your library here and save stories."
        : "Open Trace and sign in once to connect. Then reload this AO3 or FanFiction.net tab.");
    if (connectFlow && archiveConnectState === "opened") {
      message = "Sign in to Trace in the tab that opened. This page updates once you’re connected.";
    }
    if (appLink) {
      heading = "Finish setup in the Trace app";
      message = "Open Trace and finish Safari setup there, signing in first if asked. Then come back; nothing has been saved yet.";
    }

    var existing = document.querySelector("[" + CONNECT_NOTICE_ATTR + "]");
    if (!existing) {
      existing = document.createElement("aside");
      existing.setAttribute(CONNECT_NOTICE_ATTR, "1");
      existing.style.cssText = [
        "position:fixed",
        "right:max(16px,env(safe-area-inset-right))",
        "bottom:max(16px,env(safe-area-inset-bottom))",
        "z-index:2147483647",
        "box-sizing:border-box",
        "width:min(360px,calc(100vw - 32px))",
        "padding:14px 16px 6px",
        "border-radius:14px",
        "background:var(--trace-page-surface)",
        "color:" + OVERLAY_TONES.ink,
        "border:0",
        "box-shadow:0 0 0 1px color-mix(in srgb,var(--trace-page-rule) 70%,transparent),0 14px 30px -12px rgba(0,0,0,.35)",
        "font:400 calc(13px*var(--trace-page-scale,1))/1.4 " + OVERLAY_TONES.font,
      ].join(";");

      var closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.setAttribute("aria-label", "Dismiss Trace notice");
      closeBtn.style.cssText = [
        "position:absolute",
        "top:4px",
        "right:4px",
        "width:44px",
        "height:44px",
        "display:inline-flex",
        "align-items:center",
        "justify-content:center",
        "padding:0",
        "border:0",
        "border-radius:22px",
        "background:transparent",
        "color:var(--trace-page-tertiary)",
        "cursor:pointer",
      ].join(";");
      var closeGlyph = traceSvgEl("0 0 12 12", { fill: "none", stroke: "currentColor", "stroke-width": "1.7", "stroke-linecap": "round" },
        [["path", { d: "M1.5 1.5l9 9M10.5 1.5l-9 9" }]]);
      closeGlyph.style.cssText = "display:block;width:12px;height:12px";
      closeBtn.appendChild(closeGlyph);
      closeBtn.addEventListener("click", function () {
        dismissConnectNotice(signature);
        removeConnectNotice();
      });

      var headingEl = document.createElement("div");
      headingEl.setAttribute("data-trace-connect-notice-heading", "1");
      headingEl.style.cssText = [
        "margin:0 36px 4px 0",
        "font:600 calc(17px*var(--trace-page-scale,1))/1.3 " + OVERLAY_TONES.font,
        "letter-spacing:0",
        "color:" + OVERLAY_TONES.ink,
      ].join(";");

      var messageEl = document.createElement("div");
      messageEl.setAttribute("data-trace-connect-notice-message", "1");
      messageEl.style.cssText = [
        "margin:0 0 2px 0",
        "color:" + OVERLAY_TONES.ink3,
        "font:400 calc(13px*var(--trace-page-scale,1))/1.4 " + OVERLAY_TONES.font,
      ].join(";");

      var cta = document.createElement("a");
      cta.setAttribute("data-trace-connect-notice-cta", "1");
      cta.style.cssText = [
        "display:inline-flex",
        "align-items:center",
        "justify-content:center",
        "box-sizing:border-box",
        "min-height:44px",
        "margin-left:-8px",
        "padding:0 8px",
        "border-radius:8px",
        "background:transparent",
        "color:var(--trace-page-teal)",
        "border:0",
        "text-decoration:none",
        "font:500 calc(14px*var(--trace-page-scale,1))/1.2 " + OVERLAY_TONES.font,
        "letter-spacing:0",
        "text-transform:none",
      ].join(";");
      cta.target = "_blank";
      cta.rel = "noopener noreferrer";

      existing.appendChild(closeBtn);
      existing.appendChild(headingEl);
      existing.appendChild(messageEl);
      existing.appendChild(cta);
      document.documentElement.appendChild(existing);
    }

    existing.querySelector("[data-trace-connect-notice-heading]").textContent = heading;
    existing.querySelector("[data-trace-connect-notice-heading]").style.color = OVERLAY_TONES.ink;
    existing.querySelector("[data-trace-connect-notice-message]").textContent = message;
    var ctaEl = existing.querySelector("[data-trace-connect-notice-cta]");
    ctaEl.onclick = null;
    ctaEl.removeAttribute("aria-disabled");
    if (appLink) {
      ctaEl.href = "traceauth://open?destination=extension-connect";
      ctaEl.removeAttribute("target");
      ctaEl.textContent = "Open Trace app";
    } else if (connectFlow) {
      ctaEl.href = helpUrl;
      ctaEl.target = "_blank";
      ctaEl.textContent =
        archiveConnectState === "connecting"
          ? "Connecting…"
          : reconnect
            ? "Reconnect"
            : "Connect";
      if (archiveConnectState === "connecting") ctaEl.setAttribute("aria-disabled", "true");
      ctaEl.onclick = function (event) {
        event.preventDefault();
        event.stopPropagation();
        requestArchiveConnect();
      };
    } else {
      ctaEl.href = helpUrl;
      ctaEl.target = "_blank";
      ctaEl.textContent =
        state === "signed_out"
          ? "Open Trace to connect"
          : state === "error"
            ? "Open Trace for help"
            : "Open Trace to reconnect";
    }

    var closeEl = existing.querySelector("button[aria-label='Dismiss Trace notice']");
    if (closeEl) {
      closeEl.onclick = function () {
        dismissConnectNotice(signature);
        removeConnectNotice();
      };
    }
    positionPageNotices();
  }

  function isSingleWorkPage() {
    var p = location.pathname;
    return /\/works\/\d+(\/|$)/.test(p) || /\/s\/\d+(\/|$)/.test(p);
  }

  // The story's own address, without a collection prefix or chapter.
  function ao3ListingWorkUrl(anchor) {
    var u = new URL(anchor.getAttribute("href"), document.baseURI);
    u.pathname = u.pathname.replace(AO3_COLLECTION_PREFIX, "");
    return u.href.replace(/\/chapters\/\d+.*$/, "");
  }

  // Every rel="author" link ("A, B"); with none, the byline's own text
  // ("Anonymous"), without the title or a gift recipient.
  function ao3ListingAuthorText(row, anchor) {
    var heading = row.querySelector("h4.heading");
    if (!heading) return null;
    var names = [];
    heading.querySelectorAll('a[rel="author"]').forEach(function (link) {
      var name = (link.textContent || "").replace(/\s+/g, " ").trim();
      if (name && names.indexOf(name) < 0) names.push(name);
    });
    if (names.length) return names.join(", ");
    var text = "";
    var titleLink = anchor && heading.contains(anchor) ? anchor : null;
    var seenTitle = !titleLink;
    for (var node = heading.firstChild; node; node = node.nextSibling) {
      if (node === titleLink) {
        seenTitle = true;
        continue;
      }
      if (!seenTitle) continue;
      if (node.nodeType === 3) text += node.nodeValue || "";
      else if (node.nodeType === 1 && !node.hasAttribute(ATTR) && !node.hasAttribute(WRAP_ATTR)) text += node.textContent || "";
    }
    var match = text.replace(/\s+/g, " ").trim().match(/^by\s+(.+?)(?:\s+for\s+.*)?$/i);
    var byline = match ? match[1].trim() : "";
    return byline && byline.length <= 200 ? byline : null;
  }

  function scrapeAO3ListingRow(anchor) {
    var row = anchor.closest('li.work.blurb, li.work[id^="work_"], .work.blurb');
    if (!row) return null;
    var title = (anchor.textContent || "").trim();
    var author = ao3ListingAuthorText(row, anchor);
    var ratingEl = row.querySelector(".required-tags .rating");
    var rating = ratingEl
      ? (ratingEl.getAttribute("title") || ((ratingEl.textContent || "").trim() || null))
      : null;
    var req = row.querySelector(".required-tags");
    var reqText = req ? req.textContent || "" : "";
    var status = /Complete Work/i.test(reqText)
      ? "complete"
      : /Work in Progress/i.test(reqText)
        ? "wip"
        : null;
    var stats = row.querySelector("dd.stats dl.stats") || row.querySelector("dl.stats");
    var langDd = stats && stats.querySelector("dd.language");
    var language = langDd ? (langDd.textContent || "").trim() : null;
    var wordsDd = stats && stats.querySelector("dd.words");
    var words = wordsDd ? parseInt((wordsDd.textContent || "").replace(/[\s,]/g, ""), 10) : null;
    var chDd = stats && stats.querySelector("dd.chapters");
    var chRaw = chDd ? (chDd.textContent || "").trim() : null;
    var chPub = null;
    var cht = null;
    if (chRaw) {
      var chMatch = chRaw.match(/(\d+)\s*\/\s*(\d+|\?)/);
      if (chMatch) {
        chPub = parseInt(chMatch[1], 10);
        cht = chMatch[2] === "?" ? null : parseInt(chMatch[2], 10);
      }
    }
    var kudosDd = stats && stats.querySelector("dd.kudos");
    var hitsDd = stats && stats.querySelector("dd.hits");
    var bookmarksDd = stats && stats.querySelector("dd.bookmarks");
    var commentsDd = stats && stats.querySelector("dd.comments");
    var kudos = kudosDd ? parseInt((kudosDd.textContent || "").replace(/[\s,]/g, ""), 10) : null;
    var hits = hitsDd ? parseInt((hitsDd.textContent || "").replace(/[\s,]/g, ""), 10) : null;
    var bookmarks = bookmarksDd ? parseInt((bookmarksDd.textContent || "").replace(/[\s,]/g, ""), 10) : null;
    var comments = commentsDd ? parseInt((commentsDd.textContent || "").replace(/[\s,]/g, ""), 10) : null;
    var pubDd = stats && stats.querySelector("dd.published");
    var updDd = stats && stats.querySelector("dd.status");
    var published = pubDd ? (pubDd.textContent || "").trim() : null;
    var updated = updDd ? (updDd.textContent || "").trim() : null;
    if (!updated) {
      var dt = row.querySelector(".header p.datetime, p.datetime");
      updated = dt ? (dt.textContent || "").trim() : null;
    }
    var fandoms = Array.from(
      row.querySelectorAll("h5.fandoms a.tag, .fandoms a.tag"),
      function (el) {
        return (el.textContent || "").trim();
      },
    ).filter(Boolean);
    fandoms = Array.from(new Set(fandoms)).slice(0, 20);
    var relationshipTags = Array.from(
      row.querySelectorAll("ul.tags.commas li.relationships a.tag"),
      function (el) {
        return (el.textContent || "").trim();
      },
    ).filter(Boolean);
    relationshipTags = Array.from(new Set(relationshipTags)).slice(0, 80);
    var rels = relationshipTags.filter(function (tag) {
      return tag.indexOf("/") >= 0;
    });
    var characters = Array.from(
      row.querySelectorAll("ul.tags.commas li.characters a.tag"),
      function (el) {
        return (el.textContent || "").trim();
      },
    ).filter(Boolean);
    characters = Array.from(new Set(characters));
    var relParts = [];
    var relSeen = new Set();
    relationshipTags.forEach(function (tag) {
      String(tag || "")
        .split(/\s*(?:\/|&\s*)\s*/)
        .map(function (part) {
          return part.trim();
        })
        .filter(Boolean)
        .forEach(function (part) {
          if (!relSeen.has(part)) {
            relSeen.add(part);
            relParts.push(part);
          }
        });
    });
    var charsUnion = Array.from(new Set(relParts.concat(characters))).slice(0, 120);
    var tags = Array.from(
      row.querySelectorAll("ul.tags.commas li.freeforms a.tag"),
      function (el) {
        return (el.textContent || "").trim();
      },
    ).filter(Boolean);
    tags = Array.from(new Set(tags)).slice(0, 200);
    var warnings = Array.from(
      row.querySelectorAll(
        "ul.tags.commas li.warnings a.tag, ul.tags.commas li[class*='warning'] a.tag, dd.warning.tags a.tag, .work .tags li.warnings a.tag",
      ),
      function (el) {
        return (el.textContent || "").trim();
      },
    ).filter(Boolean);
    if (!warnings.length && req) {
      Array.from(req.querySelectorAll("span.warnings[title], .warnings[title]")).forEach(function (el) {
        var raw = el.getAttribute("title") || "";
        raw.split(/\s*,\s*/).forEach(function (part) {
          if (part) warnings.push(part.trim());
        });
      });
    }
    warnings = Array.from(new Set(warnings)).slice(0, 20);
    var categories = Array.from(
      row.querySelectorAll("dd.category.tags a.tag"),
      function (el) {
        return (el.textContent || "").trim();
      },
    ).filter(Boolean);
    if (!categories.length) {
      var catEl = row.querySelector(".required-tags .category");
      var catTitle = catEl && catEl.getAttribute("title");
      if (catTitle) {
        categories = catTitle.split(/\s*,\s*/).map(function (part) {
          return part.trim();
        }).filter(Boolean);
      }
    }
    categories = Array.from(new Set(categories)).slice(0, 10);
    var summary = blockText(row.querySelector("blockquote.userstuff.summary, .userstuff.summary")) || null;
    return {
      src: "ao3",
      ctx: "listing",
      u: ao3ListingWorkUrl(anchor),
      t: title || "",
      a: author || "",
      r: rating,
      s: status,
      l: language,
      w: (words && Number.isFinite(words)) ? words : null,
      k: (kudos && Number.isFinite(kudos)) ? kudos : null,
      h: (hits && Number.isFinite(hits)) ? hits : null,
      bk: (bookmarks && Number.isFinite(bookmarks)) ? bookmarks : null,
      cc: (comments && Number.isFinite(comments)) ? comments : null,
      wrn: warnings,
      cat: categories,
      pub: published,
      upd: updated,
      chn: 1,
      cht: (cht && Number.isFinite(cht)) ? cht : null,
      chPub: (chPub && Number.isFinite(chPub)) ? chPub : null,
      fms: fandoms,
      rels: rels,
      ra: relationshipTags,
      chars: charsUnion,
      tags: tags,
      sm: summary,
    };
  }

  function extractTextSummaryFromFfnListingRow(listedRow) {
    if (!listedRow) return null;
    var row = listedRow.cloneNode(true);
    row.querySelectorAll("[" + WRAP_ATTR + "], .z-indent .xgray, .zindent .xgray").forEach(function (el) {
      el.remove();
    });
    var desktopSummaryNode = row.querySelector(".z-indent, .zindent");
    if (desktopSummaryNode) {
      var desktopSummary = (desktopSummaryNode.textContent || "")
        .replace(/\s+/g, " ")
        .trim();
      if (desktopSummary) return desktopSummary;
    }

    var authorEl = row.querySelector('a[href*="/u/"]');
    var grayMeta = row.querySelector("div.gray, .xgray");
    if (!authorEl) return null;

    var out = "";
    var node = authorEl.nextSibling;
    while (node) {
      if (grayMeta && node === grayMeta) break;
      if (node.nodeType === 3) {
        out += " " + (node.nodeValue || "");
      } else if (node.nodeType === 1) {
        out += " " + ((node.textContent || ""));
      }
      node = node.nextSibling;
    }

    var summary = out.replace(/\s+/g, " ").trim();
    return summary || null;
  }

  function scrapeFFNListingRow(anchor) {
    var row = anchor.closest(".z-list") || anchor.parentElement;
    if (!row) return null;
    var title = (anchor.textContent || "").trim();
    var authorEl = row.querySelector('a[href*="/u/"]');
    var author = authorEl ? (authorEl.textContent || "").trim() : null;
    var summary = extractTextSummaryFromFfnListingRow(row);
    return {
      src: "ffn",
      ctx: "listing",
      u: new URL(anchor.getAttribute("href"), document.baseURI).href,
      t: title || "",
      a: author || "",
      sm: summary,
      w: null,
      chn: 1,
      cht: null,
    };
  }

  var SAVE_ROW_SELECTORS = {
    ao3: 'li.bookmark.blurb, li.work.blurb, li.work[id^="work_"], .work.blurb',
    ffn: ".z-list, div.bs.brb",
  };

  // Read only the tapped row with the collector's own reader, which reads more
  // than the scrapers here do. A full-page collect() walks every row and made a
  // list Add feel slow on iPhone. The collector runs in its own scope, so it
  // publishes each reader by name.
  function readListingRowItem(platform, anchor, workKey) {
    var readRow = platform === "ffn"
      ? globalThis.__traceReadFfnListingRow
      : globalThis.__traceReadAo3ListingRow;
    var workId = workKey ? String(workKey).split(":")[1] : null;
    var row = anchor && anchor.closest ? anchor.closest(SAVE_ROW_SELECTORS[platform]) : null;
    if (!row || !workId || typeof readRow !== "function") return null;
    try {
      var item = readRow(row, workId);
      return item && item.u && item.t ? item : null;
    } catch (_) {
      return null;
    }
  }

  function scrapeListingItem(platform, anchor, workKey) {
    if (platform === "ao3") {
      return readListingRowItem(platform, anchor, workKey) || scrapeAO3ListingRow(anchor);
    }
    if (platform === "ffn") {
      return readListingRowItem(platform, anchor, workKey) || scrapeFFNListingRow(anchor);
    }
    return null;
  }

  function fallbackKeyFromUrl(absUrl) {
    try {
      var u = new URL(absUrl);
      var host = (u.hostname || "").toLowerCase();
      var path = u.pathname || "";

      if (
        host === "archiveofourown.org" ||
        host.endsWith(".archiveofourown.org") ||
        host === "archiveofourown.gay" ||
        host.endsWith(".archiveofourown.gay") ||
        host === "archive.transformativeworks.org" ||
        host === "ao3.org" ||
        host.endsWith(".ao3.org")
      ) {
        var ao3Match = path.match(/\/works\/(\d+)/);
        if (ao3Match) {
          return {
            platform: "ao3",
            workId: ao3Match[1],
            key: "ao3:" + ao3Match[1],
          };
        }
      }

      if (/^(?:www\.|m\.)?fanfiction\.net$/.test(host)) {
        var ffnMatch = path.match(/\/s\/(\d+)/);
        if (ffnMatch) {
          return {
            platform: "ffn",
            workId: ffnMatch[1],
            key: "ffn:" + ffnMatch[1],
          };
        }
      }

      return null;
    } catch {
      return null;
    }
  }

  function keyFromAbsoluteUrl(absUrl) {
    const fn = globalThis.traceExternalStoryKeyFromUrl;
    if (typeof fn === "function") {
      try {
        return fn(absUrl);
      } catch {
      }
    }
    return fallbackKeyFromUrl(absUrl);
  }

  function normalizeChapters(raw) {
    if (!raw || typeof raw !== "object") return undefined;
    if (
      typeof raw.current !== "number" ||
      !Number.isFinite(raw.current)
    ) {
      return undefined;
    }
    var chapters = {
      current: raw.current,
      total:
        raw.total === null || raw.total === undefined
          ? null
          : Number(raw.total),
    };
    if (chapters.total !== null && !Number.isFinite(chapters.total)) {
      chapters.total = null;
    }
    return chapters;
  }

  function normalizeBrowsePreference(raw) {
    if (!raw || typeof raw !== "object") return null;
    if (raw.browsePreference && typeof raw.browsePreference === "object") {
      return { hidden: raw.browsePreference.hidden === true };
    }
    if (raw.hidden === true) return { hidden: true };
    return null;
  }

  function normalizeWorkMark(raw) {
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

  function normalizePrivateContext(raw) {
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

  function normalizeWorkStatus(raw) {
    if (typeof raw !== "string") return undefined;
    var normalized = raw.trim().toLowerCase();
    if (
      normalized === "complete" ||
      normalized === "wip" ||
      normalized === "abandoned" ||
      normalized === "unknown"
    ) {
      return normalized;
    }
    return undefined;
  }

  function normalizeCatchupState(raw) {
    if (typeof raw !== "string") return undefined;
    var normalized = raw.trim().toUpperCase();
    if (normalized === "UP" || normalized === "BEHIND" || normalized === "UNKNOWN") {
      return normalized;
    }
    return undefined;
  }

  function normalizeNewChapterCount(raw) {
    if (raw === undefined || raw === null) return undefined;
    var count = Number(raw);
    if (!Number.isFinite(count) || count < 0) return undefined;
    return Math.trunc(count);
  }

  function normalizeRating(raw) {
    if (raw === undefined || raw === null) return undefined;
    var rating = Number(raw);
    if (!Number.isFinite(rating)) return undefined;
    return Math.max(0, Math.min(5, Math.trunc(rating)));
  }

  function normalizeCanonicalReaderStatus(raw) {
    if (typeof raw !== "string") return null;
    var status = raw.trim().toUpperCase();
    if (status === "PLANNING") return "SAVED";
    if (status === "COMPLETED") return "FINISHED";
    if (
      status === "SAVED" ||
      status === "READING" ||
      status === "CAUGHT_UP" ||
      status === "PAUSED" ||
      status === "FINISHED" ||
      status === "DROPPED"
    ) {
      return status;
    }
    return null;
  }

  function legacyReaderStatus(status) {
    var canonical = normalizeCanonicalReaderStatus(status);
    if (canonical === "SAVED") return "PLANNING";
    if (canonical === "CAUGHT_UP") return "READING";
    if (canonical === "FINISHED") return "COMPLETED";
    return canonical;
  }

  function normalizeOverlayEntry(raw, preferenceRaw) {
    var preference = normalizeBrowsePreference(preferenceRaw);
    if (raw == null) {
      return preference && preference.hidden
        ? { status: null, readerStatus: null, hidden: true }
        : null;
    }
    if (typeof raw === "string") {
      return {
        status: raw,
        readerStatus: raw,
        canonicalReaderStatus: normalizeCanonicalReaderStatus(raw),
        chapters: undefined,
        hidden: preference && preference.hidden === true,
      };
    }
    if (typeof raw === "object") {
      var entryPreference = normalizeBrowsePreference(raw);
      var hidden =
        (entryPreference && entryPreference.hidden === true) ||
        (preference && preference.hidden === true);
      var status = typeof raw.status === "string" ? raw.status : null;
      var readerStatus =
        typeof raw.readerStatus === "string" ? raw.readerStatus : status;
      var canonicalReaderStatus =
        normalizeCanonicalReaderStatus(raw.canonicalReaderStatus) ||
        normalizeCanonicalReaderStatus(readerStatus || status);
      if (!status && !readerStatus && !canonicalReaderStatus && !hidden) return null;
      return {
        status: status,
        readerStatus: readerStatus,
        canonicalReaderStatus: canonicalReaderStatus,
        statusMark: raw.statusMark === "unset" || raw.statusMark === "unknown" ? raw.statusMark : undefined,
        entryId: typeof raw.entryId === "string" ? raw.entryId : undefined,
        chapters: normalizeChapters(raw.chapters),
        hidden: hidden,
        workMark: normalizeWorkMark(raw.workMark),
        privateContext: normalizePrivateContext(raw.privateContext),
        workStatus: normalizeWorkStatus(raw.workStatus),
        workStatusProvenance: typeof raw.workStatusProvenance === "string" ? raw.workStatusProvenance : undefined,
        catchupState: normalizeCatchupState(raw.catchupState),
        newChapterCount: normalizeNewChapterCount(raw.newChapterCount),
        rating: normalizeRating(raw.rating),
        lastReadAt: typeof raw.lastReadAt === "string" ? raw.lastReadAt : undefined,
        __traceStatusPending: raw.__traceStatusPending === true,
        __traceStatusTarget: typeof raw.__traceStatusTarget === "string" ? raw.__traceStatusTarget : undefined,
        __traceStatusError: raw.__traceStatusError || undefined,
      };
    }
    return null;
  }

  function chaptersForStatusDisplay(status, chapters) {
    if (!chapters || typeof chapters.current !== "number") return chapters;
    return status === "SAVED" || chapters.current > 0 ? chapters : null;
  }

  function chapterSuffix(status, chapters) {
    if (status === "PLANNING" || status === "SAVED") return "";
    var displayChapters = chaptersForStatusDisplay(status, chapters);
    if (!displayChapters || typeof displayChapters.current !== "number") return "";
    var t = displayChapters.total;
    var frac = t == null ? displayChapters.current + "/?" : displayChapters.current + "/" + t;
    return " \u00b7 " + frac;
  }

  function progressClause(status, chapters) {
    if (status === "PLANNING" || status === "SAVED") return "";
    var displayChapters = chaptersForStatusDisplay(status, chapters);
    if (!displayChapters || typeof displayChapters.current !== "number") return "";
    if (displayChapters.total == null) {
      return ", chapter " + displayChapters.current + " (total unknown)";
    }
    return ", chapter " + displayChapters.current + " of " + displayChapters.total;
  }

  function ao3PublishedChaptersNearAnchor(anchor) {
    var row = anchor.closest(
      'li.work.blurb, li.work[id^="work_"], .work.blurb',
    );
    if (!row) return null;
    var stats =
      row.querySelector("dd.stats dl.stats") || row.querySelector("dl.stats");
    var dd = stats && stats.querySelector("dd.chapters");
    if (!dd) return null;
    var raw = (dd.textContent || "").replace(/\s+/g, " ").trim();
    var m = raw.match(/(\d+)\s*\/\s*(\d+|\?)/);
    if (m) {
      var pub = parseInt(m[1], 10);
      return Number.isFinite(pub) ? pub : null;
    }
    var lone = raw.match(/^(\d+)/);
    if (lone) {
      var n = parseInt(lone[1], 10);
      return Number.isFinite(n) ? n : null;
    }
    return null;
  }

  function ffnRowDetails(anchor) {
    var row = listingRowForAnchor("ffn", anchor) || anchor.parentElement;
    if (!row) return "";
    // div.gray: FanFiction.net's phone lists.
    var metaNode = row.querySelector(
      ".z-padtop2.xgray, .xgray.xcontrast_txt, .xgray, div.gray",
    );
    if (!metaNode) return "";
    // Without the reading time Trace adds, which can land after "complete".
    var site = metaNode.cloneNode(true);
    site.querySelectorAll("[data-trace-pace-estimate]").forEach(function (el) { el.remove(); });
    return (site.textContent || "").replace(/\s+/g, " ").trim();
  }

  function ffnPublishedChaptersNearAnchor(anchor) {
    var m = ffnRowDetails(anchor).match(/Chapters:\s*(\d+)/i);
    if (!m) return null;
    var n = parseInt(m[1], 10);
    return Number.isFinite(n) ? n : null;
  }

  function publishedChaptersNearAnchor(platform, anchor) {
    if (platform === "ao3") return ao3PublishedChaptersNearAnchor(anchor);
    if (platform === "ffn") return ffnPublishedChaptersNearAnchor(anchor);
    return null;
  }

  function rowSaysComplete(platform, anchor) {
    if (platform === "ffn") {
      // Phone lists end ", complete"; the others " - Complete". A character can
      // be a "Complete Stranger", so it has to stand on its own.
      return /(?:\s-|,|Status:)\s*complete(?=$|,|\s-\s)/i.test(ffnRowDetails(anchor));
    }
    var item = platform === "ao3" ? scrapeAO3ListingRow(anchor) : null;
    return !!item && item.s === "complete";
  }

  function siteChaptersAheadDelta(platform, anchor, entry) {
    if (!entry || !entry.chapters) return null;
    var pub = publishedChaptersNearAnchor(platform, anchor);
    if (pub == null) return null;
    var cur = entry.chapters.current;
    var tot = entry.chapters.total;
    var cap = Math.max(
      typeof cur === "number" && Number.isFinite(cur) ? cur : 0,
      typeof tot === "number" && Number.isFinite(tot) ? tot : 0,
    );
    if (!(pub > cap)) return null;
    return pub - cap;
  }

  // Trace may not have heard about a new chapter yet, but the row in front of
  // the reader shows it. If they've read every chapter Trace knows of, any past
  // their place is new. Otherwise it takes more than the total Trace has, which
  // on AO3 is the planned one (90 for "41/90").
  function rowShowsNewChapters(platform, anchor, entry) {
    if (!entry || !entry.chapters) return false;
    if (entryCatchupState(entry) === "UP") {
      return siteChaptersAheadDelta(platform, anchor, {
        chapters: { current: entry.chapters.current },
      }) > 0;
    }
    return typeof entry.chapters.total === "number" &&
      siteChaptersAheadDelta(platform, anchor, entry) > 0;
  }

  // Collection and challenge listings link stories as
  // /collections/<name>/works/<id>; the background reads the same prefix.
  const AO3_COLLECTION_PREFIX = /^\/collections\/[A-Za-z0-9_]{1,255}(?=\/works\/)/;

  function isDecoratableWorkLink(absUrl, info) {
    try {
      const u = new URL(absUrl);
      let path = u.pathname;
      if (path.length > 1 && path.endsWith("/")) {
        path = path.slice(0, -1);
      }
      if (info.platform === "ao3") {
        return /^\/works\/\d+$/.test(path.replace(AO3_COLLECTION_PREFIX, ""));
      }
      if (info.platform === "ffn") {
        return /^\/s\/\d+\/\d+(?:\/|$)/.test(u.pathname);
      }
      return false;
    } catch {
      return false;
    }
  }

  function statusDisplay(entry) {
    var status = entryDisplayStatusValue(entry);
    if (!status) return null;
    var label = entryStatusLabel(entry);
    var suffix = chapterSuffix(status, entry.chapters);
    return label + suffix;
  }

  function statusOnlyDisplay(entry) {
    var status = entryDisplayStatusValue(entry);
    return status ? entryStatusLabel(entry) : null;
  }

  function alreadySetStatus(error) {
    if (error === "already_finished" || error === "finished_elsewhere") return "FINISHED";
    return error === "already_dropped" ? "DROPPED" : null;
  }

  function statusFailed(entry) {
    return !!(entry && entry.__traceStatusError && !alreadySetStatus(entry.__traceStatusError));
  }

  function lensHeadline(entry) {
    if (!entry) return "Trace";
    if (entry.__traceStatusPending) return "Saving…";
    if (statusFailed(entry)) return "Update failed";
    if (entry.hidden) return "Hidden";
    var display = statusDisplay(entry);
    if (display) return display;
    var newChapters = newChaptersDisplay(entry, false);
    if (newChapters) return newChapters;
    return "Saved";
  }

  function lensCaption(entry) {
    if (!entry) return "";
    if (entry.__traceStatusPending) {
      return entry.__traceStatusTarget
        ? "Saving " + statusChoiceLabel(entry.__traceStatusTarget)
        : "Saving reading status";
    }
    if (statusFailed(entry)) return "Tap to retry";
    if (entry.hidden) return "Hidden from browsing";
    var newChapters = newChaptersDisplay(entry, false);
    if (newChapters) {
      var parts = [];
      var statusLabel = statusOnlyDisplay(entry);
      if (statusLabel) parts.push(statusLabel);
      return parts.length ? parts.join(" \u00b7 ") : "New chapters available";
    }
    if (entry.privateContext && (entry.privateContext.hasNotes || entry.privateContext.tagCount > 0)) {
      return entry.privateContext.hasNotes ? "Your notes saved" : "Your tags saved";
    }
    return "In your Library";
  }

  function entryStatusValue(entry) {
    return entry && (entry.readerStatus || entry.status) ? entry.readerStatus || entry.status : null;
  }

  function entryDisplayStatusValue(entry) {
    return (
      normalizeCanonicalReaderStatus(entry && entry.canonicalReaderStatus) ||
      normalizeCanonicalReaderStatus(entryStatusValue(entry))
    );
  }

  // Brought in from an AO3 History and not given a status yet. Trace keeps it
  // as Saved underneath, and the mark says nobody chose that.
  function hasNoStatusYet(entry) {
    return !!(entry && entry.statusMark) && entryDisplayStatusValue(entry) === "SAVED";
  }

  function entryStatusLabel(entry) {
    return hasNoStatusYet(entry) ? "No status yet" : statusChoiceLabel(entryDisplayStatusValue(entry));
  }

  function statusChoiceLabel(status) {
    return LABEL[status] || status;
  }

  function statusControlChoiceLabel(status) {
    return statusChoiceLabel(status);
  }

  function workStatusLabel(workStatus) {
    if (workStatus === "complete") return "Complete";
    if (workStatus === "wip") return "Ongoing";
    if (workStatus === "abandoned") return "Abandoned";
    return null;
  }

  // New chapters are counted from the reader's place. A story that's only
  // saved hasn't been started, so every posted chapter would count as new
  // the moment it's saved ("+20 new" on a 20-chapter story). Saved stories
  // show no new-chapter count or catch-up state.
  function entryCatchupState(entry) {
    if (!entry || entryDisplayStatusValue(entry) === "SAVED") return null;
    return entry.catchupState || null;
  }

  // "+N new" means chapters posted since the reader caught up. Partway
  // through a story, the chapters after the place are unread, not new, and
  // the fraction (3/52) already says how many are left.
  function entryShowsNewChapters(entry) {
    if (entryCatchupState(entry) !== "BEHIND") return false;
    var status = entryDisplayStatusValue(entry);
    return status === "CAUGHT_UP" || status === "FINISHED";
  }

  function newChaptersDisplay(entry, compact) {
    if (!entryShowsNewChapters(entry)) return null;
    var count = entry.newChapterCount;
    if (typeof count === "number" && Number.isFinite(count)) {
      if (count <= 0) return null;
      if (compact) return "+" + String(count) + " new";
      return (
        "+" +
        String(count) +
        " new " +
        (count === 1 ? "chapter" : "chapters")
      );
    }
    return compact ? "New" : "New chapters";
  }

  // Chapters posted since the reader caught up, when Trace knows how many.
  function newChapterCountValue(entry) {
    if (!entryShowsNewChapters(entry)) return 0;
    var count = entry.newChapterCount;
    if (typeof count !== "number" || !Number.isFinite(count) || count <= 0) return 0;
    return Math.trunc(count);
  }

  function newChaptersSpoken(count) {
    return count + (count === 1 ? " new chapter" : " new chapters");
  }

  // The hiatus/abandoned challenge's "+N new" is left out when the row
  // already shows the story's own +N new (Caught up or Finished).
  function workMarkChallengeText(entry) {
    var challenge = entry && entry.workMark && entry.workMark.challenge;
    if (!challenge || newChapterCountValue(entry) > 0) return null;
    return challenge.chapterDelta ? "+" + challenge.chapterDelta + " new" : "Updated";
  }

  // What VoiceOver reads for a row's badge: "Caught up, chapter 12 of 15,
  // 3 new chapters, marked on hiatus".
  function lensSpokenLabel(entry) {
    if (!entry || entry.__traceStatusPending || statusFailed(entry) || entry.hidden) {
      return lensHeadline(entry);
    }
    var status = entryDisplayStatusValue(entry);
    if (!status) return lensHeadline(entry);
    var parts = [entryStatusLabel(entry) + progressClause(status, entry.chapters)];
    var count = newChapterCountValue(entry);
    if (count > 0) parts.push(newChaptersSpoken(count));
    var mark = entry.workMark;
    if (mark && (mark.kind === "hiatus" || mark.kind === "abandoned")) {
      parts.push(mark.kind === "hiatus" ? "marked on hiatus" : "marked abandoned");
      var challenge = mark.challenge;
      if (challenge && workMarkChallengeText(entry)) {
        parts.push(challenge.chapterDelta
          ? newChaptersSpoken(challenge.chapterDelta) + " since you marked it"
          : "updated since you marked it");
      }
    }
    return parts.join(", ");
  }

  function catchupLabel(entry) {
    var newChapters = newChaptersDisplay(entry, false);
    if (newChapters) return newChapters;
    // Beside a Finished story, "Caught up" reads as a second status.
    if (entryCatchupState(entry) === "UP" && entryDisplayStatusValue(entry) !== "FINISHED") return "Caught up";
    return null;
  }

  function entryRatingValue(entry) {
    var rating = Number(entry && entry.rating);
    if (!Number.isFinite(rating)) return 0;
    return Math.max(0, Math.min(5, Math.trunc(rating)));
  }

  function catchupProgressPatch(entry) {
    if (entryCatchupState(entry) !== "BEHIND") return null;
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

  // Reading a complete story to its last chapter finishes it; one still going
  // is Caught up. The row can know better than Trace, unless the reader has
  // said themselves whether the story is complete.
  function markReadStatus(entry, chapter, platform, anchor) {
    // New chapters of a story they've finished: it stays Finished, on the day it was.
    if (entryDisplayStatusValue(entry) === "FINISHED") return "FINISHED";
    var published = publishedChaptersNearAnchor(platform, anchor);
    if (published != null && published > chapter) return "CAUGHT_UP";
    var complete = entry.workStatus === "complete" ||
      (entry.workStatusProvenance !== "override" && published === chapter && rowSaysComplete(platform, anchor));
    return complete ? "FINISHED" : "CAUGHT_UP";
  }

  // The place Trace saved with a status: Finished moves it to the last chapter.
  function takeSavedPlace(entry, response) {
    var saved = normalizeOverlayEntry(response && response.command && response.command.entry);
    if (!saved || !saved.entryId || saved.entryId !== entry.entryId) return;
    entry.chapters = saved.chapters;
    entry.catchupState = saved.catchupState;
    entry.newChapterCount = saved.newChapterCount;
  }

  function readerStatusProgressPatch(entry, nextStatus) {
    // Picking Reading for a story with no status yet doesn't say which chapter.
    if (hasNoStatusYet(entry)) return null;
    var currentStatus = entryDisplayStatusValue(entry);
    var chapters = entry && entry.chapters;
    if (
      nextStatus !== "READING" ||
      currentStatus !== "SAVED" ||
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

  function lensTheme(entry) {
    if (!entry) return INLINE_CONTEXT_THEME;
    if (entry.__traceStatusPending) return SAVING_INLINE_THEME;
    if (statusFailed(entry)) {
      return {
        bg: "rgba(254, 242, 242, 0.72)",
        fg: ERROR_THEME.fg,
        border: "rgba(220, 38, 38, 0.2)",
        accent: ERROR_THEME.fg,
      };
    }
    if (entry.hidden) return INLINE_HIDDEN_THEME;
    var status = entryDisplayStatusValue(entry);
    return (status && INLINE_STATUS_THEME[status]) || INLINE_CONTEXT_THEME;
  }

  function lensDotColor(entry, theme) {
    if (entry && (statusFailed(entry) || entry.__traceStatusPending || entry.hidden)) return null;
    var status = entryDisplayStatusValue(entry);
    if (status && STATUS_ACCENT[status]) return STATUS_ACCENT[status];
    return theme && theme.accent ? theme.accent : OVERLAY_TONES.ink3;
  }

  function lensLabelText(entry) {
    if (!entry) return "Trace";
    if (entry.__traceStatusPending) return "Saving…";
    if (statusFailed(entry)) return "Update failed";
    if (entry.hidden) return "Hidden";
    var status = statusOnlyDisplay(entry);
    if (status) return status;
    var newChapters = newChaptersDisplay(entry, false);
    if (newChapters) return newChapters;
    return "Saved";
  }

  function lensProgressText(entry) {
    var status = entryDisplayStatusValue(entry);
    if (!status || status === "PLANNING" || status === "SAVED") return "";
    var chapters = chaptersForStatusDisplay(status, entry && entry.chapters);
    if (!chapters || typeof chapters.current !== "number") return "";
    return chapters.current + "/" + (chapters.total == null ? "?" : chapters.total);
  }

  function ratingButtonStyle(active, disabled) {
    return [
      "appearance:none",
      "display:inline-flex",
      "align-items:center",
      "justify-content:center",
      "box-sizing:border-box",
      "width:44px",
      "min-width:0",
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

  function appendRatingControls(surface, entry, workKey) {
    if (!entry || !entry.entryId) return;
    var current = entryRatingValue(entry);
    var wrap = document.createElement("div");
    wrap.setAttribute("data-trace-rating-control", "1");
    wrap.style.cssText = "display:flex;align-items:center;gap:14px;min-width:0;margin-top:2px";

    var labelWrap = document.createElement("div");
    labelWrap.style.cssText = "order:2;display:flex;align-items:baseline;gap:8px;min-width:0";
    var label = document.createElement("div");
    label.className = "x-sheet-label";
    label.id = "trace-listing-rating-label";
    label.textContent = "Your rating";
    label.style.cssText = "position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap";
    labelWrap.appendChild(label);

    var row = document.createElement("div");
    row.setAttribute("role", "group");
    row.setAttribute("aria-labelledby", label.id);
    row.style.cssText = "order:1;display:flex;align-items:center;padding-left:6px;min-width:0";
    var message = document.createElement("span");
    message.setAttribute("data-trace-rating-message", "1");
    message.textContent = current > 0 ? current + " of 5" : "Not rated";
    message.style.cssText = "display:block;font:500 calc(12px*var(--trace-page-scale,1))/1.3 " + OVERLAY_TONES.font + ";color:" + OVERLAY_TONES.ink4;
    labelWrap.appendChild(message);

    function renderStars(disabled) {
      removeWrapChildren(row);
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
        star.style.cssText = ratingButtonStyle(i <= current, disabled);
        star.disabled = disabled === true;
        star.addEventListener("click", function (event) {
          event.preventDefault();
          event.stopPropagation();
          if (this.disabled || listingMutationBlocked(this)) return;
          var selected = Number(this.getAttribute("data-trace-rating-choice"));
          if (!Number.isFinite(selected)) return;
          var previous = current;
          var nextRating = current === selected ? 0 : selected;
          setListingControlPending(this, true, "Saving rating.");
          current = nextRating;
          entry.rating = nextRating;
          message.textContent = "Saving…";
          renderStars(true);
          ext.runtime.sendMessage(
            {
              type: "TRACE_PATCH_LIBRARY_ENTRY",
              payload: {
                workKey: workKey,
                entryId: entry.entryId,
                patch: { rating: nextRating },
              },
            },
            function (response) {
              if (ext.runtime.lastError || !response || !response.ok) {
                setListingControlPending(message, false, "Couldn’t save rating. Try again.");
                current = previous;
                entry.rating = previous;
                message.textContent = "Couldn’t save rating";
                renderStars(false);
                return;
              }
              current = nextRating;
              entry.rating = nextRating;
              setListingControlPending(
                message,
                false,
                nextRating > 0 ? "Rating saved as " + nextRating + " of 5." : "Rating cleared.",
              );
              message.textContent = nextRating > 0 ? nextRating + " of 5" : "Not rated";
              renderStars(false);
            },
          );
        });
        row.appendChild(star);
      }
    }

    renderStars(false);
    wrap.appendChild(labelWrap);
    wrap.appendChild(row);
    surface.appendChild(wrap);
  }

  function appendCatchupAction(surface, entry, workKey, rerender, refreshSurface, platform, anchor) {
    if (!entry || !entry.entryId) return;
    var patch = catchupProgressPatch(entry);
    if (!patch) return;
    var wrap = document.createElement("div");
    wrap.setAttribute("data-trace-catchup-action", "1");
    wrap.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:2px";
    var text = document.createElement("div");
    text.style.cssText = "min-width:0;font:400 calc(13px*var(--trace-page-scale,1))/1.35 " + OVERLAY_TONES.font + ";color:" + OVERLAY_TONES.ink3;
    text.textContent = "Set progress to chapter " + patch.chapters.current + ".";
    var button = document.createElement("button");
    button.type = "button";
    // It marks chapters read; it doesn't go to them.
    button.textContent = "Mark read to " + patch.chapters.current;
    button.style.cssText = surfaceGhostButtonStyle(UPDATED_THEME) + ";flex:0 0 auto;margin-right:-8px;font-size:calc(13px*var(--trace-page-scale,1))";
    button.addEventListener("click", function (event) {
      event.preventDefault();
      event.stopPropagation();
      if (listingMutationBlocked(button)) return;
      var status = markReadStatus(entry, patch.chapters.current, platform, anchor);
      if (asksWhenRead(entry, workKey, status)) {
        // Just added: Finished asks when it was read, then goes to the last chapter too.
        button.closest("[" + ACTION_SURFACE_ATTR + "]").querySelector("[data-trace-status-choice='" + status + "']").click();
        return;
      }
      setListingControlPending(button, true, "Saving reading progress.");
      button.disabled = true;
      button.textContent = "Saving…";
      ext.runtime.sendMessage(
        {
          type: "TRACE_PATCH_LIBRARY_ENTRY",
          payload: {
            workKey: workKey,
            entryId: entry.entryId,
            patch: { status: status, progress: patch.progress },
          },
        },
        function (response) {
          if (!ext.runtime.lastError && response && response.error === "finished_elsewhere") {
            entry.status = legacyReaderStatus("FINISHED");
            entry.readerStatus = legacyReaderStatus("FINISHED");
            entry.canonicalReaderStatus = "FINISHED";
            entry.__traceStatusError = response.error;
            setListingControlPending(button, false, statusErrorCopy(response.error));
            rerender();
            if (typeof refreshSurface === "function") refreshSurface();
            return;
          }
          if (ext.runtime.lastError || !response || !response.ok) {
            setListingControlPending(button, false, "Couldn’t save reading progress. Try again.");
            button.disabled = false;
            button.textContent = "Try again";
            return;
          }
          entry.chapters = patch.chapters;
          entry.status = legacyReaderStatus(status);
          entry.readerStatus = legacyReaderStatus(status);
          entry.canonicalReaderStatus = status;
          entry.catchupState = "UP";
          entry.newChapterCount = 0;
          setListingControlPending(button, false, "Reading progress saved.");
          rerender();
          if (typeof refreshSurface === "function") refreshSurface();
        },
      );
    });
    wrap.appendChild(text);
    wrap.appendChild(button);
    surface.appendChild(wrap);
  }

  function ensureListingModalStyles() {
    if (document.querySelector("style[data-trace-listing-modal-styles]")) return;
    var style = document.createElement("style");
    style.setAttribute("data-trace-listing-modal-styles", "1");
    style.textContent =
      "[" + ACTION_SURFACE_ATTR + "] :focus-visible{" +
        "outline:3px solid var(--trace-page-teal)!important;outline-offset:2px!important}" +
      "[" + ACTION_SURFACE_ATTR + "] #trace-listing-sheet-title:focus," +
      "[" + ACTION_SURFACE_ATTR + "] #trace-listing-sheet-title:focus-visible{outline:none!important}" +
      "@media (max-width:640px),(pointer:coarse){" +
        "[" + ACTION_SURFACE_CLOSE_ATTR + "]{min-width:44px!important;min-height:44px!important}}" +
      "@media (prefers-reduced-motion:reduce){" +
        "[" + ACTION_SURFACE_ATTR + "] *{" +
          "animation-duration:0.001ms!important;animation-iteration-count:1!important;" +
          "transition-duration:0.001ms!important;scroll-behavior:auto!important}}";
    (document.head || document.documentElement).appendChild(style);
  }

  function ensureListingLiveRegion() {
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
    live.setAttribute("data-trace-listing-live-region", "1");
    if (live.parentElement !== document.body || live !== document.body.lastElementChild) document.body.appendChild(live);
    return live;
  }

  if (document.body) ensureListingLiveRegion();
  else document.addEventListener("DOMContentLoaded", ensureListingLiveRegion, { once: true });

  function announceListingSurface(message) {
    var live = ensureListingLiveRegion();
    if (!live) return;
    if (listingLiveAnnouncementTimer !== null) {
      clearTimeout(listingLiveAnnouncementTimer);
    }
    live.textContent = "";
    listingLiveAnnouncementTimer = setTimeout(function () {
      listingLiveAnnouncementTimer = null;
      live.textContent = message || "";
    }, 0);
  }

  function listingPrefersReducedMotion() {
    try {
      return !!window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    } catch (_) {
      return false;
    }
  }

  function listingModalFocusable(surface) {
    if (!surface) return [];
    return Array.prototype.slice.call(
      surface.querySelectorAll(
        "button:not([disabled]),a[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex='-1'])",
      ),
    ).filter(function (element) {
      return element.getAttribute("aria-hidden") !== "true";
    });
  }

  // As on the story sheet: the sheet opens on its title (tabindex=-1, no
  // ring), so the selected chip's selection ring doesn't get a focus ring on
  // top. After a status is chosen from the keyboard, focus goes back to the
  // chosen chip once it can take it again (the chip is disabled while the
  // status saves, so the wish carries over to the next redraw).
  function focusListingSurface(surface) {
    if (!surface || !surface.isConnected) return;
    var question = surface.querySelector("[data-trace-status-question]");
    if (question && question.contains(document.activeElement)) return;
    var chosen = surface.__traceStatusHadFocus === true
      ? surface.querySelector("[data-trace-status-selected='1']")
      : null;
    surface.__traceStatusHadFocus = !!(chosen && chosen.disabled);
    var target =
      (chosen && !chosen.disabled ? chosen : null) ||
      surface.querySelector("#trace-listing-sheet-title[tabindex='-1']") ||
      surface.querySelector("[" + ACTION_SURFACE_CLOSE_ATTR + "]") ||
      listingModalFocusable(surface)[0] ||
      surface;
    if (target === surface && !surface.hasAttribute("tabindex")) {
      surface.setAttribute("tabindex", "-1");
    }
    try {
      target.focus({ preventScroll: true });
    } catch (_) {
      try { target.focus(); } catch (_) {}
    }
  }

  function listingViewportBounds() {
    var visual = window.visualViewport;
    var width = visual && Number.isFinite(visual.width)
      ? visual.width
      : window.innerWidth || document.documentElement.clientWidth || 320;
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

  function positionDesktopListingSurface(surface, trigger) {
    if (!surface || !trigger || !trigger.getBoundingClientRect) return;
    var viewport = listingViewportBounds();
    var margin = 8;
    var gap = 8;
    var rect = trigger.getBoundingClientRect();
    var surfaceWidth = Math.min(376, Math.max(280, viewport.width - margin * 2));
    surface.style.width = surfaceWidth + "px";
    surface.style.maxWidth = surfaceWidth + "px";
    surface.style.maxHeight = Math.max(120, viewport.height - margin * 2) + "px";
    var surfaceRect = surface.getBoundingClientRect();
    var measuredHeight = Math.min(
      Math.max(0, surfaceRect.height || surface.scrollHeight || 0),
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
    var left = rect.left;
    left = Math.max(
      viewport.left + margin,
      Math.min(left, viewport.left + viewport.width - surfaceWidth - margin),
    );
    surface.style.top = Math.round(top + (window.scrollY || 0)) + "px";
    surface.style.left = Math.round(left + (window.scrollX || 0)) + "px";
    surface.style.right = "auto";
    surface.style.bottom = "auto";
    surface.setAttribute("data-trace-popover-side", side);
  }

  function scheduleListingSurfacePosition() {
    if (listingViewportFrame !== null) return;
    var schedule = window.requestAnimationFrame || function (callback) {
      return setTimeout(callback, 0);
    };
    listingViewportFrame = schedule(function () {
      listingViewportFrame = null;
      var surface = document.querySelector("[" + ACTION_SURFACE_ATTR + "]");
      if (!surface || surface.getAttribute("data-trace-action-surface-placement") !== "popover") return;
      positionDesktopListingSurface(surface, listingActionSurfaceTrigger);
    });
  }

  function listingSurfaceAnchorScroll() {
    var surface = document.querySelector("[" + ACTION_SURFACE_ATTR + "]");
    if (!surface || surface.getAttribute("data-trace-action-surface-placement") !== "popover") return;
    var trigger = listingActionSurfaceTrigger;
    if (!trigger || !trigger.getBoundingClientRect) return;
    var rect = trigger.getBoundingClientRect();
    var height = window.innerHeight || document.documentElement.clientHeight || 0;
    if (rect.bottom <= 0 || (height > 0 && rect.top >= height)) requestCloseListingActionSurface();
  }

  function addListingViewportListeners() {
    window.addEventListener("resize", scheduleListingSurfacePosition);
    window.addEventListener("scroll", listingSurfaceAnchorScroll, { passive: true });
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", scheduleListingSurfacePosition);
    }
  }

  function removeListingViewportListeners() {
    window.removeEventListener("resize", scheduleListingSurfacePosition);
    window.removeEventListener("scroll", listingSurfaceAnchorScroll, { passive: true });
    if (window.visualViewport) {
      window.visualViewport.removeEventListener("resize", scheduleListingSurfacePosition);
    }
  }

  // The shared sheet frame lives in collector.js, which loads before this
  // file on every story page and list. Without it the sheet still works,
  // just without the scrim and the slide.
  function listingSheetFrame() {
    var frame = globalThis.__traceSheetFrame;
    return frame && typeof frame.present === "function" ? frame : null;
  }

  function closeListingActionSurface(options) {
    var preserveModal = options && options.preserveModal === true;
    var existing = document.querySelector("[" + ACTION_SURFACE_ATTR + "]");
    if (preserveModal) {
      listingActionSurfacePending = !!(
        existing && existing.getAttribute("data-trace-modal-pending") === "1"
      );
    } else {
      listingActionSurfacePending = false;
    }
    var frame = listingSheetFrame();
    if (
      existing && frame && options && options.animate === true &&
      existing.getAttribute("data-trace-action-surface-placement") === "bottom"
    ) {
      // It slides down (from the finger, after a drag) as a leftover the
      // rest of the page no longer treats as the sheet.
      var leaving = existing;
      leaving.removeAttribute(ACTION_SURFACE_ATTR);
      leaving.removeAttribute("id");
      leaving.setAttribute("aria-hidden", "true");
      leaving.style.pointerEvents = "none";
      frame.dismiss(leaving, "list", {
        animate: true,
        fromOffset: options.fromOffset,
        done: function () { leaving.remove(); },
      });
    } else {
      if (existing) existing.remove();
      if (frame) frame.removeScrim("list");
    }
    if (listingActionSurfaceOpener && listingActionSurfaceOpener.isConnected) {
      listingActionSurfaceOpener.setAttribute("aria-expanded", "false");
    }
    document.removeEventListener("click", outsideSurfaceClick, true);
    document.removeEventListener("keydown", surfaceKeydown, true);
    removeListingViewportListeners();
    if (preserveModal) return;
    unlockListingBottomSheetPageScroll();
    var opener = listingActionSurfaceOpener;
    listingActionSurfaceOpener = null;
    listingActionSurfaceTrigger = null;
    if (opener && opener.isConnected && typeof opener.focus === "function") {
      try {
        opener.focus({ preventScroll: true });
      } catch (_) {
        try { opener.focus(); } catch (_) {}
      }
    }
  }

  var listingBottomSheetScrollLock = null;

  function lockListingBottomSheetPageScroll() {
    if (listingBottomSheetScrollLock) return;
    var html = document.documentElement;
    var body = document.body;
    listingBottomSheetScrollLock = {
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
      body.style.top = -listingBottomSheetScrollLock.scrollY + "px";
      body.style.left = -listingBottomSheetScrollLock.scrollX + "px";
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

  function unlockListingBottomSheetPageScroll() {
    if (!listingBottomSheetScrollLock) return;
    var lock = listingBottomSheetScrollLock;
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
    listingBottomSheetScrollLock = null;
    if (
      typeof window.scrollTo === "function" &&
      ((window.scrollX || 0) !== lock.scrollX || (window.scrollY || 0) !== lock.scrollY)
    ) {
      try { window.scrollTo(lock.scrollX, lock.scrollY); } catch (_) {}
    }
  }

  function createBottomSheetGrabber(color) {
    var zone = document.createElement("div");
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
    bar.style.cssText = "display:block;width:38px;height:4px;border-radius:999px;background:" + color;
    zone.appendChild(bar);
    return zone;
  }

  function bindBottomSheetDragClose(surface, handle, closeFn) {
    if (!surface || !handle || !closeFn) return;
    var startY = 0;
    var dragging = false;
    function pointerY(e) {
      if (e && e.touches && e.touches.length) return e.touches[0].clientY;
      if (e && e.changedTouches && e.changedTouches.length) return e.changedTouches[0].clientY;
      return e && typeof e.clientY === "number" ? e.clientY : 0;
    }
    function resetDrag() {
      dragging = false;
      surface.style.transition = "";
      surface.style.transform = "";
    }
    function start(e) {
      dragging = true;
      startY = pointerY(e);
      if (e && e.cancelable) e.preventDefault();
      if (e && e.stopPropagation) e.stopPropagation();
      // A finished open slide would otherwise hold the sheet in place.
      surface.removeAttribute("data-trace-sheet-motion");
      surface.style.transition = "none";
      if (handle.setPointerCapture && e && e.pointerId != null) {
        try { handle.setPointerCapture(e.pointerId); } catch (_) {}
      }
    }
    function move(e) {
      if (!dragging) return;
      var delta = Math.max(0, pointerY(e) - startY);
      if (e && e.cancelable) e.preventDefault();
      if (e && e.stopPropagation) e.stopPropagation();
      surface.style.transform = "translateY(" + delta + "px)";
    }
    function end(e) {
      if (!dragging) return;
      if (e && e.cancelable) e.preventDefault();
      if (e && e.stopPropagation) e.stopPropagation();
      var delta = Math.max(0, pointerY(e) - startY);
      // Past the threshold the sheet keeps going down from the finger.
      if (delta >= 56) {
        dragging = false;
        surface.style.transition = "";
        if (closeFn({ fromOffset: delta }) !== false) return;
      }
      if (listingPrefersReducedMotion()) {
        resetDrag();
      } else {
        surface.style.transition = "transform 160ms ease";
        surface.style.transform = "translateY(0)";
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

  function outsideSurfaceClick(e) {
    var surface = document.querySelector("[" + ACTION_SURFACE_ATTR + "]");
    if (!surface) return;
    var target = e && e.target;
    if (
      surface.contains(target) ||
      (target && target.closest && target.closest("[" + LENS_ATTR + "]"))
    ) {
      return;
    }
    if (e && e.cancelable) e.preventDefault();
    if (e && e.stopPropagation) e.stopPropagation();
    requestCloseListingActionSurface();
  }

  function surfaceKeydown(e) {
    var surface = document.querySelector("[" + ACTION_SURFACE_ATTR + "]");
    if (!surface || !e) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      requestCloseListingActionSurface();
      return;
    }
    if (e.key !== "Tab") return;
    var focusable = listingModalFocusable(surface);
    if (!focusable.length) {
      e.preventDefault();
      focusListingSurface(surface);
      return;
    }
    var first = focusable[0];
    var last = focusable[focusable.length - 1];
    // The title is focused on open but isn't in the Tab order, so Shift-Tab
    // from it wraps to the last control too.
    if (e.shiftKey && focusable.indexOf(document.activeElement) <= 0) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  function requestCloseListingActionSurface(options) {
    var surface = document.querySelector("[" + ACTION_SURFACE_ATTR + "]");
    if (surface && surface.getAttribute("data-trace-modal-pending") === "1") {
      announceListingSurface("Saving is still in progress.");
      return false;
    }
    closeListingActionSurface({
      animate: true,
      fromOffset: options && options.fromOffset,
    });
    return true;
  }

  function setListingControlPending(control, pending, announcement) {
    var surface = control && control.closest
      ? control.closest("[" + ACTION_SURFACE_ATTR + "]")
      : null;
    if (!surface || !surface.isConnected) {
      surface = document.querySelector("[" + ACTION_SURFACE_ATTR + "]");
    }
    if (surface) {
      if (pending) {
        surface.setAttribute("data-trace-modal-pending", "1");
        surface.setAttribute("aria-busy", "true");
      } else {
        surface.removeAttribute("data-trace-modal-pending");
        surface.removeAttribute("aria-busy");
      }
    }
    listingActionSurfacePending = pending === true;
    if (announcement) announceListingSurface(announcement);
  }

  function listingMutationBlocked(control) {
    var surface = control && control.closest
      ? control.closest("[" + ACTION_SURFACE_ATTR + "]")
      : null;
    if (!surface || surface.getAttribute("data-trace-modal-pending") !== "1") return false;
    announceListingSurface("Saving is still in progress.");
    return true;
  }

  function surfaceRowEl(label, value, emphasis) {
    var row = document.createElement("div");
    row.setAttribute("data-trace-action-row", label);
    row.style.cssText = [
      "display:flex",
      "align-items:center",
      "justify-content:space-between",
      "gap:12px",
      "min-height:32px",
      "padding:8px 0",
      "border-top:1px solid " + OVERLAY_TONES.line,
      "background:transparent",
    ].join(";");
    var labelEl = document.createElement("span");
    labelEl.textContent = label;
    labelEl.style.cssText = "font:500 calc(12px*var(--trace-page-scale,1))/1.3 " + OVERLAY_TONES.font + ";color:var(--trace-page-secondary)";
    var valueEl = document.createElement("span");
    valueEl.textContent = value;
    valueEl.style.cssText = "font:" + (emphasis ? "500" : "400") + " calc(13px*var(--trace-page-scale,1))/1.3 " + OVERLAY_TONES.font + ";color:" + OVERLAY_TONES.ink2 + ";text-align:right";
    row.appendChild(labelEl);
    row.appendChild(valueEl);
    return row;
  }

  function surfaceMetaRow(iconKind, child, label) {
    var row = document.createElement("div");
    row.className = "x-meta-row";
    if (label) row.setAttribute("data-trace-action-meta", label);
    row.style.cssText = "display:flex;gap:11px;align-items:flex-start";
    var icon = document.createElement("span");
    icon.className = "ic";
    icon.setAttribute("aria-hidden", "true");
    icon.style.cssText = "width:16px;height:16px;color:" + OVERLAY_TONES.ink4 + ";flex-shrink:0;margin-top:1px";
    icon.appendChild(traceIconEl(iconKind));
    row.appendChild(icon);
    row.appendChild(child);
    return row;
  }

  function surfaceListingMeta(platform, anchor) {
    var item = scrapeListingItem(platform, anchor);
    if (!item) return { title: "", author: "" };
    return {
      title: item.t || "",
      author: item.a || "",
    };
  }

  function surfaceReadWhenText(entry, now) {
    var time = Date.parse(entry && typeof entry.lastReadAt === "string" ? entry.lastReadAt : "");
    if (!Number.isFinite(time)) return null;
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

  function surfacePositionBlock(entry) {
    var status = entryDisplayStatusValue(entry);
    var chapters = chaptersForStatusDisplay(status, entry && entry.chapters);
    var placed = !!(
      chapters &&
      typeof chapters.current === "number" &&
      (status !== "SAVED" || chapters.current > 0)
    );
    var when = surfaceReadWhenText(entry);
    // A Saved story Trace saw opened: "Opened chapter 1 · today", never "Not started".
    var opened = !placed && status === "SAVED" && when
      ? (hasNoStatusYet(entry) ? "Last opened on AO3 " : "Opened chapter 1 · ") + when
      : null;
    var read = when && !opened;
    if (!placed && !opened && !read) return null;
    var percent = null;
    if (placed && typeof chapters.total === "number" && chapters.total > 0) {
      percent = Math.max(0, Math.min(100, Math.round((chapters.current / chapters.total) * 100)));
    }

    var position = document.createElement("section");
    position.className = "x-pos";
    position.setAttribute("data-trace-action-position", "1");
    position.style.cssText = "display:grid;gap:7px;padding:13px 0;border-top:1px solid " + OVERLAY_TONES.line + ";border-bottom:1px solid " + OVERLAY_TONES.line;

    var top = document.createElement("div");
    top.className = "top";
    top.style.cssText = "display:flex;align-items:baseline;justify-content:space-between;gap:10px";
    var value = document.createElement("span");
    value.className = "chap";
    value.style.cssText = "font:500 calc(14px*var(--trace-page-scale,1))/1.25 " + OVERLAY_TONES.font + ";color:" + OVERLAY_TONES.ink + ";font-variant-numeric:tabular-nums";
    if (placed) {
      var big = document.createElement("span");
      big.className = "big";
      big.textContent = "Chapter " + chapters.current;
      var small = document.createElement("span");
      small.className = "sm";
      small.textContent = " of " + (chapters.total == null ? "?" : chapters.total);
      small.style.cssText = "font-weight:400;color:" + OVERLAY_TONES.ink3;
      value.appendChild(big);
      value.appendChild(small);
    } else {
      value.textContent = opened;
    }
    top.appendChild(value);

    var side = document.createElement("span");
    side.className = "pct";
    side.style.cssText = "font:" + (entryShowsNewChapters(entry) ? "500" : "400") + " calc(13px*var(--trace-page-scale,1))/1.2 " + OVERLAY_TONES.font + ";color:" + (entryShowsNewChapters(entry) ? OVERLAY_TONES.ink : OVERLAY_TONES.ink3) + ";text-align:right;font-variant-numeric:tabular-nums";
    var catchup = catchupLabel(entry);
    side.textContent = catchup || (percent == null || status === "FINISHED" ? "" : percent + "%");
    if (side.textContent) top.appendChild(side);
    if (placed || opened) position.appendChild(top);
    if (read) {
      var lastRead = document.createElement("div");
      lastRead.className = "when";
      lastRead.setAttribute("data-trace-action-last-read", "1");
      lastRead.textContent = "Last read " + when;
      lastRead.style.cssText = "font:400 calc(13px*var(--trace-page-scale,1))/1.35 " + OVERLAY_TONES.font + ";color:" + OVERLAY_TONES.ink3;
      position.appendChild(lastRead);
    }

    return position;
  }

  function traceSvgEl(viewBox, attrs, shapes) {
    var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", viewBox);
    svg.setAttribute("aria-hidden", "true");
    Object.keys(attrs).forEach(function (name) { svg.setAttribute(name, attrs[name]); });
    shapes.forEach(function (shape) {
      var node = document.createElementNS("http://www.w3.org/2000/svg", shape[0]);
      Object.keys(shape[1]).forEach(function (name) { node.setAttribute(name, shape[1][name]); });
      svg.appendChild(node);
    });
    return svg;
  }

  function traceStarSvg(filled) {
    var svg = traceSvgEl("0 0 24 24", {
      fill: filled ? "currentColor" : "none", stroke: "currentColor",
      "stroke-width": filled ? "0" : "1.6", "stroke-linejoin": "round",
    }, [["path", { d: "M12 2.8l2.8 5.9 6.4.8-4.7 4.4 1.2 6.4L12 17.2l-5.7 3.1 1.2-6.4-4.7-4.4 6.4-.8z" }]]);
    svg.style.cssText = "display:block;width:22px;height:22px";
    return svg;
  }

  function traceLockSvg() {
    var svg = traceSvgEl("0 0 12 12", { fill: "currentColor" }, [
      ["rect", { x: "2", y: "5.2", width: "8", height: "5.8", rx: "1.3" }],
      ["path", { d: "M3.8 5.4V4a2.2 2.2 0 0 1 4.4 0v1.4", fill: "none", stroke: "currentColor", "stroke-width": "1.3" }],
    ]);
    svg.style.cssText = "display:block;width:11px;height:11px;flex:0 0 auto";
    return svg;
  }

  function traceFailureLine(text, attrs) {
    var line = document.createElement("div");
    if (attrs) Object.keys(attrs).forEach(function (name) { line.setAttribute(name, attrs[name]); });
    line.style.cssText = "display:flex;align-items:flex-start;gap:6px;font:500 calc(13px*var(--trace-page-scale,1))/1.35 " + OVERLAY_TONES.font + ";color:var(--trace-page-ink)";
    var glyph = document.createElement("span");
    glyph.style.cssText = "display:inline-flex;margin-top:1px;color:var(--trace-page-warning)";
    var svg = traceSvgEl("0 0 16 16", { fill: "none", stroke: "currentColor", "stroke-width": "1.5",
      "stroke-linecap": "round", "stroke-linejoin": "round" }, [["path", { d: "M8 2l6.5 11.5h-13zM8 6.5v3.2M8 11.7v.2" }]]);
    svg.style.cssText = "display:block;width:14px;height:14px";
    glyph.appendChild(svg);
    var copy = document.createElement("span");
    copy.textContent = text;
    line.appendChild(glyph);
    line.appendChild(copy);
    return line;
  }

  function traceRecordWell() {
    var well = document.createElement("div");
    well.className = "x-meta";
    well.setAttribute("data-trace-record-well", "1");
    well.setAttribute("role", "group");
    well.setAttribute("aria-label", "Your record, only you can see it");
    well.style.cssText = "display:flex;flex-direction:column;gap:8px;padding:12px 14px;border-radius:14px;background:var(--trace-page-record-well);box-shadow:inset 0 0 0 1px var(--trace-page-record-well-edge)";
    var head = document.createElement("div");
    head.style.cssText = "display:flex;align-items:center;gap:5px;font:500 calc(12px*var(--trace-page-scale,1))/1.3 " + OVERLAY_TONES.font + ";color:var(--trace-page-private-record)";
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

  function surfaceNoteText(text) {
    var note = document.createElement("span");
    note.className = "note";
    note.textContent = text;
    note.style.cssText = "display:block;flex:1;min-width:0;text-align:left;padding-left:10px;box-shadow:inset 2px 0 0 var(--trace-page-authored);font:400 calc(14px*var(--trace-page-scale,1))/1.4 " + OVERLAY_TONES.font + ";color:var(--trace-page-ink);overflow-wrap:anywhere";
    return note;
  }

  function surfaceTagPill(text, collectionTone) {
    var tag = document.createElement("span");
    tag.className = collectionTone ? "x-utag coll" : "x-utag";
    if (text && String(text).length > 24) tag.title = text;
    tag.style.cssText = [
      "display:inline-block",
      "box-sizing:border-box",
      "max-width:100%",
      "vertical-align:middle",
      "padding:2px 0",
      "border:0",
      "font:500 calc(13px*var(--trace-page-scale,1))/1.25 " + OVERLAY_TONES.font,
      "overflow-wrap:anywhere",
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

  function surfaceTagMore(text) {
    var more = document.createElement("span");
    more.className = "x-utag-more";
    more.textContent = text;
    more.style.cssText = "display:inline-block;padding:2px 0;font:500 calc(13px*var(--trace-page-scale,1))/1.25 " + OVERLAY_TONES.font + ";color:var(--trace-page-secondary)";
    return more;
  }

  function visiblePrivateTags(context) {
    if (!context || !context.tags || !context.tags.length) return [];
    return context.tags.slice(0, PRIVATE_TAG_DISPLAY_LIMIT);
  }

  function appendPrivateContextRows(surface, entry, workKey) {
    var context = entry && entry.privateContext;
    var canRate = !!(entry && entry.entryId);
    if (!canRate && (!context || (!context.hasNotes && !context.tagCount))) return;
    var meta = traceRecordWell();
    if (canRate) appendRatingControls(meta, entry, workKey);
    if (!context) {
      surface.appendChild(meta);
      return;
    }
    if (context.hasNotes) {
      meta.appendChild(
        surfaceNoteText(context.notePreview || "Private note saved \u00b7 edit in Trace"),
      );
    }
    if (context.tagCount > 0) {
      var tags = document.createElement("span");
      tags.className = "tags";
      tags.style.cssText = "display:flex;flex:1;min-width:0;flex-wrap:wrap;column-gap:12px;row-gap:4px;text-align:left";
      if (context.tags && context.tags.length) {
        var visibleTags = visiblePrivateTags(context);
        visibleTags.forEach(function (tag) {
          tags.appendChild(surfaceTagPill(tag, false));
        });
        if (context.tagCount > visibleTags.length) {
          tags.appendChild(surfaceTagMore("+" + (context.tagCount - visibleTags.length)));
        }
      } else {
        tags.appendChild(surfaceTagMore(
          context.tagCount === 1 ? "1 private tag" : context.tagCount + " private tags",
        ));
      }
      meta.appendChild(tags);
    }
    surface.appendChild(meta);
  }

  function workMarkCopy(entry) {
    var mark = entry && entry.workMark;
    if (!mark) return null;
    var label = mark.kind === "hiatus" ? "Marked hiatus" : "Marked abandoned";
    var detail = null;
    var challenge = mark.challenge;
    if (challenge) {
      if (challenge.chapterDelta) {
        detail = challenge.chapterDelta + (challenge.chapterDelta === 1 ? " new chapter" : " new chapters") + " since you marked it.";
      } else if (challenge.kind === "source-updated") {
        detail = "The story has been updated since you marked it.";
      } else {
        detail = "The chapter count has changed since you marked it.";
      }
    }
    return { label: label, detail: detail };
  }

  function appendWorkMarkSurface(surface, entry) {
    var copy = workMarkCopy(entry);
    if (!copy) return;
    var block = document.createElement("section");
    block.setAttribute("data-trace-work-mark", entry.workMark.kind);
    block.style.cssText = "display:block;font:400 calc(13px*var(--trace-page-scale,1))/1.35 " + OVERLAY_TONES.font + ";color:var(--trace-page-secondary)";
    var title = document.createElement("strong");
    title.textContent = copy.label;
    title.style.cssText = "font-weight:500;color:var(--trace-page-ink)";
    block.appendChild(title);
    if (copy.detail) block.appendChild(document.createTextNode(" · " + copy.detail));
    surface.appendChild(block);
  }

  function asksWhenRead(entry, workKey, status) {
    var current = entryDisplayStatusValue(entry);
    return Date.now() <= listingAskWhenRead[workKey] &&
      (status === "FINISHED" || status === "DROPPED") &&
      current !== status && current !== "FINISHED";
  }

  function whenReadChoices(now) {
    var date = now || new Date();
    var january = date.getMonth() === 0;
    var asked = january ? date.getFullYear() - 1 : date.getFullYear();
    return [
      { label: "Just now", readEarlier: null },
      { label: january ? "Last year" : "Earlier this year", readEarlier: { year: asked } },
      { label: "Longer ago", readEarlier: { beforeYear: asked } },
    ];
  }

  // Moving a Finished story on: a new read, or it was never finished.
  function leaveFinishedQuestion(status) {
    var label = statusChoiceLabel(status);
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

  function statusQuestion(entry, workKey, status) {
    if (entryDisplayStatusValue(entry) === "FINISHED" && status !== "FINISHED") return leaveFinishedQuestion(status);
    if (!asksWhenRead(entry, workKey, status)) return null;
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
    var label = statusChoiceLabel(status);
    if (status !== "FINISHED" || !readEarlier) return label;
    return readEarlier.year ? label + ", in " + readEarlier.year : label + ", before " + readEarlier.beforeYear;
  }

  function bindStatusChoice(choice, entry, workKey, status, rerender, refreshSurface) {
    choice.addEventListener("click", function (e) {
      e.preventDefault();
      e.stopPropagation();
      if (!entry.entryId || entry.__traceStatusPending || listingMutationBlocked(choice)) return;
      var question = statusQuestion(entry, workKey, status);
      if (question) {
        showStatusQuestion(choice, entry, workKey, status, rerender, refreshSurface, question);
        return;
      }
      sendStatusChoice(choice, entry, workKey, status, rerender, refreshSurface, null);
    });
    choice.__traceRestoreQuestion = function (open) {
      if (open.entryId !== entry.entryId || entry.__traceStatusPending) return;
      var question = statusQuestion(entry, workKey, status);
      if (!question || question.title !== open.title) return;
      if (!question.lines.length && open.until !== listingAskWhenRead[workKey]) return;
      showStatusQuestion(choice, entry, workKey, status, rerender, refreshSurface, question, open.focus);
    };
  }

  function openStatusQuestion() {
    var panel = document.querySelector("[" + ACTION_SURFACE_ATTR + "] [data-trace-status-question]");
    if (!panel) return null;
    var active = document.activeElement;
    return Object.assign({}, panel.__traceQuestion, {
      focus: panel.contains(active) ? active.getAttribute("data-trace-status-answer") || "cancel" : null,
    });
  }

  function restoreStatusQuestion(open) {
    var choice = open && document.querySelector(
      "[" + ACTION_SURFACE_ATTR + "] [data-trace-status-choice='" + open.status + "']",
    );
    if (choice) choice.__traceRestoreQuestion(open);
  }

  function showStatusQuestion(choice, entry, workKey, status, rerender, refreshSurface, question, focus) {
    var wrap = choice.closest("[data-trace-status-choices]");
    var row = choice.closest("[role='radiogroup']");
    var label = wrap.querySelector(".x-sheet-label");
    var panel = document.createElement("div");
    panel.setAttribute("data-trace-status-question", status);
    panel.__traceQuestion = { entryId: entry.entryId, status: status, title: question.title, until: listingAskWhenRead[workKey] };
    panel.setAttribute("role", "group");
    panel.setAttribute("aria-labelledby", "trace-listing-status-question");
    panel.style.cssText = "display:grid;gap:9px";
    var title = document.createElement("div");
    title.className = "x-sheet-label";
    title.id = "trace-listing-status-question";
    title.textContent = question.title;
    title.style.cssText = label ? label.style.cssText : "";
    panel.appendChild(title);
    if (question.lines.length) panel.setAttribute("aria-describedby", "trace-listing-status-question-lines");
    var lines = document.createElement("div");
    lines.id = "trace-listing-status-question-lines";
    question.lines.forEach(function (text) {
      var line = document.createElement("p");
      line.textContent = text;
      line.style.cssText = "margin:0 0 4px;font:400 calc(13px*var(--trace-page-scale,1))/1.4 " + OVERLAY_TONES.font + ";color:var(--trace-page-secondary)";
      lines.appendChild(line);
    });
    if (question.lines.length) panel.appendChild(lines);
    var choices = document.createElement("div");
    choices.style.cssText = "display:grid;grid-template-columns:repeat(" + question.choices.length + ",minmax(0,1fr));gap:6px";

    function close() {
      panel.remove();
      if (label) label.style.display = "";
      row.style.display = "grid";
    }

    question.choices.forEach(function (option) {
      var answer = document.createElement("button");
      answer.type = "button";
      answer.setAttribute("data-trace-status-answer", option.key);
      answer.textContent = option.label;
      answer.style.cssText = statusChoiceStyle(status, false);
      answer.addEventListener("click", function (event) {
        event.preventDefault();
        event.stopPropagation();
        if (listingMutationBlocked(answer)) return;
        close();
        choice.focus();
        sendStatusChoice(choice, entry, workKey, status, rerender, refreshSurface, option.answer);
      });
      choices.appendChild(answer);
    });
    panel.appendChild(choices);

    var cancel = document.createElement("button");
    cancel.type = "button";
    cancel.setAttribute("data-trace-status-question-cancel", "1");
    cancel.textContent = "Cancel";
    cancel.style.cssText = "justify-self:start;min-height:44px;padding:0 8px;margin-left:-8px;border:0;background:transparent;color:var(--trace-page-secondary);font:500 calc(13px*var(--trace-page-scale,1))/1.2 " + OVERLAY_TONES.font + ";cursor:pointer";
    cancel.addEventListener("click", function (event) {
      event.preventDefault();
      event.stopPropagation();
      close();
      choice.focus();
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

  function sendStatusChoice(choice, entry, workKey, status, rerender, refreshSurface, answer) {
    var readEarlier = answer && answer.readEarlier;
    var statusPatch = readerStatusProgressPatch(entry, status);
    var previousStatus = entry.status;
    var previousReaderStatus = entry.readerStatus;
    var previousCanonicalReaderStatus = entry.canonicalReaderStatus;
    var previousChapters = entry.chapters
      ? {
          current: entry.chapters.current,
          total: entry.chapters.total,
        }
      : undefined;
    var label = whenReadStatusLabel(status, readEarlier);
    entry.__traceStatusPending = true;
    entry.__traceStatusTarget = status;
    delete entry.__traceStatusError;
    setListingControlPending(
      choice,
      true,
      "Saving reading status as " + label + ".",
    );
    rerender();
    if (typeof refreshSurface === "function") refreshSurface();
    var payload = Object.assign({ workKey: workKey, entryId: entry.entryId, status: status }, answer);
    if (statusPatch && statusPatch.progress) payload.progress = statusPatch.progress;
    ext.runtime.sendMessage(
      {
        type: "TRACE_SET_READER_STATUS",
        payload: payload,
      },
      function (response) {
        if (ext.runtime.lastError || !response || !response.ok) {
          var alreadySet = alreadySetStatus(response && response.error);
          entry.status = alreadySet ? legacyReaderStatus(alreadySet) : previousStatus;
          entry.readerStatus = alreadySet ? legacyReaderStatus(alreadySet) : previousReaderStatus;
          entry.canonicalReaderStatus = alreadySet || previousCanonicalReaderStatus;
          if (previousChapters) {
            entry.chapters = previousChapters;
          } else {
            delete entry.chapters;
          }
          delete entry.__traceStatusPending;
          delete entry.__traceStatusTarget;
          entry.__traceStatusError = response && response.error ? response.error : "update_failed";
          setListingControlPending(choice, false, statusErrorCopy(entry.__traceStatusError, "Couldn’t save reading status. Try again."));
          rerender();
          if (typeof refreshSurface === "function") refreshSurface();
          return;
        }
        entry.status = legacyReaderStatus(status);
        entry.readerStatus = legacyReaderStatus(status);
        entry.canonicalReaderStatus = normalizeCanonicalReaderStatus(status);
        if (statusPatch && statusPatch.chapters) {
          entry.chapters = statusPatch.chapters;
        }
        takeSavedPlace(entry, response);
        if (readEarlier) delete entry.lastReadAt;
        delete listingAskWhenRead[workKey];
        delete entry.__traceStatusPending;
        delete entry.__traceStatusTarget;
        delete entry.__traceStatusError;
        setListingControlPending(
          choice,
          false,
          "Reading status saved as " + label + ".",
        );
        rerender();
        if (typeof refreshSurface === "function") refreshSurface();
      },
    );
  }

  function statusErrorCopy(error, fallback) {
    if (error === "already_finished") return "This story is already Finished. Open Trace to change its finish date.";
    if (error === "already_dropped") return "This story is already Dropped. Your answer wasn’t saved.";
    if (error === "finished_elsewhere") return "This story is Finished now. Pick a status again to change it.";
    if (error === "future_year") return "That year hasn’t started yet. Check your device’s date, then try again.";
    return fallback;
  }

  function statusChoiceStyle(status, selected) {
    return [
      "display:flex",
      "flex-direction:row",
      "align-items:center",
      "justify-content:center",
      "gap:6px",
      "box-sizing:border-box",
      "min-width:0",
      "min-height:44px",
      "padding:6px 4px",
      "overflow:visible",
      "border-radius:12px",
      "border:0",
      "box-shadow:inset 0 0 0 " + (selected ? "2px " + OVERLAY_TONES.ink : "1px var(--trace-page-control)"),
      "background:" + (selected ? "var(--trace-page-raised)" : "var(--trace-page-surface)"),
      "color:var(--trace-page-ink)",
      "font:" + (selected ? "600" : "500") + " calc(13px*var(--trace-page-scale,1))/1.15 " + OVERLAY_TONES.font,
      "text-align:center",
      "letter-spacing:0",
      "text-transform:none",
      "cursor:pointer",
    ].join(";");
  }

  function appendStatusControls(surface, entry, workKey, rerender, showActions, refreshSurface) {
    if (!showActions) return;
    if (!entry || !entry.entryId) return;
    var wrap = document.createElement("div");
    wrap.setAttribute("data-trace-status-choices", "1");
    wrap.style.cssText = "display:grid;gap:9px";
    var label = document.createElement("div");
    label.className = "x-sheet-label";
    label.id = "trace-listing-status-label";
    label.textContent = "Reading status";
    label.style.cssText = "font:600 calc(12px*var(--trace-page-scale,1))/1.3 " + OVERLAY_TONES.font + ";color:var(--trace-page-secondary)";
    var row = document.createElement("div");
    row.className = "x-seg";
    row.setAttribute("role", "radiogroup");
    row.setAttribute("aria-labelledby", label.id);
    if (entry.__traceStatusError) {
      row.setAttribute("aria-describedby", "trace-listing-status-error");
    }
    row.style.cssText = "display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px";
    // Once a pick is saved, the story has a status.
    var redraw = function () {
      if (!entry.__traceStatusPending && !entry.__traceStatusError) delete entry.statusMark;
      rerender();
    };
    MANAGEMENT_STATUS_CHOICES.forEach(function (status) {
      var choice = document.createElement("button");
      choice.type = "button";
      choice.setAttribute("data-trace-status-choice", status);
      choice.disabled = entry.__traceStatusPending === true;
      var chosen = hasNoStatusYet(entry) ? null : entryDisplayStatusValue(entry);
      var selected = chosen === status;
      choice.setAttribute("role", "radio");
      choice.setAttribute("aria-checked", selected ? "true" : "false");
      choice.tabIndex = selected || (!chosen && status === MANAGEMENT_STATUS_CHOICES[0]) ? 0 : -1;
      if (selected) choice.setAttribute("data-trace-status-selected", "1");
      choice.style.cssText = statusChoiceStyle(status, selected);
      var dot = document.createElement("span");
      dot.setAttribute("aria-hidden", "true");
      dot.style.cssText = [
        "width:7px",
        "height:7px",
        "border-radius:999px",
        "background:" + (STATUS_ACCENT[status] || STATUS_TOKENS.READING.accent),
      ].join(";");
      choice.appendChild(dot);
      choice.appendChild(document.createTextNode(statusControlChoiceLabel(status)));
      bindStatusChoice(choice, entry, workKey, status, redraw, refreshSurface);
      row.appendChild(choice);
    });
    row.addEventListener("keydown", function (event) {
      var keys = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
      if (!keys[event.key]) return;
      var radios = Array.prototype.slice.call(row.querySelectorAll("[role='radio']"));
      var index = radios.indexOf(document.activeElement);
      if (index < 0) return;
      event.preventDefault();
      var next = radios[(index + keys[event.key] + radios.length) % radios.length];
      radios.forEach(function (radio) { radio.tabIndex = radio === next ? 0 : -1; });
      next.focus();
    });
    wrap.appendChild(label);
    wrap.appendChild(row);
    if (entry.__traceStatusError) {
      var error = traceFailureLine(statusErrorCopy(entry.__traceStatusError, "Status wasn’t changed. Try again."), {
        id: "trace-listing-status-error",
        "data-trace-status-error-message": "1",
      });
      wrap.appendChild(error);
    }
    surface.appendChild(wrap);
  }

  function renderListingActionSurface(trigger, entry, workKey, showActions, rerender, platform, anchor, preserveModal) {
    var existingSurface = document.querySelector("[" + ACTION_SURFACE_ATTR + "]");
    var freshOpen = !existingSurface;
    var focusedBefore = document.activeElement;
    var statusHadFocus = !!existingSurface && (
      existingSurface.__traceStatusHadFocus === true ||
      !!(focusedBefore && existingSurface.contains(focusedBefore) &&
        focusedBefore.hasAttribute && focusedBefore.hasAttribute("data-trace-status-choice"))
    );
    var inheritedPending = !!(
      (existingSurface && existingSurface.getAttribute("data-trace-modal-pending") === "1") ||
      (preserveModal === true && listingActionSurfacePending)
    );
    closeListingActionSurface({ preserveModal: preserveModal === true });
    var surface = document.createElement("aside");
    surface.id = ACTION_SURFACE_ID;
    surface.className = "x x-sheet";
    surface.setAttribute(ACTION_SURFACE_ATTR, "1");
    surface.setAttribute("data-trace-action-surface-key", workKey);
    surface.setAttribute("role", "dialog");
    surface.setAttribute("aria-labelledby", "trace-listing-sheet-title");
    surface.setAttribute("aria-describedby", "trace-listing-sheet-description");
    if (statusHadFocus) surface.__traceStatusHadFocus = true;
    if (inheritedPending || (entry && entry.__traceStatusPending)) {
      surface.setAttribute("data-trace-modal-pending", "1");
      surface.setAttribute("aria-busy", "true");
    }
    listingActionSurfacePending = surface.getAttribute("data-trace-modal-pending") === "1";
    ensureListingModalStyles();

    var mobile = isCompactOverlayLayout();
    surface.setAttribute("data-trace-action-surface-placement", mobile ? "bottom" : "popover");
    surface.setAttribute("aria-modal", mobile ? "true" : "false");
    var css = [
      mobile ? "position:fixed" : "position:absolute",
      "z-index:2147483647",
      "box-sizing:border-box",
      "display:block",
      "width:" + (mobile ? "100%" : "min(376px,calc(100vw - 24px))"),
      "max-width:" + (mobile ? "430px" : "376px"),
      "padding:0",
      "border-radius:" + (mobile ? "20px 20px 0 0" : "20px"),
      "border:0",
      "background:" + OVERLAY_TONES.card,
      "color:" + OVERLAY_TONES.ink,
      "box-shadow:0 0 0 1px color-mix(in srgb,var(--trace-page-rule) 70%,transparent),0 14px 30px -12px rgba(0,0,0,.35)",
      "font:500 calc(13px*var(--trace-page-scale,1))/1.4 " + OVERLAY_TONES.font,
      "overflow:auto",
      "overscroll-behavior:contain",
      "-webkit-font-smoothing:antialiased",
    ];
    if (mobile) {
      css.push(
        "left:0",
        "right:0",
        "bottom:0",
        "margin:0 auto",
        "max-height:calc(100dvh - max(8px,env(safe-area-inset-top,0px)))",
        "padding-bottom:env(safe-area-inset-bottom,0px)",
      );
    } else {
      css.push("top:8px", "left:8px", "max-height:calc(100dvh - 16px)");
    }
    surface.style.cssText = css.join(";");

    if (mobile) {
      var grabber = createBottomSheetGrabber(OVERLAY_TONES.ink5);
      surface.appendChild(grabber);
      bindBottomSheetDragClose(surface, grabber, requestCloseListingActionSurface);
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
    ].join(";");
    var text = document.createElement("div");
    text.style.cssText = "min-width:0";
    var sourcePlatform = platform || String(workKey || "").split(":")[0];
    var listingMeta = surfaceListingMeta(sourcePlatform, anchor);
    var siteName = sourcePlatform === "ffn" ? "FanFiction.net" : "AO3";
    var title = document.createElement("div");
    title.className = "ti";
    title.id = "trace-listing-sheet-title";
    title.tabIndex = -1;
    title.textContent = listingMeta.title || lensHeadline(entry);
    title.style.cssText = "font:600 calc(17px*var(--trace-page-scale,1))/1.25 " + OVERLAY_TONES.font + ";color:" + OVERLAY_TONES.ink + ";overflow-wrap:anywhere";
    var caption = document.createElement("div");
    caption.className = "au";
    caption.textContent = listingMeta.author
      ? String(listingMeta.author).replace(/^by\s+/i, "") + " · " + siteName
      : siteName;
    caption.style.cssText = "margin-top:2px;color:" + OVERLAY_TONES.ink3 + ";font:400 calc(13px*var(--trace-page-scale,1))/1.35 " + OVERLAY_TONES.font + ";overflow-wrap:anywhere";
    // The Trace mark, as on Trace's other page cards (P26).
    text.appendChild(traceMarkEyebrow());
    text.appendChild(title);
    text.appendChild(caption);
    header.appendChild(text);
    var close = document.createElement("button");
    close.className = "x-close";
    close.setAttribute(ACTION_SURFACE_CLOSE_ATTR, "1");
    close.setAttribute("aria-label", "Close Trace actions");
    close.type = "button";
    close.style.cssText = [
      "display:inline-flex",
      "align-items:center",
      "justify-content:center",
      "width:44px",
      "height:44px",
      "margin:-7px -7px 0 0",
      "padding:0",
      "border-radius:22px",
      "border:0",
      "background:transparent",
      "color:" + OVERLAY_TONES.ink3,
      "cursor:pointer",
    ].join(";");
    var closeDisc = document.createElement("span");
    closeDisc.setAttribute("aria-hidden", "true");
    closeDisc.style.cssText = "display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;border-radius:15px;background:" + OVERLAY_TONES.paper2;
    var closeGlyph = traceSvgEl("0 0 12 12", { fill: "none", stroke: "currentColor", "stroke-width": "1.7", "stroke-linecap": "round" },
      [["path", { d: "M1.5 1.5l9 9M10.5 1.5l-9 9" }]]);
    closeGlyph.style.cssText = "display:block;width:10px;height:10px";
    closeDisc.appendChild(closeGlyph);
    close.appendChild(closeDisc);
    close.addEventListener("click", function (e) {
      e.preventDefault();
      requestCloseListingActionSurface();
    });
    header.appendChild(close);
    surface.appendChild(header);

    var body = document.createElement("div");
    body.className = "x-sheet-body";
    body.setAttribute("data-trace-action-body", "1");
    body.style.cssText = "display:flex;flex-direction:column;gap:14px;padding:4px 16px 16px;background:" + OVERLAY_TONES.card;
    function refreshSurface() {
      var latestTrigger = trigger;
      var lenses = document.querySelectorAll("[" + LENS_ATTR + "]");
      for (var i = 0; i < lenses.length; i += 1) {
        if (lenses[i].getAttribute(LENS_ATTR) === workKey) {
          latestTrigger = lenses[i];
          break;
        }
      }
      renderListingActionSurface(latestTrigger, entry, workKey, showActions, rerender, platform, anchor, true);
    }
    var status = entryDisplayStatusValue(entry);
    appendStatusControls(body, entry, workKey, rerender, showActions, refreshSurface);
    if (status && (!showActions || !(entry && entry.entryId))) {
      body.appendChild(surfaceRowEl("Reading status", entryStatusLabel(entry), false));
    }
    var position = status ? surfacePositionBlock(entry) : null;
    if (position) {
      appendCatchupAction(position, entry, workKey, rerender, refreshSurface, platform, anchor);
      body.appendChild(position);
    } else {
      appendCatchupAction(body, entry, workKey, rerender, refreshSurface, platform, anchor);
    }
    appendWorkMarkSurface(body, entry);
    appendPrivateContextRows(body, entry, workKey);
    surface.appendChild(body);

    var actions = document.createElement("div");
    actions.className = "x-sheet-foot";
    actions.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 8px;background:" + OVERLAY_TONES.card + ";border-top:1px solid " + OVERLAY_TONES.line;
    var open = document.createElement("a");
    configureTraceEntryOpenLink(open, entry);
    open.className = "x-pbtn x-pbtn-primary";
    open.appendChild(document.createTextNode("Open in Trace"));
    open.appendChild(traceIconEl("open"));
    open.style.cssText = surfacePrimaryButtonStyle();
    bindTraceOpenLink(open);
    actions.appendChild(open);
    if (showActions) {
      var preference = preferenceBtnEl(workKey, entry && entry.hidden === true, function (nextHidden) {
        entry.hidden = nextHidden;
        closeListingActionSurface();
        rerender();
      }, true, (anchor && anchor.textContent || "").trim());
      preference.className = "x-pbtn x-pbtn-ghost";
      preference.style.cssText = surfaceGhostButtonStyle(entry && entry.hidden === true ? UPDATED_THEME : HIDE_ACTION_THEME);
      if (!(entry && entry.hidden === true)) {
        removeWrapChildren(preference);
        preference.setAttribute("aria-label", "Hide this story");
        preference.appendChild(traceIconEl("eyeoff"));
        preference.appendChild(document.createTextNode("Hide"));
        preference.style.cssText = surfaceGhostButtonStyle(HIDE_ACTION_THEME);
      }
      actions.appendChild(preference);
    }
    surface.appendChild(actions);

    var description = document.createElement("p");
    description.id = "trace-listing-sheet-description";
    description.textContent = "Change your reading status or hide this story.";
    description.style.cssText = "position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap;border:0";
    surface.insertBefore(description, surface.firstChild);

    document.documentElement.appendChild(surface);
    listingActionSurfaceOpener = trigger;
    listingActionSurfaceTrigger = trigger;
    trigger.setAttribute("aria-haspopup", "dialog");
    trigger.setAttribute("aria-controls", ACTION_SURFACE_ID);
    trigger.setAttribute("aria-expanded", "true");
    if (mobile) {
      lockListingBottomSheetPageScroll();
      var frame = listingSheetFrame();
      if (frame) frame.present(surface, "list", { animate: freshOpen, zIndex: 2147483647 });
    } else {
      positionDesktopListingSurface(surface, trigger);
    }
    addListingViewportListeners();
    setTimeout(function () {
      if (!surface.isConnected) return;
      document.addEventListener("click", outsideSurfaceClick, true);
      document.addEventListener("keydown", surfaceKeydown, true);
      focusListingSurface(surface);
    }, 0);
  }

  function lensEl(entry, workKey, showActions, rerender, platform, anchor) {
    traceRefreshPageTokens();
    ensureListingFocusStyles();
    ensureListingActionStyles();
    var theme = lensTheme(entry);
    var btn = document.createElement("button");
    btn.setAttribute(ATTR, "1");
    btn.setAttribute(LENS_ATTR, workKey);
    if (entry && entry.__traceStatusPending) btn.setAttribute("data-trace-status-saving", "1");
    if (statusFailed(entry)) btn.setAttribute("data-trace-status-error", "1");
    if (entry && entry.hidden) btn.setAttribute("data-trace-browse-hidden", "1");
    if (entry && entry.workStatus) btn.setAttribute("data-trace-work-status", entry.workStatus);
    if (newChaptersDisplay(entry, false)) btn.setAttribute("data-trace-new-chapters", "1");
    btn.type = "button";
    btn.title = "Open Trace actions";
    btn.setAttribute("aria-label", "Open Trace actions: " + lensSpokenLabel(entry));
    btn.setAttribute("aria-haspopup", "dialog");
    btn.setAttribute("aria-controls", ACTION_SURFACE_ID);
    btn.setAttribute("aria-expanded", "false");
    btn.style.cssText = [
      "display:inline-flex",
      "align-items:center",
      "gap:7px",
      "box-sizing:border-box",
      "max-width:min(220px,100%)",
      "padding:2px 0",
      "border:0",
      "border-radius:0",
      "background:transparent",
      "color:var(--trace-page-secondary)",
      "box-shadow:none",
      "font:500 calc(12.5px*min(var(--trace-page-scale,1),1.647))/1.3 " + OVERLAY_TONES.font,
      "letter-spacing:0",
      "cursor:pointer",
      "vertical-align:middle",
    ].join(";");
    var dotColor = lensDotColor(entry, theme);
    if (dotColor) {
      var dot = document.createElement("span");
      dot.setAttribute("aria-hidden", "true");
      dot.style.cssText = [
        "width:7px",
        "height:7px",
        "border-radius:999px",
        hasNoStatusYet(entry) ? "box-shadow:inset 0 0 0 1.25px var(--trace-page-secondary)" : "background:" + dotColor,
        "flex:0 0 auto",
      ].join(";");
      btn.appendChild(dot);
    }
    var label = document.createElement("span");
    label.textContent = lensLabelText(entry);
    var labelColor = statusFailed(entry)
      ? "var(--trace-page-warning)"
      : entry && (entry.__traceStatusPending || entry.hidden) ? "var(--trace-page-secondary)" : "var(--trace-page-ink)";
    label.style.cssText = "min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:" + labelColor;
    btn.appendChild(label);
    var progress = lensProgressText(entry);
    if (progress) {
      var progressEl = document.createElement("span");
      progressEl.textContent = progress;
      progressEl.style.cssText = "flex:0 0 auto;font:500 calc(12.5px*min(var(--trace-page-scale,1),1.647))/1.3 " + OVERLAY_TONES.font + ";font-variant-numeric:tabular-nums;color:var(--trace-page-secondary)";
      btn.appendChild(progressEl);
    }
    var newCount = newChapterCountValue(entry);
    if (newCount > 0 && !(entry.__traceStatusPending || statusFailed(entry) || entry.hidden)) {
      var newEl = document.createElement("span");
      newEl.textContent = "+" + newCount + " new";
      newEl.setAttribute("data-trace-inline-new-chapters", String(newCount));
      newEl.style.cssText = "flex:0 0 auto;font:600 calc(12.5px*min(var(--trace-page-scale,1),1.647))/1.3 " + OVERLAY_TONES.font + ";font-variant-numeric:tabular-nums;color:var(--trace-page-ink)";
      btn.appendChild(newEl);
    }
    var workMark = workMarkCopy(entry);
    if (workMark) {
      var markEl = document.createElement("span");
      markEl.textContent = entry.workMark.kind === "hiatus" ? "Hiatus" : "Abandoned";
      markEl.setAttribute("data-trace-inline-work-mark", entry.workMark.kind);
      markEl.style.cssText = "flex:0 0 auto;padding-left:7px;border-left:1px solid " + OVERLAY_TONES.lineStrong + ";font:600 calc(12px*min(var(--trace-page-scale,1),1.647))/1.3 " + OVERLAY_TONES.font + ";color:" + OVERLAY_TONES.ink3;
      btn.appendChild(markEl);
      var challengeText = workMarkChallengeText(entry);
      if (challengeText) {
        var challengeEl = document.createElement("span");
        challengeEl.textContent = challengeText;
        challengeEl.setAttribute("data-trace-inline-work-mark-challenge", "1");
        challengeEl.style.cssText = "flex:0 0 auto;font:600 calc(12px*min(var(--trace-page-scale,1),1.647))/1.3 " + OVERLAY_TONES.font + ";color:var(--trace-page-ink)";
        btn.appendChild(challengeEl);
      }
    }
    btn.addEventListener("click", function (e) {
      e.preventDefault();
      e.stopPropagation();
      var existing = document.querySelector("[" + ACTION_SURFACE_ATTR + "]");
      if (
        existing &&
        existing.getAttribute("data-trace-action-surface-key") === workKey
      ) {
        requestCloseListingActionSurface();
        return;
      }
      if (existing && existing.getAttribute("data-trace-modal-pending") === "1") {
        announceListingSurface("Saving is still in progress.");
        return;
      }
      renderListingActionSurface(
        btn,
        entry,
        workKey,
        showActions,
        rerender,
        platform,
        anchor,
        !!existing,
      );
    });
    btn.__traceOpenListingActionSurface = function (preserveModal) {
      renderListingActionSurface(
        btn,
        entry,
        workKey,
        showActions,
        rerender,
        platform,
        anchor,
        preserveModal === true,
      );
    };
    return btn;
  }

  function resetPreferenceBtn(btn, hidden) {
    btn.style.cssText = preferenceButtonStyle(btn, hidden ? HIDDEN_THEME : HIDE_ACTION_THEME);
    if (btn && btn.getAttribute("data-trace-surface-action") === "1") {
      btn.textContent = hidden ? "Unhide" : "Hide";
    } else {
      setButtonInlineContent(btn, hidden ? null : "eyeoff", hidden ? "Unhide" : "Hide");
    }
    btn.setAttribute("aria-label", (hidden ? "Unhide " : "Hide ") + (btn.dataset.traceWorkTitle || "this story") + " in Trace");
    var siteLabel = location.hostname.indexOf("fanfiction.net") >= 0 ? "FanFiction.net" : "AO3";
    btn.title = hidden
      ? "Show this story in lists on " + siteLabel + " again"
      : "Hide this story in lists on " + siteLabel;
    btn.disabled = false;
  }

  function preferenceBtnEl(workKey, hidden, onSuccess, surfaceAction, title) {
    var btn = document.createElement("button");
    btn.setAttribute(ATTR, "1");
    btn.setAttribute("data-trace-hidden-action", hidden ? "undo" : "hide");
    if (surfaceAction) btn.setAttribute("data-trace-surface-action", "1");
    btn.type = "button";
    btn.dataset.traceWorkTitle = title || "this story";
    resetPreferenceBtn(btn, hidden);
    if (!surfaceAction) {
      ensureListingActionStyles();
      bindPressedLook(btn);
    }

    btn.addEventListener("click", function (e) {
      e.preventDefault();
      e.stopPropagation();
      if (btn.getAttribute("data-trace-connect-action") === "1") {
        setPreferenceCheckingAction(btn);
        if (usesArchiveConnect()) {
          requestArchiveConnect(function (connected) {
            if (!connected) {
              setPreferenceAuthAction(btn, btn.getAttribute("data-trace-connect-error") || "not_authenticated");
            }
          });
          return;
        }
        if (isIosSafari()) followTraceAppLink(TRACE_IOS_APP_SETUP_URL);
        else openTraceUrlInBrowserTab(traceOpenUrl());
        scheduleRun(350);
        setTimeout(function () {
          if (btn.getAttribute("data-trace-connect-checking") === "1") {
            setPreferenceAuthAction(btn, btn.getAttribute("data-trace-connect-error") || "not_authenticated");
          }
        }, 3000);
        return;
      }

      var nextHidden = !hidden;
      if (surfaceAction && listingMutationBlocked(btn)) return;
      if (surfaceAction) {
        setListingControlPending(
          btn,
          true,
          nextHidden ? "Hiding…" : "Unhiding…",
        );
      }
      btn.style.cssText = preferenceButtonStyle(btn, ADDING_THEME) + ";cursor:wait";
      if (btn.getAttribute("data-trace-surface-action") === "1") {
        btn.textContent = "Saving…";
      } else {
        setButtonInlineContent(btn, "spin", "Saving…");
      }
      btn.disabled = true;

      ext.runtime.sendMessage(
        {
          type: "TRACE_SET_HIDDEN_WORK",
          payload: { key: workKey, hidden: nextHidden },
        },
        function (response) {
          if (ext.runtime.lastError || !response) {
            if (surfaceAction) {
              setListingControlPending(btn, false, "Couldn’t save that. Try again.");
            }
            btn.style.cssText = preferenceButtonStyle(btn, ERROR_THEME) + ";cursor:pointer";
            btn.textContent = "Not saved";
            btn.disabled = false;
            setTimeout(function () {
              resetPreferenceBtn(btn, hidden);
            }, 2500);
            return;
          }
          if (response.ok) {
            if (surfaceAction) {
              setListingControlPending(
                btn,
                false,
                nextHidden ? "Hidden from " + (location.hostname.indexOf("fanfiction.net") >= 0 ? "FanFiction.net" : "AO3") + " lists." : "Shown in " + (location.hostname.indexOf("fanfiction.net") >= 0 ? "FanFiction.net" : "AO3") + " lists again.",
              );
            }
            onSuccess(nextHidden);
            return;
          }
          if (response.error === "not_authenticated" || response.error === "auth_expired") {
            if (surfaceAction) {
              setListingControlPending(btn, false, "Trace needs to reconnect before saving this preference.");
            }
            setPreferenceAuthAction(btn, response.error);
            return;
          }
          if (surfaceAction) {
            setListingControlPending(
              btn,
              false,
              response.error === "rate_limited"
                ? "Trace is busy. Try again in a moment."
                : "Couldn’t save that. Try again.",
            );
          }
          if (response.error === "rate_limited") {
            btn.style.cssText = preferenceButtonStyle(btn, FULL_THEME) + ";cursor:pointer";
            btn.textContent = "Wait";
          } else {
            btn.style.cssText = preferenceButtonStyle(btn, ERROR_THEME) + ";cursor:pointer";
            btn.textContent = "Not saved";
          }
          btn.disabled = false;
          setTimeout(function () {
            resetPreferenceBtn(btn, hidden);
          }, 2500);
        },
      );
    });

    return btn;
  }

  function setPreferenceAuthAction(btn, error) {
    var expired = error === "auth_expired";
    btn.style.cssText = preferenceButtonStyle(btn, null) + ";cursor:pointer;color:" + OVERLAY_TONES.forest;
    btn.textContent = expired ? "Sign in" : "Connect";
    btn.title = usesArchiveConnect()
      ? "Connect the extension to your Trace account"
      : expired ? "Open Trace to sign in again" : "Open Trace to connect the extension";
    btn.setAttribute("data-trace-connect-action", "1");
    btn.setAttribute("data-trace-connect-error", error || "not_authenticated");
    btn.removeAttribute("data-trace-connect-checking");
    btn.disabled = false;
  }

  function setPreferenceCheckingAction(btn) {
    btn.style.cssText = preferenceButtonStyle(btn, ADDING_THEME) + ";cursor:wait";
    if (btn.getAttribute("data-trace-surface-action") === "1") {
      btn.textContent = "Checking";
    } else {
      setButtonInlineContent(btn, "spin", "Checking");
    }
    btn.title = "Checking Trace connection";
    btn.setAttribute("data-trace-connect-checking", "1");
    btn.disabled = true;
  }

  function removeWrapChildren(wrap) {
    while (wrap.firstChild) {
      wrap.removeChild(wrap.firstChild);
    }
  }

  function listingRowForAnchor(platform, anchor) {
    if (!anchor || !anchor.closest) return null;
    if (platform === "ao3") {
      return anchor.closest('li.work.blurb, li.work[id^="work_"], .work.blurb');
    }
    if (platform === "ffn") {
      return anchor.closest(".z-list, div.bs.brb");
    }
    return null;
  }

  function removeExistingTraceWrapsInRow(row) {
    if (!row || !row.querySelectorAll) return;
    row.querySelectorAll("[" + WRAP_ATTR + "]").forEach(function (el) {
      el.remove();
    });
  }

  function restoreListingRow(row) {
    if (!row || row.getAttribute("data-trace-row-hidden") !== "1") return;
    var originalStyle = row.getAttribute("data-trace-row-original-style");
    if (originalStyle) {
      row.setAttribute("style", originalStyle);
    } else {
      row.removeAttribute("style");
    }
    row.removeAttribute("data-trace-row-hidden");
    row.removeAttribute("data-trace-row-original-style");
    Array.from(row.children).forEach(function (child) {
      if (child.getAttribute("data-trace-row-hidden-child") !== "1") return;
      var originalDisplay = child.getAttribute("data-trace-row-original-display");
      child.style.display = originalDisplay || "";
      child.removeAttribute("data-trace-row-hidden-child");
      child.removeAttribute("data-trace-row-original-display");
      if (child.getAttribute("data-trace-row-hidden-text") === "1") {
        child.replaceWith(document.createTextNode(child.textContent || ""));
      }
    });
  }

  function wrapDirectTextNodesForCollapse(row) {
    if (!row || !row.childNodes) return;
    Array.from(row.childNodes).forEach(function (node) {
      if (node.nodeType !== 3) return;
      if (!/\S/.test(node.nodeValue || "")) return;
      var span = document.createElement("span");
      span.setAttribute("data-trace-row-hidden-text", "1");
      span.textContent = node.nodeValue || "";
      row.insertBefore(span, node);
      node.remove();
    });
  }

  function collapseListingRow(row, placeholder) {
    if (!row || !placeholder) return;
    if (placeholder.parentElement !== row) row.appendChild(placeholder);
    if (row.getAttribute("data-trace-row-hidden") !== "1") {
      row.setAttribute("data-trace-row-original-style", row.getAttribute("style") || "");
    }
    row.setAttribute("data-trace-row-hidden", "1");
    wrapDirectTextNodesForCollapse(row);
    Array.from(row.children).forEach(function (child) {
      if (child === placeholder) return;
      if (child.getAttribute("data-trace-row-hidden-child") !== "1") {
        child.setAttribute("data-trace-row-original-display", child.style.display || "");
      }
      child.setAttribute("data-trace-row-hidden-child", "1");
      child.style.display = "none";
    });
    row.style.cssText = [
      "display:block",
      "box-sizing:border-box",
      "min-height:0",
      "margin:4px 0",
      "padding:4px 0",
      "border:0",
      "background:transparent",
      "list-style:none",
    ].join(";");
  }

  function hiddenPlaceholderEl(workKey, entry, showActions, onUndo, title) {
    var box = document.createElement("span");
    box.setAttribute(ATTR, "1");
    box.setAttribute("data-trace-hidden-placeholder", "1");
    box.style.cssText = [
      "display:inline-flex",
      "align-items:center",
      "gap:9px",
      "box-sizing:border-box",
      "min-width:0",
      "max-width:100%",
      "padding:2px 0",
      "border:0",
      "background:transparent",
      "color:" + OVERLAY_TONES.ink4,
      "font:500 calc(12px*min(var(--trace-page-scale,1),1.647))/1.3 " + OVERLAY_TONES.font,
      "letter-spacing:0",
      "white-space:nowrap",
    ].join(";");
    // "You hid <title> · Show": the reader decided, and the title tells
    // several hidden rows apart. A long title is cut to one line.
    var label = document.createElement("span");
    label.setAttribute("data-trace-hidden-label", "1");
    label.style.cssText = "min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500;color:" + OVERLAY_TONES.ink3;
    if (title) {
      label.appendChild(document.createTextNode("You hid "));
      var titleEl = document.createElement("span");
      titleEl.setAttribute("data-trace-hidden-title", "1");
      titleEl.textContent = title;
      label.appendChild(titleEl);
      label.title = title;
    } else {
      label.textContent = "You hid this story";
    }
    box.appendChild(label);
    if (!showActions) return box;

    var separator = document.createElement("span");
    separator.setAttribute("aria-hidden", "true");
    separator.textContent = "\u00b7";
    separator.style.cssText = "flex:0 0 auto;margin:0 -4px;color:" + OVERLAY_TONES.ink3;
    box.appendChild(separator);

    var undo = document.createElement("button");
    undo.type = "button";
    undo.setAttribute("data-trace-hidden-action", "undo");
    undo.textContent = "Show";
    undo.setAttribute("aria-label", "Show " + (title || "this story") + " in this list again");
    undo.style.cssText = [
      "border:0",
      "border-bottom:0",
      "border-radius:0",
      "background:transparent",
      "color:" + OVERLAY_TONES.forest,
      "padding:2px 0",
      "flex:0 0 auto",
      "font:500 calc(12px*min(var(--trace-page-scale,1),1.647))/1.3 " + OVERLAY_TONES.font,
      "cursor:pointer",
    ].join(";");
    undo.addEventListener("click", function (e) {
      e.preventDefault();
      e.stopPropagation();
      undo.disabled = true;
      undo.textContent = "Showing…";
      ext.runtime.sendMessage(
        {
          type: "TRACE_SET_HIDDEN_WORK",
          payload: { key: workKey, hidden: false },
        },
        function (response) {
          if (ext.runtime.lastError || !response || !response.ok) {
            undo.disabled = false;
            undo.textContent = "Try again";
            return;
          }
          entry.hidden = false;
          onUndo();
        },
      );
    });
    box.appendChild(undo);
    return box;
  }

  function renderOverlayState(wrap, entry, platform, anchor, workKey, showActions) {
    traceRefreshPageTokens();
    removeWrapChildren(wrap);
    var row = listingRowForAnchor(platform, anchor);
    var canMutate = showActions;
    wrap.style.opacity = "";

    if (entry && entry.hidden) {
      if (row && wrap.isConnected && wrap.parentElement !== row) {
        row.appendChild(wrap);
      }
      wrap.appendChild(
        hiddenPlaceholderEl(workKey, entry, canMutate, function () {
          restoreListingRow(row);
          renderOverlayState(wrap, entry, platform, anchor, workKey, showActions);
        }, (anchor && anchor.textContent || "").trim()),
      );
      if (row && wrap.isConnected) collapseListingRow(row, wrap);
      return true;
    }

    restoreListingRow(row);

    if (entry && entryDisplayStatusValue(entry)) {
      wrap.appendChild(
        lensEl(entry, workKey, canMutate, function () {
          renderOverlayState(wrap, entry, platform, anchor, workKey, showActions);
        }, platform, anchor),
      );
      return true;
    }

    if (showActions) {
      wrap.appendChild(quickAddBtnEl(platform, anchor, workKey));
      if (canMutate) {
        var hiddenEntry = entry || { status: null, readerStatus: null, hidden: false };
        wrap.appendChild(
          preferenceBtnEl(workKey, false, function (nextHidden) {
            hiddenEntry.hidden = nextHidden;
            renderOverlayState(wrap, hiddenEntry, platform, anchor, workKey, showActions);
          }, false, (anchor && anchor.textContent || "").trim()),
        );
      }
      return true;
    }

    return false;
  }

  // A list Add that failed keeps saying so, with a short reason, until the
  // reader taps it again, even if the row is drawn again meanwhile. An Add
  // tapped while offline waits on this page and goes when Safari is back
  // online.
  var quickAddFailures = Object.create(null);
  var waitingOnlineAdds = Object.create(null);
  var waitingOnlineListening = false;

  function browserOffline() {
    try {
      return navigator.onLine === false;
    } catch (_) {
      return false;
    }
  }

  function waitForOnlineAdd(workKey) {
    waitingOnlineAdds[workKey] = true;
    if (waitingOnlineListening) return;
    waitingOnlineListening = true;
    window.addEventListener("online", sendWaitingOnlineAdds);
  }

  function sendWaitingOnlineAdds() {
    var keys = waitingOnlineAdds;
    waitingOnlineAdds = Object.create(null);
    document.querySelectorAll("button[data-trace-quick-add]").forEach(function (btn) {
      if (!keys[btn.getAttribute("data-trace-quick-add")]) return;
      if (typeof btn.__traceSendWaitingAdd === "function") btn.__traceSendWaitingAdd();
    });
  }

  function quickAddFailureReason(error) {
    if (error === "free_limit_reached") return { reason: "Library full", title: "Your Library is full. See Trace Unlimited for no limit." };
    if (error === "invalid_request") return { reason: "Open the story to add it", title: "Trace couldn’t read this story here. Open the story to add it." };
    if (error === "unconfirmed") return { reason: "Trace didn’t confirm", title: "Trace didn’t confirm this was saved. Try again." };
    if (error === "ao3_unavailable") return { reason: "AO3 didn’t answer", title: "AO3 didn’t answer. Try again in a moment." };
    if (error === "ao3_not_found") return { reason: "Open the story to add it", title: "Trace couldn’t find this story on AO3. Open the story to add it." };
    return { reason: "Trace didn’t answer", title: "Trace didn’t answer. Tap to try again." };
  }

  function quickAddBtnEl(platform, anchor, workKey) {
    traceRefreshPageTokens();
    var storyTitle = (anchor && anchor.textContent || "").trim() || "this story";
    var btn = document.createElement("button");
    btn.setAttribute(ATTR, "1");
    btn.setAttribute("data-trace-quick-add", workKey);
    btn.type = "button";
    btn.textContent = "+ Add to Trace";
    btn.title = "Add to your Library";
    btn.setAttribute("aria-label", "Add " + storyTitle + " to Trace");
    btn.style.cssText = quickAddStyle("add") + ";cursor:pointer";
    ensureListingActionStyles();
    bindPressedLook(btn, function () {
      quickAddTimingMark("press");
    });
    btn.__traceSendWaitingAdd = function () {
      if (btn.getAttribute("data-trace-quick-add-waiting") !== "1") return;
      startQuickAdd();
    };
    if (waitingOnlineAdds[workKey]) {
      showQuickAddWaiting();
    } else if (quickAddFailures[workKey]) {
      showQuickAddFailure(quickAddFailures[workKey]);
    }

    btn.addEventListener("click", function (e) {
      e.preventDefault();
      e.stopPropagation();
      if (btn.disabled) return;
      if (btn.getAttribute("data-trace-capacity-blocked") === "1") {
        showCapacityRecoveryNotice(null, true, "refused");
        return;
      }
      if (btn.getAttribute("data-trace-quick-add-waiting") === "1" && browserOffline()) return;

      if (btn.getAttribute("data-trace-connect-action") === "1") {
        setQuickAddCheckingAction(btn);
        if (usesArchiveConnect()) {
          requestArchiveConnect(function (connected) {
            if (!connected) {
              setQuickAddAuthAction(btn, btn.getAttribute("data-trace-connect-error") || "not_authenticated");
            }
          });
          return;
        }
        if (isIosSafari()) followTraceAppLink(TRACE_IOS_APP_SETUP_URL);
        else window.open(traceOpenUrl(), "_blank", "noopener,noreferrer");
        scheduleRun(350);
        setTimeout(function () {
          if (btn.getAttribute("data-trace-connect-checking") === "1") {
            setQuickAddAuthAction(btn, btn.getAttribute("data-trace-connect-error") || "not_authenticated");
          }
        }, 3000);
        return;
      }

      quickAddTimingMark("tap");
      if (browserOffline()) {
        showQuickAddWaiting();
        return;
      }
      startQuickAdd();
    });

    function startQuickAdd() {
      clearQuickAddNotes();
      btn.style.cssText = quickAddStyle("busy") + ";cursor:wait";
      setButtonInlineContent(btn, "spin", "Adding…");
      btn.disabled = true;

      // Let "Adding…" paint before reading the story, so the tap answers at once.
      afterNextPaint(function () {
        quickAddTimingMark("painted");
        readAndSendQuickAdd();
      });
    }

    function clearQuickAddNotes() {
      delete quickAddFailures[workKey];
      delete waitingOnlineAdds[workKey];
      btn.removeAttribute("data-trace-quick-add-failed");
      btn.removeAttribute("data-trace-quick-add-waiting");
      btn.setAttribute("aria-label", "Add " + storyTitle + " to Trace");
    }

    function restoreQuickAddButton() {
      clearQuickAddNotes();
      btn.style.cssText = quickAddStyle("add") + ";cursor:pointer";
      btn.textContent = "+ Add to Trace";
      btn.title = "Add to your Library";
      btn.disabled = false;
    }

    // "Will add when online": kept on this page and sent from the "online"
    // event. Leaving the page drops it, like any unsent tap.
    function showQuickAddWaiting() {
      delete quickAddFailures[workKey];
      btn.removeAttribute("data-trace-quick-add-failed");
      waitForOnlineAdd(workKey);
      btn.setAttribute("data-trace-quick-add-waiting", "1");
      btn.style.cssText = quickAddStyle("busy") + ";cursor:pointer";
      btn.textContent = "Will add when online";
      btn.title = "You’re offline. Trace adds this story when you’re back online.";
      btn.setAttribute("aria-label", "Will add " + storyTitle + " to Trace when you’re back online");
      btn.disabled = false;
    }

    // "Couldn’t add · <reason>" stays until the next tap, which tries again.
    // Library full isn't carried into a redraw: after the reader removes a
    // story or upgrades, the redrawn button must be able to add again.
    function showQuickAddFailure(failure) {
      if (failure.error === "free_limit_reached") delete quickAddFailures[workKey];
      else quickAddFailures[workKey] = failure;
      delete waitingOnlineAdds[workKey];
      btn.removeAttribute("data-trace-quick-add-waiting");
      btn.setAttribute("data-trace-quick-add-failed", failure.error || "unavailable");
      btn.style.cssText = quickAddStyle(failure.error === "free_limit_reached" ? "full" : "error") + ";cursor:pointer";
      setButtonInlineContent(btn, null, "Couldn’t add");
      var why = document.createElement("span");
      why.setAttribute("data-trace-quick-add-reason", "1");
      why.textContent = "\u00b7 " + failure.reason;
      why.style.cssText = "min-width:0;overflow:hidden;text-overflow:ellipsis;font-weight:400;color:var(--trace-page-secondary)";
      btn.appendChild(why);
      btn.title = failure.title;
      btn.setAttribute(
        "aria-label",
        "Couldn’t add " + storyTitle + ": " + failure.reason +
          (failure.error === "free_limit_reached" ? "" : ". Tap to try again"),
      );
      if (failure.error === "free_limit_reached") btn.setAttribute("data-trace-capacity-blocked", "1");
      btn.disabled = false;
    }

    function failQuickAdd(error) {
      if ((error === "unavailable" || error === "no_answer" || error === "ao3_unavailable") && browserOffline()) {
        showQuickAddWaiting();
        return;
      }
      var failure = quickAddFailureReason(error);
      showQuickAddFailure({ error: error, reason: failure.reason, title: failure.title });
    }

    function readAndSendQuickAdd() {
      var item = scrapeListingItem(platform, anchor, workKey);
      quickAddTimingMark("read");
      var readWork = globalThis.__traceReadAo3WorkForSave;
      var workId = platform === "ao3" && workKey ? workKey.split(":")[1] : null;
      if (item) {
        sendQuickAdd(item);
        return;
      }
      if (!(workId && typeof readWork === "function")) {
        restoreQuickAddButton();
        return;
      }
      readWork(workId, function (read, reason) {
        if (read) {
          sendQuickAdd(read);
          return;
        }
        failQuickAdd(reason === "unavailable" ? "ao3_unavailable" : "ao3_not_found");
      });
    }

    function sendQuickAdd(item) {
      var payload = { s: item.src, at: new Date().toISOString(), item: item };
      quickAddTimingMark("sent");
      ext.runtime.sendMessage(
        { type: "TRACE_QUICK_ADD", payload: payload },
        function (response) {
          quickAddTimingMark("answered");
          if (ext.runtime.lastError || !response) {
            failQuickAdd("no_answer");
            return;
          }
          if (response.ok) {
            var confirmedEntry =
              response.state &&
              response.state.status === "saved" &&
              response.state.entry &&
              typeof response.state.entry === "object"
                ? normalizeOverlayEntry(response.state.entry)
                : null;
            if (!confirmedEntry || !entryDisplayStatusValue(confirmedEntry)) {
              failQuickAdd("unconfirmed");
              scheduleRun(250);
              return;
            }
            clearQuickAddNotes();
            rememberConfirmedQuickAdd(workKey, confirmedEntry);
            btn.style.cssText = [
              "display:inline-flex",
              "align-items:center",
              "gap:7px",
              "box-sizing:border-box",
              "max-width:min(220px,100%)",
              "padding:2px 0",
              "border:0",
              "border-radius:0",
              "background:transparent",
              "color:" + OVERLAY_TONES.ink2,
              "box-shadow:none",
              "font:500 calc(12.5px*min(var(--trace-page-scale,1),1.647))/1.3 " + OVERLAY_TONES.font,
              "letter-spacing:0",
              "white-space:nowrap",
              "vertical-align:middle",
            ].join(";");
            setInlineStatusContent(btn, confirmedEntry);
            btn.title = "In your Library";
            btn.disabled = true;
            scheduleRun(250);
          } else if (response.error === "free_limit_reached") {
            failQuickAdd("free_limit_reached");
            setQuickAddLibraryFull(btn);
            btn.disabled = false;
            showCapacityRecoveryNotice(response.capacity, true, "refused");
          } else if (response.error === "not_authenticated" || response.error === "auth_expired") {
            clearQuickAddNotes();
            setQuickAddAuthAction(btn, response.error);
          } else {
            failQuickAdd(typeof response.error === "string" ? response.error : "unavailable");
          }
        },
      );
    }

    return btn;
  }

  function setQuickAddAuthAction(btn, error) {
    var expired = error === "auth_expired";
    btn.style.cssText = quickAddStyle("add") + ";cursor:pointer";
    btn.textContent = expired ? "Sign in" : "Connect";
    btn.title = usesArchiveConnect()
      ? "Connect the extension to your Trace account"
      : expired ? "Open Trace to sign in again" : "Open Trace to connect the extension";
    btn.setAttribute("data-trace-connect-action", "1");
    btn.setAttribute("data-trace-connect-error", error || "not_authenticated");
    btn.removeAttribute("data-trace-connect-checking");
    btn.disabled = false;
  }

  function setQuickAddCheckingAction(btn) {
    btn.style.cssText = quickAddStyle("busy") + ";cursor:wait";
    setButtonInlineContent(btn, "spin", "Checking");
    btn.title = "Checking Trace connection";
    btn.setAttribute("data-trace-connect-checking", "1");
    btn.disabled = true;
  }

  function currentOpenActionSurfaceKey() {
    var surface = document.querySelector("[" + ACTION_SURFACE_ATTR + "]");
    return surface ? surface.getAttribute("data-trace-action-surface-key") : null;
  }

  function reopenActionSurface(workKey, preserveModal) {
    if (!workKey) return false;
    var lenses = document.querySelectorAll("[" + LENS_ATTR + "]");
    for (var i = 0; i < lenses.length; i += 1) {
      if (lenses[i].getAttribute(LENS_ATTR) === workKey) {
        if (typeof lenses[i].__traceOpenListingActionSurface === "function") {
          lenses[i].__traceOpenListingActionSurface(preserveModal === true);
        } else {
          lenses[i].click();
        }
        return true;
      }
    }
    return false;
  }

  function clearBadges(options) {
    try {
      closeListingActionSurface({
        preserveModal: !!(options && options.preserveModal === true),
      });
      document.querySelectorAll("[data-trace-row-hidden='1']").forEach(function (row) {
        restoreListingRow(row);
      });
      document.querySelectorAll("[" + WRAP_ATTR + "]").forEach(function (el) {
        el.remove();
      });
      document.querySelectorAll("span[" + ATTR + "], [data-trace-pace-estimate]").forEach(function (el) {
        el.remove();
      });
      document.querySelectorAll("a[" + ATTR + "]").forEach(function (a) {
        a.removeAttribute(ATTR);
      });
    } catch {
    }
  }

  function ao3ActionRowTarget(row, anchor) {
    var header = row && row.querySelector ? row.querySelector(".header.module, .header") : null;
    if (header) return header;
    return compactAo3HeadingTarget(anchor);
  }

  function ao3ActionRowPlacement(row, anchor, kind) {
    return {
      kind: kind,
      target: ao3ActionRowTarget(row, anchor),
      position: "afterend",
      display: "display:flex",
      justify: "justify-content:flex-start",
      margin: "margin:7px 0 10px 0",
      maxWidth: "max-width:100%",
      width: "width:100%",
      clear: "clear:both",
    };
  }

  function ao3ListingPlacement(anchor) {
    var row = anchor && anchor.closest
      ? anchor.closest('li.work.blurb, li.work[id^="work_"], .work.blurb')
      : null;
    if (row) {
      return ao3ActionRowPlacement(row, anchor, "ao3-action-row");
    }
    return {
      kind: "ao3-heading-fallback",
      target: compactAo3HeadingTarget(anchor),
      position: "afterend",
      display: "display:flex",
      justify: "justify-content:flex-start",
      margin: "margin:7px 0 0 0",
      maxWidth: "max-width:100%",
    };
  }

  function ffnListingPlacement(anchor) {
    var row = anchor && anchor.closest
      ? anchor.closest(".z-list, div.bs.brb")
      : null;
    if (row) {
      var meta = row.querySelector(".z-padtop2.xgray, .xgray.xcontrast_txt, .xgray, div.gray");
      if (meta) {
        return {
          kind: "ffn-meta-row",
          target: meta,
          position: "afterend",
          display: "display:flex",
          justify: "justify-content:flex-start",
          margin: "margin:7px 0 0 0",
          maxWidth: "max-width:100%",
        };
      }
      return {
        kind: "ffn-row-end",
        target: row,
        position: "beforeend",
        display: "display:flex",
        justify: "justify-content:flex-start",
        margin: "margin:7px 0 0 0",
        maxWidth: "max-width:100%",
      };
    }
    return {
      kind: "ffn-title-fallback",
      target: anchor,
      position: "afterend",
      display: "display:inline-flex",
      justify: "justify-content:flex-start",
      margin: "margin-left:6px",
      maxWidth: "max-width:calc(100% - 6px)",
    };
  }

  function listingPlacementForAnchor(info, anchor) {
    if (info.platform === "ao3") return ao3ListingPlacement(anchor);
    if (info.platform === "ffn") return ffnListingPlacement(anchor);
    return {
      kind: "inline-fallback",
      target: anchor,
      position: "afterend",
      display: "display:inline-flex",
      justify: "justify-content:flex-start",
      margin: "margin-left:6px",
      maxWidth: "max-width:calc(100% - 6px)",
    };
  }

  // Hide stories I've read replaced "Fold what I've read". A reader who had
  // folding on keeps it on until they change the new setting.
  function hideReadOn(preferences) {
    if (!preferences) return false;
    if (typeof preferences.prefHideReadEnabled === "boolean") return preferences.prefHideReadEnabled;
    return !!(preferences.traceListFoldV1 && preferences.traceListFoldV1.on === true);
  }

  // Hiding stories you've read and time at your pace live in trace-reading.js.
  // Lists work the same without it.
  function applyReadingListExtras(rows, hideRead, estimates) {
    var reading = globalThis.TraceReading;
    if (!reading || typeof reading.applyList !== "function") return;
    try {
      reading.applyList(rows, {
        hideRead: hideRead === true,
        estimates: estimates !== false,
        status: entryDisplayStatusValue,
      });
    } catch {
    }
  }

  // Each story on the page once: its link, its row, and which story it is.
  function listedWorks() {
    const works = [];
    const keys = new Set();
    const rows = new WeakSet();
    for (const a of document.querySelectorAll('a[href*="/works/"], a[href*="/s/"]')) {
      if (a.hasAttribute(ATTR)) continue;
      const href = a.getAttribute("href");
      if (!href) continue;
      let absUrl;
      try {
        absUrl = new URL(href, document.baseURI).href;
      } catch {
        continue;
      }
      const info = keyFromAbsoluteUrl(absUrl);
      if (!info) continue;
      if (!isDecoratableWorkLink(absUrl, info)) continue;
      if (keys.has(info.key)) continue;
      const row = listingRowForAnchor(info.platform, a);
      if (row) {
        if (rows.has(row)) continue;
        rows.add(row);
      }
      keys.add(info.key);
      works.push({ anchor: a, info: info, row: row });
    }
    return works;
  }

  function readingRow(work, entry) {
    return {
      row: work.row,
      entry: entry,
      workKey: work.info.key,
      platform: work.info.platform,
      newChapters: entryShowsNewChapters(entry) ||
        rowShowsNewChapters(work.info.platform, work.anchor, entry),
      changedHere: addedOnThisPage.has(work.info.key),
    };
  }

  // For lists without Trace's badges: only what hiding read stories needs.
  // Hide has no line of its own there, so a hidden story counts like any other.
  function readingRowsWithoutBadges(entries) {
    return listedWorks().filter(function (work) { return work.row; }).map(function (work) {
      var entry = normalizeOverlayEntry(entries[work.info.key]);
      if (entry) entry.hidden = false;
      return readingRow(work, entry);
    });
  }

  function decorate(entries, workPreferences, showQuickAdd, hideRead) {
    const readingRows = [];
    for (const work of listedWorks()) {
      const a = work.anchor;
      const info = work.info;
      const listingRow = work.row;
      const entry = normalizeOverlayEntry(
        entries[info.key],
        workPreferences[info.key],
      );

      var placement = listingPlacementForAnchor(info, a);
      if (listingRow) removeExistingTraceWrapsInRow(listingRow);
      if (entry && entry.hidden && listingRow) {
        placement = {
          kind: "hidden-placeholder",
          target: listingRow,
          position: "beforeend",
          display: "display:flex",
          justify: "justify-content:flex-start",
          margin: "margin:0",
          maxWidth: "max-width:100%",
        };
      }
      const wrap = document.createElement("span");
      wrap.setAttribute(WRAP_ATTR, "1");
      wrap.setAttribute("data-trace-placement", placement.kind);
      wrap.style.cssText = [
        placement.display,
        "align-items:center",
        placement.justify,
        "flex-wrap:wrap",
        "gap:16px",
        placement.margin,
        placement.clear || "",
        "vertical-align:middle",
        placement.maxWidth,
        placement.width || "",
      ].join(";");

      if (!renderOverlayState(wrap, entry, info.platform, a, info.key, showQuickAdd)) {
        continue;
      }

      a.setAttribute(ATTR, info.key);
      try {
        placement.target.insertAdjacentElement(placement.position, wrap);
      } catch {
        a.appendChild(wrap);
      }
      if (entry && entry.hidden && listingRow) {
        collapseListingRow(listingRow, wrap);
      }
      if (listingRow) readingRows.push(readingRow(work, entry));
    }
    applyReadingListExtras(readingRows, hideRead);
  }

  function visibleWorkKeys() {
    var keys = [];
    var seen = new Set();
    var anchors = document.querySelectorAll('a[href*="/works/"], a[href*="/s/"]');
    for (var i = 0; i < anchors.length && keys.length < MAX_PROJECTION_WORK_KEYS; i += 1) {
      var anchor = anchors[i];
      var href = anchor.getAttribute("href");
      if (!href) continue;
      try {
        var absolute = new URL(href, document.baseURI).href;
        var info = keyFromAbsoluteUrl(absolute);
        if (!info || !isDecoratableWorkLink(absolute, info) || seen.has(info.key)) continue;
        seen.add(info.key);
        keys.push(info.key);
      } catch (_) {
      }
    }
    return keys;
  }

  var rerunTimer = null;
  var domObserver = null;

  function isUndecoratedWorkAnchor(anchor) {
    if (!anchor || anchor.nodeType !== 1) return false;
    if (anchor.hasAttribute(ATTR)) return false;
    if (anchor.closest && anchor.closest("[" + WRAP_ATTR + "]")) return false;
    var href = anchor.getAttribute ? anchor.getAttribute("href") : null;
    if (!href) return false;
    var absUrl;
    try {
      absUrl = new URL(href, document.baseURI).href;
    } catch {
      return false;
    }
    var info = keyFromAbsoluteUrl(absUrl);
    if (!info) return false;
    return isDecoratableWorkLink(absUrl, info);
  }

  function needsRerunFromNode(node) {
    if (!node || node.nodeType !== 1) return false;
    var el = node;
    if (el.matches && el.matches("a[href]") && isUndecoratedWorkAnchor(el)) {
      return true;
    }
    if (!el.querySelectorAll) return false;
    var anchors = el.querySelectorAll("a[href]");
    for (var i = 0; i < anchors.length; i++) {
      if (isUndecoratedWorkAnchor(anchors[i])) return true;
    }
    return false;
  }

  function scheduleRun(delayMs) {
    var delay = typeof delayMs === "number" ? delayMs : 120;
    if (rerunTimer) {
      clearTimeout(rerunTimer);
    }
    rerunTimer = setTimeout(function () {
      rerunTimer = null;
      run();
    }, delay);
  }

  function startDomObserver() {
    if (domObserver) return;
    if (typeof MutationObserver !== "function") return;
    if (!document.documentElement) return;
    domObserver = new MutationObserver(function (mutations) {
      for (var i = 0; i < mutations.length; i++) {
        var m = mutations[i];
        if (!m || !m.addedNodes || m.addedNodes.length === 0) continue;
        for (var j = 0; j < m.addedNodes.length; j++) {
          var added = m.addedNodes[j];
          if (added.matches && added.matches("[" + CAPACITY_NOTICE_ATTR + "]")) positionPageNotices();
          if (needsRerunFromNode(added)) {
            scheduleRun(90);
            return;
          }
        }
      }
    });
    domObserver.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
  }

  function renderProjection(res, cache) {
    listingAskWhenRead = Object.assign({}, cache && cache.askWhenRead);
    var hasAuth = !!res.authToken;
    currentTraceAuthState = (res && res.traceAuthState) || null;
    if (!authStateAllowsActions(currentTraceAuthState, hasAuth)) {
      confirmedQuickAddEntries.clear();
    } else if (archiveConnectState !== "connecting") {
      archiveConnectState = null;
    }
    if (isSingleWorkPage()) {
      removeConnectNotice();
      clearBadges();
      return;
    }
    renderConnectNotice(res && res.traceAuthState, hasAuth);
    var entries = entriesWithConfirmedQuickAdds((cache && cache.entries) || {});
    var hideRead = hideReadOn(res);
    if (res && res.prefLibraryInlayEnabled === false) {
      clearBadges();
      applyReadingListExtras(hideRead ? readingRowsWithoutBadges(entries) : [], hideRead, false);
      return;
    }
    var workPreferences = (cache && cache.workPreferences) || {};
    var showQuickAdd =
      authStateAllowsActions(res && res.traceAuthState, hasAuth) &&
      !isSingleWorkPage();
    var openSurfaceKey = currentOpenActionSurfaceKey();
    var openQuestion = openStatusQuestion();
    clearBadges({ preserveModal: !!openSurfaceKey });
    if (
      Object.keys(entries).length === 0 &&
      Object.keys(workPreferences).length === 0 &&
      !showQuickAdd
    ) {
      if (openSurfaceKey) closeListingActionSurface();
      applyReadingListExtras([], false, false);
      return;
    }
    decorate(entries, workPreferences, showQuickAdd, hideRead);
    if (openSurfaceKey && !reopenActionSurface(openSurfaceKey, true)) {
      closeListingActionSurface();
    }
    restoreStatusQuestion(openQuestion);
  }

  function rememberConfirmedQuickAdd(workKey, entry) {
    addedOnThisPage.add(workKey);
    confirmedQuickAddEntries.delete(workKey);
    confirmedQuickAddEntries.set(workKey, entry);
    while (confirmedQuickAddEntries.size > MAX_PROJECTION_WORK_KEYS) {
      var oldestWorkKey = confirmedQuickAddEntries.keys().next().value;
      confirmedQuickAddEntries.delete(oldestWorkKey);
    }
  }

  function entriesWithConfirmedQuickAdds(projectedEntries) {
    var entries = projectedEntries;
    confirmedQuickAddEntries.forEach(function (confirmedEntry, workKey) {
      var projected = projectedEntries[workKey];
      var projectedHasLibraryStatus =
        typeof projected === "string"
          ? projected.trim().length > 0
          : !!(
              projected &&
              typeof projected === "object" &&
              (typeof projected.canonicalReaderStatus === "string" ||
                typeof projected.readerStatus === "string" ||
                typeof projected.status === "string")
            );
      if (projectedHasLibraryStatus) {
        confirmedQuickAddEntries.delete(workKey);
        return;
      }
      if (entries === projectedEntries) {
        entries = Object.assign({}, projectedEntries);
      }
      entries[workKey] = confirmedEntry;
    });
    return entries;
  }

  var PROJECTION_RETRY_DELAYS_MS = [250, 1000, 3000, 8000];
  // Stories Trace said to ask "When did you read it?" about, and until when.
  var listingAskWhenRead = {};
  var projectionRetryAttempt = 0;

  function scheduleProjectionRetry() {
    if (projectionRetryAttempt >= PROJECTION_RETRY_DELAYS_MS.length) return;
    var delay = PROJECTION_RETRY_DELAYS_MS[projectionRetryAttempt];
    projectionRetryAttempt += 1;
    scheduleRun(delay);
  }

  function run() {
    renderPageOnlyAccess();
    try {
      if (KERNEL_SESSION_ACTIVE) {
        ext.storage.local.get(["prefLibraryInlayEnabled", ...HIDE_READ_KEYS], function (preferences) {
          if (ext.runtime.lastError) return;
          ext.runtime.sendMessage(
            {
              type: ACCOUNT_PROJECTION_GET_MESSAGE,
              workKeys: visibleWorkKeys(),
            },
            function (response) {
              if (ext.runtime.lastError || !response || response.ok !== true) {
                scheduleProjectionRetry();
                return;
              }
              projectionRetryAttempt = 0;
              var snapshot = response.snapshot || { state: "signed_out" };
              // A story page's own script owns its reminder: it knows
              // whether that story is already in the Library.
              if (!isSingleWorkPage()) {
                showCapacityRecoveryNotice(
                  response.projection && response.projection.capacity,
                  false,
                  "reminder",
                );
              }
              renderProjection({
                ...preferences,
                traceAuthState: snapshot,
                authToken: snapshot.state === "connected" ? "kernel-session" : null,
              }, response.projection);
            },
          );
        });
        return;
      }
      ext.storage.local.get(
        [
          "libraryOverlayCache",
          "prefLibraryInlayEnabled",
          ...HIDE_READ_KEYS,
          "authToken",
          "traceAuthState",
          TRACE_ACCOUNT_ID_KEY,
          TRACE_API_BASE_STORAGE_KEY,
        ],
        function (res) {
          if (ext.runtime.lastError) return;
          renderProjection(
            res,
            overlayCacheForRuntimeContext(res && res.libraryOverlayCache, res),
          );
        },
      );
    } catch {
    }
  }

  runWhenTraceEarnedPermissionReady(function () {
    var root = ext.runtime.getURL && ext.runtime.getURL("");
    var desktopAccess = KERNEL_SESSION_ACTIVE && /^(?:moz|chrome)-extension:\/\//.test(root || "");
    if (desktopAccess) {
      ext.runtime.onMessage?.addListener(function (message) {
        if (message && message.type === "TRACE_ARCHIVE_HOST_ACCESS_CHANGED") {
          hostAccessRevision += 1;
          acceptPersistentAccess(message.granted, message.popupOpen);
        }
      });
      checkPersistentAccess();
      window.addEventListener("pageshow", checkPersistentAccess);
      window.addEventListener("focus", checkPersistentAccess);
      window.addEventListener("resize", renderPageOnlyAccess);
    }
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", run, { once: true });
    } else {
      run();
    }
    startDomObserver();

    try {
      window.addEventListener("pageshow", function () {
        projectionRetryAttempt = 0;
        scheduleRun(60);
      });
      window.addEventListener("focus", function () {
        scheduleRun(80);
      });
      document.addEventListener("visibilitychange", function () {
        if (!document.hidden) scheduleRun(80);
      });
    } catch {
    }

    try {
      if (ext.storage && ext.storage.onChanged) {
        ext.storage.onChanged.addListener(function (changes, area) {
          if (area !== "local") return;
          if (
            !changes.libraryOverlayCache &&
            !changes[ACCOUNT_PROJECTION_REVISION_KEY] &&
            !changes.prefLibraryInlayEnabled &&
            !changes.prefHideReadEnabled &&
            !changes.traceAuthState &&
            !changes.authToken &&
            !changes[TRACE_ACCOUNT_ID_KEY] &&
            !changes[TRACE_API_BASE_STORAGE_KEY]
          ) {
            return;
          }
          scheduleRun(60);
        });
      }
    } catch {
    }
  });
})();
