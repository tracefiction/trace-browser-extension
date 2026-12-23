import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import vm from "node:vm";

import {
  AO3_HOST_MATCHES,
  MINIMIZED_SITE_HOST_MATCHES,
  SITE_HOST_MATCHES,
} from "../../scripts/build-origin-permissions.mjs";

const ROOT = process.cwd();
const RESOURCES = path.join(ROOT, "Shared (Extension)", "Resources");
const RELEASE_ENV = {
  ...process.env,
  TRACE_API_BASE: "https://api.tracefiction.com",
  TRACE_WEB_ORIGIN: "https://www.tracefiction.com",
};

const FIRST_TAP_WIRING = [
  // background.js is minified: true is printed as !0, and constant names
  // are gone, so only strings the code sends or stores are listed.
  "firstTapSave:!0",
  "trace-first-tap-popup-v1",
  "TRACE_FIRST_TAP_COLLECT",
  "TRACE_FIRST_TAP_MARK",
  "TRACE_PAGE_MANUAL_MODE_END",
  "TRACE_PAGE_MANUAL_MODE_QUERY",
  "access_asking",
  "access_answered",
  "access_check",
  "access_waiting",
  "access_unanswered",
  "could_not_ask",
  "traceFirstTapSaveV2",
  "library-membership",
  "not_in_library",
  "TRACE_SETUP_STEP",
  "/api/extension/setup-milestones",
];

function assertNoFirstTapWiring(root, what) {
  const background = fs.readFileSync(path.join(root, "background.js"), "utf8");
  for (const wiring of FIRST_TAP_WIRING) {
    assert.equal(background.includes(wiring), false, `${what}: background.js carries ${wiring}`);
  }
  assert.equal(fs.existsSync(path.join(root, "page-manual-mode.js")), false, `${what}: carries the manual-mode page file`);
  const config = fs.readFileSync(path.join(root, "popup-config.js"), "utf8");
  assert.equal(config.includes("firstTapSave"), false, `${what}: popup config turns the first-tap save on`);
}

