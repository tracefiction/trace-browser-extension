const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { JSDOM } = require("jsdom");

const KEYS_PATH = path.join(
  __dirname,
  "..",
  "Shared (Extension)",
  "Resources",
  "library-overlay-keys.js",
);
const OVERLAY_PATH = path.join(
  __dirname,
  "..",
  "Shared (Extension)",
  "Resources",
  "library-overlay.js",
);
const FIXTURES = path.join(__dirname, "fixtures");

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function plainJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function precedes(left, right) {
  if (!left || !right) return false;
  return Boolean(
    left.compareDocumentPosition(right) &
      left.ownerDocument.defaultView.Node.DOCUMENT_POSITION_FOLLOWING,
  );
}

function scopedOverlayCache(cache, options = {}) {
  if (!cache || typeof cache !== "object") return cache;
  return {
    ...cache,
    apiBase: options.apiBase || cache.apiBase || "https://trace.test",
    accountId: options.accountId || cache.accountId || "acct-test",
    contextVersion: cache.contextVersion || 1,
  };
}

async function renderOverlayListing({
  html,
  url = "https://archiveofourown.org/works?tag_id=Hurt*s*Comfort",
  cache = { entries: {} },
  authToken = "test-token",
  authState,
  sendMessage,
  mobile = false,
  scopeCache = true,
  sessionMode = "legacy",
  earnedPermissionComplete,
  userAgent,
  maxTouchPoints,
  beforeEval,
  hostAccess,
  popupOpen = false,
  extensionScheme = "moz-extension",
  promiseHostStatus = false,
}) {
  const keysSrc = fs.readFileSync(KEYS_PATH, "utf8");
  const overlaySrc = fs.readFileSync(OVERLAY_PATH, "utf8");
  const dom = new JSDOM(html, {
    url,
    runScripts: "outside-only",
    contentType: "text/html",
  });

  const { window } = dom;
  if (userAgent) {
    Object.defineProperty(window.navigator, "userAgent", { value: userAgent, configurable: true });
  }
  if (typeof maxTouchPoints === "number") {
    Object.defineProperty(window.navigator, "maxTouchPoints", { value: maxTouchPoints, configurable: true });
  }
  const storageChangeListeners = [];
  const runtimeMessages = [];
  const runtimeListeners = [];
  const storageState = {
    authToken,
    traceApiBase: "https://trace.test",
    traceAccountId: "acct-test",
    prefLibraryInlayEnabled: true,
    traceAuthState: authState || (authToken ? { state: "connected" } : { state: "signed_out" }),
    libraryOverlayCache: scopeCache ? scopedOverlayCache(cache) : cache,
  };
  const chrome = {
    storage: {
      local: {
        get(_keys, cb) {
          cb(Object.assign({}, storageState));
        },
      },
      onChanged: {
        addListener(fn) {
          storageChangeListeners.push(fn);
        },
      },
    },
    runtime: {
      lastError: null,
      ...(hostAccess !== undefined ? { getURL: resource => extensionScheme + "://trace-test/" + resource } : {}),
      onMessage: { addListener(fn) { runtimeListeners.push(fn); } },
      sendMessage:
        sendMessage ||
        ((msg, cb) => {
          runtimeMessages.push(msg);
          if (msg.type === "TRACE_ARCHIVE_HOST_ACCESS_GET") {
            const result = { ok: true, granted: hostAccess, popupOpen };
            if (promiseHostStatus) return Promise.resolve(result);
            cb?.(result); return;
          }
          if (typeof cb !== "function") return;
          if (msg.type === "TRACE_ACCOUNT_PROJECTION_GET") {
            cb({
              ok: true,
              snapshot: {
                state: authToken ? "connected" : "signed_out",
                reason: "none",
                canExecuteAuthenticated: !!authToken,
              },
              projection: cache,
            });
            return;
          }
          cb({ ok: true });
        }),
    },
  };

  window.chrome = chrome;
  window.browser = chrome;
  window.TRACE_SESSION_MODE = sessionMode;
  if (typeof earnedPermissionComplete === "boolean") {
    window.TRACE_IOS_EARNED_PERMISSION_ONBOARDING = {
      registrationMode: "static",
    };
    window.TRACE_EARNED_PERMISSION_COMPLETE = earnedPermissionComplete;
  }
  window.__traceRuntimeMessages = runtimeMessages;
  window.__traceEmitRuntime = message => runtimeListeners.forEach(fn => fn(message));
  window.__traceSetStorage = function (next) {
    const changes = {};
    for (const [key, value] of Object.entries(next || {})) {
      const nextValue =
        key === "libraryOverlayCache" ? scopedOverlayCache(value) : value;
      changes[key] = {
        oldValue: storageState[key],
        newValue: nextValue,
      };
      storageState[key] = nextValue;
    }
    storageChangeListeners.forEach((fn) => fn(changes, "local"));
  };
  window.__traceMutateStorage = function (next) {
    Object.assign(storageState, next || {});
  };
  window.matchMedia = (query) => ({
    matches: mobile && String(query).includes("max-width: 640px"),
    media: query,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {
      return false;
    },
  });
  if (typeof beforeEval === "function") beforeEval(window);
  window.eval(keysSrc);
  window.eval(overlaySrc);
  window.document.dispatchEvent(
    new window.Event("DOMContentLoaded", { bubbles: true }),
  );
  await sleep(120);
  return window;
}

function loadFixture(name) {
  return fs.readFileSync(path.join(FIXTURES, name), "utf8");
}

function openTraceLens(window) {
  const lens = window.document.querySelector("[data-trace-library-lens]");
  assert.ok(lens, "expected compact Trace lens");
  lens.click();
  const surface = window.document.querySelector("[data-trace-action-surface]");
  assert.ok(surface, "expected Trace action surface");
  return { lens, surface };
}

test("library overlay waits for the full Safari grant", async () => {
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99812345'>Demo Work</a></h4></li></ol></body></html>",
    earnedPermissionComplete: false,
  });
  assert.equal(
    window.document.querySelector("[data-trace-library-overlay-wrap]"),
    null,
  );
  assert.deepEqual(window.__traceRuntimeMessages, []);

  window.TRACE_EARNED_PERMISSION_COMPLETE = true;
  window.document.dispatchEvent(
    new window.CustomEvent("trace-earned-permission-ready"),
  );
  window.document.dispatchEvent(
    new window.Event("DOMContentLoaded", { bubbles: true }),
  );
  await sleep(120);

  assert.ok(
    window.document.querySelector("[data-trace-library-overlay-wrap]"),
  );
});

test("library-overlay reruns when links are added later", async () => {
  const keysSrc = fs.readFileSync(KEYS_PATH, "utf8");
  const overlaySrc = fs.readFileSync(OVERLAY_PATH, "utf8");
  const dom = new JSDOM(
    "<!doctype html><html><body><main id='root'></main></body></html>",
    {
      url: "https://m.fanfiction.net/book/Sherlock-Holmes/",
      runScripts: "outside-only",
      contentType: "text/html",
    },
  );

  const { window } = dom;
  const chrome = {
    storage: {
      local: {
        get(_keys, cb) {
          cb({
            authToken: "test-token",
            prefLibraryInlayEnabled: true,
            traceAuthState: { state: "connected" },
            libraryOverlayCache: { entries: {} },
          });
        },
      },
      onChanged: { addListener() {} },
    },
    runtime: {
      lastError: null,
      sendMessage(_msg, cb) {
        if (typeof cb === "function") cb({ ok: true });
      },
    },
  };

  window.chrome = chrome;
  window.browser = chrome;
  window.eval(keysSrc);
  window.eval(overlaySrc);

  window.document.dispatchEvent(
    new window.Event("DOMContentLoaded", { bubbles: true }),
  );
  assert.equal(
    window.document.querySelectorAll("[data-trace-library-overlay-wrap]").length,
    0,
  );

  const root = window.document.getElementById("root");
  root.innerHTML =
    '<div class="bs brb"><a href="/s/99800123/1/Test-Story">Test Story</a> by <a href="/u/99800001/TestAuthor">TestAuthor</a></div>';

  await sleep(180);

  const wraps = window.document.querySelectorAll(
    "[data-trace-library-overlay-wrap]",
  );
  assert.equal(wraps.length, 1);
  assert.match(wraps[0].textContent || "", /Add to Trace/);
});

test("library-overlay renders legacy entry status shape", async () => {
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99812345'>Demo Work</a></h4></li></ol></body></html>",
    cache: { entries: { "ao3:99812345": "READING" }, syncVersion: "v-legacy" },
  });

  const wrap = window.document.querySelector("[data-trace-library-overlay-wrap]");
  assert.ok(wrap);
  assert.match(wrap.textContent || "", /Reading/);
  assert.equal(wrap.querySelector("button[data-trace-quick-add]"), null);
});

test("library-overlay ignores unscoped cached saved state", async () => {
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99812345'>Demo Work</a></h4></li></ol></body></html>",
    cache: { entries: { "ao3:99812345": "READING" }, syncVersion: "stale-unscoped" },
    scopeCache: false,
  });

  const wrap = window.document.querySelector("[data-trace-library-overlay-wrap]");
  assert.ok(wrap);
  assert.doesNotMatch(wrap.textContent || "", /Reading/);
  assert.match(wrap.textContent || "", /Add to Trace/);
});

test("listing looks up visible works and enables controls", async () => {
  const window = await renderOverlayListing({
    sessionMode: "kernel",
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99812345'>Demo Work</a></h4></li></ol></body></html>",
    cache: {
      entries: {
        "ao3:99812345": {
          status: "READING",
          readerStatus: "READING",
          canonicalReaderStatus: "READING",
          entryId: "00000000-0000-4000-8000-000000000123",
        },
      },
      workPreferences: {},
      syncVersion: "2026-07-20T12:00:00.000Z",
    },
  });

  const request = window.__traceRuntimeMessages.find(
    (message) => message.type === "TRACE_ACCOUNT_PROJECTION_GET",
  );
  assert.deepEqual(plainJson(request.workKeys), ["ao3:99812345"]);
  const { surface } = openTraceLens(window);
  assert.ok(surface.querySelector("[data-trace-status-choice]"));
  assert.ok(window.document.querySelector("[data-trace-hidden-action]"));
  assert.match(surface.textContent || "", /Reading/);
});

test("listing looks up again after a confirmed save", async () => {
  const entryId = "00000000-0000-4000-8000-000000000123";
  let confirmed = false;
  let projectionReads = 0;
  const window = await renderOverlayListing({
    sessionMode: "kernel",
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99812345'>Demo Work</a></h4></li></ol></body></html>",
    cache: { entries: {}, workPreferences: {}, syncVersion: null },
    sendMessage(message, cb) {
      if (message.type !== "TRACE_ACCOUNT_PROJECTION_GET") {
        if (typeof cb === "function") cb({ ok: true });
        return;
      }
      projectionReads += 1;
      cb({
        ok: true,
        snapshot: {
          state: "connected",
          reason: "none",
          canExecuteAuthenticated: true,
        },
        projection: {
          entries: confirmed
            ? {
                "ao3:99812345": {
                  status: "PLANNING",
                  readerStatus: "PLANNING",
                  canonicalReaderStatus: "SAVED",
                  entryId,
                },
              }
            : {},
          workPreferences: {},
          syncVersion: confirmed ? "2026-08-22T08:30:00.000Z" : null,
        },
      });
    },
  });

  assert.ok(window.document.querySelector("button[data-trace-quick-add='ao3:99812345']"));
  const readsBeforeRevision = projectionReads;
  confirmed = true;
  window.__traceSetStorage({ traceAccountProjectionRevisionV1: 1 });
  await sleep(120);

  assert.ok(projectionReads > readsBeforeRevision);
  assert.match(
    window.document.querySelector("[data-trace-library-overlay-wrap]").textContent || "",
    /Saved/i,
  );
});

test("listing retries while the background wakes", async () => {
  let unanswered = 2;
  let projectionReads = 0;
  const window = await renderOverlayListing({
    sessionMode: "kernel",
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99812345'>Demo Work</a></h4></li></ol></body></html>",
    cache: { entries: {}, workPreferences: {}, syncVersion: null },
    sendMessage(message, cb) {
      if (message.type !== "TRACE_ACCOUNT_PROJECTION_GET") {
        if (typeof cb === "function") cb({ ok: true });
        return;
      }
      projectionReads += 1;
      if (unanswered > 0) {
        unanswered -= 1;
        this.lastError = { message: "Could not establish connection. Receiving end does not exist." };
        cb(undefined);
        this.lastError = null;
        return;
      }
      cb({
        ok: true,
        snapshot: { state: "connected", reason: "none", canExecuteAuthenticated: true },
        projection: { entries: {}, workPreferences: {}, syncVersion: null },
      });
    },
  });
  assert.equal(window.document.querySelector("button[data-trace-quick-add='ao3:99812345']"), null);
  await sleep(1_400);
  assert.equal(projectionReads, 3);
  assert.ok(
    window.document.querySelector("button[data-trace-quick-add='ao3:99812345']"),
    "the listing renders once the background answers",
  );

  unanswered = 1;
  const event = new window.Event("pageshow");
  Object.defineProperty(event, "persisted", { value: true });
  window.dispatchEvent(event);
  await sleep(450);
  assert.equal(projectionReads, 5, "one unanswered read on restore, then one retry");
  assert.ok(window.document.querySelector("button[data-trace-quick-add='ao3:99812345']"));
});

test("listing retry limit applies per page visit", async () => {
  let projectionReads = 0;
  const window = await renderOverlayListing({
    sessionMode: "kernel",
    html:
      "<!doctype html><html><body><ol id='works'><li class='work blurb group'><h4 class='heading'><a href='/works/99812345'>Demo Work</a></h4></li></ol></body></html>",
    cache: { entries: {}, workPreferences: {}, syncVersion: null },
    beforeEval(window) {
      const original = window.setTimeout.bind(window);
      window.setTimeout = (callback, ms, ...args) => original(callback, ms >= 250 ? Math.ceil(ms / 50) : ms, ...args);
    },
    sendMessage(message, cb) {
      if (message.type !== "TRACE_ACCOUNT_PROJECTION_GET") {
        if (typeof cb === "function") cb({ ok: true });
        return;
      }
      projectionReads += 1;
      cb(undefined);
    },
  });
  await sleep(400);
  assert.equal(projectionReads, 5, "the first read plus four retries");
  const list = window.document.getElementById("works");
  for (const id of [23456, 34567, 45678]) {
    const item = window.document.createElement("li");
    item.className = "work blurb group";
    item.innerHTML = `<h4 class='heading'><a href='/works/${id}'>Another Work</a></h4>`;
    list.appendChild(item);
    await sleep(250);
  }
  assert.equal(projectionReads, 8, "each inserted work reads once; none earns a new retry budget");
  const restored = new window.Event("pageshow");
  Object.defineProperty(restored, "persisted", { value: true });
  window.dispatchEvent(restored);
  await sleep(400);
  assert.equal(projectionReads, 13, "a back-forward restore is a new visit with a fresh budget");
});

test("listing offers add and hide for unknown works", async () => {
  const window = await renderOverlayListing({
    sessionMode: "kernel",
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99812345'>Demo Work</a></h4></li></ol></body></html>",
    cache: {
      entries: {},
      workPreferences: {},
      syncVersion: "2026-07-20T12:00:00.000Z",
    },
  });

  assert.ok(window.document.querySelector("button[data-trace-quick-add='ao3:99812345']"));
  assert.ok(window.document.querySelector("[data-trace-hidden-action]"));
});

test("library-overlay puts AO3 controls in the action row", async () => {
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li id='work_99812345' class='work blurb group'><div class='header module'><h4 class='heading'><a href='/works/99812345'>Demo Work</a> by <a rel='author' href='/users/a/pseuds/a'>Author</a></h4><ul class='required-tags'></ul><p class='datetime'>12 Oct 2025</p></div><dl class='stats'><dd class='chapters'>23/?</dd></dl><blockquote class='summary'>Summary</blockquote></li></ol></body></html>",
    cache: {
      entries: {
        "ao3:99812345": {
          status: "READING",
          chapters: { current: 17, total: null },
          privateContext: { hasNotes: true, tagCount: 6 },
        },
      },
      syncVersion: "v-placement",
    },
  });

  const row = window.document.querySelector("#work_99812345");
  const header = row.querySelector(".header.module");
  const heading = row.querySelector("h4.heading");
  const date = row.querySelector("p.datetime");
  const stats = row.querySelector("dl.stats");
  const wrap = row.querySelector("[data-trace-library-overlay-wrap]");

  assert.ok(wrap);
  assert.equal(wrap.getAttribute("data-trace-placement"), "ao3-action-row");
  assert.equal(date.firstChild.nodeValue.trim(), "12 Oct 2025");
  assert.equal(wrap.parentElement, row);
  assert.equal(header.nextElementSibling, wrap);
  assert.equal(date.contains(wrap), false);
  assert.notEqual(date.nextElementSibling, wrap);
  assert.ok(precedes(wrap, stats));
  assert.match(wrap.getAttribute("style") || "", /width:\s*100%/i);
  assert.match(wrap.getAttribute("style") || "", /justify-content:\s*flex-start/i);
  assert.match(wrap.getAttribute("style") || "", /clear:\s*both/i);
  assert.equal(heading.querySelector("[data-trace-library-overlay-wrap]"), null);
  assert.equal(heading.nextElementSibling && heading.nextElementSibling.matches("[data-trace-library-overlay-wrap]"), false);
  assert.equal(wrap.querySelector("[data-trace-site-ahead]"), null);
  assert.doesNotMatch(wrap.textContent || "", /\+6|Private note|6 saved/i);
});

test("library-overlay real AO3 fixture keeps the date in place", async () => {
  for (const mobile of [false, true]) {
    const window = await renderOverlayListing({
      html: loadFixture("ao3_listing.html"),
      mobile,
      cache: {
        entries: {
          "ao3:99100013": {
            status: "READING",
            readerStatus: "READING",
            entryId: "00000000-0000-4000-8000-000031847260",
            chapters: { current: 17, total: 90 },
            privateContext: { hasNotes: true, tagCount: 4 },
          },
        },
        syncVersion: mobile ? "v-ao3-mobile-fixture" : "v-ao3-desktop-fixture",
      },
    });

    const row = window.document.querySelector("#work_99100013");
    const heading = row.querySelector("h4.heading");
    const header = row.querySelector(".header.module, .header");
    const date = row.querySelector("p.datetime");
    const tagCloud = row.querySelector("ul.tags");
    const summary = row.querySelector("blockquote.summary");
    const wrap = row.querySelector("[data-trace-library-overlay-wrap]");
    const lens = wrap && wrap.querySelector("[data-trace-library-lens]");

    assert.ok(wrap, mobile ? "expected mobile AO3 fixture overlay" : "expected desktop AO3 fixture overlay");
    assert.ok(header, mobile ? "expected mobile AO3 fixture header target" : "expected desktop AO3 fixture header target");
    assert.equal(date.firstChild.nodeValue.trim(), "30 Oct 2026");
    assert.equal(wrap.getAttribute("data-trace-placement"), "ao3-action-row");
    assert.equal(wrap.parentElement, row);
    assert.equal(header.nextElementSibling, wrap);
    assert.equal(date.contains(wrap), false);
    assert.notEqual(date.nextElementSibling, wrap);
    assert.equal(heading.contains(wrap), false);
    assert.ok(!tagCloud || precedes(wrap, tagCloud), "Trace row should appear before AO3 tag cloud");
    assert.ok(!summary || precedes(wrap, summary), "Trace row should appear before AO3 summary");
    assert.match(wrap.getAttribute("style") || "", /clear:\s*both/i);
    assert.match(wrap.getAttribute("style") || "", /width:\s*100%/i);
    assert.match(wrap.getAttribute("style") || "", /justify-content:\s*flex-start/i);
    assert.doesNotMatch(wrap.getAttribute("style") || "", /justify-content:\s*flex-end/i);
    assert.equal(heading.querySelector("[data-trace-library-overlay-wrap]"), null);
    assert.ok(lens);
    assert.doesNotMatch(lens.getAttribute("style") || "", /inset 2px 0 0/i);
  }
});

test("library-overlay AO3 mobile long title puts lens below header", async () => {
  const window = await renderOverlayListing({
    mobile: true,
    html:
      "<!doctype html><html><body><ol><li id='work_99424242' class='work blurb group'><div class='header module'><h4 class='heading'><a href='/works/99424242'>A Very Long Title That Wraps Across Several Lines on Mobile and Would Otherwise Run Under the Date Lens</a> by <a rel='author' href='/users/long/pseuds/name'>A Very Long Author Name</a></h4><h5 class='fandoms heading'><a class='tag' href='/tags/A%20Very%20Long%20Fandom/works'>A Very Long Fandom Name That Also Wraps On Narrow AO3 Screens</a></h5><ul class='required-tags'><li><a href='/tags/Mature/works'>Mature</a></li></ul><p class='datetime'>04 May 2026</p></div><blockquote class='summary'>Summary</blockquote></li></ol></body></html>",
    cache: {
      entries: {
        "ao3:99424242": {
          status: "READING",
          readerStatus: "READING",
          entryId: "00000000-0000-4000-8000-000000424242",
          chapters: { current: 1, total: 9 },
        },
      },
      syncVersion: "v-ao3-mobile-long-title",
    },
  });

  const row = window.document.querySelector("#work_99424242");
  const header = row.querySelector(".header.module");
  const heading = row.querySelector("h4.heading");
  const fandom = row.querySelector("h5.fandoms");
  const requiredTags = row.querySelector("ul.required-tags");
  const date = row.querySelector("p.datetime");
  const wrap = row.querySelector("[data-trace-library-overlay-wrap]");

  assert.ok(wrap);
  assert.equal(wrap.getAttribute("data-trace-placement"), "ao3-action-row");
  assert.equal(date.firstChild.nodeValue.trim(), "04 May 2026");
  assert.equal(wrap.parentElement, row);
  assert.equal(header.nextElementSibling, wrap);
  assert.notEqual(date.nextElementSibling, wrap);
  assert.equal(date.contains(wrap), false);
  assert.equal(heading.querySelector("[data-trace-library-overlay-wrap]"), null);
  assert.equal(fandom.querySelector("[data-trace-library-overlay-wrap]"), null);
  assert.equal(requiredTags.querySelector("[data-trace-library-overlay-wrap]"), null);
  assert.ok(precedes(requiredTags, wrap), "mobile Trace row should come after required tag icons in header");
  assert.ok(precedes(wrap, row.querySelector("blockquote.summary")), "mobile Trace row should come before summary");
  assert.match(wrap.getAttribute("style") || "", /justify-content:\s*flex-start/i);
  assert.match(wrap.getAttribute("style") || "", /max-width:\s*100%/i);
  assert.match(wrap.getAttribute("style") || "", /clear:\s*both/i);
  assert.doesNotMatch(wrap.getAttribute("style") || "", /justify-content:\s*flex-end/i);
});

