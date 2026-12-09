import assert from "node:assert/strict";
import test from "node:test";

import {
  KeepACopy,
  SUBSCRIPTIONS_EVERY_MS,
  SUBSCRIPTIONS_MAX_WORKS,
  SUBSCRIPTIONS_RETRY_MS,
  isSubscriptionsPage,
  listPageURL,
} from "../../.trace-build/extension-runtime/keep-a-copy.mjs";
import { LIBRARY_DEFAULTS, TraceLibraryCopies, libraryList } from "../../.trace-build/extension-runtime/keep-a-copy-library.mjs";
import {
  KEEP_A_COPY_WORKS_KEY,
  KeepACopyFilters,
  KeepACopyFiltersApi,
  MAX_SYNC_WORK_IDS,
  readRuleWorks,
} from "../../.trace-build/extension-runtime/keep-a-copy-filters.mjs";
import { PAGE_GAP_MS } from "../../.trace-build/extension-runtime/ao3-history-import.mjs";

// Invented works and readers throughout.
const NOW = Date.parse("2026-12-09T10:00:00Z");
const USER = "Synthetic_Reader";
const API = "https://api.example.test";
const WORKS_URL = `${API}/api/extension/keep-a-copy/works`;
const SYNC_URL = `${API}/api/extension/ao3-subscriptions/sync`;

const html = (url, text, status = 200) => ({ kind: "response", status, url, contentType: "text/html", retryAfter: null, cfMitigated: null, text });
const greeting = (user) => `<ul id="greeting"><li class="dropdown"><a href="/users/${user}">Hi, ${user}!</a></li></ul>`;
const subsURL = (page) => listPageURL(USER, "subscriptions", page);
/** A page of the reader's AO3 work subscriptions, as AO3 shows it signed in. */
function subscriptionsPage(page, ids, { next = false } = {}) {
  const rows = ids.map((id) => `<dt>\n <a href="/works/${id}">Invented work ${id}</a>\n (Work)\n by <a rel="author" href="/users/Quill/pseuds/Quill">Quill</a>\n</dt>` +
    `<dd><form action="/users/${USER}/subscriptions/${id}" method="post"></form></dd>`).join("");
  const more = next ? `<ol class="pagination actions"><li class="next" title="next"><a href="/users/${USER}/subscriptions?page=${page + 1}&amp;type=works">Next →</a></li></ol>` : "";
  return html(subsURL(page), `<html><body class="logged-in">${greeting(USER)}<div id="main"><h2 class="heading">My Subscriptions</h2>` +
    `<dl class="subscription index group">${rows}</dl>${more}</div></body></html>`);
}

/** Keep a Copy's queue for one Trace account, answering AO3 from `answers`. */
function engineBox(answers = {}, stored = new Map()) {
  const box = { now: NOW, requests: [], ready: 0, stored };
  const answer = async (url, credentials) => {
    box.requests.push({ url, credentials, at: box.now });
    const value = answers[url];
    return (typeof value === "function" ? value() : value) ?? html(url, "<h2>Error 404</h2>", 404);
  };
  box.engine = new KeepACopy({
    clock: { now: () => box.now },
    random: () => 0,
    read: async (scope) => structuredClone(box.stored.get(scope)),
    write: async (state, _changed, scope) => { box.stored.set(scope, structuredClone(state)); },
    fetchPage: (url, credentials) => answer(url, credentials),
    fetchFile: (url, credentials) => answer(url, credentials),
    save: async () => 1,
    settle: async () => ({ state: "complete", filename: "x" }),
    remove: async () => undefined,
    subscriptionsRead: () => { box.ready += 1; },
  }, LIBRARY_DEFAULTS, "account-1");
  box.drain = async (max = 50) => {
    for (let i = 0; i < max; i += 1) {
      const wait = await box.engine.tick();
      if (wait === null) return;
      box.now += wait;
    }
  };
  box.start = async () => {
    await box.engine.updateSettings({ enabled: true });
    await box.engine.noteUser(USER);
  };
  return box;
}

