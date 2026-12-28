const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { JSDOM } = require("jsdom");

const POPUP_HTML_PATH = path.join(
  __dirname,
  "..",
  "Shared (Extension)",
  "Resources",
  "popup.html",
);
const POPUP_JS_PATH = path.join(
  __dirname,
  "..",
  "Shared (Extension)",
  "Resources",
  "popup.js",
);
const POPUP_CSS_PATH = path.join(
  __dirname,
  "..",
  "Shared (Extension)",
  "Resources",
  "popup.css",
);
const FULL_EARNED_ORIGINS = [
  "https://*.archiveofourown.org/*",
  "https://*.archiveofourown.gay/*",
  "https://archive.transformativeworks.org/*",
  "https://www.fanfiction.net/*",
  "https://m.fanfiction.net/*",
];

test("dark popup palette avoids the old forest colour names", () => {
  const css = fs.readFileSync(POPUP_CSS_PATH, "utf8");
  const darkMedia = [...css.matchAll(/@media\s*\(prefers-color-scheme:\s*dark\)\s*\{/g)];
  assert.equal(darkMedia.length, 1, "one dark palette should own the popup");
  const darkRoot = css.slice(darkMedia[0].index).match(
    /^@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*:root\s*\{([^}]*)\}\s*\}/,
  )?.[1];
  assert.ok(darkRoot, "dark mode should define the Story Ink palette");
  assert.match(darkRoot, /--action:\s*#fc6a38;/);
  assert.doesNotMatch(darkRoot, /--(?:paper|card|ink|line|forest|rust|honey)(?:-[\w-]+)?:/);
  assert.match(css, /--paper:\s*var\(--surface\);/);
  assert.match(css, /--forest-deep:\s*var\(--action\);/);
  assert.doesNotMatch(css, /--(?:confirm|attention|problem|rule-strong)(?:-soft)?:/);
  assert.match(darkRoot, /--surface:\s*#121418;/);
  assert.match(darkRoot, /--rule:\s*#212429;/);
  assert.match(darkRoot, /--raised:\s*#1d1f23;/);
  assert.match(darkRoot, /--control-edge:\s*#686d75;/);
  assert.match(css, /\.popup-earned-actions button\[data-emphasis="primary"\]\s*\{[^}]*background:\s*var\(--action\);/s);
});

function contrastRatio(a, b) {
  const luminance = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test("dark text roles pass WCAG AA on Trace and AO3 dark", () => {
  const css = fs.readFileSync(POPUP_CSS_PATH, "utf8");
  const darkRoot = css.match(/@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*:root\s*\{([^}]*)\}/)[1];
  const popup = Object.fromEntries([...darkRoot.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6});/gi)].map((m) => [m[1], m[2]]));
  for (const text of ["text", "text-2", "text-3", "action", "warning", "status-saved", "status-reading",
    "status-caught-up", "status-paused", "status-finished", "status-dropped"]) {
    for (const surface of ["ground", "surface", "raised"]) {
      const ratio = contrastRatio(popup[text], popup[surface]);
      assert.ok(ratio >= 4.5, `popup ${text} on ${surface} is ${ratio.toFixed(2)}:1`);
    }
  }
  assert.ok(contrastRatio(popup["action-ink"], popup.action) >= 4.5, "popup action ink on action");

  for (const ground of ["ground", "surface", "raised"]) {
    const ratio = contrastRatio(popup["control-edge"], popup[ground]);
    assert.ok(ratio >= 3, `popup control edge on ${ground} is ${ratio.toFixed(2)}:1`);
  }

  const resources = path.join(__dirname, "..", "Shared (Extension)", "Resources");
  const pageCopies = {
    "library-overlay.js": /var dark = \{([^}]*)\}/,
    "collector.js": /var dark = \{([^}]*)\}/,
    "ao3-saved-filters.js": /var dark = \{([^}]*)\}/,
    "trace-finish-qualify.js": /dark: \{([^}]*)\}/,
  };
  const reference = {};
  for (const [file, pattern] of Object.entries(pageCopies)) {
    const block = fs.readFileSync(path.join(resources, file), "utf8").match(pattern)?.[1];
    assert.ok(block, `${file} should define a dark page palette`);
    const page = Object.fromEntries([...block.matchAll(/["']?([\w-]+)["']?:\s*["'](#[0-9A-F]{6})["']/gi)]
      .map((m) => [m[1], m[2].toUpperCase()]));
    for (const [key, value] of Object.entries(page)) {
      if (key in reference) assert.equal(value, reference[key], `${file} dark ${key} differs from the other copies`);
      else reference[key] = value;
    }
    assert.equal(page.raised, "#1D1F23", `${file} dark raised uses the app's lifted`);
    const grounds = { surface: page.surface, raised: page.raised, "AO3 Reversi": "#333333",
      "AO3 Reversi listbox": "#222222", ...(page["record-well"] ? { "record-well": page["record-well"] } : {}) };
    for (const text of ["ink", "secondary", "tertiary", "teal", "warning", "authored", "private-record", "status-saved",
      "status-reading", "status-caught-up", "status-paused", "status-finished", "status-dropped"]) {
      if (!page[text]) continue;
      for (const [name, ground] of Object.entries(grounds)) {
        const ratio = contrastRatio(page[text], ground);
        assert.ok(ratio >= 4.5, `${file} ${text} on ${name} is ${ratio.toFixed(2)}:1`);
      }
    }
    assert.ok(page.control, `${file} should define a dark control edge`);
    for (const ground of ["ground", "surface", "raised", "record-well"]) {
      if (!page[ground]) continue;
      const ratio = contrastRatio(page.control, page[ground]);
      assert.ok(ratio >= 3, `${file} control edge on ${ground} is ${ratio.toFixed(2)}:1`);
    }
  }
  assert.ok(contrastRatio(reference.control, popup.lifted ?? popup.raised) >= 3);
});

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

function namedStory(message) {
  return message.type === "TRACE_STORY_IDENTITY_GET"
    ? { ok: true, title: "The Long Way Round", author: "rosings_park", site: "ao3" }
    : undefined;
}

function createPopupHarness({
  storageState = {},
  popupState = {
    pro: false,
    autoTrackEnabled: true,
    libraryInlayEnabled: true,
    ao3SavedFiltersEnabled: true,
    metadataImproveEnabled: true,
    activeTab: { kind: "unsupported" },
  },
  importResponse = { ok: true },
  popupUrl = "https://tracefiction.com",
  userAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
  traceWebOrigin,
  sessionMode = "legacy",
  sessionSnapshot = {
    state: "signed_out",
    accountId: null,
    canExecuteAuthenticated: false,
    reason: "none",
  },
  promiseRuntime = false,
  activeTab = { id: 7, url: "https://archiveofourown.org/works/99800123" },
  defaultTabResponse = {
    ok: true,
    state: "saved",
    site: "ao3",
    serverConfirmed: true,
  },
  earnedPermissionOnboarding = false,
  grantedOrigins = [],
  registeredContentScripts = [],
  permissionRequestResult = true,
  permissionRequestError = null,
  permissionContainsResult = null,
  registrationReconcileResult = null,
  sessionSnapshotResponses = null,
  sessionActionResponse = null,
  directTabUnavailable = false,
  archiveAccess = null,
  deferredHostRequest = false,
  platformOs = null,
  maxTouchPoints = 0,
  tabResponse = null,
  storageWritesFail = false,
  firstTapConnect = null,
  keepACopy = null,
  keepACopyPreview = null,
  keepACopyOptional = ["downloads", "downloads.ui", "offscreen"],
  grantedPermissions = [],
} = {}) {
  const html = fs.readFileSync(POPUP_HTML_PATH, "utf8");
  const js = fs.readFileSync(POPUP_JS_PATH, "utf8");
  const css = fs.readFileSync(POPUP_CSS_PATH, "utf8");
  const dom = new JSDOM(html, {
    url: popupUrl,
    runScripts: "outside-only",
    contentType: "text/html",
    userAgent,
  });
  const { window } = dom;
  const style = window.document.createElement("style");
  style.textContent = css;
  window.document.head.appendChild(style);
  const store = { ...storageState };
  const messages = [];
  const storageChangeListeners = [];
  const timeouts = [];
  let clock = 0;
  let timerSequence = 0;
  const runTimer = (timer) => {
    const index = timeouts.indexOf(timer);
    if (index < 0) return;
    timeouts.splice(index, 1);
    clock = Math.max(clock, timer.at);
    timer.fn();
  };
  const tabMessages = [];
  const injections = [];
  const permissionRequests = [];
  const registrationRequests = [];
  const reconcileRequests = [];
  const reloads = [];
  let currentRegisteredContentScripts = [...registeredContentScripts];
  let closeCalled = false;
  const hostLifecycle = [];
  const popupDisconnects = [];
  const heldSnapshotReplies = [];
  const heldActionReplies = [];
  const createdTabs = [];
  const updatedTabs = [];
  const permissionListeners = { added: [], removed: [] };
  const firstTap = {
    commands: [],
    tabIds: [],
    messages: [],
    listeners: [],
    show(view) { for (const listener of firstTap.listeners) listener({ view }); },
    showAccess(access, view) { for (const listener of firstTap.listeners) listener(view ? { view, access } : { access }); },
    answer(message) {
      const answered = firstTap.messages.filter(({ look }) => look !== undefined).at(-1)?.look;
      for (const listener of firstTap.listeners) listener({ ...message, answered });
    },
  };
  let finishHostRequest;

  const ext = {
    runtime: {
      lastError: null,
      getURL: resource => `${popupUrl.startsWith("safari-web-extension:") ? "safari-web-extension" : promiseRuntime ? "moz-extension" : "chrome-extension"}://trace-test/${resource}`,
      connect({ name }) {
        hostLifecycle.push(name);
        if (name === "trace-first-tap-popup-v1" && firstTapConnect) return firstTapConnect();
        if (name === "trace-first-tap-popup-v1") {
          return {
            postMessage(message) { firstTap.commands.push(message.command); firstTap.tabIds.push(message.tabId); firstTap.messages.push(message); },
            onMessage: { addListener(fn) { firstTap.listeners.push(fn); } },
            onDisconnect: { addListener(fn) { popupDisconnects.push(fn); } },
          };
        }
        return { onDisconnect: { addListener(fn) { popupDisconnects.push(fn); } } };
      },
      getManifest: () => ({
        host_permissions: (archiveAccess || []).flatMap(item => item.origins),
        ...(keepACopy ? { optional_permissions: keepACopyOptional } : {}),
      }),
      ...(platformOs ? {
        getPlatformInfo(callback) {
          if (promiseRuntime) return Promise.resolve({ os: platformOs });
          callback?.({ os: platformOs });
        },
      } : {}),
      sendMessage(message, callback) {
        messages.push(message);
        let response;
        if (message.type === "TRACE_ARCHIVE_HOST_ACCESS_GET" || message.type === "TRACE_ARCHIVE_HOST_ACCESS_REFRESH") {
          response = { ok: true, access: (archiveAccess || []).map(item => ({ ...item,
            granted: item.origins.every(origin => grantedOrigins.includes(origin)),
          })) };
        }
        if (message.type === "TRACE_POPUP_PAGE_RELAY") {
          tabMessages.push({ tabId: message.tabId, message: message.command });
          response = tabResponse?.(message.command) ?? defaultTabResponse;
        }
        if (message.type === "TRACE_POPUP_OPEN") {
          response = { ok: true };
        }
        if (message.type === "TRACE_POPUP_GET_STATE") {
          response = popupState;
        }
        if (message.type === "KEEP_A_COPY_VIEW") {
          response = keepACopy;
        }
        if (message.type === "KEEP_A_COPY_PREVIEW") {
          response = keepACopyPreview;
        }
        if (message.type === "KEEP_A_COPY_PAUSE" || message.type === "KEEP_A_COPY_RESUME") {
          keepACopy.held = message.type === "KEEP_A_COPY_PAUSE";
          response = { ok: true };
        }
        if (message.type === "TRACE_IMPORT_TRIGGER" || message.type === "TRACE_IMPORT_OPEN_TABS") {
          response = importResponse;
        }
        if (message.type === "TRACE_SESSION_GET_SNAPSHOT") {
          response = Array.isArray(sessionSnapshotResponses)
            ? sessionSnapshotResponses.shift()
            : { ok: true, snapshot: sessionSnapshot };
          if (response && response.held === true) {
            if (promiseRuntime) return new Promise((resolve) => heldSnapshotReplies.push(resolve));
            heldSnapshotReplies.push(callback);
            return;
          }
        }
        if (message.type === "TRACE_SESSION_ACTION") {
          response = sessionActionResponse ?? { ok: true, snapshot: sessionSnapshot, action: { kind: "ignored" } };
          if (response.held === true) {
            if (promiseRuntime) return new Promise((resolve) => heldActionReplies.push(resolve));
            heldActionReplies.push(callback);
            return;
          }
        }
        if (message.type === "TRACE_EARNED_PERMISSION_RECONCILE") {
          reconcileRequests.push(message);
          const completeGrant = grantedOrigins.length === 5;
          response = registrationReconcileResult ?? {
            ok: completeGrant,
            completeGrant,
            registered: completeGrant,
            changed: completeGrant,
            ...(completeGrant ? { grantAt: Date.now() } : { error: "permission_incomplete" }),
          };
        }
        if (promiseRuntime) return Promise.resolve(response);
        callback?.(response);
      },
    },
    storage: {
      local: {
        get(keys, callback) {
          const out = {};
          const list = Array.isArray(keys)
            ? keys
            : typeof keys === "string"
              ? [keys]
              : keys && typeof keys === "object"
                ? Object.keys(keys)
                : [];
          for (const key of list) {
            if (Object.prototype.hasOwnProperty.call(store, key)) {
              out[key] = store[key];
            }
          }
          if (promiseRuntime) return Promise.resolve(out);
          callback?.(out);
        },
        set(obj, callback) {
          if (typeof storageWritesFail === "function" ? storageWritesFail(obj || {}) : storageWritesFail) {
            if (promiseRuntime) return Promise.reject(new Error("storage unavailable"));
            ext.runtime.lastError = { message: "storage unavailable" };
            callback?.();
            ext.runtime.lastError = null;
            return;
          }
          Object.assign(store, obj || {});
          if (promiseRuntime) return Promise.resolve();
          callback?.();
        },
        remove(keys, callback) {
          for (const key of Array.isArray(keys) ? keys : [keys]) delete store[key];
          if (promiseRuntime) return Promise.resolve();
          callback?.();
        },
      },
      onChanged: {
        addListener(fn) {
          storageChangeListeners.push(fn);
        },
      },
    },
    tabs: {
      create(properties, callback) {
        createdTabs.push(properties.url);
        if (promiseRuntime) return Promise.resolve({ id: 99 });
        callback?.({ id: 99 });
      },
      update(tabId, properties, callback) {
        updatedTabs.push({ tabId, url: properties.url });
        if (promiseRuntime) return Promise.resolve({ id: tabId });
        callback?.({ id: tabId });
      },
      query(_query, callback) {
        if (promiseRuntime) return Promise.resolve([activeTab]);
        callback?.([activeTab]);
      },
      sendMessage(tabId, message, callback) {
        if (directTabUnavailable) throw new Error("Safari direct route unavailable");
        tabMessages.push({ tabId, message });
        const response = tabResponse?.(message) ?? defaultTabResponse;
        if (promiseRuntime) return Promise.resolve(response);
        callback?.(response);
      },
      reload(tabId, callback) {
        reloads.push(tabId);
        if (promiseRuntime) return Promise.resolve();
        callback?.();
      },
    },
    permissions: {
      onAdded: { addListener(fn) { permissionListeners.added.push(fn); } },
      onRemoved: { addListener(fn) { permissionListeners.removed.push(fn); } },
      getAll(callback) {
        const response = { origins: [...grantedOrigins], permissions: [] };
        if (promiseRuntime) return Promise.resolve(response);
        callback?.(response);
      },
      contains(request, callback) {
        const response =
          typeof permissionContainsResult === "boolean"
            ? permissionContainsResult
            : (request?.origins || []).every((origin) =>
                grantedOrigins.includes(origin),
              ) && (request?.permissions || []).every((permission) => grantedPermissions.includes(permission));
        if (promiseRuntime) return Promise.resolve(response);
        callback?.(response);
      },
      request(request, callback) {
        permissionRequests.push(request);
        hostLifecycle.push("request");
        if (deferredHostRequest) {
          return new Promise(resolve => { finishHostRequest = result => { callback?.(result); resolve(result); }; });
        }
        if (permissionRequestError) {
          if (promiseRuntime) return Promise.reject(new Error(permissionRequestError));
          ext.runtime.lastError = { message: permissionRequestError };
          callback?.(undefined);
          ext.runtime.lastError = null;
          return;
        }
        if (permissionRequestResult) {
          grantedOrigins.splice(0, grantedOrigins.length, ...new Set([...(archiveAccess ? grantedOrigins : []), ...(request.origins || [])]));
          grantedPermissions.push(...(request.permissions || []));
        }
        if (promiseRuntime) return Promise.resolve(permissionRequestResult);
        callback?.(permissionRequestResult);
      },
    },
    scripting: {
      executeScript(injection, callback) {
        injections.push(injection);
        if (promiseRuntime) return Promise.resolve([]);
        callback?.([]);
      },
      getRegisteredContentScripts(callback) {
        const response = [...currentRegisteredContentScripts];
        if (promiseRuntime) return Promise.resolve(response);
        callback?.(response);
      },
      unregisterContentScripts(filter, callback) {
        const ids = new Set(filter?.ids || []);
        currentRegisteredContentScripts = currentRegisteredContentScripts.filter(
          (registration) => !ids.has(registration.id),
        );
        if (promiseRuntime) return Promise.resolve();
        callback?.();
      },
      registerContentScripts(registrations, callback) {
        registrationRequests.push(registrations);
        currentRegisteredContentScripts.push(...registrations);
        if (promiseRuntime) return Promise.resolve();
        callback?.();
      },
    },
  };

  const context = {
    console,
    URL: window.URL,
    chrome: promiseRuntime ? undefined : ext,
    browser: promiseRuntime ? ext : undefined,
    document: window.document,
    window,
    self: window,
    navigator: { userAgent, maxTouchPoints },
    globalThis: null,
    setTimeout(fn, ms) {
      timerSequence += 1;
      timeouts.push({ id: timerSequence, fn, ms, at: clock + (Number(ms) || 0) });
      return timerSequence;
    },
    clearTimeout(id) {
      const index = timeouts.findIndex((timer) => timer.id === id);
      if (index >= 0) timeouts.splice(index, 1);
    },
    TRACE_SESSION_MODE: sessionMode,
  };
  if (traceWebOrigin !== undefined) {
    context.TRACE_EXTENSION_WEB_ORIGIN = traceWebOrigin;
  }
  if (keepACopy) {
    context.TRACE_KEEP_A_COPY = true;
    context.TRACE_KEEP_A_COPY_DOWNLOADS = true;
  }
  if (earnedPermissionOnboarding) {
    context.TRACE_IOS_EARNED_PERMISSION_ONBOARDING = {
      ...(earnedPermissionOnboarding === true ? {} : earnedPermissionOnboarding),
      version: 3,
      origins: [
        "https://*.archiveofourown.org/*",
        "https://*.archiveofourown.gay/*",
        "https://archive.transformativeworks.org/*",
        "https://www.fanfiction.net/*",
        "https://m.fanfiction.net/*",
      ],
      registrations: [
        {
          id: "trace-archive-automation-v1",
          matches: ["https://*.archiveofourown.org/*"],
          js: ["collector.js"],
          persistAcrossSessions: true,
        },
        {
          id: "trace-ao3-saved-filters-v1",
          matches: ["https://*.archiveofourown.org/*"],
          js: ["ao3-saved-filters.js"],
          persistAcrossSessions: true,
        },
      ],
    };
  }
  context.globalThis = context;
  window.close = () => {
    hostLifecycle.push("close");
    closeCalled = true;
  };

  vm.createContext(context);
  if (archiveAccess) vm.runInContext(fs.readFileSync(path.join(path.dirname(POPUP_JS_PATH), "archive-access-client.js"), "utf8"), context);
  vm.runInContext(js, context);

  return {
    window,
    evaluate: (source) => vm.runInContext(source, context),
    document: window.document,
    store,
    messages,
    tabMessages,
    createdTabs,
    updatedTabs,
    injections,
    permissionRequests,
    hostLifecycle,
    firstTap,
    disconnectPopup: () => popupDisconnects.at(-1)(),
    emitPermissionChange(kind) { for (const fn of permissionListeners[kind]) fn({ origins: [] }); },
    answerSnapshot: (reply) => heldSnapshotReplies.shift()?.(reply),
    answerAction: (reply) => heldActionReplies.shift()?.(reply),
    finishHostRequest: result => finishHostRequest(result),
    registrationRequests,
    reconcileRequests,
    reloads,
    get closeCalled() {
      return closeCalled;
    },
    runTimeouts() {
      if (timeouts.length === 0) return;
      this.advance(Math.max(...timeouts.map((timer) => timer.at)) - clock);
    },
    advance(ms) {
      const end = clock + ms;
      for (;;) {
        const next = timeouts.filter((timer) => timer.at <= end).sort((a, b) => a.at - b.at || a.id - b.id)[0];
        if (!next) break;
        runTimer(next);
      }
      clock = end;
    },
    pendingTimers: () => timeouts.map((timer) => timer.at - clock).sort((a, b) => a - b),
    emitStorageChange(changes, area = "local") {
      if (area === "local") {
        for (const [key, change] of Object.entries(changes || {})) {
          if (change && Object.prototype.hasOwnProperty.call(change, "newValue")) {
            if (change.newValue === undefined) {
              delete store[key];
            } else {
              store[key] = change.newValue;
            }
          }
        }
      }
      for (const fn of storageChangeListeners) fn(changes, area);
    },
  };
}

for (const promiseRuntime of [false, true]) {
  const mode = promiseRuntime ? "promise" : "callback";
  test(`new setup steps key wins and the old one goes (${mode})`, async () => {
    const old = Array.from({ length: 40 }, (_, index) => ({ event: `old_${index}`, at: 1_000 + index }));
    const h = createPopupHarness({
      sessionMode: "kernel",
      promiseRuntime,
      earnedPermissionOnboarding: true,
      storageState: {
        traceEarnedPermissionFunnelV1: old,
        traceSetupStepsV1: [{ event: "kept", at: 2_000 }],
      },
    });
    for (let attempt = 0; attempt < 8; attempt += 1) await flush();

    assert.equal(Object.hasOwn(h.store, "traceEarnedPermissionFunnelV1"), false);
    const steps = JSON.parse(JSON.stringify(h.store.traceSetupStepsV1));
    assert.equal(steps[0].event, "kept");
    assert.ok(steps.some((step) => step.event === "popup_opened"));
    assert.equal(steps.some((step) => step.event.startsWith("old_")), false, JSON.stringify(steps));
  });

  test(`old setup steps move over when there is no new key (${mode})`, async () => {
    const old = Array.from({ length: 40 }, (_, index) => ({ event: `old_${index}`, at: 1_000 + index }));
    const h = createPopupHarness({
      sessionMode: "kernel",
      promiseRuntime,
      earnedPermissionOnboarding: true,
      storageState: { traceEarnedPermissionFunnelV1: [...old, { event: 7 }, null] },
    });
    for (let attempt = 0; attempt < 8; attempt += 1) await flush();

    assert.equal(Object.hasOwn(h.store, "traceEarnedPermissionFunnelV1"), false);
    const steps = JSON.parse(JSON.stringify(h.store.traceSetupStepsV1));
    assert.equal(steps.length, 32);
    const opened = steps.findIndex((step) => step.event === "popup_opened");
    assert.ok(opened > 0, JSON.stringify(steps));
    assert.deepEqual(steps.slice(0, opened), old.slice(-opened));
    assert.ok(steps.every((step) => typeof step.event === "string" && typeof step.at === "number"));
  });
}

test("two steps recorded together are both kept", async () => {
  const h = createPopupHarness({ sessionMode: "kernel", promiseRuntime: true, earnedPermissionOnboarding: true });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
  h.evaluate('recordEarnedEvent("first_step"); recordEarnedEvent("second_step");');
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();

  const events = JSON.parse(JSON.stringify(h.store.traceSetupStepsV1)).map((step) => step.event);
  assert.deepEqual(events.slice(-2), ["first_step", "second_step"]);
});

test("setup steps stay under the cap without an old key", async () => {
  const existing = Array.from({ length: 32 }, (_, index) => ({ event: `step_${index}`, at: 1_000 + index }));
  const h = createPopupHarness({
    sessionMode: "kernel",
    promiseRuntime: true,
    earnedPermissionOnboarding: true,
    storageState: { traceSetupStepsV1: existing },
  });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();

  const steps = JSON.parse(JSON.stringify(h.store.traceSetupStepsV1));
  assert.equal(steps.length, 32);
  assert.ok(steps.some((step) => step.event === "popup_opened"));
  assert.equal(Object.hasOwn(h.store, "traceEarnedPermissionFunnelV1"), false);
});

for (const promiseRuntime of [false, true]) {
  test(`onboarding finds the story but saves nothing (${promiseRuntime ? "promise" : "callback"})`, async () => {
    const h = createPopupHarness({
      sessionMode: "kernel",
      promiseRuntime,
      earnedPermissionOnboarding: true,
      sessionSnapshot: {
        state: "connected",
        accountId: "account-a",
        canExecuteAuthenticated: true,
        reason: "none",
      },
    });
    for (let attempt = 0; attempt < 8; attempt += 1) await flush();

    assert.equal(h.document.body.dataset.traceEarnedPermission, "true");
    assert.equal(h.document.getElementById("popup-earned-story").dataset.state, "pass");
    assert.equal(h.document.getElementById("popup-earned-access").dataset.state, "waiting");
    assert.equal(h.document.getElementById("popup-earned-save").dataset.state, "waiting");
    assert.equal(h.document.getElementById("popup-earned-kicker").hidden, true);
    assert.equal(
      h.document.getElementById("popup-earned-heading").textContent,
      "Let Trace save stories automatically",
    );
    assert.equal(
      h.document.getElementById("popup-earned-lead").textContent,
      "Tap Allow below, then Always Allow. Safari needs your permission before Trace can save as you read.",
    );
    assert.equal(shownText(h.document.getElementById("popup-earned-rule")), null);
    assert.equal(h.document.getElementById("popup-earned-lead").nextElementSibling.id, "popup-earned-prompt");
    assert.equal(
      h.document.getElementById("popup-earned-primary").textContent,
      "Allow AO3 and FanFiction.net",
    );
    assert.equal(h.document.getElementById("popup-earned-help").hidden, true);
    assert.ok(
      h.document.getElementById("popup-earned-primary").compareDocumentPosition(
        h.document.getElementById("popup-earned-ledger"),
      ) & h.window.Node.DOCUMENT_POSITION_FOLLOWING,
    );
    assert.equal(h.permissionRequests.length, 0);
    assert.equal(h.reconcileRequests.length, 0);
    assert.equal(h.injections.length, 0);
    assert.equal(
      h.tabMessages.some(
        ({ message }) => message.type === "TRACE_POPUP_QUICK_ADD",
      ),
      false,
    );
    assert.equal(h.document.body.textContent.includes("archiveofourown.org/works/99800123"), false);
  });
}

test("permission button asks for the sites and reloads", async () => {
  const h = createPopupHarness({
    sessionMode: "kernel",
    promiseRuntime: true,
    earnedPermissionOnboarding: true,
    sessionSnapshot: {
      state: "connected",
      accountId: "account-a",
      canExecuteAuthenticated: true,
      reason: "none",
    },
  });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();

  h.document.getElementById("popup-earned-primary").dispatchEvent(
    new h.window.MouseEvent("click", { bubbles: true, cancelable: true }),
  );
  for (let attempt = 0; attempt < 10; attempt += 1) await flush();

  assert.equal(h.permissionRequests.length, 1);
  assert.equal(h.permissionRequests[0].origins.length, 5);
  assert.equal(h.reconcileRequests.length, 1);
  assert.equal(h.registrationRequests.length, 0);
  assert.deepEqual(h.reloads, [7]);
  assert.equal(
    h.document.getElementById("popup-earned-heading").textContent,
    "Saving this story…",
  );
  assert.equal(h.document.getElementById("popup-earned-primary").textContent, "Keep reading");
  assert.equal(h.document.getElementById("popup-earned-primary").disabled, false);
  assert.equal(
    h.tabMessages.some(
      ({ message }) => message.type === "TRACE_POPUP_QUICK_ADD",
    ),
    false,
  );
});

test("denied permission offers retry and Settings without saving", async () => {
  const h = createPopupHarness({
    sessionMode: "kernel",
    promiseRuntime: true,
    earnedPermissionOnboarding: true,
    permissionRequestResult: false,
    sessionSnapshot: {
      state: "connected",
      accountId: "account-a",
      canExecuteAuthenticated: true,
      reason: "none",
    },
  });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();

  h.document.getElementById("popup-earned-primary").dispatchEvent(
    new h.window.MouseEvent("click", { bubbles: true, cancelable: true }),
  );
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();

  assert.equal(h.registrationRequests.length, 0);
  assert.equal(h.reloads.length, 0);
  assert.equal(
    h.document.getElementById("popup-earned-heading").textContent,
    "Trace saves when you ask",
  );
  assert.equal(h.document.getElementById("popup-earned-help").hidden, true);
  assert.equal(
    h.document.getElementById("popup-earned-lead").textContent,
    "To save another story, open Trace from the Page Menu on it and tap Save this story.",
  );
  assert.equal(h.document.getElementById("popup-earned-primary").textContent, "Keep reading");
  assert.equal(h.document.getElementById("popup-earned-secondary").textContent, "Try again");
  assert.equal(h.permissionRequests.length, 1);
  assert.equal(h.reconcileRequests.length, 0);
});

test("failed permission request shows no access and saves nothing", async () => {
  const h = createPopupHarness({
    sessionMode: "kernel",
    promiseRuntime: true,
    earnedPermissionOnboarding: true,
    permissionRequestError: "Safari request unavailable",
  });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();

  h.document.getElementById("popup-earned-primary").dispatchEvent(
    new h.window.MouseEvent("click", { bubbles: true, cancelable: true }),
  );
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();

  assert.equal(h.document.getElementById("popup-earned-access").dataset.state, "fail");
  assert.equal(
    h.document.getElementById("popup-earned-heading").textContent,
    "Trace saves when you ask",
  );
  assert.equal(h.registrationRequests.length, 0);
  assert.equal(h.reconcileRequests.length, 0);
  assert.equal(h.reloads.length, 0);
  assert.equal(h.tabMessages.length, 0);
});

test("unsupported page offers a way out instead of a retry loop", async () => {
  for (const url of [
    "https://www.google.com/",
    "https://archiveofourown.org/users/login",
    "https://www.fanfiction.net/login.php",
  ]) {
    const h = createPopupHarness({
      sessionMode: "kernel",
      promiseRuntime: true,
      earnedPermissionOnboarding: true,
      activeTab: { id: 7, url },
    });
    for (let attempt = 0; attempt < 8; attempt += 1) await flush();

    assert.equal(h.document.getElementById("popup-earned-heading").textContent,
      "Open a story to finish", url);
    assert.equal(h.document.getElementById("popup-earned-primary").textContent,
      "Close", url);
    h.document.getElementById("popup-earned-primary").click();
    assert.equal(h.closeCalled, true, url);
    assert.equal(h.permissionRequests.length, 0, url);
  }
});

test("site page can grant all five story sites before a story", async () => {
  const pages = [
    "https://archiveofourown.org/",
    "https://archiveofourown.org/works",
    "https://archiveofourown.org/works/search",
    "https://archiveofourown.org/tags/Some%20Tag/works",
    "https://www.fanfiction.net/",
    "https://www.fanfiction.net/search/?keywords=story",
  ];
  for (const url of pages) {
    const h = createPopupHarness({
      sessionMode: "kernel",
      promiseRuntime: true,
      earnedPermissionOnboarding: true,
      activeTab: { id: 7, url },
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X)",
    });
    for (let attempt = 0; attempt < 8; attempt += 1) await flush();
    assert.equal(h.document.getElementById("popup-earned-heading").textContent,
      "Let Trace save stories as you read", url);
    assert.equal(h.document.getElementById("popup-earned-lead").textContent,
      "This page isn’t a story. Allow AO3 and FanFiction.net, then open any story and Trace saves it.", url);
    assert.equal(h.document.getElementById("popup-earned-primary").textContent,
      "Allow AO3 and FanFiction.net", url);
    assert.equal(h.document.getElementById("popup-earned-secondary").textContent, "Not now", url);
    assert.equal(h.permissionRequests.length, 0, url);

    h.document.getElementById("popup-earned-primary").click();
    for (let attempt = 0; attempt < 10; attempt += 1) await flush();
    assert.equal(h.permissionRequests.length, 1, url);
    assert.equal(h.permissionRequests[0].origins.length, 5, url);
    assert.equal(h.reconcileRequests.length, 1, url);
    assert.equal(h.document.getElementById("popup-earned-kicker").textContent,
      "AO3 and FanFiction.net allowed", url);
    assert.equal(h.document.getElementById("popup-earned-heading").textContent,
      "Open a story to save it", url);
    assert.equal(h.document.getElementById("popup-earned-lead").textContent,
      "Trace saves any story you open on AO3 or FanFiction.net.", url);
    assert.doesNotMatch(h.document.getElementById("popup-earned-permission").textContent,
      /Tap a title/, url);
    assert.equal(h.document.getElementById("popup-earned-record").hidden, true, url);
    assert.equal(h.document.getElementById("popup-earned-save").dataset.state, "waiting", url);
    assert.equal(h.document.getElementById("popup-earned-primary").hidden, true, url);
    assert.equal(h.store.traceEarnedPermissionOnboardingV1.completedAt > 0, true, url);
    assert.deepEqual(h.reloads, [], url);
    assert.equal(h.store.traceSavedNoteFirstStoryShownV1, undefined, url);
  }
});

test("full Safari grant on a site page goes to the first story", async () => {
  const h = createPopupHarness({
    sessionMode: "kernel",
    promiseRuntime: true,
    earnedPermissionOnboarding: true,
    activeTab: { id: 7, url: "https://m.fanfiction.net/" },
    grantedOrigins: [
      "https://*.archiveofourown.org/*",
      "https://*.archiveofourown.gay/*",
      "https://archive.transformativeworks.org/*",
      "https://www.fanfiction.net/*",
      "https://m.fanfiction.net/*",
    ],
  });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
  assert.equal(h.document.getElementById("popup-earned-heading").textContent,
    "Open a story to save it");
  assert.equal(h.store.traceEarnedPermissionOnboardingV1.completedAt > 0, true);
  assert.equal(h.permissionRequests.length, 0);
  assert.deepEqual(h.reloads, []);
});

test("later popup on a listing still points to the first story", async () => {
  const h = createPopupHarness({
    grantedOrigins: [...FULL_EARNED_ORIGINS],
    sessionMode: "kernel",
    promiseRuntime: true,
    earnedPermissionOnboarding: true,
    activeTab: { id: 7, url: "https://archiveofourown.org/works" },
    storageState: { traceEarnedPermissionOnboardingV1: { completedAt: Date.now() - 5_000 } },
    sessionSnapshot: { state: "connected", accountId: "account-a", canExecuteAuthenticated: true, reason: "none" },
    popupState: {
      ok: true,
      authState: { state: "connected" },
      firstSaveSeen: false,
      activeTab: { kind: "supported_archive", site: "ao3", canImport: true },
      activeWork: null,
    },
  });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
  assert.equal(h.document.getElementById("popup-earned-heading").textContent,
    "Open a story to save it");
  assert.equal(h.document.getElementById("popup-earned-lead").textContent,
    "Trace saves any story you open on AO3 or FanFiction.net.");
  assert.equal(h.document.getElementById("popup-earned-record").hidden, true);
  assert.equal(h.document.getElementById("popup-earned-primary").hidden, true);
  assert.equal(h.permissionRequests.length, 0);
});

for (const [page, url, returnTo] of [
  ["listing", "https://archiveofourown.org/works", "any story"],
  ["story", "https://archiveofourown.org/works/99800123", "this story"],
]) {
  test(`unlinked ${page} setup says where to return after linking`, async () => {
    const h = createPopupHarness({
      sessionMode: "kernel",
      promiseRuntime: true,
      earnedPermissionOnboarding: true,
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
      activeTab: { id: 7, url },
      popupState: { ok: true, authState: { state: "signed_out" } },
      sessionSnapshot: { state: "signed_out", accountId: null, canExecuteAuthenticated: false, reason: "credential_absent" },
    });
    for (let attempt = 0; attempt < 8; attempt += 1) await flush();
    h.document.getElementById("popup-earned-primary").click();
    for (let attempt = 0; attempt < 8; attempt += 1) await flush();
    h.emitStorageChange({
      traceArchiveReadiness: { newValue: { lastArchiveSeenAt: Date.now() + 1_000 } },
    });
    for (let attempt = 0; attempt < 8; attempt += 1) await flush();

    assert.equal(h.document.getElementById("popup-earned-heading").textContent,
      "Finish setup in the Trace app");
    assert.match(h.document.getElementById("popup-earned-lead").textContent,
      new RegExp(`then come back to ${returnTo}`, "i"));
  });
}

test("previously declined access asks again instead of manual mode", async () => {
  const h = createPopupHarness({
    sessionMode: "kernel",
    promiseRuntime: true,
    earnedPermissionOnboarding: true,
    storageState: {
      traceEarnedPermissionOnboardingV1: {
        firstSaveAt: Date.now() - 5_000,
        grantAt: null,
        registrationVersion: null,
        promptResult: "declined",
      },
    },
    sessionSnapshot: {
      state: "connected",
      accountId: "account-a",
      canExecuteAuthenticated: true,
      reason: "none",
    },
  });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();

  assert.equal(
    h.tabMessages.filter(
      ({ message }) => message.type === "TRACE_POPUP_QUICK_ADD",
    ).length,
    0,
  );
  assert.equal(
    h.document.getElementById("popup-earned-heading").textContent,
    "Let Trace save stories automatically",
  );
  assert.equal(h.document.getElementById("popup-earned-save").dataset.state, "waiting");
});

for (const promiseRuntime of [false, true]) {
  test(`clean session is untouched until permission (${promiseRuntime ? "promise" : "callback"})`, async () => {
    const h = createPopupHarness({
      sessionMode: "kernel",
      promiseRuntime,
      earnedPermissionOnboarding: true,
    });
    for (let attempt = 0; attempt < 8; attempt += 1) await flush();

    assert.equal(
      h.messages.some(({ type }) => type === "TRACE_SESSION_GET_SNAPSHOT"),
      false,
    );
    assert.deepEqual(JSON.parse(JSON.stringify(h.injections)), []);
    assert.equal(h.tabMessages.length, 0);
    assert.equal(h.document.getElementById("popup-earned-story").dataset.state, "pass");
    assert.equal(h.document.getElementById("popup-earned-access").dataset.state, "waiting");
    assert.equal(h.document.getElementById("popup-earned-save").dataset.state, "waiting");
    assert.equal(
      h.document.getElementById("popup-earned-heading").textContent,
      "Let Trace save stories automatically",
    );
  });
}

test("nothing is sent to the tab before permission when signed out", async () => {
  const h = createPopupHarness({
    sessionMode: "kernel",
    promiseRuntime: true,
    earnedPermissionOnboarding: true,
    defaultTabResponse: { ok: false, error: "not_authenticated" },
  });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();

  assert.equal(h.document.getElementById("popup-earned-story").dataset.state, "pass");
  assert.equal(h.document.getElementById("popup-earned-access").dataset.state, "waiting");
  assert.equal(h.document.getElementById("popup-earned-save").dataset.state, "waiting");
  assert.equal(
    h.document.getElementById("popup-earned-heading").textContent,
    "Let Trace save stories automatically",
  );
  assert.equal(
    h.document.getElementById("popup-earned-primary").textContent,
    "Allow AO3 and FanFiction.net",
  );
  assert.equal(h.tabMessages.length, 0);
});

test("automatic saving is confirmed by a run after the grant", async () => {
  const grantAt = Date.now() - 5_000;
  const origins = [
    "https://*.archiveofourown.org/*",
    "https://*.archiveofourown.gay/*",
    "https://archive.transformativeworks.org/*",
    "https://www.fanfiction.net/*",
    "https://m.fanfiction.net/*",
  ];
  const h = createPopupHarness({
    sessionMode: "kernel",
    promiseRuntime: true,
    earnedPermissionOnboarding: true,
    grantedOrigins: [...origins],
    registeredContentScripts: [
      { id: "trace-archive-automation-v1" },
      { id: "trace-ao3-saved-filters-v1" },
    ],
    storageState: {
      traceEarnedPermissionOnboardingV1: {
        firstSaveAt: grantAt - 1_000,
        grantAt,
        registrationVersion: 3,
        promptResult: "granted",
      },
      traceArchiveReadiness: { lastArchiveSeenAt: grantAt + 1_000 },
    },
    sessionSnapshot: {
      state: "connected",
      accountId: "account-a",
      canExecuteAuthenticated: true,
      reason: "none",
    },
  });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();

  assert.equal(h.document.body.dataset.traceEarnedPermission, undefined);
  assert.equal(h.document.getElementById("popup-earned-permission").hidden, true);
  assert.equal(h.document.getElementById("popup-status").textContent, "Trace is on");
  assert.equal(h.store.traceEarnedPermissionOnboardingV1.completedAt > grantAt, true);
});

test("onboarding accepts complete legacy grants", async () => {
  const grantAt = Date.now() - 5_000;
  const h = createPopupHarness({
    sessionMode: "kernel",
    promiseRuntime: true,
    earnedPermissionOnboarding: true,
    sessionSnapshot: {
      state: "connected",
      accountId: "account-a",
      canExecuteAuthenticated: true,
      reason: "none",
    },
    grantedOrigins: ["https://archiveofourown.org/*"],
    permissionContainsResult: true,
    registeredContentScripts: [
      { id: "trace-archive-automation-v1" },
      { id: "trace-ao3-saved-filters-v1" },
    ],
    storageState: {
      traceEarnedPermissionOnboardingV1: {
        grantAt,
        registrationVersion: 3,
        promptResult: "granted",
      },
      traceArchiveReadiness: { lastArchiveSeenAt: grantAt + 1_000 },
    },
  });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();

  assert.equal(h.document.body.dataset.traceEarnedPermission, undefined);
  assert.equal(h.document.getElementById("popup-earned-permission").hidden, true);
  assert.equal(h.document.getElementById("popup-status").textContent, "Trace is on");
  assert.equal(h.permissionRequests.length, 0);
});

test("full access goes on without a tap and waits for the story", async () => {
  const grantAt = Date.now() - 5_000;
  const origins = [
    "https://*.archiveofourown.org/*",
    "https://*.archiveofourown.gay/*",
    "https://archive.transformativeworks.org/*",
    "https://www.fanfiction.net/*",
    "https://m.fanfiction.net/*",
  ];
  const h = createPopupHarness({
    sessionMode: "kernel",
    promiseRuntime: true,
    earnedPermissionOnboarding: true,
    sessionSnapshot: {
      state: "connected",
      accountId: "account-a",
      canExecuteAuthenticated: true,
      reason: "none",
    },
    grantedOrigins: [...origins],
    registeredContentScripts: [
      { id: "trace-archive-automation-v1" },
      { id: "trace-ao3-saved-filters-v1" },
    ],
    storageState: {
      traceEarnedPermissionOnboardingV1: {
        firstSaveAt: grantAt - 1_000,
        grantAt,
        registrationVersion: 3,
        promptResult: "granted",
      },
      traceArchiveReadiness: { lastArchiveSeenAt: grantAt - 1_000 },
    },
  });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();

  assert.equal(h.reloads.length, 1);
  assert.equal(
    h.document.getElementById("popup-earned-heading").textContent,
    "Saving this story…",
  );
  assert.equal(
    h.document.getElementById("popup-earned-primary").textContent,
    "Keep reading",
  );

  h.emitStorageChange({
    traceArchiveReadiness: {
      newValue: { lastArchiveSeenAt: grantAt + 1_000 },
    },
  });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();

  assert.equal(h.document.body.dataset.traceEarnedPermission, "true");
  assert.equal(h.document.getElementById("popup-earned-permission").hidden, false);
  assert.notEqual(
    h.document.getElementById("popup-earned-kicker").textContent,
    "Saved to your Trace Library",
  );
  assert.equal(h.reloads.length, 1, "a heartbeat must not trigger another reload");
});

test("confirmed first story hides the page note", async () => {
  const grantAt = Date.now() - 5_000;
  const origins = [
    "https://*.archiveofourown.org/*",
    "https://*.archiveofourown.gay/*",
    "https://archive.transformativeworks.org/*",
    "https://www.fanfiction.net/*",
    "https://m.fanfiction.net/*",
  ];
  const h = createPopupHarness({
    sessionMode: "kernel",
    promiseRuntime: true,
    earnedPermissionOnboarding: true,
    sessionSnapshot: { state: "connected", accountId: "account-a", canExecuteAuthenticated: true, reason: "none" },
    grantedOrigins: [...origins],
    registeredContentScripts: [{ id: "trace-archive-automation-v1" }, { id: "trace-ao3-saved-filters-v1" }],
    storageState: {
      traceEarnedPermissionOnboardingV1: { grantAt, registrationVersion: 3, promptResult: "granted" },
      traceArchiveReadiness: { lastArchiveSeenAt: grantAt - 1_000 },
    },
    popupState: {
      ok: true,
      authState: { state: "connected", accountId: "account-a", canExecuteAuthenticated: true, reason: "none" },
      activeTab: { kind: "supported_story", site: "ao3", canImport: true },
      activeWork: {
        workKey: "ao3:99800123",
        status: "saved",
        entry: { status: "PLANNING", canonicalReaderStatus: "SAVED" },
        syncVersion: "v1",
      },
      autoTrackEnabled: true,
    },
    tabResponse: namedStory,
  });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
  h.emitStorageChange({ traceArchiveReadiness: { newValue: { lastArchiveSeenAt: grantAt + 1_000 } } });
  for (let attempt = 0; attempt < 12; attempt += 1) await flush();

  assert.match(h.document.getElementById("popup-earned-kicker").textContent, /Library/);
  assert.equal(h.document.getElementById("popup-earned-heading").textContent, "The Long Way Round");
  assert.equal(h.store.traceSavedNoteFirstStoryShownV1, true);
  assert.ok(h.tabMessages.some(({ message }) => message.type === "TRACE_SAVED_NOTE_DISMISS"));
});

test("unavailable first story ends confirmation without a save", async () => {
  const grantAt = Date.now() - 5_000;
  const popupState = {
    ok: true,
    authState: { state: "connected", accountId: "account-a", canExecuteAuthenticated: true, reason: "none" },
    activeTab: { kind: "supported_story", site: "ffn", canImport: true },
    activeWork: null,
    activeStoryUnavailable: false,
    autoTrackEnabled: true,
  };
  const h = createPopupHarness({
    sessionMode: "kernel",
    promiseRuntime: true,
    earnedPermissionOnboarding: true,
    activeTab: { id: 7, url: "https://m.fanfiction.net/s/99200022/1/Story-Not-Found" },
    sessionSnapshot: popupState.authState,
    popupState,
    grantedOrigins: [
      "https://*.archiveofourown.org/*",
      "https://*.archiveofourown.gay/*",
      "https://archive.transformativeworks.org/*",
      "https://www.fanfiction.net/*",
      "https://m.fanfiction.net/*",
    ],
    storageState: {
      traceEarnedPermissionOnboardingV1: { grantAt, registrationVersion: 3, promptResult: "granted" },
      traceArchiveReadiness: { lastArchiveSeenAt: grantAt - 1_000 },
    },
  });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
  h.emitStorageChange({ traceArchiveReadiness: { newValue: { lastArchiveSeenAt: grantAt + 1_000 } } });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
  assert.equal(h.document.getElementById("popup-earned-heading").textContent,
    "Saving this story…");

  popupState.activeStoryUnavailable = true;
  h.runTimeouts();
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
  assert.equal(h.document.getElementById("popup-earned-heading").textContent,
    "This story isn’t available");
  assert.match(h.document.getElementById("popup-earned-lead").textContent,
    /nothing was saved/i);
  assert.equal(h.document.getElementById("popup-earned-primary").textContent, "Close");
  assert.equal(h.document.getElementById("popup-earned-record").hidden, true);
  assert.equal(h.store.traceSavedNoteFirstStoryShownV1, undefined);
  assert.doesNotMatch(h.document.getElementById("popup-earned-heading").textContent,
    /Still confirming|Saved to your Trace Library/);
});

test("returning popup shows an unavailable story instead of saving", async () => {
  const h = createPopupHarness({
    grantedOrigins: [...FULL_EARNED_ORIGINS],
    sessionMode: "kernel",
    promiseRuntime: true,
    earnedPermissionOnboarding: true,
    storageState: { traceEarnedPermissionOnboardingV1: { completedAt: Date.now() - 5_000 } },
    sessionSnapshot: { state: "connected", accountId: "account-a", canExecuteAuthenticated: true, reason: "none" },
    popupState: {
      ok: true,
      authState: { state: "connected" },
      firstSaveSeen: false,
      activeTab: { kind: "supported_story", site: "ffn", canImport: true },
      activeWork: null,
      activeStoryUnavailable: true,
      autoTrackEnabled: true,
    },
  });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
  assert.equal(h.document.getElementById("popup-earned-heading").textContent,
    "This story isn’t available");
  assert.equal(h.document.getElementById("popup-earned-primary").textContent,
    "Close");
});

test("finished onboarding shows normal controls off story pages", async () => {
  const completedAt = Date.now() - 5_000;
  const origins = [
    "https://*.archiveofourown.org/*",
    "https://*.archiveofourown.gay/*",
    "https://archive.transformativeworks.org/*",
    "https://www.fanfiction.net/*",
    "https://m.fanfiction.net/*",
  ];
  const h = createPopupHarness({
    sessionMode: "kernel",
    promiseRuntime: true,
    earnedPermissionOnboarding: true,
    activeTab: { id: 8, url: "https://www.google.com/" },
    grantedOrigins: [...origins],
    storageState: {
      traceEarnedPermissionOnboardingV1: {
        grantAt: completedAt - 5_000,
        registrationVersion: 3,
        promptResult: "granted",
        completedAt,
      },
    },
    sessionSnapshot: {
      state: "connected",
      accountId: "account-a",
      canExecuteAuthenticated: true,
      reason: "none",
    },
    popupState: {
      ok: true,
      authState: {
        state: "connected",
        accountId: "account-a",
        canExecuteAuthenticated: true,
        reason: "none",
      },
      firstSaveSeen: true,
      libraryCount: 12,
      activeTab: { kind: "unsupported" },
      pro: true,
      autoTrackEnabled: true,
      libraryInlayEnabled: true,
      ao3SavedFiltersEnabled: true,
      metadataImproveEnabled: true,
    },
  });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();

  assert.equal(h.document.body.dataset.traceEarnedPermission, undefined);
  assert.equal(h.document.body.dataset.traceReaderView, "true");
  assert.equal(h.document.getElementById("popup-earned-permission").hidden, false);
  assert.equal(
    h.document.getElementById("popup-earned-heading").textContent,
    "Trace works on AO3 and FanFiction.net",
  );
  assert.equal(h.document.getElementById("popup-status").textContent, "Trace is on");
  assert.equal(h.document.getElementById("popup-local-settings").hidden, false);
  const savedFilters = h.document.getElementById("pref-ao3-saved-filters");
  savedFilters.checked = false;
  savedFilters.dispatchEvent(new h.window.Event("change", { bubbles: true }));
  await flush();
  assert.equal(h.store.prefAo3SavedFiltersEnabled, false);
  assert.equal(h.injections.length, 0, "normal popup injects nothing");
});

test("finished onboarding survives a missing Safari grant snapshot", async () => {
  const completedAt = Date.now() - 5_000;
  const h = createPopupHarness({
    sessionMode: "kernel",
    promiseRuntime: true,
    earnedPermissionOnboarding: true,
    activeTab: { id: 8, url: "https://www.google.com/" },
    grantedOrigins: [],
    permissionContainsResult: false,
    storageState: {
      traceEarnedPermissionOnboardingV1: {
        grantAt: completedAt - 5_000,
        registrationVersion: 3,
        promptResult: "granted",
        completedAt,
      },
    },
    sessionSnapshot: {
      state: "connected",
      accountId: "account-a",
      canExecuteAuthenticated: true,
      reason: "none",
    },
  });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();

  assert.equal(h.document.body.dataset.traceEarnedPermission, undefined);
  assert.equal(h.document.getElementById("popup-earned-permission").hidden, true);
  assert.equal(h.document.getElementById("popup-status").textContent, "Trace is on");
  assert.equal(h.permissionRequests.length, 0);
});

test("recent archive visit finishes onboarding with no grant time", async () => {
  const lastArchiveSeenAt = Date.now() - 1_000;
  const h = createPopupHarness({
    sessionMode: "kernel",
    promiseRuntime: true,
    earnedPermissionOnboarding: true,
    activeTab: { id: 8, url: "https://www.google.com/" },
    grantedOrigins: [],
    permissionContainsResult: false,
    storageState: {
      traceEarnedPermissionOnboardingV1: {
        registrationVersion: 3,
        promptResult: "granted",
      },
      traceArchiveReadiness: { lastArchiveSeenAt },
    },
    sessionSnapshot: {
      state: "connected",
      accountId: "account-a",
      canExecuteAuthenticated: true,
      reason: "none",
    },
  });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();

  assert.equal(h.document.body.dataset.traceEarnedPermission, undefined);
  assert.equal(h.document.getElementById("popup-earned-permission").hidden, true);
  assert.equal(h.document.getElementById("popup-status").textContent, "Trace is on");
  assert.equal(h.store.traceEarnedPermissionOnboardingV1.completedAt > lastArchiveSeenAt, true);
  assert.equal(h.permissionRequests.length, 0);
});

test("failed background registration shows Try again after one try", async () => {
  const previousGrantAt = Date.now() - 60_000;
  const origins = [
    "https://*.archiveofourown.org/*",
    "https://*.archiveofourown.gay/*",
    "https://archive.transformativeworks.org/*",
    "https://www.fanfiction.net/*",
    "https://m.fanfiction.net/*",
  ];
  const h = createPopupHarness({
    sessionMode: "kernel",
    promiseRuntime: true,
    earnedPermissionOnboarding: true,
    grantedOrigins: [...origins],
    registeredContentScripts: [
      { id: "trace-archive-automation-v1" },
      { id: "trace-ao3-saved-filters-v1" },
    ],
    registrationReconcileResult: {
      ok: false,
      completeGrant: true,
      registered: false,
      changed: false,
      error: "registration_failed",
    },
    storageState: {
      traceEarnedPermissionOnboardingV1: {
        firstSaveAt: previousGrantAt - 1_000,
        grantAt: previousGrantAt,
        registrationVersion: 2,
        promptResult: "granted",
      },
      traceArchiveReadiness: { lastArchiveSeenAt: previousGrantAt - 1_000 },
    },
  });
  for (let attempt = 0; attempt < 10; attempt += 1) await flush();

  assert.equal(h.reconcileRequests.length, 1);
  assert.equal(h.registrationRequests.length, 0);
  assert.equal(
    h.document.getElementById("popup-earned-primary").textContent,
    "Try again",
  );
  assert.equal(
    h.document.getElementById("popup-earned-heading").textContent,
    "Automatic saving didn’t start",
  );
  assert.equal(
    h.document.getElementById("popup-earned-lead").textContent,
    "Safari said yes, but Trace couldn’t start saving. Try again.",
  );
  assert.equal(h.document.getElementById("popup-earned-kicker").textContent, "AO3 and FanFiction.net allowed");
});

test("opening the popup just reads the session", async () => {
  const h = createPopupHarness({ sessionMode: "kernel" });
  await flush();

  assert.deepEqual(JSON.parse(JSON.stringify(h.messages)), [
    { type: "TRACE_SESSION_GET_SNAPSHOT" },
  ]);
  assert.equal(h.document.getElementById("popup-status").textContent, "Connect Trace");
  assert.equal(h.document.getElementById("popup-cta").textContent, "Connect");
  assert.equal(h.document.getElementById("popup-import").hidden, true);
  const localSettings = h.document.getElementById("popup-local-settings");
  assert.equal(localSettings.hidden, false, "saved filters and hiding by tag need no account");
  assert.equal(h.document.getElementById("popup-preferences").hidden, false);
  assert.equal(h.document.getElementById("popup-preferences").open, false);
  assert.equal(h.window.getComputedStyle(h.document.getElementById("popup-pro-settings")).display, "none");
  assert.equal(h.document.getElementById("popup-preferences-count").textContent, "1 of 2 on");

  h.document.getElementById("popup-cta").dispatchEvent(
    new h.window.MouseEvent("click", { bubbles: true, cancelable: true }),
  );
  assert.deepEqual(JSON.parse(JSON.stringify(h.messages.at(-1))), {
    type: "TRACE_SESSION_ACTION",
    action: "connect",
  });
});

test("popup retries a missing session reply a few times", async () => {
  const h = createPopupHarness({
    sessionMode: "kernel",
    promiseRuntime: true,
    sessionSnapshotResponses: [null, null, null],
  });
  await flush();
  h.runTimeouts();
  await flush();
  h.runTimeouts();
  await flush();

  assert.equal(
    h.messages.filter(({ type }) => type === "TRACE_SESSION_GET_SNAPSHOT").length,
    3,
  );
  assert.equal(
    h.document.getElementById("popup-status").textContent,
    "Trace couldn’t connect",
  );
  assert.equal(h.document.getElementById("popup-cta").textContent, "Try again");
  assert.equal(h.document.getElementById("popup-cta").dataset.emphasis, "primary", "Try again is the page's one main button");
  assert.equal(h.document.body.dataset.tracePopupState, "degraded");
});

for (const promiseRuntime of [false, true]) {
  test(`${promiseRuntime ? "promise" : "callback"} popup follows session states to a save`, async () => {
    const snapshot = (state) => ({ ok: true, snapshot: { state, reason: "none" } });
    const h = createPopupHarness({
      sessionMode: "kernel",
      promiseRuntime,
      earnedPermissionOnboarding: true,
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
      grantedOrigins: [...FULL_EARNED_ORIGINS],
      storageState: { traceEarnedPermissionOnboardingV1: { completedAt: Date.now() - 5_000 } },
      sessionSnapshotResponses: [
        snapshot("initializing"),
        snapshot("connecting"),
        snapshot("verifying"),
        snapshot("connected"),
      ],
      popupState: {
        ok: true,
        authState: { state: "connected" },
        activeTab: { kind: "supported_story", site: "ao3", canImport: true },
        activeWork: {
          status: "saved",
          entry: { status: "PLANNING", canonicalReaderStatus: "SAVED" },
        },
        autoTrackEnabled: true,
      },
    });
    for (let attempt = 0; attempt < 8; attempt += 1) await flush();
    for (const state of ["initializing", "connecting", "verifying", "connected"]) {
      if (state !== "connected") {
        assert.equal(h.document.body.dataset.tracePopupStateCode, "saving-story");
        assert.equal(h.document.getElementById("popup-earned-heading").textContent,
          "Saving this story…");
        assert.notEqual(h.document.getElementById("popup-earned-primary").textContent, "Cancel");
      } else {
        assert.equal(h.document.body.dataset.tracePopupState, "connected_first_run");
      }
      if (state !== "connected") {
        assert.equal(h.messages.some(({ type }) => type === "TRACE_POPUP_GET_STATE"), false);
        h.runTimeouts();
        for (let attempt = 0; attempt < 8; attempt += 1) await flush();
      }
    }
    assert.equal(h.document.getElementById("popup-earned-kicker").hidden, true);
    assert.equal(h.document.body.dataset.tracePopupStateCode, "in-library");
    assert.equal(h.messages.filter(({ type }) => type === "TRACE_POPUP_GET_STATE").length, 1);
    h.runTimeouts();
    await flush();
    assert.equal(h.messages.filter(({ type }) => type === "TRACE_SESSION_GET_SNAPSHOT").length, 4);
  });
}

test("popup limits follow-up checks while connecting", async () => {
  const h = createPopupHarness({
    sessionMode: "kernel",
    promiseRuntime: true,
    sessionSnapshot: { state: "connecting", reason: "none" },
  });
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await flush();
    h.runTimeouts();
  }
  await flush();
  assert.equal(h.messages.filter(({ type }) => type === "TRACE_SESSION_GET_SNAPSHOT").length, 32);
  assert.equal(h.document.body.dataset.tracePopupState, "connecting");
  assert.equal(h.messages.some(({ type }) => type === "TRACE_POPUP_GET_STATE"), false);
});

test("session popup uses the promise API on Firefox and Safari", async () => {
  const h = createPopupHarness({ sessionMode: "kernel", promiseRuntime: true });
  await flush();

  assert.equal(h.document.getElementById("popup-status").textContent, "Connect Trace");
  h.document.getElementById("popup-cta").dispatchEvent(
    new h.window.MouseEvent("click", { bubbles: true, cancelable: true }),
  );
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(h.messages.at(-1))), {
    type: "TRACE_SESSION_ACTION",
    action: "connect",
  });
  assert.equal(h.document.getElementById("popup-cta").hasAttribute("aria-disabled"), false);
});

for (const promiseRuntime of [false, true]) {
  const runtimeLabel = promiseRuntime ? "promise" : "callback";
  for (const fixture of [
    { state: "initializing", primary: null, secondary: null },
    { state: "signed_out", primary: "connect", secondary: null },
    { state: "connecting", primary: "cancel", secondary: null },
    { state: "verifying", primary: "cancel", secondary: null },
    { state: "connected", primary: null, secondary: "disconnect" },
    { state: "degraded", primary: "retry", secondary: "disconnect" },
    { state: "reconnect_required", primary: "reconnect", secondary: "disconnect" },
  ]) {
    test(`${runtimeLabel} popup shows the ${fixture.state} session buttons`, async () => {
      const h = createPopupHarness({
        sessionMode: "kernel",
        promiseRuntime,
        sessionSnapshot: {
          state: fixture.state,
          accountId: fixture.state === "connected" ? "account-a" : null,
          canExecuteAuthenticated: fixture.state === "connected",
          reason: fixture.state === "degraded" ? "verification_unavailable" : "none",
        },
      });
      await flush();
      const primary = h.document.getElementById("popup-cta");
      const secondary = h.document.getElementById("popup-session-secondary");

      assert.equal(primary.hidden, fixture.primary == null);
      assert.equal(primary.dataset.sessionAction || null, fixture.primary);
      assert.equal(secondary.hidden, fixture.secondary == null);
      assert.equal(secondary.dataset.sessionAction || null, fixture.secondary);

      if (fixture.primary) {
        primary.dispatchEvent(
          new h.window.MouseEvent("click", { bubbles: true, cancelable: true }),
        );
        await flush();
        const actionMessage = h.messages
          .filter((message) => message.type === "TRACE_SESSION_ACTION")
          .at(-1);
        assert.deepEqual(JSON.parse(JSON.stringify(actionMessage)), {
          type: "TRACE_SESSION_ACTION",
          action: fixture.primary,
        });
      }
      if (fixture.secondary) {
        secondary.dispatchEvent(
          new h.window.MouseEvent("click", { bubbles: true, cancelable: true }),
        );
        await flush();
        const actionMessage = h.messages
          .filter((message) => message.type === "TRACE_SESSION_ACTION")
          .at(-1);
        assert.deepEqual(JSON.parse(JSON.stringify(actionMessage)), {
          type: "TRACE_SESSION_ACTION",
          action: fixture.secondary,
        });
      }
    });
  }
}

const KEEP_A_COPY_CONNECTED = {
  sessionMode: "kernel",
  sessionSnapshot: { state: "connected", accountId: "must-not-render", canExecuteAuthenticated: true, reason: "none" },
  popupState: {
    ok: true,
    authState: { state: "connected", reason: "none", canExecuteAuthenticated: true },
    firstSaveSeen: true,
    libraryCount: 8,
    activeTab: { kind: "unsupported" },
    pro: true,
    autoTrackEnabled: true,
    libraryInlayEnabled: true,
    ao3SavedFiltersEnabled: true,
    metadataImproveEnabled: true,
    keepACopy: true,
  },
};

async function turnOnKeepACopy(h) {
  const input = h.document.getElementById("pref-keep-a-copy");
  input.checked = true;
  input.dispatchEvent(new h.window.Event("change"));
  await flush();
  return input;
}

test("Keep a Copy switch needs its build flag and starts off", async () => {
  const without = createPopupHarness(KEEP_A_COPY_CONNECTED);
  await flush();
  assert.equal(without.document.getElementById("popup-keep-a-copy-row").hidden, true);
  assert.equal(without.document.getElementById("popup-preferences-count").textContent, "4 of 6 on");

  const h = createPopupHarness({
    ...KEEP_A_COPY_CONNECTED,
    keepACopy: { kept: 4, updatesOff: 1, withCopy: 3, waiting: 1, stopped: null, lastCopyAt: new Date().setHours(14, 2, 0, 0) },
  });
  await flush();
  const row = h.document.getElementById("popup-keep-a-copy-row");
  const input = h.document.getElementById("pref-keep-a-copy");
  assert.equal(row.hidden, false);
  assert.equal(row.querySelector("strong").textContent, "Keep a Copy");
  assert.equal(input.checked, false);
  assert.equal(h.document.getElementById("popup-keep-a-copy-detail").textContent, "Keep AO3’s EPUB of your Library stories, in Downloads › Trace");
  assert.equal(h.document.getElementById("popup-preferences-count").textContent, "4 of 7 on");
  assert.equal(h.messages.some((message) => message.type === "KEEP_A_COPY_VIEW"), false);
  assert.equal(h.permissionRequests.length, 0, "opening the popup asks for nothing");

  await turnOnKeepACopy(h);
  assert.deepEqual(JSON.parse(JSON.stringify(h.permissionRequests)), [{ permissions: ["downloads", "downloads.ui", "offscreen"] }]);
  assert.equal(h.store.prefKeepACopyEnabled, true);
  assert.equal(h.store.keepACopyWantedAt, null);
  assert.equal(h.document.getElementById("popup-keep-a-copy-detail").textContent, "3 of 4 stories · last copy 14:02");
  assert.equal(h.document.getElementById("popup-preferences-count").textContent, "5 of 7 on");
});

test("Keep a Copy asks Firefox only for downloads", async () => {
  const h = createPopupHarness({
    ...KEEP_A_COPY_CONNECTED,
    promiseRuntime: true,
    popupUrl: "moz-extension://trace-test/popup.html",
    keepACopyOptional: ["downloads"],
    keepACopy: { kept: 0, withCopy: 0, lastCopyAt: null, stopped: null },
  });
  await flush();
  await turnOnKeepACopy(h);
  assert.deepEqual(JSON.parse(JSON.stringify(h.permissionRequests)), [{ permissions: ["downloads"] }]);
  assert.equal(h.store.prefKeepACopyEnabled, true);
});

test("Keep a Copy stays off when the browser's question is declined", async () => {
  for (const options of [{ permissionRequestResult: false }, { permissionRequestError: "user gesture required" }]) {
    const h = createPopupHarness({
      ...KEEP_A_COPY_CONNECTED,
      ...options,
      keepACopy: { kept: 4, withCopy: 0, lastCopyAt: null, stopped: null },
    });
    await flush();
    const input = await turnOnKeepACopy(h);
    assert.equal(h.permissionRequests.length, 1);
    assert.equal(input.checked, false);
    assert.notEqual(h.store.prefKeepACopyEnabled, true);
    assert.equal(h.store.keepACopyWantedAt, null);
    assert.equal(h.document.getElementById("popup-keep-a-copy-detail").textContent,
      "Keep a Copy needs your browser’s permission to save downloads. Turn it on again to allow it.");
    assert.equal(h.document.getElementById("popup-preferences-count").textContent, "4 of 7 on");
  }
});

test("Keep a Copy remembers the wish while the browser asks", async () => {
  const h = createPopupHarness({
    ...KEEP_A_COPY_CONNECTED,
    deferredHostRequest: true,
    keepACopy: { kept: 4, withCopy: 0, lastCopyAt: null, stopped: null },
  });
  await flush();
  await turnOnKeepACopy(h);
  assert.equal(h.permissionRequests.length, 1);
  assert.equal(typeof h.store.keepACopyWantedAt, "number", "the background can finish if the popup closes");
  assert.notEqual(h.store.prefKeepACopyEnabled, true);
});

test("Keep a Copy says why it stayed off when the browser closed the popup to ask", async () => {
  const declined = createPopupHarness({
    ...KEEP_A_COPY_CONNECTED,
    storageState: { keepACopyWantedAt: 5 },
    keepACopy: { kept: 4, withCopy: 0, lastCopyAt: null, stopped: null },
  });
  await flush();
  await flush();
  assert.equal(declined.document.getElementById("popup-keep-a-copy-detail").textContent,
    "Keep a Copy needs your browser’s permission to save downloads. Turn it on again to allow it.");
  assert.equal(declined.store.keepACopyWantedAt, 5, "an Allow that still comes counts");

  const allowed = createPopupHarness({
    ...KEEP_A_COPY_CONNECTED,
    storageState: { keepACopyWantedAt: 5 },
    grantedPermissions: ["downloads", "downloads.ui", "offscreen"],
    keepACopy: { kept: 4, withCopy: 0, lastCopyAt: null, stopped: null },
  });
  await flush();
  await flush();
  assert.equal(allowed.document.getElementById("popup-keep-a-copy-detail").textContent, "Keep AO3’s EPUB of your Library stories, in Downloads › Trace");
  assert.equal(allowed.store.keepACopyWantedAt, 5, "the background turns it on");

  const stillAsking = createPopupHarness({
    ...KEEP_A_COPY_CONNECTED,
    storageState: { keepACopyWantedAt: Date.now() - 10_000 },
    keepACopy: { kept: 4, withCopy: 0, lastCopyAt: null, stopped: null },
  });
  await flush();
  await flush();
  assert.equal(stillAsking.document.getElementById("popup-keep-a-copy-detail").textContent, "Keep AO3’s EPUB of your Library stories, in Downloads › Trace");
  assert.equal(typeof stillAsking.store.keepACopyWantedAt, "number", "the browser may still be asking");
});

test("Keep a Copy turned off clears the switch and the wish", async () => {
  const h = createPopupHarness({
    ...KEEP_A_COPY_CONNECTED,
    storageState: { prefKeepACopyEnabled: true, keepACopyWantedAt: 5 },
    keepACopy: { kept: 4, withCopy: 4, lastCopyAt: null, stopped: null },
  });
  await flush();
  const input = h.document.getElementById("pref-keep-a-copy");
  assert.equal(input.checked, true);
  input.checked = false;
  input.dispatchEvent(new h.window.Event("change"));
  await flush();
  assert.equal(h.store.prefKeepACopyEnabled, false);
  assert.equal(h.store.keepACopyWantedAt, null);
  assert.equal(h.permissionRequests.length, 0);
});

test("Keep a Copy says how many stories and how long before it is turned on", async () => {
  for (const [preview, line] of [
    [{ stories: 1, estimateMs: 45_000 }, "Keep AO3’s EPUB of your 1 AO3 story, in Downloads › Trace. Copying it the first time takes a few minutes."],
    [{ stories: 240, estimateMs: 240 * 45_000 }, "Keep AO3’s EPUB of your 240 AO3 stories, in Downloads › Trace. Copying them the first time takes about 3 hours."],
    [{ stories: 40, estimateMs: 40 * 45_000 }, "Keep AO3’s EPUB of your 40 AO3 stories, in Downloads › Trace. Copying them the first time takes about 30 minutes."],
    [{ stories: 0, estimateMs: 0 }, "Keep AO3’s EPUB of your Library stories, in Downloads › Trace"],
  ]) {
    const h = createPopupHarness({ ...KEEP_A_COPY_CONNECTED, keepACopy: { kept: 0, withCopy: 0, stopped: null }, keepACopyPreview: preview });
    await flush();
    assert.equal(h.document.getElementById("popup-keep-a-copy-detail").textContent, line);
  }
});

test("Keep a Copy first copy shows time left and can be paused", async () => {
  const view = { kept: 240, withCopy: 40, lastCopyAt: null, stopped: null, held: false, first: { left: 200, estimateMs: 200 * 45_000 } };
  const h = createPopupHarness({ ...KEEP_A_COPY_CONNECTED, storageState: { prefKeepACopyEnabled: true }, keepACopy: view });
  await flush();
  const detail = h.document.getElementById("popup-keep-a-copy-detail");
  const actions = h.document.getElementById("popup-keep-a-copy-actions");
  const pause = h.document.getElementById("popup-keep-a-copy-pause");
  assert.equal(detail.textContent, "40 of 240 stories · about 3 hours left");
  assert.equal(actions.hidden, false);
  assert.equal(pause.textContent, "Pause");

  pause.click();
  await flush();
  assert.equal(h.messages.at(-2).type, "KEEP_A_COPY_PAUSE");
  assert.equal(detail.textContent, "Paused · 40 of 240 stories");
  assert.equal(pause.textContent, "Resume");

  pause.click();
  await flush();
  assert.equal(h.messages.some((message) => message.type === "KEEP_A_COPY_RESUME"), true);
  assert.equal(pause.textContent, "Pause");

  view.first = null;
  view.withCopy = 240;
  const done = createPopupHarness({ ...KEEP_A_COPY_CONNECTED, storageState: { prefKeepACopyEnabled: true }, keepACopy: view });
  await flush();
  assert.equal(done.document.getElementById("popup-keep-a-copy-actions").hidden, true, "nothing to pause once the first copy is done");

  view.swap = { left: 12, estimateMs: null };
  const swapping = createPopupHarness({ ...KEEP_A_COPY_CONNECTED, storageState: { prefKeepACopyEnabled: true }, keepACopy: view });
  await flush();
  assert.equal(swapping.document.getElementById("popup-keep-a-copy-actions").hidden, false, "a swap can be paused");
});

test("Keep a Copy is hidden until the server turns it on, and on Firefox for Android", async () => {
  const view = { kept: 4, withCopy: 0, lastCopyAt: null, stopped: null };
  const serverOff = createPopupHarness({
    ...KEEP_A_COPY_CONNECTED,
    popupState: { ...KEEP_A_COPY_CONNECTED.popupState, keepACopy: false },
    keepACopy: view,
  });
  await flush();
  assert.equal(serverOff.document.getElementById("popup-keep-a-copy-row").hidden, true);
  assert.equal(serverOff.document.getElementById("popup-preferences-count").textContent, "4 of 6 on");

  const android = createPopupHarness({ ...KEEP_A_COPY_CONNECTED, platformOs: "android", keepACopy: view });
  await flush();
  assert.equal(android.document.getElementById("popup-keep-a-copy-row").hidden, true);

  const mac = createPopupHarness({ ...KEEP_A_COPY_CONNECTED, platformOs: "mac", keepACopy: view });
  await flush();
  assert.equal(mac.document.getElementById("popup-keep-a-copy-row").hidden, false);
});

test("Keep a Copy line shows the count or AO3 status", async () => {
  const until = new Date().setHours(14, 5, 0, 0);
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  yesterday.setHours(21, 40, 0, 0);
  for (const [view, line] of [
    [{ kept: 340, withCopy: 312, lastCopyAt: yesterday.getTime(), stopped: null }, "312 of 340 stories · last copy yesterday, 21:40"],
    [{ kept: 1880, withCopy: 0, lastCopyAt: null, stopped: null }, "0 of 1,880 stories"],
    [{ kept: 0, withCopy: 0, lastCopyAt: null, stopped: null }, "Keep AO3’s EPUB of your Library stories, in Downloads › Trace"],
    [{ kept: 340, withCopy: 312, lastCopyAt: until, stopped: { code: "slow_down", until } }, "Paused by AO3 until 14:05"],
    [{ kept: 340, withCopy: 312, lastCopyAt: until, stopped: { code: "slow_down", until, unavailable: true } }, "Waiting for AO3 · 312 of 340"],
    [{ kept: 340, withCopy: 312, lastCopyAt: until, stopped: { code: "unreadable", until } }, "Several stories in a row couldn’t be copied. Copying starts again at 14:05."],
    [{ kept: 340, withCopy: 312, lastCopyAt: until, stopped: { code: "format_off", until, fromAO3: true } }, "AO3 isn’t offering EPUB downloads right now"],
    [{ kept: 340, withCopy: 312, lastCopyAt: until, stopped: null, htmlInstead: true }, "Saving HTML copies while AO3 isn’t offering EPUB · 312 of 340"],
    [{ kept: 340, withCopy: 340, lastCopyAt: until, stopped: null, swap: { left: 1204, estimateMs: null } }, "AO3 is offering EPUB again · swapping 1,204 HTML copies"],
    [{ kept: 340, withCopy: 340, lastCopyAt: until, stopped: null, swap: { left: 1, estimateMs: null } }, "AO3 is offering EPUB again · swapping 1 HTML copy"],
    [{ kept: 340, withCopy: 340, lastCopyAt: until, stopped: null, held: true, swap: { left: 3, estimateMs: null } }, "Paused · 340 of 340 stories"],
  ]) {
    const h = createPopupHarness({ ...KEEP_A_COPY_CONNECTED, keepACopy: view });
    await flush();
    await turnOnKeepACopy(h);
    assert.equal(h.document.getElementById("popup-keep-a-copy-detail").textContent, line);
  }
});

test("connected popup shows summary, preferences and import", async () => {
  const h = createPopupHarness({
    sessionMode: "kernel",
    sessionSnapshot: {
      state: "connected",
      accountId: "must-not-render",
      canExecuteAuthenticated: true,
      reason: "none",
    },
    popupState: {
      ok: true,
      authState: {
        state: "connected",
        reason: "none",
        canExecuteAuthenticated: true,
      },
      firstSaveSeen: true,
      libraryCount: 8,
      activeTab: { kind: "supported_story", site: "ffn", canImport: true },
      pro: true,
      autoTrackEnabled: false,
      libraryInlayEnabled: true,
      ao3SavedFiltersEnabled: false,
      metadataImproveEnabled: true,
    },
  });
  await flush();

  assert.equal(h.document.getElementById("popup-local-settings").hidden, false);
  assert.equal(h.document.getElementById("popup-pro-settings").hidden, false);
  const preferences = h.document.getElementById("popup-preferences");
  assert.equal(preferences.hidden, false);
  assert.equal(preferences.open, false);
  assert.equal(
    h.document.getElementById("popup-preferences-count").textContent,
    "2 of 6 on",
  );
  assert.equal(h.document.getElementById("pref-auto-track").checked, false);
  assert.equal(h.document.getElementById("pref-library-inlay").checked, true);
  assert.equal(h.document.getElementById("pref-ao3-saved-filters").checked, false);
  assert.equal(h.document.getElementById("popup-import").hidden, false);
  assert.equal(h.document.getElementById("popup-import").textContent, "Import this story");
  assert.ok(
    h.document.getElementById("popup-import").compareDocumentPosition(preferences) &
      h.window.Node.DOCUMENT_POSITION_FOLLOWING,
  );
  h.document.getElementById("popup-import").click();
  assert.deepEqual(JSON.parse(JSON.stringify(h.messages.at(-1))), {
    type: "TRACE_IMPORT_TRIGGER",
  });
  assert.equal(
    h.messages.some((message) => message.type === "TRACE_POPUP_GET_STATE"),
    true,
  );
});

test("iOS credential recovery points to the app", async () => {
  const h = createPopupHarness({
    sessionMode: "kernel",
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
    sessionSnapshot: {
      state: "reconnect_required",
      accountId: null,
      canExecuteAuthenticated: false,
      reason: "credential_rejected",
    },
  });
  await flush();

  assert.match(h.document.getElementById("popup-lead").textContent, /Trace app/i);
  assert.match(h.document.getElementById("popup-lead").textContent, /doesn’t connect/i);
  const helper = h.document.getElementById("popup-session-help");
  assert.equal(helper.hidden, false);
  assert.equal(helper.tagName, "BUTTON");
  assert.equal(helper.textContent, "Open Trace app");
  assert.equal(
    helper.getAttribute("data-external-url"),
    "traceauth://open?destination=extension-connect",
  );
});

test("iOS enabled but unlinked points to the Trace app", async () => {
  const h = createPopupHarness({
    grantedOrigins: [...FULL_EARNED_ORIGINS],
    sessionMode: "kernel",
    earnedPermissionOnboarding: true,
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
    storageState: { traceEarnedPermissionOnboardingV1: { completedAt: Date.now() - 5000 } },
    sessionSnapshot: {
      state: "signed_out",
      accountId: null,
      canExecuteAuthenticated: false,
      reason: "credential_absent",
    },
  });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();

  assert.equal(h.document.body.dataset.traceReaderView, "link");
  assert.equal(h.document.getElementById("popup-earned-permission").hidden, false);
  assert.equal(
    h.document.getElementById("popup-earned-heading").textContent,
    "Finish setup in the Trace app",
  );
  assert.equal(h.document.getElementById("popup-earned-primary").textContent, "Open Trace");
  assert.equal(h.document.getElementById("popup-earned-primary").dataset.earnedAction, "open_connect");
  assert.equal(h.document.getElementById("popup-import").hidden, true);
});

function iosNotLinkedHarness(options = {}) {
  return createPopupHarness({
    grantedOrigins: [...FULL_EARNED_ORIGINS],
    sessionMode: "kernel",
    earnedPermissionOnboarding: true,
    promiseRuntime: true,
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
    storageState: { traceEarnedPermissionOnboardingV1: { completedAt: Date.now() - 5000 } },
    sessionSnapshot: {
      state: "signed_out",
      accountId: null,
      canExecuteAuthenticated: false,
      reason: "credential_absent",
    },
    ...options,
  });
}

test("iOS Open Trace uses the reader's current tab", async () => {
  const h = iosNotLinkedHarness();
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
  const primary = h.document.getElementById("popup-earned-primary");
  assert.equal(primary.dataset.earnedAction, "open_connect");
  primary.click();
  for (let attempt = 0; attempt < 4; attempt += 1) await flush();
  assert.deepEqual(h.createdTabs, [], "a new tab would be left blank once the app comes forward");
  assert.deepEqual(h.updatedTabs, [{ tabId: 7, url: "traceauth://open?destination=extension-connect" }]);
});

test("iOS Open Trace without a tab opens no new tab", async () => {
  const h = iosNotLinkedHarness({ activeTab: null });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
  h.document.getElementById("popup-earned-primary").click();
  for (let attempt = 0; attempt < 4; attempt += 1) await flush();
  assert.deepEqual(h.createdTabs, []);
  assert.deepEqual(h.updatedTabs, []);
});

for (const reason of [
  "credential_absent",
  "credential_rejected",
  "account_unavailable",
  "invalid_account_response",
  "storage_write_failed",
  "malformed_envelope",
  "identity_conflict",
]) {
  test(`never-connected reader is not told to reconnect (${reason})`, async () => {
    const h = createPopupHarness({
      sessionMode: "kernel",
      sessionSnapshot: {
        state: "reconnect_required",
        canExecuteAuthenticated: false,
        reason,
        neverConnected: true,
      },
    });
    await flush();

    const primary = h.document.getElementById("popup-cta");
    assert.equal(primary.textContent, "Connect");
    assert.equal(primary.dataset.sessionAction, "reconnect");
    if (reason !== "identity_conflict") {
      assert.equal(h.document.getElementById("popup-status").textContent, "Connect Trace");
    }
    assert.match(h.document.getElementById("popup-lead").textContent, /Connect/);
    assert.doesNotMatch(h.document.querySelector(".popup-shell, main, body").textContent, /reconnect/i);
  });
}

test("previously connected reader is asked to reconnect", async () => {
  const h = createPopupHarness({
    sessionMode: "kernel",
    sessionSnapshot: {
      state: "reconnect_required",
      canExecuteAuthenticated: false,
      reason: "credential_rejected",
    },
  });
  await flush();

  assert.equal(h.document.getElementById("popup-status").textContent, "Reconnect Trace");
  assert.equal(h.document.getElementById("popup-cta").textContent, "Reconnect");
  assert.match(h.document.getElementById("popup-lead").textContent, /then press Reconnect\./);
});

for (const promiseRuntime of [false, true]) {
  test(`Connect with no web sign-in opens Trace (${promiseRuntime ? "promise" : "callback"})`, async () => {
    const h = createPopupHarness({
      sessionMode: "kernel",
      promiseRuntime,
      sessionActionResponse: {
        ok: true,
        snapshot: { state: "signed_out", accountId: null, canExecuteAuthenticated: false, reason: "credential_absent" },
        action: { kind: "unavailable" },
      },
    });
    await flush();
    assert.deepEqual(h.createdTabs, [], "nothing opens before the press");
    h.document.getElementById("popup-cta").dispatchEvent(
      new h.window.MouseEvent("click", { bubbles: true, cancelable: true }),
    );
    await flush();
    assert.deepEqual(h.createdTabs, ["https://tracefiction.com/"]);
    assert.match(h.document.getElementById("popup-lead").textContent, /couldn't get your sign-in from the Trace website/);
    assert.equal(h.document.getElementById("popup-cta").textContent, "Connect");
  });
}

test("Connect shows Checking Trace until the answer comes", async () => {
  const h = createPopupHarness({ sessionMode: "kernel", sessionActionResponse: { held: true } });
  await flush();
  const cta = h.document.getElementById("popup-cta");
  cta.dispatchEvent(new h.window.MouseEvent("click", { bubbles: true, cancelable: true }));
  await flush();
  assert.equal(h.document.getElementById("popup-status").textContent, "Checking Trace…");
  assert.equal(cta.hidden, true, "no Cancel where Connect was clicked");
  h.answerAction({
    ok: true,
    snapshot: { state: "signed_out", accountId: null, canExecuteAuthenticated: false, reason: "credential_absent" },
    action: { kind: "unavailable" },
  });
  await flush();
  assert.equal(h.document.getElementById("popup-status").textContent, "Connect Trace");
  assert.equal(cta.hidden, false);
  assert.equal(cta.hasAttribute("aria-disabled"), false);
  assert.deepEqual(h.createdTabs, ["https://tracefiction.com/"]);
});

test("Connect lets the background open Trace", async () => {
  const h = createPopupHarness({ sessionMode: "kernel", sessionActionResponse: { held: true } });
  await flush();
  h.document.getElementById("popup-cta").dispatchEvent(
    new h.window.MouseEvent("click", { bubbles: true, cancelable: true }),
  );
  await flush();
  h.answerAction({
    ok: true,
    snapshot: { state: "signed_out", accountId: null, canExecuteAuthenticated: false, reason: "credential_absent" },
    action: { kind: "unavailable" },
    traceOpened: true,
  });
  await flush();
  assert.deepEqual(h.createdTabs, [], "the background's Trace tab is the only one");
  assert.match(h.document.getElementById("popup-lead").textContent, /Trace connects and takes you back to your story/);
});

test("Connect re-reads the session when the reply is lost", async () => {
  const h = createPopupHarness({ sessionMode: "kernel", sessionActionResponse: { held: true } });
  await flush();
  const asked = h.messages.filter(({ type }) => type === "TRACE_SESSION_GET_SNAPSHOT").length;
  h.document.getElementById("popup-cta").dispatchEvent(
    new h.window.MouseEvent("click", { bubbles: true, cancelable: true }),
  );
  await flush();
  h.answerAction(undefined);
  await flush();
  assert.equal(h.messages.filter(({ type }) => type === "TRACE_SESSION_GET_SNAPSHOT").length, asked + 1);
  assert.equal(h.document.getElementById("popup-status").textContent, "Connect Trace");
});

test("Connect says so when it can't read the sign-in", async () => {
  const h = createPopupHarness({
    sessionMode: "kernel",
    sessionActionResponse: {
      ok: true,
      snapshot: { state: "signed_out", accountId: null, canExecuteAuthenticated: false, reason: "provider_unavailable" },
      action: { kind: "unavailable" },
    },
  });
  await flush();
  h.document.getElementById("popup-cta").dispatchEvent(
    new h.window.MouseEvent("click", { bubbles: true, cancelable: true }),
  );
  await flush();
  assert.deepEqual(h.createdTabs, []);
  assert.match(h.document.getElementById("popup-lead").textContent, /couldn't read your sign-in/);
});

test("popup after a failed Connect still says why", async () => {
  const h = createPopupHarness({
    sessionMode: "kernel",
    sessionSnapshot: { state: "signed_out", accountId: null, canExecuteAuthenticated: false, reason: "credential_absent" },
  });
  await flush();
  assert.match(h.document.getElementById("popup-lead").textContent, /sign in there if you need to, and Trace connects and takes you back to your story\./);
  assert.deepEqual(h.createdTabs, [], "opening the popup opens nothing");
});

const IPHONE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148";
const CONNECTED_REPLY = { ok: true, snapshot: { state: "connected", accountId: "account-a", canExecuteAuthenticated: true, reason: "none" } };
const UNREADABLE_REPLY = {
  ok: true,
  snapshot: { state: "signed_out", accountId: null, canExecuteAuthenticated: false, reason: "provider_unavailable" },
  action: { kind: "unavailable" },
};
const NO_ACCOUNT_REPLY = {
  ok: true,
  snapshot: { state: "signed_out", accountId: null, canExecuteAuthenticated: false, reason: "credential_absent" },
  action: { kind: "unavailable" },
};
const REFUSED_REPLY = {
  ok: true,
  snapshot: { state: "reconnect_required", accountId: null, canExecuteAuthenticated: false, reason: "credential_rejected" },
  action: { kind: "completed", state: "reconnect_required" },
};
const STILL_READING_REPLY = {
  ok: true,
  snapshot: { state: "connecting", accountId: null, canExecuteAuthenticated: false, reason: "none" },
};
const SLOW_REPLY = { held: true };
const CONNECTED_AUTH = { state: "connected", accountId: "account-a", canExecuteAuthenticated: true, reason: "none" };
const ACCOUNT_CONNECTED = { traceAccountProjectionRevisionV1: { newValue: "account-connected" } };

function iosLinkedPopupHarness(sessionSnapshotResponses, options = {}) {
  return createPopupHarness({
    grantedOrigins: [...FULL_EARNED_ORIGINS],
    sessionMode: "kernel",
    earnedPermissionOnboarding: true,
    userAgent: IPHONE_UA,
    storageState: { traceEarnedPermissionOnboardingV1: { completedAt: Date.now() - 5000 } },
    sessionSnapshotResponses,
    ...options,
  });
}

async function settle(h, rounds = 8) {
  for (let attempt = 0; attempt < rounds; attempt += 1) await flush();
}

async function pass(h, ms) {
  h.advance(ms);
  await settle(h, 12);
}

function snapshotRequests(h) {
  return h.messages.filter(({ type }) => type === "TRACE_SESSION_GET_SNAPSHOT").length;
}

function earnedText(h) {
  return h.document.getElementById("popup-earned-permission").textContent;
}

function earnedHeading(h) {
  return h.document.getElementById("popup-earned-heading").textContent;
}

const CONNECTING = "Connecting to your account…";
const COULD_NOT_CONNECT = "Trace couldn’t connect";
const NO_ACCOUNT = "Finish setup in the Trace app";

async function assertBackOff(h) {
  for (const [wait, requests] of [[999, 1], [1, 2], [1999, 2], [1, 3], [3999, 3]]) {
    await pass(h, wait);
    assert.equal(snapshotRequests(h), requests);
    assert.equal(earnedHeading(h), CONNECTING);
    assert.doesNotMatch(earnedText(h), /Create an account|Finish setup|couldn’t connect/);
  }
  await pass(h, 1);
  assert.equal(snapshotRequests(h), 4);
}

test("iOS unreadable account shows Connecting and then a failure", async () => {
  const h = iosLinkedPopupHarness(Array(8).fill(UNREADABLE_REPLY));
  await settle(h);
  assert.equal(h.document.body.dataset.tracePopupStateCode, "connecting-account");
  assert.equal(h.document.getElementById("popup-earned-pin").hidden, true, "nothing to tap while connecting");
  await assertBackOff(h);

  assert.equal(earnedHeading(h), COULD_NOT_CONNECT);
  assert.equal(h.document.body.dataset.tracePopupStateCode, "account-unreachable");
  assert.doesNotMatch(earnedText(h), /Create an account|Finish setup/);
  const primary = h.document.getElementById("popup-earned-primary");
  assert.equal(primary.textContent, "Open Trace");
  assert.equal(primary.dataset.earnedAction, "open_connect");
  assert.equal(primary.dataset.emphasis, "primary");
  const secondary = h.document.getElementById("popup-earned-secondary");
  assert.equal(secondary.textContent, "Try again");
  assert.equal(secondary.dataset.emphasis, "tertiary");

  await pass(h, 10 * 60_000);
  assert.equal(snapshotRequests(h), 4, "the wait is bounded: nothing keeps asking");
});

test("iOS account wait backs off and is capped", () => {
  const h = createPopupHarness();
  assert.deepEqual([...h.evaluate("APP_ACCOUNT_RETRY_DELAYS_MS")], [1000, 2000, 4000]);
  assert.equal(h.evaluate("APP_ACCOUNT_RECHECK_MS"), 1200);
  assert.equal(h.evaluate("APP_ACCOUNT_WAIT_LIMIT_MS"), 10000);
});

test("iOS account connecting mid-wait opens the reader view", async () => {
  const h = iosLinkedPopupHarness([UNREADABLE_REPLY, UNREADABLE_REPLY, CONNECTED_REPLY]);
  await settle(h);
  assert.equal(earnedHeading(h), CONNECTING);
  await pass(h, 1000);
  await pass(h, 2000);
  assert.equal(snapshotRequests(h), 3);
  assert.doesNotMatch(earnedText(h), /Create an account|Finish setup|couldn’t connect/);
  assert.equal(h.messages.some(({ type }) => type === "TRACE_POPUP_GET_STATE"), true);
  assert.notEqual(h.document.body.dataset.traceReaderView, "link");
});

test("iOS no account shows Create an account and re-reads once", async () => {
  const h = iosLinkedPopupHarness(Array(8).fill(NO_ACCOUNT_REPLY));
  await settle(h);
  assert.equal(snapshotRequests(h), 1);
  assert.equal(h.document.body.dataset.tracePopupStateCode, "finish-setup");
  assert.equal(earnedHeading(h), NO_ACCOUNT);
  assert.match(h.document.getElementById("popup-earned-lead").textContent, /^Create an account or sign in, then come back to this story\./);
  assert.equal(h.document.getElementById("popup-earned-primary").textContent, "Open Trace");
  assert.equal(h.document.getElementById("popup-earned-secondary").hidden, true);

  await pass(h, 1199);
  assert.equal(snapshotRequests(h), 1);
  await pass(h, 1);
  assert.equal(snapshotRequests(h), 2);
  assert.equal(earnedHeading(h), NO_ACCOUNT);
  await pass(h, 10 * 60_000);
  assert.equal(snapshotRequests(h), 2, "a definite answer is not polled");
});

test("iOS new sign-up connects on the second look", async () => {
  const h = iosLinkedPopupHarness([NO_ACCOUNT_REPLY, CONNECTED_REPLY]);
  await settle(h);
  assert.equal(earnedHeading(h), NO_ACCOUNT);
  await pass(h, 1200);
  assert.equal(snapshotRequests(h), 2);
  assert.notEqual(h.document.body.dataset.traceReaderView, "link");
  assert.equal(h.document.body.dataset.tracePopupState, "connected");
  assert.equal(h.messages.some(({ type }) => type === "TRACE_POPUP_GET_STATE"), true);
});

test("iOS refused account is not shown as no account", async () => {
  const h = iosLinkedPopupHarness(Array(8).fill(REFUSED_REPLY));
  await settle(h);
  assert.equal(snapshotRequests(h), 1);
  assert.equal(earnedHeading(h), COULD_NOT_CONNECT);
  assert.doesNotMatch(earnedText(h), /Create an account|Finish setup/);
  assert.equal(h.document.getElementById("popup-earned-primary").dataset.earnedAction, "open_connect");
  await pass(h, 10 * 60_000);
  assert.equal(snapshotRequests(h), 1);
});

test("iOS Try again makes one more attempt", async () => {
  const h = iosLinkedPopupHarness([...Array(6).fill(UNREADABLE_REPLY), CONNECTED_REPLY]);
  await settle(h);
  await pass(h, 7000);
  assert.equal(earnedHeading(h), COULD_NOT_CONNECT);
  assert.equal(snapshotRequests(h), 4);

  h.document.getElementById("popup-earned-secondary").click();
  await settle(h);
  assert.equal(earnedHeading(h), CONNECTING);
  assert.equal(snapshotRequests(h), 5);
  await pass(h, 999);
  assert.equal(snapshotRequests(h), 5, "the second round backs off like the first");
  await pass(h, 1);
  assert.equal(snapshotRequests(h), 6);
  await pass(h, 2000);
  assert.equal(snapshotRequests(h), 7);
  assert.doesNotMatch(earnedText(h), /Create an account/);
  assert.equal(h.document.body.dataset.tracePopupState, "connected");
});

for (const [name, replies, lead, heading] of [
  ["Connecting", [UNREADABLE_REPLY], 0, CONNECTING],
  ["no account", [NO_ACCOUNT_REPLY, NO_ACCOUNT_REPLY], 5000, NO_ACCOUNT],
  ["couldn't connect", Array(4).fill(UNREADABLE_REPLY), 7000, COULD_NOT_CONNECT],
  ["a refused account", [REFUSED_REPLY], 5000, COULD_NOT_CONNECT],
]) {
  test(`iOS popup on ${name} moves on when an account connects`, async () => {
    const h = iosLinkedPopupHarness([...replies, CONNECTED_REPLY]);
    await settle(h);
    await pass(h, lead);
    assert.equal(earnedHeading(h), heading);
    assert.equal(snapshotRequests(h), replies.length);

    h.emitStorageChange(ACCOUNT_CONNECTED);
    await settle(h);
    assert.equal(snapshotRequests(h), replies.length + 1, "asked at once, with no timer run");
    assert.notEqual(h.document.body.dataset.traceReaderView, "link", "the account view has gone");
    assert.equal(h.document.body.dataset.tracePopupState, "connected");
    assert.equal(h.messages.some(({ type }) => type === "TRACE_POPUP_GET_STATE"), true);
  });
}

test("iOS publish with no account leaves a settled view alone", async () => {
  const h = iosLinkedPopupHarness(Array(12).fill(UNREADABLE_REPLY));
  await settle(h);
  await pass(h, 7000);
  assert.equal(earnedHeading(h), COULD_NOT_CONNECT);
  for (let change = 1; change <= 3; change += 1) {
    h.emitStorageChange({ traceAccountProjectionRevisionV1: { newValue: `r${change}` } });
    await settle(h);
    assert.equal(snapshotRequests(h), 4 + change, "one question per published change, no more");
    assert.equal(earnedHeading(h), COULD_NOT_CONNECT);
  }
  await pass(h, 10 * 60_000);
  assert.equal(snapshotRequests(h), 7, "and no timer was started by them");

  const none = iosLinkedPopupHarness([NO_ACCOUNT_REPLY, NO_ACCOUNT_REPLY, UNREADABLE_REPLY]);
  await settle(none);
  await pass(none, 1200);
  none.emitStorageChange(ACCOUNT_CONNECTED);
  await settle(none);
  assert.equal(earnedHeading(none), NO_ACCOUNT, "a failed read does not replace a definite answer");
});

test("desktop-UA iPad keeps general copy and stops after four checks", async () => {
  const h = iosLinkedPopupHarness(Array(12).fill(UNREADABLE_REPLY), {
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15",
  });
  await settle(h);
  const status = () => h.document.getElementById("popup-status").textContent;
  for (const [wait, requests] of [[0, 1], [1000, 2], [2000, 3]]) {
    await pass(h, wait);
    assert.equal(snapshotRequests(h), requests);
    assert.equal(status(), "Checking Trace…");
  }
  await pass(h, 4000);
  assert.equal(snapshotRequests(h), 4);
  assert.equal(status(), "Connect Trace");
  assert.notEqual(h.document.body.dataset.traceReaderView, "link");
  await pass(h, 10 * 60_000);
  assert.equal(snapshotRequests(h), 4);
});

test("iOS no-account publishes don't use up the Connecting wait", async () => {
  const h = iosLinkedPopupHarness(Array(20).fill(UNREADABLE_REPLY));
  await settle(h);
  await pass(h, 500);
  for (let publish = 1; publish <= 5; publish += 1) {
    h.emitStorageChange({ traceAccountProjectionRevisionV1: { newValue: `r${publish}` } });
    await settle(h);
    assert.equal(snapshotRequests(h), 1 + publish, "each publish is one question");
    assert.equal(earnedHeading(h), CONNECTING, "and none of them is a reason to give up");
  }
  await pass(h, 999);
  assert.equal(snapshotRequests(h), 6);
  await pass(h, 1);
  assert.equal(snapshotRequests(h), 7);
  assert.equal(earnedHeading(h), CONNECTING);
  await pass(h, 8500);
  assert.equal(earnedHeading(h), COULD_NOT_CONNECT);
});

test("iOS asks about the account one request at a time", async () => {
  const h = iosLinkedPopupHarness([UNREADABLE_REPLY, SLOW_REPLY, CONNECTED_REPLY]);
  await settle(h);
  await pass(h, 1000);
  assert.equal(snapshotRequests(h), 2);
  for (let publish = 1; publish <= 3; publish += 1) {
    h.emitStorageChange({ traceAccountProjectionRevisionV1: { newValue: `r${publish}` } });
    await settle(h);
  }
  await pass(h, 5000);
  assert.equal(snapshotRequests(h), 2, "the read that is out is waited for");
  h.answerSnapshot(CONNECTED_REPLY);
  await settle(h);
  assert.equal(h.document.body.dataset.tracePopupState, "connected");
});

test("iOS Try again gets a fresh ten seconds", async () => {
  const h = iosLinkedPopupHarness([...Array(4).fill(UNREADABLE_REPLY), UNREADABLE_REPLY, SLOW_REPLY]);
  await settle(h);
  await pass(h, 7000);
  assert.equal(earnedHeading(h), COULD_NOT_CONNECT);

  h.document.getElementById("popup-earned-secondary").click();
  await settle(h);
  assert.equal(earnedHeading(h), CONNECTING);
  await pass(h, 1000);
  assert.equal(snapshotRequests(h), 6);
  await pass(h, 8999);
  assert.equal(earnedHeading(h), CONNECTING);
  await pass(h, 1);
  assert.equal(earnedHeading(h), COULD_NOT_CONNECT, "ten seconds after Try again, not never");
  assert.equal(h.document.getElementById("popup-earned-secondary").textContent, "Try again");
});

test("iOS Connecting gives way to buttons after ten seconds", async () => {
  const h = iosLinkedPopupHarness([UNREADABLE_REPLY, SLOW_REPLY, CONNECTED_REPLY]);
  await settle(h);
  await pass(h, 1000);
  assert.equal(snapshotRequests(h), 2);
  await pass(h, 8999);
  assert.equal(earnedHeading(h), CONNECTING);
  await pass(h, 1);
  assert.equal(earnedHeading(h), COULD_NOT_CONNECT);
  assert.equal(h.document.getElementById("popup-earned-primary").textContent, "Open Trace");
  assert.equal(h.document.getElementById("popup-earned-secondary").textContent, "Try again");
  assert.equal(snapshotRequests(h), 2, "it does not ask again on top of a read still out");

  h.answerSnapshot(UNREADABLE_REPLY);
  await settle(h);
  assert.equal(earnedHeading(h), COULD_NOT_CONNECT);
  await pass(h, 60_000);
  assert.equal(snapshotRequests(h), 2);

  const late = iosLinkedPopupHarness([UNREADABLE_REPLY, SLOW_REPLY]);
  await settle(late);
  await pass(late, 10_000);
  assert.equal(earnedHeading(late), COULD_NOT_CONNECT);
  late.answerSnapshot(CONNECTED_REPLY);
  await settle(late);
  assert.equal(late.document.body.dataset.tracePopupState, "connected");
  assert.notEqual(late.document.body.dataset.traceReaderView, "link");
});

function setupPopupOnStory(options = {}) {
  const grantAt = Date.now() - 5_000;
  const popupState = {
    ok: true,
    authState: { state: "signed_out", accountId: null, canExecuteAuthenticated: false, reason: "none" },
    activeTab: { kind: "supported_story", site: "ao3", canImport: true },
    activeWork: null,
    autoTrackEnabled: true,
  };
  const h = createPopupHarness({
    sessionMode: "kernel",
    promiseRuntime: true,
    earnedPermissionOnboarding: true,
    userAgent: IPHONE_UA,
    grantedOrigins: [...FULL_EARNED_ORIGINS],
    storageState: {
      traceEarnedPermissionOnboardingV1: { grantAt, registrationVersion: 3, promptResult: "granted" },
      traceArchiveReadiness: { lastArchiveSeenAt: grantAt - 1_000 },
    },
    popupState,
    tabResponse: namedStory,
    ...options,
  });
  let runs = 0;
  const pageRan = () => {
    runs += 1;
    h.emitStorageChange({ traceArchiveReadiness: { newValue: { lastArchiveSeenAt: grantAt + runs * 1_000 } } });
  };
  return { h, popupState, pageRan };
}

async function setupPopupWaitingOnAccount(sessionSnapshotResponses, options = {}) {
  const setup = setupPopupOnStory({ sessionSnapshotResponses, ...options });
  await settle(setup.h);
  assert.equal(earnedHeading(setup.h), "Saving this story…");
  setup.pageRan();
  await settle(setup.h, 12);
  return setup;
}

test("setup never asks a signed-in reader to create an account", async () => {
  const { h, popupState } = await setupPopupWaitingOnAccount([UNREADABLE_REPLY, CONNECTED_REPLY]);
  assert.equal(earnedHeading(h), CONNECTING);
  assert.doesNotMatch(earnedText(h), /Create an account|Finish setup/);
  assert.equal(snapshotRequests(h), 1, "the popup asks the background to read the app's account");

  popupState.authState = CONNECTED_AUTH;
  h.emitStorageChange(ACCOUNT_CONNECTED);
  await settle(h, 12);
  assert.equal(snapshotRequests(h), 2);
  assert.equal(earnedHeading(h), "Saving this story…");

  popupState.activeWork = { workKey: "ao3:99800123", status: "saved", entry: { canonicalReaderStatus: "SAVED" }, syncVersion: "v1" };
  h.emitStorageChange({ traceAccountProjectionRevisionV1: { newValue: "r3" } });
  await settle(h, 12);
  assert.equal(h.document.body.dataset.tracePopupStateCode, "story-saved");
  assert.equal(h.document.getElementById("popup-earned-kicker-text").textContent, "Saved to your Library");
  assert.equal(earnedHeading(h), "The Long Way Round");
});

test("setup shows Create an account only with no account", async () => {
  const { h } = await setupPopupWaitingOnAccount([NO_ACCOUNT_REPLY, NO_ACCOUNT_REPLY]);
  assert.equal(h.document.body.dataset.tracePopupStateCode, "finish-setup");
  assert.equal(earnedHeading(h), NO_ACCOUNT);
  assert.match(h.document.getElementById("popup-earned-lead").textContent, /Create an account or sign in/);
});

test("setup carries on with the story once the account appears", async () => {
  const { h, popupState } = await setupPopupWaitingOnAccount([NO_ACCOUNT_REPLY, CONNECTED_REPLY]);
  assert.equal(earnedHeading(h), NO_ACCOUNT);
  popupState.authState = CONNECTED_AUTH;
  await pass(h, 1200);
  assert.equal(snapshotRequests(h), 2);
  assert.equal(earnedHeading(h), "Saving this story…");

  const later = await setupPopupWaitingOnAccount([NO_ACCOUNT_REPLY, NO_ACCOUNT_REPLY, CONNECTED_REPLY]);
  await pass(later.h, 5000);
  assert.equal(earnedHeading(later.h), NO_ACCOUNT);
  later.popupState.authState = CONNECTED_AUTH;
  later.h.emitStorageChange(ACCOUNT_CONNECTED);
  await settle(later.h, 12);
  assert.equal(earnedHeading(later.h), "Saving this story…");
});

test("setup stops with Open Trace if the account never arrives", async () => {
  const { h } = await setupPopupWaitingOnAccount(Array(8).fill(UNREADABLE_REPLY));
  await assertBackOff(h);
  assert.equal(earnedHeading(h), COULD_NOT_CONNECT);
  assert.match(h.document.getElementById("popup-earned-lead").textContent, /^Your Library hasn’t changed\. Open Trace and check you’re signed in, then come back to this story\.$/);
  assert.doesNotMatch(earnedText(h), /Create an account|Finish setup|Still confirming/);
  assert.equal(h.document.getElementById("popup-earned-primary").textContent, "Open Trace");
  await pass(h, 10 * 60_000);
  assert.equal(snapshotRequests(h), 4);
  assert.equal(earnedHeading(h), COULD_NOT_CONNECT);
});

test("setup page reports don't use up the Connecting wait", async () => {
  const { h, pageRan } = await setupPopupWaitingOnAccount(Array(8).fill(UNREADABLE_REPLY));
  assert.equal(earnedHeading(h), CONNECTING);
  const stateReads = () => h.messages.filter(({ type }) => type === "TRACE_POPUP_GET_STATE").length;
  const stateReadsBefore = stateReads();
  for (const wait of [200, 300, 400]) {
    await pass(h, wait);
    pageRan();
    await settle(h, 12);
    assert.equal(snapshotRequests(h), 1, "a page report is not a reason to ask again");
    assert.equal(earnedHeading(h), CONNECTING);
  }
  pageRan();
  await settle(h, 12);
  assert.equal(snapshotRequests(h), 1);
  assert.equal(stateReads(), stateReadsBefore, "nor to start watching the story again under the wait");

  await pass(h, 99);
  assert.equal(snapshotRequests(h), 1);
  await pass(h, 1);
  assert.equal(snapshotRequests(h), 2);
  pageRan();
  await settle(h, 12);
  await pass(h, 1999);
  assert.equal(snapshotRequests(h), 2);
  await pass(h, 1);
  assert.equal(snapshotRequests(h), 3);
  assert.equal(earnedHeading(h), CONNECTING);
  pageRan();
  await settle(h, 12);
  await pass(h, 4000);
  assert.equal(snapshotRequests(h), 4);
  assert.equal(earnedHeading(h), COULD_NOT_CONNECT);
  pageRan();
  await settle(h, 12);
  assert.equal(snapshotRequests(h), 4);
  assert.equal(earnedHeading(h), COULD_NOT_CONNECT, "and a later report does not restart it");
});

test("setup joins other account needs to the running wait", async () => {
  const { h, popupState } = await setupPopupWaitingOnAccount([UNREADABLE_REPLY, UNREADABLE_REPLY, CONNECTED_REPLY]);
  assert.equal(earnedHeading(h), CONNECTING);
  assert.equal(h.evaluate("accountResolutions"), 1);

  await pass(h, 500);
  for (let again = 0; again < 3; again += 1) {
    h.evaluate("resolveAccountForStory({ ok: true, kind: 'story', site: 'AO3' }, () => {})");
  }
  h.evaluate(`waitForAppAccount({ kind: "story" }, { connected() {} }, ${JSON.stringify(UNREADABLE_REPLY)})`);
  await settle(h, 12);
  assert.equal(snapshotRequests(h), 1, "none of them asks");
  assert.equal(h.evaluate("accountResolutions"), 1, "or spends the popup's budget");
  assert.equal(earnedHeading(h), CONNECTING);

  await pass(h, 499);
  assert.equal(snapshotRequests(h), 1);
  await pass(h, 1);
  assert.equal(snapshotRequests(h), 2);
  popupState.authState = CONNECTED_AUTH;
  await pass(h, 2000);
  assert.equal(snapshotRequests(h), 3);
  assert.equal(earnedHeading(h), "Saving this story…", "and it carries on with the story it began for");
});

test("access lapsing during setup wait shows the access prompt", async () => {
  const granted = [...FULL_EARNED_ORIGINS];
  const { h, pageRan } = await setupPopupWaitingOnAccount(
    [UNREADABLE_REPLY, UNREADABLE_REPLY, CONNECTED_REPLY, CONNECTED_REPLY],
    { grantedOrigins: granted },
  );
  assert.equal(earnedHeading(h), CONNECTING);

  granted.splice(0, granted.length);
  pageRan();
  await settle(h, 12);
  assert.equal(h.document.body.dataset.tracePopupStateCode, "ask-on-story");
  assert.equal(earnedHeading(h), "Let Trace save stories automatically");

  for (const wait of [1000, 2000, 4000, 10_000]) await pass(h, wait);
  h.emitStorageChange(ACCOUNT_CONNECTED);
  await settle(h, 12);
  assert.equal(snapshotRequests(h), 1);
  assert.equal(h.document.body.dataset.tracePopupStateCode, "ask-on-story");
  assert.equal(earnedHeading(h), "Let Trace save stories automatically");
  assert.equal(h.document.getElementById("popup-earned-primary").textContent, "Allow AO3 and FanFiction.net");
});

test("setup keeps an account that connects on the first re-ask", async () => {
  const { h, popupState, pageRan } = await setupPopupWaitingOnAccount([UNREADABLE_REPLY, CONNECTED_REPLY]);
  for (let report = 0; report < 3; report += 1) {
    pageRan();
    await settle(h, 12);
  }
  assert.equal(earnedHeading(h), CONNECTING);
  popupState.authState = CONNECTED_AUTH;
  await pass(h, 1000);
  assert.equal(snapshotRequests(h), 2);
  assert.equal(earnedHeading(h), "Saving this story…");
});

test("silent background is not read as no account", async () => {
  const { h } = await setupPopupWaitingOnAccount([]);
  assert.equal(snapshotRequests(h), 1);
  assert.equal(earnedHeading(h), CONNECTING);
  assert.doesNotMatch(earnedText(h), /Create an account|Finish setup/);
  for (const wait of [1000, 2000, 4000]) await pass(h, wait);
  assert.equal(snapshotRequests(h), 4);
  assert.equal(earnedHeading(h), COULD_NOT_CONNECT);
});

test("background still reading the account is asked again", async () => {
  const { h, popupState } = await setupPopupWaitingOnAccount([STILL_READING_REPLY, STILL_READING_REPLY, CONNECTED_REPLY]);
  assert.equal(earnedHeading(h), CONNECTING);
  await pass(h, 1000);
  assert.equal(snapshotRequests(h), 2);
  assert.equal(earnedHeading(h), CONNECTING);
  popupState.authState = CONNECTED_AUTH;
  await pass(h, 2000);
  assert.equal(snapshotRequests(h), 3);
  assert.equal(earnedHeading(h), "Saving this story…");
});

test("no-account reports after connect stop after two rounds", async () => {
  const { h } = await setupPopupWaitingOnAccount(Array(6).fill(CONNECTED_REPLY));
  await settle(h, 24);
  assert.equal(snapshotRequests(h), 2, "it does not go round for ever");
  assert.equal(earnedHeading(h), COULD_NOT_CONNECT);
  await pass(h, 10 * 60_000);
  assert.equal(snapshotRequests(h), 2);
});

test("iOS account failures are not shown as a sign-in problem", async () => {
  const h = createPopupHarness({
    sessionMode: "kernel",
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
    sessionSnapshot: {
      state: "reconnect_required",
      accountId: null,
      canExecuteAuthenticated: false,
      reason: "invalid_account_response",
    },
  });
  await flush();

  assert.match(h.document.getElementById("popup-lead").textContent, /safely verify/i);
  assert.doesNotMatch(h.document.getElementById("popup-lead").textContent, /sign in/i);
  assert.equal(h.document.getElementById("popup-session-help").hidden, true);
});

test("signed-out popup links to Trace sign-in", async () => {
  const h = createPopupHarness({
    storageState: {},
    popupState: {
      pro: false,
      autoTrackEnabled: true,
      libraryInlayEnabled: true,
      metadataImproveEnabled: true,
      activeTab: { kind: "unsupported" },
    },
  });
  await flush();

  assert.equal(
    h.document.getElementById("popup-status").textContent,
    "Connect Trace",
  );
  assert.equal(
    h.document.getElementById("popup-cta").textContent,
    "Open Trace to sign in",
  );
  assert.match(
    h.document.getElementById("popup-lead").textContent,
    /go back to a story on AO3 or FanFiction\.net/i,
  );
  assert.equal(h.document.querySelector(".popup-eyebrow").hidden, true);
  assert.doesNotMatch(h.document.body.textContent, /Extension lens/i);
  assert.equal(h.document.getElementById("popup-import").hidden, true);
  assert.equal(
    h.document.getElementById("popup-pro-settings").classList.contains("hidden"),
    true,
  );
  assert.equal(
    h.document.getElementById("popup-local-settings").classList.contains("hidden"),
    false,
  );
  assert.equal(h.document.getElementById("pref-ao3-saved-filters").checked, true);
});

test("signed-out button uses the configured Trace web address", async () => {
  const h = createPopupHarness({
    traceWebOrigin: "http://localhost:5173",
    storageState: {},
    popupState: {
      pro: false,
      autoTrackEnabled: true,
      libraryInlayEnabled: true,
      metadataImproveEnabled: true,
      activeTab: { kind: "unsupported" },
    },
  });
  await flush();

  assert.equal(
    h.document.getElementById("popup-cta").getAttribute("data-external-url"),
    "http://localhost:5173/",
  );
});

test("popup header is just the Trace word", async () => {
  const cases = [
    { name: "signed out", authState: { state: "signed_out" }, firstSaveSeen: false, expectedHeading: "Connect Trace" },
    { name: "reconnect", authState: { state: "reconnect_required" }, firstSaveSeen: false, expectedHeading: "Sign in again" },
    {
      name: "checking",
      authState: { state: "unknown", message: "Checking your Trace account connection. Retrying shortly." },
      firstSaveSeen: false,
      expectedHeading: "Checking Trace…",
    },
    { name: "upgrade", authState: { state: "upgrade_required" }, firstSaveSeen: false, expectedHeading: "Your Library is full" },
    { name: "connected", authState: { state: "connected" }, firstSaveSeen: true, expectedHeading: "Trace is on" },
  ];

  for (const item of cases) {
    const h = createPopupHarness({
      storageState: { traceAuthState: item.authState },
      popupState: {
        pro: false,
        autoTrackEnabled: true,
        libraryInlayEnabled: true,
        metadataImproveEnabled: true,
        authState: item.authState,
        firstSaveSeen: item.firstSaveSeen,
        libraryCount: item.firstSaveSeen ? 1 : 0,
        activeTab: { kind: "unsupported" },
      },
    });
    await flush();

    assert.equal(h.document.getElementById("popup-connection"), null, item.name);
    assert.equal(h.document.querySelector(".popup-brand img"), null, item.name);
    assert.equal(h.document.querySelector(".popup-brand-name").textContent, "Trace", item.name);
    assert.doesNotMatch(h.document.body.textContent, /\bConnected\b/, item.name);
    assert.equal(h.document.getElementById("popup-status").textContent, item.expectedHeading, item.name);
  }
});

test("connected first run points unsupported tabs to AO3 and FFN", async () => {
  const h = createPopupHarness({
    storageState: {
      traceAuthState: {
        state: "connected",
        message: "Connected",
        helpUrl: "https://tracefiction.com/apps",
      },
    },
    popupState: {
      pro: false,
      autoTrackEnabled: true,
      libraryInlayEnabled: true,
      metadataImproveEnabled: true,
      authState: {
        state: "connected",
        message: "Connected",
        helpUrl: "https://tracefiction.com/apps",
      },
      firstSaveSeen: false,
      libraryCount: 0,
      activeTab: { kind: "unsupported" },
    },
  });
  await flush();

  assert.equal(
    h.document.getElementById("popup-status").textContent,
    "Open AO3 or FanFiction.net",
  );
  assert.match(h.document.getElementById("popup-lead").textContent, /Add to Trace/i);
  assert.equal(h.document.getElementById("popup-import").hidden, true);
  assert.equal(h.document.getElementById("popup-archive-links").hidden, false);
  assert.equal(
    h.document.getElementById("popup-open-ao3").getAttribute("href"),
    "https://archiveofourown.org/works",
  );
  assert.equal(
    h.document.getElementById("popup-open-ffn").getAttribute("href"),
    "https://www.fanfiction.net/",
  );
});

test("first run on a story page leads with import", async () => {
  const connected = {
    state: "connected",
    message: "Connected",
    helpUrl: "https://tracefiction.com/apps",
  };
  const h = createPopupHarness({
    storageState: { traceAuthState: connected },
    popupState: {
      pro: false,
      autoTrackEnabled: true,
      libraryInlayEnabled: true,
      metadataImproveEnabled: true,
      authState: connected,
      firstSaveSeen: false,
      libraryCount: 0,
      activeTab: { kind: "supported_story", site: "ao3", canImport: true },
    },
  });
  await flush();

  assert.equal(h.document.querySelector(".popup-eyebrow").hidden, true);
  assert.equal(
    h.document.getElementById("popup-status").textContent,
    "Save this story",
  );
  assert.match(h.document.getElementById("popup-lead").textContent, /Use Add to Trace/i);
  assert.equal(h.document.getElementById("popup-import").hidden, false);
  assert.equal(h.document.getElementById("popup-import").disabled, false);
  assert.equal(h.document.getElementById("popup-import").textContent, "Import this story");
  assert.equal(h.document.getElementById("popup-cta").textContent, "Open Library");
});

test("popup goes compact after a local first save", async () => {
  const connected = {
    state: "connected",
    message: "Extension connected to your Trace account.",
    helpUrl: "https://tracefiction.com/apps",
  };
  const h = createPopupHarness({
    storageState: { traceAuthState: connected },
    popupState: {
      pro: false,
      autoTrackEnabled: true,
      libraryInlayEnabled: true,
      metadataImproveEnabled: true,
      authState: connected,
      firstSaveSeen: false,
      libraryCount: 0,
      activeTab: { kind: "supported_story", site: "ao3", canImport: true },
    },
  });
  await flush();

  h.emitStorageChange(
    { traceFirstSaveSeen: { oldValue: false, newValue: true } },
    "local",
  );

  assert.equal(h.document.getElementById("popup-status").textContent, "Trace is on");
  assert.equal(h.document.querySelector(".popup-eyebrow").hidden, true);
  assert.doesNotMatch(h.document.body.textContent, /Extension lens/i);
  assert.equal(h.document.getElementById("popup-lead").hidden, true);
  assert.equal(h.document.getElementById("popup-lead").textContent, "");
  assert.equal(h.document.getElementById("popup-import").textContent, "Import this story");
  assert.equal(
    h.document.getElementById("popup-cta").textContent,
    "Open Library",
  );
});

test("popup counts stories in the account as a first save", async () => {
  const next = {
    state: "connected",
    message: "Extension connected to your Trace account.",
    helpUrl: "https://tracefiction.com/apps",
  };
  const h = createPopupHarness({
    storageState: { traceAuthState: next },
    popupState: {
      pro: false,
      autoTrackEnabled: true,
      libraryInlayEnabled: true,
      metadataImproveEnabled: true,
      authState: next,
      firstSaveSeen: false,
      libraryCount: 3,
      activeTab: { kind: "unsupported" },
    },
  });
  await flush();

  assert.equal(h.document.getElementById("popup-status").textContent, "Trace is on");
  assert.equal(h.document.getElementById("popup-lead").hidden, true);
  assert.equal(
    h.document.getElementById("popup-cta").textContent,
    "Open Library",
  );
});

test("signed-out iPhone popup mentions Safari website permission", async () => {
  const h = createPopupHarness({
    storageState: {},
    popupState: {
      pro: false,
      autoTrackEnabled: true,
      libraryInlayEnabled: true,
      metadataImproveEnabled: true,
    },
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
  });
  await flush();

  const lead = h.document.getElementById("popup-lead").textContent;
  assert.match(lead, /sign in/i);
  assert.match(lead, /tracefiction\.com/i);
  assert.match(lead, /turn on Trace in Extensions/i);
  assert.match(lead, /allow it on tracefiction\.com/i);
  assert.match(lead, /AO3/i);
  assert.match(lead, /FanFiction\.net/i);
  assert.match(lead, /Add to Trace or import/i);
  assert.equal(
    h.document.getElementById("popup-cta").textContent,
    "Safari setup help",
  );
  assert.equal(
    h.document.getElementById("popup-cta").getAttribute("data-external-url"),
    "https://tracefiction.com/apps#safari-ios-setup",
  );
});

test("iPhone reconnect guidance links to Safari setup help", async () => {
  const h = createPopupHarness({
    storageState: {
      traceAuthState: {
        state: "reconnect_required",
        message: "Open Trace to sign in again.",
        helpUrl: "https://tracefiction.com/",
      },
    },
    popupState: {
      pro: false,
      autoTrackEnabled: true,
      libraryInlayEnabled: true,
      metadataImproveEnabled: true,
    },
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
  });
  await flush();

  const lead = h.document.getElementById("popup-lead").textContent;
  assert.match(lead, /Open Trace to sign in again/i);
  assert.match(lead, /allow it on tracefiction\.com/i);
  assert.match(lead, /AO3/i);
  assert.match(lead, /FanFiction\.net/i);
  assert.equal(
    h.document.getElementById("popup-cta").textContent,
    "Safari setup help",
  );
  assert.equal(
    h.document.getElementById("popup-cta").getAttribute("data-external-url"),
    "https://tracefiction.com/apps#safari-ios-setup",
  );
});

test("iPhone first run explains site permission before saving", async () => {
  const connected = {
    state: "connected",
    message: "Connected",
    helpUrl: "https://tracefiction.com/apps",
  };
  const h = createPopupHarness({
    storageState: { traceAuthState: connected },
    popupState: {
      pro: false,
      autoTrackEnabled: true,
      libraryInlayEnabled: true,
      metadataImproveEnabled: true,
      authState: connected,
      firstSaveSeen: false,
      libraryCount: 0,
      activeTab: { kind: "unsupported" },
    },
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
  });
  await flush();

  const lead = h.document.getElementById("popup-lead").textContent;
  assert.match(lead, /allow Trace on AO3 and FanFiction\.net/i);
  assert.match(lead, /open a story/i);
  assert.match(lead, /Add to Trace or import/i);
});

test("popup shows reconnect help with an Open Trace button", async () => {
  const h = createPopupHarness({
    storageState: {
      traceAuthState: {
        state: "reconnect_required",
        message:
          "Your Trace session expired. Open Trace and sign in again, then refresh your AO3 or FFN tab to restore sync.",
        helpUrl: "https://tracefiction.com/apps",
      },
    },
  });
  await flush();

  assert.equal(
    h.document.getElementById("popup-status").textContent,
    "Sign in again",
  );
  assert.equal(
    h.document.getElementById("popup-cta").textContent,
    "Open Trace to reconnect",
  );
  assert.equal(
    h.document.getElementById("popup-pro-settings").classList.contains("hidden"),
    true,
  );
});

test("full Library keeps See Trace Unlimited and hides Import", async () => {
  const connected = {
    state: "connected",
    message: "Connected",
    helpUrl: "https://tracefiction.com/",
  };
  const h = createPopupHarness({
    storageState: {
      traceAuthState: connected,
      traceFirstSaveSeen: true,
      traceLibraryCount: 100,
    },
    popupState: {
      pro: false,
      autoTrackEnabled: true,
      libraryInlayEnabled: true,
      ao3SavedFiltersEnabled: true,
      metadataImproveEnabled: true,
      authState: connected,
      firstSaveSeen: true,
      libraryCount: 50,
      libraryLimit: 50,
      capacity: { blocked: true, prompt: false },
      activeTab: { kind: "supported_story", site: "ao3", canImport: true },
    },
  });
  await flush();

  assert.equal(h.document.body.dataset.tracePopupState, "upgrade_required");
  assert.equal(h.document.getElementById("popup-status").textContent, "Your Library is full");
  assert.equal(
    h.document.getElementById("popup-lead").textContent,
    "Free holds 50 stories, and nothing you’ve saved is removed. To add more, remove a story or get Trace Unlimited.",
  );
  assert.equal(
    h.document.getElementById("popup-import").title,
    "Your Library is full. Free holds 50 stories, and nothing you’ve saved is removed. To add more, remove a story or get Trace Unlimited.",
  );
  assert.equal(h.document.getElementById("popup-cta").textContent, "See Trace Unlimited");
  assert.equal(
    h.document.getElementById("popup-cta").dataset.externalUrl,
    "https://tracefiction.com/?upgrade=1&source=extension_cap",
  );
  assert.equal(h.document.getElementById("popup-import").hidden, true);
});

test("popup shows controls and saves toggle changes", async () => {
  const h = createPopupHarness({
    storageState: {
      traceAuthState: { state: "connected", message: "Connected", helpUrl: "https://tracefiction.com/apps" },
      traceFirstSaveSeen: true,
    },
    popupState: {
      pro: true,
      autoTrackEnabled: false,
      libraryInlayEnabled: true,
      ao3SavedFiltersEnabled: false,
      metadataImproveEnabled: true,
      firstSaveSeen: true,
      activeTab: { kind: "supported_story", site: "ao3", canImport: true },
    },
  });
  await flush();

  const section = h.document.getElementById("popup-pro-settings");
  const localSection = h.document.getElementById("popup-local-settings");
  const auto = h.document.getElementById("pref-auto-track");
  const inlay = h.document.getElementById("pref-library-inlay");
  const hideRead = h.document.getElementById("pref-hide-read");
  const savedFilters = h.document.getElementById("pref-ao3-saved-filters");
  const metadata = h.document.getElementById("pref-metadata-improve");

  assert.equal(section.classList.contains("hidden"), false);
  assert.equal(localSection.classList.contains("hidden"), false);
  assert.doesNotMatch(section.textContent, /Extension behavior/i);
  assert.doesNotMatch(section.textContent, /Saved filters on AO3/i);
  assert.match(localSection.textContent, /Saved filters on AO3/i);
  assert.equal(auto.checked, false);
  assert.equal(inlay.checked, true);
  assert.equal(hideRead.checked, false, "off until the reader turns it on");
  assert.match(hideRead.closest("label").textContent, /Hide stories I’ve read\s+Leaves finished and dropped stories out of AO3 and FanFiction\.net lists/);
  assert.equal(savedFilters.checked, false);
  assert.equal(metadata.checked, true);

  auto.checked = true;
  auto.dispatchEvent(new h.window.Event("change", { bubbles: true }));
  inlay.checked = false;
  inlay.dispatchEvent(new h.window.Event("change", { bubbles: true }));
  hideRead.checked = true;
  hideRead.dispatchEvent(new h.window.Event("change", { bubbles: true }));
  savedFilters.checked = true;
  savedFilters.dispatchEvent(new h.window.Event("change", { bubbles: true }));
  metadata.checked = false;
  metadata.dispatchEvent(new h.window.Event("change", { bubbles: true }));

  assert.equal(h.store.prefAutoTrackEnabled, true);
  assert.equal(h.store.prefLibraryInlayEnabled, false);
  assert.equal(h.store.prefHideReadEnabled, true);
  assert.equal(h.store.prefAo3SavedFiltersEnabled, true);
  assert.equal(h.store.prefMetadataImproveEnabled, false);
});

const hiddenTagsPopup = async (traceHiddenTagsV1, options = {}) => {
  const h = createPopupHarness({ sessionMode: "kernel", storageState: traceHiddenTagsV1 ? { traceHiddenTagsV1 } : {}, ...options });
  await flush();
  const at = (id) => h.document.getElementById(id);
  return {
    h,
    at,
    kept: () => JSON.parse(JSON.stringify(h.store.traceHiddenTagsV1 ?? null)),
    listed: () => [...h.document.querySelectorAll("#popup-hide-tags-list li > span")].map((name) => name.textContent),
    add(typed) {
      at("popup-hide-tags-input").value = typed;
      at("popup-hide-tags-form").dispatchEvent(new h.window.Event("submit", { bubbles: true, cancelable: true }));
    },
    turn(on) {
      at("pref-hide-tags").checked = on;
      at("pref-hide-tags").dispatchEvent(new h.window.Event("change", { bubbles: true }));
    },
  };
};

test("signed out, hiding by tag is off until it's turned on, and keeps what's typed", async () => {
  const p = await hiddenTagsPopup();
  assert.equal(p.at("pref-hide-tags").checked, false);
  assert.equal(p.at("popup-hide-tags-open").hidden, true);
  assert.equal(p.at("popup-hide-tags").hidden, true);
  p.turn(true);
  assert.equal(p.at("popup-hide-tags").hidden, false, "with no tags yet, turning it on goes to choosing some");
  assert.equal(p.h.window.getComputedStyle(p.at("popup-preferences")).display, "none", "the list has the popup to itself");
  p.add("  Time   Travel, Slow Burn,, time travel、転生");
  assert.deepEqual(p.kept(), { on: true, tags: ["Time Travel", "Slow Burn", "転生"].map((tag) => ({ tag, loose: false })) });
  assert.deepEqual(p.listed(), ["Slow Burn", "Time Travel", "転生"], "listed by name");
  assert.equal(p.at("popup-hide-tags-said").textContent, "3 tags added.");
  assert.equal(p.at("popup-hide-tags-input").value, "");
  p.add("TIME TRAVEL");
  assert.equal(p.at("popup-hide-tags-said").textContent, "That’s already on your list.");
  assert.equal(p.at("popup-hide-tags-input").value, "TIME TRAVEL", "what couldn't be added stays in the box");
  p.add("x".repeat(151));
  assert.match(p.at("popup-hide-tags-said").textContent, /no tags longer than 150 characters/);
  p.at("popup-hide-tags-back").click();
  assert.equal(p.at("popup-hide-tags").hidden, true);
  assert.equal(p.at("popup-hide-tags-count").textContent, "3 tags");
  assert.equal(p.h.document.activeElement.id, "popup-hide-tags-open");
  p.turn(false);
  assert.equal(p.kept().on, false);
  assert.equal(p.kept().tags.length, 3, "turning it off keeps the list");
  p.turn(true);
  assert.equal(p.at("popup-hide-tags").hidden, true, "with a list already, turning it on stays in the settings");
  assert.deepEqual(p.h.messages.map(({ type }) => type), ["TRACE_SESSION_GET_SNAPSHOT"], "nothing about it is sent");
});

test("a hidden tag can be loosened, removed and put back, and a warning is a button", async () => {
  const p = await hiddenTagsPopup({ on: true, tags: [{ tag: "Time Travel" }, { tag: "Major Character Death" }, { tag: "Angst" }] });
  p.at("popup-hide-tags-open").click();
  assert.equal(p.at("popup-hide-tags-said").textContent, "3 tags");
  assert.deepEqual(p.listed(), ["Angst", "Time Travel"], "a warning isn't listed twice");
  const warning = [...p.at("popup-hide-tags-warnings").children].find((button) => button.textContent === "Major character death");
  assert.equal(warning.getAttribute("aria-pressed"), "true");
  warning.click();
  assert.equal(warning.getAttribute("aria-pressed"), "false");
  const buttons = () => [...p.h.document.querySelectorAll("#popup-hide-tags-list li:last-child button")];
  assert.equal(buttons()[0].textContent, "Exact");
  buttons()[0].click();
  assert.equal(buttons()[0].textContent, "Contains");
  assert.equal(buttons()[0].getAttribute("aria-pressed"), "true");
  assert.deepEqual(p.kept().tags, [{ tag: "Time Travel", loose: true }, { tag: "Angst", loose: false }]);
  buttons()[1].click();
  assert.deepEqual(p.kept().tags, [{ tag: "Angst", loose: false }]);
  assert.equal(p.at("popup-hide-tags-said").textContent, "Time Travel removed.");
  assert.equal(p.h.document.activeElement.getAttribute("aria-label"), "Remove Angst", "the keyboard keeps its place in the list");
  p.at("popup-hide-tags-undo").click();
  assert.deepEqual(p.kept().tags, [{ tag: "Time Travel", loose: true }, { tag: "Angst", loose: false }]);
  assert.equal(p.at("popup-hide-tags-undo").hidden, true);
});

test("hundreds of hidden tags can be searched from the box that adds them", async () => {
  const tags = Array.from({ length: 600 }, (_, i) => ({ tag: `Sample tag ${i}` })).concat({ tag: "Éomer Lives" });
  const p = await hiddenTagsPopup({ on: true, tags });
  assert.equal(p.at("popup-hide-tags-count").textContent, "601 tags");
  p.at("popup-hide-tags-open").click();
  const type = (value) => {
    p.at("popup-hide-tags-input").value = value;
    p.at("popup-hide-tags-input").dispatchEvent(new p.h.window.Event("input", { bubbles: true }));
    return [...p.h.document.querySelectorAll("#popup-hide-tags-list li:not([hidden]) > span")].map((name) => name.textContent);
  };
  assert.deepEqual(type("eomer"), ["Éomer Lives"]);
  assert.equal(p.at("popup-hide-tags-said").textContent, "1 tag found");
  assert.deepEqual(type("nothing like it"), []);
  assert.equal(p.at("popup-hide-tags-said").textContent, "Not on your list. Press Add to hide it.");
  assert.equal(type("one, two").length, 601, "a list being typed isn't a search");
  assert.equal(type("").length, 601);
  p.h.document.dispatchEvent(new p.h.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  assert.equal(p.at("popup-hide-tags").hidden, true);
});

test("failed import re-enables the button and shows why", async () => {
  const h = createPopupHarness({
    storageState: {
      traceAuthState: { state: "connected", message: "Connected", helpUrl: "https://tracefiction.com/apps" },
      traceFirstSaveSeen: true,
    },
    importResponse: { ok: false, error: "collect_failed" },
    popupState: {
      pro: false,
      autoTrackEnabled: true,
      libraryInlayEnabled: true,
      metadataImproveEnabled: true,
      firstSaveSeen: true,
      activeTab: { kind: "supported_story", site: "ao3", canImport: true },
    },
  });
  await flush();

  const button = h.document.getElementById("popup-import");
  button.click();

  assert.equal(button.disabled, false);
  assert.equal(button.textContent, "Import failed. Try again.");
  assert.equal(button.title, "collect_failed");
  assert.equal(h.document.getElementById("popup-import-recovery-help").hidden, true);
  assert.equal(button.hasAttribute("aria-describedby"), false);
});

function createSafariImportRecoveryHarness(options = {}) {
  return createPopupHarness({
    sessionMode: "kernel",
    popupUrl: "safari-web-extension://trace/popup.html",
    sessionSnapshot: { state: "connected", reason: "none", canExecuteAuthenticated: true },
    popupState: { ok: true, authState: { state: "connected" }, firstSaveSeen: true,
      activeTab: { kind: "supported_story", site: "ao3", canImport: true } },
    ...options,
  });
}

function assertNoImportRecoveryActions(h, messageStart, importCount) {
  assert.deepEqual(
    h.messages.slice(messageStart).map(({ type }) => type).filter((type) => type !== "TRACE_POPUP_GET_STATE"),
    Array(importCount).fill("TRACE_IMPORT_TRIGGER"),
  );
  const tabActions = h.tabMessages.filter(({ message }) => message?.type !== "TRACE_STORY_IDENTITY_GET");
  for (const calls of [h.permissionRequests, h.reconcileRequests, h.registrationRequests,
    tabActions, h.injections, h.reloads]) assert.deepEqual(calls, []);
}

for (const promiseRuntime of [false, true]) {
  test(`Safari collection recovery shows in the popup (${promiseRuntime ? "promise" : "callback"})`, async () => {
    const h = createSafariImportRecoveryHarness({
      promiseRuntime,
      importResponse: { ok: false, error: "collect_failed" },
    });
    for (let attempt = 0; attempt < 8; attempt += 1) await flush();
    const button = h.document.getElementById("popup-import");
    const help = h.document.getElementById("popup-import-recovery-help");
    const messageStart = h.messages.length;
    assert.equal(help.hidden, true);
    button.click();
    await flush();

    assert.equal(button.textContent, "Import failed. Try again.");
    assert.equal(button.title, "collect_failed");
    assert.equal(help.hidden, false);
    assert.equal(help.hasAttribute("role"), false);
    assert.equal(button.getAttribute("aria-describedby"), help.id);
    assert.equal(help.textContent,
      "Reload this story. If importing still fails, restart Safari and reopen the story.");
    h.runTimeouts();
    await flush();
    assertNoImportRecoveryActions(h, messageStart, 1);
    assert.equal(h.closeCalled, false);
  });
}

test("Safari collection recovery clears on a new intent", async () => {
  const response = { ok: false, error: "collect_failed" };
  const h = createSafariImportRecoveryHarness({ promiseRuntime: true, importResponse: response });
  await flush();
  const button = h.document.getElementById("popup-import");
  const help = h.document.getElementById("popup-import-recovery-help");
  const messageStart = h.messages.length;
  let importCount = 0;
  for (const [error, label] of [
    ["native_import_unavailable", "Import unavailable. Try again."],
    ["permission_required", "Allow site access, then try again"],
    ["not_authenticated", "Reconnect Trace, then try again"],
    ["auth_expired", "Reconnect Trace, then try again"],
    ["unsupported_page", "Open a supported page"],
    ["no_active_tab", "Open a supported page"],
    ["unavailable", "Import failed. Try again."],
    [undefined, "Import failed. Try again."],
  ]) {
    response.error = "collect_failed";
    button.click();
    importCount += 1;
    await flush();
    assert.equal(help.hidden, false);
    response.error = error;
    button.click();
    importCount += 1;
    assert.equal(help.hidden, true, "a new intent clears prior guidance before its reply");
    assert.equal(help.textContent, "");
    assert.equal(button.hasAttribute("aria-describedby"), false);
    await flush();
    assert.equal(help.hidden, true);
    assert.equal(button.textContent, label);
    assertNoImportRecoveryActions(h, messageStart, importCount);
  }

  response.error = "collect_failed";
  button.click();
  importCount += 1;
  await flush();
  assert.equal(help.hidden, false);
  delete response.error;
  Object.assign(response, { ok: true, state: "ready_to_open",
    handoffID: "00000000-0000-4000-8000-000000000001",
    expiresAtMs: Date.now() + 600000, snapshot: { state: "connected" } });
  button.click();
  importCount += 1;
  await flush();
  assert.equal(help.hidden, true);
  assert.equal(button.hasAttribute("aria-describedby"), false);
  assert.equal(h.document.getElementById("popup-import-open-native").hidden, false);
  assertNoImportRecoveryActions(h, messageStart, importCount);
});

test("Safari collection recovery clears when disconnected", async () => {
  const h = createPopupHarness({
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
    storageState: { traceAuthState: { state: "connected" }, traceFirstSaveSeen: true },
    popupState: { firstSaveSeen: true,
      activeTab: { kind: "supported_story", site: "ao3", canImport: true } },
    importResponse: { ok: false, error: "collect_failed" },
  });
  await flush();
  const button = h.document.getElementById("popup-import");
  const help = h.document.getElementById("popup-import-recovery-help");
  const messageStart = h.messages.length;
  button.click();
  assert.equal(help.hidden, false);
  h.emitStorageChange({ traceAuthState: { newValue: { state: "signed_out" } } });
  assert.equal(button.hidden, true);
  assert.equal(help.hidden, true);
  assert.equal(help.textContent, "");
  assert.equal(button.hasAttribute("aria-describedby"), false);
  assertNoImportRecoveryActions(h, messageStart, 1);
});

test("import turns a missing site grant into permission help", async () => {
  const connected = { state: "connected", message: "Connected" };
  const h = createPopupHarness({
    sessionMode: "kernel",
    sessionSnapshot: {
      state: "connected",
      accountId: "must-not-render",
      canExecuteAuthenticated: true,
      reason: "none",
    },
    importResponse: { ok: false, error: "permission_required" },
    popupState: {
      ok: true,
      authState: {
        state: "connected",
        reason: "none",
        canExecuteAuthenticated: true,
      },
      firstSaveSeen: false,
      libraryCount: 0,
      activeTab: { kind: "supported_story", site: "ao3", canImport: true },
      pro: false,
      autoTrackEnabled: true,
      libraryInlayEnabled: true,
      ao3SavedFiltersEnabled: true,
      metadataImproveEnabled: true,
    },
    storageState: { traceAuthState: connected },
  });
  await flush();

  const button = h.document.getElementById("popup-import");
  button.click();
  assert.equal(button.disabled, false);
  assert.equal(button.textContent, "Allow site access, then try again");
  assert.match(button.title, /extension settings/i);
  assert.match(button.title, /refresh/i);
});

test("successful import closes the popup after a delay", async () => {
  const h = createPopupHarness({
    storageState: {
      traceAuthState: { state: "connected", message: "Connected", helpUrl: "https://tracefiction.com/apps" },
      traceFirstSaveSeen: true,
    },
    importResponse: { ok: true },
    popupState: {
      pro: false,
      autoTrackEnabled: true,
      libraryInlayEnabled: true,
      metadataImproveEnabled: true,
      firstSaveSeen: true,
      activeTab: { kind: "supported_story", site: "ao3", canImport: true },
    },
  });
  await flush();

  const button = h.document.getElementById("popup-import");
  button.click();

  assert.equal(button.disabled, true);
  assert.equal(button.textContent, "Opened import tab");
  h.runTimeouts();
  assert.equal(h.closeCalled, true);
});

test("native Import shows an Open in Trace link and stays open", async () => {
  const h = createPopupHarness({
    sessionMode: "kernel",
    sessionSnapshot: { state: "connected", reason: "none", canExecuteAuthenticated: true },
    popupState: { ok: true, authState: { state: "connected" }, firstSaveSeen: true,
      activeTab: { kind: "supported_story", site: "ao3", canImport: true } },
    importResponse: { ok: true, state: "ready_to_open", handoffID: "00000000-0000-4000-8000-000000000001",
      expiresAtMs: Date.now() + 600000, snapshot: { state: "connected" } },
  });
  await flush();
  const button = h.document.getElementById("popup-import");
  button.click();
  const link = h.document.getElementById("popup-import-open-native");
  assert.equal(button.hidden, true);
  assert.equal(link.hidden, false);
  assert.equal(link.textContent, "Open in Trace");
  assert.equal(link.getAttribute("href"), "traceauth://open?destination=library-import&handoff=00000000-0000-4000-8000-000000000001");
  assert.equal(h.closeCalled, false);
});

test("native Import drops a handoff id that is not a UUID", async () => {
  const h = createPopupHarness({
    sessionMode: "kernel", sessionSnapshot: { state: "connected" },
    popupState: { ok: true, authState: { state: "connected" }, firstSaveSeen: true,
      activeTab: { kind: "supported_story", site: "ao3", canImport: true } },
    importResponse: { ok: true, state: "ready_to_open", handoffID: "https://untrusted.example.test",
      expiresAtMs: Date.now() + 600000, snapshot: { state: "connected" } },
  });
  await flush();
  h.document.getElementById("popup-import").click();
  const link = h.document.getElementById("popup-import-open-native");
  assert.equal(link.hidden, true);
  assert.equal(link.getAttribute("href"), null);
  assert.equal(h.closeCalled, false);
});

test("expired site access shows the access ask before a saved story", async () => {
  const h = createPopupHarness({
    sessionMode: "kernel",
    promiseRuntime: true,
    earnedPermissionOnboarding: true,
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
    grantedOrigins: [...FULL_EARNED_ORIGINS],
    permissionContainsResult: false,
    storageState: { traceEarnedPermissionOnboardingV1: { completedAt: Date.now() - 86_400_000 } },
    sessionSnapshot: { state: "connected", accountId: "account-a", canExecuteAuthenticated: true, reason: "none" },
  });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
  assert.equal(h.document.body.dataset.tracePopupStateCode, "ask-on-story");
  assert.equal(h.document.getElementById("popup-earned-heading").textContent, "Let Trace save stories automatically");
  assert.equal(h.document.getElementById("popup-earned-primary").textContent, "Allow AO3 and FanFiction.net");
  assert.equal(h.document.getElementById("popup-earned-record").hidden, true);
  assert.equal(h.messages.some(({ type }) => type === "TRACE_SESSION_GET_SNAPSHOT"), false);
  assert.ok(h.store.traceEarnedPermissionOnboardingV1.completedAt > 0);
});

test("auto-save-off quick save sends once and auto-save toggle persists", async () => {
  const popupState = { ok: true, authState: { state: "connected" }, firstSaveSeen: true,
    activeTab: { kind: "supported_story", site: "ao3", canImport: true },
    activeWork: null, autoTrackEnabled: false };
  const h = createPopupHarness({ sessionMode: "kernel", promiseRuntime: true,
    earnedPermissionOnboarding: true, grantedOrigins: [...FULL_EARNED_ORIGINS],
    storageState: { traceEarnedPermissionOnboardingV1: { completedAt: Date.now() - 5000 } },
    sessionSnapshot: { state: "connected", accountId: "account-a", canExecuteAuthenticated: true },
    popupState });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
  assert.equal(h.document.body.dataset.tracePopupStateCode, "auto-save-off");
  const primary = h.document.getElementById("popup-earned-primary");
  primary.click();
  primary.click();
  for (let attempt = 0; attempt < 4; attempt += 1) await flush();
  assert.equal(h.tabMessages.filter(({ message }) => message.type === "TRACE_POPUP_QUICK_ADD").length, 1);
  assert.equal(primary.disabled, true);
  assert.notEqual(h.document.body.dataset.tracePopupStateCode, "in-library", "confirmation is required");
  popupState.autoTrackEnabled = true;
  h.document.getElementById("popup-earned-secondary").click();
  for (let attempt = 0; attempt < 4; attempt += 1) await flush();
  assert.equal(h.store.prefAutoTrackEnabled, true);
  assert.ok(h.tabMessages.some(({ message }) => message.type === "TRACE_SCHEDULE_AUTO_TRACK"));
  assert.equal(h.document.getElementById("pref-auto-track").checked, true);
});

test("popup says No status yet and picks nothing", async () => {
  for (const [index, status, label] of [[0, "SAVED", "Saved"], [1, "READING", "Reading"]]) {
    const h = createPopupHarness({ sessionMode: "kernel", directTabUnavailable: true, promiseRuntime: true,
      earnedPermissionOnboarding: true, grantedOrigins: [...FULL_EARNED_ORIGINS],
      storageState: { traceEarnedPermissionOnboardingV1: { completedAt: Date.now() - 5000 } },
      sessionSnapshot: { state: "connected", accountId: "account-a", canExecuteAuthenticated: true },
      popupState: { ok: true, authState: { state: "connected" }, firstSaveSeen: true,
        activeTab: { kind: "supported_story", site: "ao3", canImport: true },
        activeWork: { status: "saved", entry: { entryId: "00000000-0000-4000-8000-000000000123",
          status: "PLANNING", canonicalReaderStatus: "SAVED", statusMark: "unset", chapters: { current: 0, total: 12 } } },
        autoTrackEnabled: true } });
    for (let attempt = 0; attempt < 8; attempt += 1) await flush();
    const control = h.document.getElementById("popup-earned-status-control");
    assert.equal(control.textContent, "No status yet");
    assert.equal(control.getAttribute("aria-label"), "Reading status: No status yet");
    assert.equal(control.querySelector(".popup-earned-record-dot").dataset.status, "UNSET");
    control.click();
    const items = [...h.document.querySelectorAll("#popup-earned-status-menu button")];
    assert.equal(items.some((item) => item.getAttribute("aria-checked") === "true"), false);
    assert.deepEqual(items.map((item) => item.tabIndex), [0, -1, -1, -1, -1, -1]);
    items[index].click();
    for (let attempt = 0; attempt < 4; attempt += 1) await flush();
    const { message } = h.tabMessages.find((sent) => sent.message.type === "TRACE_POPUP_SET_READER_STATUS");
    assert.equal(message.status, status);
    assert.equal(message.entry.chapters, undefined, "no chapter was given");
    assert.equal(control.getAttribute("aria-label"), `Reading status: ${label}`);
    assert.equal(h.document.getElementById("popup-earned-progress").hidden, true);
  }
});

test("status menu and Settings work without direct tab access", async () => {
  const h = createPopupHarness({ sessionMode: "kernel", directTabUnavailable: true, promiseRuntime: true,
    earnedPermissionOnboarding: true, grantedOrigins: [...FULL_EARNED_ORIGINS],
    storageState: { traceEarnedPermissionOnboardingV1: { completedAt: Date.now() - 5000 } },
    sessionSnapshot: { state: "connected", accountId: "account-a", canExecuteAuthenticated: true },
    popupState: { ok: true, authState: { state: "connected" }, firstSaveSeen: true,
      activeTab: { kind: "supported_story", site: "ao3", canImport: true },
      activeWork: { status: "saved", entry: { entryId: "00000000-0000-4000-8000-000000000123",
        status: "PLANNING", canonicalReaderStatus: "SAVED", chapters: { current: 5, total: 12 } } },
      autoTrackEnabled: true } });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
  assert.equal(h.document.body.dataset.tracePopupStateCode, "in-library");
  assert.equal(h.document.getElementById("popup-import").hidden, true);
  assert.equal(h.document.getElementById("popup-earned-primary").hidden, true);
  const control = h.document.getElementById("popup-earned-status-control");
  assert.equal(control.getAttribute("aria-label"), "Reading status: Saved");
  control.click();
  const menu = h.document.getElementById("popup-earned-status-menu");
  assert.deepEqual([...menu.querySelectorAll("button")].map((item) => item.textContent.replace("✓", "")),
    ["Saved", "Reading", "Caught up", "Paused", "Finished", "Dropped"]);
  assert.deepEqual([...menu.querySelectorAll(".popup-earned-record-dot")].map((dot) => dot.dataset.status),
    ["SAVED", "READING", "CAUGHT_UP", "PAUSED", "FINISHED", "DROPPED"]);
  assert.equal([...menu.querySelectorAll(".popup-earned-record-dot")].every((dot) => dot.getAttribute("aria-hidden") === "true"), true);
  menu.querySelectorAll("button")[1].click();
  for (let attempt = 0; attempt < 4; attempt += 1) await flush();
  assert.equal(h.tabMessages.some(({ message }) => message.type === "TRACE_POPUP_SET_READER_STATUS" && message.status === "READING"), true);
  assert.equal(control.getAttribute("aria-label"), "Reading status: Reading");
  assert.equal(h.document.querySelector(".popup-earned-record-state").hidden, true);
  assert.equal(h.document.getElementById("popup-earned-progress").textContent, "Chapter 5 of 12");
  assert.equal(h.document.getElementById("popup-earned-progress").hidden, false);
  h.document.getElementById("popup-earned-settings-row").click();
  assert.equal(h.document.body.dataset.traceReaderView, "settings");
  assert.equal(h.document.getElementById("popup-session-secondary").textContent.trim(), "Disconnect");
  assert.equal(h.document.getElementById("popup-preferences").hidden, false);
  h.document.getElementById("popup-earned-settings-back").click();
  assert.equal(h.document.body.dataset.traceReaderView, "true");
});

function askingPopup(askWhenRead, statusReply = { ok: true }, askWhenReadUntil = Date.now() + 24 * 60 * 60 * 1000) {
  const popupState = { ok: true, authState: { state: "connected" }, firstSaveSeen: true,
    activeTab: { kind: "supported_story", site: "ao3", canImport: true },
    activeWork: { status: "saved", askWhenRead, askWhenReadUntil,
      entry: { entryId: "00000000-0000-4000-8000-000000000123",
        status: "READING", canonicalReaderStatus: "READING", chapters: { current: 12, total: 12 } } },
    autoTrackEnabled: true };
  const h = createPopupHarness({ sessionMode: "kernel", directTabUnavailable: true, promiseRuntime: true,
    earnedPermissionOnboarding: true, grantedOrigins: [...FULL_EARNED_ORIGINS],
    storageState: { traceEarnedPermissionOnboardingV1: { completedAt: Date.now() - 5000 } },
    sessionSnapshot: { state: "connected", accountId: "account-a", canExecuteAuthenticated: true },
    tabResponse: (message) => message.type === "TRACE_POPUP_SET_READER_STATUS" ? statusReply : undefined,
    popupState });
  return Object.assign(h, { popupState });
}

async function pickPopupStatus(h, label) {
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
  h.document.getElementById("popup-earned-status-control").click();
  const menu = h.document.getElementById("popup-earned-status-menu");
  [...menu.querySelectorAll("button")].find((item) => item.textContent.replace("✓", "") === label).click();
  for (let attempt = 0; attempt < 4; attempt += 1) await flush();
  return menu;
}

test("popup shows the last chapter after Finished", async () => {
  const h = askingPopup(false);
  h.popupState.activeWork.entry.chapters = { current: 12, total: 80 };
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
  h.document.getElementById("popup-earned-status-control").click();
  [...h.document.querySelectorAll("#popup-earned-status-menu button")]
    .find((item) => item.textContent.replace("✓", "") === "Finished").click();
  // What Trace has saved by the time the popup asks again.
  const { entry } = h.popupState.activeWork;
  h.popupState.activeWork = { status: "saved", entry: { ...entry,
    status: "COMPLETED", canonicalReaderStatus: "FINISHED", chapters: { current: 80, total: 80 } } };
  for (let attempt = 0; attempt < 12; attempt += 1) await flush();

  const sent = h.tabMessages.find(({ message }) => message.type === "TRACE_POPUP_SET_READER_STATUS").message;
  assert.deepEqual(JSON.parse(JSON.stringify(sent.entry.chapters)), { current: 12, total: 80 });
  assert.equal(h.document.getElementById("popup-earned-status-control").getAttribute("aria-label"), "Reading status: Finished");
  assert.equal(h.document.getElementById("popup-earned-progress").textContent, "Chapter 80 of 80");
});

test("popup menu asks when it was read before Finished", async () => {
  const h = askingPopup(true);
  const menu = await pickPopupStatus(h, "Finished");
  const now = new Date();
  const january = now.getMonth() === 0;
  const year = january ? now.getFullYear() - 1 : now.getFullYear();

  assert.equal(menu.getAttribute("aria-label"), "When did you read it?");
  assert.deepEqual([...menu.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent),
    ["Just now", january ? "Last year" : "Earlier this year", "Longer ago", "Cancel"]);
  assert.equal(h.tabMessages.some(({ message }) => message.type === "TRACE_POPUP_SET_READER_STATUS"), false);
  h.runTimeouts();
  assert.equal(h.document.getElementById("popup-earned-result").textContent, "When did you read it?");

  menu.querySelector('[data-when-read="year"]').click();
  for (let attempt = 0; attempt < 4; attempt += 1) await flush();
  const sent = h.tabMessages.find(({ message }) => message.type === "TRACE_POPUP_SET_READER_STATUS").message;
  assert.equal(sent.status, "FINISHED");
  assert.deepEqual(JSON.parse(JSON.stringify(sent.readEarlier)), { year });
  for (let attempt = 0; attempt < 4; attempt += 1) await flush();
  h.runTimeouts();
  assert.equal(h.document.getElementById("popup-earned-result").textContent, `Status changed to Finished, in ${year}.`);
});

test("popup menu Cancel goes back to the statuses", async () => {
  const h = askingPopup(true);
  const menu = await pickPopupStatus(h, "Dropped");
  menu.querySelector('[data-when-read="cancel"]').click();

  assert.equal(menu.getAttribute("aria-label"), "Reading status");
  assert.equal(menu.querySelectorAll('[role="menuitemradio"]').length, 6);
  assert.equal(h.tabMessages.some(({ message }) => message.type === "TRACE_POPUP_SET_READER_STATUS"), false);
});

test("popup menu saves straight away when Trace didn't say to ask", async () => {
  const h = askingPopup(false);
  await pickPopupStatus(h, "Finished");

  const sent = h.tabMessages.find(({ message }) => message.type === "TRACE_POPUP_SET_READER_STATUS").message;
  assert.equal(sent.status, "FINISHED");
  assert.equal(Object.hasOwn(sent, "readEarlier"), false);
});

test("popup menu doesn't ask once Trace's answer has run out", async () => {
  const h = askingPopup(true, { ok: true }, Date.now() - 1);
  await pickPopupStatus(h, "Finished");

  const sent = h.tabMessages.find(({ message }) => message.type === "TRACE_POPUP_SET_READER_STATUS").message;
  assert.equal(Object.hasOwn(sent, "readEarlier"), false);
});

for (const [status, error, copy] of [
  ["Finished", "already_finished", "This story is already Finished. Open Trace to change its finish date."],
  ["Dropped", "already_dropped", "This story is already Dropped. Your answer wasn’t saved."],
]) {
  test(`popup menu says why a year answer was refused for ${status}`, async () => {
    const h = askingPopup(true, { ok: false, error });
    const menu = await pickPopupStatus(h, status);
    const work = h.popupState.activeWork;
    h.popupState.activeWork = { ...work, askWhenRead: undefined,
      entry: { ...work.entry, status: status.toUpperCase(), canonicalReaderStatus: status.toUpperCase(), chapters: { current: 9, total: 12 } } };
    menu.querySelector('[data-when-read="before"]').click();
    for (let attempt = 0; attempt < 8; attempt += 1) await flush();

    assert.equal(h.document.getElementById("popup-earned-status-error-text").textContent, copy);
    assert.equal(h.document.getElementById("popup-earned-status-control").getAttribute("aria-label"), `Reading status: ${status}`);
    assert.match(h.document.getElementById("popup-earned-progress").textContent, /9 of 12/);
    h.runTimeouts();
    assert.equal(h.document.getElementById("popup-earned-result").textContent, copy);
    assert.equal(h.tabMessages.filter(({ message }) => message.type === "TRACE_POPUP_SET_READER_STATUS").length, 1);
  });
}

test("iOS popup type scales and uses mono only for step values", () => {
  const css = fs.readFileSync(POPUP_CSS_PATH, "utf8");
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selector]) => selector.includes('[data-trace-platform="ios"]'));
  assert.ok(rules.length > 0);
  for (const [, selector, declarations] of rules) {
    assert.doesNotMatch(declarations, /font(?:-size)?\s*:[^;]*\b\d+(?:\.\d+)?px\b/i, selector);
  }
  for (const [, selector, declarations] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (declarations.includes("var(--trace-mono)")) {
      assert.match(selector, /\.popup-step-check-value\b/, "mono is reserved for step check values");
    }
  }
});

test("auto-save-off confirmed save refreshes the reader after CSS changes", async () => {
  const state = { ok: true, authState: { state: "connected" }, firstSaveSeen: true,
    activeTab: { kind: "supported_story", site: "ao3" }, activeWork: null, autoTrackEnabled: false };
  const h = createPopupHarness({ sessionMode: "kernel", promiseRuntime: true,
    earnedPermissionOnboarding: true, grantedOrigins: [...FULL_EARNED_ORIGINS],
    sessionSnapshot: { state: "connected", canExecuteAuthenticated: true }, popupState: state,
    storageState: { traceEarnedPermissionOnboardingV1: { completedAt: 1 } } });
  for (let i=0;i<8;i++) await flush();
  state.activeWork = { status: "saved", entry: { entryId: "00000000-0000-4000-8000-000000000123", canonicalReaderStatus: "SAVED" } };
  h.evaluate("requestKernelPopupState()");
  for (let i=0;i<8;i++) await flush();
  assert.equal(h.document.body.dataset.tracePopupStateCode, "in-library");
});

function lostPageHarness(response, typedText, activeTab = { id: 7, url: "https://archiveofourown.org/works/99800123" }) {
  const h = createPopupHarness({ sessionMode: "kernel", promiseRuntime: true, activeTab,
    earnedPermissionOnboarding: true, defaultTabResponse: response, grantedOrigins: [...FULL_EARNED_ORIGINS],
    storageState: { traceEarnedPermissionOnboardingV1: { completedAt: 1 } },
    sessionSnapshot: { state: "connected", canExecuteAuthenticated: true },
    popupState: { ok: true, authState: { state: "connected" }, firstSaveSeen: true,
      activeTab: { kind: "supported_story", site: "ao3" },
      activeWork: { status: "saved", entry: { canonicalReaderStatus: "READING" } } } });
  if (typeof typedText === "boolean") {
    h.evaluate("ext.scripting").executeScript = (injection) => {
      h.injections.push(injection);
      return Promise.resolve([{ result: typedText }]);
    };
  }
  return h;
}

test("disconnected cached story offers Reload page", async () => {
  const response = { ok: false, error: "page_unavailable" };
  const h = lostPageHarness(response);
  for (let i = 0; i < 8; i++) await flush();
  assert.equal(h.document.body.dataset.tracePopupStateCode, "checking", "Trace asks the page again first");
  h.runTimeouts();
  for (let i = 0; i < 8; i++) await flush();
  assert.deepEqual(h.reloads, [], "Trace can't see the page has no typed text, so it doesn't reload by itself");
  assert.equal(h.document.getElementById("popup-earned-heading").textContent, "Trace couldn’t connect");
  assert.equal(h.document.getElementById("popup-earned-lead").textContent, "Nothing changed. Reload the page to try again.");
  const button = h.document.getElementById("popup-earned-primary");
  assert.equal(button.textContent, "Reload page");
  assert.equal(button.dataset.emphasis, "primary");
  Object.assign(response, { ok: true, error: undefined, title: "Recovered story", site: "AO3" });
  button.click();
  for (let i = 0; i < 8; i++) await flush();
  assert.deepEqual(h.reloads, [7]);
  assert.equal(h.document.getElementById("popup-earned-heading").textContent, "Recovered story");
  assert.equal(h.permissionRequests.length, 0);
  h.window.close();
});

test("a page that lost Trace and answers again needs no message (E03–E06)", async () => {
  const response = { ok: false, error: "page_unavailable" };
  const h = lostPageHarness(response, false);
  for (let i = 0; i < 8; i++) await flush();
  Object.assign(response, { ok: true, error: undefined, title: "Recovered story", site: "AO3" });
  h.runTimeouts();
  for (let i = 0; i < 8; i++) await flush();
  assert.deepEqual(h.reloads, []);
  assert.equal(h.document.getElementById("popup-earned-heading").textContent, "Recovered story");
  assert.doesNotMatch(h.document.body.textContent, /couldn’t connect/);
});

test("a page that lost Trace is reloaded once by itself when nothing is typed (E03–E06)", async () => {
  const response = { ok: false, error: "page_unavailable" };
  const h = lostPageHarness(response, false);
  for (let i = 0; i < 8; i++) await flush();
  h.advance(400);
  for (let i = 0; i < 8; i++) await flush();
  h.advance(1500);
  for (let i = 0; i < 8; i++) await flush();
  assert.deepEqual(h.reloads, [7], "reloaded without asking");
  assert.equal(h.injections.length, 1, "after checking the page for typed text");
  assert.notEqual(h.document.body.dataset.tracePopupStateCode, "reconnect-page", "no message while the page reloads");

  h.runTimeouts();
  for (let i = 0; i < 8; i++) await flush();
  h.runTimeouts();
  for (let i = 0; i < 8; i++) await flush();
  assert.deepEqual(h.reloads, [7], "only once");
  assert.equal(h.document.body.dataset.tracePopupStateCode, "reconnect-page", "the one message when it still fails");
  assert.equal(h.document.getElementById("popup-earned-heading").textContent, "Trace couldn’t connect");
  assert.equal(h.document.getElementById("popup-earned-primary").textContent, "Reload page");
  assert.equal(h.document.getElementById("popup-earned-secondary").hidden, true, "one action");
});

test("a page still loading is never reloaded by itself (E03–E06)", async () => {
  const tab = { id: 7, url: "https://archiveofourown.org/works/99800123", status: "loading" };
  const h = lostPageHarness({ ok: false, error: "page_unavailable" }, false, tab);
  for (let i = 0; i < 8; i++) await flush();
  h.runTimeouts();
  for (let i = 0; i < 8; i++) await flush();
  assert.deepEqual(h.reloads, [], "a slow page only looks lost");
  assert.equal(h.injections.length, 0);
  assert.equal(h.document.body.dataset.tracePopupStateCode, "reconnect-page");
  assert.equal(h.document.getElementById("popup-earned-primary").textContent, "Reload page");
});

test("a lost page is asked once more just before Trace reloads it (E03–E06)", async () => {
  const response = { ok: false, error: "page_unavailable" };
  const h = lostPageHarness(response, false);
  h.evaluate("ext.scripting").executeScript = (injection) => {
    h.injections.push(injection);
    Object.assign(response, { ok: true, error: undefined, title: "Recovered story", site: "AO3" });
    return Promise.resolve([{ result: false }]);
  };
  for (let i = 0; i < 8; i++) await flush();
  h.runTimeouts();
  for (let i = 0; i < 8; i++) await flush();
  assert.equal(h.injections.length, 1);
  assert.deepEqual(h.reloads, [], "the page answered, so it isn't reloaded");
  assert.equal(h.document.getElementById("popup-earned-heading").textContent, "Recovered story");
});

test("a tab the popup already reloaded is not reloaded again by itself (E03–E06)", async () => {
  const h = lostPageHarness({ ok: false, error: "page_unavailable" }, false);
  h.evaluate("popupReloadedTabIds.add(7)");
  for (let i = 0; i < 8; i++) await flush();
  h.runTimeouts();
  for (let i = 0; i < 8; i++) await flush();
  h.runTimeouts();
  for (let i = 0; i < 8; i++) await flush();
  assert.deepEqual(h.reloads, [], "after Allow reloads the story, a slow page gets the button");
  assert.equal(h.document.body.dataset.tracePopupStateCode, "reconnect-page");
});

test("a page with typed text is never reloaded by itself (E03–E06)", async () => {
  const h = lostPageHarness({ ok: false, error: "page_unavailable" }, true);
  for (let i = 0; i < 8; i++) await flush();
  h.runTimeouts();
  for (let i = 0; i < 8; i++) await flush();
  assert.deepEqual(h.reloads, []);
  assert.equal(h.document.body.dataset.tracePopupStateCode, "reconnect-page");
});

test("popup save and status retry by themselves before one message (E03–E06)", () => {
  const h = createPopupHarness();
  assert.deepEqual([...h.evaluate("POPUP_RETRY_DELAYS_MS")], [800, 2000]);
  assert.equal(h.evaluate("popupSaveRetryable('rate_limited')"), true);
  assert.equal(h.evaluate("popupSaveRetryable('page_unavailable')"), false, "a save that may have landed is never re-sent");
  assert.equal(h.evaluate("popupSaveRetryable('save_failed')"), false);
  assert.equal(h.evaluate("popupStatusRetryable('page_unavailable')"), true);
  assert.equal(h.evaluate("popupStatusRetryable('auth_expired')"), false);
  assert.equal(h.evaluate("popupStatusRetryable('free_limit_reached')"), false);
  assert.equal(h.evaluate("popupStatusErrorCopy('rate_limited')"), "Trace couldn’t connect. Nothing changed. Try again.");
  assert.equal(h.evaluate("popupStatusErrorCopy('page_unavailable')"), h.evaluate("popupStatusErrorCopy('update_failed')"));
});

test("auto-save-off save is sent again after Trace turns it away", async () => {
  let calls = 0;
  const h = createPopupHarness({ sessionMode: "kernel", promiseRuntime: true,
    earnedPermissionOnboarding: true, grantedOrigins: [...FULL_EARNED_ORIGINS],
    tabResponse: (message) => message.type === "TRACE_POPUP_QUICK_ADD"
      ? ((calls += 1) < 3 ? { ok: false, error: "rate_limited" } : { ok: false, error: "save_failed" })
      : null,
    defaultTabResponse: { ok: false, error: "save_failed" },
    storageState: { traceEarnedPermissionOnboardingV1: { completedAt: 1 } },
    sessionSnapshot: { state: "connected", canExecuteAuthenticated: true },
    popupState: { ok: true, authState: { state: "connected" }, firstSaveSeen: true,
      activeTab: { kind: "supported_story", site: "ao3" }, activeWork: null, autoTrackEnabled: false } });
  for (let i = 0; i < 8; i++) await flush();
  h.document.getElementById("popup-earned-primary").click();
  for (let i = 0; i < 8; i++) await flush();
  assert.equal(calls, 1);
  assert.equal(h.document.body.dataset.tracePopupStateCode, "auto-save-off-saving", "no message while Trace retries");
  h.advance(800);
  for (let i = 0; i < 8; i++) await flush();
  h.advance(2000);
  for (let i = 0; i < 8; i++) await flush();
  assert.equal(calls, 3, "two quiet retries, then the unknown answer is not re-sent");
  assert.equal(h.document.body.dataset.tracePopupStateCode, "auto-save-off-failed");
});

test("page identity deadline settles when Safari never answers", async () => {
  const h = createPopupHarness();
  h.evaluate("queryActiveTab = () => new Promise(() => {})");
  const pending = h.evaluate("readActiveStoryIdentity()");
  h.runTimeouts();
  assert.equal((await pending).pageUnavailable, true);
});

test("popup CSS uses one type scale with no px fonts or serif", () => {
  const css = fs.readFileSync(POPUP_CSS_PATH, "utf8");
  for (const [, selector, declarations] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (selector.trim() === "body") continue;
    const scaled = declarations.replace(/min\([^)]*\)/g, "min()");
    assert.doesNotMatch(scaled, /font(?:-size)?\s*:[^;]*\b\d+(?:\.\d+)?px\b/i, selector.trim());
    assert.doesNotMatch(declarations, /outline:\s*\d+px solid/i, `${selector.trim()} uses the system focus ring`);
  }
  assert.doesNotMatch(css, /font-feature-settings|ss01/);
  const cssWithoutComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(cssWithoutComments, /Georgia|New York|ui-serif|(?<!sans-)serif\b/i);
  assert.doesNotMatch(css, /popup-connection|popup-brand-mark/);
  assert.match(css, /body \{[^}]*font-size:\s*16px;/, "desktop popups use a 16 px base");
  assert.match(css, /--switch-thumb:\s*#ffffff;/);
  assert.doesNotMatch(css.match(/@media \(prefers-color-scheme: dark\) \{[\s\S]*?\n\}/)[0], /--switch-thumb/,
    "the switch thumb stays white on the vermilion track in dark mode");
  assert.match(css, /\.popup-earned-status-control \{[^}]*min-height:\s*44px;[^}]*border-radius:\s*12px;/);
});

test("identity conflict has its own state with one way out", async () => {
  const h = createPopupHarness({
    sessionMode: "kernel",
    earnedPermissionOnboarding: true,
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
    grantedOrigins: [...FULL_EARNED_ORIGINS],
    storageState: { traceEarnedPermissionOnboardingV1: { completedAt: Date.now() - 5_000 } },
    sessionSnapshot: { state: "reconnect_required", accountId: null, canExecuteAuthenticated: false, reason: "identity_conflict" },
  });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
  assert.equal(h.document.body.dataset.tracePopupStateCode, "other-account");
  assert.equal(h.document.getElementById("popup-earned-heading").textContent, "Safari was signed in to another account");
  assert.match(h.document.getElementById("popup-earned-lead").textContent, /Nothing was saved\./);
  assert.doesNotMatch(h.document.getElementById("popup-earned-lead").textContent, /Create an account/);
  const primary = h.document.getElementById("popup-earned-primary");
  assert.equal(primary.textContent, "Open Trace");
  assert.equal(primary.dataset.earnedAction, "open_connect");
  assert.equal(h.document.getElementById("popup-earned-secondary").hidden, true);
});

for (const error of ["page_unavailable", "unavailable"]) {
  test(`auto-save-off save with no answer (${error}) says it couldn’t confirm and checks, never re-sends (E03–E06)`, async () => {
    let sends = 0;
    const popupState = { ok: true, authState: { state: "connected" }, firstSaveSeen: true,
      activeTab: { kind: "supported_story", site: "ao3" }, activeWork: null, autoTrackEnabled: false };
    const h = createPopupHarness({ sessionMode: "kernel", promiseRuntime: true,
      earnedPermissionOnboarding: true, grantedOrigins: [...FULL_EARNED_ORIGINS],
      tabResponse: (message) => message.type === "TRACE_POPUP_QUICK_ADD"
        ? ((sends += 1), { ok: false, error })
        : { ok: true, title: "A story", site: "AO3" },
      storageState: { traceEarnedPermissionOnboardingV1: { completedAt: 1 } },
      sessionSnapshot: { state: "connected", canExecuteAuthenticated: true },
      popupState });
    for (let i = 0; i < 8; i++) await flush();
    const primary = h.document.getElementById("popup-earned-primary");
    primary.click();
    for (let i = 0; i < 8; i++) await flush();
    h.runTimeouts();
    for (let i = 0; i < 8; i++) await flush();
    assert.equal(sends, 1, "a save that may have landed is not sent again");
    assert.equal(h.document.body.dataset.tracePopupStateCode, "auto-save-off-failed");
    const failure = h.document.getElementById("popup-earned-failure");
    assert.match(failure.textContent, /Trace couldn’t confirm this save/);
    assert.match(failure.textContent, /It may have saved anyway\. Check again to find out\./);
    assert.doesNotMatch(failure.textContent, /Nothing changed/);
    assert.equal(primary.textContent, "Check again");
    assert.equal(primary.dataset.earnedAction, "check_save");
    popupState.activeWork = { status: "saved", entry: { entryId: "00000000-0000-4000-8000-000000000123", canonicalReaderStatus: "SAVED" } };
    primary.click();
    for (let i = 0; i < 8; i++) await flush();
    assert.equal(sends, 1, "Check again reads the Library, it doesn't save");
    assert.equal(h.document.body.dataset.tracePopupStateCode, "in-library");
  });
}

test("auto-save-off save failure is shown in place", async () => {
  const response = { ok: false, error: "save_failed" };
  const h = createPopupHarness({ sessionMode: "kernel", promiseRuntime: true,
    earnedPermissionOnboarding: true, grantedOrigins: [...FULL_EARNED_ORIGINS], defaultTabResponse: response,
    storageState: { traceEarnedPermissionOnboardingV1: { completedAt: 1 } },
    sessionSnapshot: { state: "connected", canExecuteAuthenticated: true },
    popupState: { ok: true, authState: { state: "connected" }, firstSaveSeen: true,
      activeTab: { kind: "supported_story", site: "ao3" }, activeWork: null, autoTrackEnabled: false } });
  for (let i = 0; i < 8; i++) await flush();
  const primary = h.document.getElementById("popup-earned-primary");
  assert.equal(h.document.body.dataset.tracePopupStateCode, "auto-save-off");
  assert.equal(primary.textContent, "Save this story");
  primary.click();
  assert.equal(h.document.body.dataset.tracePopupStateCode, "auto-save-off-saving");
  assert.equal(primary.textContent, "Saving…");
  assert.equal(primary.disabled, true);
  for (let i = 0; i < 8; i++) await flush();
  assert.equal(h.document.body.dataset.tracePopupStateCode, "auto-save-off-failed");
  const failure = h.document.getElementById("popup-earned-failure");
  assert.ok(failure && !failure.hidden);
  assert.match(failure.textContent, /Trace couldn’t connect/);
  assert.match(failure.textContent, /Nothing changed\. Try again\./);
  assert.ok(failure.querySelector(".popup-earned-failure-glyph svg"));
  assert.equal(primary.textContent, "Try again");
  assert.equal(primary.disabled, false);
});

test("handoff shows a neutral check for a story already saved", async () => {
  const snapshot = (state) => ({ ok: true, snapshot: { state, reason: "none" } });
  const h = createPopupHarness({
    sessionMode: "kernel",
    earnedPermissionOnboarding: true,
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
    grantedOrigins: [...FULL_EARNED_ORIGINS],
    storageState: {
      traceEarnedPermissionOnboardingV1: { completedAt: Date.now() - 5_000 },
      libraryOverlayCache: { entries: { "ao3:99800123": { entryId: "00000000-0000-4000-8000-000000000123", status: "READING" } } },
    },
    sessionSnapshotResponses: [snapshot("initializing"), snapshot("connecting")],
  });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
  assert.equal(h.document.body.dataset.tracePopupStateCode, "checking");
  assert.doesNotMatch(h.document.getElementById("popup-earned-heading").textContent, /Saving/);
  assert.match(h.document.getElementById("popup-earned-record-label").textContent, /Checking your Library/);
  assert.equal(h.document.getElementById("popup-earned-pin").hidden, true);
});

const DESKTOP_ARCHIVE_ACCESS = [{ site: "all", label: "AO3 and FanFiction.net", origins: [
  "https://archiveofourown.org/*", "https://*.archiveofourown.org/*", "https://archiveofourown.gay/*", "https://*.archiveofourown.gay/*", "https://archive.transformativeworks.org/*",
  "https://www.fanfiction.net/*", "https://m.fanfiction.net/*", "https://www.tracefiction.com/*", "https://api.tracefiction.com/*",
] }];
for (const promiseRuntime of [true, false]) {
  test(`missing host access is explained first and asked on click (${promiseRuntime})`, async () => {
    const h = createPopupHarness({ sessionMode: "kernel", promiseRuntime,
      archiveAccess: DESKTOP_ARCHIVE_ACCESS, grantedOrigins: [],
      sessionSnapshot: { state: "connected", reason: "none" },
    });
    await flush();
    const button = h.document.getElementById("popup-host-access-allow");
    assert.equal(h.document.getElementById("popup-host-access").hidden, false);
    assert.equal(h.document.body.dataset.traceHostAccess, "missing");
    assert.equal(button.textContent, "Allow Trace on AO3 and FanFiction.net");
    assert.match(h.document.getElementById("popup-host-access-lead").textContent, /without opening this popup each time/);
    assert.equal(h.permissionRequests.length, 0);
    button.click();
    assert.equal(h.permissionRequests.length, 1, "request starts in the same click, before awaiting");
    assert.deepEqual(Array.from(h.permissionRequests[0].origins), DESKTOP_ARCHIVE_ACCESS[0].origins);
    assert.equal(h.closeCalled, true, "popup closes synchronously after starting the request");
    assert.deepEqual(h.hostLifecycle.slice(-2), ["request", "close"]);
    await flush();
    assert.equal(h.messages.some(message => message.type === "TRACE_ARCHIVE_HOST_ACCESS_REFRESH"), false, "grant recovery belongs to the background after popup destruction");
  });
  test(`denied host request closes and reopening offers Allow (${promiseRuntime})`, async () => {
    for (const permissionRequestError of [null, "user gesture rejected"]) {
      const h = createPopupHarness({ sessionMode: "kernel", promiseRuntime, archiveAccess: DESKTOP_ARCHIVE_ACCESS,
        permissionRequestResult: false, permissionRequestError });
      await flush(); h.document.getElementById("popup-host-access-allow").click(); await flush();
      assert.equal(h.document.getElementById("popup-host-access").hidden, false);
      assert.equal(h.closeCalled, true);
      const reopened = createPopupHarness({ sessionMode: "kernel", promiseRuntime, archiveAccess: DESKTOP_ARCHIVE_ACCESS, permissionRequestResult: false });
      await flush();
      assert.equal(reopened.document.getElementById("popup-host-access-allow").disabled, false);
      assert.equal(reopened.document.getElementById("popup-host-access").hidden, false);
    }
  });
  test(`popup closes before the permission prompt (${promiseRuntime})`, async () => {
    const h = createPopupHarness({ sessionMode: "kernel", promiseRuntime, archiveAccess: DESKTOP_ARCHIVE_ACCESS, deferredHostRequest: true });
    await flush(); h.document.getElementById("popup-host-access-allow").click();
    assert.equal(h.closeCalled, true);
    assert.deepEqual(h.hostLifecycle.slice(-2), ["request", "close"]);
    h.finishHostRequest(true); await flush();
    assert.equal(h.messages.some(message => message.type === "TRACE_ARCHIVE_HOST_ACCESS_REFRESH"), false);
  });
}
test("granted desktop hosts and Safari keep their normal popup", async () => {
  for (const userAgent of ["Firefox/145.0", "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)"]) {
    const h = createPopupHarness({ sessionMode: "kernel", promiseRuntime: true, archiveAccess: DESKTOP_ARCHIVE_ACCESS,
      grantedOrigins: DESKTOP_ARCHIVE_ACCESS.flatMap(item => item.origins), userAgent });
    await flush(); assert.equal(h.document.getElementById("popup-host-access").hidden, true);
    assert.equal(h.permissionRequests.length, 0);
  }
});
test("presence reconnects after a worker restart while open", async () => {
  const h = createPopupHarness({ sessionMode: "kernel", archiveAccess: DESKTOP_ARCHIVE_ACCESS });
  await flush();
  const connections = () => h.hostLifecycle.filter(item => item === "trace-archive-access-popup").length;
  assert.equal(connections(), 1);
  h.disconnectPopup(); h.runTimeouts();
  assert.equal(connections(), 2, "visible popup re-establishes presence");
  h.window.dispatchEvent(new h.window.Event("pagehide"));
  h.disconnectPopup(); h.runTimeouts();
  assert.equal(connections(), 2, "a closing popup never reconnects");
});
test("Safari's popup does not open a desktop presence port", async () => {
  const h = createPopupHarness({ sessionMode: "kernel", archiveAccess: DESKTOP_ARCHIVE_ACCESS,
    popupUrl: "safari-web-extension://trace/popup.html", grantedOrigins: DESKTOP_ARCHIVE_ACCESS[0].origins });
  await flush();
  assert.equal(h.hostLifecycle.length, 0);
});
test("a missing Trace site grant asks for the same sites as archives", async () => {
  for (const missing of ["https://www.tracefiction.com/*", "https://api.tracefiction.com/*"]) {
    const h = createPopupHarness({ sessionMode: "kernel", archiveAccess: DESKTOP_ARCHIVE_ACCESS,
      grantedOrigins: DESKTOP_ARCHIVE_ACCESS[0].origins.filter(origin => origin !== missing),
      activeTab: { id: 7, url: "https://www.fanfiction.net/s/99800123/1" } });
    await flush();
    const button = h.document.getElementById("popup-host-access-allow");
    assert.equal(button.textContent, "Allow Trace on AO3 and FanFiction.net");
    button.click(); await flush();
    assert.deepEqual(Array.from(h.permissionRequests[0].origins), DESKTOP_ARCHIVE_ACCESS[0].origins);
    assert.equal(h.permissionRequests.length, 1);
    assert.equal(h.closeCalled, true);
  }
});

const IOS_APP_UNLIMITED_URL = "traceauth://open?destination=unlimited";
const WEB_UPGRADE_URL = "https://tracefiction.com/?upgrade=1&source=extension_cap";

function libraryFullReaderHarness(options = {}, popupState = {}) {
  return createPopupHarness({
    sessionMode: "kernel",
    promiseRuntime: true,
    earnedPermissionOnboarding: true,
    grantedOrigins: [...FULL_EARNED_ORIGINS],
    storageState: { traceEarnedPermissionOnboardingV1: { completedAt: Date.now() - 5_000 } },
    sessionSnapshot: { state: "connected", accountId: "account-a", canExecuteAuthenticated: true, reason: "none" },
    popupState: {
      ok: true,
      authState: { state: "connected" },
      firstSaveSeen: true,
      libraryCount: 100,
      libraryLimit: 100,
      pro: false,
      capacity: { blocked: true, prompt: false },
      activeTab: { kind: "supported_story", site: "ao3", canImport: true },
      activeWork: null,
      autoTrackEnabled: true,
      ...popupState,
    },
    ...options,
  });
}

test("full-Library view names the limit once", async () => {
  const h = libraryFullReaderHarness({}, { libraryCount: 50, libraryLimit: 50 });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
  assert.equal(h.document.body.dataset.tracePopupStateCode, "library-full");
  assert.equal(h.document.getElementById("popup-earned-heading").textContent, "Your Library is full");
  assert.equal(
    h.document.getElementById("popup-earned-lead").textContent,
    "Free holds 50 stories, and nothing you’ve saved is removed. To add more, remove a story or get Trace Unlimited. This story wasn’t added.",
  );
});

test("full Library shows no size until the account reports one", async () => {
  const h = libraryFullReaderHarness({}, { libraryLimit: null });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
  assert.equal(
    h.document.getElementById("popup-earned-lead").textContent,
    "Nothing you’ve saved is removed. To add more, remove a story or get Trace Unlimited. This story wasn’t added.",
  );
});

for (const device of [
  { name: "iPhone", userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148" },
  { name: "iPad with a desktop user agent", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15", maxTouchPoints: 5 },
  { name: "iPad reported by Safari's platform info", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15", platformOs: "ios" },
]) {
  test(`See Trace Unlimited opens the app sheet on ${device.name}`, async () => {
    const h = libraryFullReaderHarness(device);
    for (let attempt = 0; attempt < 8; attempt += 1) await flush();
    assert.equal(h.document.body.dataset.tracePopupStateCode, "library-full");
    const primary = h.document.getElementById("popup-earned-primary");
    assert.equal(primary.textContent, "See Trace Unlimited");
    primary.click();
    for (let attempt = 0; attempt < 4; attempt += 1) await flush();
    assert.deepEqual(h.createdTabs, [], "an app link never leaves a new tab behind");
    assert.deepEqual(h.updatedTabs, [{ tabId: 7, url: IOS_APP_UNLIMITED_URL }]);
  });
}

test("See Trace Unlimited uses the web plan page on desktop", async () => {
  const h = libraryFullReaderHarness({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", platformOs: "mac" });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
  h.document.getElementById("popup-earned-primary").click();
  for (let attempt = 0; attempt < 4; attempt += 1) await flush();
  assert.deepEqual(h.createdTabs, [WEB_UPGRADE_URL]);
});

test("full-Library Unlimited action routes by platform", async () => {
  for (const [userAgent, expected] of [
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X)", IOS_APP_UNLIMITED_URL],
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/141.0", WEB_UPGRADE_URL],
  ]) {
    const connected = { state: "connected", message: "Connected" };
    const h = createPopupHarness({
      userAgent,
      storageState: { traceAuthState: connected, traceFirstSaveSeen: true, traceLibraryCount: 100 },
      popupState: { pro: false, authState: connected, firstSaveSeen: true, libraryCount: 100, libraryLimit: 100,
        capacity: { blocked: true, prompt: false }, activeTab: { kind: "supported_story", site: "ao3" } },
    });
    await flush();
    assert.equal(h.document.getElementById("popup-cta").textContent, "See Trace Unlimited");
    assert.equal(h.document.getElementById("popup-cta").dataset.externalUrl, expected);
  }
});

function libraryFullSheetHarness(options = {}) {
  const connected = { state: "connected", message: "Connected" };
  return createPopupHarness({
    storageState: { traceAuthState: connected, traceFirstSaveSeen: true, traceLibraryCount: 100 },
    popupState: { pro: false, authState: connected, firstSaveSeen: true, libraryCount: 100, libraryLimit: 100,
      capacity: { blocked: true, prompt: false }, activeTab: { kind: "supported_story", site: "ao3" } },
    ...options,
  });
}

const MAC_WEBKIT_USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15";

for (const [name, options, expected] of [
  ["an iPad known only from Safari's platform info",
    { userAgent: MAC_WEBKIT_USER_AGENT, platformOs: "ios", maxTouchPoints: 0 }, IOS_APP_UNLIMITED_URL],
  ["Safari without a platform report",
    { userAgent: MAC_WEBKIT_USER_AGENT, maxTouchPoints: 0 }, IOS_APP_UNLIMITED_URL],
  ["Safari on a Mac", { userAgent: MAC_WEBKIT_USER_AGENT, platformOs: "mac" }, WEB_UPGRADE_URL],
  ["Chrome without a platform report",
    { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/141.0" }, WEB_UPGRADE_URL],
]) {
  test(`full-Library Unlimited action waits for the platform on ${name}`, async () => {
    const h = libraryFullSheetHarness(options);
    const cta = h.document.getElementById("popup-cta");
    cta.click();
    for (let attempt = 0; attempt < 4; attempt += 1) await flush();
    assert.equal(cta.textContent, "See Trace Unlimited");
    if (expected === IOS_APP_UNLIMITED_URL) {
      assert.deepEqual(h.createdTabs, []);
      assert.deepEqual(h.updatedTabs, [{ tabId: 7, url: expected }]);
    } else {
      assert.deepEqual(h.createdTabs, [expected]);
      assert.deepEqual(h.updatedTabs, [], "a web page never replaces the reader's page");
    }
  });
}

test("Free plan line shows the count and an 80% heads-up", () => {
  const h = createPopupHarness();
  const raw = (args) => JSON.parse(JSON.stringify(h.evaluate(`freePlanLine(${JSON.stringify(args)})`)));
  const line = (args) => raw({ limit: 100, ...args });
  const now = 1_800_000_000_000;
  assert.equal(raw({ pro: false, libraryCount: 64, now }), null);
  assert.equal(raw({ pro: false, libraryCount: 64, limit: null, now }), null);
  assert.deepEqual(raw({ pro: false, libraryCount: 40, limit: 50, now }),
    { text: "You’ve saved 40 of 50 stories. Trace Unlimited has no story limit.", headsUp: true, nearLimit: true });
  assert.deepEqual(raw({ pro: false, libraryCount: 12, limit: 50, now }),
    { text: "12 of 50 stories kept", headsUp: false, nearLimit: false });
  assert.equal(line({ pro: true, libraryCount: 64, now }), null);
  assert.equal(line({ pro: null, libraryCount: 64, now }), null);
  assert.equal(line({ pro: false, libraryCount: null, now }), null);
  assert.deepEqual(line({ pro: false, libraryCount: 64, now }),
    { text: "64 of 100 stories kept", headsUp: false, nearLimit: false });
  assert.deepEqual(line({ pro: false, libraryCount: 80, headsUpShownAt: null, now }),
    { text: "You’ve saved 80 of 100 stories. Trace Unlimited has no story limit.", headsUp: true, nearLimit: true });
  assert.equal(line({ pro: false, libraryCount: 92, headsUpShownAt: now - 60_000, now }).headsUp, true);
  assert.deepEqual(line({ pro: false, libraryCount: 92, headsUpShownAt: now - 25 * 3_600_000, now }),
    { text: "92 of 100 stories kept", headsUp: false, nearLimit: true });
  assert.deepEqual(line({ pro: false, libraryCount: 100, now }),
    { text: "100 of 100 stories kept", headsUp: false, nearLimit: false });
  assert.equal(line({ pro: false, libraryCount: 79, limit: 100, now }).headsUp, false);
});

function savedStoryReaderHarness({ libraryCount, libraryLimit = 100, pro = false, storageState = {} }) {
  return createPopupHarness({
    sessionMode: "kernel",
    promiseRuntime: true,
    earnedPermissionOnboarding: true,
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
    grantedOrigins: [...FULL_EARNED_ORIGINS],
    storageState: { traceEarnedPermissionOnboardingV1: { completedAt: Date.now() - 5_000 }, ...storageState },
    sessionSnapshot: { state: "connected", accountId: "account-a", canExecuteAuthenticated: true, reason: "none" },
    popupState: {
      ok: true,
      authState: { state: "connected" },
      firstSaveSeen: true,
      libraryCount,
      libraryLimit,
      pro,
      activeTab: { kind: "supported_story", site: "ao3", canImport: true },
      activeWork: { status: "saved", entry: { status: "READING", canonicalReaderStatus: "READING" } },
      autoTrackEnabled: true,
    },
  });
}

test("reader view shows the Free count on a saved story", async () => {
  const free = savedStoryReaderHarness({ libraryCount: 64 });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
  assert.equal(free.document.body.dataset.tracePopupStateCode, "in-library");
  const plan = free.document.getElementById("popup-earned-plan");
  assert.equal(plan.hidden, false);
  assert.equal(plan.textContent, "64 of 100 stories kept");
  assert.equal(free.store.traceFreeLimitHeadsUpV1, undefined);

  const smaller = savedStoryReaderHarness({ libraryCount: 12, libraryLimit: 50 });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
  assert.equal(smaller.document.getElementById("popup-earned-plan").textContent, "12 of 50 stories kept");

  const unknown = savedStoryReaderHarness({ libraryCount: 64, libraryLimit: null });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
  assert.equal(unknown.document.body.dataset.tracePopupStateCode, "in-library");
  assert.equal(unknown.document.getElementById("popup-earned-plan").hidden, true);

  const unlimited = savedStoryReaderHarness({ libraryCount: 640, pro: true });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
  assert.equal(unlimited.document.body.dataset.tracePopupStateCode, "in-library");
  assert.equal(unlimited.document.getElementById("popup-earned-plan").hidden, true);
});

test("80% heads-up is recorded once and then shows the plain count", async () => {
  const first = savedStoryReaderHarness({ libraryCount: 84 });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
  const plan = first.document.getElementById("popup-earned-plan");
  assert.equal(plan.textContent, "You’ve saved 84 of 100 stories. Trace Unlimited has no story limit.");
  assert.equal(plan.dataset.headsUp, "true");
  const shownAt = first.store.traceFreeLimitHeadsUpV1?.shownAt;
  assert.ok(Number.isSafeInteger(shownAt));

  const sameDay = savedStoryReaderHarness({ libraryCount: 85,
    storageState: { traceFreeLimitHeadsUpV1: { shownAt } } });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
  assert.equal(sameDay.document.getElementById("popup-earned-plan").dataset.headsUp, "true");
  assert.equal(sameDay.store.traceFreeLimitHeadsUpV1.shownAt, shownAt);

  const later = savedStoryReaderHarness({ libraryCount: 86,
    storageState: { traceFreeLimitHeadsUpV1: { shownAt: Date.now() - 2 * 86_400_000 } } });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
  assert.equal(later.document.getElementById("popup-earned-plan").textContent, "86 of 100 stories kept");

  const madeRoom = savedStoryReaderHarness({ libraryCount: 40,
    storageState: { traceFreeLimitHeadsUpV1: { shownAt: Date.now() - 2 * 86_400_000 } } });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
  assert.equal(madeRoom.document.getElementById("popup-earned-plan").textContent, "40 of 100 stories kept");
  assert.equal(madeRoom.store.traceFreeLimitHeadsUpV1, null);
});

test("Trace is on sheet shows the Free count on desktop", async () => {
  const connected = { state: "connected", message: "Connected" };
  const h = createPopupHarness({
    storageState: { traceAuthState: connected, traceFirstSaveSeen: true, traceLibraryCount: 64 },
    popupState: { pro: false, authState: connected, firstSaveSeen: true, libraryCount: 64, libraryLimit: 100,
      activeTab: { kind: "supported_story", site: "ao3", canImport: true } },
  });
  for (let attempt = 0; attempt < 4; attempt += 1) await flush();
  assert.equal(h.document.body.dataset.tracePopupState, "connected_saved");
  const plan = h.document.getElementById("popup-plan");
  assert.equal(plan.hidden, false);
  assert.equal(plan.textContent, "64 of 100 stories kept");
});

const IPHONE_USER_AGENT =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148";
const LISTING = { kind: "supported_archive", site: "ao3", canImport: true };
const STORY = { kind: "supported_story", site: "ao3", canImport: true };
const SAVED_STORY = { status: "saved", entry: { entryId: "00000000-0000-4000-8000-000000000123",
  status: "READING", canonicalReaderStatus: "READING", chapters: { current: 3, total: 3 } } };
const HANDOFF_ID = "00000000-0000-4000-8000-000000000001";

function isDisplayed(h, element) {
  for (let node = element; node && node.nodeType === 1; node = node.parentElement) {
    if (h.window.getComputedStyle(node).display === "none") return false;
  }
  return Boolean(element && element.isConnected);
}

async function iosReaderImportHarness(popupState = {}, options = {}) {
  const h = createPopupHarness({
    sessionMode: "kernel",
    promiseRuntime: true,
    earnedPermissionOnboarding: true,
    userAgent: IPHONE_USER_AGENT,
    popupUrl: "safari-web-extension://trace/popup.html",
    grantedOrigins: [...FULL_EARNED_ORIGINS],
    storageState: { traceEarnedPermissionOnboardingV1: { completedAt: Date.now() - 5_000 } },
    sessionSnapshot: { state: "connected", accountId: "account-a", canExecuteAuthenticated: true, reason: "none" },
    activeTab: { id: 7, url: "https://archiveofourown.org/users/kympton_parsonage/readings" },
    popupState: {
      ok: true,
      authState: { state: "connected" },
      firstSaveSeen: true,
      libraryCount: 12,
      libraryLimit: 100,
      pro: false,
      capacity: null,
      activeTab: LISTING,
      activeWork: null,
      autoTrackEnabled: true,
      nativeImport: true,
      ...popupState,
    },
    ...options,
  });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
  return h;
}

function importTriggers(h) {
  return h.messages.filter(({ type }) => type === "TRACE_IMPORT_TRIGGER")
    .map((message) => JSON.stringify(message));
}
const ONE_IMPORT = ['{"type":"TRACE_IMPORT_TRIGGER"}'];

// The imports sit one push away, under "Add stories to Trace".
function openAddStories(h) {
  const row = h.document.getElementById("popup-earned-add-row");
  assert.equal(isDisplayed(h, row), true, "Add stories to Trace is offered");
  row.click();
  assert.equal(h.document.body.dataset.traceReaderView, "add-stories");
  assert.equal(h.document.getElementById("popup-earned-settings-title").textContent, "Add stories to Trace");
  return row;
}

test("iPhone reader view offers Import on a listing", async () => {
  const h = await iosReaderImportHarness({}, {
    importResponse: { ok: true, state: "ready_to_open", handoffID: HANDOFF_ID,
      expiresAtMs: Date.now() + 600_000, snapshot: { state: "connected" } },
  });
  assert.equal(h.document.body.dataset.traceReaderView, "true");
  assert.equal(h.document.body.dataset.tracePopupStateCode, "on-list");
  assert.equal(h.window.getComputedStyle(h.document.querySelector(".popup-actions")).display, "none");

  const button = h.document.getElementById("popup-import");
  assert.equal(isDisplayed(h, button), false, "the list page itself shows no import tools");
  const open = h.document.getElementById("popup-earned-open");
  assert.equal(isDisplayed(h, open), true);
  assert.equal(open.textContent, "Open Trace");
  const settings = h.document.getElementById("popup-earned-settings-row");
  assert.equal(isDisplayed(h, settings), true);
  const row = h.document.getElementById("popup-earned-add-row");
  assert.ok(open.compareDocumentPosition(row) & h.window.Node.DOCUMENT_POSITION_FOLLOWING, "Open Trace comes first");
  assert.ok(row.compareDocumentPosition(settings) & h.window.Node.DOCUMENT_POSITION_FOLLOWING,
    "Add stories sits above Settings");
  assert.equal(h.document.getElementById("popup-earned-primary").hidden, true, "Import is not made the task");
  openAddStories(h);
  assert.equal(isDisplayed(h, settings), false);
  assert.equal(button.textContent.trim(), "Import from this page");
  assert.equal(button.hidden, false);
  assert.equal(button.disabled, false);
  assert.equal(isDisplayed(h, button), true, "the control is displayed, not only un-hidden");
  assert.equal(isDisplayed(h, h.document.getElementById("popup-import-open-tabs")), true);

  assert.deepEqual(importTriggers(h), []);
  button.click();
  for (let attempt = 0; attempt < 4; attempt += 1) await flush();
  assert.deepEqual(importTriggers(h), ONE_IMPORT);

  const link = h.document.getElementById("popup-import-open-native");
  assert.equal(button.hidden, true);
  assert.equal(link.textContent, "Open in Trace");
  assert.equal(isDisplayed(h, link), true);
  assert.equal(link.getAttribute("href"), `traceauth://open?destination=library-import&handoff=${HANDOFF_ID}`);
  assert.deepEqual(h.createdTabs, [], "nothing opens without the reader's own tap");
  assert.deepEqual(h.updatedTabs, [], "nothing opens without the reader's own tap");
  link.click();
  for (let attempt = 0; attempt < 4; attempt += 1) await flush();
  assert.deepEqual(h.createdTabs, []);
  assert.deepEqual(h.updatedTabs, [{ tabId: 7, url: `traceauth://open?destination=library-import&handoff=${HANDOFF_ID}` }]);
  assert.equal(h.closeCalled, false);

  h.document.getElementById("popup-earned-settings-back").click();
  assert.equal(h.document.body.dataset.traceReaderView, "true");
  assert.equal(isDisplayed(h, settings), true);
  assert.equal(isDisplayed(h, link), false);
  assert.equal(h.document.activeElement, row, "Back returns to the row that opened it");
});

test("iPhone list page opens the Library in Trace", async () => {
  const h = await iosReaderImportHarness();
  h.document.getElementById("popup-earned-open").click();
  for (let attempt = 0; attempt < 4; attempt += 1) await flush();
  assert.deepEqual(h.updatedTabs, [{ tabId: 7, url: "traceauth://open?destination=library" }]);
});

test("iPhone saved story offers Open in Trace, not the imports", async () => {
  const h = await iosReaderImportHarness({ activeTab: STORY, activeWork: SAVED_STORY },
    { activeTab: { id: 7, url: "https://archiveofourown.org/works/99055501/chapters/990777003" } });
  assert.equal(h.document.body.dataset.tracePopupStateCode, "in-library");
  const open = h.document.getElementById("popup-earned-open");
  assert.equal(isDisplayed(h, open), true);
  assert.equal(open.textContent, "Open in Trace");
  for (const id of ["popup-earned-add-row", "popup-import", "popup-import-open-tabs"]) {
    assert.equal(isDisplayed(h, h.document.getElementById(id)), false, `${id} is not on a saved story`);
  }
  open.click();
  for (let attempt = 0; attempt < 4; attempt += 1) await flush();
  assert.deepEqual(h.updatedTabs, [{ tabId: 7,
    url: "traceauth://open?destination=story&entryId=00000000-0000-4000-8000-000000000123" }]);

  // Settings still reaches the imports, without "Import from this page" for a saved story.
  h.document.getElementById("popup-earned-settings-row").click();
  assert.equal(h.document.body.dataset.traceReaderView, "settings");
  const settingsRow = h.document.getElementById("popup-settings-add-row");
  assert.equal(isDisplayed(h, settingsRow), true);
  settingsRow.click();
  assert.equal(h.document.body.dataset.traceReaderView, "add-stories");
  assert.equal(isDisplayed(h, h.document.getElementById("popup-import")), false);
  assert.equal(isDisplayed(h, h.document.getElementById("popup-import-open-tabs")), true);
  h.document.getElementById("popup-earned-settings-back").click();
  assert.equal(h.document.body.dataset.traceReaderView, "settings", "Back returns to Settings");
  assert.equal(h.document.activeElement, settingsRow);
});

for (const page of [
  { name: "a listing, History or Bookmarks page", state: {}, code: "on-list" },
  { name: "a listing before the first story is saved", state: { firstSaveSeen: false, libraryCount: 0 }, code: "open-a-story" },
  { name: "a FanFiction.net listing", state: { activeTab: { kind: "supported_archive", site: "ffn", canImport: true } },
    code: "on-list" },
]) {
  test(`iPhone reader view shows Import on ${page.name} when the app has it`, async () => {
    const on = await iosReaderImportHarness(page.state, page.options);
    assert.equal(on.document.body.dataset.tracePopupStateCode, page.code);
    openAddStories(on);
    const button = on.document.getElementById("popup-import");
    assert.equal(button.textContent.trim(), "Import from this page");
    assert.equal(isDisplayed(on, button), true);
    button.click();
    for (let attempt = 0; attempt < 4; attempt += 1) await flush();
    assert.deepEqual(importTriggers(on), ONE_IMPORT);

    for (const nativeImport of [false, undefined]) {
      const off = await iosReaderImportHarness({ ...page.state, nativeImport }, page.options);
      assert.equal(off.document.body.dataset.tracePopupStateCode, page.code);
      assert.equal(isDisplayed(off, off.document.getElementById("popup-earned-add-row")), false,
        "with nothing to add, there is no Add stories row");
      const hiddenButton = off.document.getElementById("popup-import");
      assert.equal(isDisplayed(off, hiddenButton), false, "a build without the Trace app's Import shows no control");
      assert.equal(isDisplayed(off, off.document.getElementById("popup-import-open-native")), false);
      hiddenButton.click();
      for (let attempt = 0; attempt < 4; attempt += 1) await flush();
      assert.deepEqual(importTriggers(off), [], "and can start nothing");
    }
  });
}

for (const page of [
  { name: "another website", state: { activeTab: { kind: "unsupported" } }, code: "other-site" },
  { name: "an archive sign-in page", state: { activeTab: { kind: "blocked_archive", site: "ao3", canImport: false } },
    code: "on-list" },
  { name: "a story still being saved", state: { activeTab: STORY }, code: null },
  { name: "a story with automatic saving off", state: { activeTab: STORY, autoTrackEnabled: false }, code: "auto-save-off" },
  { name: "a full Library", state: { capacity: { blocked: true, prompt: false }, libraryCount: 100 }, code: "library-full" },
  { name: "a page that lost its connection to Trace", state: {}, code: "reconnect-page",
    options: { defaultTabResponse: { ok: false, error: "page_unavailable" } } },
]) {
  test(`Import is not offered in the iPhone reader view on ${page.name}`, async () => {
    const h = await iosReaderImportHarness(page.state, page.options);
    if (page.code === "reconnect-page") {
      // Trace asks the page again by itself before saying it lost it.
      h.runTimeouts();
      for (let attempt = 0; attempt < 8; attempt += 1) await flush();
    }
    if (page.code) assert.equal(h.document.body.dataset.tracePopupStateCode, page.code);
    const button = h.document.getElementById("popup-import");
    assert.equal(isDisplayed(h, button), false);
    assert.equal(isDisplayed(h, h.document.getElementById("popup-import-open-native")), false);
    button.click();
    for (let attempt = 0; attempt < 4; attempt += 1) await flush();
    assert.deepEqual(importTriggers(h), []);
  });
}

test("no iPhone reader Import on the Settings page itself or when disconnected", async () => {
  const h = await iosReaderImportHarness();
  const button = h.document.getElementById("popup-import");
  openAddStories(h);
  assert.equal(isDisplayed(h, button), true);
  h.document.getElementById("popup-earned-settings-back").click();
  h.document.getElementById("popup-earned-settings-row").click();
  assert.equal(h.document.body.dataset.traceReaderView, "settings");
  assert.equal(isDisplayed(h, button), false);
  assert.equal(isDisplayed(h, h.document.getElementById("popup-settings-add-row")), true);
  h.document.getElementById("popup-earned-settings-back").click();
  assert.equal(h.document.body.dataset.traceReaderView, "true");
  assert.equal(isDisplayed(h, button), false);
  assert.equal(isDisplayed(h, h.document.getElementById("popup-settings-add-row")), false);

  const signedOut = await iosReaderImportHarness({}, {
    sessionSnapshot: { state: "signed_out", accountId: null, canExecuteAuthenticated: false, reason: "none" },
  });
  assert.equal(signedOut.document.body.dataset.traceReaderView, "link");
  assert.equal(isDisplayed(signedOut, signedOut.document.getElementById("popup-import")), false);
});

test("failed iPhone reader import says so and can retry", async () => {
  const response = { ok: false, error: "collect_failed" };
  const h = await iosReaderImportHarness({}, { importResponse: response });
  openAddStories(h);
  const button = h.document.getElementById("popup-import");
  const help = h.document.getElementById("popup-import-recovery-help");
  button.click();
  for (let attempt = 0; attempt < 4; attempt += 1) await flush();
  assert.equal(button.textContent, "Import failed. Try again.");
  assert.equal(button.disabled, false);
  assert.equal(isDisplayed(h, button), true);
  assert.equal(isDisplayed(h, help), true);
  assert.equal(help.textContent, "Reload this page. If importing still fails, restart Safari and reopen the page.");

  response.error = "native_import_unavailable";
  button.click();
  for (let attempt = 0; attempt < 4; attempt += 1) await flush();
  assert.equal(button.textContent, "Import unavailable. Try again.");
  assert.equal(help.hidden, true);
  assert.equal(importTriggers(h).length, 2);
});

test("the ordinary popup keeps its Import control and labels", async () => {
  const h = createPopupHarness({
    sessionMode: "kernel",
    sessionSnapshot: { state: "connected", reason: "none", canExecuteAuthenticated: true },
    popupState: { ok: true, authState: { state: "connected" }, firstSaveSeen: true, activeTab: LISTING },
  });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
  const button = h.document.getElementById("popup-import");
  assert.equal(h.document.body.dataset.traceReaderView, undefined);
  assert.equal(button.parentElement.className, "popup-actions");
  assert.equal(button.textContent, "Import this page");
  assert.equal(isDisplayed(h, button), true);
  button.click();
  assert.deepEqual(importTriggers(h), ONE_IMPORT);
});

test("still-waiting state says keep reading and when to reload", async () => {
  const { h, popupState, pageRan } = setupPopupOnStory({ sessionSnapshotResponses: [] });
  popupState.authState = { state: "connected", accountId: "account-a", canExecuteAuthenticated: true, reason: "none" };
  await settle(h);
  pageRan();
  await settle(h, 12);
  assert.equal(h.document.getElementById("popup-earned-heading").textContent, "Saving this story…");

  h.runTimeouts();
  await settle(h, 12);
  assert.equal(h.document.body.dataset.tracePopupStateCode, "still-saving");
  assert.equal(h.document.getElementById("popup-earned-heading").textContent, "Still saving…");
  assert.equal(h.document.getElementById("popup-earned-lead").textContent,
    "Keep reading. If it’s not in your Library in a minute, reload this page.");
  h.runTimeouts();
  await settle(h);
  const announced = h.document.getElementById("popup-earned-result").textContent;
  assert.equal(announced, "Still saving. Keep reading. If it’s not in your Library in a minute, reload this page.");
  assert.doesNotMatch(earnedText(h) + announced, /Nothing to redo/);
  assert.equal(h.document.getElementById("popup-earned-primary").textContent, "Keep reading");
  assert.equal(h.document.getElementById("popup-earned-secondary").textContent, "Check again");
});

for (const page of [
  { name: "FanFiction.net", url: "https://m.fanfiction.net/s/99804821/1/The-Long-Way-Round", site: "ffn", byline: "rosings_park · FanFiction.net" },
  { name: "AO3", url: "https://archiveofourown.org/works/99800123", site: "ao3", byline: "rosings_park · AO3" },
]) {
  test(`setup finish shows a story saved earlier as saved on ${page.name}`, async () => {
    const h = createPopupHarness({
      sessionMode: "kernel",
      promiseRuntime: true,
      earnedPermissionOnboarding: true,
      userAgent: IPHONE_UA,
      activeTab: { id: 7, url: page.url },
      grantedOrigins: [...FULL_EARNED_ORIGINS],
      storageState: { traceArchiveReadiness: { lastArchiveSeenAt: Date.now() - 500 } },
      sessionSnapshot: { state: "connected", accountId: "account-a", canExecuteAuthenticated: true, reason: "none" },
      popupState: {
        ok: true,
        authState: { state: "connected", accountId: "account-a", canExecuteAuthenticated: true, reason: "none" },
        firstSaveSeen: true,
        libraryCount: 1,
        libraryLimit: 100,
        activeTab: { kind: "supported_story", site: page.site, canImport: true },
        activeWork: { workKey: "story", status: "saved", entry: { canonicalReaderStatus: "SAVED" }, syncVersion: "v1" },
        autoTrackEnabled: true,
        nativeImport: true,
      },
      tabResponse: (message) => message.type === "TRACE_STORY_IDENTITY_GET"
        ? { ok: true, title: "The Long Way Round", author: "rosings_park", site: page.site }
        : undefined,
    });
    await settle(h, 16);

    assert.ok(h.store.traceEarnedPermissionOnboardingV1.completedAt > 0, "setup finished in this popup");
    assert.equal(h.document.body.dataset.tracePopupStateCode, "story-saved");
    assert.equal(h.document.getElementById("popup-earned-kicker-text").textContent, "Already in your Library");
    assert.equal(h.document.getElementById("popup-earned-kicker-icon").childElementCount, 0, "with no tick");
    h.advance(0);
    await flush();
    assert.match(h.document.getElementById("popup-earned-result").textContent, /^Already in your Library/, "and says so aloud");
    assert.equal(h.document.getElementById("popup-earned-heading").textContent, "The Long Way Round");
    assert.equal(h.document.getElementById("popup-earned-record-byline").textContent, page.byline);
    assert.match(h.document.getElementById("popup-earned-lead").textContent, /Trace will update your chapter as you read\. Find it in your Library in the Trace app\./);
    assert.equal(h.document.getElementById("popup-earned-primary").textContent, "Keep reading");
    assert.equal(isDisplayed(h, h.document.getElementById("popup-import")), false, "the confirmation is one thing");
    assert.equal(h.store.traceSavedNoteFirstStoryShownV1, true, "the page note need not repeat it");
    assert.ok(h.tabMessages.some(({ message }) => message.type === "TRACE_SAVED_NOTE_DISMISS"));
  });
}

test("later popup on a saved story opens the everyday view", async () => {
  const h = createPopupHarness({
    sessionMode: "kernel",
    promiseRuntime: true,
    earnedPermissionOnboarding: true,
    userAgent: IPHONE_UA,
    activeTab: { id: 7, url: "https://m.fanfiction.net/s/99804821/1/The-Long-Way-Round" },
    grantedOrigins: [...FULL_EARNED_ORIGINS],
    storageState: {
      traceEarnedPermissionOnboardingV1: { completedAt: Date.now() - 60_000 },
      traceArchiveReadiness: { lastArchiveSeenAt: Date.now() - 500 },
    },
    sessionSnapshot: { state: "connected", accountId: "account-a", canExecuteAuthenticated: true, reason: "none" },
    popupState: {
      ok: true,
      authState: { state: "connected", accountId: "account-a", canExecuteAuthenticated: true, reason: "none" },
      firstSaveSeen: true,
      activeTab: { kind: "supported_story", site: "ffn", canImport: true },
      activeWork: { workKey: "ffn:99804821", status: "saved", entry: { canonicalReaderStatus: "SAVED" }, syncVersion: "v1" },
      autoTrackEnabled: true,
    },
    tabResponse: namedStory,
  });
  await settle(h, 16);
  assert.equal(h.document.body.dataset.tracePopupStateCode, "in-library");
  assert.equal(h.document.getElementById("popup-earned-status-control").hidden, false);
});

test("unnamed saved story is confirmed without a made-up title", async () => {
  let named = false;
  const { h, popupState, pageRan } = setupPopupOnStory({
    sessionSnapshotResponses: [],
    tabResponse: (message) => {
      if (message.type !== "TRACE_STORY_IDENTITY_GET") return undefined;
      return named ? { ok: true, title: "The Long Way Round", author: "rosings_park", site: "ao3" } : { ok: false };
    },
  });
  popupState.authState = { state: "connected", accountId: "account-a", canExecuteAuthenticated: true, reason: "none" };
  await settle(h);
  pageRan();
  await settle(h, 12);
  popupState.activeWork = { workKey: "ao3:99800123", status: "saved", entry: { canonicalReaderStatus: "SAVED" }, syncVersion: "v1" };
  h.emitStorageChange({ traceAccountProjectionRevisionV1: { newValue: "r2" } });
  await settle(h, 12);

  const heading = h.document.getElementById("popup-earned-heading");
  assert.equal(h.document.body.dataset.tracePopupStateCode, "story-saved");
  assert.equal(heading.textContent, "Saved to your Library");
  assert.equal(h.document.getElementById("popup-earned-kicker").hidden, true, "the confirmation is not said twice");
  assert.equal(h.document.getElementById("popup-earned-record-byline").textContent, "AO3");
  assert.equal(h.document.getElementById("popup-earned-record-label").textContent, "Saved");
  h.runTimeouts();
  await settle(h, 12);
  const announced = h.document.getElementById("popup-earned-result").textContent;
  assert.equal(announced, "Saved to your Library. Trace will update your chapter as you read.");
  assert.doesNotMatch(earnedText(h) + announced, /Your story by|the author/);
  assert.notEqual(heading.textContent, "Your story");

  named = true;
  h.runTimeouts();
  await settle(h, 12);
  assert.equal(heading.textContent, "The Long Way Round");
  assert.equal(h.document.getElementById("popup-earned-kicker-text").textContent, "Saved to your Library");
  assert.equal(h.document.getElementById("popup-earned-record-byline").textContent, "rosings_park · AO3");
  h.runTimeouts();
  await settle(h);
  assert.equal(h.document.getElementById("popup-earned-result").textContent,
    "Saved to your Library: The Long Way Round by rosings_park. Trace will update your chapter as you read.");
});

test("missing title leaves the confirmation and stops asking", async () => {
  const { h, popupState, pageRan } = setupPopupOnStory({
    sessionSnapshotResponses: [],
    tabResponse: (message) => (message.type === "TRACE_STORY_IDENTITY_GET" ? { ok: false } : undefined),
  });
  popupState.authState = { state: "connected", accountId: "account-a", canExecuteAuthenticated: true, reason: "none" };
  popupState.activeWork = { workKey: "ao3:99800123", status: "saved", entry: { canonicalReaderStatus: "SAVED" }, syncVersion: "v1" };
  await settle(h);
  pageRan();
  await settle(h, 12);
  const identityAsks = () => h.tabMessages.filter(({ message }) => message.type === "TRACE_STORY_IDENTITY_GET").length;
  for (let round = 0; round < 6; round += 1) {
    h.runTimeouts();
    await settle(h, 12);
  }
  const asked = identityAsks();
  h.runTimeouts();
  await settle(h, 12);
  assert.equal(identityAsks(), asked, "the lookup is bounded");
  assert.match(h.document.getElementById("popup-earned-heading").textContent, /in your Library$/);
  assert.doesNotMatch(earnedText(h), /Your story by|the author/);
});

test("iPhone popup reports site access once per open", async () => {
  const h = iosLinkedPopupHarness([CONNECTED_REPLY]);
  await settle(h);
  assert.equal(
    JSON.stringify(h.messages.filter(({ type }) => type === "TRACE_ARCHIVE_ACCESS_REPORT")),
    JSON.stringify([{ type: "TRACE_ARCHIVE_ACCESS_REPORT" }]),
  );
  h.emitStorageChange({ traceArchiveReadiness: { newValue: { lastArchiveSeenAt: Date.now() } } });
  await settle(h);
  assert.equal(h.messages.filter(({ type }) => type === "TRACE_ARCHIVE_ACCESS_REPORT").length, 1);

  const lapsed = iosLinkedPopupHarness([CONNECTED_REPLY], { permissionContainsResult: false });
  await settle(lapsed);
  assert.equal(lapsed.document.body.dataset.tracePopupStateCode, "ask-on-story");
  assert.equal(lapsed.messages.filter(({ type }) => type === "TRACE_ARCHIVE_ACCESS_REPORT").length, 1);

  const desktop = createPopupHarness({ sessionMode: "kernel" });
  await settle(desktop);
  assert.equal(desktop.messages.some(({ type }) => type === "TRACE_ARCHIVE_ACCESS_REPORT"), false);
});

test("site home page keeps the open-a-story prompt after access", async () => {
  const h = createPopupHarness({
    sessionMode: "kernel",
    promiseRuntime: true,
    earnedPermissionOnboarding: true,
    userAgent: IPHONE_UA,
    activeTab: { id: 7, url: "https://archiveofourown.org/" },
    sessionSnapshot: { state: "connected", accountId: "account-a", canExecuteAuthenticated: true, reason: "none" },
    popupState: {
      ok: true,
      authState: { state: "connected", accountId: "account-a", canExecuteAuthenticated: true, reason: "none" },
      firstSaveSeen: false,
      activeTab: { kind: "supported_archive", site: "ao3", canImport: true },
      activeWork: null,
      autoTrackEnabled: true,
    },
  });
  await settle(h);
  h.document.getElementById("popup-earned-primary").click();
  await settle(h, 12);
  assert.equal(h.document.getElementById("popup-earned-heading").textContent, "Open a story to save it");

  h.emitStorageChange({ traceArchiveReadiness: { newValue: { lastArchiveSeenAt: Date.now() + 1_000 } } });
  await settle(h, 12);
  for (let round = 0; round < 3; round += 1) {
    h.runTimeouts();
    await settle(h, 12);
  }
  assert.equal(h.document.getElementById("popup-earned-heading").textContent, "Open a story to save it");
  assert.equal(h.document.getElementById("popup-earned-lead").textContent, "Trace saves any story you open on AO3 or FanFiction.net.");
  assert.doesNotMatch(earnedText(h), /Still saving|Saving this story/);
});

test("setup finish on an unsaved story says Saving", async () => {
  const h = createPopupHarness({
    sessionMode: "kernel",
    promiseRuntime: true,
    earnedPermissionOnboarding: true,
    userAgent: IPHONE_UA,
    activeTab: { id: 7, url: "https://archiveofourown.org/works/99800123" },
    grantedOrigins: [...FULL_EARNED_ORIGINS],
    storageState: { traceArchiveReadiness: { lastArchiveSeenAt: Date.now() - 500 } },
    sessionSnapshot: CONNECTED_AUTH,
    popupState: {
      ok: true,
      authState: CONNECTED_AUTH,
      firstSaveSeen: false,
      activeTab: { kind: "supported_story", site: "ao3", canImport: true },
      activeWork: null,
      autoTrackEnabled: true,
    },
    tabResponse: namedStory,
  });
  await settle(h, 16);
  assert.ok(h.store.traceEarnedPermissionOnboardingV1.completedAt > 0, "setup finished in this popup");
  assert.equal(h.document.body.dataset.tracePopupStateCode, "saving-story");
  assert.equal(earnedHeading(h), "Saving this story…");
  assert.doesNotMatch(earnedText(h), /Saved to your Library/);
  assert.equal(h.store.traceSavedNoteFirstStoryShownV1, undefined, "nothing was confirmed");
});

test("setup finish on a list page confirms no save", async () => {
  const h = createPopupHarness({
    sessionMode: "kernel",
    promiseRuntime: true,
    earnedPermissionOnboarding: true,
    userAgent: IPHONE_UA,
    activeTab: { id: 7, url: "https://archiveofourown.org/works" },
    grantedOrigins: [...FULL_EARNED_ORIGINS],
    storageState: { traceArchiveReadiness: { lastArchiveSeenAt: Date.now() - 500 } },
    sessionSnapshot: CONNECTED_AUTH,
    popupState: {
      ok: true,
      authState: CONNECTED_AUTH,
      firstSaveSeen: true,
      activeTab: { kind: "supported_story", site: "ao3", canImport: true },
      activeWork: { workKey: "ao3:99800123", status: "saved", entry: { canonicalReaderStatus: "SAVED" }, syncVersion: "v1" },
      autoTrackEnabled: true,
    },
    tabResponse: namedStory,
  });
  await settle(h, 16);
  assert.ok(h.store.traceEarnedPermissionOnboardingV1.completedAt > 0, "setup finished in this popup");
  assert.equal(h.document.body.dataset.tracePopupStateCode, "in-library");
  assert.equal(h.document.getElementById("popup-earned-kicker").hidden, true);
});

test("blank page title is retried a few times, then stops", async () => {
  const { h, popupState, pageRan } = setupPopupOnStory({
    sessionSnapshotResponses: [],
    tabResponse: (message) => (message.type === "TRACE_STORY_IDENTITY_GET"
      ? { ok: true, title: "   ", author: null, site: "ao3" } : undefined),
  });
  popupState.authState = CONNECTED_AUTH;
  popupState.activeWork = { workKey: "ao3:99800123", status: "saved", entry: { canonicalReaderStatus: "SAVED" }, syncVersion: "v1" };
  await settle(h);
  pageRan();
  await settle(h, 12);
  const asks = () => h.tabMessages.filter(({ message }) => message.type === "TRACE_STORY_IDENTITY_GET").length;
  const before = asks();
  for (const wait of [400, 1200, 2500]) await pass(h, wait);
  assert.equal(asks(), before + 3, "three more tries");
  await pass(h, 10 * 60_000);
  assert.equal(asks(), before + 3, "and then it stops");
  assert.match(earnedHeading(h), /in your Library$/);
  assert.notEqual(earnedHeading(h).trim(), "");
});

const FIRST_TAP_STORY = { title: "The Long Way", author: "someone", site: "AO3" };
const FIRST_TAP_ENTRY = { status: "READING", readerStatus: "READING", canonicalReaderStatus: "READING", chapters: { current: 3, total: 40 } };
const ALLOW_BUTTON = "Allow AO3 and FanFiction.net";
const RULE_LINE = "Tap Always Allow, not the blue Allow for One Day.";

function shownText(element) {
  if (!element || element.hidden || element.closest("[hidden]")) return null;
  const copy = element.cloneNode(true);
  for (const spoken of copy.querySelectorAll(".popup-earned-internal")) spoken.remove();
  return copy.textContent.trim().replace(/\s*\n\s*/g, "");
}

function spokenText(element) {
  return element?.querySelector(".popup-earned-internal")?.textContent ?? null;
}

async function openFirstTapPopup(options = {}) {
  const h = createPopupHarness({
    sessionMode: "kernel",
    promiseRuntime: true,
    earnedPermissionOnboarding: { registrationMode: "dynamic", firstTapSave: true },
    sessionSnapshot: { state: "connected", accountId: "account-a", canExecuteAuthenticated: true, reason: "none" },
    ...options,
  });
  for (let attempt = 0; attempt < 10; attempt += 1) await flush();
  const element = (id) => h.document.getElementById(id);
  const text = (id) => shownText(element(id));
  const shown = () => h.document.body.dataset.traceFirstTapState;
  const click = async (id) => {
    element(id).dispatchEvent(new h.window.MouseEvent("click", { bubbles: true, cancelable: true }));
    for (let attempt = 0; attempt < 4; attempt += 1) await flush();
  };
  const announced = async () => {
    h.advance(0);
    await flush();
    return element("popup-earned-result").textContent;
  };
  const sheet = () => ({
    state: shown(),
    kicker: text("popup-earned-kicker"),
    heading: text("popup-earned-heading"),
    body: text("popup-earned-lead"),
    record: text("popup-earned-record"),
    second: text("popup-earned-ask"),
    rule: text("popup-earned-rule"),
    primary: text("popup-earned-primary"),
    secondary: text("popup-earned-secondary"),
  });
  return { h, element, text, shown, click, announced, sheet };
}

test("first tap on a story asks the background to save it", async () => {
  const { h, element, text, shown, announced, sheet } = await openFirstTapPopup();
  assert.deepEqual(h.firstTap.commands, ["open"]);
  assert.deepEqual(h.firstTap.tabIds, [7], "it names the tab it was opened on");
  assert.deepEqual(sheet(), {
    state: "connecting", kicker: null, heading: "Connecting to your account…", body: null, record: null,
    second: null, rule: null, primary: null, secondary: null,
  });
  assert.equal(await announced(), "Connecting to your account.");
  assert.equal(element("popup-earned-heading-glyph").getAttribute("aria-hidden"), "true", "the progress mark is not read out");
  assert.deepEqual(h.permissionRequests, [], "no website question is raised by opening Trace");
  assert.deepEqual(h.injections, [], "the popup injects nothing itself");
  assert.deepEqual(h.reloads, []);

  h.firstTap.show({ state: "saving", workKey: "ao3:99800123", startedAt: 0 });
  assert.deepEqual(sheet(), {
    state: "saving", kicker: null, heading: "This story", body: null, record: "AO3Saving to your Library…",
    second: null, rule: null, primary: null, secondary: null,
  });
  assert.equal(await announced(), "Saving to your Library.");
  assert.equal(text("popup-earned-record-byline"), "AO3");
  assert.equal(spokenText(element("popup-earned-record-byline")), "on AO3.");
});

test("first tap states come from the background", async () => {
  for (const [provenance, state, words, glyph] of [
    ["saved_now", "saved", "Saved to your Library", true],
    ["already", "already-in-library", "Already in your Library", false],
    ["found", "in-library", "In your Library", true],
  ]) {
    const { h, element, shown, announced, sheet } = await openFirstTapPopup({
      storageState: { libraryOverlayCache: { entries: provenance === "saved_now" ? { "ao3:99800123": { entryId: "e" } } : {} } },
    });
    h.firstTap.show({ state: "confirmed", workKey: "ao3:99800123", provenance, mode: "bounded_manual", story: FIRST_TAP_STORY, entry: FIRST_TAP_ENTRY });
    assert.deepEqual(sheet(), savedWithAsk(state, words));
    assert.equal(element("popup-earned-kicker-icon").childElementCount, glyph ? 1 : 0);
    assert.equal(await announced(), `${words}. ${ASK_SPOKEN}`);
    h.advance(5_000);
    assert.deepEqual(sheet(), savedWithAsk(state, words), "nothing arrives later");
    assert.equal(shown(), state);
    assert.equal(element("popup-earned-primary").dataset.emphasis, "primary");
    assert.deepEqual(h.permissionRequests, [], "the ask asks Safari nothing by itself");
  }
});

test("first tap asks again after an update with the story record", async () => {
  const earlier = { grantAt: 1, registrationVersion: 2, promptResult: "granted", completedAt: 1 };
  const onboarding = { registrationMode: "dynamic", firstTapSave: true };
  const { h, element, announced, sheet } = await openFirstTapPopup({
    earnedPermissionOnboarding: onboarding,
    storageState: { traceEarnedPermissionOnboardingV1: earlier },
  });
  h.firstTap.show({ state: "confirmed", workKey: "ao3:99800123", provenance: "already", mode: "bounded_manual", story: FIRST_TAP_STORY, entry: FIRST_TAP_ENTRY });
  const drawn = sheet();
  assert.equal(drawn.state, "already-in-library-again");
  assert.equal(drawn.kicker, "Safari needs your OK again");
  assert.equal(drawn.heading, "Let Trace save by itself again");
  assert.equal(drawn.body, "After the update, Safari asks once more. It lists AO3 and FanFiction.net’s 5 addresses.");
  assert.match(drawn.record, /Reading/, "the record shows the story's real status");
  assert.equal(drawn.rule, RULE_LINE, "the rule line, directly above the main button");
  assert.equal(drawn.primary, ALLOW_BUTTON);
  assert.equal(drawn.secondary, "Not now");
  assert.equal(drawn.second, null);
  assert.equal(element("popup-earned-kicker-icon").childElementCount, 1, "an alert, not a check");
  assert.equal(element("popup-earned-kicker").nextElementSibling, element("popup-earned-record"), "the record comes under the kicker");
  assert.equal(await announced(),
    "Safari needs your OK again. Let Trace save by itself again. After the update, Safari asks once more. It lists AO3 and FanFiction.net’s 5 addresses.");
  assert.deepEqual(h.permissionRequests, [], "the ask asks Safari nothing by itself");

  const own = await openFirstTapPopup({
    earnedPermissionOnboarding: onboarding,
    storageState: { traceEarnedPermissionOnboardingV1: { ...earlier, registrationVersion: 3 } },
  });
  own.h.firstTap.show({ state: "confirmed", workKey: "ao3:99800123", provenance: "already", mode: "bounded_manual", story: FIRST_TAP_STORY, entry: FIRST_TAP_ENTRY });
  assert.deepEqual(own.sheet(), savedWithAsk("already-in-library", "Already in your Library"));
  const partial = await openFirstTapPopup({
    earnedPermissionOnboarding: onboarding,
    grantedOrigins: [FULL_EARNED_ORIGINS[0]],
    storageState: { traceEarnedPermissionOnboardingV1: earlier },
  });
  partial.h.firstTap.show({ state: "confirmed", workKey: "ao3:99800123", provenance: "already", mode: "bounded_manual", story: FIRST_TAP_STORY, entry: FIRST_TAP_ENTRY });
  assert.deepEqual(partial.sheet(), savedWithAsk("already-in-library", "Already in your Library"));
  const none = await openFirstTapPopup({ earnedPermissionOnboarding: onboarding });
  none.h.firstTap.show({ state: "confirmed", workKey: "ao3:99800123", provenance: "saved_now", mode: "bounded_manual", story: FIRST_TAP_STORY, entry: FIRST_TAP_ENTRY });
  assert.deepEqual(none.sheet(), savedWithAsk("saved", "Saved to your Library"));
});

test("first tap on an unnamed AO3 or FFN story invents no title", async () => {
  const unnamed = await openFirstTapPopup();
  unnamed.h.firstTap.show({ state: "confirmed", workKey: "ao3:99800123", provenance: "saved_now", mode: "bounded_manual", story: null, entry: { ...FIRST_TAP_ENTRY, chapters: null } });
  assert.deepEqual(unnamed.sheet(), savedWithAsk("saved", "Saved to your Library"));
  assert.equal(await unnamed.announced(), `Saved to your Library. ${ASK_SPOKEN}`);

  const ffn = await openFirstTapPopup({ activeTab: { id: 7, url: "https://www.fanfiction.net/s/99800123/2/" } });
  ffn.h.firstTap.show({
    state: "confirmed", workKey: "ffn:99800123", provenance: "saved_now", mode: "bounded_manual",
    story: { title: "A Quiet Harbour", author: "lyme_cobb", site: "FanFiction.net" },
    entry: { ...FIRST_TAP_ENTRY, chapters: { current: 2, total: null } },
  });
  assert.deepEqual(ffn.sheet(), savedWithAsk("saved", "Saved to your Library"));
});

test("first tap account states say only what is known", async () => {
  const { h, shown, click, sheet } = await openFirstTapPopup();
  const words = () => `${sheet().heading} ${sheet().body}`;
  h.firstTap.show({ state: "account_unknown", workKey: "ao3:99800123" });
  assert.deepEqual(sheet(), {
    state: "account-unreachable", kicker: null, heading: "Trace couldn’t connect",
    body: "Your Library hasn’t changed. Try again.", record: null, second: null, rule: null,
    primary: "Try again", secondary: null,
  });
  assert.doesNotMatch(words(), /sign in|Create an account|nothing was saved/i, "not known is never drawn as signed out");

  await click("popup-earned-primary");
  assert.deepEqual(h.firstTap.commands, ["open", "open"]);

  h.firstTap.answer({ view: { state: "account_missing", workKey: "ao3:99800123" } });
  assert.deepEqual(sheet(), {
    state: "account-missing", kicker: null, heading: "Open the Trace app first",
    body: "Safari doesn’t have your Trace sign-in yet. Open the Trace app, then come back and tap Trace again.",
    record: null, second: null, rule: null, primary: "Open Trace", secondary: "Try again",
  });
  assert.equal(h.document.getElementById("popup-earned-primary").dataset.earnedAction, "open_connect");
  assert.equal(h.document.getElementById("popup-earned-secondary").dataset.emphasis, "tertiary");
  await click("popup-earned-primary");
  assert.deepEqual(h.updatedTabs.map(({ url }) => url), ["traceauth://open?destination=extension-connect"],
    "Open Trace opens the Trace app");
  assert.equal(h.firstTap.commands.length, 2, "and asks the background nothing");
  h.emitStorageChange({ traceAccountProjectionRevisionV1: { newValue: "r2" } });
  for (let attempt = 0; attempt < 4; attempt += 1) await flush();
  assert.equal(h.firstTap.commands.at(-1), "open", "an account that connects is asked about without a tap");
  assert.equal(h.firstTap.commands.length, 3);

  h.firstTap.show({ state: "account_reconnect_required", workKey: "ao3:99800123" });
  assert.deepEqual(sheet(), {
    state: "account-reconnect", kicker: null, heading: "Sign in again in the Trace app",
    body: "Your Trace sign-in in Safari has expired. Open the Trace app, then come back and tap Trace again.",
    record: null, second: null, rule: null, primary: "Open Trace", secondary: "Try again",
  });
  await click("popup-earned-secondary");
  assert.equal(h.firstTap.commands.at(-1), "open", "Try again reads the account again");
  h.emitStorageChange({ traceAccountProjectionRevisionV1: { newValue: "r3" } });
  for (let attempt = 0; attempt < 4; attempt += 1) await flush();
  assert.equal(h.firstTap.commands.length, 5, "and so does an account that connects");
  assert.equal(shown(), "account-reconnect");
  assert.equal(sheet().heading, "Sign in again in the Trace app");
  assert.doesNotMatch(sheet().body, /sign in/i, "the body says only what expired and where to go");
});

test("first tap shows unsent only for saves never sent", async () => {
  const { h, shown, click, announced, sheet } = await openFirstTapPopup();
  const failed = (reason, dispatch) => ({ state: "failed", workKey: "ao3:99800123", reason, dispatch, story: FIRST_TAP_STORY });
  const words = () => `${sheet().heading} ${sheet().body}`;

  h.firstTap.show(failed("unavailable", "sent_unconfirmed"));
  assert.deepEqual(sheet(), {
    state: "save-unconfirmed", kicker: null, heading: "Trace couldn’t confirm this save",
    body: "It may have saved anyway. Check again to find out.", record: null, second: null, rule: null,
    primary: "Check again", secondary: null,
  });
  assert.doesNotMatch(words(), /Nothing was saved|wasn.t added|not saved|added nothing|wasn.t sent/i);
  await click("popup-earned-primary");
  assert.equal(h.firstTap.commands.at(-1), "check", "Check again looks; it cannot ask for a save");

  h.firstTap.answer({ view: { state: "presence_unknown", workKey: "ao3:99800123" } });
  assert.deepEqual(sheet(), {
    state: "still-unknown", kicker: null, heading: "Trace still couldn’t check",
    body: "Look for it in your Library in the Trace app, or check again later.", record: null, second: null,
    rule: null, primary: "Check again", secondary: "Try again",
  });
  assert.doesNotMatch(words(), /Nothing was saved|wasn.t added|not saved|added nothing|wasn.t sent/i);
  await click("popup-earned-primary");
  assert.equal(h.firstTap.commands.at(-1), "check");
  assert.equal(h.firstTap.commands.includes("save"), false);

  h.firstTap.answer({ view: failed("unavailable", "never_sent") });
  assert.deepEqual(sheet(), {
    state: "save-not-sent", kicker: null, heading: "Trace couldn’t connect",
    body: "Nothing changed. Try again.", record: null, second: null, rule: null,
    primary: "Try again", secondary: "Not now",
  });
  await click("popup-earned-primary");
  assert.equal(h.firstTap.commands.at(-1), "save", "Try again is a new save the reader chose");

  h.firstTap.show(failed("rate_limited", "refused"));
  assert.deepEqual(sheet(), {
    state: "save-refused", kicker: null, heading: "Trace couldn’t connect",
    body: "Nothing changed. Try again.", record: null, second: null, rule: null,
    primary: "Try again", secondary: "Not now",
  });

  h.firstTap.show(failed("unavailable", "not_in_library"));
  assert.deepEqual(sheet(), {
    state: "save-not-in-library", kicker: null, heading: "This story isn’t in your Library",
    body: "Trace checked and didn’t find it.", record: null, second: null, rule: null,
    primary: "Try again", secondary: null,
  });
  assert.doesNotMatch(words(), /wasn.t sent|added nothing/i);
  assert.equal(await announced(), "This story isn’t in your Library. Trace checked and didn’t find it.");
  await click("popup-earned-primary");
  assert.equal(h.firstTap.commands.at(-1), "save", "Try again is a new save the reader chose");

  for (const dispatch of ["refused", "never_sent"]) {
    h.firstTap.show(failed("not_authenticated", dispatch));
    assert.deepEqual(sheet(), {
      state: "save-reconnect", kicker: null, heading: "Sign in again in the Trace app",
      body: "Your Trace sign-in in Safari has expired. Open the Trace app, then come back and tap Trace again.",
      record: null, second: null, rule: null, primary: "Open Trace", secondary: "Try again",
    });
    await click("popup-earned-secondary");
    assert.equal(h.firstTap.commands.at(-1), "save");
  }
  h.firstTap.show(failed("not_authenticated", "sent_unconfirmed"));
  assert.equal(shown(), "save-unconfirmed");

  h.firstTap.show({ state: "failed", workKey: "ao3:99800123", reason: "story_unavailable", dispatch: "never_sent", story: null });
  assert.deepEqual(sheet(), {
    state: "story-unavailable", kicker: null, heading: "This story isn’t available",
    body: "It may be deleted or locked, so Trace can’t read it.", record: null, second: null, rule: null,
    primary: "Close", secondary: null,
  });

  h.firstTap.show(failed("free_limit_reached", "refused"));
  assert.equal(shown(), "library-full");
  assert.equal(sheet().heading, "Your Library is full");
  assert.equal(sheet().primary, "See Trace Unlimited");
});

test("first tap slow save shows Check again and the access ask", async () => {
  const { h, element, text, shown, click, announced, sheet } = await openFirstTapPopup({ deferredHostRequest: true });
  h.firstTap.show({ state: "saving", workKey: "ao3:99800123", startedAt: 0 });
  h.advance(19_999);
  assert.equal(shown(), "saving");
  h.advance(1);
  assert.deepEqual(sheet(), {
    state: "still-confirming", kicker: null, heading: "This story", body: null, record: "AO3",
    second: ASK_UNDER_THE_SAVE, rule: null, primary: ALLOW_BUTTON, secondary: "Keep reading",
  });
  assert.equal(text("popup-earned-note"), "Still confirming your storyTrace hasn’t heard back yet. It may already be saved.Check again");
  assert.equal(element("popup-earned-note-heading").tagName, "H2");
  assert.equal(await announced(), "Still confirming your story. Trace hasn’t heard back yet. It may already be saved.");
  const order = ["popup-earned-heading", "popup-earned-record", "popup-earned-note", "popup-earned-ask", "popup-earned-rule", "popup-earned-primary", "popup-earned-secondary"]
    .map((id) => element(id));
  for (let index = 1; index < order.length; index += 1) {
    assert.ok(order[index - 1].compareDocumentPosition(order[index]) & h.window.Node.DOCUMENT_POSITION_FOLLOWING, order[index].id);
  }
  const look = element("popup-earned-note-action");
  assert.equal(look.tagName, "BUTTON");
  assert.equal(look.dataset.emphasis, "tertiary", "looking again is offered quietly");
  assert.equal(element("popup-earned-primary").dataset.emphasis, "primary");
  assert.equal(element("popup-earned-secondary").dataset.emphasis, "secondary", "Keep reading is raised");
  assert.equal(element("popup-earned-secondary").dataset.earnedAction, "close");
  await click("popup-earned-note-action");
  assert.equal(h.firstTap.commands.at(-1), "check");

  h.firstTap.show({ state: "saving", workKey: "ao3:99800123", startedAt: 0, story: FIRST_TAP_STORY });
  assert.equal(shown(), "still-confirming");
  assert.equal(sheet().heading, "The Long Way");
  assert.equal(sheet().record, "someone · AO3");

  await click("popup-earned-primary");
  assert.equal(h.permissionRequests.length, 1);
  h.firstTap.showAccess({ state: "waiting" });
  assert.deepEqual(sheet(), {
    state: "access-waiting", kicker: null, heading: "The Long Way", body: null, record: "someone · AO3",
    second: ASK_UNDER_THE_SAVE, rule: null, primary: "Waiting for Safari…", secondary: "Keep reading",
  });
  assert.equal(text("popup-earned-note-heading"), "Still confirming your story");
  assert.equal(element("popup-earned-primary").disabled, true);

  h.firstTap.showAccess({ state: "not_asked" });
  h.firstTap.show({ state: "confirmed", workKey: "ao3:99800123", provenance: "saved_now", mode: "bounded_manual", story: FIRST_TAP_STORY, entry: FIRST_TAP_ENTRY });
  h.advance(60_000);
  assert.equal(shown(), "saved", "a result that arrives ends the wait");
  assert.equal(text("popup-earned-note"), null, "and nothing of the wait is left on show");

  h.firstTap.show({ state: "saving", workKey: "ao3:99800123", startedAt: 90_000, story: FIRST_TAP_STORY });
  assert.equal(shown(), "saving");
  assert.equal(sheet().heading, "The Long Way", "named from the start when the background knows the story");
  h.advance(20_000);
  assert.equal(shown(), "still-confirming");
});

test("first tap with auto-save off saves only when asked", async () => {
  const off = await openFirstTapPopup();
  off.h.firstTap.show({ state: "awaiting_request", workKey: "ao3:99800123", preference: "off" });
  assert.deepEqual(off.sheet(), {
    state: "automatic-saving-off", kicker: null, heading: "Save as you read is off", body: null,
    record: "This storyAO3", second: null, rule: null,
    primary: "Save this story", secondary: "Turn Save as you read on",
  });
  assert.deepEqual(off.h.firstTap.commands, ["open"]);
  await off.click("popup-earned-primary");
  assert.deepEqual(off.h.firstTap.commands, ["open", "save"]);

  const turnOn = await openFirstTapPopup();
  turnOn.h.firstTap.show({ state: "awaiting_request", workKey: "ao3:99800123", preference: "off" });
  await turnOn.click("popup-earned-secondary");
  assert.equal(turnOn.h.store.prefAutoTrackEnabled, true);
  assert.equal(typeof turnOn.h.store.prefAutoTrackSetAt, "number");
  assert.deepEqual(turnOn.h.firstTap.commands, ["open", "open"]);

  const unread = await openFirstTapPopup();
  unread.h.firstTap.show({ state: "awaiting_request", workKey: "ao3:99800123", preference: "unknown" });
  assert.deepEqual(unread.sheet(), {
    state: "save-on-request", kicker: null, heading: "This story", body: null, record: "AO3", second: null,
    rule: null, primary: "Save this story", secondary: null,
  });
  assert.deepEqual(unread.h.firstTap.commands, ["open"]);
});

test("first tap keeps the usual flow once sites are allowed", async () => {
  const allowed = await openFirstTapPopup();
  allowed.h.firstTap.show({ state: "confirmed", workKey: "ao3:99800123", provenance: "saved_now", mode: "bounded_manual", story: FIRST_TAP_STORY, entry: FIRST_TAP_ENTRY });
  assert.equal(allowed.element("popup-earned-primary").getAttribute("aria-describedby"), "popup-earned-lead");
  allowed.h.firstTap.show({ state: "automatic" });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
  assert.equal(allowed.shown(), undefined);
  assert.equal(allowed.text("popup-earned-primary"), ALLOW_BUTTON, "the existing ask is shown");
  assert.deepEqual(allowed.h.firstTap.commands, ["open"], "and the first-tap save is not asked for again");
  assert.equal(allowed.text("popup-earned-ask"), null);
  assert.equal(allowed.element("popup-earned-primary").getAttribute("aria-describedby"), "popup-earned-lead");
  assert.equal(allowed.h.document.querySelector(".popup-first-tap-fade, .popup-first-tap-rise"), null);
  assert.equal(allowed.element("popup-earned-heading-row").nextElementSibling, allowed.element("popup-earned-record"));
  allowed.h.advance(120_000);
  assert.equal(allowed.shown(), undefined, "and no timer of it draws again");

  const without = createPopupHarness({
    sessionMode: "kernel", promiseRuntime: true, earnedPermissionOnboarding: true,
    sessionSnapshot: { state: "connected", accountId: "account-a", canExecuteAuthenticated: true, reason: "none" },
  });
  for (let attempt = 0; attempt < 10; attempt += 1) await flush();
  assert.deepEqual(without.firstTap.commands, []);
  assert.equal(without.hostLifecycle.includes("trace-first-tap-popup-v1"), false);
  assert.equal(without.document.body.dataset.traceFirstTapState, undefined);
  assert.equal(without.document.getElementById("popup-earned-primary").textContent, ALLOW_BUTTON);
  assert.equal(without.document.getElementById("popup-earned-heading").textContent, "Let Trace save stories automatically");
  assert.equal(without.document.getElementById("popup-earned-lead").textContent, "Tap Allow below, then Always Allow. Safari needs your permission before Trace can save as you read.");
  assert.equal(without.document.getElementById("popup-earned-ask"), null);
  assert.equal(without.document.querySelector(".popup-earned-record .popup-earned-internal"), null);
  assert.equal(without.document.getElementById("popup-earned-primary").getAttribute("aria-describedby"), "popup-earned-lead");
  assert.equal(
    without.document.getElementById("popup-earned-heading-row").nextElementSibling,
    without.document.getElementById("popup-earned-record"),
  );

  const onList = await openFirstTapPopup({ activeTab: { id: 7, url: "https://archiveofourown.org/works" } });
  assert.deepEqual(onList.h.firstTap.commands, [], "a list or home page saves nothing and keeps the existing ask");
  assert.deepEqual(onList.sheet(), {
    state: undefined, kicker: null, heading: "Let Trace save stories as you read",
    body: "This page isn’t a story. Allow AO3 and FanFiction.net, then open any story and Trace saves it.",
    record: null, second: null, rule: RULE_LINE, primary: ALLOW_BUTTON, secondary: "Not now",
  });
});

test("first tap re-asks about a changed account", async () => {
  const { h, text, shown } = await openFirstTapPopup();
  h.firstTap.show({ state: "confirmed", workKey: "ao3:99800123", provenance: "found", mode: null, story: FIRST_TAP_STORY, entry: FIRST_TAP_ENTRY });
  h.firstTap.show({ state: "account_changed", workKey: "ao3:99800123" });
  assert.equal(shown(), "connecting");
  assert.equal(text("popup-earned-heading"), "Connecting to your account…");
  assert.equal(text("popup-earned-kicker"), null, "nothing of the other account's save is left on show");
  assert.equal(text("popup-earned-record"), null);
  assert.deepEqual(h.firstTap.commands, ["open", "open"]);
  h.advance(5_000);
  assert.equal(shown(), "connecting", "and the ask that was due does not arrive over it");
  assert.equal(text("popup-earned-ask"), null);
});

const FIRST_TAP_CONFIRMED = { state: "confirmed", workKey: "ao3:99800123", provenance: "saved_now", mode: "bounded_manual", story: FIRST_TAP_STORY, entry: FIRST_TAP_ENTRY };
const FIVE_STORY_SITES = [
  "https://*.archiveofourown.org/*", "https://*.archiveofourown.gay/*", "https://archive.transformativeworks.org/*",
  "https://www.fanfiction.net/*", "https://m.fanfiction.net/*",
];
const SAVED_RECORD = "someone · AO3Reading · Chapter 3 of 40";
const ASK_HEADING = "Let Trace save stories automatically";
const ASK_BODY = "Tap Allow below, then Always Allow. Safari needs your permission before Trace can save as you read.";
const ASK_SPOKEN = `${ASK_HEADING}. ${ASK_BODY}`;
const savedWithAsk = (state, kicker, primary = ALLOW_BUTTON) => ({
  state, kicker, heading: ASK_HEADING, body: ASK_BODY, record: null, second: null, rule: null, primary, secondary: "Not now",
});
const ASK_UNDER_THE_SAVE = "Let Trace save stories automaticallyTap Allow below, then Always Allow. Safari needs your permission before Trace can save as you read." +
  "Allow for One DayAlways AllowDon’t Allow";

const plain = (value) => JSON.parse(JSON.stringify(value));

async function openSavedFirstTapPopup(options = {}) {
  const opened = await openFirstTapPopup(options);
  opened.h.firstTap.show(FIRST_TAP_CONFIRMED);
  return opened;
}

test("first tap tells the background which tab it opened on", async () => {
  for (const [activeTab, expected] of [
    [{ id: 7, url: "https://archiveofourown.org/works/99800123" }, null],
    [{ id: 7, url: "https://archiveofourown.org/works/99800123", incognito: false }, false],
    [{ id: 7, url: "https://archiveofourown.org/works/99800123", incognito: true }, true],
  ]) {
    const { h } = await openFirstTapPopup({ activeTab });
    assert.deepEqual(plain(h.firstTap.messages), [
      { command: "open", tabId: 7, url: "https://archiveofourown.org/works/99800123", private: expected, order: 1 },
    ]);
  }
});

test("first tap asks for the five story sites from the tap itself", async () => {
  const { h, element, text, shown, announced, sheet } = await openSavedFirstTapPopup({ deferredHostRequest: true });
  assert.equal(text("popup-earned-primary"), ALLOW_BUTTON);
  assert.deepEqual(h.permissionRequests, [], "nothing is asked until the reader taps");

  element("popup-earned-primary").dispatchEvent(new h.window.MouseEvent("click", { bubbles: true, cancelable: true }));
  assert.deepEqual(plain(h.permissionRequests), [{ origins: FIVE_STORY_SITES }]);
  assert.equal(h.firstTap.commands.at(-1), "access_asking");
  assert.deepEqual(h.reloads, []);

  h.firstTap.showAccess({ state: "waiting" });
  assert.deepEqual(sheet(), savedWithAsk("access-waiting", "Saved to your Library", "Waiting for Safari…"),
    "the save and the ask stay as they were shown; only the button changes");
  assert.equal(element("popup-earned-primary").disabled, true);
  assert.equal(await announced(), "Waiting for Safari.");

  h.finishHostRequest(true);
  for (let attempt = 0; attempt < 6; attempt += 1) await flush();
  assert.deepEqual(plain(h.firstTap.messages.at(-1)), {
    command: "access_answered", tabId: 7, url: "https://archiveofourown.org/works/99800123", private: null, returned: true,
    order: h.firstTap.messages.length,
  }, "what it returned, and nothing about how long it took");
  assert.equal(shown(), "access-waiting", "still waiting on the background's word");
  assert.deepEqual(h.reloads, [], "the page is not reloaded");
  assert.deepEqual(h.injections, []);
});

test("first tap ignores a second tap while Safari is asking", async () => {
  const early = await openFirstTapPopup({ deferredHostRequest: true });
  early.h.firstTap.show(FIRST_TAP_CONFIRMED);
  assert.equal(early.element("popup-earned-pin").hidden, false, "the ask's button is there with the save");
  assert.equal(early.text("popup-earned-primary"), ALLOW_BUTTON);
  assert.deepEqual(early.h.permissionRequests, [], "and asks nothing until it is tapped");

  const { h, element, click } = await openSavedFirstTapPopup({ deferredHostRequest: true });
  await click("popup-earned-primary");
  await click("popup-earned-primary");
  h.firstTap.showAccess({ state: "waiting" });
  element("popup-earned-primary").disabled = false;
  element("popup-earned-primary").dataset.earnedAction = "first_tap_allow";
  await click("popup-earned-primary");
  assert.equal(h.permissionRequests.length, 1, "one request");
  assert.equal(h.firstTap.commands.filter((command) => command === "access_asking").length, 1);

  h.finishHostRequest(false);
  for (let attempt = 0; attempt < 6; attempt += 1) await flush();
  await click("popup-earned-primary");
  assert.equal(h.permissionRequests.length, 1, "nor until the background has said what came of it");
  h.firstTap.showAccess({ state: "not_allowed" });
  await click("popup-earned-secondary");
  assert.equal(h.permissionRequests.length, 1, "going back to the ask is not asking");
  await click("popup-earned-primary");
  assert.equal(h.permissionRequests.length, 2);
});

test("first tap reports a thrown request apart from a no", async () => {
  const threw = await openSavedFirstTapPopup({ permissionRequestError: "must be called during a user gesture" });
  await threw.click("popup-earned-primary");
  for (let attempt = 0; attempt < 6; attempt += 1) await flush();
  assert.deepEqual(plain(threw.h.firstTap.messages.at(-1)), {
    command: "access_answered", tabId: 7, url: "https://archiveofourown.org/works/99800123", private: null, threw: true,
    order: threw.h.firstTap.messages.length,
  });

  const refused = await openSavedFirstTapPopup({ permissionRequestResult: false });
  await refused.click("popup-earned-primary");
  for (let attempt = 0; attempt < 6; attempt += 1) await flush();
  assert.equal(refused.h.firstTap.messages.at(-1).returned, false);
  assert.equal(refused.h.reconcileRequests.length, 0, "nothing is registered where nothing is allowed");
});

test("first tap registers scripts before asking the background", async () => {
  const { h, click } = await openSavedFirstTapPopup();
  await click("popup-earned-primary");
  for (let attempt = 0; attempt < 6; attempt += 1) await flush();
  assert.equal(h.reconcileRequests.length, 1);
  assert.equal(h.firstTap.commands.at(-1), "access_answered");
  assert.ok(
    h.messages.findIndex(({ type }) => type === "TRACE_EARNED_PERMISSION_RECONCILE") !== -1,
    "through the existing registration, which asks Safari for nothing",
  );
  assert.deepEqual(h.reloads, [], "and the story is not reloaded");
});

test("first tap shows each ask outcome in the background's words", async () => {
  const allowed = { state: "allowed", account: "connected", automaticSaving: "on", handOver: "in_place" };
  const allowedKicker = "AO3 and FanFiction.net allowed";
  const savedKicker = "Saved to your Library";
  const justAllowed = {
    kicker: allowedKicker, heading: "The Long Way", body: null, record: SAVED_RECORD, second: null, rule: null,
    primary: "Keep reading",
  };
  const thatsIt = {
    state: "access-allowed", kicker: allowedKicker, heading: "Trace now saves as you read",
    body: "Any story you open on AO3 or FanFiction.net is saved, with the chapter you’re on. Find them in the Trace app.",
    record: `The Long Way${SAVED_RECORD}`, second: null, rule: null, primary: "Keep reading", secondary: null,
  };
  for (const [access, expected] of [
    [allowed, thatsIt],
    [{ ...allowed, handOver: "reload" }, thatsIt],
    [{ ...allowed, automaticSaving: "off" }, {
      state: "access-allowed-automatic-saving-off", kicker: allowedKicker, heading: "Save as you read is off",
      body: "Right now Trace only saves a story when you tap Save this story.", record: null, second: null, rule: null,
      primary: "Turn Save as you read on", secondary: "Keep reading",
    }],
    [{ ...allowed, automaticSaving: "unknown" }, { state: "access-allowed-unconfirmed", ...justAllowed, secondary: null }],
    [{ ...allowed, account: "unknown" }, { state: "access-allowed-unconfirmed", ...justAllowed, secondary: null }],
    [{ ...allowed, account: "missing" }, {
      state: "access-allowed-account-missing", kicker: allowedKicker, heading: "Open the Trace app first",
      body: "Safari doesn’t have your Trace sign-in yet. Open the Trace app, then come back and tap Trace again.",
      record: null, second: null, rule: null, primary: "Open Trace", secondary: "Try again",
    }],
    [{ ...allowed, account: "reconnect_required" }, {
      state: "access-allowed-account-reconnect", kicker: allowedKicker, heading: "Sign in again in the Trace app",
      body: "Your Trace sign-in in Safari has expired. Open the Trace app, then come back and tap Trace again.",
      record: null, second: null, rule: null, primary: "Open Trace", secondary: "Try again",
    }],
    [{ ...allowed, account: "missing", automaticSaving: "off" }, {
      state: "access-allowed-account-missing", kicker: allowedKicker, heading: "Open the Trace app first",
      body: "Safari doesn’t have your Trace sign-in yet. Open the Trace app, then come back and tap Trace again.",
      record: null, second: null, rule: null, primary: "Open Trace", secondary: "Try again",
    }],
    [{ state: "registration_unknown" }, { state: "access-registration-unknown", ...justAllowed, secondary: "Check again" }],
    [{ state: "registration_failed" }, {
      state: "access-registration-failed", kicker: allowedKicker,
      heading: "Automatic saving didn’t start",
      body: "Safari said yes, but Trace couldn’t start saving. Try again.", record: null, second: null,
      rule: null, primary: "Try again", secondary: null,
    }],
    [{ state: "partial", granted: 3, total: 5 }, {
      state: "access-partial", kicker: savedKicker, heading: "Safari didn’t allow every page",
      body: "Tap Allow again and choose Always Allow, so Trace can save on every AO3 and FanFiction.net page.",
      record: null, second: null, rule: RULE_LINE, primary: ALLOW_BUTTON, secondary: "Not now",
    }],
    [{ state: "not_allowed", automaticSaving: "on" }, {
      state: "access-not-allowed", kicker: savedKicker, heading: "Trace will save when you tap it",
      body: "To save another story, open Trace from the Page Menu on it. You can let it save by itself any time.",
      record: null, second: null, rule: null, primary: "Keep reading", secondary: "Try again",
    }],
    [{ state: "not_allowed", automaticSaving: "off" }, {
      state: "access-not-allowed", kicker: savedKicker, heading: "Trace saves when you ask",
      body: "To save another story, open Trace from the Page Menu on it and tap Save this story.",
      record: null, second: null, rule: null, primary: "Keep reading", secondary: "Try again",
    }],
    [{ state: "could_not_ask", automaticSaving: "off" }, {
      state: "access-not-allowed", kicker: savedKicker, heading: "Trace saves when you ask",
      body: "To save another story, open Trace from the Page Menu on it and tap Save this story.",
      record: null, second: null, rule: null, primary: "Keep reading", secondary: "Try again",
    }],
    [{ state: "not_allowed", automaticSaving: "unknown" }, {
      state: "access-not-allowed", kicker: savedKicker, heading: "Trace will save when you tap it",
      body: "To save another story, open Trace from the Page Menu on it. You can let it save by itself any time.",
      record: null, second: null, rule: null, primary: "Keep reading", secondary: "Try again",
    }],
    [{ state: "not_known" }, {
      state: "access-not-known", kicker: savedKicker, heading: "Trace couldn’t tell what you chose",
      body: "You may have allowed AO3 and FanFiction.net already. Tap Check again, or Allow to ask again.", record: null,
      second: null, rule: RULE_LINE, primary: ALLOW_BUTTON, secondary: "Check again",
    }],
  ]) {
    const { h, sheet } = await openSavedFirstTapPopup();
    h.firstTap.showAccess(access);
    const drawn = sheet();
    assert.deepEqual(drawn, expected, expected.state);
    const outcome = [drawn.kicker, drawn.heading, drawn.body, drawn.primary, drawn.secondary].join(" ");
    const claimed = drawn.state === "access-partial" ? outcome.replace("choose Always Allow,", "choose it,") : outcome;
    assert.doesNotMatch(claimed, /always|one day|tomorrow|for good|permanent|from now on|until/i, expected.state);
    if (drawn.state === "access-partial") assert.doesNotMatch(outcome, /asks again/i);
    assert.deepEqual(h.reloads, [], "no outcome reloads the page from the popup");
    assert.deepEqual(h.permissionRequests, [], "and drawing one asks Safari for nothing");
  }
});

test("first tap treats a no and a failed request the same", async () => {
  const drawn = [];
  for (const state of ["not_allowed", "could_not_ask"]) {
    const { h, element, shown, click, announced, sheet } = await openSavedFirstTapPopup({ deferredHostRequest: true });
    h.firstTap.showAccess({ state });
    assert.equal(shown(), "access-not-allowed", state);
    drawn.push({
      sheet: sheet(),
      markup: element("popup-earned-permission").innerHTML,
      announced: await announced(),
      code: h.document.body.dataset.tracePopupStateCode,
      actions: [element("popup-earned-primary").dataset.earnedAction, element("popup-earned-secondary").dataset.earnedAction],
      emphasis: [element("popup-earned-primary").dataset.emphasis, element("popup-earned-secondary").dataset.emphasis],
    });
    assert.equal(sheet().kicker, "Saved to your Library", state);
    assert.doesNotMatch(`${sheet().heading} ${sheet().body}`, /couldn.t ask|declined|refused|denied|nothing was saved/i, state);

    await click("popup-earned-secondary");
    assert.deepEqual(sheet(), savedWithAsk("saved", "Saved to your Library"), state);
    assert.deepEqual(h.permissionRequests, [], `${state}: returning to the ask is not asking`);
    await click("popup-earned-primary");
    assert.equal(h.permissionRequests.length, 1, state);
  }
  assert.deepEqual(drawn[0], drawn[1]);
  assert.deepEqual(drawn[0].actions, ["close", "first_tap_show_ask"]);
  assert.deepEqual(drawn[0].emphasis, ["secondary", "tertiary"], "Keep reading is raised; nothing here is the task");
  assert.equal(drawn[0].announced, "Trace will save when you tap it. To save another story, open Trace from the Page Menu on it. You can let it save by itself any time.");

  const popup = fs.readFileSync(POPUP_JS_PATH, "utf8");
  assert.doesNotMatch(popup, /access-could-not-ask|access-declined/, "there is no second presentation left to draw");
});

test("first tap allowed with no saved story has no record", async () => {
  const { h, sheet, announced } = await openFirstTapPopup({ grantedOrigins: [...FIVE_STORY_SITES] });
  h.firstTap.showAccess({ state: "allowed", account: "connected", automaticSaving: "unknown", handOver: "in_place" }, { state: "automatic" });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
  assert.deepEqual(sheet(), {
    state: "access-allowed-unconfirmed", kicker: null, heading: "AO3 and FanFiction.net allowed", body: null,
    record: null, second: null, rule: null, primary: "Keep reading", secondary: null,
  });
  assert.equal(await announced(), "AO3 and FanFiction.net allowed.");
});

test("first tap rechecks failed registration without asking Safari", async () => {
  for (const [state, button] of [
    ["registration_failed", "popup-earned-primary"],
    ["registration_unknown", "popup-earned-secondary"],
    ["not_known", "popup-earned-secondary"],
  ]) {
    const { h, click } = await openSavedFirstTapPopup({ grantedOrigins: [...FIVE_STORY_SITES] });
    h.firstTap.showAccess({ state });
    await click(button);
    for (let attempt = 0; attempt < 6; attempt += 1) await flush();
    assert.equal(h.firstTap.commands.at(-1), "access_check", state);
    assert.deepEqual(h.permissionRequests, [], state);
    assert.deepEqual(h.reloads, [], state);
  }

  for (const access of [{ state: "partial", granted: 2, total: 5 }, { state: "not_known" }]) {
    const { h, element, click, sheet } = await openSavedFirstTapPopup({ deferredHostRequest: true });
    h.firstTap.showAccess(access);
    assert.equal(element("popup-earned-primary").getAttribute("aria-describedby"), "popup-earned-rule", access.state);
    await click("popup-earned-primary");
    assert.equal(h.permissionRequests.length, 1, access.state);
    h.firstTap.showAccess({ state: "waiting" });
    assert.deepEqual(sheet(), savedWithAsk("access-waiting", "Saved to your Library", "Waiting for Safari…"), access.state);
  }
});

test("first tap Turn automatic saving on sets the preference", async () => {
  const granted = [...FIVE_STORY_SITES];
  const { h, click, sheet } = await openSavedFirstTapPopup({ grantedOrigins: granted, storageState: { prefAutoTrackEnabled: false } });
  h.firstTap.showAccess({ state: "allowed", account: "connected", automaticSaving: "off", handOver: "in_place" });
  assert.equal(sheet().primary, "Turn Save as you read on");
  const before = h.firstTap.commands.length;
  await click("popup-earned-primary");
  for (let attempt = 0; attempt < 6; attempt += 1) await flush();
  assert.equal(h.store.prefAutoTrackEnabled, true);
  assert.equal(h.document.getElementById("pref-auto-track").checked, true);
  assert.deepEqual(h.firstTap.commands.slice(before), ["access_check"]);
  assert.equal(sheet().state, "access-allowed-automatic-saving-off", "nothing more is claimed until the background says so");
  assert.deepEqual(h.permissionRequests, []);
  h.firstTap.showAccess({ state: "allowed", account: "connected", automaticSaving: "on", handOver: "in_place" });
  assert.equal(sheet().heading, "Trace now saves as you read");
});

async function askingFirstTapPopup(options = {}) {
  const granted = [];
  const opened = await openSavedFirstTapPopup({ deferredHostRequest: true, grantedOrigins: granted, ...options });
  await opened.click("popup-earned-primary");
  opened.h.firstTap.showAccess({ state: "waiting" });
  const settle = async () => { for (let attempt = 0; attempt < 8; attempt += 1) await flush(); };
  const pass = async (ms) => {
    for (let moved = 0; moved < ms; moved += 1_000) {
      opened.h.advance(Math.min(1_000, ms - moved));
      await settle();
    }
  };
  const sent = () => opened.h.firstTap.commands.filter((command) => command.startsWith("access_"));
  return { ...opened, granted, settle, pass, sent };
}

test("first tap treats no answer after a minute as not known", async () => {
  const { h, element, text, shown, click, pass, sent } = await askingFirstTapPopup();
  const seen = new Set();
  for (let second = 0; second < 59; second += 1) {
    await pass(1_000);
    seen.add(shown());
  }
  assert.deepEqual([...seen], ["access-waiting"], "waiting, for all of the first 59 seconds");
  assert.equal(element("popup-earned-primary").disabled, true);
  assert.deepEqual(sent(), ["access_asking"], "with nothing allowed there is nothing to tell the background");

  await pass(1_000);
  assert.equal(shown(), "access-not-known", "at the minute: not known");
  assert.equal(sent().at(-1), "access_unanswered", "and the background is asked to read for itself");
  assert.equal(text("popup-earned-heading"), "Trace couldn’t tell what you chose");
  assert.equal(text("popup-earned-primary"), ALLOW_BUTTON, "the ask is there again");
  assert.equal(element("popup-earned-primary").disabled, false);
  assert.equal(text("popup-earned-secondary"), "Check again");

  const count = sent().length;
  for (let minute = 0; minute < 10; minute += 1) {
    await pass(60_000);
    assert.equal(shown(), "access-not-known");
  }
  assert.equal(sent().length, count);
  assert.equal(h.permissionRequests.length, 1, "and Safari is not asked again by itself");

  await click("popup-earned-primary");
  assert.equal(h.permissionRequests.length, 2);
  assert.equal(sent().at(-1), "access_asking");
});

test("first tap moves on once sites are allowed while Safari waits", async () => {
  const { h, shown, granted, pass, sent } = await askingFirstTapPopup();
  await pass(8_000);
  assert.deepEqual(sent(), ["access_asking"]);
  assert.equal(h.reconcileRequests.length, 0);

  granted.push(...FIVE_STORY_SITES);
  await pass(2_000);
  assert.equal(sent().at(-1), "access_waiting", "the background is asked to read, within one look");
  assert.equal(h.reconcileRequests.length, 1, "after the page scripts were registered");
  assert.equal(shown(), "access-waiting", "and the popup still draws only what the background says");
  h.firstTap.showAccess({ state: "allowed", account: "connected", automaticSaving: "on", handOver: "in_place" });
  assert.equal(shown(), "access-allowed");

  const count = sent().length;
  await pass(120_000);
  assert.equal(shown(), "access-allowed");
  assert.equal(sent().length, count);
  assert.deepEqual(h.reloads, []);
});

test("first tap reads again when the popup comes back into view", async () => {
  const { h, granted, settle, sent } = await askingFirstTapPopup();
  granted.push(...FIVE_STORY_SITES);
  Object.defineProperty(h.document, "hidden", { value: false, configurable: true });
  h.document.dispatchEvent(new h.window.Event("visibilitychange"));
  await settle();
  assert.equal(sent().at(-1), "access_waiting", "without waiting for the next look to come due");

  const idle = await askingFirstTapPopup();
  idle.h.window.dispatchEvent(new idle.h.window.Event("focus"));
  await idle.settle();
  assert.deepEqual(idle.sent(), ["access_asking"]);
});

test("first tap passes a late Safari answer to the background", async () => {
  const late = await askingFirstTapPopup();
  await late.pass(60_000);
  assert.equal(late.shown(), "access-not-known");
  late.h.finishHostRequest(false);
  await late.settle();
  assert.equal(late.h.firstTap.messages.at(-1).command, "access_answered");
  assert.equal(late.h.firstTap.messages.at(-1).returned, false, "the background reads, and then says what came of it");

  const empty = await openSavedFirstTapPopup({ permissionRequestResult: null });
  await empty.click("popup-earned-primary");
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
  assert.equal(empty.h.firstTap.messages.at(-1).command, "access_answered");
  assert.equal(empty.h.firstTap.messages.at(-1).returned, null);
  empty.h.firstTap.showAccess({ state: "not_known" });
  assert.equal(empty.shown(), "access-not-known");
  empty.h.advance(2_000);
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
  assert.equal(empty.h.firstTap.commands.at(-1), "access_unanswered", "a look that can find allowed, and never a no");
});

test("first tap rereads when Safari reports an access change", async () => {
  const granted = [...FIVE_STORY_SITES];
  const { h, shown, text } = await openSavedFirstTapPopup({ grantedOrigins: granted });
  h.firstTap.showAccess({ state: "allowed", account: "connected", automaticSaving: "on", handOver: "in_place" });
  assert.equal(shown(), "access-allowed");

  granted.length = 0;
  h.emitPermissionChange("removed");
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
  assert.equal(h.firstTap.commands.at(-1), "access_check");
  h.firstTap.showAccess({ state: "not_asked" });
  assert.equal(shown(), "saved", "allowed is gone; the save and the ask are what is left");
  assert.equal(text("popup-earned-kicker"), "Saved to your Library");
  assert.equal(text("popup-earned-heading"), ASK_HEADING);
  assert.equal(text("popup-earned-primary"), ALLOW_BUTTON);
  assert.equal(text("popup-earned-record"), null, "allowed's record does not stay behind");
  assert.equal(h.document.getElementById("popup-earned-heading-row").nextElementSibling, h.document.getElementById("popup-earned-record"), "and is back in its place under the headline");
  assert.equal(h.document.getElementById("popup-earned-prompt").parentNode.id, "popup-earned-lead-row", "the picture is beside the ask's body");
  assert.deepEqual(h.permissionRequests, [], "and Safari was asked nothing");

  const before = h.firstTap.commands.length;
  granted.push(...FIVE_STORY_SITES);
  h.emitPermissionChange("added");
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
  assert.equal(h.firstTap.commands.length, before + 1);
  assert.equal(h.firstTap.commands.at(-1), "access_check");

  h.firstTap.showAccess({ state: "allowed", account: "connected", automaticSaving: "on", handOver: "in_place" });
  h.window.dispatchEvent(new h.window.Event("focus"));
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
  assert.equal(h.firstTap.commands.length, before + 2);
  assert.equal(h.firstTap.commands.at(-1), "access_check");

  const plainSheet = await openSavedFirstTapPopup();
  plainSheet.h.firstTap.showAccess({ state: "not_asked" });
  assert.equal(plainSheet.shown(), "saved");
  plainSheet.h.firstTap.showAccess({ state: "waiting" });
  assert.equal(plainSheet.shown(), "saved", "and waiting is only ever shown for a request this popup has out");
});

test("first tap on a story mid-setup shows the background state", async () => {
  const { h, shown, text, sheet } = await openFirstTapPopup({ grantedOrigins: [...FIVE_STORY_SITES] });
  assert.deepEqual(h.firstTap.commands, ["open"], "the background is asked what holds");
  assert.equal(h.reconcileRequests.length, 1, "after the page scripts were registered");
  h.firstTap.showAccess({ state: "allowed", account: "connected", automaticSaving: "on", handOver: "in_place" }, { state: "automatic" });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
  assert.deepEqual(sheet(), {
    state: "access-allowed", kicker: "AO3 and FanFiction.net allowed", heading: "Trace now saves as you read",
    body: "Any story you open on AO3 or FanFiction.net is saved, with the chapter you’re on. Find them in the Trace app.",
    record: null, second: null, rule: null, primary: "Keep reading", secondary: null,
  });
  assert.deepEqual(h.reloads, [], "the story is not reloaded");
  assert.deepEqual(h.permissionRequests, []);

  h.emitStorageChange({ traceArchiveReadiness: { newValue: { lastArchiveSeenAt: Date.now() + 1_000 } } });
  for (let attempt = 0; attempt < 20; attempt += 1) await flush();
  assert.equal(shown(), "access-allowed");
  assert.equal(text("popup-earned-heading"), "Trace now saves as you read", "what the sheet shows is left alone");
  assert.equal(h.document.getElementById("popup-earned-permission").hidden, false);
  assert.deepEqual(h.firstTap.commands, ["open"]);
  assert.deepEqual(h.reloads, []);
});

test("first tap skipped for a reader who finished setup", async () => {
  const { h, shown } = await openFirstTapPopup({
    grantedOrigins: [...FIVE_STORY_SITES],
    storageState: { traceEarnedPermissionOnboardingV1: { completedAt: 1, grantAt: 1, promptResult: "granted", registrationVersion: 3 } },
  });
  assert.deepEqual(h.firstTap.commands, []);
  assert.equal(shown(), undefined);
});

const FIRST_TAP_STATES = (() => {
  const allowed = { state: "allowed", account: "connected", automaticSaving: "on", handOver: "in_place" };
  const failed = (reason, dispatch) => ({ state: "failed", workKey: "ao3:99800123", reason, dispatch, story: FIRST_TAP_STORY });
  const confirmed = (provenance) => ({ ...FIRST_TAP_CONFIRMED, provenance });
  return [
    ["connecting", { view: { state: "opening" } }],
    ["account-missing", { view: { state: "account_missing", workKey: "ao3:99800123" } }],
    ["account-unreachable", { view: { state: "account_unknown", workKey: "ao3:99800123" } }],
    ["account-reconnect", { view: { state: "account_reconnect_required", workKey: "ao3:99800123" } }],
    ["save-on-request", { view: { state: "awaiting_request", workKey: "ao3:99800123", preference: "unknown" } }],
    ["automatic-saving-off", { view: { state: "awaiting_request", workKey: "ao3:99800123", preference: "off" } }],
    ["saving", { view: { state: "saving", workKey: "ao3:99800123", startedAt: 0 } }],
    ["still-confirming", { view: { state: "saving", workKey: "ao3:99800123", startedAt: 0 }, after: 20_000 }],
    ["saved", { view: confirmed("saved_now") }],
    ["already-in-library", { view: confirmed("already") }],
    ["in-library", { view: confirmed("found") }],
    ["save-unconfirmed", { view: failed("unavailable", "sent_unconfirmed") }],
    ["still-unknown", { view: { state: "presence_unknown", workKey: "ao3:99800123" } }],
    ["story-unavailable", { view: failed("story_unavailable", "never_sent") }],
    ["library-full", { view: failed("free_limit_reached", "refused") }],
    ["save-not-sent", { view: failed("page_unreachable", "never_sent") }],
    ["save-not-in-library", { view: failed("unavailable", "not_in_library") }],
    ["save-refused", { view: failed("rate_limited", "refused") }],
    ["save-reconnect", { view: failed("not_authenticated", "refused") }],
    ["access-waiting", { view: confirmed("saved_now"), tap: "popup-earned-primary", access: { state: "waiting" } }],
    ["access-allowed", { view: confirmed("saved_now"), access: allowed }],
    ["access-allowed-automatic-saving-off", { view: confirmed("saved_now"), access: { ...allowed, automaticSaving: "off" } }],
    ["access-allowed-unconfirmed", { view: confirmed("saved_now"), access: { ...allowed, account: "unknown" } }],
    ["access-allowed-account-missing", { view: confirmed("saved_now"), access: { ...allowed, account: "missing" } }],
    ["access-allowed-account-reconnect", { view: confirmed("saved_now"), access: { ...allowed, account: "reconnect_required" } }],
    ["access-registration-unknown", { view: confirmed("saved_now"), access: { state: "registration_unknown" } }],
    ["access-registration-failed", { view: confirmed("saved_now"), access: { state: "registration_failed" } }],
    ["access-partial", { view: confirmed("saved_now"), access: { state: "partial", granted: 1, total: 5 } }],
    ["access-not-allowed", { view: confirmed("saved_now"), access: { state: "not_allowed", automaticSaving: "on" } }],
    ["access-not-allowed", { view: confirmed("saved_now"), access: { state: "could_not_ask", automaticSaving: "on" } }],
    ["access-not-allowed", { view: confirmed("saved_now"), access: { state: "not_allowed", automaticSaving: "off" } }],
    ["access-not-known", { view: confirmed("saved_now"), access: { state: "not_known" } }],
  ];
})();

async function firstTapPopupIn({ view, after = 0, tap = null, access = null }, options = {}) {
  const opened = await openFirstTapPopup({ deferredHostRequest: true, ...options });
  if (view.state !== "opening") opened.h.firstTap.show(view);
  if (after) opened.h.advance(after);
  if (tap) await opened.click(tap);
  if (access) opened.h.firstTap.showAccess(access);
  return opened;
}

test("every first tap state has one headline and real buttons", async () => {
  const reached = new Set();
  for (const [name, steps] of FIRST_TAP_STATES) {
    const { h, element, shown, announced, sheet } = await firstTapPopupIn(steps);
    assert.equal(shown(), name);
    reached.add(name);
    const section = element("popup-earned-permission");
    assert.equal(section.hidden, false, name);
    assert.equal(section.getAttribute("aria-labelledby"), "popup-earned-heading", name);

    const headlines = [...section.querySelectorAll("h1")].filter((node) => !node.closest("[hidden]"));
    assert.equal(headlines.length, 1, name);
    assert.equal(headlines[0].id, "popup-earned-heading", name);
    assert.ok(sheet().heading, name);
    assert.doesNotMatch(Object.values(sheet()).join(" "), /\[[a-z-]+\]/, `${name}: no stand-in for words is left`);
    if (sheet().second !== null) assert.equal(element("popup-earned-ask-heading").tagName, "H2", name);
    assert.equal(shownText(element("popup-earned-note")) !== null, name === "still-confirming", `${name}: news of a save still out`);

    const live = element("popup-earned-result");
    assert.equal(live.getAttribute("role"), "status", name);
    assert.equal(live.getAttribute("aria-live"), "polite", name);
    assert.equal(live.getAttribute("aria-atomic"), "true", name);
    const said = await announced();
    assert.ok(said.length > 0, `${name}: something is announced`);
    assert.doesNotMatch(said, /…|<b>|\{count\}|undefined|null/, name);

    for (const id of ["popup-earned-kicker-icon", "popup-earned-heading-glyph", "popup-earned-record-dot"]) {
      assert.equal(element(id).getAttribute("aria-hidden"), "true", `${name}: ${id}`);
    }

    for (const id of ["popup-earned-primary", "popup-earned-secondary", "popup-earned-note-action"]) {
      const button = element(id);
      if (!button || button.hidden || button.closest("[hidden]")) continue;
      assert.equal(button.tagName, "BUTTON", name);
      assert.ok(button.textContent.trim(), name);
      assert.ok(button.disabled || button.dataset.earnedAction, `${name}: ${id} does something`);
    }

    const rule = element("popup-earned-rule");
    if (rule.hidden) {
      const picture = shownText(element("popup-earned-prompt")) === null ? null : element("popup-earned-prompt");
      const described = picture ? picture.previousElementSibling.id : null;
      assert.ok(!picture || ["popup-earned-ask-body", "popup-earned-lead"].includes(described), `${name}: the picture follows the ask's body`);
      assert.equal(element("popup-earned-primary").getAttribute("aria-describedby"), described, name);
    } else {
      assert.equal(shownText(rule), RULE_LINE, name);
      assert.equal(spokenText(rule), "Tap Always Allow, not Allow for One Day.", name);
      assert.equal(rule.firstElementChild.getAttribute("aria-hidden"), "true", name);
      assert.equal(element("popup-earned-primary").getAttribute("aria-describedby"), "popup-earned-rule", name);
      assert.equal(rule.nextElementSibling.contains(element("popup-earned-primary")), true, `${name}: the rule is the last thing above the button`);
    }
    assert.deepEqual(h.reloads, [], name);
  }
  assert.equal(reached.size, FIRST_TAP_STATES.length - 2, "every state, a request that came to nothing being one state however it did");
});

const RELEASE_SHEET = Object.freeze({ earnedPermissionOnboarding: Object.freeze({ registrationMode: "dynamic" }) });
const RETIRED_SHEET_WORDS = /Allow story sites|Always Allow on Every Website|The blue one stops Trace tomorrow|Next, tap|not the blue button/;

test("release build sheet saves only on Save this story", async () => {
  const { h, click, sheet, announced } = await openFirstTapPopup(RELEASE_SHEET);
  assert.equal(h.evaluate("FIRST_TAP_SHEET"), true);
  assert.equal(h.evaluate("FIRST_TAP_SAVES_ON_OPEN"), false);
  assert.deepEqual(h.firstTap.commands, ["open"]);
  h.firstTap.show({ state: "awaiting_request", workKey: "ao3:99800123", preference: "on" });
  assert.deepEqual(sheet(), {
    state: "save-on-request", kicker: null, heading: "This story", body: null, record: "AO3", second: null,
    rule: null, primary: "Save this story", secondary: null,
  });
  assert.equal(h.document.getElementById("popup-earned-primary").dataset.emphasis, "primary");
  assert.deepEqual(h.permissionRequests, [], "nothing is asked of Safari by opening Trace");

  await click("popup-earned-primary");
  assert.deepEqual(h.firstTap.commands, ["open", "save"]);
  h.firstTap.show({ state: "saving", workKey: "ao3:99800123", startedAt: 0, story: FIRST_TAP_STORY });
  assert.equal(sheet().state, "saving");
  h.firstTap.show(FIRST_TAP_CONFIRMED);
  assert.deepEqual(sheet(), savedWithAsk("saved", "Saved to your Library"));

  await click("popup-earned-primary");
  assert.equal(h.permissionRequests.length, 1);
  assert.ok(h.firstTap.commands.includes("access_asking"));
  h.firstTap.showAccess({ state: "waiting" });
  assert.deepEqual(sheet(), savedWithAsk("access-waiting", "Saved to your Library", "Waiting for Safari…"),
    "the ask stays while Safari's question is up");
  assert.notEqual(shownText(h.document.getElementById("popup-earned-prompt")), null, "and so does its picture");

  h.firstTap.showAccess({ state: "not_allowed", automaticSaving: "on" });
  assert.deepEqual(sheet(), {
    state: "access-not-allowed", kicker: "Saved to your Library", heading: "Trace saves when you ask",
    body: "To save another story, open Trace from the Page Menu on it and tap Save this story.",
    record: null, second: null, rule: null, primary: "Keep reading", secondary: "Try again",
  });
  assert.doesNotMatch(await announced(), RETIRED_SHEET_WORDS);

  h.firstTap.showAccess({ state: "allowed", account: "connected", automaticSaving: "on", handOver: "in_place" });
  assert.equal(sheet().heading, "Trace now saves as you read");
  assert.equal(sheet().kicker, "AO3 and FanFiction.net allowed");
});

test("release build sheet uses none of the old flow's words", async () => {
  const shown = new Set();
  for (const [name, steps] of FIRST_TAP_STATES) {
    const opened = await firstTapPopupIn(steps, RELEASE_SHEET);
    assert.equal(opened.shown(), name);
    shown.add(name);
    const words = opened.element("popup-earned-permission").textContent;
    assert.doesNotMatch(words, RETIRED_SHEET_WORDS, name);
    assert.doesNotMatch(await opened.announced(), RETIRED_SHEET_WORDS, name);
    if (name === "access-not-allowed") assert.match(words, /Trace saves when you ask/, name);
  }
  assert.equal(shown.size, FIRST_TAP_STATES.length - 2);

  for (const [what, options, heading] of [
    ["the ask", {}, "Let Trace save stories as you read"],
    ["not allowed", { permissionRequestResult: false }, "Trace saves when you ask"],
    ["the request failing", { permissionRequestError: "Safari request unavailable" }, "Trace saves when you ask"],
    ["allowed", {}, "Open a story to save it"],
  ]) {
    const onList = await openFirstTapPopup({ ...RELEASE_SHEET, activeTab: { id: 7, url: "https://archiveofourown.org/works" }, ...options });
    if (what !== "the ask") {
      await onList.click("popup-earned-primary");
      for (let attempt = 0; attempt < 8; attempt += 1) await flush();
    }
    assert.deepEqual(onList.h.firstTap.commands, [], `${what}: nothing is saved from a list`);
    assert.equal(onList.text("popup-earned-heading"), heading, what);
    assert.doesNotMatch(onList.element("popup-earned-permission").textContent, RETIRED_SHEET_WORDS, what);
    assert.doesNotMatch(await onList.announced(), RETIRED_SHEET_WORDS, what);
  }
  const popup = fs.readFileSync(POPUP_JS_PATH, "utf8");
  const html = fs.readFileSync(path.join(path.dirname(POPUP_JS_PATH), "popup.html"), "utf8");
  for (const source of [popup, html]) assert.doesNotMatch(source, RETIRED_SHEET_WORDS);
});

test("first tap wording follows the copy rules", async () => {
  const { h } = await openFirstTapPopup();
  const words = JSON.parse(h.evaluate("JSON.stringify(FIRST_TAP_WORDS)"));
  const lines = Object.entries(words);
  assert.ok(lines.length > 40);
  for (const [key, line] of lines) {
    const said = line.replace(/<\/?b>/g, "");
    assert.doesNotMatch(said, /\b(?:we|we.re|we.ll|our|ours|us|the team)\b/i, key);
    assert.doesNotMatch(said, /\bretry\b|\bshel(?:f|ves)\b|story sites?|\bbeta\b|\bfics?\b/i, key);
    assert.doesNotMatch(said, /\bsettings\b|says ["“]?allow|shows? ["“]?allow|set to ["“]?allow|check (?:it|that|safari)/i, key);
    assert.equal(/AO3/.test(said), /FanFiction\.net/.test(said), `${key}: AO3 and FanFiction.net together`);
    assert.doesNotMatch(said, /\bFFN\b|Archive of Our Own|fanfiction\.net(?!\b)|<img|<svg/, key);
    assert.doesNotMatch(said, /\bfree\b|unlimited/i, key);
    if (!key.startsWith("rule") && !key.startsWith("askBody") && key !== "partialBody") {
      assert.doesNotMatch(said, /always|one day|tomorrow|for good|permanent|forever/i, key);
    }
    assert.doesNotMatch(said, /'|"|\.\.\./, `${key}: typographic marks`);
    assert.doesNotMatch(said, /\b(?:sorry|oops|uh oh|great|awesome|hooray|yay|don.t worry|relax)\b|!/i, `${key}: no narrated feeling`);
  }
  assert.equal(words.allow, ALLOW_BUTTON);
  assert.equal(words.rule, "Tap <b>Always Allow</b>, not the blue <b>Allow for One Day</b>.");
  assert.equal(words.askHeading, "Let Trace save stories automatically");
  assert.equal(words.askBody, "Tap Allow below, then <b>Always Allow</b>. Safari needs your permission before Trace can save as you read.");
  assert.equal(words.askBodySpoken, words.askBody.replace(/<\/?b>/g, ""), "read aloud, the same words");
  assert.equal(words.tryAgain, "Try again");
  assert.equal(words.againKicker, "Safari needs your OK again");
  assert.equal(words.againHeading, "Let Trace save by itself again");
  assert.equal(words.againBody, "After the update, Safari asks once more. It lists AO3 and FanFiction.net’s 5 addresses.");

  assert.equal(words.checking, "Checking…");
  assert.equal(words.notSentHeading, "Trace couldn’t connect");
  assert.equal(words.refusedHeading, words.notSentHeading, "one message for a save that didn't get through");
  assert.equal(words.accountUnreachableHeading, words.notSentHeading, "and for an account Trace couldn't reach");
  assert.equal(words.notInLibraryHeading, "This story isn’t in your Library");
  assert.equal(words.notInLibraryBody, "Trace checked and didn’t find it.");
  assert.equal(words.reconnectHeading, "Sign in again in the Trace app");
  assert.equal(words.reconnectBody, "Your Trace sign-in in Safari has expired. Open the Trace app, then come back and tap Trace again.");
  assert.equal(words.partialBody, "Tap Allow again and choose Always Allow, so Trace can save on every AO3 and FanFiction.net page.");
  assert.equal(words.notAllowedOnRequestHeading, "Trace saves when you ask");
  assert.equal(words.notAllowedOnRequestBody, "To save another story, open Trace from the Page Menu on it and tap Save this story.");
  for (const [key, line] of lines) {
    if (key !== "askBody" && key !== "againBody") assert.doesNotMatch(line, /Safari asks/i, key);
    if (key !== "reconnectHeading") assert.doesNotMatch(line, /sign in/i, `${key}: the app may be signed in already`);
  }

  const popup = fs.readFileSync(POPUP_JS_PATH, "utf8");
  const table = popup.slice(popup.indexOf("const FIRST_TAP_WORDS = Object.freeze({"), popup.indexOf("function firstTapSend("));
  assert.equal((table.match(/Wording pending review/g) || []).length, 0);
  assert.doesNotMatch(popup, /firstTapPlaceholder|renderFirstTapUnworded/);
});

test("first tap ask does not count the addresses", async () => {
  const { h, text } = await openSavedFirstTapPopup();
  assert.equal(text("popup-earned-lead"), ASK_BODY);
  assert.doesNotMatch(text("popup-earned-lead"), /\{count\}|\d/);
  h.firstTap.showAccess({ state: "partial", granted: 2, total: 5 });
  assert.equal(text("popup-earned-lead"), "Tap Allow again and choose Always Allow, so Trace can save on every AO3 and FanFiction.net page.");
  assert.doesNotMatch(text("popup-earned-lead"), /\{count\}|\b\d+\b/);
  assert.equal(h.evaluate("earnedOrigins().length"), 5);
  assert.equal(h.evaluate("typeof firstTapCounted"), "undefined");
});

test("first tap rule line does not name a colour", async () => {
  const agent = (system, safari) =>
    `Mozilla/5.0 (iPhone; CPU iPhone OS ${system} like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) ${safari}Mobile/15E148 Safari/604.1`;
  for (const [userAgent, expected] of [
    [agent("17_6", "Version/17.6 "), "Tap Always Allow, not Allow for One Day."],
    [agent("18_6", "Version/18.6 "), "Tap Always Allow, not Allow for One Day."],
    [agent("17_6", ""), "Tap Always Allow, not Allow for One Day."],
    [agent("18_6", "Version/26.0 "), RULE_LINE],
    [agent("18_7", "Version/27.0 "), RULE_LINE],
    [agent("18_6", ""), RULE_LINE],
  ]) {
    const { h, element } = await openSavedFirstTapPopup({ userAgent });
    h.firstTap.showAccess({ state: "partial", granted: 2, total: 5 });
    assert.equal(shownText(element("popup-earned-rule")), expected, userAgent);
    assert.equal(spokenText(element("popup-earned-rule")), "Tap Always Allow, not Allow for One Day.", userAgent);
    assert.equal(h.document.body.dataset.tracePlatform, "ios");
    const blue = [...element("popup-earned-prompt").querySelectorAll(".popup-earned-prompt-button")]
      .filter((node) => node.classList.contains("blue")).map((node) => node.textContent);
    assert.deepEqual(blue, expected === RULE_LINE ? ["Allow for One Day"] : ["Allow for One Day", "Always Allow", "Don’t Allow"], userAgent);
  }
});

test("first tap arrivals animate once per state", async () => {
  const moving = (h) => [...h.document.querySelectorAll(".popup-first-tap-fade, .popup-first-tap-rise")]
    .map((node) => `${node.id || node.className.split(" ")[0]}:${node.classList.contains("popup-first-tap-rise") ? "rise" : "fade"}`).sort();
  const arrival = ["popup-earned-pin:fade", "popup-earned-scroll:fade"];
  const { h, shown } = await openFirstTapPopup();
  h.firstTap.show(FIRST_TAP_CONFIRMED);
  assert.deepEqual(moving(h), arrival, "Saved and the ask, with its buttons, arrive in one cross-fade");
  h.advance(5_000);
  assert.deepEqual(moving(h), arrival, "nothing arrives later");
  h.firstTap.show(FIRST_TAP_CONFIRMED);
  assert.deepEqual(moving(h), arrival, "the same state drawn again starts nothing new");

  h.firstTap.showAccess({ state: "allowed", account: "connected", automaticSaving: "on", handOver: "in_place" });
  assert.equal(shown(), "access-allowed");
  assert.deepEqual(moving(h), ["popup-earned-pin:fade", "popup-earned-scroll:fade"], "allowed takes the ask's place in one cross-fade");
  h.firstTap.showAccess({ state: "not_allowed" });
  assert.deepEqual(moving(h), [], "and the other outcomes simply appear");

  h.firstTap.showAccess({ state: "not_asked" });
  assert.deepEqual(moving(h), []);
  h.firstTap.show({ state: "saving", workKey: "ao3:99800123", startedAt: 0 });
  h.firstTap.show(FIRST_TAP_CONFIRMED);
  assert.deepEqual(moving(h), arrival);
  assert.equal(shown(), "saved-quiet", "after Don't Allow, the next save is confirmed without the ask");
  assert.equal(h.document.getElementById("popup-earned-primary").textContent, "Keep reading");
});

test("first tap styles handle Reduce Motion and large text", () => {
  const css = fs.readFileSync(POPUP_CSS_PATH, "utf8");
  const reduced = [...css.matchAll(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/g)].map((match) => match[1]).join("\n");
  assert.match(reduced, /\*\s*\{[^}]*animation:\s*none !important/);
  assert.match(reduced, /\.popup-earned \.popup-first-tap-fade,\s*\.popup-earned \.popup-first-tap-rise \{ animation: popup-first-tap-fade 0\.15s linear both !important; \}/);
  assert.match(css, /@keyframes popup-first-tap-fade \{ from \{ opacity: 0; \} \}/, "the cross-fade moves nothing");
  assert.doesNotMatch(reduced, /popup-first-tap-rise 0|translate|scale\(/);
  assert.ok(css.lastIndexOf("popup-first-tap-fade 0.15s") > css.indexOf("popup-first-tap-rise 0.5s"), "and it comes after the moves it replaces");
  assert.match(css, /\.popup-earned-heading-glyph\[data-tone="progress"\] svg \{ animation: popup-spin/);

  assert.match(css, /body\[data-trace-first-tap-state\] \.popup-earned-actions button \{[^}]*white-space:\s*normal;/);
  assert.match(css, /body\[data-trace-first-tap-state\] \.popup-earned-text-ax \.popup-earned-story-summary \{ display: flex; \}/);
  const own = css.slice(css.indexOf("/* The sheet a first tap opens"), css.indexOf("@media (max-height: 300px)"));
  assert.ok(own.length > 500);
  assert.doesNotMatch(own, /#[0-9a-f]{3,8}\b|rgba?\(/i);
  assert.match(own, /var\(--text\)/);
  assert.match(own, /var\(--text-2\)/);
  assert.match(own, /var\(--rule\)/);
});

test("first tap pins nothing at the largest text sizes", async () => {
  const { h, element } = await openSavedFirstTapPopup({
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1",
  });
  h.document.body.style.fontSize = "53px";
  h.firstTap.show(FIRST_TAP_CONFIRMED);
  const section = element("popup-earned-permission");
  assert.equal(section.classList.contains("popup-earned-ax"), true);
  assert.equal(section.classList.contains("popup-earned-fixed-pin"), false);
  const order = ["popup-earned-kicker", "popup-earned-heading", "popup-earned-lead", "popup-earned-prompt", "popup-earned-rule", "popup-earned-primary", "popup-earned-secondary"]
    .map((id) => element(id));
  for (let index = 1; index < order.length; index += 1) {
    assert.ok(order[index - 1].compareDocumentPosition(order[index]) & h.window.Node.DOCUMENT_POSITION_FOLLOWING, order[index].id);
  }
});

async function tapRegardless(opened, id, action) {
  const button = opened.element(id);
  button.disabled = false;
  button.dataset.earnedAction = action;
  await opened.click(id);
}

test("Check again and Try again send one request per tap", async () => {
  const failed = { state: "failed", workKey: "ao3:99800123", reason: "unavailable", dispatch: "sent_unconfirmed", story: FIRST_TAP_STORY };
  const allowed = { state: "allowed", account: "reconnect_required", automaticSaving: "on", handOver: "in_place" };
  for (const [name, message, button, command, restored, said] of [
    ["an unconfirmed save", { view: failed }, "popup-earned-primary", "check", "Check again",
      "Trace couldn’t confirm this save. It may have saved anyway. Check again to find out."],
    ["a look that could not tell", { view: { state: "presence_unknown", workKey: "ao3:99800123" } }, "popup-earned-primary", "check", "Check again",
      "Trace still couldn’t check. Look for it in your Library in the Trace app, or check again later."],
    ["no account", { view: { state: "account_missing", workKey: "ao3:99800123" } }, "popup-earned-secondary", "open", "Try again",
      "Open the Trace app first. Safari doesn’t have your Trace sign-in yet. Open the Trace app, then come back and tap Trace again."],
    ["a failed registration", { access: { state: "registration_failed" } }, "popup-earned-primary", "access_check", "Try again",
      "Automatic saving didn’t start. Safari said yes, but Trace couldn’t start saving. Try again."],
    ["an unread answer", { access: { state: "not_known" } }, "popup-earned-secondary", "access_check", "Check again",
      "Trace couldn’t tell what you chose. You may have allowed AO3 and FanFiction.net already. Tap Check again, or Allow to ask again."],
    ["allowed with an account to reconnect", { access: allowed }, "popup-earned-secondary", "access_check", "Try again",
      "AO3 and FanFiction.net allowed. Sign in again in the Trace app. Your Trace sign-in in Safari has expired. Open the Trace app, then come back and tap Trace again."],
  ]) {
    const opened = await openSavedFirstTapPopup({ grantedOrigins: command === "access_check" ? [...FIVE_STORY_SITES] : [] });
    const { h, element, click, announced, sheet } = opened;
    const settle = async () => { for (let attempt = 0; attempt < 6; attempt += 1) await flush(); };
    for (const listener of h.firstTap.listeners) listener(message);
    assert.equal(await announced(), said, name);
    const drawn = sheet();
    const action = element(button).dataset.earnedAction;
    const before = h.firstTap.commands.length;

    await click(button);
    await settle();
    assert.equal(shownText(element(button)), "Checking…", name);
    assert.equal(element(button).disabled, true, name);
    assert.equal(element(button).dataset.earnedAction, "", name);
    assert.equal(await announced(), "Checking.", name);
    assert.deepEqual(h.firstTap.commands.slice(before), [command], name);
    assert.equal(Number.isSafeInteger(h.firstTap.messages.at(-1).look), true, `${name}: the request carries the tap's number`);
    await tapRegardless(opened, button, action);
    await settle();
    assert.deepEqual(h.firstTap.commands.slice(before), [command], `${name}: one request for one tap`);
    assert.deepEqual(h.permissionRequests, [], `${name}: and Safari is asked nothing`);

    for (const listener of h.firstTap.listeners) listener(message);
    for (const listener of h.firstTap.listeners) listener({ ...message, answered: -1 });
    assert.equal(shownText(element(button)), "Checking…", `${name}: still waiting on its own answer`);
    assert.equal(element(button).disabled, true, name);
    await tapRegardless(opened, button, action);
    await settle();
    assert.deepEqual(h.firstTap.commands.slice(before), [command], name);
    assert.equal(shownText(element(button)), "Checking…", name);
    await announced();

    h.firstTap.answer(message);
    assert.deepEqual(sheet(), drawn, name);
    assert.equal(shownText(element(button)), restored, name);
    assert.equal(element(button).disabled, false, name);
    assert.equal(element("popup-earned-result").textContent, "", `${name}: the live region is cleared`);
    assert.equal(await announced(), said, `${name}: and given the same words again`);

    await click(button);
    await settle();
    assert.deepEqual(h.firstTap.commands.slice(before), [command, command], name);
  }
});

test("unanswered Check again gives its button back", async () => {
  const unconfirmed = { state: "failed", workKey: "ao3:99800123", reason: "unavailable", dispatch: "sent_unconfirmed", story: FIRST_TAP_STORY };
  const { h, element, text, click, announced, sheet } = await openFirstTapPopup();
  h.firstTap.show(unconfirmed);
  const drawn = sheet();
  await click("popup-earned-primary");
  h.advance(4_000);
  assert.equal(h.hostLifecycle.filter((name) => name === "trace-first-tap-popup-v1").length, 2, "sent once more");
  h.advance(25_999);
  assert.equal(text("popup-earned-primary"), "Checking…");
  assert.equal(element("popup-earned-primary").disabled, true);
  h.advance(1);
  assert.deepEqual(sheet(), drawn, "the sheet as it stood");
  assert.equal(element("popup-earned-primary").disabled, false);
  assert.equal(await announced(), "Trace couldn’t confirm this save. It may have saved anyway. Check again to find out.");

  h.disconnectPopup();
  const before = h.firstTap.commands.length;
  await click("popup-earned-primary");
  assert.equal(h.hostLifecycle.filter((name) => name === "trace-first-tap-popup-v1").length, 3, "the port is opened again");
  assert.deepEqual(h.firstTap.commands.slice(before), ["open"], "and the story is opened on afresh, which looks before it saves");
});

test("Check again while still confirming waits and announces", async () => {
  const saving = { state: "saving", workKey: "ao3:99800123", startedAt: 0, story: FIRST_TAP_STORY };
  const { h, element, text, shown, click, announced } = await openFirstTapPopup();
  h.firstTap.show(saving);
  h.advance(20_000);
  assert.equal(shown(), "still-confirming");
  await announced();
  await click("popup-earned-note-action");
  assert.equal(text("popup-earned-note-action"), "Checking…");
  assert.equal(element("popup-earned-note-action").disabled, true);
  assert.equal(text("popup-earned-primary"), ALLOW_BUTTON, "the ask is left as it was");
  assert.equal(await announced(), "Checking.");

  h.firstTap.answer({ view: saving });
  assert.equal(shown(), "still-confirming");
  assert.equal(text("popup-earned-note-action"), "Check again");
  assert.equal(element("popup-earned-note-action").disabled, false);
  assert.equal(await announced(), "Still confirming your story. Trace hasn’t heard back yet. It may already be saved.");

  await click("popup-earned-note-action");
  h.firstTap.answer({ view: {
    state: "confirmed", workKey: "ao3:99800123", provenance: "found", mode: null, story: FIRST_TAP_STORY,
    entry: { status: "PLANNING", readerStatus: "PLANNING", canonicalReaderStatus: "SAVED", chapters: null },
  } });
  assert.equal(shown(), "in-library");
  assert.equal(text("popup-earned-kicker"), "In your Library");
  assert.equal(text("popup-earned-record"), null);
  assert.equal(text("popup-earned-note"), null, "the news of a save still out is gone");
  assert.equal(text("popup-earned-ask"), null, "and so is the second headline");
  assert.equal(text("popup-earned-heading"), ASK_HEADING);
  assert.equal(await announced(), `In your Library. ${ASK_SPOKEN}`);
});

test("Check again draws Trace's answer", async () => {
  const { h, shown, click, sheet } = await openFirstTapPopup();
  h.firstTap.show({ state: "failed", workKey: "ao3:99800123", reason: "unavailable", dispatch: "sent_unconfirmed", story: FIRST_TAP_STORY });
  await click("popup-earned-primary");
  h.firstTap.answer({ view: { state: "presence_unknown", workKey: "ao3:99800123" } });
  assert.equal(shown(), "still-unknown", "a request that could not be made or read is never drawn as absent");
  assert.doesNotMatch(`${sheet().heading} ${sheet().body}`, /added nothing|wasn.t sent|isn.t in|didn.t find/i);

  await click("popup-earned-primary");
  h.firstTap.answer({ view: { state: "account_reconnect_required", workKey: "ao3:99800123" } });
  assert.equal(shown(), "account-reconnect");
  assert.equal(sheet().heading, "Sign in again in the Trace app");

  h.firstTap.show({ state: "presence_unknown", workKey: "ao3:99800123" });
  await click("popup-earned-primary");
  h.firstTap.answer({ view: { state: "failed", workKey: "ao3:99800123", reason: "unavailable", dispatch: "not_in_library", story: FIRST_TAP_STORY } });
  assert.deepEqual(sheet(), {
    state: "save-not-in-library", kicker: null, heading: "This story isn’t in your Library",
    body: "Trace checked and didn’t find it.", record: null, second: null, rule: null,
    primary: "Try again", secondary: null,
  });
  assert.deepEqual(h.firstTap.commands, ["open", "check", "check", "check"], "one request for each tap, and no save among them");
});

test("first tap shows a save that fails after the ask", async () => {
  const saving = { state: "saving", workKey: "ao3:99800123", startedAt: 0, story: FIRST_TAP_STORY };
  const failures = [
    [{ state: "failed", workKey: "ao3:99800123", reason: "unavailable", dispatch: "sent_unconfirmed", story: FIRST_TAP_STORY }, "save-unconfirmed", "Trace couldn’t confirm this save"],
    [{ state: "failed", workKey: "ao3:99800123", reason: "page_unreachable", dispatch: "never_sent", story: FIRST_TAP_STORY }, "save-not-sent", "Trace couldn’t connect"],
    [{ state: "failed", workKey: "ao3:99800123", reason: "rate_limited", dispatch: "refused", story: FIRST_TAP_STORY }, "save-refused", "Trace couldn’t connect"],
  ];
  for (const outcome of [
    { state: "not_allowed", automaticSaving: "on" }, { state: "could_not_ask", automaticSaving: "off" },
    { state: "partial", granted: 2, total: 5 }, { state: "not_known" },
  ]) {
    for (const [failure, state, heading] of failures) {
      const { h, shown, click, announced, sheet } = await openFirstTapPopup({ deferredHostRequest: true });
      h.firstTap.show(saving);
      h.advance(20_000);
      await click("popup-earned-primary");
      h.firstTap.showAccess({ state: "waiting" });
      h.firstTap.showAccess(outcome);
      assert.match(shown(), /^access-/, outcome.state);
      await announced();

      h.firstTap.show(failure);
      assert.equal(shown(), state, `${outcome.state}: the save's own state`);
      assert.equal(sheet().heading, heading, outcome.state);
      assert.match(await announced(), new RegExp(`^${heading}`), `${outcome.state}: and it is said aloud`);

      h.firstTap.show({ ...saving, startedAt: 50_000 });
      assert.equal(shown(), "saving", outcome.state);
    }
  }

  const { h, shown, click } = await openFirstTapPopup({ deferredHostRequest: true });
  h.firstTap.show(saving);
  h.advance(20_000);
  await click("popup-earned-primary");
  h.firstTap.showAccess({ state: "waiting" });
  h.firstTap.show(failures[0][0]);
  assert.equal(shown(), "save-unconfirmed");
  h.firstTap.showAccess({ state: "not_allowed", automaticSaving: "on" });
  assert.equal(shown(), "save-unconfirmed", "the ask's outcome does not replace it");
});

test("access result outranks a failed save but shows a landed one", async () => {
  const saving = { state: "saving", workKey: "ao3:99800123", startedAt: 0, story: FIRST_TAP_STORY };
  const allowed = await openFirstTapPopup({ deferredHostRequest: true });
  allowed.h.firstTap.show(saving);
  allowed.h.advance(20_000);
  await allowed.click("popup-earned-primary");
  allowed.h.firstTap.showAccess({ state: "allowed", account: "connected", automaticSaving: "on", handOver: "in_place" });
  allowed.h.firstTap.show({ state: "failed", workKey: "ao3:99800123", reason: "unavailable", dispatch: "sent_unconfirmed", story: FIRST_TAP_STORY });
  assert.equal(allowed.shown(), "access-allowed", "from here the page saves the story by itself");

  const landed = await openFirstTapPopup({ deferredHostRequest: true });
  landed.h.firstTap.show(saving);
  landed.h.advance(20_000);
  await landed.click("popup-earned-primary");
  landed.h.firstTap.showAccess({ state: "not_allowed", automaticSaving: "on" });
  assert.equal(landed.sheet().kicker, null);
  landed.h.firstTap.show(FIRST_TAP_CONFIRMED);
  assert.equal(landed.shown(), "access-not-allowed");
  assert.equal(landed.sheet().kicker, "Saved to your Library", "the save is said to have landed, over what came of the ask");
});

test("repeated taps on Turn automatic saving on send one request", async () => {
  const opened = await openFirstTapPopup({ storageState: { prefAutoTrackEnabled: false } });
  const { h, element, text, shown, click } = opened;
  const settle = async () => { for (let attempt = 0; attempt < 6; attempt += 1) await flush(); };
  h.firstTap.show({ state: "awaiting_request", workKey: "ao3:99800123", preference: "off" });
  await click("popup-earned-secondary");
  assert.equal(text("popup-earned-secondary"), "Turn Save as you read on", "the button waits under its own name");
  assert.equal(element("popup-earned-secondary").disabled, true);
  assert.equal(text("popup-earned-primary"), "Save this story");
  await tapRegardless(opened, "popup-earned-secondary", "first_tap_automatic_saving_on");
  await settle();
  assert.equal(h.store.prefAutoTrackEnabled, true);
  assert.equal(h.document.getElementById("pref-auto-track").checked, true);
  assert.deepEqual(h.firstTap.commands, ["open", "open"], "one open: the background then saves this story, once");

  assert.equal(Number.isSafeInteger(h.firstTap.messages.at(-1).look), true);
  h.firstTap.answer({ view: { state: "saving", workKey: "ao3:99800123", startedAt: 5, story: null } });
  assert.equal(shown(), "saving");

  const granted = await openSavedFirstTapPopup({ grantedOrigins: [...FIVE_STORY_SITES], storageState: { prefAutoTrackEnabled: false } });
  granted.h.firstTap.showAccess({ state: "allowed", account: "connected", automaticSaving: "off", handOver: "in_place" });
  const before = granted.h.firstTap.commands.length;
  await granted.click("popup-earned-primary");
  assert.equal(granted.element("popup-earned-primary").disabled, true);
  await tapRegardless(granted, "popup-earned-primary", "first_tap_automatic_saving_on");
  for (let attempt = 0; attempt < 6; attempt += 1) await flush();
  assert.deepEqual(granted.h.firstTap.commands.slice(before), ["access_check"]);
});

test("failed preference store leaves the control and sends nothing", async () => {
  for (const view of [
    { state: "awaiting_request", workKey: "ao3:99800123", preference: "off" },
    null,
  ]) {
    const opened = await (view ? openFirstTapPopup : openSavedFirstTapPopup)({
      grantedOrigins: view ? [] : [...FIVE_STORY_SITES],
      storageState: { prefAutoTrackEnabled: false },
      storageWritesFail: (patch) => "prefAutoTrackEnabled" in patch,
    });
    const { h, element, click, announced, sheet } = opened;
    if (view) h.firstTap.show(view);
    else h.firstTap.showAccess({ state: "allowed", account: "connected", automaticSaving: "off", handOver: "in_place" });
    const button = view ? "popup-earned-secondary" : "popup-earned-primary";
    const control = h.document.getElementById("pref-auto-track");
    control.checked = false;
    const drawn = sheet();
    const said = await announced();
    const before = h.firstTap.commands.length;

    await click(button);
    for (let attempt = 0; attempt < 6; attempt += 1) await flush();
    assert.equal(h.store.prefAutoTrackEnabled, false, "nothing was stored");
    assert.equal(control.checked, false, "and the control shows what is stored, not what was asked for");
    assert.deepEqual(h.firstTap.commands.slice(before), [], "the background is asked nothing");
    assert.deepEqual(sheet(), drawn, "the sheet is as it was, in the words it already had");
    assert.equal(element(button).disabled, false, "with its button back");
    assert.equal(element(button).dataset.earnedAction, "first_tap_automatic_saving_on");
    assert.equal(await announced(), said, "and what it says is said again");
  }
});

test("Try again on not allowed moves focus to the headline", async () => {
  const { h, element, text, shown, click } = await openSavedFirstTapPopup();
  h.firstTap.showAccess({ state: "not_allowed", automaticSaving: "on" });
  const tapped = element("popup-earned-secondary");
  tapped.focus();
  assert.equal(h.document.activeElement, tapped);
  assert.equal(text("popup-earned-secondary"), "Try again");

  await click("popup-earned-secondary");
  assert.equal(shown(), "saved");
  assert.equal(text("popup-earned-secondary"), "Not now", "the same button now closes the sheet");
  assert.equal(tapped.dataset.earnedAction, "close");
  const heading = element("popup-earned-heading");
  assert.equal(h.document.activeElement, heading);
  assert.equal(heading.textContent, ASK_HEADING);
  assert.equal(heading.getAttribute("tabindex"), "-1", "it takes focus without joining the tab order");
  assert.equal(h.closeCalled, false);
});

function layOutFirstTapSheet(opened, { sheetHeight, contentEnds, ruleAndButton = 92, second = 44, between = 2 }) {
  const { h, element } = opened;
  const scroll = h.document.querySelector(".popup-earned-scroll");
  const pin = element("popup-earned-pin");
  const primary = element("popup-earned-primary");
  const secondary = element("popup-earned-secondary");
  const home = pin.querySelector(".popup-earned-actions");
  const give = (node, name, read) => Object.defineProperty(node, name, { get: read, configurable: true });
  const secondShown = () => !secondary.hidden && secondary.parentNode === home;
  h.window.innerHeight = sheetHeight;
  give(scroll, "offsetTop", () => 0);
  for (const child of scroll.children) {
    give(child, "offsetTop", () => 0);
    give(child, "offsetHeight", () => child.id === "popup-earned-scroll-actions" ? second : contentEnds);
  }
  give(primary, "offsetTop", () => 30);
  give(primary, "offsetHeight", () => 48);
  give(secondary, "offsetTop", () => 78 + between);
  give(secondary, "offsetHeight", () => second);
  const pinHeight = () => ruleAndButton + (secondShown() ? between + second : 0);
  give(pin, "offsetHeight", pinHeight);
  pin.getBoundingClientRect = () => ({ height: pinHeight(), top: 0, bottom: pinHeight() });
  h.window.dispatchEvent(new h.window.Event("resize"));
  return { scroll, pin, primary, secondary, home, section: element("popup-earned-permission") };
}

test("short sheet pins the main button and scrolls Not now", async () => {
  const opened = await openSavedFirstTapPopup();
  const { h, element } = opened;
  const { scroll, pin, primary, secondary, home, section } = layOutFirstTapSheet(opened, { sheetHeight: 283, contentEnds: 240 });
  assert.equal(section.classList.contains("popup-earned-fixed-pin"), true, "the action area is pinned");
  assert.equal(section.classList.contains("popup-earned-ax"), false);
  assert.equal(section.style.getPropertyValue("--trace-pin-height"), "92px", "and the content is given room to scroll clear of it");
  assert.equal(secondary.parentNode.id, "popup-earned-scroll-actions");
  assert.equal(secondary.parentNode.parentNode, scroll, "Not now joins what scrolls");
  assert.equal(secondary.parentNode.hidden, false);
  assert.deepEqual([...pin.querySelectorAll("p, button")].filter((node) => !node.hidden).map((node) => node.id),
    ["popup-earned-primary"], "only the main button is pinned");
  assert.equal(element("popup-earned-prompt").closest(".popup-earned-scroll"), scroll, "the picture scrolls, the button stays in reach");
  const order = ["popup-earned-heading", "popup-earned-lead", "popup-earned-prompt", "popup-earned-secondary", "popup-earned-primary"].map((id) => element(id));
  for (let index = 1; index < order.length; index += 1) {
    assert.ok(order[index - 1].compareDocumentPosition(order[index]) & h.window.Node.DOCUMENT_POSITION_FOLLOWING, order[index].id);
  }

  secondary.focus();
  for (let pass = 0; pass < 3; pass += 1) h.window.dispatchEvent(new h.window.Event("resize"));
  assert.equal(secondary.parentNode.id, "popup-earned-scroll-actions");
  assert.equal(h.document.activeElement, secondary, "and focus stays on a button that was moved");
  h.firstTap.show(FIRST_TAP_CONFIRMED);
  assert.equal(secondary.parentNode.id, "popup-earned-scroll-actions", "a redraw of the state leaves it there");
  assert.equal(section.classList.contains("popup-earned-fixed-pin"), true);

  layOutFirstTapSheet(opened, { sheetHeight: 700, contentEnds: 240 });
  assert.equal(secondary.parentNode, home);
  assert.equal(primary.nextElementSibling, secondary);
  assert.equal(element("popup-earned-scroll-actions").hidden, true);
  assert.equal(section.classList.contains("popup-earned-fixed-pin"), false);

  layOutFirstTapSheet(opened, { sheetHeight: 283, contentEnds: 240 });
  assert.equal(secondary.parentNode.id, "popup-earned-scroll-actions");
  h.firstTap.show({ state: "automatic" });
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
  assert.equal(secondary.parentNode, home);
});

test("short sheet at large text sizes pins nothing", async () => {
  const large = await openSavedFirstTapPopup();
  large.h.document.body.style.fontSize = "53px";
  const atLargest = layOutFirstTapSheet(large, { sheetHeight: 283, contentEnds: 900, ruleAndButton: 330, second: 120 });
  assert.equal(atLargest.secondary.parentNode, atLargest.home);
  assert.equal(atLargest.section.classList.contains("popup-earned-ax"), true);
  assert.equal(atLargest.section.classList.contains("popup-earned-fixed-pin"), false);

  const tall = await openSavedFirstTapPopup();
  const tooTall = layOutFirstTapSheet(tall, { sheetHeight: 283, contentEnds: 320, ruleAndButton: 180 });
  assert.equal(tooTall.secondary.parentNode, tooTall.home, "everything flows in reading order instead");
  assert.equal(tooTall.section.classList.contains("popup-earned-ax"), true);
  assert.equal(tooTall.section.classList.contains("popup-earned-fixed-pin"), false);

  const fits = await openSavedFirstTapPopup();
  const roomy = layOutFirstTapSheet(fits, { sheetHeight: 386, contentEnds: 190 });
  assert.equal(roomy.secondary.parentNode, roomy.home);
  assert.equal(roomy.section.classList.contains("popup-earned-fixed-pin"), false);
});

test("short sheet with the switch off keeps the old layout", async () => {
  const h = createPopupHarness({
    sessionMode: "kernel", promiseRuntime: true, earnedPermissionOnboarding: true,
    sessionSnapshot: { state: "connected", accountId: "account-a", canExecuteAuthenticated: true, reason: "none" },
  });
  for (let attempt = 0; attempt < 10; attempt += 1) await flush();
  const element = (id) => h.document.getElementById(id);
  const laid = layOutFirstTapSheet({ h, element }, { sheetHeight: 283, contentEnds: 240 });
  assert.equal(laid.secondary.parentNode, laid.home);
  assert.equal(element("popup-earned-scroll-actions"), null);
  assert.equal(element("popup-earned-note"), null);
  assert.equal(element("popup-earned-ask"), null);
  assert.equal(laid.section.classList.contains("popup-earned-ax"), true, "a pinned area over thirty percent of the sheet is not pinned, as before");
  assert.equal(laid.section.classList.contains("popup-earned-fixed-pin"), false);
  assert.deepEqual(h.firstTap.commands, []);
});

test("sheet styles pin the action area on a short sheet", () => {
  const css = fs.readFileSync(POPUP_CSS_PATH, "utf8");
  assert.match(css, /\.popup-earned-fixed-pin \.popup-earned-pin \{ position: fixed; left: 0; right: 0; bottom: 0;/);
  assert.match(css, /\.popup-earned-fixed-pin \.popup-earned-scroll \{[^}]*padding-bottom: calc\(8px \+ var\(--trace-pin-height, 0px\)\);/);
  assert.match(css, /body\[data-trace-first-tap-state\] \.popup-earned-fixed-pin \.popup-earned-pin \{ border-top: 1px solid var\(--rule\); \}/);
  assert.match(css, /\.popup-earned-scroll > \.popup-earned-actions \{ margin-top: 8px; \}/);
  assert.match(css, /\.popup-earned-ax \.popup-earned-pin \{ position: static;/, "and at the largest sizes it is not pinned at all");
  assert.match(css, /\.popup-earned-note button \{[^}]*min-height: 44px;/);
  assert.match(css, /\.popup-earned-note button:disabled \{ opacity: 0\.55;/);
});

test("release build actions sit in one column", () => {
  const css = fs.readFileSync(POPUP_CSS_PATH, "utf8");
  assert.match(css, /\.popup-earned-actions \{ display: flex; flex-direction: column; gap: 2px; \}/);
  assert.doesNotMatch(css, /\.popup-earned-actions \{[^}]*display: grid/);
});

test("release build offer uses the page's story name", async () => {
  const { h, sheet } = await openFirstTapPopup(RELEASE_SHEET);
  const offer = { state: "awaiting_request", workKey: "ao3:99800123", preference: "on", story: FIRST_TAP_STORY };
  h.firstTap.show(offer);
  assert.deepEqual(sheet(), {
    state: "save-on-request", kicker: null, heading: "The Long Way", body: null, record: "someone · AO3", second: null,
    rule: null, primary: "Save this story", secondary: null,
  });
  h.firstTap.show(FIRST_TAP_CONFIRMED);
  h.firstTap.show(offer);
  assert.equal(sheet().state, "saved", "an offer for the story just saved is not drawn over it");
  assert.equal(sheet().kicker, "Saved to your Library");
});

test("release build Save this story ignores a second tap", async () => {
  const { h, click, sheet, element } = await openFirstTapPopup(RELEASE_SHEET);
  h.firstTap.show({ state: "awaiting_request", workKey: "ao3:99800123", preference: "on", story: FIRST_TAP_STORY });
  await click("popup-earned-primary");
  assert.deepEqual(h.firstTap.commands, ["open", "save"]);
  assert.equal(typeof h.firstTap.messages.at(-1).look, "number", "the save carries the tap's number");
  assert.equal(element("popup-earned-primary").disabled, true, "the button shows it is waiting");
  await click("popup-earned-primary");
  assert.deepEqual(h.firstTap.commands, ["open", "save"], "a second tap sends nothing more");

  h.firstTap.answer({ view: { state: "saving", workKey: "ao3:99800123", startedAt: 0, story: FIRST_TAP_STORY } });
  assert.equal(sheet().state, "saving");
  h.advance(20_000);
  assert.deepEqual(h.firstTap.commands, ["open", "save"], "a save the background has is never sent again");
  h.firstTap.show(FIRST_TAP_CONFIRMED);
  h.advance(1_100);
  assert.equal(sheet().state, "saved");
  assert.equal(sheet().primary, ALLOW_BUTTON, "then the ask");
});

test("release build retries a silent save once on a new port", async () => {
  const { h, click, sheet, announced } = await openFirstTapPopup(RELEASE_SHEET);
  const ports = () => h.hostLifecycle.filter((name) => name === "trace-first-tap-popup-v1").length;
  h.firstTap.show({ state: "awaiting_request", workKey: "ao3:99800123", preference: "on", story: FIRST_TAP_STORY });
  await click("popup-earned-primary");
  const look = h.firstTap.messages.at(-1).look;
  assert.equal(ports(), 1);

  h.advance(4_000);
  assert.equal(ports(), 2, "a new port wakes a background that went to sleep under the sheet");
  assert.deepEqual(h.firstTap.commands, ["open", "save", "save"]);
  assert.equal(h.firstTap.messages.at(-1).look, look, "the same tap, sent again");
  assert.equal(h.firstTap.messages.at(-1).tabId, 7, "naming its tab, as a new port's first word must");
  assert.equal(sheet().state, "save-on-request", "still waiting on its answer");

  h.advance(4_000);
  assert.deepEqual(sheet(), {
    state: "save-unconfirmed", kicker: null, heading: "Trace couldn’t confirm this save",
    body: "It may have saved anyway. Check again to find out.", record: null, second: null, rule: null,
    primary: "Check again", secondary: null,
  });
  assert.match(await announced(), /Trace couldn’t confirm this save/);
  assert.deepEqual(h.firstTap.commands, ["open", "save", "save"], "and it is never sent a third time");

  await click("popup-earned-primary");
  assert.equal(ports(), 3);
  assert.equal(h.firstTap.commands.at(-1), "open");
});

async function releaseBackground({ tabAccess = true } = {}) {
  const { pathToFileURL } = require("node:url");
  const { installFirstTapSave } = await import(
    pathToFileURL(path.join(__dirname, "..", ".trace-build", "extension-runtime", "first-tap-runtime.mjs")).href
  );
  const STORY_URL = "https://archiveofourown.org/works/99800123";
  const world = {
    saves: [], injected: [], page: null, store: {}, workers: 0, links: [], tabAccess: new Set(tabAccess ? [7] : []),
    granted: false, registered: [],
  };
  let worker = null;
  const wake = () => {
    world.workers += 1;
    let connect = null;
    installFirstTapSave({
      runtime: { id: "trace-test", onConnect: { addListener(fn) { connect = fn; } }, onMessage: { addListener() {} } },
      saveOnOpen: false,
      mode: "promise",
      origins: FULL_EARNED_ORIGINS,
      registrationIds: ["trace-archive-automation-v1", "trace-ao3-saved-filters-v1"],
      permissions: {
        async contains() { return world.granted; },
        async getAll() { return { origins: world.granted ? [...FULL_EARNED_ORIGINS] : [] }; },
        request() { throw new Error("the background never asks for website access"); },
      },
      accessSettleDelaysMs: [],
      scripting: {
        async executeScript({ target }) {
          if (!world.tabAccess.has(target.tabId)) throw new Error("Trace has no access to this page");
          world.injected.push(target.tabId);
          world.page = "manual";
        },
        async getRegisteredContentScripts() { return world.registered.map((id) => ({ id })); },
        async registerContentScripts() { throw new Error("a first tap registers nothing"); },
        async unregisterContentScripts() { throw new Error("a first tap unregisters nothing"); },
      },
      tabs: {
        async query() { throw new Error("no tab is listed"); },
        async reload() { throw new Error("no page is reloaded"); },
        async sendMessage(_tabId, message) {
          if (world.page === null) throw new Error("no page script in that tab");
          if (message.type !== "TRACE_FIRST_TAP_COLLECT") return { ok: true };
          return {
            ok: true, workKey: "ao3:99800123", title: "The Long Way", author: "someone",
            payload: { s: "ao3", at: "2026-10-12T12:00:00.000Z", item: { src: "ao3", ctx: "story", u: STORY_URL, t: "The Long Way" } },
          };
        },
      },
      storage: {
        async get(key) { return Object.hasOwn(world.store, key) ? { [key]: world.store[key] } : {}; },
        async set(patch) { Object.assign(world.store, JSON.parse(JSON.stringify(patch))); },
        async remove(key) { delete world.store[key]; },
      },
      session: {
        async accountForThisOpen() { return { state: "verified", binding: "1.account-a" }; },
        pageBinding() { return "1.account-a"; },
        snapshot() { return { accountId: "account-a" }; },
        async automaticSaving() { return "on"; },
        publicationScope() { return { accountId: "account-a", epoch: 1 }; },
        async executeAuthenticated() { return { kind: "unavailable" }; },
        async saveStoryWithEvidence(command, observer) {
          await observer.beforeWrite();
          world.saves.push(command);
          return {
            result: {
              kind: "confirmed", intent: "ensure_saved", source: "mutation", projection: "published", receipt: "published", handoff: "not_present",
              confirmation: { workKey: "ao3:99800123", entryId: "00000000-0000-4000-8000-000000000123", entry: FIRST_TAP_ENTRY, syncVersion: "2026-10-12T12:00:00.000Z" },
            },
            dispatch: "confirmed",
          };
        },
        async storyPresence() { return { kind: "unknown" }; },
        attachStoryAdmission() {},
      },
      async fetch() { throw new Error("no request leaves this test"); },
      apiBase: "https://api.trace.test",
      now: () => 1_800_000_000_000,
    });
    return { connect: (port) => connect(port) };
  };
  const clone = (message) => JSON.parse(JSON.stringify(message));
  const connect = () => {
    if (!worker) worker = wake();
    const link = { dead: false, toPopup: [], toBackground: [], popupClosed: [], backgroundClosed: [] };
    world.links.push(link);
    worker.connect({
      name: "trace-first-tap-popup-v1",
      sender: { id: "trace-test", url: "safari-web-extension://trace-test/popup.html" },
      postMessage(message) { if (!link.dead) setImmediate(() => link.toPopup.forEach((fn) => fn(clone(message)))); },
      onMessage: { addListener(fn) { link.toBackground.push(fn); } },
      onDisconnect: { addListener(fn) { link.backgroundClosed.push(fn); } },
    });
    return {
      postMessage(message) { if (!link.dead) setImmediate(() => link.toBackground.forEach((fn) => fn(clone(message)))); },
      onMessage: { addListener(fn) { link.toPopup.push(fn); } },
      onDisconnect: { addListener(fn) { link.popupClosed.push(fn); } },
      disconnect() { link.dead = true; link.backgroundClosed.forEach((fn) => fn()); },
    };
  };
  return {
    world,
    connect,
    sleep({ saysSo }) {
      worker = null;
      for (const link of world.links) {
        if (link.dead) continue;
        link.dead = true;
        if (saysSo) link.popupClosed.forEach((fn) => fn());
      }
    },
  };
}

async function until(condition, h) {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 2));
    await flush();
  }
  assert.fail(`timed out; the sheet shows ${h?.document.body.dataset.traceFirstTapState}`);
}

test("end to end, a tap saves once after the background sleeps", async () => {
  for (const saysSo of [true, false]) {
    const background = await releaseBackground();
    const { h, click, sheet } = await openFirstTapPopup({ ...RELEASE_SHEET, firstTapConnect: background.connect });
    await until(() => sheet().state === "save-on-request", h);
    assert.equal(sheet().heading, "The Long Way", "the offer names the story, read from its page");
    assert.equal(sheet().record, "someone · AO3");
    assert.deepEqual(background.world.saves, [], "opening Trace saved nothing");

    background.sleep({ saysSo });
    await click("popup-earned-primary");
    if (!saysSo) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(sheet().state, "save-on-request");
      h.advance(4_000);
    }
    await until(() => sheet().state === "saved" || sheet().state === "saving", h);
    await until(() => sheet().state === "saved", h);
    assert.equal(background.world.saves.length, 1, `one save (${saysSo ? "Safari said the port closed" : "it did not"})`);
    assert.equal(background.world.saves[0].workKey, "ao3:99800123");
    assert.equal(background.world.workers, 2, "made by a background the tap woke");
    assert.equal(sheet().kicker, "Saved to your Library");
    h.advance(20_000);
    assert.equal(background.world.saves.length, 1, "and never sent again");
  }
});

test("end to end, a tap without page access is not sent", async () => {
  const background = await releaseBackground({ tabAccess: false });
  const { h, click, sheet } = await openFirstTapPopup({ ...RELEASE_SHEET, firstTapConnect: background.connect });
  await until(() => sheet().state === "save-on-request", h);
  assert.equal(sheet().heading, "This story", "a page that cannot be read is not named");
  await click("popup-earned-primary");
  await until(() => sheet().state === "save-not-sent", h);
  assert.equal(sheet().heading, "Trace couldn’t connect");
  assert.equal(sheet().primary, "Try again");
  assert.deepEqual(background.world.saves, []);
});

test("Import open tabs is offered on any page", async () => {
  const h = await iosReaderImportHarness({ activeTab: { kind: "unsupported" } }, {
    importResponse: { ok: true, state: "ready_to_open", handoffID: HANDOFF_ID,
      expiresAtMs: Date.now() + 600000, snapshot: { state: "connected" }, found: { stories: 28, tabs: 30 } },
  });
  openAddStories(h);
  const button = h.document.getElementById("popup-import-open-tabs");
  assert.equal(isDisplayed(h, button), true);
  assert.equal(button.textContent, "Import open tabs");
  assert.equal(h.document.getElementById("popup-open-tabs-help").textContent,
    "Trace lists the stories in your open AO3 and FanFiction.net tabs so you can pick which ones to add in Trace. It won’t close any tabs.");
  assert.equal(h.messages.filter(m => m.type === "TRACE_IMPORT_OPEN_TABS").length, 0);
  button.click(); await flush(); await flush();
  assert.equal(h.messages.filter(m => m.type === "TRACE_IMPORT_OPEN_TABS").length, 1);
  assert.equal(h.document.getElementById("popup-import-open-native").textContent, "Review in Trace");
  assert.equal(h.document.getElementById("popup-open-tabs-help").textContent, "Found 28 stories in 30 tabs.");
  assert.equal(h.document.getElementById("popup-import-open-native").hidden, false);
});

test("empty open-story scan explains access and sleeping tabs", async () => {
  const h = await iosReaderImportHarness({}, { importResponse: { ok: false, error: "no_readable_tabs" } });
  h.document.getElementById("popup-import-open-tabs").click(); await flush(); await flush();
  assert.match(h.document.getElementById("popup-open-tabs-help").textContent, /Allow Trace.*sleeping story tabs/);
  assert.equal(h.document.getElementById("popup-import-open-tabs").disabled, false);
  assert.equal(h.document.getElementById("popup-import-open-native").hidden, true);
  const off = await iosReaderImportHarness({ nativeImport: false });
  assert.equal(isDisplayed(off, off.document.getElementById("popup-import-open-tabs")), false);
});

for (const error of ["no_readable_tabs", "collect_failed"]) {
for (const importable of [true, false]) {
test(`failed rescan restores page import only if eligible (${error}, importable=${importable})`, async () => {
  const response = { ok: true, state: "ready_to_open", handoffID: HANDOFF_ID,
    expiresAtMs: Date.now() + 600000, snapshot: { state: "connected" } };
  const h = await iosReaderImportHarness(importable ? {} : { activeTab: { kind: "unsupported" } }, { importResponse: response });
  openAddStories(h);
  const button = h.document.getElementById("popup-import-open-tabs");
  const pageImport = h.document.getElementById("popup-import");
  assert.equal(isDisplayed(h, pageImport), importable);
  button.click(); await flush(); await flush();
  assert.equal(h.document.getElementById("popup-import-open-native").hidden, false);
  assert.equal(pageImport.hidden, true);
  Object.assign(response, { ok: false, error });
  button.click();
  assert.equal(h.document.getElementById("popup-import-open-native").hidden, true);
  await flush(); await flush();
  assert.equal(h.document.getElementById("popup-import-open-native").hidden, true);
  assert.equal(isDisplayed(h, pageImport), importable);
  if (importable) {
    assert.equal(pageImport.disabled, false);
    pageImport.click(); await flush(); await flush();
    assert.deepEqual(importTriggers(h), ONE_IMPORT, "Page import remains usable after a failed replacement scan");
  }
});
}
}

test("open tabs wording while reading, singular for one", async () => {
  const h = await iosReaderImportHarness({}, { importResponse: { ok: true, state: "ready_to_open", handoffID: HANDOFF_ID,
    expiresAtMs: Date.now() + 600000, snapshot: { state: "connected" }, found: { stories: 1, tabs: 1 } } });
  const button = h.document.getElementById("popup-import-open-tabs");
  const help = h.document.getElementById("popup-open-tabs-help");
  button.click();
  assert.equal(button.textContent, "Reading your tabs…");
  assert.equal(help.textContent, "Keep this open while Trace reads your tabs.");
  assert.equal(button.disabled, true);
  await flush(); await flush();
  assert.equal(button.textContent, "Import open tabs");
  assert.equal(help.textContent, "Found 1 story in 1 tab.");
});

function handoverPopup(sessionSnapshotResponses) {
  return createPopupHarness({
    sessionMode: "kernel",
    promiseRuntime: true,
    earnedPermissionOnboarding: true,
    userAgent: IPHONE_USER_AGENT,
    popupUrl: "safari-web-extension://trace/popup.html",
    activeTab: { id: 7, url: "https://archiveofourown.org/works/99800123" },
    grantedOrigins: [...FULL_EARNED_ORIGINS],
    storageState: { traceEarnedPermissionOnboardingV1: { completedAt: Date.now() - 5_000 } },
    sessionSnapshotResponses,
    popupState: {
      ok: true, authState: { state: "connected" }, firstSaveSeen: true, libraryCount: 12, libraryLimit: 100,
      pro: false, capacity: null, activeTab: STORY, activeWork: SAVED_STORY, autoTrackEnabled: true, nativeImport: true,
    },
  });
}

async function settleHandover(h, ms) {
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
  if (ms) h.advance(ms);
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
}

test("handoff re-asks for a session reply Safari drops", async () => {
  const h = handoverPopup([{ held: true }, { ok: true, snapshot: CONNECTED_AUTH }]);
  await settleHandover(h);
  assert.equal(h.document.body.dataset.tracePopupStateCode, "saving-story", "the handoff, as it is drawn");
  assert.equal(snapshotRequests(h), 1);

  await settleHandover(h, 4_200);
  assert.equal(snapshotRequests(h), 2, "a reply that never came is asked for again, which wakes the background");
  assert.equal(h.document.body.dataset.tracePopupStateCode, "in-library", "the story is shown as it is in the Library");
  assert.doesNotMatch(earnedText(h), /Saving this story/);
  assert.equal(isDisplayed(h, h.document.getElementById("popup-earned-open")), true, "and Open in Trace is in reach");

  h.answerSnapshot({ ok: true, snapshot: { state: "verifying", reason: "none" } });
  await settleHandover(h);
  assert.equal(h.document.body.dataset.tracePopupStateCode, "in-library");
});

test("handoff uses a late session reply when it still applies", async () => {
  const h = handoverPopup(Array(3).fill({ held: true }));
  for (let round = 0; round < 4; round += 1) await settleHandover(h, 4_700);
  assert.equal(snapshotRequests(h), 3);
  assert.equal(earnedHeading(h), COULD_NOT_CONNECT);

  h.answerSnapshot({ ok: true, snapshot: CONNECTED_AUTH });
  await settleHandover(h);
  assert.equal(h.document.body.dataset.tracePopupStateCode, "in-library", "the first reply, late, is taken");
  assert.equal(isDisplayed(h, h.document.getElementById("popup-earned-open")), true);
  const asked = snapshotRequests(h);

  h.answerSnapshot({ ok: true, snapshot: { state: "verifying", reason: "none" } });
  await settleHandover(h, 20_000);
  assert.equal(h.document.body.dataset.tracePopupStateCode, "in-library");
  assert.equal(snapshotRequests(h), asked, "and nothing more is asked");
});

test("late reply never overrides Try again", async () => {
  const h = handoverPopup([{ held: true }, { held: true }, { held: true }, { ok: true, snapshot: CONNECTED_AUTH }]);
  for (let round = 0; round < 4; round += 1) await settleHandover(h, 4_700);
  assert.equal(earnedHeading(h), COULD_NOT_CONNECT);
  const tryAgain = [...h.document.querySelectorAll("#popup-earned-permission button")]
    .find((button) => !button.hidden && /Try again/.test(button.textContent));
  tryAgain.click();
  await settleHandover(h);
  assert.equal(h.document.body.dataset.tracePopupStateCode, "in-library", "Try again's read is answered");

  h.answerSnapshot({ ok: true, snapshot: { state: "signed_out", reason: "credential_absent" } });
  await settleHandover(h);
  assert.equal(h.document.body.dataset.tracePopupStateCode, "in-library", "it is older than the answer shown");
});

test("late reply does not block the next request's reply", async () => {
  const h = handoverPopup([{ held: true }, { held: true }]);
  await settleHandover(h, 4_500);
  assert.equal(snapshotRequests(h), 2, "asked again once the first was past its deadline");
  h.answerSnapshot({ ok: true, snapshot: CONNECTED_AUTH });
  await settleHandover(h);
  assert.equal(h.document.body.dataset.tracePopupStateCode, "in-library", "the first, late, is taken");
  h.answerSnapshot({ ok: true, snapshot: { state: "signed_out", reason: "credential_absent" } });
  await settleHandover(h);
  assert.notEqual(h.document.body.dataset.tracePopupStateCode, "in-library", "the newer reply is taken");
});

test("late reply does not override a newer reply", async () => {
  const h = handoverPopup([{ held: true }, { ok: true, snapshot: CONNECTED_AUTH }]);
  await settleHandover(h, 4_200);
  await settleHandover(h);
  assert.equal(h.document.body.dataset.tracePopupStateCode, "in-library");
  h.answerSnapshot({ ok: true, snapshot: { state: "signed_out", reason: "credential_absent" } });
  await settleHandover(h);
  assert.equal(h.document.body.dataset.tracePopupStateCode, "in-library");
});

test("Saving this story times out to Try again", async () => {
  const verifying = { ok: true, snapshot: { state: "verifying", reason: "none" } };
  const h = handoverPopup([...Array(40).fill(verifying), { ok: true, snapshot: CONNECTED_AUTH }]);
  await settleHandover(h);
  for (let round = 0; round < 40; round += 1) await settleHandover(h, 1_000);
  assert.notEqual(h.document.body.dataset.tracePopupStateCode, "saving-story", "the wait is bounded");
  assert.doesNotMatch(earnedText(h), /Saving this story/);
  assert.equal(earnedHeading(h), COULD_NOT_CONNECT, "and says what is known, in words it already has");
  const asked = snapshotRequests(h);
  const primary = [...h.document.querySelectorAll("#popup-earned-permission button")]
    .find((button) => !button.hidden && /Try again/.test(button.textContent));
  assert.ok(primary, "with a way to ask again");
  primary.click();
  await settleHandover(h, 1_000);
  assert.ok(snapshotRequests(h) > asked, "Try again asks the session again");
});

test("all replies lost does not stick on Saving this story", async () => {
  const h = handoverPopup(Array(12).fill({ held: true }));
  for (let round = 0; round < 20; round += 1) await settleHandover(h, 4_000);
  assert.notEqual(h.document.body.dataset.tracePopupStateCode, "saving-story");
  assert.doesNotMatch(earnedText(h), /Saving this story/);
  assert.equal(earnedHeading(h), COULD_NOT_CONNECT);
});

test("silent story page after reload does not stick on Saving", async () => {
  const { h, popupState } = setupPopupOnStory({ sessionSnapshot: CONNECTED_AUTH });
  popupState.authState = CONNECTED_AUTH;
  await settle(h);
  assert.equal(earnedHeading(h), "Saving this story…");
  assert.deepEqual(h.reloads, [7], "the page was reloaded to start Trace on it");
  await pass(h, 19_999);
  assert.equal(earnedHeading(h), "Saving this story…");
  await pass(h, 1);
  assert.equal(h.document.body.dataset.tracePopupStateCode, "still-saving", "the wait is bounded and says it is still confirming");
  assert.equal(h.document.getElementById("popup-earned-secondary").textContent, "Check again");

  popupState.activeWork = { workKey: "ao3:99800123", status: "saved", entry: { canonicalReaderStatus: "SAVED" }, syncVersion: "v1" };
  h.document.getElementById("popup-earned-secondary").click();
  await settle(h, 12);
  assert.equal(h.document.body.dataset.tracePopupStateCode, "story-saved");
});

const ALLOWED_ON = { state: "allowed", account: "connected", automaticSaving: "on", handOver: "in_place" };
const firstTapPorts = (h) => h.hostLifecycle.filter((name) => name === "trace-first-tap-popup-v1").length;
async function flushed(h, ms = 0) {
  if (ms) h.advance(ms);
  for (let attempt = 0; attempt < 8; attempt += 1) await flush();
}

test("after Always Allow an unseen yes is rechecked until allowed", async () => {
  const { h, shown, text, click } = await openSavedFirstTapPopup();
  await click("popup-earned-primary");
  await flushed(h);
  assert.equal(h.firstTap.messages.at(-1).command, "access_answered");
  assert.equal(h.firstTap.messages.at(-1).returned, true);
  h.firstTap.showAccess({ state: "not_known" });
  assert.equal(shown(), "access-not-known");

  await flushed(h, 1_000);
  assert.equal(h.firstTap.commands.at(-1), "access_unanswered", "a yes is looked at again without a tap");
  h.firstTap.showAccess(ALLOWED_ON);
  assert.equal(shown(), "access-allowed");
  assert.equal(text("popup-earned-heading"), "Trace now saves as you read");

  const count = h.firstTap.commands.length;
  await flushed(h, 30_000);
  assert.equal(h.firstTap.commands.length, count);
});

const replyTo = (h, order, message) => { for (const listener of h.firstTap.listeners) listener({ ...message, order }); };

test("after Always Allow a slow earlier check loses to a later one", async () => {
  const { h, shown, click } = await openSavedFirstTapPopup();
  await click("popup-earned-primary");
  await flushed(h);
  const answered = h.firstTap.messages.at(-1);
  assert.equal(answered.command, "access_answered");
  replyTo(h, answered.order, { access: { state: "not_known" } });
  assert.equal(shown(), "access-not-known");

  await flushed(h, 1_000);
  const earlier = h.firstTap.messages.at(-1);
  await flushed(h, 2_000);
  const later = h.firstTap.messages.at(-1);
  assert.deepEqual([earlier.command, later.command], ["access_unanswered", "access_unanswered"]);
  replyTo(h, later.order, { access: ALLOWED_ON });
  assert.equal(shown(), "access-allowed");
  replyTo(h, earlier.order, { access: { state: "not_known" } });
  assert.equal(shown(), "access-allowed", "the slow earlier word is let go");
  assert.ok(later.order > earlier.order, "each request goes out under a higher number");
});

test("after Always Allow a check mid-request keeps the full answer", async () => {
  const granted = [];
  const { h, shown, click } = await openSavedFirstTapPopup({ deferredHostRequest: true, grantedOrigins: granted });
  await click("popup-earned-primary");
  await flushed(h);
  replyTo(h, h.firstTap.messages.at(-1).order, { access: { state: "waiting" } });
  granted.push(...FIVE_STORY_SITES);
  h.finishHostRequest(true);
  await flushed(h);
  const answered = h.firstTap.messages.at(-1);
  assert.equal(answered.command, "access_answered");
  await flushed(h, 2_000);
  const look = h.firstTap.messages.at(-1);
  assert.equal(look.command, "access_waiting");
  replyTo(h, look.order, { access: { state: "registration_unknown" } });
  replyTo(h, answered.order, { access: ALLOWED_ON });
  assert.equal(shown(), "access-allowed");
});

test("after Always Allow a checking background is not resent", async () => {
  const { h, shown, sheet, click } = await openSavedFirstTapPopup();
  await click("popup-earned-primary");
  await flushed(h);
  const answered = h.firstTap.messages.at(-1);
  assert.equal(answered.command, "access_answered");
  const drawn = sheet();
  replyTo(h, undefined, { checking: answered.order });
  assert.deepEqual(sheet(), drawn, "the word draws nothing");

  await flushed(h, 6_000);
  assert.equal(firstTapPorts(h), 1, "the port it is checking on is kept");
  replyTo(h, answered.order, { access: ALLOWED_ON });
  assert.equal(shown(), "access-allowed");
  await flushed(h, 30_000);
  assert.equal(firstTapPorts(h), 1);
});

test("after Always Allow a checking message keeps the port", async () => {
  const { h, shown, click } = await openSavedFirstTapPopup();
  await click("popup-earned-primary");
  await flushed(h);
  const answered = h.firstTap.messages.at(-1);
  h.advance(4_000);
  replyTo(h, undefined, { checking: answered.order });
  await flushed(h);
  assert.equal(firstTapPorts(h), 1, "the answer is not sent again over a new port");
  replyTo(h, answered.order, { access: ALLOWED_ON });
  assert.equal(shown(), "access-allowed");
  await flushed(h, 30_000);
  assert.equal(firstTapPorts(h), 1);
});

test("after Always Allow a check finding sites allowed wins", async () => {
  const granted = [];
  const { h, shown, click } = await openSavedFirstTapPopup({ deferredHostRequest: true, grantedOrigins: granted });
  await click("popup-earned-primary");
  await flushed(h);
  replyTo(h, h.firstTap.messages.at(-1).order, { access: { state: "waiting" } });
  granted.push(...FIVE_STORY_SITES);
  h.finishHostRequest(true);
  await flushed(h);
  const answered = h.firstTap.messages.at(-1);
  await flushed(h, 2_000);
  const look = h.firstTap.messages.at(-1);
  assert.equal(look.command, "access_waiting");
  replyTo(h, look.order, { access: ALLOWED_ON });
  assert.equal(shown(), "access-allowed");
  replyTo(h, answered.order, { access: { state: "not_known" } });
  assert.equal(shown(), "access-allowed", "nothing is fuller than allowed");
});

test("after Always Allow a background gone quiet is resent once", async () => {
  const { h, shown, click } = await openSavedFirstTapPopup();
  await click("popup-earned-primary");
  await flushed(h);
  const answered = h.firstTap.messages.at(-1);
  await flushed(h, 1_000);
  replyTo(h, undefined, { checking: answered.order });
  await flushed(h, 11_999);
  assert.equal(firstTapPorts(h), 1);
  const before = h.firstTap.messages.length;
  await flushed(h, 1);
  assert.equal(firstTapPorts(h), 2, "then a new port, twelve seconds after the word");
  const after = h.firstTap.messages.slice(before).filter(({ command }) => command !== "access_waiting");
  assert.deepEqual(after.map(({ command }) => command), ["open", "access_answered"]);
  await flushed(h, 60_000);
  assert.equal(firstTapPorts(h), 2, "and only once");
  replyTo(h, h.firstTap.messages.at(-1).order, { access: ALLOWED_ON });
  assert.equal(shown(), "access-allowed");
});

test("after Always Allow the answer is resent once over a new port", async () => {
  const { h, shown, click } = await openSavedFirstTapPopup();
  await click("popup-earned-primary");
  await flushed(h);
  assert.equal(h.firstTap.commands.at(-1), "access_answered");
  assert.equal(firstTapPorts(h), 1);
  const before = h.firstTap.messages.length;

  await flushed(h, 4_000);
  assert.equal(firstTapPorts(h), 2, "a new port wakes a background");
  const after = h.firstTap.messages.slice(before).filter(({ command }) => command !== "access_waiting");
  assert.deepEqual(after.map(({ command }) => command), ["open", "access_answered"], "opened on the story, then the answer");
  assert.equal(after.at(-1).returned, true, "with Safari's answer as it was");
  await flushed(h, 20_000);
  assert.equal(firstTapPorts(h), 2, "and only once");
  h.firstTap.showAccess(ALLOWED_ON);
  assert.equal(shown(), "access-allowed");
});

test("Check again on not known resends to a sleeping background", async () => {
  const { h, element, click, shown, announced } = await openSavedFirstTapPopup({ grantedOrigins: [...FIVE_STORY_SITES] });
  h.firstTap.showAccess({ state: "not_known" });
  assert.equal(shown(), "access-not-known");
  await click("popup-earned-secondary");
  await flushed(h);
  assert.equal(shownText(element("popup-earned-secondary")), "Checking…", "the tap shows at once");
  const look = h.firstTap.messages.at(-1).look;
  const ports = firstTapPorts(h);

  await flushed(h, 4_000);
  assert.equal(firstTapPorts(h), ports + 1, "with no word back, a new port");
  assert.deepEqual(h.firstTap.commands.slice(-2), ["open", "access_check"]);
  assert.equal(h.firstTap.messages.at(-1).look, look, "the same tap, sent again");
  assert.equal(shownText(element("popup-earned-secondary")), "Checking…");

  h.firstTap.answer({ access: ALLOWED_ON });
  assert.equal(shown(), "access-allowed");
  assert.match(await announced(), /Trace now saves as you read\./);
});

test("Check again on an unconfirmed save reopens after sleep", async () => {
  const unconfirmed = { state: "failed", workKey: "ao3:99800123", reason: "unavailable", dispatch: "sent_unconfirmed", story: FIRST_TAP_STORY };
  const { h, element, click, shown } = await openFirstTapPopup();
  h.firstTap.show(unconfirmed);
  const before = h.firstTap.commands.length;
  await click("popup-earned-primary");
  const look = h.firstTap.messages.at(-1).look;
  await flushed(h, 3_999);
  assert.deepEqual(h.firstTap.commands.slice(before), ["check"], "a look has a few seconds to be answered");
  await flushed(h, 1);
  assert.equal(firstTapPorts(h), 2, "then a new port");
  assert.deepEqual(h.firstTap.commands.slice(before), ["check", "open", "check"], "opens on the story, then the same look");
  assert.equal(h.firstTap.messages.at(-1).look, look);
  assert.equal(shownText(element("popup-earned-primary")), "Checking…");
  h.firstTap.answer({ view: { state: "failed", workKey: "ao3:99800123", reason: "unavailable", dispatch: "not_in_library", story: FIRST_TAP_STORY } });
  assert.equal(shown(), "save-not-in-library");
});

test("end to end, Always Allow after the background stops", async () => {
  for (const saysSo of [true, false]) {
    const background = await releaseBackground();
    const granted = [];
    const { h, click, sheet, text } = await openFirstTapPopup({
      ...RELEASE_SHEET, firstTapConnect: background.connect, deferredHostRequest: true, grantedOrigins: granted,
    });
    await until(() => sheet().state === "save-on-request", h);
    await click("popup-earned-primary");
    await until(() => sheet().state === "saved", h);
    h.advance(1_100);
    await until(() => text("popup-earned-primary") === ALLOW_BUTTON, h);
    await click("popup-earned-primary");
    await until(() => sheet().state === "access-waiting", h);

    background.sleep({ saysSo });
    granted.push(...FIVE_STORY_SITES);
    background.world.granted = true;
    background.world.registered = ["trace-archive-automation-v1", "trace-ao3-saved-filters-v1"];
    h.finishHostRequest(true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    if (!saysSo) h.advance(4_000);
    await until(() => sheet().state === "access-allowed", h);
    assert.equal(text("popup-earned-heading"), "Trace now saves as you read", saysSo ? "Safari said the port closed" : "it did not");
    assert.equal(background.world.saves.length, 1, "one save throughout");
  }
});

test("iOS Try again during an unanswered read lands on the answer", async () => {
  const h = iosLinkedPopupHarness([UNREADABLE_REPLY, SLOW_REPLY, CONNECTED_REPLY]);
  await settle(h);
  await pass(h, 1000);
  assert.equal(snapshotRequests(h), 2);
  await pass(h, 9000);
  assert.equal(earnedHeading(h), COULD_NOT_CONNECT);

  h.document.getElementById("popup-earned-secondary").click();
  await settle(h);
  assert.equal(snapshotRequests(h), 3, "the tap asks afresh, which wakes the background");
  assert.equal(h.document.body.dataset.tracePopupState, "connected", "and the answer is shown");
});

test("iOS Try again with a lost read keeps a working button", async () => {
  const h = iosLinkedPopupHarness([UNREADABLE_REPLY, SLOW_REPLY, SLOW_REPLY, SLOW_REPLY]);
  await settle(h);
  await pass(h, 10_000);
  assert.equal(earnedHeading(h), COULD_NOT_CONNECT);
  for (let tap = 1; tap <= 2; tap += 1) {
    const asked = snapshotRequests(h);
    h.document.getElementById("popup-earned-secondary").click();
    await settle(h);
    assert.equal(earnedHeading(h), CONNECTING, "the tap shows at once");
    assert.equal(snapshotRequests(h), asked + 1, "and asks every time");
    await pass(h, 10_000);
    assert.equal(earnedHeading(h), COULD_NOT_CONNECT);
    assert.equal(h.document.getElementById("popup-earned-secondary").textContent, "Try again");
  }
});

test("ask shows Safari's prompt picture, hidden from VoiceOver", async () => {
  const { h, element } = await openSavedFirstTapPopup();
  const picture = element("popup-earned-prompt");
  assert.ok(picture, "with the ask on the sheet");
  assert.equal(picture.previousElementSibling, element("popup-earned-lead"));
  assert.equal(picture.parentNode, element("popup-earned-lead-row"), "under the body, which runs full width");
  assert.equal(picture.getAttribute("aria-hidden"), "true", "the body already says it");
  const buttons = [...picture.querySelectorAll(".popup-earned-prompt-button")];
  assert.deepEqual(buttons.map((node) => node.textContent), ["Allow for One Day", "Always Allow", "Don’t Allow"]);
  assert.deepEqual(buttons.filter((node) => node.classList.contains("chosen")).map((node) => node.textContent), ["Always Allow"]);
  assert.doesNotMatch(picture.textContent, /AO3|FanFiction|<img|<svg/, "Safari's own buttons, nothing else named");
  assert.equal(picture.querySelector("img, svg"), null, "drawn in the page, no image or logo");

  h.firstTap.showAccess({ state: "partial", granted: 2, total: 5 });
  assert.equal(isDisplayed(h, picture), false);

  const large = await openSavedFirstTapPopup();
  large.h.document.body.style.fontSize = "53px";
  large.h.window.dispatchEvent(new large.h.window.Event("resize"));
  assert.equal(isDisplayed(large.h, large.element("popup-earned-prompt")), false);

  const css = fs.readFileSync(POPUP_CSS_PATH, "utf8");
  assert.match(css, /\.popup-earned-lead-row \{[^}]*flex-direction: column;/, "the lead, then the picture below it");
  assert.match(css, /\.popup-earned-lead-row > \.popup-earned-prompt \{[^}]*align-self: center;/, "centred");
  assert.match(css, /\.popup-earned-prompt-sheet \{[^}]*font: 500 0\.7em\/1\.2/, "20% larger than before");
  for (const rule of css.match(/[^{}]*popup-earned-prompt[^{}]*\{[^}]*\}/g)) {
    assert.doesNotMatch(rule, /animation|transition/, rule);
  }
});

test("ask on a story page matches the sheet, list page keeps rule", async () => {
  const story = createPopupHarness({
    sessionMode: "kernel", promiseRuntime: true, earnedPermissionOnboarding: true,
    sessionSnapshot: { state: "connected", accountId: "account-a", canExecuteAuthenticated: true, reason: "none" },
  });
  for (let attempt = 0; attempt < 10; attempt += 1) await flush();
  assert.equal(story.document.getElementById("popup-earned-heading").textContent, "Let Trace save stories automatically");
  assert.equal(story.document.getElementById("popup-earned-lead").querySelector("b").textContent, "Always Allow");
  assert.equal(isDisplayed(story, story.document.getElementById("popup-earned-prompt")), true);
  assert.equal(shownText(story.document.getElementById("popup-earned-rule")), null);

  const list = createPopupHarness({
    sessionMode: "kernel", promiseRuntime: true, earnedPermissionOnboarding: true,
    activeTab: { id: 7, url: "https://archiveofourown.org/tags/Fluff/works" },
    sessionSnapshot: { state: "connected", accountId: "account-a", canExecuteAuthenticated: true, reason: "none" },
  });
  for (let attempt = 0; attempt < 10; attempt += 1) await flush();
  assert.equal(list.document.getElementById("popup-earned-heading").textContent, "Let Trace save stories as you read");
  assert.equal(list.document.getElementById("popup-earned-lead").textContent,
    "This page isn’t a story. Allow AO3 and FanFiction.net, then open any story and Trace saves it.");
  assert.equal(shownText(list.document.getElementById("popup-earned-rule")), RULE_LINE);
  assert.equal(list.document.getElementById("popup-earned-prompt"), null, "no picture on a list");
});

test("setup steps report the sheet opening and the access answer", async () => {
  const setupSteps = (h) => h.messages.filter(({ type }) => type === "TRACE_SETUP_STEP")
    .map(({ type, ...detail }) => detail);
  const sheet = (url, options = {}) => createPopupHarness({
    sessionMode: "kernel",
    promiseRuntime: true,
    earnedPermissionOnboarding: { registrationMode: "dynamic" },
    userAgent: IPHONE_UA,
    activeTab: { id: 7, url },
    sessionSnapshot: { state: "connected", accountId: "account-a", canExecuteAuthenticated: true, reason: "none" },
    ...options,
  });

  const story = sheet("https://www.fanfiction.net/s/99200022/1/The-Adventure-of-the-Repeated-Tuesday");
  await settle(story);
  story.emitStorageChange({ traceArchiveReadiness: { newValue: { lastArchiveSeenAt: Date.now() } } });
  await settle(story);
  assert.deepEqual(setupSteps(story), [{ step: "sheet_opened", page: "story" }], "once, however often the sheet is drawn again");
  assert.doesNotMatch(JSON.stringify(setupSteps(story)), /fanfiction|99200022|Encounter/, "never the page itself");

  for (const [result, answer] of [[true, "granted"], [false, "declined"]]) {
    const home = sheet("https://archiveofourown.org/", { permissionRequestResult: result });
    await settle(home);
    home.document.getElementById("popup-earned-primary").click();
    await settle(home, 12);
    assert.deepEqual(setupSteps(home), [
      { step: "sheet_opened", page: "other" },
      { step: "access_answered", answer },
    ], String(result));
  }

  const threw = sheet("https://archiveofourown.org/", { permissionRequestError: "no" });
  await settle(threw);
  threw.document.getElementById("popup-earned-primary").click();
  await settle(threw, 12);
  assert.deepEqual(setupSteps(threw).slice(1), [{ step: "access_answered", answer: "unanswered" }]);

  const older = createPopupHarness({
    sessionMode: "kernel", promiseRuntime: true, earnedPermissionOnboarding: true, userAgent: IPHONE_UA,
    activeTab: { id: 7, url: "https://archiveofourown.org/" },
  });
  await settle(older);
  assert.deepEqual(setupSteps(older), []);
});

// P11 (E07): one name for the switch that saves stories and moves the chapter.
test("Settings calls the automatic switch Save as you read, under the same preference", async () => {
  const h = savedStoryReaderHarness({ libraryCount: 12 });
  await settle(h);
  const row = h.document.querySelector("label[for='pref-auto-track']");
  assert.equal(row.querySelector("strong").textContent, "Save as you read");
  assert.equal(row.querySelector("small").textContent, "Saves stories you open and updates your chapter");
  assert.doesNotMatch(h.document.body.textContent, /Automatic progress/);
  const input = h.document.getElementById("pref-auto-track");
  input.checked = false;
  input.dispatchEvent(new h.window.Event("change"));
  assert.equal(h.store.prefAutoTrackEnabled, false, "the stored key is unchanged");

  const off = await iosReaderImportHarness({ activeTab: STORY, autoTrackEnabled: false });
  assert.equal(off.document.body.dataset.tracePopupStateCode, "auto-save-off");
  assert.equal(earnedHeading(off), "Save as you read is off");
  assert.equal(off.document.getElementById("popup-earned-secondary").textContent, "Turn Save as you read on");
});

// P3 (E03, UI-12): the push rows read as controls, in ink.
test("reader push rows are ink and secondary actions are slabs", () => {
  const css = fs.readFileSync(POPUP_CSS_PATH, "utf8");
  assert.match(css, /\.popup-earned-settings-row \{[^}]*color: var\(--text\);/);
  assert.match(css, /\.popup-earned-slab \{[^}]*background: var\(--raised\);[^}]*color: var\(--text\);/);
  assert.match(css, /\.popup-sign-out-ask \{[^}]*color: var\(--warning\);/);
});

// P19 (E03, E08): after setup, a story still saving shows no setup kicker and no promised note.
test("a story still saving after setup says what changes, and changes in place", async () => {
  const popupState = {
    ok: true, authState: { state: "connected" }, firstSaveSeen: true, libraryCount: 12, libraryLimit: 100, pro: false,
    capacity: null, activeTab: STORY, activeWork: null, autoTrackEnabled: true, nativeImport: true,
  };
  const h = createPopupHarness({
    sessionMode: "kernel", promiseRuntime: true, earnedPermissionOnboarding: true, userAgent: IPHONE_USER_AGENT,
    popupUrl: "safari-web-extension://trace/popup.html", grantedOrigins: [...FULL_EARNED_ORIGINS],
    storageState: { traceEarnedPermissionOnboardingV1: { completedAt: Date.now() - 86_400_000 } },
    sessionSnapshot: { state: "connected", accountId: "account-a", canExecuteAuthenticated: true, reason: "none" },
    activeTab: { id: 7, url: "https://archiveofourown.org/works/99055501" },
    popupState,
  });
  await settle(h);
  assert.equal(h.document.body.dataset.tracePopupStateCode, "saving-story");
  assert.equal(h.document.getElementById("popup-earned-kicker").hidden, true, "no setup kicker weeks after setup");
  assert.equal(earnedHeading(h), "Saving this story…");
  assert.equal(h.document.getElementById("popup-earned-lead").textContent,
    "Keep reading. The Trace label under the title changes once it’s saved.");
  assert.doesNotMatch(earnedText(h), /note on the page/);
  assert.equal(isDisplayed(h, h.document.getElementById("popup-import-open-tabs")), false, "no import tools on a story");

  popupState.activeWork = SAVED_STORY;
  h.emitStorageChange({ traceAccountProjectionRevisionV1: { newValue: "r2" } });
  await settle(h);
  assert.equal(h.document.body.dataset.tracePopupStateCode, "story-saved", "the sheet becomes the saved story by itself");
});

test("the setup kicker still shows while setup is running", async () => {
  const h = createPopupHarness({
    sessionMode: "kernel", promiseRuntime: true, earnedPermissionOnboarding: true, userAgent: IPHONE_USER_AGENT,
    grantedOrigins: [...FULL_EARNED_ORIGINS],
    activeTab: { id: 7, url: "https://archiveofourown.org/works/99055501" },
  });
  await settle(h, 12);
  assert.equal(h.document.body.dataset.tracePopupStateCode, "saving-story");
  assert.equal(shownText(h.document.getElementById("popup-earned-kicker")), "AO3 and FanFiction.net allowed");
  assert.equal(h.document.getElementById("popup-earned-lead").textContent,
    "Keep reading. The Trace label under the title changes once it’s saved.");
});

// P18 (E01, E14): Don't Allow is remembered, and later saves are confirmed without the full ask.
const QUIET_SAVED = {
  state: "saved-quiet", kicker: "Saved to your Library", heading: "The Long Way", body: null, record: SAVED_RECORD,
  second: null, rule: null, primary: "Keep reading", secondary: "Let Trace save by itself…",
};

test("first tap remembers Don't Allow", async () => {
  const { h, sheet } = await openFirstTapPopup(RELEASE_SHEET);
  h.firstTap.show(FIRST_TAP_CONFIRMED);
  assert.equal(sheet().primary, ALLOW_BUTTON, "the first save still asks");
  assert.equal(h.store.traceSiteAccessDeclinedV1, undefined);
  h.firstTap.showAccess({ state: "not_allowed" });
  await settle(h);
  assert.equal(sheet().state, "access-not-allowed");
  const decline = h.store.traceSiteAccessDeclinedV1;
  assert.ok(Math.abs(decline.at - Date.now()) < 60_000);
  assert.equal(decline.saves, 0);

  h.firstTap.showAccess({ state: "allowed", account: "connected", automaticSaving: "on", handOver: "in_place" });
  await settle(h);
  assert.equal(h.store.traceSiteAccessDeclinedV1, null, "allowing later forgets the decline");
});

test("after Don't Allow a manual save is confirmed quietly, and the ask is one tap away", async () => {
  const at = Date.now() - 60 * 60_000;
  const { h, click, sheet, announced } = await openFirstTapPopup({ ...RELEASE_SHEET,
    storageState: { traceSiteAccessDeclinedV1: { at, saves: 0 } } });
  h.firstTap.show(FIRST_TAP_CONFIRMED);
  assert.deepEqual(sheet(), QUIET_SAVED);
  assert.equal(h.document.getElementById("popup-earned-primary").dataset.emphasis, "primary");
  assert.equal(h.document.getElementById("popup-earned-secondary").dataset.emphasis, "tertiary");
  assert.equal(await announced(), "Saved to your Library. The Long Way, by someone, on AO3. Reading. Chapter 3 of 40.");
  await settle(h);
  assert.deepEqual(plain(h.store.traceSiteAccessDeclinedV1), { at, saves: 1 }, "a manual save is counted once");
  h.firstTap.show(FIRST_TAP_CONFIRMED);
  await settle(h);
  assert.deepEqual(plain(h.store.traceSiteAccessDeclinedV1), { at, saves: 1 });

  await click("popup-earned-secondary");
  assert.equal(sheet().state, "saved");
  assert.equal(sheet().heading, "Let Trace save stories automatically");
  assert.equal(sheet().primary, ALLOW_BUTTON);
  assert.deepEqual(h.permissionRequests, [], "the full ask opens; Safari is asked only on Allow");
});

for (const [name, decline, provenance, quiet] of [
  ["the fifth manual save", { at: Date.now() - 60_000, saves: 4 }, "saved_now", false],
  ["14 days", { at: Date.now() - 14 * 86_400_000 - 1_000, saves: 0 }, "saved_now", false],
  ["a story that was already saved", { at: Date.now() - 60_000, saves: 4 }, "already", true],
]) {
  test(`the full ask comes back after ${name}`, async () => {
    const { h, sheet } = await openFirstTapPopup({ ...RELEASE_SHEET, storageState: { traceSiteAccessDeclinedV1: decline } });
    h.firstTap.show({ ...FIRST_TAP_CONFIRMED, provenance });
    await settle(h);
    if (quiet) {
      assert.match(sheet().state, /-quiet$/);
      assert.deepEqual(plain(h.store.traceSiteAccessDeclinedV1), decline, "only a save made now is counted");
      return;
    }
    assert.equal(sheet().state, "saved");
    assert.equal(sheet().primary, ALLOW_BUTTON);
    const restarted = h.store.traceSiteAccessDeclinedV1;
    assert.equal(restarted.saves, 0, "and the quiet period starts over");
    assert.ok(Date.now() - restarted.at < 60_000);
    h.firstTap.show({ ...FIRST_TAP_CONFIRMED, provenance });
    await settle(h);
    assert.equal(sheet().primary, ALLOW_BUTTON, "the ask stays while this sheet is open");
  });
}

// P28 (E07, UI-11): every iPhone state uses the reader sheet; signing out asks first.
for (const [snapshot, heading, label, action] of [
  [{ state: "degraded", reason: "verification_unavailable" }, "Trace couldn’t connect", "Try again", "retry"],
  [{ state: "reconnect_required", reason: "storage_write_failed" }, "Reconnect Trace", "Reconnect", "reconnect"],
]) {
  test(`iPhone ${snapshot.state} is drawn in the reader sheet`, async () => {
    const h = iosLinkedPopupHarness(null, {
      promiseRuntime: true,
      sessionSnapshot: { accountId: "account-a", canExecuteAuthenticated: false, ...snapshot },
    });
    await settle(h);
    assert.equal(h.document.body.dataset.traceReaderView, "link");
    assert.equal(h.document.body.dataset.tracePopupStateCode, `session-${snapshot.state}`);
    assert.equal(earnedHeading(h), heading);
    for (const selector of [".popup-sheet", ".popup-actions", ".popup-footer"]) {
      assert.equal(isDisplayed(h, h.document.querySelector(selector)), false, `${selector} is not drawn`);
    }
    const primary = h.document.getElementById("popup-earned-primary");
    assert.equal(primary.textContent, label);
    assert.equal(primary.dataset.emphasis, "primary");
    assert.equal(isDisplayed(h, h.document.getElementById("popup-session-secondary")), false, "no Disconnect here");
    primary.click();
    await settle(h);
    assert.deepEqual(h.messages.filter(({ type }) => type === "TRACE_SESSION_ACTION").map((message) => message.action), [action]);
  });
}

test("Settings ends with Sign Safari out of Trace, which asks first", async () => {
  const h = savedStoryReaderHarness({ libraryCount: 12 });
  await settle(h);
  h.document.getElementById("popup-earned-settings-row").click();
  assert.equal(h.document.body.dataset.traceReaderView, "settings");
  assert.equal(isDisplayed(h, h.document.getElementById("popup-session-secondary")), false, "no bare Disconnect");
  const ask = h.document.getElementById("popup-sign-out-ask");
  assert.equal(isDisplayed(h, ask), true);
  assert.equal(ask.textContent, "Sign Safari out of Trace");
  assert.equal(shownText(h.document.getElementById("popup-sign-out-note")),
    "Stories stop saving in Safari. Your Library stays in the app.");
  const actions = () => h.messages.filter(({ type }) => type === "TRACE_SESSION_ACTION");

  ask.click();
  assert.equal(actions().length, 0, "one tap does not sign out");
  const question = h.document.getElementById("popup-sign-out-question");
  assert.equal(shownText(question), "Sign Safari out of Trace?");
  assert.equal(h.document.activeElement, question);
  assert.equal(isDisplayed(h, ask), false);
  h.document.getElementById("popup-sign-out-cancel").click();
  assert.equal(isDisplayed(h, ask), true);
  assert.equal(isDisplayed(h, question), false);
  assert.equal(h.document.activeElement, ask);
  assert.equal(actions().length, 0);

  ask.click();
  h.document.getElementById("popup-sign-out-yes").click();
  await settle(h);
  assert.deepEqual(actions().map((message) => message.action), ["disconnect"]);

  h.document.getElementById("popup-earned-settings-back").click();
  h.document.getElementById("popup-earned-settings-row").click();
  assert.equal(isDisplayed(h, h.document.getElementById("popup-sign-out-ask")), true, "Settings opens on the plain row again");
  assert.equal(isDisplayed(h, h.document.getElementById("popup-sign-out-confirm")), false);
});

test("a sign-out that doesn't happen leaves Sign out and Cancel usable", async () => {
  const h = savedStoryReaderHarness({ libraryCount: 12 });
  await settle(h);
  h.document.getElementById("popup-earned-settings-row").click();
  h.document.getElementById("popup-sign-out-ask").click();
  const yes = h.document.getElementById("popup-sign-out-yes");
  const cancel = h.document.getElementById("popup-sign-out-cancel");
  yes.click();
  await settle(h);
  assert.equal(h.document.body.dataset.traceReaderView, "settings", "still connected, so Settings stays");
  assert.equal(yes.disabled, false);
  assert.equal(cancel.disabled, false);
  assert.equal(yes.getAttribute("aria-disabled"), null);
  cancel.click();
  assert.equal(isDisplayed(h, h.document.getElementById("popup-sign-out-ask")), true);
});

test("signing out from Settings leaves Settings for the sign-in sheet", async () => {
  const h = await iosReaderImportHarness({ activeTab: STORY, activeWork: SAVED_STORY }, {
    sessionActionResponse: { ok: true, action: { kind: "disconnected" },
      snapshot: { state: "signed_out", accountId: null, canExecuteAuthenticated: false, reason: "credential_absent" } },
  });
  h.document.getElementById("popup-earned-settings-row").click();
  h.document.getElementById("popup-sign-out-ask").click();
  h.document.getElementById("popup-sign-out-yes").click();
  await settle(h, 12);
  assert.notEqual(h.document.body.dataset.traceReaderView, "settings");
  assert.equal(isDisplayed(h, h.document.getElementById("popup-earned-settings-header")), false);
  assert.equal(isDisplayed(h, h.document.getElementById("popup-sign-out")), false);
});