test("library-overlay puts FFN controls after metadata", async () => {
  const window = await renderOverlayListing({
    url: "https://www.fanfiction.net/book/Pride-and-Prejudice/",
    html:
      "<!doctype html><html><body><div class='z-list'><a class='stitle' href='/s/99200037/1/The-Middle-Daughter'>The Middle Daughter</a> by <a href='/u/99300003/longbourn_letters'>longbourn_letters</a><div class='z-indent'>Summary<div class='xgray'>Rated: Fiction T - English - Chapters: 52</div></div></div></body></html>",
    cache: {
      entries: {
        "ffn:99200037": {
          status: "READING",
          privateContext: { hasNotes: true, tagCount: 6 },
        },
      },
      syncVersion: "v-ffn-placement",
    },
  });

  const row = window.document.querySelector(".z-list");
  const title = row.querySelector("a.stitle");
  const meta = row.querySelector(".xgray");
  const wrap = row.querySelector("[data-trace-library-overlay-wrap]");

  assert.ok(wrap);
  assert.equal(wrap.getAttribute("data-trace-placement"), "ffn-meta-row");
  assert.equal(meta.nextElementSibling, wrap);
  assert.notEqual(title.nextElementSibling, wrap);
  assert.doesNotMatch(wrap.textContent || "", /\+6|Private note|6 saved/i);
});

test("library-overlay real FFN fixture leaves the title line alone", async () => {
  const window = await renderOverlayListing({
    url: "https://www.fanfiction.net/book/Pride-and-Prejudice/",
    html: loadFixture("ffn_listing.html"),
    cache: {
      entries: {
        "ffn:99200038": {
          status: "READING",
          readerStatus: "READING",
          entryId: "00000000-0000-4000-8000-000108352760",
          chapters: { current: 12, total: 72 },
          privateContext: { hasNotes: true, tagCount: 2 },
        },
      },
      syncVersion: "v-ffn-real-fixture",
    },
  });

  const title = window.document.querySelector("a.stitle[href*='/s/99200038/']");
  const row = title.closest(".z-list");
  const meta = row.querySelector(".z-padtop2.xgray");
  const wrap = row.querySelector("[data-trace-library-overlay-wrap]");
  const lens = wrap && wrap.querySelector("[data-trace-library-lens]");

  assert.ok(wrap);
  assert.equal(wrap.getAttribute("data-trace-placement"), "ffn-meta-row");
  assert.equal(meta.nextElementSibling, wrap);
  assert.notEqual(title.nextElementSibling, wrap);
  assert.ok(lens);
  assert.doesNotMatch(lens.getAttribute("style") || "", /inset 2px 0 0/i);
});

test("library-overlay puts FFN mobile controls below metadata", async () => {
  const window = await renderOverlayListing({
    url: "https://m.fanfiction.net/book/Sherlock-Holmes/",
    html:
      "<!doctype html><html><body><div class='bs brb'><a href='/s/99200022/1/The-Adventure-of-the-Repeated-Tuesday'>The Adventure of the Repeated Tuesday</a> by <a href='/u/99300002/grimpen_mire'>grimpen_mire</a> Summary<div class='gray'>T, English, Mystery, chapters: 31, words: 142k+</div></div></body></html>",
    cache: {
      entries: {
        "ffn:99200022": {
          status: "PLANNING",
          privateContext: { hasNotes: true, tagCount: 6 },
        },
      },
      syncVersion: "v-ffn-mobile-placement",
    },
  });

  const row = window.document.querySelector(".bs.brb");
  const title = row.querySelector("a[href*='/s/']");
  const meta = row.querySelector(".gray");
  const wrap = row.querySelector("[data-trace-library-overlay-wrap]");

  assert.ok(wrap);
  assert.equal(wrap.getAttribute("data-trace-placement"), "ffn-meta-row");
  assert.equal(meta.nextElementSibling, wrap);
  assert.notEqual(title.nextElementSibling, wrap);
  assert.doesNotMatch(wrap.textContent || "", /\+6|Private note|6 saved/i);
});

test("library-overlay real FFN mobile fixture leaves title alone", async () => {
  const window = await renderOverlayListing({
    url: "https://m.fanfiction.net/book/Sherlock-Holmes/",
    html: loadFixture("ffn_listing_mobile.html"),
    mobile: true,
    cache: {
      entries: {
        "ffn:99200022": {
          status: "PLANNING",
          readerStatus: "PLANNING",
          entryId: "00000000-0000-4000-8000-000000721546",
          privateContext: { hasNotes: true, tagCount: 2 },
        },
      },
      syncVersion: "v-ffn-mobile-real-fixture",
    },
  });

  const title = window.document.querySelector("a[href*='/s/99200022/1/']");
  const row = title.closest(".bs.brb");
  const meta = row.querySelector(".gray");
  const wrap = row.querySelector("[data-trace-library-overlay-wrap]");

  assert.ok(wrap);
  assert.equal(wrap.getAttribute("data-trace-placement"), "ffn-meta-row");
  assert.equal(meta.nextElementSibling, wrap);
  assert.notEqual(title.nextElementSibling, wrap);
});

test("library-overlay prefers readerStatus and entryId fields", async () => {
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99812345'>Demo Work</a></h4></li></ol></body></html>",
    cache: {
      entries: {
        "ao3:99812345": {
          status: "READING",
          readerStatus: "PAUSED",
          entryId: "entry-123",
          chapters: { current: 3, total: 17 },
          privateContext: { hasNotes: true, tagCount: 2 },
        },
      },
      syncVersion: "v-new",
    },
  });

  const wrap = window.document.querySelector("[data-trace-library-overlay-wrap]");
  assert.ok(wrap);
  assert.match(wrap.textContent || "", /Paused\s*3\/17/);
  assert.doesNotMatch(wrap.textContent || "", /Reading/);
  assert.doesNotMatch(wrap.textContent || "", /Private note|2 saved|tag/i);
  assert.ok(wrap.querySelector("[aria-hidden='true']"));
  const { surface } = openTraceLens(window);
  assert.match(surface.textContent || "", /Private note/i);
  assert.match(surface.textContent || "", /edit in Trace/i);
  assert.match(surface.textContent || "", /2 private tags/i);
});

test("library-overlay shows saved, caught-up and finished", async () => {
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol>" +
      "<li class='work blurb group'><h4 class='heading'><a href='/works/99812001'>Saved Work</a></h4></li>" +
      "<li class='work blurb group'><h4 class='heading'><a href='/works/99812002'>Caught Up Work</a></h4></li>" +
      "<li class='work blurb group'><h4 class='heading'><a href='/works/99812003'>Finished Work</a></h4></li>" +
      "<li class='work blurb group'><h4 class='heading'><a href='/works/99812004'>Canonical Only Work</a></h4></li>" +
      "</ol></body></html>",
    cache: {
      entries: {
        "ao3:99812001": {
          status: "PLANNING",
          readerStatus: "PLANNING",
          canonicalReaderStatus: "SAVED",
        },
        "ao3:99812002": {
          status: "READING",
          readerStatus: "READING",
          canonicalReaderStatus: "CAUGHT_UP",
          chapters: { current: 8, total: 8 },
        },
        "ao3:99812003": {
          status: "COMPLETED",
          readerStatus: "COMPLETED",
          canonicalReaderStatus: "FINISHED",
          chapters: { current: 12, total: 12 },
        },
        "ao3:99812004": {
          canonicalReaderStatus: "CAUGHT_UP",
          chapters: { current: 4, total: 4 },
        },
      },
      syncVersion: "v-canonical-statuses",
    },
  });

  const labels = Array.from(
    window.document.querySelectorAll("[data-trace-library-lens]"),
    (lens) => lens.textContent || "",
  );
  assert.match(labels[0], /^Saved$/);
  assert.match(labels[1], /Caught up\s*8\/8/i);
  assert.match(labels[2], /Finished\s*12\/12/i);
  assert.match(labels[3], /Caught up\s*4\/4/i);
  assert.doesNotMatch(labels.join(" "), /Planning|CAUGHT_UP|COMPLETED/);
});

test("library-overlay renders note preview and tag annotations", async () => {
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99812346'>Demo Work</a></h4></li></ol></body></html>",
    cache: {
      entries: {
        "ao3:99812346": {
          status: "READING",
          readerStatus: "READING",
          entryId: "entry-456",
          chapters: { current: 5, total: 20 },
          privateContext: {
            hasNotes: true,
            tagCount: 6,
            notePreview: "  actual note from Trace\nfor this work  ",
            tags: ["comfort", "reread", "favorite private tag label that is too long", "longfic", "weekend"],
          },
        },
      },
      syncVersion: "v-private-context",
    },
  });

  const wrap = window.document.querySelector("[data-trace-library-overlay-wrap]");
  assert.ok(wrap);
  assert.doesNotMatch(wrap.textContent || "", /actual note|comfort|reread/i);

  const { surface } = openTraceLens(window);
  assert.match(surface.textContent || "", /actual note from Trace for this work/i);
  assert.doesNotMatch(surface.textContent || "", /Private note saved\s*·\s*edit in Trace/i);
  assert.match(surface.textContent || "", /comfort/i);
  assert.match(surface.textContent || "", /reread/i);
  assert.match(surface.textContent || "", /favorite private tag label/i);
  assert.doesNotMatch(surface.textContent || "", /longfic/i);
  assert.doesNotMatch(surface.textContent || "", /weekend/i);
  assert.match(surface.textContent || "", /\+3/);
  assert.doesNotMatch(surface.textContent || "", /6 private tags/i);
  const privateTags = Array.from(surface.querySelectorAll(".x-utag"));
  assert.equal(privateTags.length, 3);
  assert.equal(surface.querySelector(".x-utag-more")?.textContent, "+3");
  const well = surface.querySelector("[data-trace-record-well]");
  assert.ok(well);
  assert.match(well.textContent || "", /Your record/);
  assert.doesNotMatch(surface.textContent || "", /Private context/);
  assert.doesNotMatch(well.getAttribute("style") || "", /border-left/i);
  for (const tag of privateTags) {
    assert.doesNotMatch(tag.getAttribute("style") || "", /border-bottom:\s*1px dotted/i);
    assert.match(tag.getAttribute("style") || "", /background:\s*transparent/i);
    assert.match(tag.getAttribute("style") || "", /color:\s*var\(--trace-page-ink\)/i);
    assert.doesNotMatch(tag.getAttribute("style") || "", /text-overflow:\s*ellipsis/i);
    assert.equal(tag.firstChild.textContent, "#");
  }
  assert.equal(privateTags[2].getAttribute("title"), "favorite private tag label that is too long");
});

test("library-overlay renders COMPLETED reader status as Finished", async () => {
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99822334'>Finished Work</a></h4></li></ol></body></html>",
    cache: {
      entries: {
        "ao3:99822334": {
          status: "COMPLETED",
          readerStatus: "COMPLETED",
          chapters: { current: 12, total: 12 },
        },
      },
      syncVersion: "v-finished",
    },
  });

  const wrap = window.document.querySelector("[data-trace-library-overlay-wrap]");
  assert.ok(wrap);
  assert.match(wrap.textContent || "", /Finished\s*12\/12/);
  assert.doesNotMatch(wrap.textContent || "", /Completed/);
  const { surface } = openTraceLens(window);
  assert.match(surface.textContent || "", /Finished/);
  assert.doesNotMatch(surface.textContent || "", /Completed/);
});

test("library-overlay renders WIP new-chapter context", async () => {
  const sent = [];
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99833345'>New Chapters Work</a></h4></li></ol></body></html>",
    cache: {
      entries: {
        "ao3:99833345": {
          entryId: "00000000-0000-4000-8000-000000033345",
          status: "READING",
          readerStatus: "READING",
          chapters: { current: 4, total: 8 },
          rating: 2,
          workStatus: "wip",
          catchupState: "BEHIND",
          newChapterCount: 2,
        },
      },
      syncVersion: "v-new-context",
    },
    sendMessage(msg, cb) {
      sent.push(msg);
      if (typeof cb === "function") cb({ ok: true });
    },
  });

  const wrap = window.document.querySelector("[data-trace-library-overlay-wrap]");
  assert.ok(wrap);
  assert.match(wrap.textContent || "", /Reading\s*4\/8/i);
  assert.doesNotMatch(wrap.textContent || "", /\+2 new chapters/i);
  assert.doesNotMatch(wrap.textContent || "", /Finished/i);
  const lens = window.document.querySelector("[data-trace-library-lens]");
  // Partway through (4 of 8), the chapters after the place are unread, not new.
  assert.equal(lens.getAttribute("data-trace-new-chapters"), null);
  assert.equal(lens.querySelector("[data-trace-inline-new-chapters]"), null);
  assert.equal(lens.getAttribute("data-trace-work-status"), "wip");

  const { surface } = openTraceLens(window);
  const workRow = surface.querySelector("[data-trace-action-row='Work status']");
  const position = surface.querySelector("[data-trace-action-position]");
  assert.equal(workRow, null);
  assert.ok(position);
  assert.doesNotMatch(surface.textContent || "", /Work status|Work in progress/i);
  assert.doesNotMatch(position.textContent || "", /new chapters/i);

  const ratingControl = surface.querySelector("[data-trace-rating-control]");
  assert.ok(ratingControl);
  assert.ok(ratingControl.closest("[data-trace-record-well]"));
  const ratingChoices = Array.from(
    ratingControl.querySelectorAll("[data-trace-rating-choice]"),
  );
  for (const button of ratingChoices) {
    assert.match(button.getAttribute("style") || "", /width:\s*44px/i);
    assert.match(button.getAttribute("style") || "", /height:\s*44px/i);
    assert.match(button.getAttribute("style") || "", /color:\s*var\(--trace-page-authored\)/i);
    assert.doesNotMatch(button.getAttribute("style") || "", /--trace-page-warning/i);
  }
  assert.deepEqual(
    ratingChoices.map((button) => button.querySelector("svg").getAttribute("fill")),
    ["currentColor", "currentColor", "none", "none", "none"],
  );
  ratingControl.querySelector("[data-trace-rating-choice='4']").click();
  assert.deepEqual(plainJson(sent.at(-1)), {
    type: "TRACE_PATCH_LIBRARY_ENTRY",
    payload: {
      workKey: "ao3:99833345",
      entryId: "00000000-0000-4000-8000-000000033345",
      patch: { rating: 4 },
    },
  });
  window.__traceSetStorage({
    libraryOverlayCache: {
      entries: {
        "ao3:99833345": {
          entryId: "00000000-0000-4000-8000-000000033345",
          status: "READING",
          readerStatus: "READING",
          chapters: { current: 4, total: 8 },
          rating: 4,
          workStatus: "wip",
          catchupState: "BEHIND",
          newChapterCount: 2,
        },
      },
      syncVersion: "v-new-context-rating-saved",
    },
  });
  await sleep(100);
  const refreshedSurface = window.document.querySelector("[data-trace-action-surface]");
  assert.ok(refreshedSurface, "rating storage refresh should keep the action surface open");
  assert.deepEqual(
    Array.from(refreshedSurface.querySelectorAll("[data-trace-rating-choice] svg"))
      .map((star) => star.getAttribute("fill")),
    ["currentColor", "currentColor", "currentColor", "currentColor", "none"],
  );

  const catchup = refreshedSurface.querySelector("[data-trace-catchup-action]");
  assert.ok(catchup);
  assert.match(catchup.textContent || "", /Set progress to chapter 6/i);
  catchup.querySelector("button").click();
  assert.deepEqual(plainJson(sent.at(-1)), {
    type: "TRACE_PATCH_LIBRARY_ENTRY",
    payload: {
      workKey: "ao3:99833345",
      entryId: "00000000-0000-4000-8000-000000033345",
      patch: {
        status: "CAUGHT_UP",
        progress: { unit: "CHAPTER", value: 6, total: 8 },
      },
    },
  });
  const caughtUpSurface = window.document.querySelector("[data-trace-action-surface]");
  assert.ok(caughtUpSurface);
  assert.equal(caughtUpSurface.querySelector("[data-trace-catchup-action]"), null);
  assert.equal(
    caughtUpSurface.querySelector("[data-trace-status-selected='1']")
      .getAttribute("data-trace-status-choice"),
    "CAUGHT_UP",
  );
});

async function markReadListing(entry, row, options = {}) {
  const ffn = options.ffn === true;
  const workKey = ffn ? "ffn:99812347" : "ao3:99812347";
  const entryId = "00000000-0000-4000-8000-000000012347";
  const messages = [];
  const projection = {
    entries: { [workKey]: { status: "READING", readerStatus: "READING", canonicalReaderStatus: "READING", entryId, catchupState: "BEHIND", ...entry } },
    workPreferences: {},
    syncVersion: "2026-12-24T09:00:00.000Z",
    capacity: null,
    ...(options.askWhenRead ? { askWhenRead: { [workKey]: Date.now() + 60_000 } } : {}),
  };
  const window = await renderOverlayListing({
    ...(ffn ? { url: "https://www.fanfiction.net/book/Pride-and-Prejudice/" } : {}),
    html: ffn
      ? `<!doctype html><html><body><div class='z-list'><a class='stitle' href='/s/99812347/1/Persuasions'>Persuasions</a><div class='z-indent z-padtop'>Summary<div class='z-padtop2 xgray'>${row}</div></div></div></body></html>`
      : `<!doctype html><html><body><ol><li class='work blurb group' id='work_99812347'><h4 class='heading'><a href='/works/99812347'>Persuasions</a></h4><ul class='required-tags'><li><span class='iswip'><span class='text'>${row.complete ? "Complete Work" : "Work in Progress"}</span></span></li></ul><dl class='stats'><dt class='chapters'>Chapters:</dt><dd class='chapters'>${row.chapters}</dd></dl></li></ol></body></html>`,
    sessionMode: "kernel",
    sendMessage(msg, cb) {
      messages.push(msg);
      if (typeof cb !== "function") return;
      if (msg.type === "TRACE_ACCOUNT_PROJECTION_GET") {
        cb({ ok: true, snapshot: { state: "connected", reason: "none", canExecuteAuthenticated: true }, projection });
        return;
      }
      cb(options.reply || { ok: true });
    },
  });
  const wrap = () => window.document.querySelector("[data-trace-library-overlay-wrap]").textContent;
  return { window, messages, entryId, workKey, wrap, surface: () => window.document.querySelector("[data-trace-action-surface]") };
}

test("Mark read finishes a complete story and catches up on one still going", async () => {
  const at = (current, total, count, workStatus, workStatusProvenance = "source") =>
    ({ chapters: { current, total }, newChapterCount: count, workStatus, workStatusProvenance });
  const done = { chapters: "80/80", complete: true };
  for (const [name, entry, row, status, options] of [
    ["Trace knows it's complete", at(12, 80, 68, "complete"), done, "FINISHED"],
    ["AO3's row says so before Trace does", at(12, 80, 68, "wip"), done, "FINISHED"],
    ["Trace can't say, AO3's row can", at(12, 80, 68, "unknown", "unknown"), done, "FINISHED"],
    ["the reader said it isn't complete", at(12, 80, 68, "wip", "override"), done, "CAUGHT_UP"],
    ["still going", at(12, 90, 68, "wip"), { chapters: "80/90", complete: false }, "CAUGHT_UP"],
    ["the row has a chapter past the one marked", at(12, 79, 67, "complete"), done, "CAUGHT_UP"],
    ["FanFiction.net's row says Complete", at(12, 80, 68, "wip"), "Rated: T - English - Chapters: 80 - Words: 90,000 - Jane B. - Complete", "FINISHED", { ffn: true }],
    ["FanFiction.net's row doesn't", at(12, 80, 68, "wip"), "Rated: T - English - Chapters: 80 - Words: 90,000 - Jane B.", "CAUGHT_UP", { ffn: true }],
    ["a phone row says complete, before Trace's reading time", at(12, 80, 68, "wip"), "T, English, Drama, chapters: 80, words: 90k+, Jane B., complete<span data-trace-pace-estimate> · ≈ 6 h</span>", "FINISHED", { ffn: true }],
    ["a character isn't a complete story", at(12, 80, 68, "wip"), "Rated: T - English - Chapters: 80 - Words: 90,000 - Complete Stranger", "CAUGHT_UP", { ffn: true }],
    ["a phone row, with Trace's reading time last", at(12, 80, 68, "wip"), "T, English, chapters: 80, words: 90k+, complete<span data-trace-pace-estimate='1'> · ≈ 6 h for you</span>", "FINISHED", { ffn: true }],
  ]) {
    const h = await markReadListing(entry, row, options);
    openTraceLens(h.window);
    h.surface().querySelector("[data-trace-catchup-action] button").click();
    const target = 12 + entry.newChapterCount;
    assert.deepEqual(plainJson(h.messages.at(-1)), {
      type: "TRACE_PATCH_LIBRARY_ENTRY",
      payload: {
        workKey: h.workKey,
        entryId: h.entryId,
        patch: { status, progress: { unit: "CHAPTER", value: target, total: entry.chapters.total } },
      },
    }, name);
    assert.equal(h.surface().querySelector("[data-trace-status-selected='1']").getAttribute("data-trace-status-choice"), status, name);
    assert.match(h.wrap(), status === "FINISHED" ? /Finished\s*80\/80/ : /Caught up/, name);
    h.window.close();
  }
});