test("a Subscriptions page is told from any other page, signed in", () => {
  assert.equal(isSubscriptionsPage(subscriptionsPage(1, ["5"]).text), true);
  // No subscriptions: AO3 shows the heading and no list.
  assert.equal(isSubscriptionsPage(`<body class="logged-in">${greeting(USER)}<div id="main"><h2 class="heading">My Subscriptions</h2></div></body>`), true);
  assert.equal(isSubscriptionsPage(`<body class="logged-in">${greeting(USER)}<div id="main"><h2 class="heading">Bookmarks</h2></div></body>`), false);
  assert.equal(isSubscriptionsPage(subscriptionsPage(1, ["5"]).text.replace("logged-in", "logged-out")), false);
});

test("a whole read takes every page signed in, at the History import's pace, and keeps work ids only", async () => {
  const box = engineBox({
    [subsURL(1)]: subscriptionsPage(1, ["99800021", "1000"], { next: true }),
    [subsURL(2)]: subscriptionsPage(2, ["5", "1000"]),
  });
  await box.start();
  assert.equal(await box.engine.readSubscriptions(), "started");
  assert.equal(await box.engine.readSubscriptions(), "running");
  await box.drain();
  assert.deepEqual(box.requests.map(({ url, credentials }) => [url, credentials]), [[subsURL(1), "include"], [subsURL(2), "include"]]);
  assert.ok(box.requests[1].at - box.requests[0].at >= PAGE_GAP_MS);
  assert.equal(box.ready, 1, "told once the read is stored");
  // Sorted as numbers, each once; when the read began.
  assert.deepEqual(await box.engine.subscriptionsRead(), { workIds: ["5", "1000", "99800021"], readAt: NOW });
  // Nothing is copied or kept from it, and no title is stored.
  const view = await box.engine.view();
  assert.equal(view.kept, 0);
  assert.equal(view.waiting, 0);
  assert.doesNotMatch(JSON.stringify(box.stored.get("account-1")), /Invented work/);

  // Until Trace takes it, no other read starts.
  assert.equal(await box.engine.readSubscriptions(), "not_due");
  await box.engine.subscriptionsSent(NOW);
  assert.equal(await box.engine.subscriptionsRead(), null);
  assert.equal(await box.engine.readSubscriptions(), "not_due");
  box.now = NOW + SUBSCRIPTIONS_EVERY_MS;
  assert.equal(await box.engine.readSubscriptions(), "started");
});

test("a read cut short is never offered to Trace, and is tried again an hour later", async () => {
  const box = engineBox({
    [subsURL(1)]: subscriptionsPage(1, ["5"], { next: true }),
    // Page 2 is gone.
  });
  await box.start();
  await box.engine.readSubscriptions();
  await box.drain();
  assert.equal(box.ready, 0);
  assert.equal(await box.engine.subscriptionsRead(), null);
  const after = box.now;
  assert.equal(await box.engine.readSubscriptions(), "not_due");
  box.now = after + SUBSCRIPTIONS_RETRY_MS;
  assert.equal(await box.engine.readSubscriptions(), "started");
});

test("a page that isn't the Subscriptions page is read three times, then the read is cut short", async () => {
  const other = html(subsURL(1), `<body class="logged-in">${greeting(USER)}<div id="main"><h2 class="heading">Something else</h2></div></body>`);
  const box = engineBox({ [subsURL(1)]: other });
  await box.start();
  await box.engine.readSubscriptions();
  await box.drain();
  assert.equal(box.requests.length, 3);
  assert.equal(await box.engine.subscriptionsRead(), null);
  assert.equal(box.ready, 0);
});

test("signed out part-way, the read is cut short without stopping the copies, and waits for the reader to sign in", async () => {
  const box = engineBox({
    [subsURL(1)]: subscriptionsPage(1, ["5"], { next: true }),
    [subsURL(2)]: html(subsURL(2), '<body class="logged-out"><form action="/users/login"></form></body>'),
  });
  await box.start();
  await box.engine.readSubscriptions();
  await box.drain();
  assert.equal(await box.engine.subscriptionsRead(), null);
  assert.equal((await box.engine.view()).stopped, null, "copies go on: works are read signed out");
  box.now += SUBSCRIPTIONS_RETRY_MS;
  assert.equal(await box.engine.readSubscriptions(), "no_user");
  await box.engine.noteUser(USER);
  assert.equal(await box.engine.readSubscriptions(), "started");
});

