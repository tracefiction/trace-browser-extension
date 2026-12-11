import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";

import { COPY_FOLDER, AO3_ORIGIN, lockedFileURL, lockedVersion } from "../../.trace-build/extension-runtime/keep-a-copy.mjs";
import {
  AO3_TURN_MESSAGE,
  Ao3Turns,
  KEEP_COPY_NATIVE,
  KEEP_COPY_PROTOCOL_VERSION,
  MAX_QUEUE_WORKS,
  NATIVE_DEFAULTS,
  NativeCopyHandoff,
  PART_BYTES,
  SIGNED_IN_EVERY_MS,
  SUBSCRIPTIONS_ASK_EVERY_MS,
  SUBSCRIPTION_PART_WORKS,
  TRANSFER_KEY,
  ackedIndex,
  partCount,
  readQueueAnswer,
  answerAo3Turn,
  historyTurn,
  installNativeKeepACopy,
  readerTab,
  tabRunner,
} from "../../.trace-build/extension-runtime/keep-a-copy-native.mjs";
import { ao3HeaderInTab, ao3HtmlDownloadOf, keepCopyFetchInTab, keepCopyPartInTab, keepCopyReleaseInTab, signedInInTab } from "../../.trace-build/extension-runtime/keep-a-copy-tab.mjs";
import { IndexedDbKeepStore } from "../../.trace-build/extension-runtime/keep-a-copy-store.mjs";
import { SETTLE_MAX_MS, WANT_MEMORY_MS } from "../../.trace-build/extension-runtime/keep-a-copy.mjs";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";

const NOW = Date.parse("2026-10-29T10:00:00Z");
const INBOX_MAX = 512 * 1_024;

function workPage(id, { updatedAt = "1761700000", restricted = false } = {}) {
  return `<html><body class="logged-out">` +
    `<ul class="work navigation actions"><li class="download"><button>Download</button><ul class="expandable secondary">` +
    `<li><a href="/downloads/${id}/Invented_work.epub?updated_at=${updatedAt}">EPUB</a></li></ul></li></ul>` +
    `<dl class="work meta group"><dd class="fandom tags"><ul><li><a class="tag" href="/tags/x/works">Invented Lanterns</a></li></ul></dd>` +
    `<dd class="chapters">3/10</dd></dl><div class="preface group"><h2 class="title heading">` +
    `${restricted ? '<img alt="(Restricted)" src="/images/lockblue.png" />' : ""}Invented work ${id}</h2>` +
    `<h3 class="byline heading"><a rel="author" href="/users/LucasLodge/pseuds/LucasLodge">Sample_Quill</a></h3></div></body></html>`;
}

function epub(size) {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i += 1) bytes[i] = (i * 31 + 7) & 0xff;
  bytes.set([0x50, 0x4b, 0x03, 0x04]);
  bytes.set(new TextEncoder().encode("mimetypeapplication/epub+zip"), 30);
  return bytes;
}

const workURL = (id) => `${AO3_ORIGIN}/works/${id}?view_adult=true`;
const fileURL = (id, updatedAt = "1761700000") => `${AO3_ORIGIN}/downloads/${id}/Invented_work.epub?updated_at=${updatedAt}`;
const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

const navigateURL = (id) => `${AO3_ORIGIN}/works/${id}/navigate`;
const LOGIN = Symbol("login");
const REDIRECT = Symbol("redirect");
const REFUSAL = "Sorry, you don't have permission to access the page you were trying to reach.";

function chapterIndex(id, { chapters = [["998000101", "2026-10-01"]], signedIn = true } = {}) {
  return `<html><body class="${signedIn ? "logged-in" : "logged-out"}"><h2 class="heading">Chapter Index for <a href="/works/${id}">Invented work ${id}</a>` +
    ` by <a rel="author" href="/users/LucasLodge/pseuds/LucasLodge">Sample_Quill</a></h2><ol class="chapter index group" role="navigation">` +
    chapters.map(([cid, date], i) => `<li><a href="/works/${id}/chapters/${cid}">${i + 1}. Chapter</a> <span class="datetime">(${date})</span></li>`).join("") + "</ol></body></html>";
}