test("Mark read asks when a story just added was read before finishing it", async () => {
  const h = await markReadListing(
    { chapters: { current: 5, total: 80 }, newChapterCount: 75, workStatus: "complete" },
    { chapters: "80/80", complete: true },
    { askWhenRead: true },
  );
  openTraceLens(h.window);
  h.surface().querySelector("[data-trace-catchup-action] button").click();
  assert.ok(h.surface().querySelector("[data-trace-status-question='FINISHED']"));
  assert.equal(h.messages.some((message) => message.type === "TRACE_PATCH_LIBRARY_ENTRY"), false);
  h.surface().querySelector("[data-trace-status-answer='before']").click();
  const sent = plainJson(h.messages.at(-1));
  assert.equal(sent.type, "TRACE_SET_READER_STATUS");
  assert.equal(sent.payload.status, "FINISHED");
  assert.ok(sent.payload.readEarlier.beforeYear);
});

test("Finished shows the last chapter once Trace has saved it, with nothing left to mark read", async () => {
  const entryId = "00000000-0000-4000-8000-000000012347";
  const start = { chapters: { current: 12, total: 80 }, newChapterCount: 68, workStatus: "complete" };
  const saved = { status: "COMPLETED", readerStatus: "COMPLETED", canonicalReaderStatus: "FINISHED", entryId, chapters: { current: 80, total: 80 }, workStatus: "complete", catchupState: "UP", newChapterCount: 0 };
  const reply = { ok: true, command: { kind: "confirmed", commandKind: "entry_patch", workKey: "ao3:99812347", entryId, entry: saved } };
  const h = await markReadListing(start, { chapters: "80/80", complete: true }, { reply });
  openTraceLens(h.window);
  h.surface().querySelector("[data-trace-status-choice='FINISHED']").click();
  assert.match(h.wrap(), /Finished\s*80\/80/);
  assert.doesNotMatch(h.wrap(), /new/);
  assert.equal(h.surface().querySelector("[data-trace-action-position] .top").textContent, "Chapter 80 of 80");
  assert.equal(h.surface().querySelector("[data-trace-catchup-action]"), null);

  // Another story's entry changes nothing here.
  const other = await markReadListing(start, { chapters: "80/80", complete: true },
    { reply: { ok: true, command: { ...reply.command, entry: { ...saved, entryId: "00000000-0000-4000-8000-000000000999" } } } });
  openTraceLens(other.window);
  other.surface().querySelector("[data-trace-status-choice='FINISHED']").click();
  assert.match(other.wrap(), /Finished\s*12\/80/);
});

test("library-overlay falls back when work fields are missing", async () => {
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99844456'>Legacy Work</a></h4></li></ol></body></html>",
    cache: {
      entries: {
        "ao3:99844456": {
          status: "READING",
          readerStatus: "READING",
          chapters: { current: 2, total: 9 },
        },
      },
      syncVersion: "v-legacy-fallback",
    },
  });

  const wrap = window.document.querySelector("[data-trace-library-overlay-wrap]");
  assert.ok(wrap);
  assert.match(wrap.textContent || "", /Reading\s*2\/9/);
  assert.doesNotMatch(wrap.textContent || "", /new chapters|Work in progress/i);
  const { surface } = openTraceLens(window);
  assert.equal(surface.querySelector("[data-trace-action-row='Work status']"), null);
  assert.equal(surface.querySelector("[data-trace-action-row='Catch-up']"), null);
});

test("library-overlay Open in Trace uses the app on iPhone", async () => {
  const entryId = "00000000-0000-4000-8000-000000012345";
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99812345'>Editable Work</a></h4></li></ol></body></html>",
    cache: {
      entries: {
        "ao3:99812345": {
          status: "READING",
          readerStatus: "READING",
          entryId,
          chapters: { current: 3, total: 17 },
        },
      },
      syncVersion: "v-entryid-app-link",
    },
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
  });

  const openInTrace = openTraceLens(window).surface.querySelector("a");
  assert.equal(openInTrace.getAttribute("href"), `traceauth://open?destination=story&entryId=${entryId}`);
  assert.equal(openInTrace.getAttribute("target"), null);
});

test("library-overlay status editing needs an entryId", async () => {
  const entryId = "00000000-0000-4000-8000-000000012345";
  const messages = [];
  const withEntryId = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99812345'>Editable Work</a></h4></li></ol></body></html>",
    cache: {
      entries: {
        "ao3:99812345": {
          status: "READING",
          readerStatus: "READING",
          entryId,
          chapters: { current: 3, total: 17 },
        },
      },
      syncVersion: "v-entryid-status",
    },
    sendMessage(msg, cb) {
      messages.push(msg);
      if (typeof cb === "function") cb({ ok: true, entryId, status: msg.payload.status });
    },
  });

  const surface = openTraceLens(withEntryId).surface;
  assert.match(surface.getAttribute("style") || "", /position:\s*absolute/i);
  assert.match(surface.getAttribute("style") || "", /max-height:\s*\d+px/i);
  const header = surface.querySelector("[data-trace-management-header]");
  assert.ok(header);
  assert.match(header.textContent || "", /AO3/);
  assert.doesNotMatch(header.textContent || "", /Trace\s*·/i);
  const openInTrace = surface.querySelector("a");
  assert.equal(
    openInTrace.getAttribute("href"),
    "https://tracefiction.com/?panel=details&entryId=00000000-0000-4000-8000-000000012345",
  );
  let preventedBeforeBrowserFallback = null;
  openInTrace.addEventListener("click", (event) => {
    preventedBeforeBrowserFallback = event.defaultPrevented;
    event.preventDefault();
  });
  openInTrace.dispatchEvent(
    new withEntryId.MouseEvent("click", { bubbles: true, cancelable: true }),
  );
  assert.equal(
    preventedBeforeBrowserFallback,
    false,
    "the anchor must retain normal browser navigation if runtime messaging stalls",
  );
  const choices = surface.querySelector("[data-trace-status-choices]");
  assert.ok(choices);
  const selected = choices.querySelector("[data-trace-status-selected='1']");
  assert.ok(selected);
  assert.equal(selected.getAttribute("data-trace-status-choice"), "READING");
  assert.equal(selected.getAttribute("role"), "radio");
  assert.equal(selected.getAttribute("aria-checked"), "true");
  const position = surface.querySelector("[data-trace-action-position]");
  assert.ok(position);
  assert.match(position.textContent || "", /Chapter\s*3\s*of\s*17/);
  assert.doesNotMatch(position.textContent || "", /Reading\s*·\s*3\/17/i);
  assert.deepEqual(
    Array.from(choices.querySelectorAll("[data-trace-status-choice]")).map((button) => button.textContent),
    ["Saved", "Reading", "Caught up", "Paused", "Finished", "Dropped"],
  );
  const finished = choices.querySelector("[data-trace-status-choice='FINISHED']");
  assert.ok(finished);
  finished.click();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), {
    type: "TRACE_SET_READER_STATUS",
    payload: { workKey: "ao3:99812345", entryId, status: "FINISHED" },
  });
  assert.ok(withEntryId.document.querySelector("[data-trace-action-surface]"));
  assert.match(withEntryId.document.querySelector("[data-trace-library-overlay-wrap]").textContent || "", /Finished/i);

  const withoutEntryId = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99854321'>Readonly Work</a></h4></li></ol></body></html>",
    cache: {
      entries: {
        "ao3:99854321": {
          status: "READING",
          readerStatus: "READING",
          chapters: { current: 2, total: 9 },
        },
      },
      syncVersion: "v-no-entryid-status",
    },
  });

  const readonlySurface = openTraceLens(withoutEntryId).surface;
  assert.equal(readonlySurface.querySelector("[data-trace-status-choices]"), null);
  assert.equal(readonlySurface.querySelector("a").getAttribute("href"), "https://tracefiction.com/");
});

test("library-overlay mobile sheet drags down to close", async () => {
  const window = await renderOverlayListing({
    mobile: true,
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99877889'>Mobile Sheet Work</a></h4></li></ol></body></html>",
    cache: {
      entries: {
        "ao3:99877889": {
          status: "READING",
          readerStatus: "READING",
          entryId: "entry-mobile-sheet",
          chapters: { current: 4, total: 12 },
        },
      },
      syncVersion: "v-mobile-sheet-drag",
    },
  });

  const { surface } = openTraceLens(window);
  assert.equal(window.document.body.style.overflow, "hidden");
  const grabber = surface.querySelector("[data-trace-bottom-sheet-grabber]");
  assert.ok(grabber, "expected mobile action surface grabber");
  assert.match(grabber.getAttribute("style") || "", /height:\s*28px/i);
  assert.match(grabber.getAttribute("style") || "", /cursor:\s*grab/i);
  grabber.dispatchEvent(new window.MouseEvent("pointerdown", { bubbles: true, clientY: 100 }));
  grabber.dispatchEvent(new window.MouseEvent("pointermove", { bubbles: true, clientY: 170 }));
  grabber.dispatchEvent(new window.MouseEvent("pointerup", { bubbles: true, clientY: 170 }));
  assert.equal(window.document.querySelector("[data-trace-action-surface]"), null);
  assert.equal(window.document.body.style.overflow, "");
});

test("library-overlay bottom sheet respects reduced motion", async () => {
  const window = await renderOverlayListing({
    mobile: true,
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99877893'>Reduced Motion Work</a></h4></li></ol></body></html>",
    cache: {
      entries: {
        "ao3:99877893": {
          status: "READING",
          readerStatus: "READING",
          entryId: "entry-reduced-motion-sheet",
        },
      },
      syncVersion: "v-reduced-motion-sheet",
    },
  });
  const originalMatchMedia = window.matchMedia;
  window.matchMedia = (query) =>
    String(query).includes("prefers-reduced-motion")
      ? { matches: true }
      : originalMatchMedia(query);

  const { surface } = openTraceLens(window);
  const grabber = surface.querySelector("[data-trace-bottom-sheet-grabber]");
  grabber.dispatchEvent(new window.MouseEvent("pointerdown", { bubbles: true, clientY: 100 }));
  grabber.dispatchEvent(new window.MouseEvent("pointermove", { bubbles: true, clientY: 120 }));
  grabber.dispatchEvent(new window.MouseEvent("pointerup", { bubbles: true, clientY: 120 }));
  assert.equal(surface.style.transition, "");
  assert.equal(surface.style.transform, "");
});

test("library-overlay bottom sheet traps and restores focus", async () => {
  const window = await renderOverlayListing({
    mobile: true,
    html:
      "<!doctype html><html><body style='position:relative'><a id='before' href='#before'>Before</a><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99877890'>Accessible Work</a></h4></li></ol></body></html>",
    cache: {
      entries: {
        "ao3:99877890": {
          status: "READING",
          readerStatus: "READING",
          entryId: "entry-accessible-sheet",
          chapters: { current: 4, total: 12 },
        },
      },
      syncVersion: "v-accessible-sheet",
    },
  });
  Object.defineProperty(window, "scrollX", { value: 12, configurable: true });
  Object.defineProperty(window, "scrollY", { value: 420, configurable: true });
  const restoredScroll = [];
  window.scrollTo = (x, y) => restoredScroll.push([x, y]);

  const lens = window.document.querySelector("[data-trace-library-lens]");
  lens.focus();
  const { surface } = openTraceLens(window);
  await sleep(20);

  assert.equal(lens.getAttribute("aria-haspopup"), "dialog");
  assert.equal(lens.getAttribute("aria-controls"), surface.id);
  assert.equal(lens.getAttribute("aria-expanded"), "true");
  assert.equal(surface.getAttribute("role"), "dialog");
  assert.equal(surface.getAttribute("aria-modal"), "true");
  const title = window.document.getElementById(surface.getAttribute("aria-labelledby"));
  const description = window.document.getElementById(surface.getAttribute("aria-describedby"));
  assert.ok(title);
  assert.match(title.textContent || "", /Accessible Work/i);
  assert.ok(description);
  assert.match(description.textContent || "", /reading status or hide this story/i);
  assert.equal(window.document.body.hasAttribute("inert"), true);
  assert.equal(window.document.body.style.position, "fixed");
  assert.equal(window.document.body.style.top, "-420px");

  const focusables = Array.from(surface.querySelectorAll("button:not([disabled]), a[href]"));
  assert.ok(focusables.length > 2);
  // Focus lands on the sheet's title, not the selected chip (P33).
  assert.equal(window.document.activeElement.id, "trace-listing-sheet-title");
  const firstRating = surface.querySelector("[data-trace-rating-choice='1']");
  assert.equal(firstRating.getAttribute("aria-label"), "Set rating to 1 out of 5");
  assert.equal(firstRating.getAttribute("aria-pressed"), "false");
  focusables.at(-1).focus();
  surface.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
  assert.equal(window.document.activeElement, focusables[0]);
  focusables[0].focus();
  surface.dispatchEvent(
    new window.KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true }),
  );
  assert.equal(window.document.activeElement, focusables.at(-1));

  Object.defineProperty(window, "scrollY", { value: 0, configurable: true });
  window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  assert.equal(window.document.querySelector("[data-trace-action-surface]"), null);
  assert.equal(window.document.body.hasAttribute("inert"), false);
  assert.equal(window.document.body.style.position, "relative");
  assert.equal(window.document.body.style.top, "");
  assert.deepEqual(restoredScroll, [[12, 420]]);
  assert.equal(window.document.activeElement, lens);
  assert.equal(lens.getAttribute("aria-expanded"), "false");

  openTraceLens(window);
  await sleep(20);
  const outsideClick = new window.MouseEvent("click", { bubbles: true, cancelable: true });
  const outsideDispatched = window.document.body.dispatchEvent(outsideClick);
  assert.equal(outsideDispatched, false);
  assert.equal(outsideClick.defaultPrevented, true);
  assert.equal(window.document.querySelector("[data-trace-action-surface]"), null);
});

async function listSheetForFocus(sendMessage) {
  return renderOverlayListing({
    mobile: true,
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99877896'>Focus Work</a></h4></li></ol></body></html>",
    cache: {
      entries: {
        "ao3:99877896": {
          status: "READING",
          readerStatus: "READING",
          entryId: "entry-list-focus",
          chapters: { current: 4, total: 12 },
        },
      },
      syncVersion: "v-list-focus",
    },
    sendMessage,
  });
}

test("P33: the list sheet opens on its title, without a focus ring", async () => {
  const window = await listSheetForFocus();
  const { surface } = openTraceLens(window);
  await sleep(20);
  const doc = window.document;
  assert.equal(doc.activeElement.id, "trace-listing-sheet-title");
  assert.equal(doc.activeElement.getAttribute("tabindex"), "-1");
  // The header carries the Trace mark, above the title (P26).
  const mark = surface.querySelector("[data-trace-management-header] [data-trace-mark]");
  assert.equal(mark?.textContent, "Trace");
  assert.equal(mark.nextElementSibling.id, "trace-listing-sheet-title");
  assert.ok(surface.querySelector("[data-trace-status-selected='1']"), "the selected chip is still shown");
  assert.notEqual(doc.activeElement.getAttribute("data-trace-status-selected"), "1");
  const styles = Array.from(doc.querySelectorAll("style")).map((style) => style.textContent).join("");
  assert.match(styles, /#trace-listing-sheet-title:focus-visible\{outline:none!important\}/);
  assert.match(styles, /\[data-trace-action-surface\] :focus-visible\{outline:3px solid var\(--trace-page-teal\)/,
    "keyboard rings stay");

  // Shift-Tab from the title wraps to the last control.
  const focusables = Array.from(surface.querySelectorAll("button:not([disabled]), a[href]"));
  surface.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true }));
  assert.equal(doc.activeElement, focusables.at(-1));
});

for (const answer of ["at once", "after a moment"]) {
  test(`P33: after a list sheet status is chosen from the keyboard, focus stays on the chosen chip (save answers ${answer})`, async () => {
    const window = await listSheetForFocus((message, callback) => {
      if (message.type !== "TRACE_SET_READER_STATUS") return;
      const reply = () => callback({ ok: true, entryId: "entry-list-focus", status: message.payload.status });
      if (answer === "at once") reply();
      else setTimeout(reply, 30);
    });
    openTraceLens(window);
    await sleep(20);
    const doc = window.document;
    const chip = doc.querySelector("[data-trace-action-surface] [data-trace-status-choice='PAUSED']");
    chip.focus();
    chip.click();
    await sleep(80);
    const active = doc.activeElement;
    assert.ok(active.hasAttribute("data-trace-status-choice"), "focus is on a status chip, not the title");
    assert.equal(active.getAttribute("data-trace-status-choice"), "PAUSED");
    assert.equal(active.getAttribute("data-trace-status-selected"), "1");
  });
}

test("library-overlay popover closes when its lens scrolls away", async () => {
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><a id='before' href='#before'>Before</a><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99877895'>Scrolling Work</a></h4></li></ol></body></html>",
    cache: {
      entries: {
        "ao3:99877895": {
          status: "READING",
          readerStatus: "READING",
          entryId: "entry-scrolling-popover",
          chapters: { current: 4, total: 12 },
        },
      },
      syncVersion: "v-scrolling-popover",
    },
  });
  Object.defineProperty(window, "innerWidth", { value: 1000, configurable: true });
  Object.defineProperty(window, "innerHeight", { value: 700, configurable: true });
  Object.defineProperty(window, "scrollY", { value: 900, configurable: true });
  let lensTop = 100;
  const lens = window.document.querySelector("[data-trace-library-lens]");
  lens.getBoundingClientRect = () => ({
    top: lensTop, bottom: lensTop + 30, left: 40, right: 120, width: 80, height: 30,
  });
  lens.focus();
  const { surface } = openTraceLens(window);
  await sleep(20);

  assert.equal(surface.getAttribute("data-trace-action-surface-placement"), "popover");
  assert.equal(surface.getAttribute("aria-modal"), "false");
  assert.match(surface.getAttribute("style") || "", /position:\s*absolute/i);
  assert.equal(surface.style.top, "1038px", "placed in document coordinates below the lens");
  assert.equal(window.document.body.hasAttribute("inert"), false);
  assert.equal(window.document.body.style.overflow, "");
  assert.equal(window.document.documentElement.style.overflow, "");
  assert.ok(surface.contains(window.document.activeElement), "focus moves into the popover");

  lensTop = -20;
  window.dispatchEvent(new window.Event("scroll"));
  assert.ok(window.document.querySelector("[data-trace-action-surface]"));

  lensTop = -40;
  window.dispatchEvent(new window.Event("scroll"));
  assert.equal(window.document.querySelector("[data-trace-action-surface]"), null);
  assert.equal(lens.getAttribute("aria-expanded"), "false");
  assert.equal(window.document.activeElement, lens);

  lensTop = 100;
  openTraceLens(window);
  await sleep(20);
  window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  assert.equal(window.document.querySelector("[data-trace-action-surface]"), null);
});

test("library-overlay popover opens on the visible side", async () => {
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99877891'>Viewport Edge Work</a></h4></li></ol></body></html>",
    cache: {
      entries: {
        "ao3:99877891": {
          status: "READING",
          readerStatus: "READING",
          entryId: "entry-viewport-sheet",
          chapters: { current: 4, total: 12 },
        },
      },
      syncVersion: "v-viewport-sheet",
    },
  });
  Object.defineProperty(window, "innerWidth", { value: 800, configurable: true });
  Object.defineProperty(window, "innerHeight", { value: 640, configurable: true });
  const lens = window.document.querySelector("[data-trace-library-lens]");
  lens.getBoundingClientRect = () => ({
    top: 590,
    right: 790,
    bottom: 620,
    left: 710,
    width: 80,
    height: 30,
  });
  const originalRect = window.HTMLElement.prototype.getBoundingClientRect;
  window.HTMLElement.prototype.getBoundingClientRect = function () {
    if (this.hasAttribute && this.hasAttribute("data-trace-action-surface")) {
      return { top: 0, right: 376, bottom: 420, left: 0, width: 376, height: 420 };
    }
    return originalRect.call(this);
  };

  const { surface } = openTraceLens(window);
  assert.equal(surface.getAttribute("data-trace-popover-side"), "above");
  assert.equal(surface.style.top, "162px");
  assert.equal(surface.style.left, "416px");
  assert.equal(surface.style.maxHeight, "624px");
});