test("a read is as of its first page, not of when it was queued", async () => {
  const box = engineBox({ [subsURL(1)]: subscriptionsPage(1, ["5"]) });
  await box.start();
  await box.engine.readSubscriptions();
  box.now += 3 * 60 * 60_000;
  await box.drain();
  assert.equal((await box.engine.subscriptionsRead()).readAt, NOW + 3 * 60 * 60_000);
});

test("a backup still copying what its lists found keeps its run", async () => {
  const first = engineBox();
  await first.start();
  const state = first.stored.get("account-1");
  state.run = { purpose: "backup", user: USER, lists: ["bookmarks"], list: 1, page: 1, found: 1, status: "finished", held: true };
  state.queue = [{ workId: "7", pace: "reader", batch: true }];
  const box = engineBox({}, first.stored);
  assert.equal(await box.engine.readSubscriptions(), "busy");
  assert.equal(box.stored.get("account-1").run.purpose, "backup");
});

test("more subscriptions than Trace takes are never sent, and not read again for a day", async () => {
  const perPage = 20;
  const pages = Math.ceil((SUBSCRIPTIONS_MAX_WORKS + 1) / perPage);
  const answers = {};
  for (let page = 1; page <= pages; page += 1) {
    answers[subsURL(page)] = subscriptionsPage(page, Array.from({ length: perPage }, (_, i) => String((page - 1) * perPage + i + 1)), { next: true });
  }
  const box = engineBox(answers);
  await box.start();
  await box.engine.readSubscriptions();
  await box.drain(pages + 5);
  // It stops at the page cap or past the limit, whichever comes first.
  assert.ok(box.requests.length <= pages);
  assert.equal(await box.engine.subscriptionsRead(), null);
  assert.equal(box.ready, 0);
  box.now += SUBSCRIPTIONS_RETRY_MS;
  assert.equal(await box.engine.readSubscriptions(), "not_due");
  box.now = NOW + SUBSCRIPTIONS_EVERY_MS;
  assert.equal(await box.engine.readSubscriptions(), "started");
});

test("reading turned off, or Keep a Copy switched off, leaves nothing of the reads", async () => {
  const box = engineBox({ [subsURL(1)]: subscriptionsPage(1, ["5"]) });
  await box.start();
  await box.engine.readSubscriptions();
  await box.drain();
  assert.ok(await box.engine.subscriptionsRead());
  await box.engine.stopSubscriptions();
  assert.equal(await box.engine.subscriptionsRead(), null);
  assert.equal(box.stored.get("account-1").ao3Subscriptions, undefined);
  // On again: read at once, not a day later.
  assert.equal(await box.engine.readSubscriptions(), "started");
  await box.engine.updateSettings({ enabled: false });
  assert.equal(box.stored.get("account-1").ao3Subscriptions, undefined);
  assert.equal(box.stored.get("account-1").run, null);
  assert.equal(await box.engine.readSubscriptions(), "off");
});

const entry = (status) => ({ status });
const OVERLAY = {
  syncVersion: "2026-12-09T10:00:00.000Z",
  workPreferences: {},
  entries: {
    "ao3:71": { ...entry("READING"), chapters: { current: 4, total: 10 }, catchupState: "BEHIND", newChapterCount: 2 },
    "ao3:72": entry("DROPPED"),
    "ao3:73": entry("PAUSED"),
    "ffn:74": entry("READING"),
  },
};

