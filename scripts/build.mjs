#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build as esbuild, transform as esbuildTransform } from "esbuild";
import {
  AO3_HOST_MATCHES,
  FFN_HOST_MATCHES,
  MINIMIZED_SITE_HOST_MATCHES,
  SITE_HOST_MATCHES,
  ao3SavedFilterMatches,
  configuredOriginPermissions,
} from "./build-origin-permissions.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");
const RES = path.join(ROOT, "Shared (Extension)", "Resources");

function loadEnvFile(p) {
  const out = {};
  try {
    const raw = fs.readFileSync(p, "utf8");
    for (const line of raw.split("\n")) {
      const t = line.trim();
      if (!t || t.startsWith("#")) continue;
      const eq = t.indexOf("=");
      if (eq <= 0) continue;
      const k = t.slice(0, eq).trim();
      let v = t.slice(eq + 1).trim();
      if (
        (v.startsWith('"') && v.endsWith('"')) ||
        (v.startsWith("'") && v.endsWith("'"))
      ) {
        v = v.slice(1, -1);
      }
      out[k] = v;
    }
  } catch {
  }
  return out;
}

function rmrf(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

function copyFileSync(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}

function copyDirFiltered(srcDir, destDir, { skip } = { skip: () => false }) {
  fs.mkdirSync(destDir, { recursive: true });
  for (const name of fs.readdirSync(srcDir)) {
    const sp = path.join(srcDir, name);
    const dp = path.join(destDir, name);
    if (skip(sp, name)) continue;
    const st = fs.statSync(sp);
    if (st.isDirectory()) copyDirFiltered(sp, dp, { skip });
    else fs.copyFileSync(sp, dp);
  }
}

const fileEnv = loadEnvFile(path.join(ROOT, ".env"));
const requestedBuildMode = process.env.TRACE_BUILD_MODE ?? fileEnv.TRACE_BUILD_MODE;
const BUILD_MODE = requestedBuildMode === "release"
  ? "release"
  : "dev";
const env =
  BUILD_MODE === "release"
    ? { ...fileEnv, ...process.env }
    : { ...process.env, ...fileEnv };
const IS_RELEASE = BUILD_MODE === "release";
const IOS_EARNED_PERMISSION_ONBOARDING = /^(?:1|true)$/i.test(
  String(env.TRACE_IOS_EARNED_PERMISSION_ONBOARDING ?? ""),
);
const requestedSessionMode = process.env.TRACE_SESSION_MODE ?? fileEnv.TRACE_SESSION_MODE;
if (requestedSessionMode !== undefined && requestedSessionMode !== "kernel") {
  throw new Error(`TRACE_SESSION_MODE is no longer used; leave it unset. Received: ${requestedSessionMode}`);
}
const SESSION_MODE = "kernel";
const NATIVE_IMPORT_HANDOFF = env.TRACE_NATIVE_IMPORT_CONTRACT === "trace-native-library-import-v1";
if (env.TRACE_NATIVE_IMPORT_CONTRACT && !NATIVE_IMPORT_HANDOFF) {
  throw new Error("Unsupported TRACE_NATIVE_IMPORT_CONTRACT.");
}
const AO3_HISTORY_IMPORT = /^(?:1|true)$/i.test(String(env.TRACE_AO3_HISTORY_IMPORT ?? ""));
const AO3_HISTORY_IMPORT_PANEL = "ao3-history-import-panel.js";
const KEEP_A_COPY = /^(?:1|true)$/i.test(String(env.TRACE_KEEP_A_COPY ?? ""));
const KEEP_A_COPY_DOWNLOADS = KEEP_A_COPY && !IOS_EARNED_PERMISSION_ONBOARDING;
const KEEP_A_COPY_OFFSCREEN = "keep-a-copy-offscreen";
const IOS_FIRST_TAP_SHEET = IOS_EARNED_PERMISSION_ONBOARDING;
const AO3_AUTH_EXCLUDE_MATCHES = [
  "https://archiveofourown.org/users/login*",
  "https://*.archiveofourown.org/users/login*",
  "https://archiveofourown.org/users/sign_up*",
  "https://*.archiveofourown.org/users/sign_up*",
  "https://archiveofourown.org/users/password*",
  "https://*.archiveofourown.org/users/password*",
  "https://archiveofourown.org/users/auth/*",
  "https://*.archiveofourown.org/users/auth/*",
  "https://archiveofourown.org/users/logout*",
  "https://*.archiveofourown.org/users/logout*",
  "https://archiveofourown.gay/users/login*",
  "https://*.archiveofourown.gay/users/login*",
  "https://archiveofourown.gay/users/sign_up*",
  "https://*.archiveofourown.gay/users/sign_up*",
  "https://archiveofourown.gay/users/password*",
  "https://*.archiveofourown.gay/users/password*",
  "https://archiveofourown.gay/users/auth/*",
  "https://*.archiveofourown.gay/users/auth/*",
  "https://archiveofourown.gay/users/logout*",
  "https://*.archiveofourown.gay/users/logout*",
  "https://archive.transformativeworks.org/users/login*",
  "https://archive.transformativeworks.org/users/sign_up*",
  "https://archive.transformativeworks.org/users/password*",
  "https://archive.transformativeworks.org/users/auth/*",
  "https://archive.transformativeworks.org/users/logout*",
  "https://ao3.org/users/login*",
  "https://*.ao3.org/users/login*",
  "https://ao3.org/users/sign_up*",
  "https://*.ao3.org/users/sign_up*",
  "https://ao3.org/users/password*",
  "https://*.ao3.org/users/password*",
  "https://ao3.org/users/auth/*",
  "https://*.ao3.org/users/auth/*",
  "https://ao3.org/users/logout*",
  "https://*.ao3.org/users/logout*",
];
const FFN_AUTH_EXCLUDE_MATCHES = [
  "https://www.fanfiction.net/login.php*",
  "https://www.fanfiction.net/signup.php*",
  "https://www.fanfiction.net/account/login*",
  "https://www.fanfiction.net/account/signup*",
  "https://www.fanfiction.net/auth/*",
  "https://m.fanfiction.net/login.php*",
  "https://m.fanfiction.net/signup.php*",
  "https://m.fanfiction.net/account/login*",
  "https://m.fanfiction.net/account/signup*",
  "https://m.fanfiction.net/auth/*",
];
const SITE_AUTH_EXCLUDE_MATCHES = [
  ...AO3_AUTH_EXCLUDE_MATCHES,
  ...FFN_AUTH_EXCLUDE_MATCHES,
];
const keepACopyDownloads = {
  pageScript: {
    id: "trace-keep-a-copy-page",
    matches: ["https://archiveofourown.org/*"],
    excludeMatches: AO3_AUTH_EXCLUDE_MATCHES,
    js: ["keep-a-copy-page.js"],
    runAt: "document_idle",
    persistAcrossSessions: false,
  },
};
const RELEASE_TRACE_API_BASE = "https://api.tracefiction.com";
const RELEASE_TRACE_WEB_ORIGIN = "https://www.tracefiction.com";
const FIREFOX_RELEASE_EXTENSION_ID = "trace@tracefiction.com";
const FIREFOX_DEV_EXTENSION_ID = "trace-dev@tracefiction.com";
const SAFARI_ONLY_PERMISSIONS = ["nativeMessaging"];
const NORMAL_SAFARI_PERMISSIONS = ["alarms", "tabs", "storage", "scripting", ...SAFARI_ONLY_PERMISSIONS];
const IOS_SAFARI_PERMISSIONS = [
  "alarms",
  "storage",
  ...SAFARI_ONLY_PERMISSIONS,
  "activeTab",
  "scripting",
];

function isLocalLike(value) {
  return /localhost|127\.0\.0\.1/i.test(value);
}

const RELEASE_ORIGINS_HINT =
  "Release builds (including npm run check:release) need the production origins, as CI sets them: " +
  "TRACE_API_BASE=https://api.tracefiction.com TRACE_WEB_ORIGIN=https://www.tracefiction.com";

function assertReleaseUrl(name, value, expected) {
  if (!value) {
    throw new Error(`${name} must be set for release builds. ${RELEASE_ORIGINS_HINT}`);
  }
  if (!/^https:\/\//i.test(value)) {
    throw new Error(`${name} must use https:// for release builds. Received: ${value}. ${RELEASE_ORIGINS_HINT}`);
  }
  if (isLocalLike(value)) {
    throw new Error(`${name} cannot point at localhost for release builds. Received: ${value}`);
  }
  if (value !== expected) {
    throw new Error(`${name} must be ${expected} for store/App Store release builds. Received: ${value}`);
  }
}

function unique(list) {
  return Array.from(new Set((list || []).filter(Boolean)));
}

function firefoxCompatibleMatchPattern(pattern) {
  if (typeof pattern !== "string") return pattern;
  const match = pattern.match(/^([^:/]+):\/\/([^/]+)(\/.*)$/);
  if (!match) return pattern;

  const [, scheme, host, pathPart] = match;
  const hostWithoutPort = host.replace(/:\d+$/, "");
  return `${scheme}://${hostWithoutPort}${pathPart}`;
}

function firefoxCompatibleManifest(baseManifest) {
  return {
    ...baseManifest,
    host_permissions: unique(
      (baseManifest.host_permissions || []).map(firefoxCompatibleMatchPattern),
    ),
    content_scripts: (baseManifest.content_scripts || []).map((entry) => ({
      ...entry,
      matches: unique((entry.matches || []).map(firefoxCompatibleMatchPattern)),
      exclude_matches: Array.isArray(entry.exclude_matches)
        ? unique(entry.exclude_matches.map(firefoxCompatibleMatchPattern))
        : entry.exclude_matches,
    })),
  };
}

function browserStoreManifest(baseManifest, browserHostPermissions) {
  const safariOnlyPermissions = new Set(SAFARI_ONLY_PERMISSIONS);
  return {
    ...baseManifest,
    host_permissions: browserHostPermissions,
    permissions: unique(
      (baseManifest.permissions || []).filter(
        (permission) => !safariOnlyPermissions.has(permission),
      ),
    ),
  };
}

const TRACE_API_BASE = (env.TRACE_API_BASE ?? "http://localhost:3001").replace(/\/$/, "");
const TRACE_WEB_ORIGIN = (env.TRACE_WEB_ORIGIN ?? "http://localhost:5173").replace(/\/$/, "");

if (NATIVE_IMPORT_HANDOFF) {
  const origin = new URL(TRACE_API_BASE);
  if (origin.protocol !== "https:" || origin.origin !== TRACE_API_BASE || origin.port) {
    throw new Error("Native Import requires an exact HTTPS API origin for its paired package.");
  }
}

// The page scripts are hand-written in Resources and stay there readable.
// The build writes a minified copy of each next to it (name.min.js), and the
// manifests and registrations load the copy. The readable file still ships, so
// an install updated from an older version keeps working until its
// registrations are renewed.
const MINIFIED_PAGE_SCRIPTS = [
  "trace-finish-qualify.js",
  "trace-reading.js",
  "collector.js",
  "library-overlay-keys.js",
  "library-overlay.js",
  "ao3-saved-filters.js",
  "sync.js",
  "trace-open-veil.js",
];
function minifiedName(name) {
  return name.replace(/\.js$/, ".min.js");
}
for (const name of MINIFIED_PAGE_SCRIPTS) {
  const source = fs.readFileSync(path.join(RES, name), "utf8");
  const { code } = await esbuildTransform(source, {
    loader: "js",
    minify: true,
    legalComments: "none",
    charset: "utf8",
  });
  fs.writeFileSync(
    path.join(RES, minifiedName(name)),
    `// Generated by npm run build (scripts/build.mjs) from ${name}. Do not edit by hand.\n${code}`,
    "utf8",
  );
}
const savedFiltersScript = minifiedName("ao3-saved-filters.js");
const finishQualifyScript = minifiedName("trace-finish-qualify.js");
const readingScript = minifiedName("trace-reading.js");
const collectorScript = minifiedName("collector.js");
const overlayKeysScript = minifiedName("library-overlay-keys.js");
const overlayScript = minifiedName("library-overlay.js");
const syncScript = minifiedName("sync.js");
const openVeilScript = minifiedName("trace-open-veil.js");
const archiveContentScript = {
  matches: SITE_HOST_MATCHES,
  js: [
    "content-config.js",
    finishQualifyScript,
    readingScript,
    collectorScript,
    overlayKeysScript,
    overlayScript,
  ],
  run_at: "document_end",
  exclude_matches: SITE_AUTH_EXCLUDE_MATCHES,
};
const storyOpenVeilContentScript = {
  matches: SITE_HOST_MATCHES,
  js: [openVeilScript],
  run_at: "document_start",
  exclude_matches: SITE_AUTH_EXCLUDE_MATCHES,
};
const savedFiltersContentScript = {
  matches: ao3SavedFilterMatches(AO3_HOST_MATCHES),
  js: [savedFiltersScript],
  run_at: "document_end",
  exclude_matches: AO3_AUTH_EXCLUDE_MATCHES,
};
const earnedPermissionRegistrations = [
  {
    id: "trace-archive-automation-v1",
    matches: MINIMIZED_SITE_HOST_MATCHES,
    js: archiveContentScript.js,
    runAt: "document_end",
    persistAcrossSessions: true,
    excludeMatches: SITE_AUTH_EXCLUDE_MATCHES,
  },
  {
    id: "trace-ao3-saved-filters-v1",
    matches: ao3SavedFilterMatches(MINIMIZED_SITE_HOST_MATCHES.filter((match) =>
      match.includes("archiveofourown") || match.includes("transformativeworks"),
    )),
    js: savedFiltersContentScript.js,
    runAt: "document_end",
    persistAcrossSessions: true,
    excludeMatches: AO3_AUTH_EXCLUDE_MATCHES,
  },
];
const earnedPermissionOptionalRegistrations = [
  {
    id: "trace-story-open-veil-v1",
    matches: MINIMIZED_SITE_HOST_MATCHES,
    js: storyOpenVeilContentScript.js,
    runAt: "document_start",
    persistAcrossSessions: true,
    excludeMatches: SITE_AUTH_EXCLUDE_MATCHES,
  },
];
// Raise the dynamic version whenever a registration changes: an installed
// extension renews its registered scripts only when the stored version differs.
// 5: saved filters run only on story lists; page scripts load minified.
// 6: story pages and lists also load trace-reading.min.js.
const earnedPermissionRuntimeConfig = {
  version: IOS_EARNED_PERMISSION_ONBOARDING ? 6 : 4,
  registrationMode: IOS_EARNED_PERMISSION_ONBOARDING ? "dynamic" : "static",
  origins: MINIMIZED_SITE_HOST_MATCHES,
  registrations: earnedPermissionRegistrations,
  optionalRegistrations: earnedPermissionOptionalRegistrations,
};

if (IS_RELEASE) {
  assertReleaseUrl(
    "TRACE_API_BASE",
    TRACE_API_BASE,
    RELEASE_TRACE_API_BASE,
  );
  assertReleaseUrl(
    "TRACE_WEB_ORIGIN",
    TRACE_WEB_ORIGIN,
    RELEASE_TRACE_WEB_ORIGIN,
  );
} else if (isLocalLike(TRACE_API_BASE) || isLocalLike(TRACE_WEB_ORIGIN)) {
  console.warn(
    "[Trace build] Using local development origins. Use TRACE_BUILD_MODE=release for store/App Store artifacts.",
  );
}

const sessionRuntimeOutput = path.join(ROOT, ".trace-build", "extension-session-runtime.js");
let sessionRuntimeSources = [];
{
  const bundled = await esbuild({
    absWorkingDir: ROOT,
    metafile: true,
    entryPoints: [path.join(ROOT, "src", "extension-runtime", "index.mts")],
    outfile: sessionRuntimeOutput,
    bundle: true,
    format: "iife",
    platform: "browser",
    target: ["es2022"],
    splitting: false,
    minify: true,
    legalComments: "none",
    charset: "utf8",
    sourcemap: false,
    define: {
      __TRACE_SESSION_MODE__: JSON.stringify(SESSION_MODE),
      __TRACE_API_BASE__: JSON.stringify(TRACE_API_BASE),
      __TRACE_WEB_ORIGIN__: JSON.stringify(TRACE_WEB_ORIGIN),
      __TRACE_NATIVE_IMPORT_HANDOFF__: JSON.stringify(NATIVE_IMPORT_HANDOFF),
      __TRACE_AO3_HISTORY_IMPORT__: JSON.stringify(AO3_HISTORY_IMPORT),
      __TRACE_KEEP_A_COPY__: JSON.stringify(KEEP_A_COPY),
      __TRACE_KEEP_A_COPY_DOWNLOADS__: JSON.stringify(KEEP_A_COPY_DOWNLOADS ? keepACopyDownloads : null),
      __KEEP_A_COPY_FOLDER__: JSON.stringify("Trace"),
      __TRACE_IOS_FIRST_TAP_SAVE__: JSON.stringify(false),
      __TRACE_IOS_FIRST_TAP_SHEET__: JSON.stringify(IOS_FIRST_TAP_SHEET),
      __TRACE_IOS_EARNED_PERMISSION_CONFIG__: JSON.stringify(
        IOS_EARNED_PERMISSION_ONBOARDING
          ? earnedPermissionRuntimeConfig
          : null,
      ),
    },
    logLevel: "silent",
  });
  sessionRuntimeSources = Object.keys(bundled.metafile.inputs).filter((input) => input.startsWith("src/")).sort();
}

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const version = pkg.version ?? "0.0.0";

const outBg = path.join(RES, "background.js");
const popupConfigPath = path.join(RES, "popup-config.js");
const contentConfigPath = path.join(RES, "content-config.js");
fs.rmSync(path.join(RES, "extension-session-runtime.js"), { force: true });
const pageManualModePath = path.join(RES, "page-manual-mode.js");
if (IOS_FIRST_TAP_SHEET) {
  fs.copyFileSync(path.join(ROOT, "src", "page-manual-mode.js"), pageManualModePath);
} else {
  fs.rmSync(pageManualModePath, { force: true });
}
const ao3HistoryImportPanelPath = path.join(RES, AO3_HISTORY_IMPORT_PANEL);
if (AO3_HISTORY_IMPORT) {
  fs.copyFileSync(path.join(ROOT, "src", AO3_HISTORY_IMPORT_PANEL), ao3HistoryImportPanelPath);
} else {
  fs.rmSync(ao3HistoryImportPanelPath, { force: true });
}
// The bundle is minified. These readable lines record what the build put in
// it, for release checks; the bundle carries its own copy of each value.
const runtimeHeader = `// Generated by npm run build (scripts/build.mjs). Do not edit by hand.
const TRACE_API_BASE = ${JSON.stringify(TRACE_API_BASE)};
const TRACE_WEB_ORIGIN = ${JSON.stringify(TRACE_WEB_ORIGIN)};
const TRACE_NATIVE_IMPORT_HANDOFF = ${JSON.stringify(NATIVE_IMPORT_HANDOFF)};
const TRACE_IOS_EARNED_PERMISSION_CONFIG = ${JSON.stringify(
  IOS_EARNED_PERMISSION_ONBOARDING ? earnedPermissionRuntimeConfig : null,
)};
${sessionRuntimeSources.map((source) => `// Bundled from ${source}`).join("\n")}
`;
fs.writeFileSync(
  outBg,
  `${runtimeHeader}${fs.readFileSync(sessionRuntimeOutput, "utf8")}`,
  "utf8",
);
console.log("Wrote", outBg);

const manifestPath = path.join(RES, "manifest.json");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
manifest.version = version;
const SAFARI_DESCRIPTION_LIMIT = 112;
const localeMessages = JSON.parse(
  fs.readFileSync(path.join(RES, "_locales", "en", "messages.json"), "utf8"),
);
const extensionDescription = localeMessages.extension_description?.message;
if (
  typeof extensionDescription !== "string" ||
  extensionDescription.length === 0 ||
  extensionDescription.length > SAFARI_DESCRIPTION_LIMIT
) {
  throw new Error(
    `_locales/en/messages.json extension_description must be 1 to ${SAFARI_DESCRIPTION_LIMIT} characters. Received ${
      typeof extensionDescription === "string" ? extensionDescription.length : "no text"
    }.`,
  );
}
manifest.description = extensionDescription;
const extensionName = localeMessages.extension_name?.message;
if (typeof extensionName !== "string" || extensionName.length === 0) {
  throw new Error("_locales/en/messages.json extension_name must be set.");
}
manifest.name = extensionName;
manifest.permissions = IOS_EARNED_PERMISSION_ONBOARDING
  ? [...IOS_SAFARI_PERMISSIONS]
  : [...NORMAL_SAFARI_PERMISSIONS];

const {
  safariHostPermissions,
  browserHostPermissions,
  syncMatches,
} = configuredOriginPermissions({
  traceApiBase: TRACE_API_BASE,
  traceWebOrigin: TRACE_WEB_ORIGIN,
});

manifest.host_permissions = IOS_EARNED_PERMISSION_ONBOARDING ? [] : safariHostPermissions;
if (IOS_EARNED_PERMISSION_ONBOARDING) {
  manifest.optional_host_permissions = [...MINIMIZED_SITE_HOST_MATCHES];
} else {
  delete manifest.optional_host_permissions;
}
const traceContentScript = {
  matches: unique(syncMatches),
  js: ["content-config.js", syncScript],
  run_at: "document_idle",
};
const normalContentScripts = [
  archiveContentScript,
  traceContentScript,
  savedFiltersContentScript,
  storyOpenVeilContentScript,
];
const earnedCompatibilityContentScripts = [
  {
    ...archiveContentScript,
    js: [
      "popup-config.js",
      finishQualifyScript,
      readingScript,
      collectorScript,
      overlayKeysScript,
      overlayScript,
    ],
  },
  {
    ...traceContentScript,
    js: ["popup-config.js", syncScript],
  },
  savedFiltersContentScript,
];
const popupConfig = `// Generated by npm run build (scripts/build.mjs). Do not edit by hand.
globalThis.TRACE_EXTENSION_WEB_ORIGIN = ${JSON.stringify(TRACE_WEB_ORIGIN)};
globalThis.TRACE_SESSION_MODE = ${JSON.stringify(SESSION_MODE)};
${IOS_EARNED_PERMISSION_ONBOARDING ? `globalThis.TRACE_IOS_EARNED_PERMISSION_ONBOARDING = ${JSON.stringify({
  ...earnedPermissionRuntimeConfig,
})};
(function () {
  var config = globalThis.TRACE_IOS_EARNED_PERMISSION_ONBOARDING;
  var host = String(globalThis.location && globalThis.location.hostname || "").toLowerCase();
  var archiveHost =
    host === "archiveofourown.org" ||
    host.endsWith(".archiveofourown.org") ||
    host === "archiveofourown.gay" ||
    host.endsWith(".archiveofourown.gay") ||
    host === "archive.transformativeworks.org" ||
    host === "www.fanfiction.net" ||
    host === "m.fanfiction.net";
  if (!config || config.registrationMode !== "static" || !archiveHost) return;
  globalThis.TRACE_EARNED_PERMISSION_COMPLETE = false;
  var extension = globalThis.browser || globalThis.chrome;
  var publish = function (response) {
    if (!response || response.ok !== true || response.completeGrant !== true || response.registered !== true) return;
    globalThis.TRACE_EARNED_PERMISSION_COMPLETE = true;
    try {
      document.dispatchEvent(new CustomEvent("trace-earned-permission-ready"));
    } catch (_) {}
  };
  var retryDelaysMs = [250, 1000, 3000, 8000];
  var replyTimeoutMs = 10000;
  var interactionAskIntervalMs = 10000;
  var lastAskAt = 0;
  var unanswered = false;
  var attempt = 0;
  var request = 0;
  var inFlight = false;
  var timer = null;
  var reconcile;
  var retryFor = function (id) {
    return function () {
      if (id !== request || !inFlight) return;
      inFlight = false;
      if (attempt >= retryDelaysMs.length) {
        unanswered = true;
        return;
      }
      timer = setTimeout(reconcile, retryDelaysMs[attempt]);
      attempt += 1;
    };
  };
  var settleFor = function (id) {
    var retry = retryFor(id);
    return function (response) {
      if (id !== request || !inFlight) return;
      if (!response || typeof response !== "object" || typeof response.completeGrant !== "boolean" ||
          (response.ok !== true && response.error === "registration_failed")) {
        retry();
        return;
      }
      inFlight = false;
      publish(response);
    };
  };
  reconcile = function () {
    timer = null;
    if (globalThis.TRACE_EARNED_PERMISSION_COMPLETE === true) return;
    request += 1;
    inFlight = true;
    lastAskAt = Date.now();
    unanswered = false;
    var retry = retryFor(request);
    var settle = settleFor(request);
    setTimeout(retry, replyTimeoutMs);
    try {
      if (globalThis.browser && extension === globalThis.browser) {
        Promise.resolve(extension.runtime.sendMessage({ type: "TRACE_EARNED_PERMISSION_RECONCILE" })).then(settle, retry);
      } else {
        extension.runtime.sendMessage({ type: "TRACE_EARNED_PERMISSION_RECONCILE" }, function (response) {
          if (extension.runtime.lastError) {
            retry();
            return;
          }
          settle(response);
        });
      }
    } catch (_) {
      retry();
    }
  };
  var resume = function (event) {
    if (globalThis.TRACE_EARNED_PERMISSION_COMPLETE === true || inFlight) return;
    if (event && event.type === "visibilitychange" && globalThis.document && globalThis.document.hidden) return;
    if (timer !== null) clearTimeout(timer);
    attempt = 0;
    reconcile();
  };
  var nudge = function () {
    if (!unanswered || globalThis.TRACE_EARNED_PERMISSION_COMPLETE === true || inFlight || timer !== null) return;
    if (Date.now() - lastAskAt < interactionAskIntervalMs) return;
    attempt = 0;
    reconcile();
  };
  try {
    globalThis.addEventListener("pageshow", resume);
    globalThis.addEventListener("focus", resume);
    globalThis.document.addEventListener("visibilitychange", resume);
    globalThis.addEventListener("scroll", nudge, { passive: true });
    globalThis.addEventListener("touchstart", nudge, { passive: true });
    globalThis.addEventListener("pointerdown", nudge, { passive: true });
  } catch (_) {}
  reconcile();
})();
` : ""}`;
const contentConfig = `// Generated by npm run build (scripts/build.mjs). Do not edit by hand.
globalThis.TRACE_EXTENSION_WEB_ORIGIN = ${JSON.stringify(TRACE_WEB_ORIGIN)};
globalThis.TRACE_SESSION_MODE = ${JSON.stringify(SESSION_MODE)};
`;
const ao3HistoryImportLoader = AO3_HISTORY_IMPORT ? `(function () {
  try {
    var extension = globalThis.browser || globalThis.chrome;
    if (!extension || !extension.runtime || typeof extension.runtime.getURL !== "function") return;
    if (String(globalThis.location && globalThis.location.href || "").indexOf(extension.runtime.getURL("popup.html")) !== 0) return;
    var script = document.createElement("script");
    script.src = ${JSON.stringify(AO3_HISTORY_IMPORT_PANEL)};
    script.defer = true;
    document.head.appendChild(script);
  } catch (_) {}
})();
` : "";
const keepACopyConfig = (KEEP_A_COPY ? "globalThis.TRACE_KEEP_A_COPY = true;\n" : "") +
  (KEEP_A_COPY_DOWNLOADS ? "globalThis.TRACE_KEEP_A_COPY_DOWNLOADS = true;\n" : "");
fs.writeFileSync(popupConfigPath, popupConfig + keepACopyConfig + ao3HistoryImportLoader, "utf8");
console.log("Wrote", popupConfigPath);
fs.writeFileSync(contentConfigPath, contentConfig, "utf8");
console.log("Wrote", contentConfigPath);

manifest.content_scripts = normalContentScripts;
if (IOS_EARNED_PERMISSION_ONBOARDING) delete manifest.content_scripts;

fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
console.log("Set manifest version to", version);

const packagedSourceManifest = IOS_EARNED_PERMISSION_ONBOARDING
  ? {
      ...manifest,
      permissions: [...NORMAL_SAFARI_PERMISSIONS],
      host_permissions: safariHostPermissions,
      content_scripts: earnedCompatibilityContentScripts,
    }
  : manifest;
delete packagedSourceManifest.optional_host_permissions;
const packagedManifest = browserStoreManifest(
  packagedSourceManifest,
  browserHostPermissions,
);

// Keep a Copy asks for downloads only when the reader turns it on, so an
// update adds no permission prompt and switches nobody's extension off. Its
// page script is registered while it runs, not listed here.
function withKeepACopy(browserManifest, browser) {
  if (!KEEP_A_COPY_DOWNLOADS) return browserManifest;
  return {
    ...browserManifest,
    optional_permissions: unique([
      ...(browserManifest.optional_permissions || []),
      "downloads",
      ...(browser === "chrome" ? ["downloads.ui", "offscreen"] : []),
    ]),
  };
}
async function writeKeepACopyFiles(outDir, browser) {
  if (!KEEP_A_COPY_DOWNLOADS) return;
  const runtimeDir = path.join(ROOT, "src", "extension-runtime");
  await esbuild({
    entryPoints: {
      [keepACopyDownloads.pageScript.js[0].replace(/\.js$/, "")]: path.join(runtimeDir, "keep-a-copy-page.mts"),
      ...(browser === "chrome" ? { [KEEP_A_COPY_OFFSCREEN]: path.join(runtimeDir, "keep-a-copy-offscreen.mts") } : {}),
    },
    outdir: outDir,
    bundle: true,
    format: "iife",
    platform: "browser",
    target: ["es2022"],
    logLevel: "silent",
  });
  if (browser === "chrome") {
    fs.writeFileSync(
      path.join(outDir, `${KEEP_A_COPY_OFFSCREEN}.html`),
      `<!doctype html>\n<meta charset="utf-8">\n<script src="${KEEP_A_COPY_OFFSCREEN}.js"></script>\n`,
    );
  }
}

const skipResources = (full, name) =>
  name === ".DS_Store" || name === "page-manual-mode.js" || full.endsWith("manifest.json");

// The Chrome Web Store takes the listing's title from the manifest.
const CHROME_STORE_NAME = "Trace: Fanfiction Reading Tracker for AO3 and FanFiction.net";

const distChrome = path.join(ROOT, "dist", "chrome");
rmrf(distChrome);
copyDirFiltered(RES, distChrome, { skip: (sp, name) => skipResources(sp, name) });
await writeKeepACopyFiles(distChrome, "chrome");
fs.writeFileSync(
  path.join(distChrome, "manifest.json"),
  JSON.stringify(
    { ...withKeepACopy(packagedManifest, "chrome"), name: CHROME_STORE_NAME, short_name: extensionName },
    null,
    2,
  ) + "\n",
);

const distFf = path.join(ROOT, "dist", "firefox");
rmrf(distFf);
copyDirFiltered(RES, distFf, { skip: (sp, name) => skipResources(sp, name) });
const sw = manifest.background?.service_worker;
const ffBackgroundScripts =
  typeof sw === "string"
    ? [sw]
    : Array.isArray(manifest.background?.scripts)
      ? manifest.background.scripts
      : ["background.js"];
const ffDataCollection = {
  required: ["authenticationInfo", "websiteContent"],
};
await writeKeepACopyFiles(distFf, "firefox");
const ffManifest = {
  ...firefoxCompatibleManifest(withKeepACopy(packagedManifest, "firefox")),
  background: {
    scripts: ffBackgroundScripts,
  },
  browser_specific_settings: {
    gecko: {
      id: IS_RELEASE ? FIREFOX_RELEASE_EXTENSION_ID : FIREFOX_DEV_EXTENSION_ID,
      strict_min_version: "140.0",
      data_collection_permissions: ffDataCollection,
    },
    gecko_android: {
      strict_min_version: "142.0",
    },
  },
};
fs.writeFileSync(
  path.join(distFf, "manifest.json"),
  JSON.stringify(ffManifest, null, 2) + "\n",
);

console.log("Build mode=" + BUILD_MODE);
console.log(
  "TRACE_IOS_EARNED_PERMISSION_ONBOARDING=" +
    IOS_EARNED_PERMISSION_ONBOARDING,
);
console.log("TRACE_AO3_HISTORY_IMPORT=" + AO3_HISTORY_IMPORT);
console.log("TRACE_KEEP_A_COPY=" + KEEP_A_COPY);
console.log("Built dist/chrome and dist/firefox");
console.log("TRACE_API_BASE=" + TRACE_API_BASE);
console.log("TRACE_WEB_ORIGIN=" + TRACE_WEB_ORIGIN);