test("library-overlay announces a pending change's result", async () => {
  let pendingCallback = null;
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99877892'>Pending Work</a></h4></li></ol></body></html>",
    cache: {
      entries: {
        "ao3:99877892": {
          status: "READING",
          readerStatus: "READING",
          entryId: "entry-pending-sheet",
          chapters: { current: 4, total: 12 },
        },
      },
      syncVersion: "v-pending-sheet",
    },
    sendMessage(_msg, cb) {
      pendingCallback = cb;
    },
  });

  const { surface } = openTraceLens(window);
  surface.querySelector("[data-trace-status-choice='FINISHED']").click();
  await sleep(20);
  const pendingSurface = window.document.querySelector("[data-trace-action-surface]");
  assert.ok(pendingSurface);
  assert.equal(pendingSurface.getAttribute("data-trace-modal-pending"), "1");
  assert.equal(pendingSurface.getAttribute("aria-busy"), "true");
  const live = window.document.querySelector("[data-trace-listing-live-region]");
  assert.ok(live);
  assert.match(live.textContent || "", /Saving reading status as Finished/i);

  window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  assert.ok(window.document.querySelector("[data-trace-action-surface]"));
  await sleep(20);
  assert.match(live.textContent || "", /still in progress/i);

  window.__traceSetStorage({
    libraryOverlayCache: {
      entries: {
        "ao3:99877892": {
          status: "READING",
          readerStatus: "READING",
          entryId: "entry-pending-sheet",
          chapters: { current: 4, total: 12 },
        },
      },
      syncVersion: "v-pending-sheet-refresh",
    },
  });
  await sleep(100);
  const refreshedPendingSurface = window.document.querySelector("[data-trace-action-surface]");
  assert.ok(refreshedPendingSurface);
  assert.equal(refreshedPendingSurface.getAttribute("data-trace-modal-pending"), "1");
  assert.equal(window.document.body.hasAttribute("inert"), false, "the desktop popover never locks the page");

  pendingCallback({ ok: true, status: "FINISHED" });
  await sleep(30);
  assert.match(live.textContent || "", /Reading status saved as Finished/i);
  assert.notEqual(
    window.document.querySelector("[data-trace-action-surface]").getAttribute("data-trace-modal-pending"),
    "1",
  );
  assert.equal(
    window.document.querySelector("[data-trace-action-surface]").hasAttribute("aria-busy"),
    false,
  );
});

test("library-overlay blocks a second change while saving", async () => {
  let ratingCallback = null;
  let statusRequests = 0;
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99877894'>Single Save Work</a></h4></li></ol></body></html>",
    cache: {
      entries: {
        "ao3:99877894": {
          status: "READING",
          readerStatus: "READING",
          entryId: "entry-single-save-sheet",
          chapters: { current: 4, total: 12 },
        },
      },
      syncVersion: "v-single-save-sheet",
    },
    sendMessage(message, callback) {
      if (message.type === "TRACE_PATCH_LIBRARY_ENTRY") {
        ratingCallback = callback;
        return;
      }
      if (message.type === "TRACE_SET_READER_STATUS") {
        statusRequests += 1;
      }
    },
  });

  const { surface } = openTraceLens(window);
  surface.querySelector("[data-trace-rating-choice='4']").click();
  surface.querySelector("[data-trace-status-choice='FINISHED']").click();
  await sleep(20);

  assert.equal(typeof ratingCallback, "function");
  assert.equal(statusRequests, 0);
  assert.equal(surface.getAttribute("aria-busy"), "true");
  assert.match(
    window.document.querySelector("[data-trace-listing-live-region]").textContent || "",
    /still in progress/i,
  );

  ratingCallback({ ok: true });
  await sleep(20);
  assert.equal(surface.hasAttribute("aria-busy"), false);
});

test("library-overlay lens click toggles or switches surface", async () => {
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99810001'>First Work</a></h4></li><li class='work blurb group'><h4 class='heading'><a href='/works/99810002'>Second Work</a></h4></li></ol></body></html>",
    cache: {
      entries: {
        "ao3:99810001": { status: "READING", readerStatus: "READING", chapters: { current: 1, total: 2 } },
        "ao3:99810002": { status: "PAUSED", readerStatus: "PAUSED", chapters: { current: 2, total: 5 } },
      },
      syncVersion: "v-toggle-surfaces",
    },
  });

  const lenses = window.document.querySelectorAll("[data-trace-library-lens]");
  assert.equal(lenses.length, 2);
  Object.defineProperty(window, "scrollY", { value: 280, configurable: true });
  const restoredScroll = [];
  window.scrollTo = (x, y) => restoredScroll.push([x, y]);

  lenses[0].click();
  let surface = window.document.querySelector("[data-trace-action-surface]");
  assert.ok(surface);
  assert.equal(surface.getAttribute("data-trace-action-surface-key"), "ao3:99810001");
  assert.equal(lenses[0].getAttribute("aria-expanded"), "true");

  lenses[0].click();
  assert.equal(window.document.querySelector("[data-trace-action-surface]"), null);
  assert.equal(lenses[0].getAttribute("aria-expanded"), "false");

  restoredScroll.length = 0;
  lenses[0].click();
  surface = window.document.querySelector("[data-trace-action-surface]");
  assert.ok(surface);
  assert.equal(surface.getAttribute("data-trace-action-surface-key"), "ao3:99810001");

  lenses[1].click();
  surface = window.document.querySelector("[data-trace-action-surface]");
  assert.ok(surface);
  assert.equal(surface.getAttribute("data-trace-action-surface-key"), "ao3:99810002");
  assert.match(surface.textContent || "", /Paused/i);
  assert.equal(lenses[0].getAttribute("aria-expanded"), "false");
  assert.equal(lenses[1].getAttribute("aria-expanded"), "true");
  assert.equal(window.document.body.style.position, "", "the desktop popover never locks page scrolling");
  assert.equal(window.document.body.style.top, "");
  assert.deepEqual(restoredScroll, []);
});

test("library-overlay status pick stays open and shows saving", async () => {
  const entryId = "00000000-0000-4000-8000-000000012347";
  let pendingCallback = null;
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99812347'>Saving Work</a></h4></li></ol></body></html>",
    cache: {
      entries: {
        "ao3:99812347": {
          status: "PLANNING",
          readerStatus: "PLANNING",
          entryId,
          chapters: { current: 0, total: 12 },
        },
      },
      syncVersion: "v-saving-status",
    },
    sendMessage(_msg, cb) {
      pendingCallback = cb;
    },
  });

  const { surface } = openTraceLens(window);
  surface.querySelector("[data-trace-status-choice='READING']").click();

  assert.ok(window.document.querySelector("[data-trace-action-surface]"));
  let lens = window.document.querySelector("[data-trace-library-lens]");
  assert.ok(lens);
  assert.equal(lens.getAttribute("data-trace-status-saving"), "1");
  assert.match(lens.textContent || "", /Saving/i);

  pendingCallback({ ok: true, entryId, status: "READING" });
  await sleep(20);
  lens = window.document.querySelector("[data-trace-library-lens]");
  assert.equal(lens.getAttribute("data-trace-status-saving"), null);
  assert.match(lens.textContent || "", /Reading\s*1\/12/i);
  assert.doesNotMatch(lens.textContent || "", /0\/12/);
  const updatedSurface = window.document.querySelector("[data-trace-action-surface]");
  assert.ok(updatedSurface);
  assert.match(updatedSurface.textContent || "", /Reading/i);
});

test("library-overlay status failure restores and shows error", async () => {
  const entryId = "00000000-0000-4000-8000-000000012348";
  let pendingCallback = null;
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99812348'>Failure Work</a></h4></li></ol></body></html>",
    cache: {
      entries: {
        "ao3:99812348": {
          status: "PAUSED",
          readerStatus: "PAUSED",
          entryId,
          chapters: { current: 3, total: 12 },
        },
      },
      syncVersion: "v-failure-status",
    },
    sendMessage(_msg, cb) {
      pendingCallback = cb;
    },
  });

  const { surface } = openTraceLens(window);
  surface.querySelector("[data-trace-status-choice='FINISHED']").click();
  assert.ok(window.document.querySelector("[data-trace-action-surface]"));
  assert.match(window.document.querySelector("[data-trace-library-lens]").textContent || "", /Saving/i);

  pendingCallback({ ok: false, error: "rate_limited" });
  await sleep(20);
  const lens = window.document.querySelector("[data-trace-library-lens]");
  assert.equal(lens.getAttribute("data-trace-status-error"), "1");
  assert.match(lens.textContent || "", /Update failed/i);
  const retrySurface = window.document.querySelector("[data-trace-action-surface]");
  assert.ok(retrySurface);
  assert.match(retrySurface.textContent || "", /Paused/i);
  const retryPosition = retrySurface.querySelector("[data-trace-action-position]");
  assert.ok(retryPosition);
  assert.match(retryPosition.textContent || "", /Chapter\s*3\s*of\s*12/i);
  assert.doesNotMatch(retryPosition.textContent || "", /Paused\s*·\s*3\/12/i);
  assert.equal(
    retrySurface.querySelector("[data-trace-status-selected='1']").getAttribute("data-trace-status-choice"),
    "PAUSED",
  );
});

test("library-overlay Planning to Reading sends chapter 1", async () => {
  const entryId = "00000000-0000-4000-8000-000000012346";
  const messages = [];
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99812346'>Planning Work</a></h4></li></ol></body></html>",
    cache: {
      entries: {
        "ao3:99812346": {
          status: "PLANNING",
          readerStatus: "PLANNING",
          entryId,
          chapters: { current: 0, total: 17 },
        },
      },
      syncVersion: "v-planning-reading",
    },
    sendMessage(msg, cb) {
      messages.push(msg);
      if (typeof cb === "function") cb({ ok: true, entryId, status: msg.payload.status });
    },
  });

  const { surface } = openTraceLens(window);
  const reading = surface.querySelector("[data-trace-status-choice='READING']");
  assert.ok(reading);
  reading.click();

  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), {
    type: "TRACE_SET_READER_STATUS",
    payload: {
      workKey: "ao3:99812346",
      entryId,
      status: "READING",
      progress: { unit: "CHAPTER", value: 1, total: 17 },
    },
  });
  const wrapText = window.document.querySelector("[data-trace-library-overlay-wrap]").textContent || "";
  assert.match(wrapText, /Reading\s*1\/17/i);
  assert.doesNotMatch(wrapText, /Reading\s*0\/17/i);
});

test("library-overlay says No status yet until one is picked", async () => {
  const entryId = "00000000-0000-4000-8000-000000012349";
  const threeWeeksAgo = new Date();
  threeWeeksAgo.setHours(12, 0, 0, 0);
  threeWeeksAgo.setDate(threeWeeksAgo.getDate() - 21);
  for (const [status, label] of [["SAVED", "Saved"], ["READING", "Reading"], ["DROPPED", "Dropped"]]) {
    const messages = [];
    const window = await renderOverlayListing({
      html:
        "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99812349'>Sample Work</a></h4></li></ol></body></html>",
      cache: {
        entries: {
          "ao3:99812349": {
            status: "PLANNING",
            readerStatus: "PLANNING",
            canonicalReaderStatus: "SAVED",
            statusMark: "unset",
            entryId,
            chapters: { current: 0, total: 12 },
            lastReadAt: threeWeeksAgo.toISOString(),
          },
        },
        syncVersion: "v-no-status-yet",
      },
      sendMessage(msg, cb) {
        messages.push(msg);
        if (typeof cb === "function") cb({ ok: true, entryId, status: msg.payload.status });
      },
    });

    const { lens, surface } = openTraceLens(window);
    assert.equal(lens.textContent, "No status yet");
    assert.match(lens.getAttribute("aria-label"), /No status yet/);
    assert.equal(surface.querySelector("[data-trace-action-position] .chap").textContent, "Last opened on AO3 3 weeks ago");
    assert.equal(surface.querySelector("[data-trace-status-selected]"), null);
    const pick = surface.querySelector(`[data-trace-status-choice='${status}']`);
    pick.click();
    await sleep(20);
    const sent = messages.find((message) => message.type === "TRACE_SET_READER_STATUS");
    assert.deepEqual({ ...sent.payload }, { workKey: "ao3:99812349", entryId, status });
    const picked = window.document.querySelector("[data-trace-library-lens]");
    assert.equal(picked.textContent, label);
    assert.doesNotMatch(picked.getAttribute("aria-label"), /chapter/);
  }
});

test("library-overlay collapses hidden entries", async () => {
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99822222'>Hidden Work</a></h4></li></ol></body></html>",
    cache: {
      entries: {
        "ao3:99822222": {
          status: "READING",
          readerStatus: "READING",
          chapters: { current: 7, total: null },
          browsePreference: { hidden: true },
        },
      },
      syncVersion: "v-hidden-entry",
    },
  });

  const wrap = window.document.querySelector("[data-trace-library-overlay-wrap]");
  const row = window.document.querySelector("li.work");
  assert.ok(wrap);
  assert.equal(wrap.getAttribute("data-trace-placement"), "hidden-placeholder");
  assert.equal(row.getAttribute("data-trace-row-hidden"), "1");
  assert.match(wrap.textContent || "", /^You hid Hidden Work\s*·\s*Show$/);
  assert.equal(wrap.querySelector("[data-trace-hidden-placeholder]") !== null, true);
  assert.equal(row.querySelector("h4.heading").style.display, "none");
  assert.doesNotMatch(wrap.textContent || "", /Reading\s*7\/\?/);
});

test("library-overlay hidden-only work collapses without status", async () => {
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99833333'>Hidden Only</a></h4></li></ol></body></html>",
    cache: {
      entries: {},
      workPreferences: {
        "ao3:99833333": { browsePreference: { hidden: true } },
      },
      syncVersion: "v-hidden-only",
    },
  });

  const wrap = window.document.querySelector("[data-trace-library-overlay-wrap]");
  const row = window.document.querySelector("li.work");
  assert.ok(wrap);
  assert.equal(row.getAttribute("data-trace-row-hidden"), "1");
  assert.match(wrap.textContent || "", /^You hid Hidden Only\s*·\s*Show$/);
  assert.doesNotMatch(wrap.textContent || "", /Saved|Reading|Caught up|Paused|Finished|Dropped/);
  assert.equal(wrap.querySelector("button[data-trace-quick-add]"), null);
});

test("library-overlay hides FFN byline on collapsed rows", async () => {
  const messages = [];
  const window = await renderOverlayListing({
    url: "https://www.fanfiction.net/book/Pride-and-Prejudice/",
    html:
      "<!doctype html><html><body><div class='z-list'><a class='stitle' href='/s/99812345/1/Hidden-FFN-Work'>Hidden FFN Work</a> by <a href='/u/99800456/author'>Author</a><div class='z-indent'>Summary</div><div class='xgray'>Rated: Fiction T - English - Chapters: 4</div></div></body></html>",
    cache: {
      entries: {},
      workPreferences: {
        "ffn:99812345": { browsePreference: { hidden: true } },
      },
      syncVersion: "v-ffn-hidden-byline",
    },
    sendMessage(msg, cb) {
      messages.push(msg);
      if (typeof cb === "function") cb({ ok: true, key: msg.payload.key, hidden: msg.payload.hidden });
    },
  });

  const row = window.document.querySelector(".z-list");
  const wrap = row.querySelector("[data-trace-library-overlay-wrap]");
  assert.ok(wrap);
  assert.equal(row.getAttribute("data-trace-row-hidden"), "1");
  assert.match(wrap.textContent || "", /^You hid Hidden FFN Work\s*·\s*Show$/);
  assert.equal(
    Array.from(row.childNodes).some(
      (node) => node.nodeType === window.Node.TEXT_NODE && /\S/.test(node.nodeValue || ""),
    ),
    false,
  );
  assert.equal(row.querySelector("[data-trace-row-hidden-text]")?.textContent, " by ");

  wrap.querySelector("button[data-trace-hidden-action='undo']").click();

  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), {
    type: "TRACE_SET_HIDDEN_WORK",
    payload: { key: "ffn:99812345", hidden: false },
  });
  assert.equal(row.getAttribute("data-trace-row-hidden"), null);
  assert.equal(row.querySelector("[data-trace-row-hidden-text]"), null);
  assert.equal(
    Array.from(row.childNodes).some(
      (node) => node.nodeType === window.Node.TEXT_NODE && node.nodeValue === " by ",
    ),
    true,
  );
});

test("library-overlay restores hidden rows when auth clears", async () => {
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99844444'>Hidden Clear</a></h4></li></ol></body></html>",
    cache: {
      entries: {},
      workPreferences: {
        "ao3:99844444": { browsePreference: { hidden: true } },
      },
      syncVersion: "v-hidden-clear",
    },
  });

  const row = window.document.querySelector("li.work");
  const heading = row.querySelector("h4.heading");
  assert.equal(row.getAttribute("data-trace-row-hidden"), "1");
  assert.equal(heading.style.display, "none");
  assert.ok(window.document.querySelector("[data-trace-hidden-placeholder]"));

  window.__traceSetStorage({
    authToken: null,
    traceAuthState: { state: "signed_out" },
    libraryOverlayCache: undefined,
  });
  await sleep(140);

  assert.equal(row.getAttribute("data-trace-row-hidden"), null);
  assert.notEqual(heading.style.display, "none");
  assert.equal(window.document.querySelector("[data-trace-library-overlay-wrap]"), null);
  assert.equal(window.document.querySelector("[data-trace-hidden-placeholder]"), null);
});

test("library-overlay restores hidden rows when inlays are off", async () => {
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99855555'>Hidden Pref</a></h4></li></ol></body></html>",
    cache: {
      entries: {},
      workPreferences: {
        "ao3:99855555": { browsePreference: { hidden: true } },
      },
      syncVersion: "v-hidden-pref",
    },
  });

  const row = window.document.querySelector("li.work");
  const heading = row.querySelector("h4.heading");
  assert.equal(row.getAttribute("data-trace-row-hidden"), "1");
  assert.equal(heading.style.display, "none");
  assert.ok(window.document.querySelector("[data-trace-hidden-placeholder]"));

  window.__traceSetStorage({ prefLibraryInlayEnabled: false });
  await sleep(140);

  assert.equal(row.getAttribute("data-trace-row-hidden"), null);
  assert.notEqual(heading.style.display, "none");
  assert.equal(window.document.querySelector("[data-trace-library-overlay-wrap]"), null);
  assert.equal(window.document.querySelector("[data-trace-hidden-placeholder]"), null);
});

test("library-overlay unknown works show Add and Hide", async () => {
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99077777'>Unknown Work</a></h4></li></ol></body></html>",
    cache: { entries: {}, syncVersion: "v-empty" },
  });

  const wrap = window.document.querySelector("[data-trace-library-overlay-wrap]");
  assert.ok(wrap);
  const add = wrap.querySelector("button[data-trace-quick-add]");
  const hide = wrap.querySelector("button[data-trace-hidden-action='hide']");
  assert.ok(add);
  assert.ok(hide);
  assert.match(add.textContent || "", /Add to Trace/);
  assert.match(hide.textContent || "", /Hide/);
  assert.match(add.getAttribute("style") || "", /background:\s*transparent/i);
  assert.match(hide.getAttribute("style") || "", /border-bottom:\s*0/i);
  assert.doesNotMatch(hide.getAttribute("style") || "", /border-radius:\s*(?:7px|8px|9px|10px)/i);
  assert.equal(wrap.querySelector("[data-trace-library-lens]"), null);
});

test("library-overlay decorates each AO3 blurb once", async () => {
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li id='work_99077777' class='work blurb group'><div class='header module'><h4 class='heading'><a href='/works/99077777'>Unknown Work</a> by <a rel='author' href='/users/a/pseuds/a'>Author</a></h4><p class='datetime'>04 May 2026</p></div><blockquote class='summary'>Mentions <a href='/works/99888888'>another AO3 work</a> in the summary.</blockquote></li></ol></body></html>",
    cache: { entries: {}, syncVersion: "v-ao3-extra-work-link" },
  });

  const row = window.document.querySelector("#work_99077777");
  const wraps = row.querySelectorAll("[data-trace-library-overlay-wrap]");
  assert.equal(wraps.length, 1);
  assert.equal(wraps[0].getAttribute("data-trace-placement"), "ao3-action-row");
  assert.equal(wraps[0].querySelectorAll("button[data-trace-quick-add]").length, 1);
  assert.equal(wraps[0].querySelectorAll("button[data-trace-hidden-action='hide']").length, 1);
});

test("library-overlay AO3 desktop unknown works use the action row", async () => {
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li id='work_99077776' class='work blurb group'><div class='header module'><h4 class='heading'><a href='/works/99077776'>Unknown Desktop Work With A Long Header</a> by <a rel='author' href='/users/a/pseuds/a'>Author</a></h4><h5 class='fandoms heading'><a class='tag' href='/tags/Very%20Long%20Fandom/works'>A Very Long Fandom Name That Can Occupy The Metadata Row On Desktop</a></h5><ul class='required-tags'><li><a href='/tags/Mature/works'>Mature</a></li></ul><p class='datetime'>04 May 2026</p></div><ul class='tags'><li><a href='/tags/Long/works'>Long tag</a></li></ul><blockquote class='summary'>Summary</blockquote></li></ol></body></html>",
    cache: { entries: {}, syncVersion: "v-ao3-desktop-unknown-row" },
  });

  const row = window.document.querySelector("#work_99077776");
  const header = row.querySelector(".header.module");
  const date = row.querySelector("p.datetime");
  const tagCloud = row.querySelector("ul.tags");
  const summary = row.querySelector("blockquote.summary");
  const wrap = row.querySelector("[data-trace-library-overlay-wrap]");

  assert.ok(wrap);
  assert.equal(wrap.getAttribute("data-trace-placement"), "ao3-action-row");
  assert.equal(wrap.parentElement, row);
  assert.equal(header.nextElementSibling, wrap);
  assert.equal(date.firstChild.nodeValue.trim(), "04 May 2026");
  assert.equal(date.contains(wrap), false);
  assert.notEqual(date.nextElementSibling, wrap);
  assert.ok(precedes(wrap, tagCloud));
  assert.ok(precedes(wrap, summary));
  assert.match(wrap.getAttribute("style") || "", /clear:\s*both/i);

  const add = wrap.querySelector("button[data-trace-quick-add]");
  const hide = wrap.querySelector("button[data-trace-hidden-action='hide']");
  assert.ok(add);
  assert.ok(hide);
  assert.match(add.textContent || "", /Add to Trace/);
  assert.match(hide.textContent || "", /Hide/);
  assert.match(add.getAttribute("style") || "", /background:\s*transparent/i);
  assert.match(hide.getAttribute("style") || "", /border-bottom:\s*0/i);
});