test("with the rule's works, exactly those are kept, and every other AO3 work in the Library stops updating", () => {
  const list = libraryList(OVERLAY, 20_000, ["71", "72", "99"]);
  assert.deepEqual(list.keep, [{ workId: "71", chapters: 6 }, { workId: "72", chapters: null }, { workId: "99", chapters: null }]);
  assert.deepEqual(list.drop, ["73"]);
  // The rule's answer is whole, however large the Library.
  assert.equal(list.whole, true);
  // Without one: every status but Dropped, as before.
  assert.deepEqual(libraryList(OVERLAY, 3).keep.map((work) => work.workId), ["71", "73"]);
  assert.deepEqual(libraryList(OVERLAY, 3, []).keep, []);
});

/** Trace's Library copies over a recording engine, with the rule and sync answered as set. */
function copiesBox({ filters = true, rule = null, unsent = null, send = "sent", read = "started" } = {}) {
  const calls = { syncs: [], rules: [], sends: [], sent: [], stops: 0, reads: 0, wakes: 0, forgot: 0 };
  const box = { calls, rule, unsent, send };
  const copies = new TraceLibraryCopies({
    engine: {
      updateSettings: async () => undefined,
      syncLibrary: async (list) => { calls.syncs.push(list); return { added: 0, released: 0 }; },
      useScope: async () => undefined,
      switchOff: async () => undefined,
      readSubscriptions: async () => { calls.reads += 1; return read; },
      subscriptionsRead: async () => box.unsent,
      subscriptionsSent: async (readAt) => { calls.sent.push(readAt); box.unsent = null; },
      stopSubscriptions: async () => { calls.stops += 1; },
    },
    scopes: async () => [],
    wake: () => { calls.wakes += 1; },
    library: async () => ({ accountId: "account-1", overlay: OVERLAY, libraryCount: 3, keepACopy: true, keepACopyFilters: filters }),
    readPref: async () => true,
    alarm: () => undefined,
    rule: async (accountId, refresh) => { calls.rules.push([accountId, refresh]); return box.rule; },
    sendSubscriptions: async (accountId, value) => { calls.sends.push([accountId, value]); return box.send; },
    forgetRule: async () => { calls.forgot += 1; },
  });
  return { copies, box, calls };
}

test("Trace's switch on, the queue copies the rule's works; with no list known, or the switch off, every status but Dropped", async () => {
  const on = copiesBox({ rule: { version: 3, works: ["72"], readAo3Subscriptions: false } });
  await on.copies.prefChanged(true);
  assert.deepEqual(on.calls.rules, [["account-1", true]]);
  assert.deepEqual(on.calls.syncs, [{ keep: [{ workId: "72", chapters: null }], drop: ["71", "73"], whole: true }]);
  // Not reading: nothing of the reads stays.
  assert.equal(on.calls.stops, 1);
  assert.equal(on.calls.reads, 0);

  const unknown = copiesBox({ rule: null });
  await unknown.copies.prefChanged(true);
  assert.deepEqual(unknown.calls.syncs[0].keep.map((work) => work.workId), ["71", "73"]);
  assert.equal(unknown.calls.stops, 0, "an unknown answer changes nothing");

  const off = copiesBox({ filters: false, rule: { version: 3, works: ["72"], readAo3Subscriptions: true } });
  await off.copies.prefChanged(true);
  assert.deepEqual(off.calls.rules, []);
  assert.deepEqual(off.calls.syncs[0].keep.map((work) => work.workId), ["71", "73"]);
  assert.equal(off.calls.stops, 1);

  const gone = copiesBox({ rule: "off" });
  await gone.copies.prefChanged(true);
  assert.deepEqual(gone.calls.syncs[0].keep.map((work) => work.workId), ["71", "73"]);
});