function runBuild(script) {
  const result = spawnSync("npm", ["run", script], {
    cwd: ROOT,
    env: RELEASE_ENV,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
}

function manifest(root) {
  return JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
}

function assertStoreText() {
  for (const [root, descriptionLimit, nameLimit] of [
    [RESOURCES, 112, 40],
    [path.join(ROOT, "dist", "chrome"), 132, 75],
    [path.join(ROOT, "dist", "firefox"), 132, 75],
  ]) {
    const { description, name } = manifest(root);
    assert.equal(typeof description, "string");
    assert.ok(
      description.length > 0 && description.length <= descriptionLimit,
      `${root} description is ${description.length} characters; the limit is ${descriptionLimit}`,
    );
    assert.ok(name.length > 0 && name.length <= nameLimit, `${root} name is ${name.length} characters`);
  }
  const chrome = manifest(path.join(ROOT, "dist", "chrome"));
  assert.equal(chrome.name, "Trace: Fanfiction Reading Tracker for AO3 and FanFiction.net");
  assert.equal(chrome.short_name, "Trace");
  assert.equal(chrome.action.default_title, "Trace");
  assert.equal(manifest(RESOURCES).name, "Trace");
  assert.equal(manifest(path.join(ROOT, "dist", "firefox")).name, "Trace");
  const messages = JSON.parse(
    fs.readFileSync(path.join(RESOURCES, "_locales", "en", "messages.json"), "utf8"),
  );
  assert.equal(manifest(RESOURCES).description, messages.extension_description.message);
}

function hasSavedFilterScript(value) {
  return value.content_scripts.some((entry) => entry.js?.includes("ao3-saved-filters.min.js"));
}

function assertCollectorModeConfig(root, expectedMode) {
  const value = manifest(root);
  const popupConfig = fs.readFileSync(path.join(root, "popup-config.js"), "utf8");
  const contentConfig = fs.readFileSync(path.join(root, "content-config.js"), "utf8");
  const collectorEntries = value.content_scripts.filter((entry) => entry.js?.includes("collector.min.js"));
  assert.ok(collectorEntries.length > 0, "expected an archive collector content-script entry");
  for (const entry of collectorEntries) {
    assert.ok(entry.js.indexOf("content-config.js") < entry.js.indexOf("collector.min.js"));
  }
  assert.doesNotMatch(contentConfig, /TRACE_IOS_EARNED_PERMISSION_ONBOARDING/);
  assert.match(contentConfig, new RegExp(`TRACE_SESSION_MODE = "${expectedMode}"`));
}

function assertSurfacePrivateBoundary(root) {
  for (const name of ["popup.js", "collector.js", "collector.min.js", "library-overlay.js", "library-overlay.min.js", "sync.js", "sync.min.js"]) {
    const source = fs.readFileSync(path.join(root, name), "utf8");
    for (const marker of [
      "indexedDB",
      "private-database",
      "traceKernelPrivateV1",
      "session-envelope",
      "session-credentials",
      "account-data",
    ]) {
      assert.doesNotMatch(source, new RegExp(marker), `${name} contains ${marker}`);
    }
  }
}

async function assertArchiveReceiptSurvivesStorageFailure(bundle) {
  const listeners = [];
  const installedListeners = [];
  const nativeMessages = [];
  const createdTabs = [];
  const context = {
    URL,
    Date,
    TextEncoder,
    Promise,
    console,
    setTimeout,
    clearTimeout,
    crypto: { randomUUID: () => "package-proof-id" },
    browser: {
      runtime: {
        onInstalled: {
          addListener(listener) {
            installedListeners.push(listener);
          },
        },
        onMessage: {
          addListener(listener) {
            listeners.push(listener);
          },
        },
        async getPlatformInfo() {
          return { os: "mac" };
        },
        async sendNativeMessage(message) {
          nativeMessages.push(message);
          return { ok: true };
        },
      },
      alarms: { async clear() { return true; } },
      storage: { local: {} },
      tabs: {
        async query() { return []; },
        async create(options) {
          createdTabs.push(options);
          return { id: 4, url: options.url };
        },
        async sendMessage() { return null; },
      },
    },
  };
  vm.runInNewContext(bundle, context);
  assert.equal(context.__traceSessionRuntimeBootFailed, true);
  assert.equal(listeners.length, 1);
  assert.equal(installedListeners.length, 2);

  for (const listener of installedListeners) listener({ reason: "install" });
  for (let attempt = 0; attempt < 8; attempt += 1) await Promise.resolve();
  assert.deepEqual(JSON.parse(JSON.stringify(createdTabs)), [{
    url: "https://www.tracefiction.com/?activation=extension-installed",
    active: true,
  }]);

  const response = await new Promise((resolve) => {
    const keepsWorkerAlive = listeners[0](
      { type: "TRACE_ARCHIVE_SEEN", handoffId: "package_handoff" },
      {
        tab: { url: "https://archiveofourown.org/works/99800123" },
        frameId: 0,
        documentLifecycle: "active",
      },
      resolve,
    );
    assert.equal(keepsWorkerAlive, true);
  });
  assert.equal(response.ok, true);
  assert.equal(response.receipt, "published");
  assert.equal(nativeMessages.length, 1);
  assert.equal(nativeMessages[0].type, "TRACE_IOS_EXTENSION_HEARTBEAT");
  assert.equal(nativeMessages[0].hostKind, "ao3");
  assert.equal(nativeMessages[0].handoffId, "package_handoff");
  assert.equal(Object.hasOwn(nativeMessages[0], "permissionSnapshot"), false);
}

async function assertIphoneBundleFollowsTheGrant(bundle, builtManifest) {
  let allowed = false;
  let registrations = [];
  const queries = [];
  const injected = [];
  const created = [];
  const added = [];
  const stored = {};
  const event = (listeners = []) => ({ listeners, addListener(listener) { listeners.push(listener); } });
  const context = {
    URL, Date, Promise, console, setTimeout, clearTimeout, TextEncoder,
    crypto: { randomUUID: () => "package-proof-id" },
    browser: {
      runtime: {
        id: "trace-iphone-proof",
        onInstalled: event(), onStartup: event(), onMessage: event(),
        getManifest: () => builtManifest,
        getURL: (resource) => `safari-web-extension://trace-iphone-proof/${resource}`,
        async getPlatformInfo() { return { os: "mac" }; },
      },
      alarms: { async clear() { return true; }, async create() {}, async get() {}, onAlarm: event() },
      storage: { local: {
        async get(key) { return Object.hasOwn(stored, key) ? { [key]: stored[key] } : {}; },
        async set(patch) { Object.assign(stored, patch); },
        async remove(key) { delete stored[key]; },
      } },
      permissions: {
        async contains() { return allowed; },
        async getAll() { return { origins: allowed ? [...builtManifest.optional_host_permissions] : [] }; },
        request() { assert.fail("the background never asks for website access"); },
        onAdded: event(added), onRemoved: event(),
      },
      scripting: {
        async getRegisteredContentScripts() { return registrations; },
        async registerContentScripts(next) { registrations = [...registrations, ...next]; },
        async unregisterContentScripts() { registrations = []; },
        async executeScript(injection) { injected.push(injection); },
      },
      tabs: {
        async query(filter) {
          queries.push(filter);
          return [{ id: 11, url: "https://archiveofourown.org/works/99800123" }];
        },
        async create(options) { created.push(options); return { id: 12, url: options.url }; },
        async sendMessage() { return null; },
      },
    },
  };
  const turns = async () => { for (let turn = 0; turn < 40; turn += 1) await new Promise((resolve) => setImmediate(resolve)); };
  vm.runInNewContext(bundle, context);
  for (const listener of context.browser.runtime.onInstalled.listeners) listener({ reason: "install" });
  await turns();
  assert.deepEqual(queries, [], "with no story site allowed the background asks for no tab at all");
  assert.deepEqual(injected, []);
  assert.deepEqual(registrations, []);
  assert.deepEqual(created, [], "it opens no page of its own");

  allowed = true;
  for (const listener of added) listener({ origins: builtManifest.optional_host_permissions });
  await turns();
  assert.deepEqual(registrations.map(({ id }) => id), [
    "trace-archive-automation-v1",
    "trace-ao3-saved-filters-v1",
    "trace-story-open-veil-v1",
  ]);
  assert.equal(registrations[2].runAt, "document_start");
  assert.deepEqual(
    JSON.parse(JSON.stringify(queries)),
    [{ url: builtManifest.optional_host_permissions }],
    "then it asks only for story-site tabs, by address",
  );
  assert.deepEqual(JSON.parse(JSON.stringify(injected)), [{
    target: { tabId: 11, frameIds: [0] },
    files: [
      "content-config.js",
      "trace-finish-qualify.min.js",
      "trace-reading.min.js",
      "collector.min.js",
      "library-overlay-keys.min.js",
      "library-overlay.min.js",
    ],
  }], "and the story tab that was already open gets the registered scripts, but not saved filters");
}

async function assertIphoneBundleReportsReadiness(bundle, builtManifest) {
  const native = [];
  const stored = {};
  let registrations = [];
  const event = (listeners = []) => ({ listeners, addListener(listener) { listeners.push(listener); } });
  const provider = { sessionID: "8a0ead75-6a99-4380-a175-bb97331f48e7", recordDigest: "a".repeat(64) };
  const context = {
    URL, Date, Promise, console, setTimeout, clearTimeout, TextEncoder,
    navigator: { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148" },
    crypto: { randomUUID: () => "package-proof-id" },
    browser: {
      runtime: {
        id: "trace-iphone-proof",
        onInstalled: event(), onStartup: event(), onMessage: event(),
        getManifest: () => builtManifest,
        getURL: (resource) => `safari-web-extension://trace-iphone-proof/${resource}`,
        async getPlatformInfo() { return { os: "ios" }; },
        async sendNativeMessage(...args) {
          const message = args.find((value) => value && typeof value === "object");
          native.push(JSON.parse(JSON.stringify(message)));
          if (message.type === "TRACE_IOS_SAFARI_READINESS_PREPARE") {
            return { ok: true, provider, cycle: { id: "0b7c5a52-7c1d-4a52-9b43-1d6f8f0a2c11", accountID: "account-a" } };
          }
          return { ok: true };
        },
      },
      alarms: { async clear() { return true; }, async create() {}, async get() {}, onAlarm: event() },
      storage: { local: {
        async get(keys) {
          const list = Array.isArray(keys) ? keys : [keys];
          return Object.fromEntries(list.filter((key) => Object.hasOwn(stored, key)).map((key) => [key, stored[key]]));
        },
        async set(patch) { Object.assign(stored, patch); },
        async remove(key) { delete stored[key]; },
      } },
      permissions: {
        async contains() { return true; },
        async getAll() { return { origins: [...builtManifest.optional_host_permissions] }; },
        request() { assert.fail("the background never asks for website access"); },
        onAdded: event(), onRemoved: event(),
      },
      scripting: {
        async getRegisteredContentScripts() { return registrations; },
        async registerContentScripts(next) { registrations = [...registrations, ...next]; },
        async unregisterContentScripts() { registrations = []; },
        async executeScript() {},
      },
      tabs: {
        async query() { return []; },
        async create() { assert.fail("it opens no page of its own"); },
        async sendMessage() { return null; },
      },
    },
  };
  const turns = async () => { for (let turn = 0; turn < 60; turn += 1) await new Promise((resolve) => setImmediate(resolve)); };
  vm.runInNewContext(bundle, context);
  await turns();
  const reports = () => native.filter(({ type }) => type === "TRACE_IOS_SAFARI_READINESS_REPORT");
  assert.equal(reports().length, 1, "this background's start registered the page scripts, which is reported, once");
  const sent = native.length;
  const popup = { id: "trace-iphone-proof", url: "safari-web-extension://trace-iphone-proof/popup.html" };
  for (const listener of context.browser.runtime.onMessage.listeners) {
    listener({ type: "TRACE_ARCHIVE_ACCESS_REPORT" }, popup, () => {});
  }
  await turns();
  const since = native.slice(sent).map(({ type }) => type);
  assert.equal(since.includes("TRACE_IOS_SAFARI_READINESS_PREPARE"), true, "the popup opening asks which provider and cycle");
  const report = reports().at(-1);
  assert.ok(report, "and one report follows");
  assert.equal(report.version, 1);
  assert.deepEqual(report.provider, provider);
  assert.equal(report.cycleID, "0b7c5a52-7c1d-4a52-9b43-1d6f8f0a2c11");
  assert.equal(report.components.websiteAccess.reason, "allowed");
  assert.equal(report.components.scriptRegistration.reason, "registered");
  assert.equal(report.components.automaticSaving.answer !== "blocker", true);
  assert.equal(report.components.account.answer, "unknown");
  assert.equal(report.result, "unknown", "one part not known and none a blocker");
  assert.equal(Object.hasOwn(report, "accountID"), false);
}

test("each build ships the right background, permissions and scripts", async () => {
  try {
    for (const [script, mode] of [["build:release", "kernel"]]) {
      runBuild(script);
      const chromeRoot = path.join(ROOT, "dist", "chrome");
      const firefoxRoot = path.join(ROOT, "dist", "firefox");
      const chromeManifest = manifest(chromeRoot);
      const firefoxManifest = manifest(firefoxRoot);
      assert.deepEqual(chromeManifest.background, { service_worker: "background.js" });
      assert.equal(Object.hasOwn(chromeManifest.background, "type"), false);
      assert.deepEqual(firefoxManifest.background, { scripts: ["background.js"] });
      assert.equal(hasSavedFilterScript(chromeManifest), mode === "kernel");
      assert.equal(hasSavedFilterScript(firefoxManifest), mode === "kernel");
      assertCollectorModeConfig(chromeRoot, mode);
      assertCollectorModeConfig(firefoxRoot, mode);
      assertSurfacePrivateBoundary(chromeRoot);
      assertSurfacePrivateBoundary(firefoxRoot);
      const bundle = fs.readFileSync(path.join(chromeRoot, "background.js"), "utf8");
      assert.doesNotMatch(bundle, /Generated legacy runtime gate/);
      assert.doesNotMatch(bundle, /TRACE_SESSION_MODE === "legacy"/);
      assert.match(bundle, new RegExp(`TRACE_SESSION_MODE ?= ?"${mode}"`));
      assert.match(bundle, /traceSessionEnvelopeV1/);
      assert.match(bundle, /traceSessionCredentialsV1/);
      assert.match(bundle, /traceKernelPrivateV1/);
      assert.match(bundle, /indexedDB/);
      if (mode === "kernel") {
        await assertArchiveReceiptSurvivesStorageFailure(bundle);
      }
      assert.equal(fs.existsSync(path.join(chromeRoot, "extension-session-runtime.js")), false);
      assert.equal(fs.existsSync(path.join(chromeRoot, "legacy-background.js")), false);
    }

    runBuild("build:release");
    assertCollectorModeConfig(path.join(ROOT, "dist", "chrome"), "kernel");
    assertCollectorModeConfig(path.join(ROOT, "dist", "firefox"), "kernel");
    assertNoFirstTapWiring(RESOURCES, "Mac Safari");
    assertNoFirstTapWiring(path.join(ROOT, "dist", "chrome"), "Chrome");
    assertNoFirstTapWiring(path.join(ROOT, "dist", "firefox"), "Firefox");
    for (const root of [RESOURCES, path.join(ROOT, "dist", "chrome"), path.join(ROOT, "dist", "firefox")]) {
      const desktopBackground = fs.readFileSync(path.join(root, "background.js"), "utf8");
      assert.doesNotMatch(desktopBackground, /function installSafariReadinessReport\b/);
      assert.doesNotMatch(desktopBackground, /class SafariReadinessService\b/);
      assert.doesNotMatch(desktopBackground, /traceSafariReadinessSessionV1/);
    }
    assertStoreText();
    const desktopSafariManifest = manifest(RESOURCES);
    assert.deepEqual(desktopSafariManifest.permissions, [
      "alarms",
      "tabs",
      "storage",
      "scripting",
      "nativeMessaging",
    ]);
    assert.deepEqual(
      desktopSafariManifest.host_permissions,
      [...SITE_HOST_MATCHES, "https://www.tracefiction.com/*"],
    );
    assert.equal(Object.hasOwn(desktopSafariManifest, "optional_host_permissions"), false);
    assert.equal(desktopSafariManifest.content_scripts.length, 4);
    const desktopArchiveScripts = desktopSafariManifest.content_scripts[0];
    assert.deepEqual(desktopSafariManifest.content_scripts[3], {
      matches: desktopArchiveScripts.matches,
      js: ["trace-open-veil.min.js"],
      run_at: "document_start",
      exclude_matches: desktopArchiveScripts.exclude_matches,
    });
    for (const browser of ["chrome", "firefox"]) {
      const packaged = manifest(path.join(ROOT, "dist", browser));
      assert.deepEqual(packaged.permissions, ["alarms", "tabs", "storage", "scripting"]);
      assert.deepEqual(packaged.host_permissions, [
        ...SITE_HOST_MATCHES,
        "https://api.tracefiction.com/*",
        "https://www.tracefiction.com/*",
      ]);
      assert.equal(Object.hasOwn(packaged, "optional_host_permissions"), false);
      assert.equal(packaged.content_scripts.length, 4);
      assert.deepEqual(packaged.content_scripts[3].js, ["trace-open-veil.min.js"]);
      assert.equal(packaged.content_scripts[3].run_at, "document_start");
      assert.deepEqual(packaged.content_scripts[3].matches, packaged.content_scripts[0].matches);
      assert.deepEqual(packaged.content_scripts[3].exclude_matches, packaged.content_scripts[0].exclude_matches);
    }

    runBuild("build");
    assertCollectorModeConfig(path.join(ROOT, "dist", "chrome"), "kernel");
    assertCollectorModeConfig(path.join(ROOT, "dist", "firefox"), "kernel");

    runBuild("build:safari");
    assertStoreText();
    const iphoneManifest = manifest(RESOURCES);
    assert.deepEqual(iphoneManifest.permissions, [
      "alarms",
      "storage",
      "nativeMessaging",
      "activeTab",
      "scripting",
    ], "no `tabs`; `activeTab` covers only the tab the reader tapped Trace on");
    assert.deepEqual(iphoneManifest.host_permissions, [], "no story site is required");
    assert.deepEqual(
      iphoneManifest.optional_host_permissions,
      MINIMIZED_SITE_HOST_MATCHES,
      "the five story-site patterns are optional, and Trace's own site is not named",
    );
    assert.equal(
      Object.hasOwn(iphoneManifest, "content_scripts"),
      false,
      "no page script is declared, and the key is absent rather than empty",
    );
    const iphoneContext = {};
    vm.runInNewContext(
      fs.readFileSync(path.join(RESOURCES, "popup-config.js"), "utf8"),
      iphoneContext,
    );
    const iphoneOnboarding = iphoneContext.TRACE_IOS_EARNED_PERMISSION_ONBOARDING;
    assert.equal(iphoneOnboarding.version, 6);
    assert.equal(iphoneOnboarding.registrationMode, "dynamic");
    assert.deepEqual(Array.from(iphoneOnboarding.origins), MINIMIZED_SITE_HOST_MATCHES);
    assert.equal(iphoneOnboarding.registrations.length, 2);
    assert.equal(iphoneOnboarding.optionalRegistrations.length, 1);
    const iphoneArchiveRegistration = iphoneOnboarding.registrations[0];
    const iphoneVeilRegistration = iphoneOnboarding.optionalRegistrations[0];
    assert.equal(iphoneVeilRegistration.id, "trace-story-open-veil-v1");
    assert.equal(iphoneVeilRegistration.runAt, "document_start");
    assert.equal(iphoneVeilRegistration.persistAcrossSessions, true);
    assert.deepEqual(Array.from(iphoneVeilRegistration.js), ["trace-open-veil.min.js"]);
    assert.deepEqual(Array.from(iphoneVeilRegistration.matches), Array.from(iphoneArchiveRegistration.matches));
    assert.deepEqual(
      Array.from(iphoneVeilRegistration.excludeMatches),
      Array.from(iphoneArchiveRegistration.excludeMatches),
    );
    for (const registration of iphoneOnboarding.registrations) {
      assert.equal(registration.persistAcrossSessions, true);
      assert.equal(registration.runAt, "document_end");
      for (const match of registration.matches) {
        assert.ok(
          MINIMIZED_SITE_HOST_MATCHES.some((origin) => match === origin || match.startsWith(origin.slice(0, -1))),
          `${registration.id} runs only where the reader can allow it`,
        );
      }
      assert.ok(registration.excludeMatches.length > 0, "sign-in pages stay excluded");
      for (const file of registration.js) {
        assert.ok(fs.existsSync(path.join(RESOURCES, file)), `${file} ships in the bundle`);
        assert.notEqual(file, "popup-config.js", "registered pages do not load the popup's setup");
        assert.notEqual(file, "sync.js");
        assert.notEqual(file, "sync.min.js");
      }
    }
    const iphoneBackground = fs.readFileSync(path.join(RESOURCES, "background.js"), "utf8");
    assert.match(iphoneBackground, /registrationMode: ?"dynamic"/);
    assert.doesNotMatch(iphoneBackground, /registrationMode: ?"static"/);
    await assertIphoneBundleFollowsTheGrant(iphoneBackground, iphoneManifest);
    await assertIphoneBundleReportsReadiness(iphoneBackground, iphoneManifest);

    assert.equal(iphoneOnboarding.registrationMode, "dynamic", "the popup draws the sheet");
    assert.equal(Object.hasOwn(iphoneOnboarding, "firstTapSave"), false, "and does not save on opening");
    assert.doesNotMatch(iphoneBackground, /firstTapSave: ?(?:true|!0)/);
    for (const wiring of FIRST_TAP_WIRING.filter((wiring) => wiring !== "firstTapSave:!0")) {
      assert.ok(iphoneBackground.includes(wiring), `the iPhone store build carries ${wiring}`);
    }
    assert.match(iphoneBackground, /saveOnOpen: ?(?:false|!1)/, "saving on opening is compiled off");
    assert.match(
      fs.readFileSync(path.join(RESOURCES, "page-manual-mode.js"), "utf8"),
      /TRACE_PAGE_MANUAL_MODE = true/,
    );
    assert.ok(iphoneBackground.includes("// Bundled from src/extension-runtime/safari-readiness-report.mts"));
    assert.match(iphoneBackground, /TRACE_IOS_SAFARI_READINESS_PREPARE/);
    assert.match(iphoneBackground, /TRACE_IOS_SAFARI_READINESS_REPORT/);
    for (const browser of ["chrome", "firefox"]) {
      assert.equal(fs.existsSync(path.join(ROOT, "dist", browser, "page-manual-mode.js")), false);
    }
    for (const packageRoot of [
      path.join(ROOT, "dist", "chrome"),
      path.join(ROOT, "dist", "firefox"),
    ]) {
      const packaged = manifest(packageRoot);
      assert.equal(Object.hasOwn(packaged, "optional_host_permissions"), false);
      assert.equal(packaged.permissions.includes("scripting"), true);
      assert.equal(packaged.permissions.includes("activeTab"), false);
      assert.ok(packaged.permissions.includes("tabs"));
      for (const origin of SITE_HOST_MATCHES) {
        assert.ok(packaged.host_permissions.includes(origin));
      }
      assertCollectorModeConfig(packageRoot, "kernel");
    }
  } finally {
    runBuild("build:release");
  }
});

test("History import ships in store builds and not when switched off", () => {
  const HISTORY_WIRING = ["TRACE_AO3_HISTORY_IMPORT", "traceAo3HistoryImportV1", "__traceAo3HistoryImportLoopV1", "TRACE_IOS_HISTORY_PREPARE"];
  const build = (extra) => {
    const env = { ...RELEASE_ENV, ...extra };
    if (extra.TRACE_AO3_HISTORY_IMPORT === undefined) delete env.TRACE_AO3_HISTORY_IMPORT;
    return spawnSync("npm", ["run", "build:safari"], { cwd: ROOT, env, encoding: "utf8" });
  };
  try {
    const off = build({ TRACE_AO3_HISTORY_IMPORT: "0" });
    assert.equal(off.status, 0, off.stderr || off.stdout);
    const without = fs.readFileSync(path.join(RESOURCES, "background.js"), "utf8");
    for (const wiring of HISTORY_WIRING) {
      assert.equal(without.includes(wiring), false, `the switched-off package carries ${wiring}`);
    }
    assert.equal(fs.existsSync(path.join(RESOURCES, "ao3-history-import-panel.js")), false, "the switched-off package carries the sheet section");
    assert.equal(fs.readFileSync(path.join(RESOURCES, "popup-config.js"), "utf8").includes("ao3-history-import-panel.js"), false);
    const on = build({});
    assert.equal(on.status, 0, on.stderr || on.stdout);
    const withImport = fs.readFileSync(path.join(RESOURCES, "background.js"), "utf8");
    for (const wiring of HISTORY_WIRING) {
      assert.equal(withImport.includes(wiring), true, `the store package lacks ${wiring}`);
    }
    assert.equal(fs.existsSync(path.join(RESOURCES, "ao3-history-import-panel.js")), true, "the store package lacks the sheet section");
    assert.match(fs.readFileSync(path.join(RESOURCES, "popup-config.js"), "utf8"), /ao3-history-import-panel\.js/);
    for (const browser of ["chrome", "firefox"]) {
      assert.equal(fs.existsSync(path.join(ROOT, "dist", browser, "ao3-history-import-panel.js")), true, `${browser} lacks the sheet section`);
    }
    assert.deepEqual(manifest(RESOURCES).permissions, ["alarms", "storage", "nativeMessaging", "activeTab", "scripting"]);
    const desk = spawnSync("npm", ["run", "build:release"], { cwd: ROOT, env: (() => {
      const env = { ...RELEASE_ENV };
      delete env.TRACE_AO3_HISTORY_IMPORT;
      return env;
    })(), encoding: "utf8" });
    assert.equal(desk.status, 0, desk.stderr || desk.stdout);
    for (const browser of ["chrome", "firefox"]) {
      const bundle = fs.readFileSync(path.join(ROOT, "dist", browser, "background.js"), "utf8");
      assert.equal(bundle.includes("TRACE_WEB_HISTORY_REQUEST"), true, `the ${browser} store package lacks the web review handoff`);
      assert.equal(fs.existsSync(path.join(ROOT, "dist", browser, "ao3-history-import-panel.js")), true);
    }
  } finally {
    runBuild("build:safari");
  }
});

test("Keep a Copy packaging and which browsers save files", () => {
  const KEEP_WIRING = ["prefKeepACopyEnabled", "trace-keep-a-copy-library", "keepACopyV1", "trace-keep-a-copy-page", "keepACopyWantedAt"];
  const KEEP_PERMISSIONS = ["downloads", "downloads.ui", "offscreen"];
  const build = (extra) => spawnSync("npm", ["run", "build:release"], { cwd: ROOT, env: { ...RELEASE_ENV, ...extra }, encoding: "utf8" });
  const dist = (browser) => path.join(ROOT, "dist", browser);
  const pageScripts = (root) => manifest(root).content_scripts.flatMap((entry) => entry.js);
  try {
    const off = build({ TRACE_KEEP_A_COPY: "0" });
    assert.equal(off.status, 0, off.stderr || off.stdout);
    for (const browser of ["chrome", "firefox"]) {
      const bundle = fs.readFileSync(path.join(dist(browser), "background.js"), "utf8");
      for (const wiring of KEEP_WIRING) assert.equal(bundle.includes(wiring), false, `${browser} carries ${wiring} switched off`);
      assert.equal(manifest(dist(browser)).permissions.includes("downloads"), false);
      assert.equal(manifest(dist(browser)).optional_permissions, undefined);
      assert.equal(pageScripts(dist(browser)).includes("keep-a-copy-page.js"), false);
      assert.equal(fs.existsSync(path.join(dist(browser), "keep-a-copy-page.js")), false);
      assert.equal(fs.readFileSync(path.join(dist(browser), "popup-config.js"), "utf8").includes("TRACE_KEEP_A_COPY"), false);
    }
    assert.equal(fs.readFileSync(path.join(RESOURCES, "background.js"), "utf8").includes("KEEP_COPY_QUEUE_GET"), false);

    // The store build: Keep a Copy is in it unless switched off, and asks for
    // nothing new until the reader turns it on.
    const on = build({});
    assert.equal(on.status, 0, on.stderr || on.stdout);
    const chrome = manifest(dist("chrome"));
    const firefox = manifest(dist("firefox"));
    for (const permission of KEEP_PERMISSIONS) {
      assert.equal(chrome.permissions.includes(permission), false, `Chrome requires ${permission}`);
      assert.equal(firefox.permissions.includes(permission), false, `Firefox requires ${permission}`);
    }
    assert.deepEqual(chrome.optional_permissions, KEEP_PERMISSIONS);
    assert.deepEqual(firefox.optional_permissions, ["downloads"]);
    assert.deepEqual(chrome.permissions, ["alarms", "tabs", "storage", "scripting"]);
    assert.deepEqual(firefox.permissions, ["alarms", "tabs", "storage", "scripting"]);
    for (const browser of ["chrome", "firefox"]) {
      const bundle = fs.readFileSync(path.join(dist(browser), "background.js"), "utf8");
      for (const wiring of KEEP_WIRING) assert.equal(bundle.includes(wiring), true, `${browser} lacks ${wiring}`);
      const folders = [...bundle.matchAll(/[\s,;{(]([\w$]+) ?= ?"Trace"[,;]/g)].map((match) => match[1]);
      assert.ok(folders.some((name) => bundle.includes("${" + name + "}/")), `${browser}: copies are not in Downloads/Trace`);
      assert.equal(pageScripts(dist(browser)).includes("keep-a-copy-page.js"), false, `${browser}: the page script runs for readers who never turn it on`);
      assert.equal(fs.existsSync(path.join(dist(browser), "keep-a-copy-page.js")), true);
      const config = fs.readFileSync(path.join(dist(browser), "popup-config.js"), "utf8");
      assert.match(config, /TRACE_KEEP_A_COPY = true/);
      assert.match(config, /TRACE_KEEP_A_COPY_DOWNLOADS = true/);
    }
    assert.equal(fs.existsSync(path.join(dist("chrome"), "keep-a-copy-offscreen.html")), true);
    assert.equal(fs.existsSync(path.join(dist("firefox"), "keep-a-copy-offscreen.html")), false);
    const safari = () => {
      assert.equal(fs.readFileSync(path.join(RESOURCES, "background.js"), "utf8").includes("KEEP_COPY_QUEUE_GET"), true);
      assert.equal(manifest(RESOURCES).permissions.includes("downloads"), false);
      assert.equal((manifest(RESOURCES).optional_permissions ?? []).includes("downloads"), false);
      assert.equal(fs.existsSync(path.join(RESOURCES, "keep-a-copy-page.js")), false);
      assert.equal(fs.existsSync(path.join(RESOURCES, "keep-a-copy-offscreen.html")), false);
    };
    safari();

    const ios = spawnSync("npm", ["run", "build:safari"], {
      cwd: ROOT,
      env: Object.fromEntries(Object.entries(RELEASE_ENV).filter(([key]) => key !== "TRACE_KEEP_A_COPY")),
      encoding: "utf8",
    });
    assert.equal(ios.status, 0, ios.stderr || ios.stdout);
    safari();
    const config = fs.readFileSync(path.join(RESOURCES, "popup-config.js"), "utf8");
    assert.match(config, /TRACE_KEEP_A_COPY = true/);
    assert.equal(config.includes("TRACE_KEEP_A_COPY_DOWNLOADS"), false, "Safari offers the Downloads switch");
    const safariBundle = fs.readFileSync(path.join(RESOURCES, "background.js"), "utf8");
    assert.equal(safariBundle.includes("trace-keep-a-copy-page"), false, "Safari carries the Downloads page script");
    assert.equal(fs.existsSync(path.join(ROOT, "dist", "safari-resources-keep-a-copy")), false);

  } finally {
    runBuild("build:safari");
  }
});