test("library-overlay AO3 mobile unknown works use the action row", async () => {
  const window = await renderOverlayListing({
    mobile: true,
    html:
      "<!doctype html><html><body><ol><li id='work_99077777' class='work blurb group'><div class='header module'><h4 class='heading'><a href='/works/99077777'>Unknown Mobile Work</a> by <a rel='author' href='/users/a/pseuds/a'>Author</a></h4><h5 class='fandoms heading'><a class='tag' href='/tags/Fandom/works'>Fandom</a></h5><ul class='required-tags'><li><a href='/tags/Mature/works'>Mature</a></li></ul><p class='datetime'>04 May 2026</p></div><ul class='tags'><li><a href='/tags/Long/works'>Long tag</a></li></ul><blockquote class='summary'>Summary</blockquote></li></ol></body></html>",
    cache: { entries: {}, syncVersion: "v-ao3-mobile-unknown-row" },
  });

  const row = window.document.querySelector("#work_99077777");
  const header = row.querySelector(".header.module");
  const date = row.querySelector("p.datetime");
  const tagCloud = row.querySelector("ul.tags");
  const wrap = row.querySelector("[data-trace-library-overlay-wrap]");
  assert.ok(wrap);
  assert.equal(wrap.getAttribute("data-trace-placement"), "ao3-action-row");
  assert.equal(wrap.parentElement, row);
  assert.equal(header.nextElementSibling, wrap);
  assert.equal(date.contains(wrap), false);
  assert.ok(precedes(wrap, tagCloud));

  const add = wrap.querySelector("button[data-trace-quick-add]");
  const hide = wrap.querySelector("button[data-trace-hidden-action='hide']");
  assert.ok(add);
  assert.ok(hide);
  assert.match(add.textContent || "", /Add to Trace/);
  assert.match(hide.textContent || "", /Hide/);
  assert.match(add.getAttribute("style") || "", /background:\s*transparent/i);
  assert.match(hide.getAttribute("style") || "", /border-bottom:\s*0/i);
  assert.doesNotMatch(hide.getAttribute("style") || "", /border-radius:\s*(?:7px|8px|9px|10px)/i);
});

test("library-overlay FFN Add and Hide are the same height", async () => {
  const window = await renderOverlayListing({
    url: "https://www.fanfiction.net/book/Pride-and-Prejudice/",
    html:
      "<!doctype html><html><body><div class='z-list'><a class='stitle' href='/s/99077777/1/Unknown-FFN'>Unknown FFN</a><div class='z-indent'>Summary<div class='xgray'>Rated: Fiction T - English - Chapters: 4</div></div></div></body></html>",
    cache: { entries: {}, syncVersion: "v-ffn-empty" },
  });

  const wrap = window.document.querySelector("[data-trace-library-overlay-wrap]");
  assert.ok(wrap);
  assert.equal(wrap.getAttribute("data-trace-placement"), "ffn-meta-row");
  const add = wrap.querySelector("button[data-trace-quick-add]");
  const hide = wrap.querySelector("button[data-trace-hidden-action='hide']");
  assert.ok(add);
  assert.ok(hide);
  assert.match(add.textContent || "", /Add to Trace/);
  assert.match(hide.textContent || "", /Hide/);
  assert.match(add.getAttribute("style") || "", /background:\s*transparent/i);
  assert.match(hide.getAttribute("style") || "", /border-bottom:\s*0/i);
  assert.doesNotMatch(hide.getAttribute("style") || "", /border-radius:\s*(?:7px|8px|9px|10px)/i);
});

test("library-overlay Hide calls the endpoint and collapses", async () => {
  const messages = [];
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99877779'>Unknown Hide Work</a></h4></li></ol></body></html>",
    cache: { entries: {}, syncVersion: "v-empty" },
    sendMessage(msg, cb) {
      messages.push(msg);
      if (typeof cb === "function") cb({ ok: true, key: msg.payload.key, hidden: msg.payload.hidden });
    },
  });

  const wrap = window.document.querySelector("[data-trace-library-overlay-wrap]");
  const hide = wrap.querySelector("button[data-trace-hidden-action='hide']");
  assert.ok(hide);
  hide.click();

  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), {
    type: "TRACE_SET_HIDDEN_WORK",
    payload: { key: "ao3:99877779", hidden: true },
  });
  assert.match(wrap.textContent || "", /^You hid Unknown Hide Work\s*·\s*Show$/);
  assert.equal(window.document.querySelector("li.work").getAttribute("data-trace-row-hidden"), "1");
  assert.equal(wrap.querySelector("button[data-trace-quick-add]"), null);
});

test("library-overlay Hide auth failure offers Connect", async () => {
  const messages = [];
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99877780'>Auth Work</a></h4></li></ol></body></html>",
    cache: { entries: {}, syncVersion: "v-empty" },
    authState: { state: "connected", helpUrl: "https://tracefiction.com/apps" },
    sendMessage(msg, cb) {
      messages.push(msg);
      if (typeof cb === "function") cb({ ok: false, error: "not_authenticated" });
    },
  });

  const hide = window.document.querySelector("button[data-trace-hidden-action='hide']");
  assert.ok(hide);
  hide.click();

  assert.equal(messages.at(-1).type, "TRACE_SET_HIDDEN_WORK");
  assert.equal(hide.disabled, false);
  assert.equal(hide.getAttribute("data-trace-connect-action"), "1");
  assert.match(hide.textContent || "", /CONNECT/i);

  hide.click();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), {
    type: "TRACE_OPEN_TRACE_URL",
    payload: { url: "https://tracefiction.com/" },
  });
  assert.equal(
    messages.filter((msg) => msg.type === "TRACE_SET_HIDDEN_WORK").length,
    1,
    "connect click must not retry hidden endpoint",
  );
});

test("library-overlay Connect rerenders on focus once auth is back", async () => {
  const messages = [];
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99877782'>Reconnect Work</a></h4></li></ol></body></html>",
    cache: { entries: {}, syncVersion: "v-empty" },
    authState: { state: "connected", helpUrl: "https://tracefiction.com/apps" },
    sendMessage(msg, cb) {
      messages.push(msg);
      if (typeof cb === "function") cb({ ok: false, error: "not_authenticated" });
    },
  });

  const hide = window.document.querySelector("button[data-trace-hidden-action='hide']");
  assert.ok(hide);
  hide.click();
  assert.equal(hide.getAttribute("data-trace-connect-action"), "1");

  hide.click();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), {
    type: "TRACE_OPEN_TRACE_URL",
    payload: { url: "https://tracefiction.com/" },
  });
  assert.equal(hide.disabled, true);
  assert.equal(hide.getAttribute("data-trace-connect-checking"), "1");
  assert.match(hide.textContent || "", /CHECKING/i);

  window.__traceMutateStorage({
    authToken: "fresh-token",
    traceAuthState: { state: "connected", helpUrl: "https://tracefiction.com/" },
  });
  window.dispatchEvent(new window.Event("focus"));
  await sleep(140);

  const wrap = window.document.querySelector("[data-trace-library-overlay-wrap]");
  assert.ok(wrap.querySelector("button[data-trace-quick-add]"));
  const restoredHide = wrap.querySelector("button[data-trace-hidden-action='hide']");
  assert.ok(restoredHide);
  assert.equal(restoredHide.getAttribute("data-trace-connect-action"), null);
  assert.match(restoredHide.textContent || "", /HIDE/i);
});

test("library-overlay signed out offers no Hide", async () => {
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99877781'>Signed Out Work</a></h4></li></ol></body></html>",
    cache: { entries: {}, syncVersion: "v-empty" },
    authToken: "stale-token",
    authState: { state: "signed_out", helpUrl: "https://tracefiction.com/apps" },
  });

  assert.equal(window.document.querySelector("button[data-trace-hidden-action]"), null);
  assert.equal(window.document.querySelector("button[data-trace-quick-add]"), null);
  const connect = window.document.querySelector("[data-trace-connect-notice-cta]");
  assert.ok(connect);
  assert.equal(connect.getAttribute("href"), "https://tracefiction.com/");
});

test("library-overlay on iPhone points to the Trace app", async () => {
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99877782'>Signed Out Work</a></h4></li></ol></body></html>",
    cache: { entries: {}, syncVersion: "v-empty" },
    authToken: "stale-token",
    authState: { state: "signed_out", helpUrl: "https://tracefiction.com/apps" },
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
  });

  const heading = window.document.querySelector("[data-trace-connect-notice-heading]");
  const message = window.document.querySelector("[data-trace-connect-notice-message]");
  const connect = window.document.querySelector("[data-trace-connect-notice-cta]");
  assert.equal(heading.textContent, "Finish setup in the Trace app");
  assert.doesNotMatch(message.textContent, /refresh/i);
  assert.equal(connect.getAttribute("href"), "traceauth://open?destination=extension-connect");
  assert.equal(connect.textContent, "Open Trace app");
});

test("library-overlay no connection notice on story pages", async () => {
  const window = await renderOverlayListing({
    html: "<!doctype html><html><body><main><h2>Story chapter</h2></main></body></html>",
    url: "https://archiveofourown.org/works/99877783/chapters/998123456",
    authToken: "stale-token",
    authState: {
      state: "error",
      message: "Check the Trace connection and try again.",
      helpUrl: "https://tracefiction.com/apps",
    },
  });

  assert.equal(window.document.querySelector("[data-trace-connect-notice]"), null);
  assert.equal(window.document.body.textContent.includes("Check Trace connection"), false);
});

test("library-overlay Add shows saved only once confirmed", async () => {
  const messages = [];
  const entryId = "00000000-0000-4000-8000-000000077778";
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99877778'>Quick Work</a></h4></li></ol></body></html>",
    cache: { entries: {}, syncVersion: "v-empty" },
    sendMessage(msg, cb) {
      messages.push(msg);
      if (typeof cb === "function") {
        cb({
          ok: true,
          entryId,
          state: {
            workKey: "ao3:99877778",
            status: "saved",
            entryId,
            entry: {
              status: "PLANNING",
              readerStatus: "PLANNING",
              canonicalReaderStatus: "SAVED",
              entryId,
            },
          },
        });
      }
    },
  });

  const wrap = window.document.querySelector("[data-trace-library-overlay-wrap]");
  const button = wrap.querySelector("button[data-trace-quick-add]");
  assert.ok(button);
  button.click();
  await sleep(5);

  assert.equal(messages.at(-1).type, "TRACE_QUICK_ADD");
  assert.match(button.textContent || "", /^Saved$/);
  assert.match(button.getAttribute("style") || "", /gap:\s*7px/i);
  assert.match(button.getAttribute("style") || "", /font:\s*500 calc\(12\.5px\*min\(var\(--trace-page-scale,1\),1\.647\)\)/i);
  assert.match(button.querySelector("span[aria-hidden='true']").getAttribute("style") || "", /width:\s*7px/i);
  assert.equal(window.document.querySelector("[data-trace-action-surface]"), null);
});

test("library-overlay Add ignores an unconfirmed ok", async () => {
  const messages = [];
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99877782'>Unconfirmed Work</a></h4></li></ol></body></html>",
    cache: { entries: {}, syncVersion: "v-empty" },
    sendMessage(msg, cb) {
      messages.push(msg);
      if (typeof cb === "function") cb({ ok: true, entryId: "legacy-entry-id" });
    },
  });

  const button = window.document.querySelector(
    "[data-trace-library-overlay-wrap] button[data-trace-quick-add]",
  );
  assert.ok(button);
  button.click();
  await sleep(5);

  assert.equal(messages.at(-1).type, "TRACE_QUICK_ADD");
  assert.match(button.textContent || "", /^Couldn’t add\s*· Trace didn’t confirm$/);
  assert.equal(button.disabled, false);
  assert.equal(button.querySelector("span[aria-hidden='true']"), null);
});

test("library-overlay quick add shows pending and ignores repeats", async () => {
  const messages = [];
  let pendingCallback;
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99877783'>Pending Work</a></h4></li></ol></body></html>",
    cache: { entries: {}, syncVersion: "v-pending-add" },
    sendMessage(msg, cb) {
      messages.push(msg);
      pendingCallback = cb;
    },
  });

  const button = window.document.querySelector(
    "[data-trace-library-overlay-wrap] button[data-trace-quick-add]",
  );
  assert.ok(button);
  assert.match(button.textContent || "", /Add to Trace/);
  button.click();

  // "Adding…" shows at once; the story is read and sent only after a paint.
  assert.equal(messages.length, 0);
  assert.equal(button.disabled, true);
  assert.match(button.textContent || "", /Adding…/);
  button.click();
  await sleep(5);

  assert.equal(messages.length, 1);
  assert.equal(messages[0].type, "TRACE_QUICK_ADD");
  assert.equal(button.disabled, true);
  assert.match(button.textContent || "", /Adding…/);
  const spinnerSvg = button.querySelector("svg");
  assert.ok(spinnerSvg, "expected add button to render a spinner icon");
  assert.ok(spinnerSvg.querySelector("circle"), "expected spinner to include a centered ring");
  const spinnerAnimation = spinnerSvg.getElementsByTagName("animateTransform")[0];
  assert.ok(spinnerAnimation, "expected spinner to animate");
  assert.equal(spinnerAnimation.parentElement.tagName.toLowerCase(), "g");
  assert.equal(spinnerAnimation.getAttribute("from"), "0 7 7");
  assert.equal(spinnerAnimation.getAttribute("to"), "360 7 7");
  button.click();
  assert.equal(messages.length, 1);

  pendingCallback({ ok: true });
  assert.match(button.textContent || "", /^Couldn’t add\s*· Trace didn’t confirm$/);
  assert.equal(button.disabled, false);
  assert.equal(button.querySelector("span[aria-hidden='true']"), null);
});

test("library-overlay pending quick add needs confirmation", async () => {
  const messages = [];
  let pendingCallback;
  const entryId = "00000000-0000-4000-8000-000000077784";
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99877784'>Confirmed Pending Work</a></h4></li></ol></body></html>",
    cache: { entries: {}, syncVersion: "v-confirmed-pending-add" },
    sendMessage(msg, cb) {
      messages.push(msg);
      pendingCallback = cb;
    },
  });

  const button = window.document.querySelector(
    "[data-trace-library-overlay-wrap] button[data-trace-quick-add]",
  );
  assert.ok(button);
  button.click();
  await sleep(5);

  assert.equal(messages.length, 1);
  assert.match(button.textContent || "", /Adding…/);

  pendingCallback({
    ok: true,
    entryId,
    state: {
      workKey: "ao3:99877784",
      status: "saved",
      entryId,
      entry: {
        status: "PLANNING",
        readerStatus: "PLANNING",
        canonicalReaderStatus: "SAVED",
        entryId,
      },
    },
  });

  assert.match(button.textContent || "", /^Saved$/);
  assert.match(button.querySelector("span[aria-hidden='true']").getAttribute("style") || "", /border-radius:\s*999px/i);
});

test("library-overlay confirmed add survives a stale library read", async () => {
  let quickAddCallback;
  const entryId = "00000000-0000-4000-8000-000000077785";
  const emptyProjection = {
    entries: {},
    workPreferences: {},
    syncVersion: "v-stale-after-confirmed-add",
  };
  let projection = emptyProjection;
  const window = await renderOverlayListing({
    sessionMode: "kernel",
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99877785'>No Flicker Work</a></h4></li></ol></body></html>",
    cache: emptyProjection,
    sendMessage(message, callback) {
      if (message.type === "TRACE_ACCOUNT_PROJECTION_GET") {
        callback({
          ok: true,
          snapshot: {
            state: "connected",
            reason: "none",
            canExecuteAuthenticated: true,
          },
          projection,
        });
        return;
      }
      if (message.type === "TRACE_QUICK_ADD") {
        quickAddCallback = callback;
      }
    },
  });

  const button = window.document.querySelector(
    "[data-trace-library-overlay-wrap] button[data-trace-quick-add]",
  );
  assert.ok(button);
  button.click();
  await sleep(5);
  assert.equal(typeof quickAddCallback, "function");

  quickAddCallback({
    ok: true,
    entryId,
    state: {
      workKey: "ao3:99877785",
      status: "saved",
      entryId,
      entry: {
        status: "PLANNING",
        readerStatus: "PLANNING",
        canonicalReaderStatus: "SAVED",
        entryId,
      },
    },
  });

  assert.match(button.textContent || "", /^Saved$/);
  await sleep(350);
  const wrap = window.document.querySelector("[data-trace-library-overlay-wrap]");
  assert.match(wrap.textContent || "", /Saved/);
  assert.doesNotMatch(wrap.textContent || "", /Add to Trace/);
  assert.ok(wrap.querySelector("[data-trace-library-lens='ao3:99877785']"));

  projection = {
    entries: {
      "ao3:99877785": {
        status: "READING",
        readerStatus: "READING",
        canonicalReaderStatus: "READING",
        entryId,
        chapters: { current: 2, total: 10 },
      },
    },
    workPreferences: {},
    syncVersion: "v-projection-acknowledged-add",
  };
  window.dispatchEvent(new window.Event("focus"));
  await sleep(140);
  const acknowledgedWrap = window.document.querySelector(
    "[data-trace-library-overlay-wrap]",
  );
  assert.match(acknowledgedWrap.textContent || "", /Reading\s*2\/10/i);
});

test("library-overlay drops quick-add state on disconnect", async () => {
  let quickAddCallback;
  let snapshotState = "connected";
  const projection = {
    entries: {},
    workPreferences: {},
    syncVersion: "v-disconnected-after-add",
  };
  const window = await renderOverlayListing({
    sessionMode: "kernel",
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99877786'>Session Scoped Work</a></h4></li></ol></body></html>",
    cache: projection,
    sendMessage(message, callback) {
      if (message.type === "TRACE_ACCOUNT_PROJECTION_GET") {
        callback({
          ok: true,
          snapshot: {
            state: snapshotState,
            reason: "none",
            canExecuteAuthenticated: snapshotState === "connected",
          },
          projection,
        });
        return;
      }
      if (message.type === "TRACE_QUICK_ADD") {
        quickAddCallback = callback;
      }
    },
  });

  const button = window.document.querySelector("[data-trace-quick-add]");
  button.click();
  await sleep(5);
  quickAddCallback({
    ok: true,
    entryId: "00000000-0000-4000-8000-000000077786",
    state: {
      workKey: "ao3:99877786",
      status: "saved",
      entry: {
        readerStatus: "PLANNING",
        canonicalReaderStatus: "SAVED",
      },
    },
  });
  assert.match(button.textContent || "", /^Saved$/);

  snapshotState = "signed_out";
  window.dispatchEvent(new window.Event("focus"));
  await sleep(140);
  assert.equal(window.document.querySelector("[data-trace-library-lens]"), null);

  snapshotState = "connected";
  window.dispatchEvent(new window.Event("focus"));
  await sleep(140);
  assert.match(
    window.document.querySelector("[data-trace-quick-add]").textContent || "",
    /Add to Trace/,
  );
});

test("library-overlay hide keeps the reading status", async () => {
  const messages = [];
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99888888'>Known Work</a></h4></li></ol></body></html>",
    cache: {
      entries: {
        "ao3:99888888": {
          status: "READING",
          readerStatus: "READING",
          chapters: { current: 5, total: 10 },
        },
      },
      syncVersion: "v-known",
    },
    sendMessage(msg, cb) {
      messages.push(msg);
      if (typeof cb === "function") cb({ ok: true });
    },
  });

  const wrap = window.document.querySelector("[data-trace-library-overlay-wrap]");
  assert.ok(wrap);
  assert.match(wrap.textContent || "", /Reading\s*5\/10/);
  const { surface } = openTraceLens(window);
  const hide = surface.querySelector("button[data-trace-hidden-action='hide']");
  assert.ok(hide);
  assert.match(hide.getAttribute("style") || "", /min-height:\s*44px/i);
  assert.match(hide.getAttribute("style") || "", /background:\s*transparent/i);
  assert.match(hide.textContent || "", /Hide/i);

  hide.click();

  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), {
    type: "TRACE_SET_HIDDEN_WORK",
    payload: { key: "ao3:99888888", hidden: true },
  });
  assert.match(wrap.textContent || "", /^You hid Known Work\s*·\s*Show$/);
  assert.equal(window.document.querySelector("li.work").getAttribute("data-trace-row-hidden"), "1");
  assert.equal(window.document.querySelector("[data-trace-library-lens]"), null);
});

test("library-overlay undo hide restores Add and Hide", async () => {
  const messages = [];
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99899999'>Hidden Only</a></h4></li></ol></body></html>",
    cache: {
      entries: {},
      workPreferences: {
        "ao3:99899999": { browsePreference: { hidden: true } },
      },
      syncVersion: "v-hidden-only",
    },
    sendMessage(msg, cb) {
      messages.push(msg);
      if (typeof cb === "function") cb({ ok: true, key: msg.payload.key, hidden: msg.payload.hidden });
    },
  });

  const wrap = window.document.querySelector("[data-trace-library-overlay-wrap]");
  const row = window.document.querySelector("li.work");
  assert.ok(wrap);
  assert.equal(row.getAttribute("data-trace-row-hidden"), "1");
  const undo = wrap.querySelector("button[data-trace-hidden-action='undo']");
  assert.ok(undo);

  undo.click();

  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), {
    type: "TRACE_SET_HIDDEN_WORK",
    payload: { key: "ao3:99899999", hidden: false },
  });
  assert.equal(row.getAttribute("data-trace-row-hidden"), null);
  assert.notEqual(row.querySelector("h4.heading").style.display, "none");
  assert.doesNotMatch(wrap.textContent || "", /Hidden/);
  assert.ok(wrap.querySelector("button[data-trace-quick-add]"));
  assert.ok(wrap.querySelector("button[data-trace-hidden-action='hide']"));
});