test("while the reader says yes, a read starts when due, a whole one is sent, and 'off' from Trace stops reading", async () => {
  const yes = { version: 3, works: ["71"], readAo3Subscriptions: true };
  const { copies, box, calls } = copiesBox({ rule: yes });
  await copies.prefChanged(true);
  assert.equal(calls.reads, 1);
  assert.equal(calls.wakes, 2, "the queue is woken for the read");

  box.unsent = { workIds: ["5", "71"], readAt: NOW };
  box.send = "later";
  await copies.sync(false);
  assert.deepEqual(calls.sends, [["account-1", { workIds: ["5", "71"], readAt: NOW }]]);
  assert.deepEqual(calls.sent, [], "kept to try again");
  box.send = "sent";
  await copies.sync(false);
  assert.deepEqual(calls.sent, [NOW]);

  box.unsent = { workIds: ["5"], readAt: NOW + 1 };
  box.send = "off";
  await copies.sync(true);
  assert.equal(calls.stops, 1);

  box.unsent = { workIds: ["5"], readAt: NOW + 2 };
  box.send = "dropped";
  await copies.sync(true);
  assert.deepEqual(calls.sent, [NOW, NOW + 2], "a read Trace refuses is let go");

  // The account leaving, and the switch off, forget the rule's list kept here.
  await copies.accountLeft();
  await copies.prefChanged(false);
  assert.equal(calls.forgot, 2);
});

// --- Trace's answers ---------------------------------------------------------------