function ao3(routes) {
  const requests = [];
  const modes = [];
  const redirects = [];
  const fetchImpl = async (url, init = {}) => {
    requests.push(String(url));
    modes.push(init.credentials);
    redirects.push(init.redirect);
    assert.ok(init.credentials !== "include" || !/\/works\/[0-9]+(?:[?#]|$|\/chapters\/)/.test(String(url)), `${url} read signed in`);
    const body = routes[String(url)];
    if (body === undefined) return new Response("<h2>Error 404</h2>", { status: 404, headers: { "content-type": "text/html" } });
    if (body === REDIRECT) {
      if (init.redirect === "manual") return { type: "opaqueredirect", status: 0, url: String(url), headers: new Headers(), body: null };
      // AO3 refusing a story it hides to a signed-in reader: its home page, with the refusal shown there.
      if (/\/navigate$/.test(String(url))) {
        requests.push(`${AO3_ORIGIN}/`);
        const home = new Response(`<body class="logged-in"><div class="flash error">${REFUSAL}</div><div id="main" class="splash"></div></body>`,
          { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
        Object.defineProperty(home, "url", { value: `${AO3_ORIGIN}/` });
        return home;
      }
      return fetchImpl(String(url).replace(/\/(?:navigate|chapters\/.*)$|\/downloads\/([0-9]+)\/.*$/, "").replace(/\/downloads\/([0-9]+)$/, "/works/$1"), init);
    }
    if (body === LOGIN || (typeof body === "string" && init.credentials !== "include" && body.includes('alt="(Restricted)"'))) {
      const login = new Response('<body class="logged-out"><form action="/users/login" method="post"></form></body>', { status: 200, headers: { "content-type": "text/html" } });
      Object.defineProperty(login, "url", { value: `${AO3_ORIGIN}/users/login?restricted=true` });
      return login;
    }
    return typeof body === "string"
      ? new Response(body, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } })
      : new Response(body, { status: 200, headers: { "content-type": "application/epub+zip" } });
  };
  return { requests, modes, redirects, fetchImpl };
}

function fakeApp({ works = [], enabled = true, drop = () => false, refuseBegin = false, stoppedUntil = null, locked = true, offered = undefined } = {}) {
  const app = { messages: [], transfers: new Map(), completed: new Set(), saved: [], skipped: [], aborted: [], works, enabled, stoppedUntil, locked, offered,
    leases: [], unlocks: [], leaseHeld: false, appHoldsAO3: false, disabledBegin: false };
  app.send = async (message) => {
    if (message.type === KEEP_COPY_NATIVE.lock) {
      app.leases.push(message);
      if (app.disabledBegin) return { ok: false, error: "disabled" };
      if (app.oldHandler) return { type: "error", status: "error", error: "unknown_message_type", receivedType: message.type };
      if (app.appHoldsAO3 || app.leaseHeld) return { ok: true, granted: false, until: 0 };
      app.leaseHeld = true;
      return { ok: true, granted: true, lease: NOW + app.leases.length };
    }
    if (message.type === KEEP_COPY_NATIVE.unlock) { app.unlocks.push(message); app.leaseHeld = false; return { ok: true }; }
    app.messages.push(message);
    assert.equal(message.protocolVersion, 2);
    assert.ok(JSON.stringify(message).length < INBOX_MAX, `${message.type} is over the inbox's 512 KiB`);
    const answer = await respond(message);
    return drop(message, app) ? null : answer;
  };
  const respond = async (message) => {
    if (message.transferId && app.completed.has(message.transferId) && message.type !== KEEP_COPY_NATIVE.abort) {
      return { ok: true, transferId: message.transferId, saved: true };
    }
    if (app.hold && message.type === KEEP_COPY_NATIVE.part) await app.hold;
    switch (message.type) {
      case KEEP_COPY_NATIVE.queue:
        return { ok: true, enabled: app.enabled, format: "epub", locked: app.locked, ...(app.offered ? { offered: app.offered } : {}), works: app.works,
          ...(app.stoppedUntil === null ? {} : { stoppedUntil: app.stoppedUntil, stopReason: app.stopReason ?? "challenge" }) };
      case KEEP_COPY_NATIVE.begin: {
        if (refuseBegin) return { ok: false, error: "not_wanted" };
        if (app.disabledBegin) return { ok: false, error: "disabled" };
        const known = app.transfers.get(message.transferId);
        if (!known) app.transfers.set(message.transferId, { begin: message, parts: [] });
        return { ok: true, transferId: message.transferId, nextIndex: known ? known.parts.length : 0 };
      }
      case KEEP_COPY_NATIVE.part: {
        const transfer = app.transfers.get(message.transferId);
        if (!transfer) return { ok: false, error: "unknown_transfer" };
        if (message.index === transfer.parts.length) transfer.parts.push(Buffer.from(message.base64, "base64"));
        return { ok: true, transferId: message.transferId, nextIndex: transfer.parts.length };
      }
      case KEEP_COPY_NATIVE.end: {
        const transfer = app.transfers.get(message.transferId);
        const bytes = Buffer.concat(transfer.parts);
        if (bytes.length !== transfer.begin.byteLength || sha(bytes) !== transfer.begin.sha256) return { ok: false, error: "checksum_mismatch" };
        app.saved.push({ workId: transfer.begin.workId, updatedAt: transfer.begin.updatedAt, fileName: transfer.begin.fileName, format: transfer.begin.format, bytes });
        app.transfers.delete(message.transferId);
        app.completed.add(message.transferId);
        return { ok: true, transferId: message.transferId, saved: true };
      }
      case KEEP_COPY_NATIVE.abort:
        app.aborted.push(message);
        app.transfers.delete(message.transferId);
        return { ok: true };
      case KEEP_COPY_NATIVE.skipped:
        app.skipped.push(message);
        return { ok: true };
      case KEEP_COPY_NATIVE.signedIn:
        return app.ignoresSignedIn ? null : { ok: true };
      // As the app's Safari handler does (TraceKeepACopySubscriptionsInbox): an older app knows neither.
      case KEEP_COPY_NATIVE.subscriptions:
        return app.reading === undefined ? { type: "error", status: "error", error: "unknown_message_type" } : { ok: true, read: app.reading };
      case KEEP_COPY_NATIVE.subscriptionsRead: {
        if (app.reading === undefined) return { type: "error", status: "error", error: "unknown_message_type" };
        if (!app.reading) return { ok: false, error: "off" };
        if (app.loseParts > 0) { app.loseParts -= 1; return null; }
        const held = message.part === 0 ? { readAt: message.readAt, parts: message.parts, workIds: [] } : app.held;
        if (!held || held.readAt !== message.readAt || held.parts !== message.parts) { app.held = null; return { ok: false, error: "out_of_order" }; }
        held.workIds.push(...message.workIds);
        if (message.part + 1 < message.parts) { app.held = held; return { ok: true, nextPart: message.part + 1 }; }
        app.held = null;
        app.subscriptionReads = [...(app.subscriptionReads ?? []), { readAt: held.readAt, workIds: [...new Set(held.workIds)] }];
        return { ok: true, saved: true };
      }
      default:
        return null;
    }
  };
  return app;
}

const TAB = { id: 7, windowId: 1, incognito: false, workId: null };

async function until(ready, what, step = async () => undefined) {
  for (const started = Date.now(); !(await ready()); await new Promise((resolve) => setTimeout(resolve, 10))) {
    if (Date.now() - started > 10_000) assert.fail(`still waiting: ${what}`);
    await step();
  }
}

function harness({ app, site, store = new IndexedDbKeepStore(new IDBFactory(), IDBKeyRange), tab = TAB, turns }) {
  const box = { now: NOW, store, site, app, partReads: [], tab };
  let ids = 0;
  const realFetch = globalThis.fetch;
  box.handoff = new NativeCopyHandoff({
    native: { send: (message) => app.send(structuredClone(message)) },
    tabs: {
      find: async () => box.tab,
      async run(tabId, func, args) {
        box.ran = [...(box.ran ?? []), tabId];
        if (box.scriptFails) return undefined;
        if (func === keepCopyPartInTab) box.partReads.push(args[1]);
        if (func === ao3HeaderInTab) return box.header ?? null;
        globalThis.fetch = site.fetchImpl;
        try {
          const result = structuredClone(await func(...args));
          return box.answerLost ? null : result;
        } finally {
          globalThis.fetch = realFetch;
        }
      },
    },
    store,
    clock: { now: () => box.now },
    random: () => 0,
    newId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`,
    sleep: () => new Promise((resolve) => setTimeout(resolve, 5)),
    ...(turns ? { turns } : {}),
  });
  box.drain = async (max = 200) => {
    for (let i = 0; i < max; i += 1) {
      const wait = await box.handoff.engine.tick();
      if (wait === null) return;
      box.now += wait;
    }
  };
  return box;
}

test("the app's queue is read strictly and a bad one fetches nothing", () => {
  assert.deepEqual(readQueueAnswer({ ok: true, enabled: true, works: [{ workId: "99800011", reason: "locked" }] }), {
    enabled: true, format: "epub", works: [{ workId: "99800011", have: null, pace: "check", reason: "locked" }], stopped: null, locked: false, offered: null,
  });
  const told = readQueueAnswer({ ok: true, enabled: true, locked: true, offered: ["html", "pdf"], works: [] });
  assert.equal(told.locked, true);
  assert.deepEqual(told.offered, ["html", "pdf"]);
  assert.deepEqual(readQueueAnswer({ ok: true, enabled: true, works: [], stoppedUntil: 9_000, stopReason: "challenge" }).stopped,
    { code: "challenge", until: 9_000 });
  assert.deepEqual(readQueueAnswer({ ok: true, enabled: true, works: [], stoppedUntil: 9_000, stopReason: "?" }).stopped,
    { code: "forbidden", until: 9_000 }, "an unknown reason still stops");
  assert.deepEqual(readQueueAnswer({ ok: true, enabled: true, works: [], stoppedUntil: 9_000, stopReason: "format_off" }).stopped,
    { code: "format_off", until: 9_000 }, "the app's stop for a format AO3 does not offer is taken as that");
  assert.deepEqual(readQueueAnswer({ ok: true, enabled: false, works: [{ workId: "99800011", reason: "locked" }] }).works, []);
  for (const bad of [
    null,
    { ok: false },
    { ok: true },
    { ok: true, enabled: true, format: "docx", works: [] },
    ...["azw3", "mobi", "pdf", "html"].map((format) => ({ ok: true, enabled: true, format, works: [] })),
    { ok: true, enabled: true, works: [{ workId: "0", reason: "locked" }] },
    { ok: true, enabled: true, works: [{ workId: "99800011", reason: "public" }] },
    { ok: true, enabled: true, works: [{ workId: "99800011", reason: "refused", have: "yesterday" }] },
    { ok: true, enabled: true, works: [{ workId: "99800011", reason: "refused", url: "https://example.invalid/x.epub", pace: "now" }] },
    { ok: true, enabled: true, works: Array.from({ length: MAX_QUEUE_WORKS + 1 }, (_, i) => ({ workId: String(i + 1), reason: "locked" })) },
    { ok: true, enabled: true, works: [], stoppedUntil: "soon" },
    { ok: true, enabled: true, works: [], locked: "yes" },
    { ok: true, enabled: true, works: [], offered: "html" },
    { ok: true, enabled: true, works: [], offered: ["html", "exe"] },
  ]) assert.equal(readQueueAnswer(bad), null, JSON.stringify(bad)?.slice(0, 80));
  assert.equal(ackedIndex({ ok: true, transferId: "t", nextIndex: 3 }, "t", 3), 3);
  assert.equal(ackedIndex({ ok: true, transferId: "t", nextIndex: 4 }, "t", 3), null);
  assert.equal(ackedIndex({ ok: true, transferId: "other", nextIndex: 1 }, "t", 3), null);
  assert.equal(partCount(1), 1);
  assert.equal(partCount(PART_BYTES * 2 + 1), 3);
});

const htmlDownload = (id) => `<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Strict//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-strict.dtd">
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="en" lang="en">
<head>
  <meta charset="utf-8" />
  <title>Invented work ${id} - Sample_Quill - Invented Lanterns</title>
</head>
<body>
<div id="preface">
  <h2 class="toc-heading">Preface</h2>
  <p class="message">
    <b>Invented work ${id}</b><br />
    Posted originally on the <a href="https://archiveofourown.org/">Archive of Our Own</a> at <a href="https://archiveofourown.org/works/${id}">https://archiveofourown.org/works/${id}</a>.
  </p>
  <div class="meta"><h1>Invented work ${id}</h1><div class="byline">by <a rel="author" href="https://archiveofourown.org/users/LucasLodge/pseuds/LucasLodge">Sample_Quill</a></div></div>
</div>
<div id="chapters" class="userstuff">
    <h2 class="toc-heading">Invented work ${id}</h2>
    <div class="userstuff"><p>Invented text.</p></div>
</div>
<div id="afterword"><h2 class="toc-heading">Afterword</h2></div>
</body>
</html>
`;
const htmlOnlyPage = (id) => workPage(id).replace(`/downloads/${id}/Invented_work.epub?updated_at=1761700000">EPUB`, `/downloads/${id}/Invented_work.html?updated_at=1761700000">HTML`);
const htmlURL = (id, updatedAt = "1761700000") => `${AO3_ORIGIN}/downloads/${id}/Invented_work.html?updated_at=${updatedAt}`;

test("messages are protocol 2 and the app decides on locked works", () => {
  assert.equal(KEEP_COPY_PROTOCOL_VERSION, 2);
  assert.equal(NATIVE_DEFAULTS.locked, false);
});

test("app setting off skips a listed locked work as locked", async () => {
  const site = ao3({ [navigateURL("99800041")]: chapterIndex("99800041") });
  const app = fakeApp({ works: [{ workId: "99800041", reason: "locked", pace: "reader" }], locked: false });
  const box = harness({ app, site });
  await box.handoff.askQueue(true);
  await box.drain();
  assert.deepEqual(site.requests, []);
  assert.deepEqual(app.skipped.map(({ workId, code }) => ({ workId, code })), [{ workId: "99800041", code: "locked" }]);
  assert.deepEqual(app.messages.filter((message) => message.type === KEEP_COPY_NATIVE.begin), []);
});

test("app setting off costs a refused locked work one page", async () => {
  const site = ao3({ [workURL("99800042")]: workPage("99800042", { restricted: true }), [navigateURL("99800042")]: chapterIndex("99800042") });
  const app = fakeApp({ works: [{ workId: "99800042", reason: "refused", pace: "reader" }], locked: false });
  const box = harness({ app, site });
  await box.handoff.askQueue(true);
  await box.drain();
  assert.deepEqual(site.requests, [workURL("99800042")]);
  assert.deepEqual(site.modes, ["omit"]);
  assert.deepEqual(app.skipped.map(({ code }) => code), ["locked"]);
});

test("a refused work behind an adult notice is copied", async () => {
  const chapter = `${AO3_ORIGIN}/works/99800043/chapters/998000201`;
  const notice = '<html><body class="logged-out"><form id="new_user_session_small" action="/users/login?return_to=%2Fworks%2F99800043" method="post"></form>' +
    '<h2 class="landmark heading">Adult Content Warning</h2><p class="caution notice">This work could have adult content.</p>' +
    '<a href="/works/99800043/chapters/998000201?view_adult=true">Yes, Continue</a></body></html>';
  const site = ao3({ [`${chapter}?view_adult=true`]: workPage("99800043"), [fileURL("99800043")]: epub(2_000) });
  const fetchImpl = site.fetchImpl;
  site.fetchImpl = async (url, init) => {
    if (String(url) !== workURL("99800043")) return fetchImpl(url, init);
    site.requests.push(String(url));
    site.modes.push(init.credentials);
    const answer = new Response(notice, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
    Object.defineProperty(answer, "url", { value: chapter });
    return answer;
  };
  const app = fakeApp({ works: [{ workId: "99800043", reason: "refused", pace: "reader" }], locked: false });
  const box = harness({ app, site });
  await box.handoff.askQueue(true);
  await box.drain();
  assert.deepEqual(site.requests, [workURL("99800043"), `${chapter}?view_adult=true`, fileURL("99800043")]);
  assert.deepEqual(site.modes, ["omit", "omit", "omit"]);
  assert.deepEqual(app.skipped, []);
  assert.equal(app.saved.length, 1);
});

test("a locked work's file that lands on sign-in is no download", async () => {
  const lockedFile = lockedFileURL("99800044", "Invented work 99800044", "epub", lockedVersion({ chapters: 1, latestAt: Date.parse("2026-10-01T00:00:00Z") / 1_000 }));
  const site = ao3({ [navigateURL("99800044")]: chapterIndex("99800044"), [lockedFile]: LOGIN });
  const app = fakeApp({ works: [{ workId: "99800044", reason: "locked", pace: "reader" }] });
  const box = harness({ app, site });
  await box.handoff.askQueue(true);
  await box.drain();
  assert.deepEqual(site.requests, [navigateURL("99800044"), lockedFile]);
  assert.deepEqual(site.modes, ["include", "omit"]);
  assert.deepEqual(app.skipped.map(({ workId, code }) => ({ workId, code })), [{ workId: "99800044", code: "no_download" }]);
});

test("turning locked on uses the app's pace", async () => {
  const version = lockedVersion({ latestAt: Date.parse("2026-10-20T00:00:00Z") / 1_000, chapters: 1 });
  const routes = {};
  for (const id of ["99800061", "99800062"]) {
    routes[navigateURL(id)] = chapterIndex(id, { chapters: [[`${id}1`, "2026-10-20"]] });
    routes[lockedFileURL(id, `Invented work ${id}`, "epub", version)] = epub(1_000);
  }
  const site = ao3(routes);
  const app = fakeApp({ works: [{ workId: "99800061", reason: "locked" }, { workId: "99800062", reason: "locked" }], locked: false });
  const box = harness({ app, site });
  await box.handoff.askQueue(true);
  await box.drain();
  assert.deepEqual(site.requests, []);
  assert.deepEqual(app.skipped.map(({ code }) => code), ["locked", "locked"]);

  box.now += 60_000;
  app.locked = true;
  await box.handoff.askQueue(true);
  const asked = [];
  for (let i = 0; i < 200; i += 1) {
    const before = site.requests.length;
    const wait = await box.handoff.engine.tick();
    for (const url of site.requests.slice(before)) if (url.endsWith("/navigate")) asked.push(box.now);
    if (wait === null) break;
    box.now += wait;
  }
  assert.equal(asked.length, 2, "both are read now that the app says so, though each was settled within the day");
  assert.ok(asked[1] - asked[0] >= 30_000, `the second was read ${asked[1] - asked[0]} ms after the first, at the reader's pace`);
  assert.equal(app.saved.length, 2);
});

test("a refused work with only HTML is handed over as HTML", async () => {
  const page = htmlDownload("99800043");
  const site = ao3({ [workURL("99800043")]: htmlOnlyPage("99800043"), [htmlURL("99800043")]: page });
  const app = fakeApp({ works: [{ workId: "99800043", reason: "refused", pace: "reader" }] });
  const box = harness({ app, site });
  await box.handoff.askQueue(true);
  await box.drain();
  await until(async () => app.saved.length === 1, "the HTML file handed over");
  assert.deepEqual(site.requests, [workURL("99800043"), htmlURL("99800043")]);
  assert.deepEqual(site.modes, ["omit", "omit"]);
  const begin = app.messages.find((message) => message.type === KEEP_COPY_NATIVE.begin);
  assert.equal(begin.format, "html");
  assert.equal(begin.fileName.endsWith("(99800043).html"), true);
  assert.equal(app.saved[0].format, "html");
  assert.equal(app.saved[0].bytes.toString("utf8"), page);
});

test("format stop is lifted only by a new Download menu", async () => {
  const neither = workPage("99800048").replace(`/downloads/99800048/Invented_work.epub?updated_at=1761700000">EPUB`, `/downloads/99800048/Invented_work.pdf?updated_at=1761700000">PDF`);
  const site = ao3({ [workURL("99800048")]: neither });
  const app = fakeApp({ works: [{ workId: "99800048", reason: "refused" }] });
  const box = harness({ app, site });
  await box.handoff.askQueue(true);
  await box.handoff.engine.tick();
  assert.deepEqual(site.requests, [workURL("99800048")]);
  assert.equal((await box.handoff.engine.view()).stopped?.code, "format_off");

  box.now += 60_000;
  app.offered = ["epub"];
  await box.handoff.askQueue(true);
  assert.equal((await box.handoff.engine.view()).stopped?.code, "format_off");
  assert.notEqual(await box.handoff.engine.tick(), 0);
  assert.deepEqual(site.requests, [workURL("99800048")], "nothing more is asked until the six hours are over");
});

test("AO3's HTML download over 32 MiB is never handed over", async () => {
  const whole = htmlDownload("99800047");
  const page = whole.replace("<p>Invented text.</p>", `<p>${"a".repeat(33_554_432 - whole.length + 1)}</p><p>Invented text.</p>`);
  assert.equal(Buffer.byteLength(page) > 33_554_432, true);
  const site = ao3({ [workURL("99800047")]: htmlOnlyPage("99800047"), [htmlURL("99800047")]: page });
  const app = fakeApp({ works: [{ workId: "99800047", reason: "refused", pace: "reader" }] });
  const box = harness({ app, site });
  await box.handoff.askQueue(true);
  for (let i = 0; i < 3; i += 1) box.now += (await box.handoff.engine.tick()) ?? 0;
  assert.deepEqual(app.messages.filter((message) => message.type === KEEP_COPY_NATIVE.begin), []);
  assert.equal(app.skipped.length, 1);
  assert.equal(app.skipped[0].code, "too_large", "over the HTML limit, though under the 50 MiB EPUB one");
});

test("non-AO3 or partial HTML is not handed over", async () => {
  const cases = {
    "a waiting page": "<!DOCTYPE html><html><head><title>Archive of Our Own</title></head><body><h1>You are in a queue</h1></body></html>",
    "another work's download": htmlDownload("99800099"),
    "a download cut short": htmlDownload("99800044").slice(0, -40),
    "a download with no chapter's text": htmlDownload("99800044").replace('<div class="userstuff"><p>Invented text.</p></div>', ""),
    "a page of the site": `<html><body><div id="outer"><div id="main">${htmlDownload("99800044").replace(/^[\s\S]*<body>|<\/body>[\s\S]*$/g, "")}</div></div></body></html>`,
  };
  for (const [what, body] of Object.entries(cases)) {
    const site = ao3({ [workURL("99800044")]: htmlOnlyPage("99800044"), [htmlURL("99800044")]: body });
    const app = fakeApp({ works: [{ workId: "99800044", reason: "refused", pace: "reader" }] });
    const box = harness({ app, site });
    await box.handoff.askQueue(true);
    for (let i = 0; i < 3; i += 1) box.now += (await box.handoff.engine.tick()) ?? 0;
    assert.deepEqual(app.messages.filter((message) => message.type === KEEP_COPY_NATIVE.begin), [], what);
    assert.deepEqual(app.skipped.map(({ code }) => code), ["not_a_file"], what);
  }
});

test("locked HTML-only work reads its Chapter Index, then HTML", async () => {
  const version = lockedVersion({ chapters: 1, latestAt: Date.parse("2026-10-01T00:00:00Z") / 1_000 });
  const lockedHtml = lockedFileURL("99800045", "Invented work 99800045", "html", version);
  const page = htmlDownload("99800045");
  const site = ao3({ [navigateURL("99800045")]: chapterIndex("99800045"), [lockedHtml]: page });
  const app = fakeApp({ works: [{ workId: "99800045", reason: "locked", pace: "reader" }], offered: ["html"] });
  const box = harness({ app, site });
  await box.handoff.askQueue(true);
  await box.drain();
  await until(async () => app.saved.length === 1, "the locked HTML file handed over");
  assert.deepEqual(site.requests, [navigateURL("99800045"), lockedHtml]);
  assert.deepEqual(site.modes, ["include", "omit"]);
  assert.equal(app.saved[0].format, "html");
  assert.equal(app.saved[0].updatedAt, version);
  const later = fakeApp({ works: [{ workId: "99800046", reason: "locked", pace: "reader" }], offered: ["epub", "html"] });
  const lockedEpub = lockedFileURL("99800046", "Invented work 99800046", "epub", version);
  const again = harness({ app: later, site: ao3({ [navigateURL("99800046")]: chapterIndex("99800046"), [lockedEpub]: epub(2_000) }) });
  await again.handoff.askQueue(true);
  await again.drain();
  await until(async () => later.saved.length === 1, "the locked EPUB handed over");
  assert.equal(later.saved[0].format, "epub");
});

test("the queue uses the same HTML check as the reader's tab", () => {
  const source = (fn) => fn.toString().replace(/\s+/g, "");
  const own = source(ao3HtmlDownloadOf).replace(/^function[a-zA-Z0-9]*/, "");
  assert.ok(source(keepCopyFetchInTab).includes(own), "keepCopyFetchInTab carries ao3HtmlDownloadOf as it is");
  const page = htmlDownload("99800047");
  assert.equal(ao3HtmlDownloadOf(page.slice(0, 262_144), page.slice(-1_024)), "99800047");
  assert.equal(ao3HtmlDownloadOf(page.slice(0, 262_144), page.slice(-1_024, -40)), null);
});

test("a stop the app hit holds this extension too", async () => {
  const file = epub(1_000);
  const site = ao3({ [workURL("99800031")]: workPage("99800031"), [fileURL("99800031")]: file });
  const app = fakeApp({ works: [{ workId: "99800031", reason: "refused", pace: "reader" }], stoppedUntil: 0 });
  const box = harness({ app, site });
  app.stoppedUntil = box.now + 60 * 60_000;
  await box.handoff.askQueue(true);
  assert.equal(await box.handoff.engine.tick() > 59 * 60_000, true);
  assert.deepEqual(site.requests, []);
  assert.equal((await box.handoff.engine.view()).stopped.code, "challenge");
  box.now += 60 * 60_000 + 1;
  await box.drain();
  assert.deepEqual(site.requests, [workURL("99800031"), fileURL("99800031")]);
});

test("an old shared slow-down is cut to 15 minutes once", async () => {
  const store = new IndexedDbKeepStore(new IDBFactory(), IDBKeyRange);
  const app = fakeApp({ works: [{ workId: "99800091", reason: "refused", pace: "reader" }], stoppedUntil: 0 });
  const site = ao3({});
  const old = harness({ app, site, store });
  await old.handoff.askQueue(true);
  const stored = await store.read("");
  stored.pacer.rules = 2;
  stored.pacer.stopped = { code: "slow_down", until: NOW + 60 * 60_000 };
  await store.write(stored, new Set(), "");
  app.stoppedUntil = NOW + 60 * 60_000;
  app.stopReason = "slow_down";
  const box = harness({ app, site, store });
  await box.handoff.askQueue(true);
  assert.equal((await box.handoff.engine.view()).stopped.until, NOW + 15 * 60_000);
  box.now += 60_000;
  await box.handoff.engine.tick();
  await box.handoff.askQueue(true);
  assert.equal((await box.handoff.engine.view()).stopped.until, NOW + 60 * 60_000, "after that, a shared hour is AO3's");
});

test("Keep a Copy and a History import take turns at AO3, with the gap", async () => {
  const app = fakeApp({ works: [] });
  let now = NOW;
  const turns = new Ao3Turns({ send: (message) => app.send(structuredClone(message)) }, { now: () => now });
  const history = historyTurn(turns);
  let keep = await turns.take("keep", 30);
  assert.equal(keep.answer.granted, true);
  assert.equal(await history.take(), NOW + 30_000, "History waits for Keep a Copy's request");
  now += 5_000;
  turns.release(keep.token, null);
  assert.equal(await history.take(), now + 6_000, "and for the gap after it");
  now += 6_000;
  assert.equal(await history.take(), null);
  assert.deepEqual(await turns.take("keep", 30), { answer: { ok: true, granted: false, until: now + 30_000 }, token: null }, "Keep a Copy waits for History's request");
  history.give({ code: "slow_down", until: now + 60_000 });
  assert.deepEqual(app.unlocks.at(-1), { type: KEEP_COPY_NATIVE.unlock, protocolVersion: 2, lease: NOW + 2, slowedUntil: now + 60_000 });
  assert.equal((await turns.take("keep", 30)).answer.granted, false);
  now += 6_000;
  keep = await turns.take("keep", 30);
  assert.equal(keep.answer.granted, true);
  turns.release(keep.token, null);
  now += 6_000;
  assert.equal(await history.take(), null);
  now += 31_000;
  app.leaseHeld = false;
  keep = await turns.take("keep", 30);
  assert.equal(keep.answer.granted, true, "a turn never handed back runs out");
  history.give(null);
  assert.equal(await turns.take("history", 30).then(({ answer }) => answer.granted), false, "and a late hand-back frees only its own turn");
  turns.release(keep.token, null);
  app.disabledBegin = true;
  now += 6_000;
  assert.equal(await history.take(), null, "with Keep a Copy off, History reads as it always has");
});

test("History waits when the app doesn't answer, unless it never has", async () => {
  const app = fakeApp({ works: [] });
  let now = NOW;
  const send = (message) => (app.silent ? Promise.resolve(null) : app.send(structuredClone(message)));
  app.silent = true;
  const fresh = historyTurn(new Ao3Turns({ send }, { now: () => now }));
  assert.equal(await fresh.take(), null, "no app: History reads as in 1.0.8");
  const turns = new Ao3Turns({ send }, { now: () => now });
  const history = historyTurn(turns);
  app.silent = false;
  assert.equal(await history.take(), null);
  history.give(null);
  now += 6_000;
  app.silent = true;
  assert.equal(await history.take(), now + 6_000, "an app that has answered before is waited for");
  assert.equal(await history.take(), now + 6_000);
  assert.equal(await history.take(), null, "a third silence in a row: History goes ahead as in 1.0.8");
  app.silent = false;
  now += 6_000;
  assert.equal(await history.take(), null);
  history.give(null);
  now += 6_000;
  app.silent = true;
  assert.equal(await history.take(), now + 6_000, "an answer starts the count again");
});

test("a story's summary lookup takes its turn at AO3 too", async () => {
  const app = fakeApp({ works: [] });
  let now = NOW;
  const turns = new Ao3Turns({ send: (message) => app.send(structuredClone(message)) }, { now: () => now });
  const ask = (fields, tab = 7) => answerAo3Turn(turns, { type: AO3_TURN_MESSAGE, ...fields }, now, tab);
  const keep = await turns.take("keep", 30);
  assert.deepEqual(await ask({ action: "take" }), { ok: true, wait: 30_000 });
  turns.release(keep.token, null);
  now += 6_000;
  const first = await ask({ action: "take" });
  assert.equal(first.turn, true);
  assert.equal(typeof first.token, "number");
  assert.deepEqual(await ask({ action: "give", token: first.token, status: 429, retryAfter: "120", cfMitigated: null }), { ok: true });
  assert.deepEqual(app.unlocks.at(-1).slowedUntil, now + 120_000);
  now += 6_000;
  let turn = await ask({ action: "take" });
  await ask({ action: "give", token: turn.token, status: 403, retryAfter: null, cfMitigated: null });
  assert.deepEqual([app.unlocks.at(-1).stoppedUntil, app.unlocks.at(-1).stopReason], [now + 15 * 60_000, "forbidden"]);
  now += 6_000;
  turn = await ask({ action: "take" });
  await ask({ action: "give", token: turn.token, status: 200, retryAfter: null, cfMitigated: null });
  assert.equal(app.unlocks.at(-1).slowedUntil, undefined);
  assert.equal(app.unlocks.at(-1).stoppedUntil, undefined);
  app.disabledBegin = true;
  now += 6_000;
  assert.deepEqual(await ask({ action: "take" }), { ok: true, wait: 0, turn: false }, "with Keep a Copy off, it reads as before");
  assert.equal(await ask({ action: "other" }), null);
});

test("two tabs' summary lookups go one at a time", async () => {
  const app = fakeApp({ works: [] });
  let now = NOW;
  const turns = new Ao3Turns({ send: (message) => app.send(structuredClone(message)) }, { now: () => now });
  const ask = (fields, tab) => answerAo3Turn(turns, { type: AO3_TURN_MESSAGE, ...fields }, now, tab);
  const one = await ask({ action: "take" }, 7);
  assert.equal(one.turn, true);
  assert.deepEqual(await ask({ action: "take" }, 8), { ok: true, wait: 15_000 }, "the second tab waits");
  await ask({ action: "give", token: one.token + 1, status: 200 }, 8);
  assert.deepEqual(await ask({ action: "take" }, 8), { ok: true, wait: 15_000 }, "a hand-back without the turn frees nothing");
  await ask({ action: "give", token: one.token, status: 200 }, 7);
  assert.deepEqual(await ask({ action: "take" }, 8), { ok: true, wait: 6_000 });
  now += 6_000;
  assert.equal((await ask({ action: "take" }, 8)).turn, true);
});

test("Keep a Copy waits while a History page is read, then carries on", async () => {
  const site = ao3({ [workURL("99800092")]: workPage("99800092"), [fileURL("99800092")]: epub(1_000) });
  const app = fakeApp({ works: [{ workId: "99800092", reason: "refused", pace: "reader" }] });
  const turns = new Ao3Turns({ send: (message) => app.send(structuredClone(message)) }, { now: () => box.now });
  const box = harness({ app, site, turns });
  const history = historyTurn(turns);
  await box.handoff.askQueue(true);
  assert.equal(await history.take(), null);
  const wait = await box.handoff.engine.tick();
  assert.deepEqual(site.requests, []);
  assert.equal((await box.handoff.engine.view()).stopped, null);
  history.give(null);
  box.now += wait;
  await box.drain();
  assert.deepEqual(site.requests, [workURL("99800092"), fileURL("99800092")]);
  assert.equal(await history.take(), null, "and hands AO3 back");
});

test("AO3 is read only while the app allows it", async () => {
  const file = epub(1_000);
  const site = ao3({ [workURL("99800032")]: workPage("99800032"), [fileURL("99800032")]: file });
  const app = fakeApp({ works: [{ workId: "99800032", reason: "refused", pace: "reader" }] });
  const box = harness({ app, site });
  app.appHoldsAO3 = true;
  await box.handoff.askQueue(true);
  for (let i = 0; i < 5; i += 1) box.now += (await box.handoff.engine.tick()) ?? 0;
  assert.deepEqual(site.requests, []);
  assert.equal((await box.handoff.engine.view()).stopped, null, "waiting for the app is never a stop");
  app.appHoldsAO3 = false;
  await box.drain();
  assert.deepEqual(site.requests, [workURL("99800032"), fileURL("99800032")]);
  assert.equal(app.leases.length >= 2 && app.leaseHeld, false, "AO3 access is handed back each time");
});

test("the app's \"disabled\" turns Keep a Copy off at once", async () => {
  const site = ao3({ [workURL("99800033")]: workPage("99800033"), [fileURL("99800033")]: epub(1_000) });
  const app = fakeApp({ works: [{ workId: "99800033", reason: "locked", pace: "reader" }, { workId: "99800034", reason: "locked" }] });
  const box = harness({ app, site });
  await box.handoff.askQueue(true);
  app.disabledBegin = true;
  await box.drain();
  await until(async () => !(await box.handoff.engine.enabled()) && (await box.handoff.engine.view()).waiting === 0, "Keep a Copy off, the list dropped");
  assert.equal(await box.handoff.engine.enabled(), false);
  assert.equal((await box.handoff.engine.view()).waiting, 0);
  assert.equal(app.saved.length, 0);
});

test("an older app turns Keep a Copy off once", async () => {
  const site = ao3({ [workURL("99800035")]: workPage("99800035"), [fileURL("99800035")]: epub(1_000) });
  const app = fakeApp({ works: [{ workId: "99800035", reason: "locked", pace: "reader" }] });
  const box = harness({ app, site });
  app.oldHandler = true;
  const warned = [];
  const warn = console.warn;
  console.warn = (...args) => warned.push(args.join(" "));
  try {
    await box.handoff.askQueue(true);
    await box.drain();
    await until(async () => !(await box.handoff.engine.enabled()) && (await box.handoff.engine.view()).waiting === 0, "Keep a Copy off, the list dropped");
    await box.drain();
  } finally { console.warn = warn; }
  assert.deepEqual(site.requests, []);
  assert.equal(await box.handoff.engine.enabled(), false);
  assert.equal(warned.length, 1);
  assert.equal(app.leases.length, 1, "asked once");
});

test("leaving the tab or a blocked script does not count as a stop", async () => {
  const site = ao3({ [workURL("99800036")]: workPage("99800036"), [fileURL("99800036")]: epub(1_000) });
  const app = fakeApp({ works: [{ workId: "99800036", reason: "refused", pace: "reader" }] });
  const box = harness({ app, site });
  await box.handoff.askQueue(true);
  box.now += (await box.handoff.engine.tick()) ?? 0;
  box.tab = null;
  for (let i = 0; i < 3; i += 1) box.now += (await box.handoff.engine.tick()) ?? 0;
  box.tab = TAB;
  box.scriptFails = true;
  for (let i = 0; i < 5; i += 1) box.now += (await box.handoff.engine.tick()) ?? 0;
  assert.deepEqual(site.requests, [workURL("99800036")]);
  assert.equal((await box.handoff.engine.view()).stopped, null);
  await box.handoff.askQueue(true);
  assert.equal(app.messages.filter((m) => m.type === KEEP_COPY_NATIVE.queue).at(-1).stopped, null);
  box.scriptFails = false;
  await box.drain();
  assert.equal(app.saved.length, 1);
});

test("an unsent step takes nothing from the cap", async () => {
  const site = ao3({ [workURL("99800038")]: workPage("99800038"), [fileURL("99800038")]: epub(1_000) });
  const app = fakeApp({ works: [{ workId: "99800038", reason: "refused" }] });
  const box = harness({ app, site });
  await box.handoff.askQueue(true);
  app.appHoldsAO3 = true;
  for (let i = 0; i < 30; i += 1) box.now += (await box.handoff.engine.tick()) ?? 0;
  assert.equal((await box.store.read("")).pacer.window.reads, 0);
  app.appHoldsAO3 = false;
  box.answerLost = true;
  for (let i = 0; i < 4; i += 1) box.now += (await box.handoff.engine.tick()) ?? 0;
  assert.deepEqual(site.requests, Array(3).fill(workURL("99800038")));
  const stored = await box.store.read("");
  assert.equal(stored.pacer.window.reads, 3);
  assert.equal(stored.pacer.stopped, null);
  assert.deepEqual(app.skipped.map(({ workId, code }) => [workId, code]), [["99800038", "failed"]]);
});

test("a script that can't be injected sends nothing", async () => {
  const site = ao3({ [workURL("99800039")]: workPage("99800039"), [fileURL("99800039")]: epub(1_000) });
  const app = fakeApp({ works: [{ workId: "99800039", reason: "refused" }] });
  const box = harness({ app, site });
  await box.handoff.askQueue(true);
  box.scriptFails = true;
  for (let i = 0; i < 6; i += 1) box.now += (await box.handoff.engine.tick()) ?? 0;
  assert.deepEqual(site.requests, []);
  const stored = await box.store.read("");
  assert.equal(stored.pacer.window.reads, 0);
  assert.equal(stored.pacer.stopped, null);
  assert.equal(stored.queue[0].attempts, 0);
  box.scriptFails = false;
  await box.drain();
  assert.equal(app.saved.length, 1);
});

test("tab runner fetches only after a trivial script runs", async () => {
  const calls = [];
  const label = (func) => (func === keepCopyFetchInTab ? "fetch" : func === keepCopyPartInTab ? "part" : "probe");
  const scripting = (probe, real) => ({
    async executeScript({ func }) {
      const which = label(func);
      calls.push(which);
      const answer = which === "probe" ? probe : real;
      if (answer === "refused") throw new Error("Cannot access contents of the page");
      if (answer === "late") return new Promise(() => {});
      if (answer === "empty") return [{}];
      if (answer === "undefined") return [{ result: undefined }];
      return [{ result: which === "probe" ? true : { kind: "response", url: "u" } }];
    },
  });
  const fetchArgs = ["u", "text", 50, 1_000, "", "omit"];
  for (const probe of ["refused", "late", "empty", "undefined"]) {
    calls.length = 0;
    assert.equal(await tabRunner(scripting(probe, "ok"))(7, keepCopyFetchInTab, fetchArgs, 50), undefined, probe);
    assert.deepEqual(calls, ["probe"], probe);
  }
  for (const real of ["refused", "late", "empty", "undefined"]) {
    assert.equal(await tabRunner(scripting("ok", real))(7, keepCopyFetchInTab, fetchArgs, 50), null, real);
  }
  assert.deepEqual(await tabRunner(scripting("ok", "ok"))(7, keepCopyFetchInTab, fetchArgs, 50), { kind: "response", url: "u" });
  calls.length = 0;
  assert.deepEqual(await tabRunner(scripting("refused", "ok"))(7, keepCopyPartInTab, ["h", 0, 1], 50), { kind: "response", url: "u" });
  assert.deepEqual(calls, ["part"]);
  assert.equal(await tabRunner(scripting("ok", "refused"))(7, keepCopyPartInTab, ["h", 0, 1], 50), undefined);
  assert.equal(await tabRunner(scripting("ok", "empty"))(7, keepCopyPartInTab, ["h", 0, 1], 50), null);
});

test("only stops from AO3's own answers are shared with the app", async () => {
  const site = ao3({ [fileURL("99800037")]: epub(1_000) });
  const app = fakeApp({ works: [{ workId: "99800037", reason: "refused", pace: "reader" }] });
  const box = harness({ app, site });
  const fetchImpl = site.fetchImpl;
  site.fetchImpl = async () => { throw new TypeError("Load failed"); };
  await box.handoff.askQueue(true);
  for (let i = 0; i < 12; i += 1) box.now += (await box.handoff.engine.tick()) ?? 0;
  assert.equal((await box.handoff.engine.view()).stopped, null, "no connection is not AO3's");
  site.fetchImpl = async () => new Response("<h2>Error 503</h2>", { status: 503, headers: { "content-type": "text/html" } });
  for (let i = 0; i < 12 && !(await box.handoff.engine.view()).stopped; i += 1) box.now += (await box.handoff.engine.tick()) ?? 0;
  const unanswered = (await box.handoff.engine.view()).stopped;
  assert.equal(unanswered.code, "slow_down");
  assert.equal(unanswered.unavailable, true);
  assert.equal(unanswered.fromAO3, undefined);
  await box.handoff.askQueue(true);
  assert.equal(app.messages.filter((m) => m.type === KEEP_COPY_NATIVE.queue).at(-1).stopped, null);
  box.now = unanswered.until;
  site.fetchImpl = async (url, init) => (String(url) === workURL("99800037")
    ? new Response("<h2>Error 403</h2>", { status: 403, headers: { "content-type": "text/html" } })
    : fetchImpl(url, init));
  await box.handoff.engine.tick();
  const refused = (await box.handoff.engine.view()).stopped;
  assert.equal(refused.code, "forbidden");
  await box.handoff.askQueue(true);
  assert.deepEqual(app.messages.filter((m) => m.type === KEEP_COPY_NATIVE.queue).at(-1).stopped, { code: "forbidden", until: refused.until });
});

test("unlock hands back its own lease and passes on the wait Safari set", async () => {
  const site = ao3({ [workURL("99800051")]: workPage("99800051"), [fileURL("99800051")]: epub(1_000) });
  const app = fakeApp({ works: [{ workId: "99800051", reason: "refused", pace: "reader" }] });
  const box = harness({ app, site, tab: { ...TAB, workId: "99800051" } });
  const fetchImpl = site.fetchImpl;
  const answers = [[429, {}], [429, {}], [429, { "retry-after": "3600" }]];
  site.fetchImpl = async (url, init) => (String(url) === workURL("99800051") && answers.length > 0
    ? (() => { const [status, headers] = answers.shift(); return new Response("slow down", { status, headers: { "content-type": "text/html", ...headers } }); })()
    : fetchImpl(url, init));
  await box.handoff.askQueue(true);
  const shared = [];
  for (let i = 0; i < 3; i += 1) {
    const wait = await box.handoff.engine.tick();
    shared.push(app.unlocks.at(-1).slowedUntil - box.now);
    box.now += wait;
  }
  assert.deepEqual(shared, [20_000, 60_000, 3_600_000]);
  assert.deepEqual(app.unlocks.map((unlock) => unlock.lease), app.leases.map((_, i) => NOW + i + 1));
  await box.drain();
  assert.equal(app.unlocks.at(-1).slowedUntil, undefined, "not after a normal answer");
  assert.equal(app.unlocks.at(-1).stoppedUntil, undefined);
  assert.equal(app.leaseHeld, false);
});

test("a refusal is passed to the app as Safari's stop, with its reason", async () => {
  const refusals = [
    ["a 403", new Response("<h2>Error 403</h2>", { status: 403, headers: { "content-type": "text/html" } }), "forbidden"],
    ["a 418", new Response("<h2>I'm a teapot</h2>", { status: 418, headers: { "content-type": "text/html" } }), "forbidden"],
    ["a check page", new Response("<html><head><title>Just a moment...</title></head></html>", { status: 200, headers: { "content-type": "text/html" } }), "challenge"],
    ["cf-mitigated", new Response("busy", { status: 503, headers: { "content-type": "text/html", "cf-mitigated": "challenge" } }), "challenge"],
  ];
  for (const [what, response, reason] of refusals) {
    const site = ao3({});
    site.fetchImpl = async () => response;
    const app = fakeApp({ works: [{ workId: "99800052", reason: "refused", pace: "reader" }] });
    const box = harness({ app, site });
    await box.handoff.askQueue(true);
    await box.handoff.engine.tick();
    const stopped = (await box.handoff.engine.view()).stopped;
    assert.equal(stopped.code, reason, what);
    assert.deepEqual(app.unlocks.map(({ stoppedUntil, stopReason, slowedUntil }) => ({ stoppedUntil, stopReason, slowedUntil })),
      [{ stoppedUntil: box.now + 15 * 60_000, stopReason: reason, slowedUntil: undefined }], what);
  }
});

function ao3Body(classes) {
  const document = { body: { classList: { contains: (name) => classes.includes(name) } } };
  globalThis.document = document;
  return () => delete globalThis.document;
}

test("the tab says whether AO3 is signed in", () => {
  for (const [classes, expected] of [[["logged-in"], true], [["logged-out"], false], [[], null]]) {
    const restore = ao3Body(classes);
    try {
      assert.equal(signedInInTab(), expected);
    } finally {
      restore();
    }
  }
});

test("the app hears of an AO3 sign-in on a change, or an hour on", async () => {
  const app = fakeApp();
  const store = new IndexedDbKeepStore(new IDBFactory(), IDBKeyRange);
  const box = harness({ app, site: ao3({}), store });
  const told = () => app.messages.filter((message) => message.type === KEEP_COPY_NATIVE.signedIn);
  let restore = ao3Body(["logged-in"]);
  try {
    await box.handoff.noteSignedIn();
    await box.handoff.noteSignedIn();
    assert.deepEqual(told(), [{ type: KEEP_COPY_NATIVE.signedIn, protocolVersion: 2, signedIn: true, at: NOW }]);
    const again = harness({ app, site: ao3({}), store });
    again.now = NOW + SIGNED_IN_EVERY_MS;
    await again.handoff.noteSignedIn();
    assert.equal(told().length, 1);
    again.now += 1;
    await again.handoff.noteSignedIn();
    assert.deepEqual(told().at(-1), { type: KEEP_COPY_NATIVE.signedIn, protocolVersion: 2, signedIn: true, at: NOW + SIGNED_IN_EVERY_MS + 1 });
    assert.equal(told().length, 2);
  } finally {
    restore();
  }
  restore = ao3Body([]);
  try {
    await box.handoff.noteSignedIn();
    assert.equal(told().length, 2);
  } finally {
    restore();
  }
  box.now += 60_000;
  restore = ao3Body(["logged-out"]);
  try {
    await box.handoff.noteSignedIn();
    assert.deepEqual(told().at(-1), { type: KEEP_COPY_NATIVE.signedIn, protocolVersion: 2, signedIn: false, at: NOW + 60_000 });
    assert.equal(told().length, 3);
  } finally {
    restore();
  }
});

test("an unanswered sign-in is told again, and no tab tells nothing", async () => {
  const app = fakeApp();
  app.ignoresSignedIn = true;
  const box = harness({ app, site: ao3({}) });
  const told = () => app.messages.filter((message) => message.type === KEEP_COPY_NATIVE.signedIn);
  const restore = ao3Body(["logged-in"]);
  try {
    await box.handoff.noteSignedIn();
    app.ignoresSignedIn = false;
    await box.handoff.noteSignedIn();
    await box.handoff.noteSignedIn();
    assert.equal(told().length, 2);
    const none = harness({ app: fakeApp(), site: ao3({}), tab: null });
    await none.handoff.noteSignedIn();
    assert.deepEqual(none.app.messages, []);
  } finally {
    restore();
  }
});

test("a private tab tells nothing, a clock set back tells again, and two looks send once", async () => {
  const restore = ao3Body(["logged-in"]);
  try {
    const hidden = harness({ app: fakeApp(), site: ao3({}), tab: { ...TAB, incognito: true } });
    await hidden.handoff.noteSignedIn();
    assert.deepEqual(hidden.app.messages, []);
    const app = fakeApp();
    const box = harness({ app, site: ao3({}) });
    const told = () => app.messages.filter((message) => message.type === KEEP_COPY_NATIVE.signedIn);
    await Promise.all([box.handoff.noteSignedIn(), box.handoff.noteSignedIn()]);
    assert.equal(told().length, 1);
    box.now -= 60_000;
    await box.handoff.noteSignedIn();
    assert.deepEqual(told().map(({ at }) => at), [NOW, NOW - 60_000]);
  } finally {
    restore();
  }
});

test("the AO3 tab is the current one or the last used", () => {
  assert.deepEqual(readerTab([
    { id: 1, url: "https://example.invalid/" , active: true },
    { id: 2, url: "https://archiveofourown.org/works/99800001", lastAccessed: 5 },
    { id: 3, url: "https://archiveofourown.org/works/99800002/chapters/998000009", lastAccessed: 9, windowId: 4, incognito: true },
  ]), { id: 3, windowId: 4, incognito: true, workId: "99800002" });
  assert.equal(readerTab([{ id: 2, url: "https://archiveofourown.org/", lastAccessed: 9 }, { id: 4, url: "https://archiveofourown.org/", active: true }]).id, 4);
  assert.equal(readerTab([{ id: 5, url: "https://archiveofourown.org.example.invalid/" }]), null);
});

test("a refused work is read in the tab and handed over in parts", async () => {
  const file = epub(PART_BYTES * 2 + 1_000);
  const site = ao3({ [workURL("99800021")]: workPage("99800021"), [fileURL("99800021")]: file });
  const app = fakeApp({ works: [{ workId: "99800021", reason: "refused", pace: "reader" }] });
  const box = harness({ app, site });
  assert.equal(await box.handoff.askQueue(true), true);
  await box.drain();
  assert.deepEqual(site.requests, [workURL("99800021"), fileURL("99800021")]);
  assert.deepEqual(site.modes, ["omit", "omit"]);
  assert.equal(app.saved.length, 1);
  assert.equal(app.saved[0].bytes.equals(Buffer.from(file)), true);
  assert.equal(app.saved[0].updatedAt, "1761700000");
  assert.equal(app.saved[0].fileName, `${COPY_FOLDER}/Invented Lanterns/Invented work 99800021 – Sample_Quill (99800021).epub`);
  // The app is asked about AO3 subscriptions alongside its queue; the transfer is the rest.
  const types = app.messages.map((message) => message.type).filter((type) => type !== KEEP_COPY_NATIVE.subscriptions);
  assert.deepEqual(types, [KEEP_COPY_NATIVE.queue, KEEP_COPY_NATIVE.begin, KEEP_COPY_NATIVE.part, KEEP_COPY_NATIVE.part, KEEP_COPY_NATIVE.part, KEEP_COPY_NATIVE.end]);
  const begin = app.messages.find((message) => message.type === KEEP_COPY_NATIVE.begin);
  assert.equal(begin.byteLength, file.length);
  assert.equal(begin.sha256, sha(file));
  assert.equal(begin.partBytes, PART_BYTES);
  assert.equal(begin.partCount, 3);
  for (const message of app.messages) assert.ok(!message.base64 || Buffer.from(message.base64, "base64").length <= PART_BYTES);
  assert.equal((await box.handoff.engine.view()).withCopy, 1);
  assert.equal(await keepCopyPartInTab((await box.store.getMeta(TRANSFER_KEY)).handle, 0, PART_BYTES), null);
});

test("an interrupted transfer resumes without resending parts", async () => {
  const file = epub(PART_BYTES * 3);
  const site = ao3({ [workURL("99800031")]: workPage("99800031"), [fileURL("99800031")]: file });
  let dropped = false;
  const app = fakeApp({ works: [{ workId: "99800031", reason: "refused" }], drop: (message) => message.type === KEEP_COPY_NATIVE.part && message.index === 1 && !dropped && (dropped = true) });
  const first = harness({ app, site });
  await first.handoff.askQueue(true);
  await until(async () => (await first.store.getMeta(TRANSFER_KEY))?.failures === 1, "the unanswered part", async () => {
    first.now += (await first.handoff.engine.tick()) ?? 0;
  });
  const open = await first.store.getMeta(TRANSFER_KEY);
  assert.equal(open.state, "open");
  assert.equal(open.failures, 1);

  const second = harness({ app, site, store: first.store });
  second.now = first.now;
  await second.drain();
  assert.equal(app.saved.length, 1);
  assert.equal(app.saved[0].bytes.equals(Buffer.from(file)), true);
  const begins = app.messages.filter((message) => message.type === KEEP_COPY_NATIVE.begin);
  assert.ok(begins.length >= 2);
  assert.equal(new Set(begins.map((message) => message.transferId)).size, 1, "the resumed transfer kept its id");
  const parts = app.messages.filter((message) => message.type === KEEP_COPY_NATIVE.part).map((message) => message.index);
  assert.deepEqual(parts.filter((index) => index === 0), [0]);
  assert.equal(site.requests.filter((url) => url === fileURL("99800031")).length, 1, "the file was fetched again");
});

test("a lost file or refused transfer keeps the old copy", async () => {
  const file = epub(PART_BYTES + 10);
  const site = ao3({ [workURL("99800041")]: workPage("99800041"), [fileURL("99800041")]: file });
  const app = fakeApp({ works: [{ workId: "99800041", reason: "refused" }], refuseBegin: true });
  const box = harness({ app, site });
  await box.handoff.askQueue(true);
  await box.drain();
  assert.equal(app.saved.length, 0);
  assert.ok(app.aborted.length >= 1);
  assert.equal(app.aborted[0].reason, "not_wanted");
  assert.deepEqual(app.skipped.map(({ workId, code }) => [workId, code]), [["99800041", "save_failed"]]);
  assert.equal((await box.store.getMeta(TRANSFER_KEY)).state, "failed");
});

test("a locked work is copied via the tab's Chapter Index", async () => {
  const file = epub(2_000);
  const version = lockedVersion({ latestAt: Date.parse("2026-10-20T00:00:00Z") / 1_000, chapters: 2 });
  const lockedFile = lockedFileURL("99800051", "Invented work 99800051", "epub", version);
  const site = ao3({
    [workURL("99800051")]: workPage("99800051", { restricted: true }),
    [navigateURL("99800051")]: chapterIndex("99800051", { chapters: [["998000511", "2026-10-01"], ["998000512", "2026-10-20"]] }),
    [lockedFile]: file,
  });
  const app = fakeApp({ works: [{ workId: "99800051", reason: "locked" }] });
  const box = harness({ app, site });
  await box.handoff.askQueue(true);
  await box.drain();
  assert.deepEqual(site.requests, [navigateURL("99800051"), lockedFile]);
  assert.deepEqual(site.modes, ["include", "omit"]);
  assert.equal(app.saved.length, 1);
  assert.equal(app.saved[0].updatedAt, version);
  assert.equal(app.saved[0].bytes.equals(Buffer.from(file)), true);
});

test("a bad locked Chapter Index fetches no file", async () => {
  const site = ao3({
    [workURL("99800052")]: workPage("99800052", { restricted: true }),
    [navigateURL("99800052")]: LOGIN,
    [workURL("99800053")]: workPage("99800053", { restricted: true }),
    [navigateURL("99800053")]: chapterIndex("99800054"),
    [workURL("99800055")]: workPage("99800055", { restricted: true }),
    [navigateURL("99800055")]: REDIRECT,
  });
  const app = fakeApp({ works: [{ workId: "99800052", reason: "locked" }, { workId: "99800053", reason: "locked" }, { workId: "99800055", reason: "locked" }] });
  const box = harness({ app, site });
  await box.handoff.askQueue(true);
  await box.drain();
  assert.equal(site.requests.some((url) => url.includes("/downloads/")), false);
  assert.deepEqual(app.skipped.map(({ workId, code }) => [workId, code]).sort(), [["99800052", "needs_sign_in"], ["99800053", "no_download"], ["99800055", "needs_sign_in"]]);
  assert.deepEqual(site.requests.filter((url) => url.startsWith(`${AO3_ORIGIN}/works/99800055`)), [navigateURL("99800055")]);
  assert.equal(app.messages.some((message) => message.type === KEEP_COPY_NATIVE.begin), false);
  assert.equal((await box.handoff.engine.view()).stopped, null);
});

test("a story AO3 hides, read signed in, is followed to AO3's refusal so the reader's next page never shows it", async () => {
  const site = ao3({ [workURL("99800056")]: workPage("99800056", { restricted: true }), [navigateURL("99800056")]: REDIRECT });
  const app = fakeApp({ works: [{ workId: "99800056", reason: "locked" }] });
  const box = harness({ app, site });
  await box.handoff.askQueue(true);
  await box.drain();
  const asked = site.requests.map((url, i) => [url, site.modes[i], site.redirects[i]]);
  assert.deepEqual(asked.filter(([url]) => url === navigateURL("99800056")), [[navigateURL("99800056"), "include", "follow"]]);
  assert.equal(site.requests.includes(`${AO3_ORIGIN}/`), true, "AO3's refusal is shown to this request");
  assert.equal(site.requests.some((url) => url.includes("/downloads/")), false);
  assert.deepEqual(app.skipped.map(({ workId, code }) => [workId, code]), [["99800056", "needs_sign_in"]]);
  assert.equal(app.messages.some((message) => message.type === KEEP_COPY_NATIVE.begin), false);
  assert.equal((await box.handoff.engine.view()).stopped, null);
});

test("a work the app has at the same updated_at is only checked", async () => {
  const site = ao3({ [workURL("99800061")]: workPage("99800061"), [fileURL("99800061")]: epub(3_000) });
  const app = fakeApp({ works: [{ workId: "99800061", reason: "refused" }] });
  const box = harness({ app, site });
  await box.handoff.askQueue(true);
  await box.drain();
  assert.equal(app.saved.length, 1);
  app.works = [{ workId: "99800061", reason: "refused", have: "1761700000" }];
  await box.handoff.askQueue(true);
  await box.drain();
  assert.deepEqual(site.requests, [workURL("99800061"), fileURL("99800061"), workURL("99800061")]);
  app.works = [{ workId: "99800061", reason: "refused", have: null }];
  await box.handoff.askQueue(true);
  await box.drain();
  assert.equal(app.saved.length, 2);
  app.enabled = false;
  app.works = [{ workId: "99800061", reason: "refused" }];
  await box.handoff.askQueue(true);
  assert.equal((await box.handoff.engine.view()).waiting, 0);
  assert.equal(await box.handoff.engine.tick(), null);
});

test("the tab holds the file as a blob and serves it in parts", async (t) => {
  const file = epub(PART_BYTES + 5);
  const site = ao3({ [fileURL("99800071")]: file });
  const realFetch = globalThis.fetch;
  globalThis.fetch = site.fetchImpl;
  t.after(() => { globalThis.fetch = realFetch; });
  const answer = await keepCopyFetchInTab(fileURL("99800071"), "file", 5_000, 50 * 1_024 * 1_024, "keep-copy:7:a", "omit");
  assert.equal(answer.kind, "response");
  assert.equal(answer.size, file.length);
  assert.equal(answer.sha256, sha(file));
  assert.equal(answer.head.length, 8_192);
  const zero = Buffer.from(await keepCopyPartInTab("keep-copy:7:a", 0, PART_BYTES), "base64");
  const one = Buffer.from(await keepCopyPartInTab("keep-copy:7:a", 1, PART_BYTES), "base64");
  assert.equal(Buffer.concat([zero, one]).equals(Buffer.from(file)), true);
  assert.equal(await keepCopyPartInTab("keep-copy:7:a", 2, PART_BYTES), null);
  assert.equal(keepCopyReleaseInTab("keep-copy:7:a"), true);
  assert.equal(await keepCopyPartInTab("keep-copy:7:a", 0, PART_BYTES), null);
  assert.deepEqual(await keepCopyFetchInTab("https://example.invalid/x.epub", "file", 5_000, 1_000, "keep-copy:7:b", "omit"), { kind: "failed", code: "network" });
  assert.deepEqual(await keepCopyFetchInTab(fileURL("99800071"), "file", 5_000, 1_000, "keep-copy:7:c", "omit"), { kind: "failed", code: "too_large" });
  await keepCopyFetchInTab(workURL("99800071"), "text", 5_000, 1_000, "", "omit");
  await keepCopyFetchInTab(navigateURL("99800071"), "text", 5_000, 1_000, "", "include");
  await keepCopyFetchInTab(workURL("99800071"), "text", 5_000, 1_000, "", "same-origin");
  assert.deepEqual(site.modes, ["omit", "omit", "omit", "include", "omit"]);
});

test("the tab keeps a busy answer's Retry-After whatever its body", async (t) => {
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  const failing = () => new ReadableStream({ pull(controller) { controller.error(new TypeError("reset")); } });
  for (const [what, status, body, headers] of [
    ["declared over the limit", 429, () => "x".repeat(2_000), { "content-length": "2000" }],
    ["over the limit", 503, () => "x".repeat(2_000), {}],
    ["a body that fails", 429, failing, {}],
  ]) {
    for (const as of ["text", "file"]) {
      globalThis.fetch = async () => new Response(body(), { status, headers: { "content-type": "text/html", "retry-after": "3600", ...headers } });
      const answer = await keepCopyFetchInTab(workURL("99800072"), as, 5_000, 1_000, "keep-copy:7:busy", "omit");
      assert.equal(answer.kind, "response", `${what}, ${as}`);
      assert.equal(answer.status, status, `${what}, ${as}`);
      assert.equal(answer.retryAfter, "3600", `${what}, ${as}`);
    }
  }
  globalThis.fetch = async () => new Response("x".repeat(2_000), { status: 200, headers: { "content-type": "text/html" } });
  assert.deepEqual(await keepCopyFetchInTab(workURL("99800072"), "text", 5_000, 1_000, "", "omit"), { kind: "failed", code: "too_large" });
});

test("the tab reads nothing from a site AO3 sends it to", async (t) => {
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  globalThis.fetch = async () => {
    const outside = new Response("down", { status: 200, headers: { "content-type": "text/html" } });
    Object.defineProperty(outside, "url", { value: "https://status.example.invalid/maintenance" });
    return outside;
  };
  for (const as of ["text", "file"]) {
    assert.deepEqual(await keepCopyFetchInTab(workURL("99800073"), as, 5_000, 1_000, "keep-copy:7:out", "omit"), { kind: "redirect", url: "https://status.example.invalid/maintenance" }, as);
  }
});

test("a slow but moving transfer is waited on past 15 minutes", async () => {
  const file = epub(PART_BYTES * 4);
  const site = ao3({ [workURL("99800081")]: workPage("99800081"), [fileURL("99800081")]: file });
  const app = fakeApp({ works: [{ workId: "99800081", reason: "refused" }] });
  const box = harness({ app, site });
  const send = app.send;
  app.send = async (message) => {
    if (message.type === KEEP_COPY_NATIVE.part) box.now += 6 * 60_000;
    return send(message);
  };
  await box.handoff.askQueue(true);
  await box.drain();
  assert.equal(app.saved.length, 1);
  assert.ok(box.now - NOW > SETTLE_MAX_MS);
  assert.equal(site.requests.filter((url) => url === fileURL("99800081")).length, 1);
});

test("an abandoned transfer is never reopened", async () => {
  const file = epub(PART_BYTES * 2);
  const site = ao3({ [workURL("99800082")]: workPage("99800082"), [fileURL("99800082")]: file, [workURL("99800084")]: workPage("99800084"), [fileURL("99800084")]: epub(PART_BYTES + 5) });
  const app = fakeApp({ works: [{ workId: "99800082", reason: "refused" }, { workId: "99800084", reason: "refused" }] });
  let release;
  app.hold = new Promise((resolve) => { release = resolve; });
  const answered = [];
  const send = app.send;
  app.send = async (message) => {
    const answer = await send(message);
    answered.push(message.type);
    return answer;
  };
  const box = harness({ app, site });
  await box.handoff.askQueue(true);
  await until(() => app.messages.some((m) => m.type === KEEP_COPY_NATIVE.part), "a part on its way", async () => {
    box.now += (await box.handoff.engine.tick()) ?? 0;
  });
  const given = app.messages.find((m) => m.type === KEEP_COPY_NATIVE.begin).transferId;
  box.now += SETTLE_MAX_MS + 1;
  await box.handoff.engine.tick();
  assert.equal((await box.store.getMeta(TRANSFER_KEY)).state, "failed");
  assert.ok(app.aborted.length >= 1);
  app.hold = null;
  const sent = app.messages.length;
  release();
  await until(() => answered.includes(KEEP_COPY_NATIVE.part), "the held part's answer");
  await until(() => app.messages.some((m) => m.type === KEEP_COPY_NATIVE.begin && m.transferId !== given), "the next work's BEGIN", async () => {
    box.now += (await box.handoff.engine.tick()) ?? 0;
  });
  assert.deepEqual(app.messages.slice(sent).filter((m) => m.transferId === given), []);
  assert.notEqual((await box.store.getMeta(TRANSFER_KEY)).transferId, given);
  await box.drain();
  assert.deepEqual(app.messages.slice(sent).filter((m) => m.transferId === given), []);
  assert.deepEqual(app.saved.map((copy) => copy.workId).sort(), ["99800082", "99800084"]);
});

test("a repeat for a completed transfer counts as saved", async () => {
  const file = epub(PART_BYTES + 3);
  const site = ao3({ [workURL("99800083")]: workPage("99800083"), [fileURL("99800083")]: file });
  let lost = false;
  const app = fakeApp({ works: [{ workId: "99800083", reason: "refused" }], drop: (message) => message.type === KEEP_COPY_NATIVE.end && !lost && (lost = true) });
  const box = harness({ app, site });
  await box.handoff.askQueue(true);
  await box.drain();
  assert.equal(app.saved.length, 1);
  assert.equal((await box.store.getMeta(TRANSFER_KEY)).state, "saved");
  assert.equal((await box.handoff.engine.view()).withCopy, 1);
  assert.equal(app.aborted.length, 0);
});

test("skipped or unchanged works are not re-read within a day", async () => {
  const site = ao3({});
  const app = fakeApp({ works: [{ workId: "99800084", reason: "refused" }] });
  const box = harness({ app, site });
  await box.handoff.askQueue(true);
  await box.drain();
  assert.equal(site.requests.length, 1);
  box.now += 60 * 60_000;
  await box.handoff.askQueue(true);
  await box.drain();
  assert.equal(site.requests.length, 1, "asked again within the day");
  box.now += WANT_MEMORY_MS;
  await box.handoff.askQueue(true);
  await box.drain();
  assert.equal(site.requests.length, 2);
});

test("only the open tab's work goes at the reader's pace", async () => {
  const site = ao3({});
  const app = fakeApp({ works: [{ workId: "99800085", reason: "locked", pace: "reader" }, { workId: "99800086", reason: "refused", pace: "reader" }] });
  const box = harness({ app, site, tab: { ...TAB, workId: "99800086" } });
  await box.handoff.askQueue(true);
  const { queue } = await box.store.read("");
  assert.deepEqual(queue.map(({ workId, pace }) => [workId, pace]), [["99800085", "check"], ["99800086", "reader"]]);
});

test("a work's page and its file are two turns at AO3", async () => {
  const site = ao3({ [workURL("99800087")]: workPage("99800087"), [fileURL("99800087")]: epub(3_000) });
  const app = fakeApp({ works: [{ workId: "99800087", reason: "refused", pace: "reader" }] });
  const box = harness({ app, site });
  await box.handoff.askQueue(true);
  const wait = await box.handoff.engine.tick();
  assert.deepEqual(site.requests, [workURL("99800087")]);
  assert.ok(wait >= 6_000, `the file waits its own gap: ${wait} ms`);
  assert.equal(app.leases.length, 1);
  box.now += wait;
  await box.handoff.engine.tick();
  assert.deepEqual(site.requests, [workURL("99800087"), fileURL("99800087")]);
  assert.equal(app.leases.length, 2);
  assert.equal((await box.store.read("")).pacer.window.reads, 2);
});

test("a busy file is asked for again without its page", async () => {
  const site = ao3({ [workURL("99800089")]: workPage("99800089"), [fileURL("99800089")]: epub(3_000) });
  const app = fakeApp({ works: [{ workId: "99800089", reason: "refused", pace: "reader" }] });
  const box = harness({ app, site });
  const fetchImpl = site.fetchImpl;
  const busy = [{ "retry-after": "600" }, {}];
  site.fetchImpl = async (url, init) => (String(url) === fileURL("99800089") && busy.length > 0
    ? (site.requests.push(String(url)), new Response("slow down", { status: 429, headers: { "content-type": "text/html", ...busy.shift() } }))
    : fetchImpl(url, init));
  await box.handoff.askQueue(true);
  await box.drain();
  await until(async () => app.saved.length === 1, "the file handed over");
  assert.deepEqual(site.requests, [workURL("99800089"), fileURL("99800089"), fileURL("99800089"), fileURL("99800089")]);
});

test("a locked work's file is asked for signed out, in whatever tab is open", async () => {
  const version = lockedVersion({ latestAt: Date.parse("2026-10-01T00:00:00Z") / 1_000, chapters: 1 });
  const lockedFile = lockedFileURL("99800090", "Invented work 99800090", "epub", version);
  const site = ao3({ [navigateURL("99800090")]: chapterIndex("99800090"), [lockedFile]: epub(2_000) });
  const app = fakeApp({ works: [{ workId: "99800090", reason: "locked", pace: "reader" }] });
  const box = harness({ app, site });
  await box.handoff.askQueue(true);
  box.now += await box.handoff.engine.tick();
  box.tab = { ...TAB, id: 8 };
  await box.drain();
  await until(async () => app.saved.length === 1, "the locked file handed over");
  assert.deepEqual(site.requests, [navigateURL("99800090"), lockedFile]);
  assert.deepEqual(site.modes, ["include", "omit"]);
  assert.deepEqual([...new Set(box.ran)], [7, 8]);
});

test("the tab's running hash matches SHA-256 at each block", async (t) => {
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  for (const size of [1, 55, 56, 63, 64, 65, 119, 120, 128, 70_001, 5 * 1_024 * 1_024 + 17]) {
    const bytes = epub(Math.max(size, 59)).subarray(0, size);
    globalThis.fetch = async () => new Response(new ReadableStream({
      start(controller) {
        for (let at = 0, step = 1; at < bytes.length; at += step, step = (step * 7) % 100_003 + 1) controller.enqueue(bytes.slice(at, at + step));
        controller.close();
      },
    }), { status: 200 });
    const answer = await keepCopyFetchInTab(fileURL("99800088"), "file", 5_000, 50 * 1_024 * 1_024, `keep-copy:7:${size}`);
    assert.equal(answer.sha256, sha(bytes), `size ${size}`);
    assert.equal(answer.size, size);
    const back = Buffer.from(await keepCopyPartInTab(`keep-copy:7:${size}`, 0, PART_BYTES), "base64");
    assert.equal(back.equals(Buffer.from(bytes.subarray(0, PART_BYTES))), true);
    assert.equal(keepCopyReleaseInTab(`keep-copy:7:${size}`), true);
  }
});

const SUBSCRIBER = "Sample_Reader";
const subsURL = (page) => `${AO3_ORIGIN}/users/${SUBSCRIBER}/subscriptions?type=works&page=${page}`;
const greetingHeader = (user) => `<header id="header" class="region"><ul class="primary navigation actions"></ul>` +
  `<div id="greeting"><ul class="user navigation actions"><li class="dropdown"><a href="/users/${user}">Hi, ${user}!</a></li></ul></div></header>`;
function subscriptionsPage(page, ids, { next = false } = {}) {
  const rows = ids.map((id) => `<dt><a href="/works/${id}">Invented work ${id}</a> (Work) by <a rel="author" href="/users/Quill/pseuds/Quill">Quill</a></dt>` +
    `<dd><form action="/users/${SUBSCRIBER}/subscriptions/${id}" method="post"></form></dd>`).join("");
  const more = next ? `<ol class="pagination actions"><li class="next" title="next"><a href="/users/${SUBSCRIBER}/subscriptions?page=${page + 1}&amp;type=works">Next</a></li></ol>` : "";
  return `<html><body class="logged-in">${greetingHeader(SUBSCRIBER)}<div id="main"><h2 class="heading">My Subscriptions</h2>` +
    `<dl class="subscription index group">${rows}</dl>${more}</div></body></html>`;
}
const subscriptionRequests = (site) => site.requests.filter((url) => url.includes("/subscriptions"));

test("the tab's AO3 header names the reader it greets", () => {
  const saved = globalThis.document;
  try {
    globalThis.document = { getElementById: (id) => (id === "header" ? { outerHTML: greetingHeader(SUBSCRIBER) } : null) };
    assert.equal(ao3HeaderInTab(), greetingHeader(SUBSCRIBER));
    globalThis.document = { getElementById: () => null };
    assert.equal(ao3HeaderInTab(), null);
  } finally {
    globalThis.document = saved;
  }
});

test("Safari reads the AO3 work subscriptions only while the app says yes, and hands the app a whole read", async () => {
  const site = ao3({ [subsURL(1)]: subscriptionsPage(1, ["99800021", "1000"], { next: true }), [subsURL(2)]: subscriptionsPage(2, ["5", "1000"]) });
  const app = fakeApp({ works: [] });
  const box = harness({ app, site });
  box.header = greetingHeader(SUBSCRIBER);

  // An app without the AO3 subscriptions message says nothing: nothing is read.
  await box.handoff.askQueue(true);
  await box.drain();
  assert.deepEqual(subscriptionRequests(site), []);

  // The reader said no in Trace.
  app.reading = false;
  await box.handoff.askQueue(true);
  await box.drain();
  assert.deepEqual(subscriptionRequests(site), []);

  app.reading = true;
  await box.handoff.askQueue(true);
  await box.drain();
  await until(() => (app.subscriptionReads ?? []).length === 1, "the whole read handed over");
  assert.deepEqual(subscriptionRequests(site), [subsURL(1), subsURL(2)], "every page, as the reader greeted in the tab");
  assert.ok(site.modes.every((mode) => mode === "include"), "read signed in");
  assert.ok(app.leases.length >= 2, "each page takes its turn at AO3");
  const [read] = app.subscriptionReads;
  assert.deepEqual(read.workIds, ["5", "1000", "99800021"], "work ids only, each once");
  assert.equal(read.readAt, new Date(NOW).toISOString());

  // Not due again for a day.
  box.now += 60 * 60_000;
  await box.handoff.askQueue(true);
  await box.drain();
  assert.equal(subscriptionRequests(site).length, 2);
  assert.equal(app.subscriptionReads.length, 1, "handed over once");
});

test("no greeting in the tab starts no read, and the app's no ends one under way", async () => {
  const site = ao3({ [subsURL(1)]: subscriptionsPage(1, ["5"], { next: true }), [subsURL(2)]: subscriptionsPage(2, ["6"]) });
  const app = fakeApp({ works: [] });
  app.reading = true;
  const box = harness({ app, site });
  box.header = null;
  await box.handoff.askQueue(true);
  await box.drain();
  assert.deepEqual(subscriptionRequests(site), [], "no one signed in to AO3 in the tab");

  box.header = greetingHeader(SUBSCRIBER);
  await box.handoff.askQueue(true);
  const wait = await box.handoff.engine.tick();
  assert.deepEqual(subscriptionRequests(site), [subsURL(1)]);
  box.now += wait ?? 0;
  app.reading = false;
  await box.handoff.askQueue(true);
  await box.drain();
  assert.deepEqual(subscriptionRequests(site), [subsURL(1)], "the read stopped");
  assert.equal(app.subscriptionReads, undefined, "and nothing of it was handed over");
  assert.equal(await box.handoff.engine.subscriptionsRead(), null, "or kept");
});

test("the app's no stops a read at its next step, not with the next queue", async () => {
  const site = ao3({ [subsURL(1)]: subscriptionsPage(1, ["5"], { next: true }), [subsURL(2)]: subscriptionsPage(2, ["6"], { next: true }), [subsURL(3)]: subscriptionsPage(3, ["7"]) });
  const app = fakeApp({ works: [] });
  app.reading = true;
  const box = harness({ app, site });
  box.header = greetingHeader(SUBSCRIBER);
  await box.handoff.askQueue(true);
  box.now += (await box.handoff.engine.tick()) ?? 0;
  await box.handoff.stillReading();
  box.now += (await box.handoff.engine.tick()) ?? 0;
  assert.deepEqual(subscriptionRequests(site), [subsURL(1), subsURL(2)], "read while the app says yes");
  app.reading = false;
  await box.handoff.stillReading();
  await box.drain();
  assert.deepEqual(subscriptionRequests(site), [subsURL(1), subsURL(2)], "the next step asks the app, and stops");
  assert.equal((await box.handoff.engine.view()).run, null);
  app.reading = undefined;
  await box.handoff.stillReading();
  assert.equal(app.messages.filter((message) => message.type === KEEP_COPY_NATIVE.subscriptions).length, 3, "nothing is asked with no read under way");
});

test("subscriptions are never read in a private tab", async () => {
  const site = ao3({ [subsURL(1)]: subscriptionsPage(1, ["5"]) });
  const app = fakeApp({ works: [] });
  app.reading = true;
  const box = harness({ app, site });
  box.header = greetingHeader(SUBSCRIBER);
  await box.handoff.askQueue(true);
  box.tab = { ...TAB, incognito: true };
  for (let i = 0; i < 5; i += 1) box.now += (await box.handoff.engine.tick()) ?? 1_000;
  assert.deepEqual(subscriptionRequests(site), [], "it waits for the reader's own tab");
  box.tab = TAB;
  await box.drain();
  await until(() => (app.subscriptionReads ?? []).length === 1, "read there");
});

test("an AO3 page opening asks about subscriptions at once, not with the next queue", async () => {
  const site = ao3({ [subsURL(1)]: subscriptionsPage(1, ["5"]) });
  const app = fakeApp({ works: [] });
  app.reading = false;
  const box = harness({ app, site });
  box.header = greetingHeader(SUBSCRIBER);
  const asked = () => app.messages.filter((message) => message.type === KEEP_COPY_NATIVE.subscriptions).length;
  await box.handoff.askQueue(true);
  assert.equal(asked(), 1);

  // The reader turns reading on in Trace, then opens AO3 in Safari.
  app.reading = true;
  await box.handoff.askSubscriptionsSoon();
  assert.equal(asked(), 1, "not again within 30 seconds");
  box.now += SUBSCRIPTIONS_ASK_EVERY_MS;
  await box.handoff.askSubscriptionsSoon();
  assert.equal(asked(), 2);
  assert.equal(await box.handoff.askQueue(), false, "the queue itself isn't due yet");
  await box.drain();
  await until(() => (app.subscriptionReads ?? []).length === 1, "read and handed over");
  assert.deepEqual(app.subscriptionReads[0].workIds, ["5"]);

  box.now += SUBSCRIPTIONS_ASK_EVERY_MS;
  box.tab = null;
  await box.handoff.askSubscriptionsSoon();
  assert.equal(asked(), 2, "nothing is asked with no AO3 tab open");
});

test("Safari asks as AO3 pages open, once per 30 seconds, even while it's busy, and never for a private tab", async (t) => {
  const keyRange = globalThis.IDBKeyRange;
  globalThis.IDBKeyRange = IDBKeyRange;
  t.after(() => { globalThis.IDBKeyRange = keyRange; });
  const app = fakeApp({ works: [] });
  app.reading = false;
  const env = { now: NOW, held: null, tab: { id: 7, windowId: 1, url: "https://archiveofourown.org/works/99800021", active: true, incognito: false } };
  const listeners = {};
  installNativeKeepACopy({
    tabs: {
      query: async () => {
        if (env.held) { env.querying = true; await env.held; }
        return [env.tab];
      },
      onUpdated: { addListener: (fn) => { listeners.updated = fn; } },
      onActivated: { addListener: (fn) => { listeners.activated = fn; } },
    },
    scripting: { executeScript: async () => [{ result: null }] },
    alarms: { create() {}, get: async () => undefined, clear() {}, onAlarm: { addListener: (fn) => { listeners.alarm = fn; } } },
    indexedDB: new IDBFactory(),
    sendNative: (message) => app.send(structuredClone(message)),
    newId: () => "00000000-0000-4000-8000-000000000001",
    clock: { now: () => env.now },
  });
  const asked = () => app.messages.filter((message) => message.type === KEEP_COPY_NATIVE.subscriptions).length;
  const opened = () => listeners.updated(7, { status: "complete" }, env.tab);
  await until(() => asked() === 1, "asked on waking");

  const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
  opened();
  await settle();
  listeners.activated();
  await settle();
  assert.equal(asked(), 1, "not again within 30 seconds");

  // A page that opens while a run is busy is asked about by the next run.
  env.now += SUBSCRIPTIONS_ASK_EVERY_MS;
  let release;
  env.held = new Promise((resolve) => { release = resolve; });
  listeners.alarm({ name: "trace-keep-a-copy-native" });
  await until(() => env.querying, "the alarm's run is busy");
  opened();
  env.held = null;
  release();
  await until(() => asked() === 2, "asked once that run is done");

  env.now += SUBSCRIPTIONS_ASK_EVERY_MS;
  env.tab = { ...env.tab, incognito: true };
  opened();
  await settle();
  assert.equal(asked(), 2, "a private tab asks nothing");
});

test("Keep a Copy off in the app asks nothing when an AO3 page opens", async () => {
  const app = fakeApp({ works: [], enabled: false });
  app.reading = true;
  const box = harness({ app, site: ao3({}) });
  await box.handoff.askQueue(true);
  box.now += SUBSCRIPTIONS_ASK_EVERY_MS;
  await box.handoff.askSubscriptionsSoon();
  assert.ok(!app.messages.some((message) => message.type === KEEP_COPY_NATIVE.subscriptions));
});

test("Keep a Copy off in the app reads no subscriptions", async () => {
  const site = ao3({ [subsURL(1)]: subscriptionsPage(1, ["5"]) });
  const app = fakeApp({ works: [], enabled: false });
  app.reading = true;
  const box = harness({ app, site });
  box.header = greetingHeader(SUBSCRIBER);
  await box.handoff.askQueue(true);
  await box.drain();
  assert.deepEqual(subscriptionRequests(site), []);
  assert.ok(!app.messages.some((message) => message.type === KEEP_COPY_NATIVE.subscriptions), "the app isn't asked");
});

test("a large read goes over in parts, and one lost on the way is sent again whole", async () => {
  const perPage = 2_500;
  const pages = 9;
  const routes = {};
  for (let page = 1; page <= pages; page += 1) {
    routes[subsURL(page)] = subscriptionsPage(page, Array.from({ length: perPage }, (_, i) => String((page - 1) * perPage + i + 1)), { next: page < pages });
  }
  const site = ao3(routes);
  const app = fakeApp({ works: [] });
  app.reading = true;
  app.loseParts = 1;
  const box = harness({ app, site });
  box.header = greetingHeader(SUBSCRIBER);
  await box.handoff.askQueue(true);
  await box.drain(400);
  const sent = () => app.messages.filter((message) => message.type === KEEP_COPY_NATIVE.subscriptionsRead);
  await until(() => sent().length >= 1, "the first try");
  assert.equal(app.subscriptionReads, undefined, "a lost part: nothing handed over yet");
  assert.ok(await box.handoff.engine.subscriptionsRead(), "the read is kept to send again");

  box.now += 6 * 60_000;
  await box.handoff.askQueue(true);
  await until(() => (app.subscriptionReads ?? []).length === 1, "sent again");
  const parts = sent().slice(1);
  assert.deepEqual(parts.map((message) => [message.part, message.parts, message.workIds.length]),
    [[0, 2, SUBSCRIPTION_PART_WORKS], [1, 2, perPage * pages - SUBSCRIPTION_PART_WORKS]], "from its first part");
  assert.equal(app.subscriptionReads[0].workIds.length, perPage * pages);
  assert.equal(subscriptionRequests(site).length, pages, "AO3 isn't read again to send it again");
  assert.equal(await box.handoff.engine.subscriptionsRead(), null);
});

test("the reader saying no while a read waits drops it", async () => {
  const site = ao3({ [subsURL(1)]: subscriptionsPage(1, ["5"]) });
  const app = fakeApp({ works: [] });
  app.reading = true;
  app.loseParts = 1;
  const box = harness({ app, site });
  box.header = greetingHeader(SUBSCRIBER);
  await box.handoff.askQueue(true);
  await box.drain();
  await until(async () => (await box.handoff.engine.subscriptionsRead()) !== null && app.loseParts === 0, "a read waiting");
  app.reading = false;
  box.now += 6 * 60_000;
  await box.handoff.askQueue(true);
  assert.equal(await box.handoff.engine.subscriptionsRead(), null);
  assert.equal(app.subscriptionReads, undefined);
});