test("library-overlay does not show hide controls when signed out", async () => {
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99810101'>Signed Out Hidden</a></h4></li></ol></body></html>",
    authToken: null,
    cache: {
      entries: {},
      workPreferences: {
        "ao3:99810101": { browsePreference: { hidden: true } },
      },
      syncVersion: "v-signed-out",
    },
  });

  const wrap = window.document.querySelector("[data-trace-library-overlay-wrap]");
  assert.ok(wrap);
  assert.match(wrap.textContent || "", /^You hid Signed Out Hidden$/);
  assert.equal(wrap.querySelector("button[data-trace-hidden-action]"), null);
  assert.ok(window.document.querySelector("[data-trace-connect-notice]"));
});

test("library-overlay stale entry signed out has no status controls", async () => {
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99810102'>Signed Out Known</a></h4></li></ol></body></html>",
    authToken: null,
    cache: {
      entries: {
        "ao3:99810102": {
          entryId: "00000000-0000-4000-8000-000000010102",
          status: "READING",
          readerStatus: "READING",
          chapters: { current: 4, total: 12 },
        },
      },
      syncVersion: "v-signed-out-known",
    },
  });

  const { surface } = openTraceLens(window);

  assert.match(surface.textContent || "", /Reading/i);
  assert.equal(surface.querySelector("[data-trace-status-choices]"), null);
  assert.equal(surface.querySelector("button[data-trace-hidden-action]"), null);
  assert.ok(window.document.querySelector("[data-trace-connect-notice]"));
});

test("library-overlay hide failure keeps badge and offers retry", async () => {
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99812121'>Retry Work</a></h4></li></ol></body></html>",
    cache: {
      entries: {
        "ao3:99812121": {
          status: "READING",
          readerStatus: "READING",
          chapters: { current: 2, total: 9 },
        },
      },
      syncVersion: "v-failure",
    },
    sendMessage(_msg, cb) {
      if (typeof cb === "function") cb({ ok: false, error: "http_500" });
    },
  });

  const wrap = window.document.querySelector("[data-trace-library-overlay-wrap]");
  assert.ok(wrap);
  const { surface } = openTraceLens(window);
  const hide = surface.querySelector("button[data-trace-hidden-action='hide']");
  assert.ok(hide);

  hide.click();

  assert.match(wrap.textContent || "", /Reading\s*2\/9/);
  assert.doesNotMatch(wrap.textContent || "", /Hidden/);
  assert.match(hide.textContent || "", /^Not saved$/);
  assert.equal(hide.disabled, false);
});

test("library-overlay shows workMark inline and in the surface", async () => {
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99844444'>Marked Work</a></h4></li></ol></body></html>",
    cache: {
      entries: {
        "ao3:99844444": {
          status: "DROPPED",
          readerStatus: "DROPPED",
          workMark: { kind: "abandoned" },
        },
      },
      syncVersion: "v-mark",
    },
  });

  const wrap = window.document.querySelector("[data-trace-library-overlay-wrap]");
  assert.ok(wrap);
  assert.match(wrap.textContent || "", /Dropped/);
  assert.ok(wrap.querySelector("[data-trace-inline-work-mark='abandoned']"));
  const { surface } = openTraceLens(window);
  assert.match(surface.textContent || "", /Marked abandoned/i);
  assert.ok(surface.querySelector("[data-trace-work-mark='abandoned']"));
});

test("library-overlay workMark challenges name the chapter", async () => {
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99855555'>Challenge Work</a></h4></li></ol></body></html>",
    cache: {
      entries: {
        "ao3:99855555": {
          status: "READING",
          readerStatus: "READING",
          workMark: {
            kind: "abandoned",
            challenge: { kind: "chapter-count-changed", chapterDelta: 4 },
          },
        },
      },
      syncVersion: "v-challenge",
    },
  });

  const wrap = window.document.querySelector("[data-trace-library-overlay-wrap]");
  assert.ok(wrap);
  assert.match(wrap.textContent || "", /Reading/);
  assert.match(wrap.textContent || "", /Abandoned\s*\+4 new$/);
  assert.doesNotMatch(wrap.textContent || "", /\+4 ch/);
  assert.ok(wrap.querySelector("[data-trace-inline-work-mark-challenge]"));
  assert.equal(
    wrap.querySelector("[data-trace-library-lens]").getAttribute("aria-label"),
    "Open Trace actions: Reading, marked abandoned, 4 new chapters since you marked it",
  );
  const { surface } = openTraceLens(window);
  assert.match(surface.textContent || "", /4 new chapters since you marked it/i);
});

test("library-overlay free limit shows the recovery notice", async () => {
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99866666'>Unknown Work</a></h4></li></ol></body></html>",
    cache: { entries: {}, syncVersion: "v-empty" },
    sendMessage(_msg, cb) {
      if (typeof cb === "function") cb({
        ok: false,
        error: "free_limit_reached",
        capacity: { blocked: true, prompt: true },
      });
    },
  });

  const button = window.document.querySelector(
    "[data-trace-library-overlay-wrap] button[data-trace-quick-add]",
  );
  assert.ok(button);
  assert.match(button.textContent || "", /Add to Trace/);
  button.click();
  await sleep(5);
  assert.equal(button.textContent, "Library full");
  assert.ok(button.querySelector("svg circle"), "with an info glyph");
  assert.match(button.style.color, /trace-page-secondary/, "in secondary ink, not red");
  assert.equal(button.disabled, false);
  const notice = window.document.querySelector("[data-trace-capacity-notice]");
  assert.ok(notice);
  assert.equal(notice.getAttribute("data-trace-capacity-reason"), "refused");
  assert.match(notice.textContent || "", /wasn’t added/i);
  assert.equal(notice.querySelector("[data-trace-mark]")?.textContent, "Trace");
  assert.match(notice.textContent || "", /See Trace Unlimited/i);
  assert.match(notice.textContent || "", /Open Library/i);
  const upgrade = Array.from(notice.querySelectorAll("a")).find((link) =>
    /See Trace Unlimited/i.test(link.textContent || "")
  );
  assert.equal(
    upgrade?.href,
    "https://tracefiction.com/?upgrade=1&source=extension_cap",
  );
  notice.querySelector("button").click();
  assert.equal(window.document.querySelector("[data-trace-capacity-notice]"), null);
  button.click();
  assert.ok(window.document.querySelector("[data-trace-capacity-notice]"));
});

test("the listing's Library-full reminder says the Library is full", async () => {
  const win = await renderOverlayListing({ html: loadFixture("ao3_listing.html"), sessionMode: "kernel",
    cache: { entries: {}, capacity: { blocked: true, prompt: true } } });
  const notice = win.document.querySelector("[data-trace-capacity-notice]");
  assert.ok(notice);
  assert.equal(notice.getAttribute("data-trace-capacity-reason"), "reminder");
  assert.equal(notice.querySelector("h2").textContent, "Your Library is full");
  assert.equal(notice.querySelector("p").textContent,
    "New stories won’t be added until you make room or get Trace Unlimited.");
  assert.doesNotMatch(notice.textContent || "", /wasn’t added/);
  assert.equal(notice.firstElementChild.getAttribute("data-trace-mark"), "1");
  win.close();
});

test("on a story page the listing script leaves the reminder to the story's own script", async () => {
  const win = await renderOverlayListing({ html: loadFixture("ao3_listing.html"), sessionMode: "kernel",
    url: "https://archiveofourown.org/works/99100022/chapters/991000101",
    cache: { entries: {}, capacity: { blocked: true, prompt: true } } });
  assert.equal(win.document.querySelector("[data-trace-capacity-notice]"), null);
  win.close();
});

test("library-overlay exits on pages with password fields", async () => {
  const keysSrc = fs.readFileSync(KEYS_PATH, "utf8");
  const overlaySrc = fs.readFileSync(OVERLAY_PATH, "utf8");
  const dom = new JSDOM(
    "<!doctype html><html><body><input type='password'><main id='root'><a href='/works/99812345'>Demo Work</a></main></body></html>",
    {
      url: "https://archiveofourown.org/users/login",
      runScripts: "outside-only",
      contentType: "text/html",
    },
  );

  const { window } = dom;
  let storageReadCount = 0;
  const chrome = {
    storage: {
      local: {
        get(_keys, cb) {
          storageReadCount += 1;
          cb({
            authToken: "test-token",
            prefLibraryInlayEnabled: true,
            traceAuthState: { state: "connected" },
            libraryOverlayCache: { entries: {} },
          });
        },
      },
      onChanged: { addListener() {} },
    },
    runtime: {
      lastError: null,
      sendMessage(_msg, cb) {
        if (typeof cb === "function") cb({ ok: true });
      },
    },
  };

  window.chrome = chrome;
  window.browser = chrome;
  window.eval(keysSrc);
  window.eval(overlaySrc);

  window.document.dispatchEvent(
    new window.Event("DOMContentLoaded", { bubbles: true }),
  );
  await sleep(180);

  assert.equal(storageReadCount, 0);
  assert.equal(
    window.document.querySelectorAll("[data-trace-library-overlay-wrap]").length,
    0,
  );
});

test("library-overlay works without the overlay-keys global", async () => {
  const overlaySrc = fs.readFileSync(OVERLAY_PATH, "utf8");
  const dom = new JSDOM(
    "<!doctype html><html><body><main id='root'></main></body></html>",
    {
      url: "https://archiveofourown.org/works?tag_id=Hurt*s*Comfort",
      runScripts: "outside-only",
      contentType: "text/html",
    },
  );

  const { window } = dom;
  const chrome = {
    storage: {
      local: {
        get(_keys, cb) {
          cb({
            authToken: "test-token",
            prefLibraryInlayEnabled: true,
            traceAuthState: { state: "connected" },
            libraryOverlayCache: { entries: {} },
          });
        },
      },
      onChanged: { addListener() {} },
    },
    runtime: {
      lastError: null,
      sendMessage(_msg, cb) {
        if (typeof cb === "function") cb({ ok: true });
      },
    },
  };

  window.chrome = chrome;
  window.browser = chrome;
  window.eval(overlaySrc);

  window.document.dispatchEvent(
    new window.Event("DOMContentLoaded", { bubbles: true }),
  );
  const root = window.document.getElementById("root");
  root.innerHTML =
    '<ol class="work index group"><li class="work blurb group"><h4 class="heading"><a href="/works/99812345">Demo Work</a></h4></li></ol>';

  await sleep(180);

  const wraps = window.document.querySelectorAll(
    "[data-trace-library-overlay-wrap]",
  );
  assert.equal(wraps.length, 1);
  assert.match(wraps[0].textContent || "", /Add to Trace/);
});