const json = (body, { status = 200, headers = {} } = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

/** A session that answers as `account`, with a fetch answering from `respond`. */
function filtersBox(respond, { account = "account-1", storage = new Map() } = {}) {
  const box = { requests: [], account, storage };
  const fetchImpl = async (url, init) => {
    box.requests.push({ url, method: init.method, headers: init.headers, body: init.body });
    return respond(url, init);
  };
  const session = {
    publicationScope: () => (box.account ? { accountId: box.account, epoch: 1 } : null),
    async executeAuthenticated(effect) {
      const result = await effect("secret-token");
      if (result.kind === "success") return { kind: "published", value: result.value };
      return result.kind === "auth_rejected" ? { kind: "auth_rejected", recovery: "reconnect_required" } : { kind: "unavailable" };
    },
  };
  const store = {
    get: async (key) => (box.storage.has(key) ? { [key]: structuredClone(box.storage.get(key)) } : {}),
    set: async (items) => { for (const [key, value] of Object.entries(items)) box.storage.set(key, structuredClone(value)); },
    remove: async (key) => { box.storage.delete(key); },
  };
  box.filters = new KeepACopyFilters({ session, api: new KeepACopyFiltersApi(fetchImpl, API), storage: store });
  box.fresh = () => new KeepACopyFilters({ session, api: new KeepACopyFiltersApi(fetchImpl, API), storage: store });
  return box;
}

test("the works list is asked with the last ETag, kept for when Trace can't be reached, and only for its own account", async () => {
  let answer = () => json({ data: { version: 3, works: ["101", "202"], readAo3Subscriptions: true } }, { headers: { ETag: '"w1"' } });
  const box = filtersBox(() => answer());
  assert.deepEqual(await box.filters.rule("account-1", true), { version: 3, works: ["101", "202"], readAo3Subscriptions: true });
  assert.equal(box.requests[0].url, WORKS_URL);
  assert.equal(box.requests[0].headers.Authorization, "Bearer secret-token");
  assert.equal(box.requests[0].headers["If-None-Match"], undefined);

  // Not refreshed: the list kept, asked of no one.
  await box.filters.rule("account-1", false);
  assert.equal(box.requests.length, 1);

  answer = () => new Response(null, { status: 304 });
  assert.deepEqual((await box.filters.rule("account-1", true)).works, ["101", "202"]);
  assert.equal(box.requests[1].headers["If-None-Match"], '"w1"');

  answer = () => { throw new TypeError("offline"); };
  assert.deepEqual((await box.filters.rule("account-1", true)).works, ["101", "202"]);
  // A background started again reads the list kept.
  assert.deepEqual((await box.fresh().rule("account-1", true)).works, ["101", "202"]);

  // An answer that isn't a list, or a list with a malformed id, changes nothing.
  answer = () => json({ data: { version: 4, works: ["101", "ao3:7"], readAo3Subscriptions: true } });
  assert.deepEqual((await box.filters.rule("account-1", true)).works, ["101", "202"]);

  // Another account never uses this one's list.
  box.account = "account-2";
  assert.equal(await box.filters.rule("account-2", true), null);

  // Trace's switch off: the list goes.
  box.account = "account-1";
  answer = () => json({ error: "Not found" }, { status: 404 });
  assert.equal(await box.filters.rule("account-1", true), "off");
  assert.equal(box.storage.has(KEEP_A_COPY_WORKS_KEY), false);
});

test("the popup's count stores nothing, and a list forgotten while it was asked for isn't kept", async () => {
  let release;
  let gate = null;
  const box = filtersBox(async () => {
    await gate;
    return json({ data: { version: 1, works: ["101"], readAo3Subscriptions: true } }, { headers: { ETag: '"w1"' } });
  });
  assert.deepEqual((await box.filters.rule("account-1", true, false)).works, ["101"]);
  assert.equal(box.storage.has(KEEP_A_COPY_WORKS_KEY), false);

  gate = new Promise((resolve) => { release = resolve; });
  const asked = box.filters.rule("account-1", true);
  await new Promise((resolve) => setTimeout(resolve, 10));
  await box.filters.forget();
  release();
  assert.deepEqual((await asked).works, ["101"]);
  assert.equal(box.storage.has(KEEP_A_COPY_WORKS_KEY), false);
  // Asked again, it is kept.
  await box.filters.rule("account-1", true);
  assert.equal(box.storage.get(KEEP_A_COPY_WORKS_KEY).accountId, "account-1");
});

test("a works answer is read strictly", () => {
  assert.deepEqual(readRuleWorks({ version: 0, works: [], readAo3Subscriptions: false }), { version: 0, works: [], readAo3Subscriptions: false });
  for (const data of [null, { version: -1, works: [], readAo3Subscriptions: false }, { version: 1, works: "101", readAo3Subscriptions: false },
    { version: 1, works: [101], readAo3Subscriptions: false }, { version: 1, works: ["0101"], readAo3Subscriptions: false }, { version: 1, works: [] }]) {
    assert.equal(readRuleWorks(data), null);
  }
});

test("a read is sent as work ids and its time, and nothing else; Trace's answer says what becomes of it", async () => {
  let answer = () => json({ data: { ao3Subscriptions: { readAt: "2026-12-09T10:00:00.000Z", syncedAt: "2026-12-09T10:00:05.000Z", workCount: 2 } } });
  const box = filtersBox((url) => (url === WORKS_URL ? json({ data: { version: 1, works: [], readAo3Subscriptions: true } }) : answer()));
  const read = { workIds: ["101", "202"], readAt: NOW };
  assert.equal(await box.filters.sendSubscriptions("account-1", read), "sent");
  assert.equal(box.requests[0].url, SYNC_URL);
  assert.equal(box.requests[0].method, "POST");
  assert.deepEqual(JSON.parse(box.requests[0].body), { workIds: ["101", "202"], readAt: "2026-12-09T10:00:00.000Z" });

  answer = () => json({ error: "Too many requests" }, { status: 429 });
  assert.equal(await box.filters.sendSubscriptions("account-1", read), "later");
  answer = () => json({ error: "Invalid request" }, { status: 400 });
  assert.equal(await box.filters.sendSubscriptions("account-1", read), "dropped");
  answer = () => json({ error: "Unauthorized" }, { status: 401 });
  assert.equal(await box.filters.sendSubscriptions("account-1", read), "later");

  // Reading turned off in Trace: no more reads until its list says yes again.
  await box.filters.rule("account-1", true);
  answer = () => json({ error: "Off", code: "AO3_SUBSCRIPTIONS_OFF" }, { status: 409 });
  assert.equal(await box.filters.sendSubscriptions("account-1", read), "off");
  assert.equal((await box.filters.rule("account-1", false)).readAo3Subscriptions, false);

  // Another account signed in now, or more ids than Trace takes: nothing is sent.
  const before = box.requests.length;
  box.account = "account-2";
  assert.equal(await box.filters.sendSubscriptions("account-1", read), "later");
  box.account = "account-1";
  const many = Array.from({ length: MAX_SYNC_WORK_IDS + 1 }, (_, i) => String(i + 1));
  assert.equal(await box.filters.sendSubscriptions("account-1", { workIds: many, readAt: NOW }), "dropped");
  assert.equal(box.requests.length, before);
});