test("library-overlay FFN mobile quick-add sends the summary", async () => {
  const keysSrc = fs.readFileSync(KEYS_PATH, "utf8");
  const overlaySrc = fs.readFileSync(OVERLAY_PATH, "utf8");
  const dom = new JSDOM(
    "<!doctype html><html><body><main id='root'></main></body></html>",
    {
      url: "https://m.fanfiction.net/book/Sherlock-Holmes/",
      runScripts: "outside-only",
      contentType: "text/html",
    },
  );

  const { window } = dom;
  let sentPayload = null;
  const chrome = {
    storage: {
      local: {
        get(_keys, cb) {
          cb({
            authToken: "test-token",
            prefLibraryInlayEnabled: true,
            traceAuthState: { state: "connected" },
            libraryOverlayCache: { entries: {} },
          });
        },
      },
      onChanged: { addListener() {} },
    },
    runtime: {
      lastError: null,
      sendMessage(msg, cb) {
        sentPayload = msg && msg.payload ? msg.payload : null;
        if (typeof cb === "function") cb({ ok: true });
      },
    },
  };

  window.chrome = chrome;
  window.browser = chrome;
  window.eval(keysSrc);
  window.eval(overlaySrc);

  window.document.dispatchEvent(
    new window.Event("DOMContentLoaded", { bubbles: true }),
  );
  const root = window.document.getElementById("root");
  root.innerHTML =
    '<div class="bs brb"><a href="/s/99200026/1/Letters-from-Netherfield">Letters from Netherfield</a> by <a href="/u/99300001/derbyshire-tour">derbyshire_tour</a> Elizabeth notices that Jane\\\'s letters from Netherfield have started mentioning Mr. Darcy rather a lot.<div class="gray">K+, English, chapters: 23, words: 61k+</div></div>';

  await sleep(220);

  const button = window.document.querySelector(
    "[data-trace-library-overlay-wrap] button[data-trace-quick-add]",
  );
  assert.ok(button, "expected quick-add button for FFN mobile listing row");
  button.click();
  await sleep(5);

  assert.ok(sentPayload && sentPayload.item, "expected TRACE_QUICK_ADD payload");
  assert.equal(sentPayload.item.src, "ffn");
  assert.equal(sentPayload.item.ctx, "listing");
  assert.match(sentPayload.item.sm || "", /Jane\\'s letters/i);
});

test("library-overlay FFN desktop quick-add sends the summary", async () => {
  const keysSrc = fs.readFileSync(KEYS_PATH, "utf8");
  const overlaySrc = fs.readFileSync(OVERLAY_PATH, "utf8");
  const dom = new JSDOM(
    "<!doctype html><html><body><main id='root'></main></body></html>",
    {
      url: "https://www.fanfiction.net/book/Pride-and-Prejudice/",
      runScripts: "outside-only",
      contentType: "text/html",
    },
  );

  const { window } = dom;
  let sentPayload = null;
  const chrome = {
    storage: {
      local: {
        get(_keys, cb) {
          cb({
            authToken: "test-token",
            prefLibraryInlayEnabled: true,
            traceAuthState: { state: "connected" },
            libraryOverlayCache: { entries: {} },
          });
        },
      },
      onChanged: { addListener() {} },
    },
    runtime: {
      lastError: null,
      sendMessage(msg, cb) {
        sentPayload = msg && msg.payload ? msg.payload : null;
        if (typeof cb === "function") cb({ ok: true });
      },
    },
  };

  window.chrome = chrome;
  window.browser = chrome;
  window.eval(keysSrc);
  window.eval(overlaySrc);

  window.document.dispatchEvent(
    new window.Event("DOMContentLoaded", { bubbles: true }),
  );
  const root = window.document.getElementById("root");
  root.innerHTML =
    '<div class="z-list"><a class="stitle" href="/s/99200037/1/The-Middle-Daughter">The Middle Daughter</a> by <a href="/u/99300003/longbourn_letters">longbourn_letters</a><div class="z-indent">COMPLETE. When she woke up as Mary Bennet, Claire Holloway nearly did the sensible thing and kept her head down. Nearly.</div><div class="xgray">Rated: Fiction T - English - Chapters: 52</div></div>';

  await sleep(220);

  const button = window.document.querySelector(
    "[data-trace-library-overlay-wrap] button[data-trace-quick-add]",
  );
  assert.ok(button, "expected quick-add button for FFN desktop listing row");
  button.click();
  await sleep(5);

  assert.ok(sentPayload && sentPayload.item, "expected TRACE_QUICK_ADD payload");
  assert.equal(sentPayload.item.src, "ffn");
  assert.equal(sentPayload.item.ctx, "listing");
  assert.match(sentPayload.item.sm || "", /kept her head down/i);
});

function kernelConnectListing({ connectResponse, userAgent, maxTouchPoints, initialState = "signed_out", snapshotExtra = {} }) {
  let state = initialState;
  const messages = [];
  return renderOverlayListing({
    sessionMode: "kernel",
    userAgent,
    maxTouchPoints,
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99877790'>Connect Work</a></h4></li></ol></body></html>",
    cache: { entries: {}, workPreferences: {}, syncVersion: "v-empty" },
    authToken: null,
    sendMessage(msg, cb) {
      messages.push(msg);
      if (msg.type === "TRACE_ACCOUNT_PROJECTION_GET") {
        cb({
          ok: true,
          snapshot: { state, reason: "none", canExecuteAuthenticated: state === "connected", ...snapshotExtra },
          projection: { entries: {}, workPreferences: {}, syncVersion: "v-empty" },
        });
        return;
      }
      if (msg.type === "TRACE_ARCHIVE_CONNECT") {
        const response = connectResponse();
        state = response.snapshot.state;
        setTimeout(() => cb(response), 5);
        return;
      }
      if (typeof cb === "function") cb({ ok: true });
    },
  }).then((window) => ({ window, messages }));
}

test("listing notice asks to reconnect if it was connected before", async () => {
  const notice = async (snapshotExtra) => {
    const { window } = await kernelConnectListing({
      connectResponse: () => ({ ok: true, snapshot: { state: "reconnect_required" } }),
      initialState: "reconnect_required",
      snapshotExtra,
    });
    return [
      window.document.querySelector("[data-trace-connect-notice-heading]").textContent,
      window.document.querySelector("[data-trace-connect-notice-cta]").textContent,
    ];
  };

  assert.deepEqual(await notice({}), ["Sign in again", "Reconnect"]);
  assert.deepEqual(await notice({ neverConnected: true }), ["Connect Trace", "Connect"]);
});

test("listing notice Connect connects and updates in place", async () => {
  const { window, messages } = await kernelConnectListing({
    connectResponse: () => ({
      ok: true,
      snapshot: { state: "connected", reason: "none", canExecuteAuthenticated: true },
      action: { kind: "completed", state: "connected" },
    }),
  });
  const cta = window.document.querySelector("[data-trace-connect-notice-cta]");
  assert.equal(cta.textContent, "Connect");
  assert.doesNotMatch(
    window.document.querySelector("[data-trace-connect-notice-message]").textContent,
    /refresh/i,
  );

  const click = new window.MouseEvent("click", { bubbles: true, cancelable: true });
  cta.dispatchEvent(click);
  assert.equal(click.defaultPrevented, true, "Connect must not just open a Trace link");
  assert.deepEqual(
    plainJson(messages.filter((message) => message.type === "TRACE_ARCHIVE_CONNECT")),
    [{ type: "TRACE_ARCHIVE_CONNECT" }],
  );
  await sleep(150);
  assert.equal(window.document.querySelector("[data-trace-connect-notice]"), null);
  assert.ok(window.document.querySelector("button[data-trace-quick-add]"));
});

test("listing notice says where to sign in after Connect", async () => {
  const { window } = await kernelConnectListing({
    connectResponse: () => ({
      ok: true,
      snapshot: { state: "signed_out", reason: "provider_unavailable", canExecuteAuthenticated: false },
      action: { kind: "unavailable" },
      traceOpened: true,
    }),
  });
  window.document.querySelector("[data-trace-connect-notice-cta]").click();
  await sleep(150);
  const message = window.document.querySelector("[data-trace-connect-notice-message]");
  assert.match(message.textContent, /Sign in to Trace in the tab that opened/);
  assert.equal(window.document.querySelector("[data-trace-connect-notice-cta]").textContent, "Connect");
});

test("listing notice on iPhone points to the Trace app", async () => {
  const { window, messages } = await kernelConnectListing({
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
    connectResponse: () => assert.fail("iPhone must not run the browser connect"),
  });
  const cta = window.document.querySelector("[data-trace-connect-notice-cta]");
  assert.equal(cta.getAttribute("href"), "traceauth://open?destination=extension-connect");
  assert.equal(messages.some((message) => message.type === "TRACE_ARCHIVE_CONNECT"), false);
});

const MAC_SAFARI_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15";

test("listing notice on iPad (Mac UA) points to the Trace app", async () => {
  const { window, messages } = await kernelConnectListing({
    userAgent: MAC_SAFARI_USER_AGENT,
    maxTouchPoints: 5,
    connectResponse: () => assert.fail("iPad must not run the browser connect"),
  });
  const cta = window.document.querySelector("[data-trace-connect-notice-cta]");
  assert.equal(cta.getAttribute("href"), "traceauth://open?destination=extension-connect");
  assert.equal(messages.some((message) => message.type === "TRACE_ARCHIVE_CONNECT"), false);
});

test("listing notice on a Mac runs the browser connect", async () => {
  const { window } = await kernelConnectListing({
    userAgent: MAC_SAFARI_USER_AGENT,
    maxTouchPoints: 0,
    connectResponse: () => ({ ok: true, snapshot: { state: "signed_out" }, traceOpened: true }),
  });
  const cta = window.document.querySelector("[data-trace-connect-notice-cta]");
  assert.notEqual(cta.getAttribute("href"), "traceauth://open?destination=extension-connect");
  assert.equal(cta.textContent, "Connect");
});

for (const [site, url, fixture] of [
  ["AO3", "https://archiveofourown.org/works?tag_id=example", "ao3_listing.html"],
  ["FanFiction.net", "https://www.fanfiction.net/book/", "ffn_listing.html"],
]) {
  for (const promiseHostStatus of [false, true]) {
    test(`${site} page-only line survives dismissal and account change (${promiseHostStatus})`, async () => {
      const win = await renderOverlayListing({ html: loadFixture(fixture), url, sessionMode: "kernel", authToken: null, hostAccess: false, promiseHostStatus });
      const selector = "[data-trace-page-only-access]";
      const line = win.document.querySelector(selector);
      assert.ok(line);
      assert.equal(line.textContent, `Trace is only on for this page. Allow it on ${site} to keep it on. Click the Trace icon.`);
      assert.equal(line.querySelector("button,a"), null, "no dismiss control or redundant Allow action");
      assert.equal(line.getAttribute("role"), "status");
      win.document.querySelector("button[aria-label='Dismiss Trace notice']").click();
      assert.equal(win.document.querySelector(selector), line);
      win.__traceSetStorage({ authToken: "test-token", traceAuthState: { state: "connected" } });
      await sleep(100);
      assert.equal(win.document.querySelector(selector), line);
      win.__traceEmitRuntime({ type: "TRACE_ARCHIVE_HOST_ACCESS_CHANGED", granted: null });
      assert.equal(win.document.querySelector(selector), line, "unknown never clears a warning");
      win.__traceEmitRuntime({ type: "TRACE_ARCHIVE_HOST_ACCESS_CHANGED", granted: true });
      assert.equal(win.document.querySelector(selector), null, "grant immediately removes the line");
      win.__traceEmitRuntime({ type: "TRACE_ARCHIVE_HOST_ACCESS_CHANGED", granted: false });
      assert.ok(win.document.querySelector(selector), "revocation restores it");
      win.__traceEmitRuntime({ type: "TRACE_ARCHIVE_HOST_ACCESS_CHANGED", granted: false, popupOpen: true });
      assert.equal(win.document.querySelector(selector), null, "opening the popup hides the page line");
      win.__traceEmitRuntime({ type: "TRACE_ARCHIVE_HOST_ACCESS_CHANGED", granted: null, popupOpen: false });
      assert.ok(win.document.querySelector(selector), "closing brings the line back even if access can't be read yet");
      win.__traceEmitRuntime({ type: "TRACE_ARCHIVE_HOST_ACCESS_CHANGED", granted: true, popupOpen: true });
      win.__traceEmitRuntime({ type: "TRACE_ARCHIVE_HOST_ACCESS_CHANGED", granted: true, popupOpen: false });
      assert.equal(win.document.querySelector(selector), null, "grant during the popup prevents the line returning on close");
      win.close();
    });
  }
}
test("line for a site enabled with the popup open waits for close", async () => {
  const win = await renderOverlayListing({ html: loadFixture("ao3_listing.html"), sessionMode: "kernel", hostAccess: false, popupOpen: true });
  const selector = "[data-trace-page-only-access]";
  assert.equal(win.document.querySelector(selector), null);
  win.__traceEmitRuntime({ type: "TRACE_ARCHIVE_HOST_ACCESS_CHANGED", granted: false, popupOpen: false });
  assert.ok(win.document.querySelector(selector));
  win.close();
});
test("page-only line shows on story pages with listings off", async () => {
  const win = await renderOverlayListing({ html: "<html><body><h1>Story</h1></body></html>", url: "https://archiveofourown.org/works/99800123", sessionMode: "kernel", hostAccess: false });
  assert.ok(win.document.querySelector("[data-trace-page-only-access]"));
  win.__traceSetStorage({ prefLibraryInlayEnabled: false }); await sleep(100);
  assert.ok(win.document.querySelector("[data-trace-page-only-access]")); win.close();
});
test("desktop line skips Safari, full grants, unknowns and logins", async () => {
  for (const options of [
    { hostAccess: false, extensionScheme: "safari-web-extension" },
    { hostAccess: true }, { hostAccess: null },
    { hostAccess: false, url: "https://archiveofourown.org/users/login", html: '<html><body><input type="password"></body></html>' },
  ]) {
    const win = await renderOverlayListing({ html: loadFixture("ao3_listing.html"), sessionMode: "kernel", ...options });
    assert.equal(win.document.querySelector("[data-trace-page-only-access]"), null);
    if (options.extensionScheme) assert.ok(!win.__traceRuntimeMessages.some(msg => msg.type === "TRACE_ARCHIVE_HOST_ACCESS_GET"));
    win.close();
  }
});

test("access line stays below the capacity notice controls", async () => {
  const win = await renderOverlayListing({ html: loadFixture("ao3_listing.html"), sessionMode: "kernel", hostAccess: false,
    cache: { entries: {}, capacity: { blocked: true, prompt: true } },
    beforeEval(win) {
      const original = win.HTMLElement.prototype.getBoundingClientRect;
      win.HTMLElement.prototype.getBoundingClientRect = function () {
        return this.hasAttribute("data-trace-page-only-access") ? { height: 64 } : original.call(this);
      };
    } });
  const capacity = win.document.querySelector("[data-trace-capacity-notice]");
  assert.ok(capacity);
  assert.match(capacity.style.bottom, /72px/);
  capacity.querySelector("button").click();
  assert.ok(win.document.querySelector("[data-trace-page-only-access]"));
  win.close();
});

function ao3SubscriptionsOverlay(readWork) {
  const keysSrc = fs.readFileSync(KEYS_PATH, "utf8");
  const overlaySrc = fs.readFileSync(OVERLAY_PATH, "utf8");
  const dom = new JSDOM(
    "<!doctype html><html><body><main id='root'></main></body></html>",
    {
      url: "https://archiveofourown.org/users/reader/subscriptions",
      runScripts: "outside-only",
      contentType: "text/html",
    },
  );
  const { window } = dom;
  const sent = [];
  const chrome = {
    storage: {
      local: {
        get(_keys, cb) {
          cb({
            authToken: "test-token",
            prefLibraryInlayEnabled: true,
            traceAuthState: { state: "connected" },
            libraryOverlayCache: { entries: {} },
          });
        },
      },
      onChanged: { addListener() {} },
    },
    runtime: {
      lastError: null,
      sendMessage(msg, cb) {
        sent.push(msg);
        if (typeof cb === "function") cb({ ok: false, error: "test" });
      },
    },
  };
  window.chrome = chrome;
  window.browser = chrome;
  window.__traceReadAo3WorkForSave = readWork;
  window.eval(keysSrc);
  window.eval(overlaySrc);
  window.document.dispatchEvent(new window.Event("DOMContentLoaded", { bubbles: true }));
  window.document.getElementById("root").innerHTML =
    '<dl class="subscription index group"><dt><a href="/works/99077201">The Long Way Home</a> (Work) by <a rel="author" href="/users/someone">someone</a></dt><dd>Unsubscribe</dd></dl>';
  return { window, sent };
}

test("library-overlay bare AO3 link asks collector for details", async () => {
  const reads = [];
  const read = { src: "ao3", ctx: "listing", u: "https://archiveofourown.org/works/99077201", t: "The Long Way Home", tags: ["Slow Burn"], sm: "A summary.", chn: 1 };
  const { window, sent } = ao3SubscriptionsOverlay((workId, done) => {
    reads.push(workId);
    done(read);
  });
  await sleep(220);
  const button = window.document.querySelector("[data-trace-library-overlay-wrap] button[data-trace-quick-add]");
  assert.ok(button, "expected quick-add button beside the subscription link");
  button.click();
  await sleep(5);
  assert.deepEqual(reads, ["99077201"]);
  const quickAdd = sent.find((m) => m && m.type === "TRACE_QUICK_ADD");
  assert.ok(quickAdd, "expected TRACE_QUICK_ADD");
  assert.deepEqual(quickAdd.payload.item, read);
});

test("library-overlay bare AO3 link failure explains until the next tap", async () => {
  let reads = 0;
  const { window, sent } = ao3SubscriptionsOverlay((_workId, done) => {
    reads += 1;
    done(null, "unavailable");
  });
  await sleep(220);
  const button = window.document.querySelector("[data-trace-library-overlay-wrap] button[data-trace-quick-add]");
  button.click();
  await sleep(5);
  assert.equal(sent.filter((m) => m && m.type === "TRACE_QUICK_ADD").length, 0);
  assert.equal(button.textContent, "Couldn’t add· AO3 didn’t answer");
  assert.equal(button.querySelector("[data-trace-quick-add-reason]").textContent, "· AO3 didn’t answer");
  assert.match(button.title, /AO3 didn’t answer/);
  assert.equal(button.getAttribute("aria-label"), "Couldn’t add The Long Way Home: AO3 didn’t answer. Tap to try again");
  assert.equal(button.disabled, false);
  await sleep(2_600);
  assert.equal(button.textContent, "Couldn’t add· AO3 didn’t answer", "stays until the next tap");
  button.click();
  await sleep(5);
  assert.equal(reads, 2, "the next tap tries again");
});

test("library-overlay Add paints Adding… before reading the tapped row only", async () => {
  const messages = [];
  const reads = [];
  let fullCollects = 0;
  let frames = 0;
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol>" +
      "<li class='work blurb group' id='work_99877790'><h4 class='heading'><a href='/works/99877790'>First Row</a></h4></li>" +
      "<li class='work blurb group' id='work_99877791'><h4 class='heading'><a href='/works/99877791'>Second Row</a></h4></li>" +
      "</ol></body></html>",
    cache: { entries: {}, syncVersion: "v-row-read" },
    beforeEval(win) {
      win.requestAnimationFrame = (callback) => {
        frames += 1;
        return win.setTimeout(() => callback(0), 1);
      };
      win.collect = () => {
        fullCollects += 1;
        return { source: "ao3", items: [] };
      };
      win.__traceReadAo3ListingRow = (row, workId) => {
        const button = win.document.querySelector(`button[data-trace-quick-add='ao3:${workId}']`);
        reads.push({ rowId: row.id, workId, label: button && button.textContent });
        return {
          src: "ao3",
          ctx: "listing",
          u: `https://archiveofourown.org/works/${workId}`,
          t: "Second Row",
          ser: { name: "A Series", pos: 2, url: "https://archiveofourown.org/series/1" },
          lv: "2026-10-08",
          vc: 3,
        };
      };
    },
    sendMessage(msg) {
      messages.push(msg);
    },
  });

  const button = window.document.querySelector("button[data-trace-quick-add='ao3:99877791']");
  assert.ok(button);
  button.click();
  assert.match(button.textContent || "", /Adding…/);
  assert.equal(button.disabled, true);
  assert.equal(reads.length, 0, "the story is read only after Adding… paints");
  assert.equal(messages.filter((m) => m.type === "TRACE_QUICK_ADD").length, 0);

  await sleep(20);
  assert.ok(frames >= 1, "waits for an animation frame");
  assert.deepEqual(reads, [{ rowId: "work_99877791", workId: "99877791", label: "Adding…" }]);
  assert.equal(fullCollects, 0, "no full-page collect");
  const quickAdd = messages.find((m) => m.type === "TRACE_QUICK_ADD");
  assert.ok(quickAdd);
  assert.equal(quickAdd.payload.item.t, "Second Row");
  assert.deepEqual(plainJson(quickAdd.payload.item.ser), { name: "A Series", pos: 2, url: "https://archiveofourown.org/series/1" });
  assert.equal(quickAdd.payload.item.lv, "2026-10-08");
  assert.equal(quickAdd.payload.item.vc, 3);
});

test("library-overlay Add still reads the row when no animation frame comes", async () => {
  const messages = [];
  let frames = 0;
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol>" +
      "<li class='work blurb group' id='work_99877794'><h4 class='heading'><a href='/works/99877794'>Hidden Tab</a></h4></li>" +
      "</ol></body></html>",
    cache: { entries: {}, syncVersion: "v-hidden-tab" },
    beforeEval(win) {
      // A hidden tab may never run rAF callbacks.
      win.requestAnimationFrame = () => {
        frames += 1;
        return 1;
      };
      win.__traceReadAo3ListingRow = (row, workId) => ({
        src: "ao3",
        ctx: "listing",
        u: `https://archiveofourown.org/works/${workId}`,
        t: "Hidden Tab",
      });
    },
    sendMessage(msg) {
      messages.push(msg);
    },
  });

  const button = window.document.querySelector("button[data-trace-quick-add='ao3:99877794']");
  assert.ok(button);
  button.click();
  assert.match(button.textContent || "", /Adding…/);
  await sleep(20);
  assert.equal(frames, 1);
  assert.equal(messages.filter((m) => m.type === "TRACE_QUICK_ADD").length, 0, "waits a moment for a frame");
  await sleep(80);
  const adds = messages.filter((m) => m.type === "TRACE_QUICK_ADD");
  assert.equal(adds.length, 1, "Add goes ahead without a frame");
  assert.equal(adds[0].payload.item.t, "Hidden Tab");
});

test("library-overlay Add resets when the story can't be read", async () => {
  const { window, sent } = ao3SubscriptionsOverlay(undefined);
  await sleep(220);
  const button = window.document.querySelector("[data-trace-library-overlay-wrap] button[data-trace-quick-add]");
  assert.ok(button);
  button.click();
  assert.match(button.textContent || "", /Adding…/);
  await sleep(10);
  assert.equal(sent.filter((m) => m && m.type === "TRACE_QUICK_ADD").length, 0);
  assert.equal(button.textContent, "+ Add to Trace");
  assert.equal(button.disabled, false);
});

test("library-overlay list actions grow their tap area without moving layout", async () => {
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group' id='work_99877792'><h4 class='heading'><a href='/works/99877792'>Tap Area</a></h4></li></ol></body></html>",
    cache: { entries: {}, syncVersion: "v-tap-area" },
  });
  const wrap = window.document.querySelector("[data-trace-library-overlay-wrap]");
  const add = wrap.querySelector(":scope > button[data-trace-quick-add]");
  const hide = wrap.querySelector(":scope > button[data-trace-hidden-action]");
  assert.ok(add);
  assert.ok(hide);
  assert.match(wrap.getAttribute("style") || "", /gap:\s*16px/, "8px each side never overlaps across the gap");

  const styles = window.document.querySelectorAll("style[data-trace-listing-action-styles]");
  assert.equal(styles.length, 1);
  const css = styles[0].textContent || "";
  assert.equal(wrap.getAttribute("data-trace-placement"), "ao3-action-row");
  for (const selector of [
    "[data-trace-library-overlay-wrap] > button[data-trace-quick-add]",
    "[data-trace-library-overlay-wrap] > button[data-trace-hidden-action]",
  ]) {
    assert.ok(!css.includes(selector + "::before"), `${selector} has no hit area outside AO3's action row`);
    assert.ok(css.includes(selector + ":active:not(:disabled)"), `${selector} has a pressed look`);
  }
  for (const selector of [
    '[data-trace-library-overlay-wrap][data-trace-placement="ao3-action-row"] > button[data-trace-quick-add]',
    '[data-trace-library-overlay-wrap][data-trace-placement="ao3-action-row"] > button[data-trace-hidden-action]',
    '[data-trace-library-overlay-wrap][data-trace-placement="ao3-action-row"] > button[data-trace-library-lens]',
  ]) {
    assert.ok(css.includes(selector + "::before"), `${selector} has a hit-area pseudo-element`);
  }
  assert.ok(
    css.includes('[data-trace-library-overlay-wrap][data-trace-placement="ao3-action-row"] > button[data-trace-library-lens]{position:relative!important}'),
    "the In Library badge anchors its hit area",
  );
  assert.ok(!css.includes("[data-trace-library-lens]:active"), "the badge keeps its own look");
  for (const kind of ["ao3-heading-fallback", "ffn-meta-row", "ffn-row-end", "ffn-title-fallback"]) {
    assert.ok(!css.includes(kind), `${kind} keeps the button's own hit area`);
  }
  assert.equal((css.match(/::before/g) || []).length, 3, "only the AO3 action row grows its tap area");
  const hitArea = css.match(/::before\{([^}]*)\}/);
  assert.ok(hitArea);
  assert.match(hitArea[1], /content:""/);
  assert.match(hitArea[1], /position:absolute/);
  assert.match(hitArea[1], /top:-7px/);
  assert.match(hitArea[1], /bottom:-10px/);
  assert.match(hitArea[1], /left:-8px/);
  assert.match(hitArea[1], /right:-8px/);
  assert.match(hitArea[1], /background:transparent/);
  assert.doesNotMatch(css, /margin|padding/, "the hit area never changes layout");

  // The buttons keep their own look.
  assert.match(add.getAttribute("style") || "", /padding:\s*2px 0/);
  assert.match(hide.getAttribute("style") || "", /padding:\s*2px 0/);
  assert.doesNotMatch(add.getAttribute("style") || "", /position:/);

  add.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
  assert.equal(add.getAttribute("data-trace-pressed"), "1");
  add.dispatchEvent(new window.Event("pointerup", { bubbles: true }));
  assert.equal(add.hasAttribute("data-trace-pressed"), false);
  hide.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
  assert.equal(hide.getAttribute("data-trace-pressed"), "1");
  hide.dispatchEvent(new window.Event("pointercancel", { bubbles: true }));
  assert.equal(hide.hasAttribute("data-trace-pressed"), false);
});

function timedOverlay(marks, flagged) {
  return renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group' id='work_99877793'><h4 class='heading'><a href='/works/99877793'>Timed</a></h4></li></ol></body></html>",
    cache: { entries: {}, syncVersion: "v-timing" },
    beforeEval(win) {
      if (flagged) win.localStorage.setItem("traceDebugAddTiming", "1");
      win.console.info = () => {};
      Object.defineProperty(win, "performance", {
        configurable: true,
        value: {
          now: () => Date.now(),
          mark: (name) => { marks.push(name); },
          measure: (name) => ({ name, duration: 1 }),
        },
      });
    },
    sendMessage() {},
  });
}

test("library-overlay Add timing marks stay off without the debug flag", async () => {
  const marks = [];
  const window = await timedOverlay(marks, false);
  const button = window.document.querySelector("button[data-trace-quick-add]");
  button.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
  button.click();
  await sleep(10);
  assert.deepEqual(marks, []);
});

test("library-overlay Add timing marks each step with the debug flag", async () => {
  const marks = [];
  const window = await timedOverlay(marks, true);
  const button = window.document.querySelector("button[data-trace-quick-add]");
  button.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
  button.click();
  await sleep(10);
  assert.deepEqual(
    marks,
    ["press", "tap", "painted", "read", "sent"].map((name) => "trace-add:" + name),
  );
});

const COLLECTION_URL = "https://archiveofourown.org/collections/midwinter_letters_2026/works";

test("library-overlay marks stories on AO3 collection listings", async () => {
  const sent = [];
  const window = await renderOverlayListing({
    sessionMode: "kernel",
    url: COLLECTION_URL,
    html: loadFixture("ao3_collection_listing.html"),
    cache: { entries: {}, workPreferences: {}, syncVersion: "v-collection" },
    sendMessage(msg, cb) {
      sent.push(msg);
      if (typeof cb !== "function") return;
      if (msg.type === "TRACE_ACCOUNT_PROJECTION_GET") {
        cb({
          ok: true,
          snapshot: { state: "connected", reason: "none", canExecuteAuthenticated: true },
          projection: scopedOverlayCache({ entries: {}, workPreferences: {}, syncVersion: "v-collection" }),
        });
        return;
      }
      cb({ ok: true });
    },
  });

  const request = sent.find((m) => m.type === "TRACE_ACCOUNT_PROJECTION_GET");
  assert.deepEqual(plainJson(request.workKeys), ["ao3:99300001", "ao3:99300002", "ao3:99300003"]);
  for (const id of ["99300001", "99300002", "99300003"]) {
    const wrap = window.document.querySelector(`#work_${id} [data-trace-library-overlay-wrap]`);
    assert.ok(wrap, `work ${id} gets Trace's row`);
    assert.equal(wrap.getAttribute("data-trace-placement"), "ao3-action-row");
    assert.ok(wrap.querySelector("button[data-trace-quick-add]"), `work ${id} offers + Add to Trace`);
  }

  window.document.querySelector("#work_99300001 button[data-trace-quick-add]").click();
  window.document.querySelector("#work_99300002 button[data-trace-quick-add]").click();
  await sleep(80);
  const adds = sent.filter((m) => m.type === "TRACE_QUICK_ADD").map((m) => m.payload.item);
  assert.equal(adds.length, 2);
  assert.equal(adds[0].u, "https://archiveofourown.org/works/99300001", "the story's own address");
  assert.equal(adds[0].a, "Anonymous", "the byline, never the gift recipient");
  assert.equal(adds[1].u, "https://archiveofourown.org/works/99300002");
  assert.equal(adds[1].a, "Barton Letters, Ink (donwell_abbey)");
});

test("library-overlay leaves odd collection paths alone", async () => {
  const window = await renderOverlayListing({
    url: COLLECTION_URL,
    html:
      "<!doctype html><html><body><ol>" +
      "<li class='work blurb group' id='work_99300011'><h4 class='heading'><a href='/collections/a/b/works/99300011'>Nested</a></h4></li>" +
      "<li class='work blurb group' id='work_99300012'><h4 class='heading'><a href='/collections/midwinter_letters_2026/works/99300012/bookmarks'>Bookmarks</a></h4></li>" +
      "<li class='work blurb group' id='work_99300013'><h4 class='heading'><a href='/collections/midwinter_letters_2026/works/99300013/chapters/993000131'>Chapter</a></h4></li>" +
      "</ol></body></html>",
    cache: { entries: {}, syncVersion: "v-collection-odd" },
  });
  assert.equal(window.document.querySelectorAll("[data-trace-library-overlay-wrap]").length, 0);
});

function behindEntry(extra = {}) {
  return {
    entryId: "00000000-0000-4000-8000-000000300002",
    status: "CAUGHT_UP",
    readerStatus: "CAUGHT_UP",
    canonicalReaderStatus: "CAUGHT_UP",
    chapters: { current: 12, total: 15 },
    catchupState: "BEHIND",
    newChapterCount: 3,
    ...extra,
  };
}

test("library-overlay row badge shows and speaks new chapters", async () => {
  const window = await renderOverlayListing({
    url: COLLECTION_URL,
    html: loadFixture("ao3_collection_listing.html"),
    cache: {
      entries: {
        "ao3:99300002": behindEntry(),
        "ao3:99300003": {
          status: "CAUGHT_UP",
          readerStatus: "CAUGHT_UP",
          chapters: { current: 9, total: 24 },
          catchupState: "BEHIND",
          newChapterCount: 2,
          workMark: { kind: "hiatus", challenge: { kind: "chapter-count-changed", chapterDelta: 2 } },
        },
      },
      syncVersion: "v-behind",
    },
  });

  const lens = window.document.querySelector("#work_99300002 [data-trace-library-lens]");
  assert.ok(lens, "the collection row shows the In Library badge");
  assert.match(lens.textContent, /^Caught up\s*12\/15\s*\+3 new$/);
  const fresh = lens.querySelector("[data-trace-inline-new-chapters]");
  assert.equal(fresh.textContent, "+3 new");
  assert.match(fresh.getAttribute("style"), /color:\s*var\(--trace-page-ink\)/);
  assert.equal(lens.getAttribute("aria-label"), "Open Trace actions: Caught up, chapter 12 of 15, 3 new chapters");

  const marked = window.document.querySelector("#work_99300003 [data-trace-library-lens]");
  assert.match(marked.textContent, /^Caught up\s*9\/24\s*\+2 new\s*Hiatus$/);
  assert.equal(marked.querySelector("[data-trace-inline-work-mark-challenge]"), null, "one count, not two");
  assert.equal(marked.getAttribute("aria-label"), "Open Trace actions: Caught up, chapter 9 of 24, 2 new chapters, marked on hiatus");

  const css = window.document.querySelector("style[data-trace-listing-action-styles]").textContent;
  assert.ok(css.includes('[data-trace-placement="ao3-action-row"] > button[data-trace-library-lens]::before'), "the badge's tap area grows");
  assert.match(lens.getAttribute("style"), /padding:\s*2px 0/, "the badge keeps its look");
});

test("library-overlay row badge stays quiet without a new-chapter count", async () => {
  for (const extra of [{ catchupState: "UP", newChapterCount: 0 }, { newChapterCount: 0 }, { newChapterCount: undefined }]) {
    const window = await renderOverlayListing({
      html:
        "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99300021'>Quiet</a></h4></li></ol></body></html>",
      cache: { entries: { "ao3:99300021": behindEntry(extra) }, syncVersion: "v-quiet" },
    });
    const lens = window.document.querySelector("[data-trace-library-lens]");
    assert.equal(lens.querySelector("[data-trace-inline-new-chapters]"), null);
    assert.equal(lens.getAttribute("aria-label"), "Open Trace actions: Caught up, chapter 12 of 15");
  }
});

test("library-overlay shows no new chapters on a saved story", async () => {
  for (const status of ["SAVED", "PLANNING"]) {
    const window = await renderOverlayListing({
      html:
        "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99300031'>Just Saved</a></h4></li></ol></body></html>",
      cache: {
        entries: {
          "ao3:99300031": {
            entryId: "00000000-0000-4000-8000-000000300031",
            status,
            readerStatus: status,
            chapters: { current: 0, total: 20 },
            catchupState: "BEHIND",
            newChapterCount: 20,
          },
        },
        syncVersion: "v-saved-" + status,
      },
    });
    const lens = window.document.querySelector("[data-trace-library-lens]");
    assert.ok(lens);
    assert.equal(lens.querySelector("[data-trace-inline-new-chapters]"), null);
    assert.equal(lens.getAttribute("data-trace-new-chapters"), null);
    assert.doesNotMatch(lens.textContent, /new/i);
    assert.doesNotMatch(lens.getAttribute("aria-label"), /new chapter/i);

    const { surface } = openTraceLens(window);
    assert.doesNotMatch(surface.textContent || "", /new chapter/i);
    assert.equal(surface.querySelector("[data-trace-catchup-action]"), null);
  }
});

test("library-overlay hidden row names the story on one line", async () => {
  const title = "A Very Long Title About Snow, Letters, Shrubberies and Several Patient Gardeners at Longbourn";
  const window = await renderOverlayListing({
    mobile: true,
    html:
      `<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99300031'>${title}</a></h4></li></ol></body></html>`,
    cache: { entries: {}, workPreferences: { "ao3:99300031": { browsePreference: { hidden: true } } }, syncVersion: "v-hidden-title" },
  });
  const placeholder = window.document.querySelector("[data-trace-hidden-placeholder]");
  assert.equal(placeholder.textContent, `You hid ${title}·Show`);
  const label = placeholder.querySelector("[data-trace-hidden-label]");
  assert.match(label.getAttribute("style"), /text-overflow:\s*ellipsis/);
  assert.match(label.getAttribute("style"), /white-space:\s*nowrap/);
  assert.match(placeholder.getAttribute("style"), /calc\(12px\*/, "same 12 px grey line");
  const show = placeholder.querySelector("button[data-trace-hidden-action='undo']");
  assert.equal(show.textContent, "Show");
  assert.equal(show.getAttribute("aria-label"), `Show ${title} in this list again`);
});

function offlineOverlay(response) {
  const state = { online: false, sent: [] };
  const ready = renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group' id='work_99300041'><h4 class='heading'><a href='/works/99300041'>Tunnel Reading</a></h4></li></ol></body></html>",
    cache: { entries: {}, syncVersion: "v-offline" },
    beforeEval(win) {
      Object.defineProperty(win.navigator, "onLine", { configurable: true, get: () => state.online });
    },
    sendMessage(msg, cb) {
      state.sent.push(msg);
      if (typeof cb === "function") cb(typeof response === "function" ? response(msg) : response);
    },
  });
  return { state, ready };
}

test("library-overlay keeps an offline Add and sends it when back online", async () => {
  const { state, ready } = offlineOverlay({ ok: false, error: "unavailable" });
  const window = await ready;
  const button = window.document.querySelector("button[data-trace-quick-add]");
  button.click();
  await sleep(80);
  assert.equal(state.sent.filter((m) => m.type === "TRACE_QUICK_ADD").length, 0, "nothing is sent offline");
  assert.equal(button.textContent, "Will add when online");
  assert.equal(button.getAttribute("data-trace-quick-add-waiting"), "1");
  assert.equal(button.getAttribute("aria-label"), "Will add Tunnel Reading to Trace when you’re back online");
  assert.equal(button.disabled, false);
  button.click();
  await sleep(80);
  assert.equal(state.sent.filter((m) => m.type === "TRACE_QUICK_ADD").length, 0, "a second tap offline keeps waiting");
  assert.equal(button.textContent, "Will add when online");

  state.online = true;
  window.dispatchEvent(new window.Event("online"));
  await sleep(80);
  const adds = state.sent.filter((m) => m.type === "TRACE_QUICK_ADD");
  assert.equal(adds.length, 1, "the add goes once Safari is back online");
  assert.equal(adds[0].payload.item.t, "Tunnel Reading");
  assert.equal(button.textContent, "Couldn’t add· Trace didn’t answer");
  window.dispatchEvent(new window.Event("online"));
  await sleep(80);
  assert.equal(state.sent.filter((m) => m.type === "TRACE_QUICK_ADD").length, 1, "sent once");
});

test("library-overlay Add that fails offline waits instead of failing", async () => {
  const { state, ready } = offlineOverlay({ ok: false, error: "unavailable" });
  const window = await ready;
  state.online = true;
  const button = window.document.querySelector("button[data-trace-quick-add]");
  button.click();
  state.online = false;
  await sleep(80);
  assert.equal(state.sent.filter((m) => m.type === "TRACE_QUICK_ADD").length, 1);
  assert.equal(button.textContent, "Will add when online");
});

test("library-overlay failed Add keeps its reason through a redraw", async () => {
  const { state, ready } = offlineOverlay((msg) => (msg.type === "TRACE_QUICK_ADD" ? undefined : { ok: true }));
  const window = await ready;
  state.online = true;
  window.document.querySelector("button[data-trace-quick-add]").click();
  await sleep(80);
  let button = window.document.querySelector("button[data-trace-quick-add]");
  assert.equal(button.textContent, "Couldn’t add· Trace didn’t answer");
  assert.equal(button.getAttribute("aria-label"), "Couldn’t add Tunnel Reading: Trace didn’t answer. Tap to try again");
  window.__traceSetStorage({ libraryOverlayCache: { entries: {}, syncVersion: "v-offline-redraw" } });
  await sleep(150);
  button = window.document.querySelector("button[data-trace-quick-add]");
  assert.equal(button.textContent, "Couldn’t add· Trace didn’t answer", "still there after the list is drawn again");
  button.click();
  await sleep(80);
  assert.equal(state.sent.filter((m) => m.type === "TRACE_QUICK_ADD").length, 2, "the next tap tries again");
});

test("library-overlay full Library says so on the Add button", async () => {
  const { state, ready } = offlineOverlay((msg) => (msg.type === "TRACE_QUICK_ADD"
    ? { ok: false, error: "free_limit_reached", capacity: { blocked: true, prompt: true } }
    : { ok: true }));
  const window = await ready;
  state.online = true;
  const button = window.document.querySelector("button[data-trace-quick-add]");
  button.click();
  await sleep(80);
  assert.equal(button.textContent, "Library full");
  assert.ok(button.querySelector("svg circle"), "with an info glyph");
  assert.equal(button.getAttribute("aria-label"), "Library full. This story wasn’t added.");
  assert.equal(button.getAttribute("data-trace-capacity-blocked"), "1");
  assert.ok(window.document.querySelector("[data-trace-capacity-notice]"));
});

test("library-overlay Library full is not kept through a redraw, so Add can try again", async () => {
  let full = true;
  const { state, ready } = offlineOverlay((msg) => (msg.type === "TRACE_QUICK_ADD"
    ? (full
      ? { ok: false, error: "free_limit_reached", capacity: { blocked: true, prompt: true } }
      : undefined)
    : { ok: true }));
  const window = await ready;
  state.online = true;
  window.document.querySelector("button[data-trace-quick-add]").click();
  await sleep(80);
  assert.equal(window.document.querySelector("button[data-trace-quick-add]").getAttribute("data-trace-capacity-blocked"), "1");
  // The reader frees a place in the app; the list is drawn again.
  full = false;
  window.__traceSetStorage({ libraryOverlayCache: { entries: {}, syncVersion: "v-full-redraw" } });
  await sleep(150);
  const button = window.document.querySelector("button[data-trace-quick-add]");
  assert.equal(button.textContent, "+ Add to Trace");
  assert.equal(button.hasAttribute("data-trace-capacity-blocked"), false);
  button.click();
  await sleep(80);
  assert.equal(state.sent.filter((m) => m.type === "TRACE_QUICK_ADD").length, 2, "the tap after the redraw tries again");
});

async function askingListing(askWhenRead, reply = { ok: true }, entry = {}) {
  const entryId = "00000000-0000-4000-8000-000000012347";
  const messages = [];
  const projection = {
    entries: {
      "ao3:99812347": {
        status: "READING",
        readerStatus: "READING",
        canonicalReaderStatus: "READING",
        entryId,
        chapters: { current: 3, total: 3 },
        ...entry,
      },
    },
    workPreferences: {},
    syncVersion: "2026-12-21T09:00:00.000Z",
    capacity: null,
    ...(askWhenRead ? { askWhenRead } : {}),
  };
  const window = await renderOverlayListing({
    html:
      "<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/99812347'>Pride and Prejudice</a></h4></li></ol></body></html>",
    sessionMode: "kernel",
    sendMessage(msg, cb) {
      messages.push(msg);
      if (typeof cb !== "function") return;
      if (msg.type === "TRACE_ACCOUNT_PROJECTION_GET") {
        cb({ ok: true, snapshot: { state: "connected", reason: "none", canExecuteAuthenticated: true }, projection });
        return;
      }
      cb(msg.type === "TRACE_SET_READER_STATUS" ? reply : { ok: true });
    },
  });
  return { window, messages, entryId, projection };
}

test("listing asks when it was read when Trace said to", async () => {
  const { window, messages, entryId } = await askingListing({ "ao3:99812347": Date.now() + 60_000 });
  const { surface } = openTraceLens(window);
  surface.querySelector("[data-trace-status-choice='FINISHED']").click();

  const panel = surface.querySelector("[data-trace-status-question='FINISHED']");
  assert.ok(panel);
  assert.equal(window.document.getElementById(panel.getAttribute("aria-labelledby")).textContent, "When did you read it?");
  assert.equal(messages.some((message) => message.type === "TRACE_SET_READER_STATUS"), false);

  panel.querySelector("[data-trace-status-answer='year']").click();
  const sent = messages.filter((message) => message.type === "TRACE_SET_READER_STATUS");
  const now = new Date();
  const year = now.getMonth() === 0 ? now.getFullYear() - 1 : now.getFullYear();
  assert.deepEqual(JSON.parse(JSON.stringify(sent.at(-1).payload)), {
    workKey: "ao3:99812347",
    entryId,
    status: "FINISHED",
    readEarlier: { year },
  });
});

test("listing Cancel sends nothing", async () => {
  const { window, messages } = await askingListing({ "ao3:99812347": Date.now() + 60_000 });
  const { surface } = openTraceLens(window);
  surface.querySelector("[data-trace-status-choice='DROPPED']").click();
  surface.querySelector("[data-trace-status-question-cancel]").click();

  assert.equal(surface.querySelector("[data-trace-status-question]"), null);
  assert.equal(messages.some((message) => message.type === "TRACE_SET_READER_STATUS"), false);
});

test("listing saves straight away without a fresh answer from Trace", async () => {
  const { window, messages } = await askingListing(null);
  const { surface } = openTraceLens(window);
  surface.querySelector("[data-trace-status-choice='FINISHED']").click();

  assert.equal(surface.querySelector("[data-trace-status-question]"), null);
  const sent = messages.filter((message) => message.type === "TRACE_SET_READER_STATUS");
  assert.equal(sent.length, 1);
  assert.equal(Object.hasOwn(sent[0].payload, "readEarlier"), false);
});

test("listing says why a year answer was refused", async () => {
  const { window } = await askingListing({ "ao3:99812347": Date.now() + 60_000 }, { ok: false, error: "future_year" });
  const { surface } = openTraceLens(window);
  surface.querySelector("[data-trace-status-choice='FINISHED']").click();
  surface.querySelector("[data-trace-status-answer='before']").click();
  await sleep(20);

  const text = window.document.querySelector("[data-trace-action-surface]").textContent || "";
  assert.match(text, /That year hasn’t started yet/);
});

test("listing stops asking after any status change", async () => {
  const { window, messages } = await askingListing({ "ao3:99812347": Date.now() + 60_000 });
  openTraceLens(window);
  window.document.querySelector("[data-trace-action-surface] [data-trace-status-choice='PAUSED']").click();
  window.document.querySelector("[data-trace-action-surface] [data-trace-status-choice='FINISHED']").click();

  assert.equal(window.document.querySelector("[data-trace-status-question]"), null);
  assert.deepEqual(
    messages.filter((message) => message.type === "TRACE_SET_READER_STATUS").map((message) => message.payload.status),
    ["PAUSED", "FINISHED"],
  );
});

test("listing doesn't ask once Trace's answer has run out", async () => {
  const { window, messages } = await askingListing({ "ao3:99812347": Date.now() - 1 });
  const { surface } = openTraceLens(window);
  surface.querySelector("[data-trace-status-choice='FINISHED']").click();

  assert.equal(surface.querySelector("[data-trace-status-question]"), null);
  assert.equal(messages.filter((message) => message.type === "TRACE_SET_READER_STATUS").length, 1);
});

test("listing says a story is already Dropped", async () => {
  const { window } = await askingListing({ "ao3:99812347": Date.now() + 60_000 }, { ok: false, error: "already_dropped" });
  const { surface } = openTraceLens(window);
  surface.querySelector("[data-trace-status-choice='DROPPED']").click();
  surface.querySelector("[data-trace-status-answer='before']").click();
  await sleep(20);

  assert.match(window.document.querySelector("[data-trace-action-surface]").textContent || "",
    /This story is already Dropped\. Your answer wasn’t saved\./);
});

for (const [status, error, label] of [
  ["FINISHED", "already_finished", "Finished"],
  ["DROPPED", "already_dropped", "Dropped"],
]) {
  test(`listing shows ${label} when the story already was`, async () => {
    const { window } = await askingListing({ "ao3:99812347": Date.now() + 60_000 }, { ok: false, error });
    const { surface } = openTraceLens(window);
    surface.querySelector(`[data-trace-status-choice='${status}']`).click();
    surface.querySelector("[data-trace-status-answer='before']").click();
    await sleep(20);

    const badge = window.document.querySelector("[data-trace-library-lens]");
    assert.match(badge.textContent, new RegExp(label));
    assert.equal(badge.hasAttribute("data-trace-status-error"), false);
    const redrawn = window.document.querySelector("[data-trace-action-surface]");
    assert.equal(redrawn.querySelector(`[data-trace-status-choice='${status}']`).getAttribute("aria-checked"), "true");
    assert.match(redrawn.textContent, new RegExp(`already ${label}`));
  });
}

test("listing badge still says Update failed for a real failure", async () => {
  const { window } = await askingListing(null, { ok: false, error: "unavailable" });
  const { surface } = openTraceLens(window);
  surface.querySelector("[data-trace-status-choice='FINISHED']").click();
  await sleep(20);

  assert.match(window.document.querySelector("[data-trace-library-lens]").textContent, /Update failed/);
});

test("listing keeps the question open when the page gets focus", async () => {
  const { window, messages, projection } = await askingListing({ "ao3:99812347": Date.now() + 60_000 });
  const { surface } = openTraceLens(window);
  surface.querySelector("[data-trace-status-choice='FINISHED']").click();
  await sleep(20);
  surface.querySelector("[data-trace-status-answer='before']").focus();
  window.dispatchEvent(new window.Event("focus"));
  await sleep(150);

  const redrawn = window.document.querySelector("[data-trace-action-surface]");
  assert.notEqual(redrawn, surface);
  const choice = redrawn.querySelector("[data-trace-status-question='FINISHED'] [data-trace-status-answer='before']");
  assert.ok(choice);
  assert.equal(window.document.activeElement, choice);

  delete projection.askWhenRead;
  window.dispatchEvent(new window.Event("focus"));
  await sleep(150);
  assert.ok(window.document.querySelector("[data-trace-action-surface]"));
  assert.equal(window.document.querySelector("[data-trace-status-question]"), null);
  assert.equal(messages.some((message) => message.type === "TRACE_SET_READER_STATUS"), false);
});

const FINISHED_ENTRY = { status: "COMPLETED", readerStatus: "COMPLETED", canonicalReaderStatus: "FINISHED" };
const listingStatusSends = (messages) => messages.filter((message) => message.type === "TRACE_SET_READER_STATUS")
  .map((message) => plainJson(message.payload));

test("listing asks before a story leaves Finished", async () => {
  const { window, messages } = await askingListing(null, { ok: true }, FINISHED_ENTRY);
  const { surface } = openTraceLens(window);
  for (const [status, label] of [["SAVED", "Saved"], ["READING", "Reading"], ["CAUGHT_UP", "Caught up"], ["PAUSED", "Paused"], ["DROPPED", "Dropped"]]) {
    surface.querySelector(`[data-trace-status-choice='${status}']`).click();
    const panel = surface.querySelector(`[data-trace-status-question='${status}']`);
    assert.equal(window.document.getElementById(panel.getAttribute("aria-labelledby")).textContent, `Change Finished to ${label}?`);
    assert.deepEqual([...panel.querySelectorAll("button")].map((button) => button.textContent),
      ["Read it again", "I didn’t finish it", "Cancel"]);
    panel.querySelector("[data-trace-status-question-cancel]").click();
    assert.equal(surface.querySelector("[data-trace-status-question]"), null);
  }
  assert.deepEqual(listingStatusSends(messages), []);
});

for (const answer of ["readAgain", "didNotFinish"]) {
  test(`listing sends ${answer}`, async () => {
    const { window, messages, entryId } = await askingListing(null, { ok: true }, FINISHED_ENTRY);
    const { surface } = openTraceLens(window);
    surface.querySelector("[data-trace-status-choice='READING']").click();
    surface.querySelector(`[data-trace-status-answer='${answer}']`).click();
    assert.deepEqual(listingStatusSends(messages), [
      { workKey: "ao3:99812347", entryId, status: "READING", leaveFinished: answer },
    ]);
  });
}

test("listing Mark read keeps a Finished story Finished", async () => {
  const h = await markReadListing(
    { ...FINISHED_ENTRY, chapters: { current: 12, total: 80 }, newChapterCount: 68, workStatus: "wip" },
    { chapters: "80/90", complete: false },
  );
  openTraceLens(h.window);
  h.surface().querySelector("[data-trace-catchup-action] button").click();
  assert.equal(h.messages.at(-1).payload.patch.status, "FINISHED");
});

test("listing Mark read says when a story was Finished somewhere else", async () => {
  const h = await markReadListing(
    { chapters: { current: 12, total: 80 }, newChapterCount: 68, workStatus: "wip" },
    { chapters: "80/90", complete: false },
    { reply: { ok: false, error: "finished_elsewhere" } },
  );
  openTraceLens(h.window);
  h.surface().querySelector("[data-trace-catchup-action] button").click();
  assert.match(h.surface().textContent, /This story is Finished now\. Pick a status again to change it\./);
  assert.equal(h.surface().querySelector("[data-trace-status-selected='1']").getAttribute("data-trace-status-choice"), "FINISHED");
});
