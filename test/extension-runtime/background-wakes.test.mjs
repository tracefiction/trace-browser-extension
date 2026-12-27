import assert from "node:assert/strict";
import test from "node:test";
import { IDBFactory } from "fake-indexeddb";

import {
  BrowserPrivateRecordDatabase,
  PRIVATE_RECORD_KEYS,
} from "../../.trace-build/extension-runtime/private-database.mjs";
import { installSessionRuntime } from "../../.trace-build/extension-runtime/controller.mjs";

const NOON = Date.parse("2026-12-01T12:00:00.000Z");
const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const ENTRY_ID = "00000000-0000-4000-8000-000000000123";
const KEY = "ffn:99200022";
const pageSender = { tab: { id: 4, url: "https://www.fanfiction.net/s/99200022/1/" }, frameId: 0 };
const popupSender = { url: "chrome-extension://trace/popup.html" };
const webSender = {
  id: "trace",
  url: "https://www.tracefiction.com/apps",
  tab: { url: "https://www.tracefiction.com/apps" },
  frameId: 0,
  documentLifecycle: "active",
};
const MARKS = { type: "TRACE_ACCOUNT_PROJECTION_GET", workKeys: [KEY] };
const STATUS = { type: "TRACE_EXTENSION_STATUS_QUERY", nonce: "n1" };

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

/** One reader's browser: its storage outlives the background, which can be stopped and woken. */
async function browser(t, { os = "mac", native = null, tabs = null } = {}) {
  t.mock.timers.enable({ apis: ["Date"], now: NOON });
  const databaseFactory = new IDBFactory();
  const database = new BrowserPrivateRecordDatabase(databaseFactory);
  await database.put(PRIVATE_RECORD_KEYS.sessionEnvelope, {
    version: 1, epoch: 1, desired: "connected", accountId: "account-a", credentialRef: "ref-a",
  });
  await database.put(PRIVATE_RECORD_KEYS.sessionCredentials, {
    version: 1, entries: { "ref-a": "key-a" },
  });
  const trace = {
    accounts: { "key-a": "account-a" },
    status: "READING",
    pro: false,
    libraryCount: 1,
    refuse: null,
    offline: false,
    slowLibrary: false,
    full: false,
  };
  const asked = [];
  const local = {};
  const retries = [];
  const fetch = async (url, options = {}) => {
    const path = new URL(url).pathname.replace("/api/extension/", "");
    asked.push(path);
    if (trace.offline || (trace.slowLibrary && path === "library-overlay")) throw new TypeError("offline");
    const key = options.headers?.Authorization?.replace("Bearer ", "");
    const account = trace.accounts[key];
    if (trace.refuse !== null) return json({}, trace.refuse);
    if (account === undefined) return json({ code: "EXTENSION_CREDENTIAL_INVALID" }, 401);
    if (trace.libraryStatus && path === "library-overlay") return json({}, trace.libraryStatus);
    if (path === "account") {
      return json({
        account_id: account, pro: trace.pro, library_count: trace.libraryCount,
        first_story_completed_at: null, cap: { limit: 50 },
      });
    }
    const entry = { status: trace.status, entryId: ENTRY_ID, chapters: { current: 1, total: 2 } };
    if (path === "library-overlay") {
      return json({ success: true, data: {
        entries: account === "account-a" && trace.status !== null ? { [KEY]: entry } : {},
        workPreferences: {}, syncVersion: "2026-12-01T00:00:00.000Z",
      } });
    }
    if (path === "track" && trace.full) return json({ code: "FREE_LIMIT_REACHED" }, 402);
    if (path === "track") {
      return json({ success: true, data: {
        entry_id: ENTRY_ID, type: "updated", work_key: KEY, entry,
        syncVersion: "2026-12-01T00:00:00.000Z",
      } });
    }
    if (path === "library/metadata-refresh") {
      return json({ success: true, data: { updated: 1, ignored: 0 } });
    }
    return json({ success: true, data: {} });
  };
  const wake = () => installSessionRuntime({
    mode: "kernel",
    databaseFactory,
    alarms: { async clear() { return true; }, create() {} },
    runtime: {
      id: "trace",
      onMessage: { addListener() {} },
      async getPlatformInfo() { return { os }; },
      async sendNativeMessage(message) {
        await native?.wait?.();
        return message.type === "TRACE_IOS_AUTH_TOKEN_REQUEST" && native?.key
          ? { ok: true, protocolVersion: 3, credential: native.key, credentialKind: "access_token" }
          : { ok: false, error: "missing_token" };
      },
    },
    tabs: tabs ?? { async query() { return []; }, async sendMessage() { return null; } },
    storageArea: {
      async get(keys) {
        return Object.fromEntries([keys].flat().filter((key) => key in local).map((key) => [key, local[key]]));
      },
      async set(values) { Object.assign(local, values); },
      async remove(keys) { for (const key of [keys].flat()) delete local[key]; },
    },
    storageMode: "promise",
    retryClock: { setTimeout: (run, ms) => retries.push({ run, ms }), clearTimeout() {} },
    fetch,
    apiBase: "https://api.tracefiction.com",
    webOrigin: "https://www.tracefiction.com",
    randomId: () => crypto.randomUUID(),
  });
  const settle = async () => {
    for (let turn = 0; turn < 60; turn += 1) await new Promise((resolve) => setImmediate(resolve));
  };
  return {
    trace, asked, database, retries, wake, settle,
    async later(ms) {
      await settle();
      t.mock.timers.setTime(Date.now() + ms);
    },
    /** What was asked of Trace since the last look. */
    async requests() {
      await settle();
      return asked.splice(0).sort();
    },
  };
}

/** A browser whose reader has already looked at one page. */
async function usedBrowser(t, options) {
  const reader = await browser(t, options);
  const first = await reader.wake().handle(MARKS, pageSender);
  assert.equal(first.projection.entries[KEY].status, "READING");
  assert.deepEqual(await reader.requests(), ["account", "account", "library-overlay"]);
  return reader;
}

test("waking the background asks Trace nothing", async (t) => {
  const reader = await usedBrowser(t);
  for (let wakes = 0; wakes < 5; wakes += 1) {
    await reader.later(10 * MINUTE);
    reader.wake();
  }
  assert.deepEqual(await reader.requests(), []);
});

test("a page after a wake asks for the Library once, and again only after 30 seconds", async (t) => {
  const reader = await usedBrowser(t);
  await reader.later(29 * SECOND);
  await reader.wake().handle(MARKS, pageSender);
  assert.deepEqual(await reader.requests(), []);

  await reader.later(SECOND);
  reader.trace.status = "COMPLETED";
  const awake = reader.wake();
  const answers = await Promise.all([1, 2, 3].map(() => awake.handle(MARKS, pageSender)));
  assert.ok(answers.every((answer) => answer.projection.entries[KEY].status === "COMPLETED"));
  assert.deepEqual(await reader.requests(), ["library-overlay"]);
});

test("the account is read again after an hour, and checked after a day", async (t) => {
  const reader = await usedBrowser(t);
  await reader.later(HOUR);
  await reader.wake().handle(MARKS, pageSender);
  assert.deepEqual(await reader.requests(), ["account", "library-overlay"]);
  await reader.later(24 * HOUR);
  await reader.wake().handle(MARKS, pageSender);
  assert.deepEqual(await reader.requests(), ["account", "account", "library-overlay"]);
});

test("a key turned down since the last wake shows no marks on the next page", async (t) => {
  const reader = await usedBrowser(t);
  for (const refuse of [401, 410]) {
    reader.trace.refuse = refuse;
    await reader.later(MINUTE);
    const answer = await reader.wake().handle(MARKS, pageSender);
    assert.equal(answer.snapshot.state, "reconnect_required");
    assert.deepEqual(answer.projection.entries, {});
    assert.equal(await reader.database.get(PRIVATE_RECORD_KEYS.sessionCheck), null);
    const next = await reader.wake().handle(MARKS, pageSender);
    assert.equal(next.snapshot.state, "reconnect_required");
    reader.trace.refuse = null;
    await reader.database.put(PRIVATE_RECORD_KEYS.sessionEnvelope, {
      version: 1, epoch: 1, desired: "connected", accountId: "account-a", credentialRef: "ref-a",
    });
    await reader.database.put(PRIVATE_RECORD_KEYS.sessionCredentials, {
      version: 1, entries: { "ref-a": "key-a" },
    });
    await reader.wake().handle(MARKS, pageSender);
  }
});

test("a save with a key turned down since the last wake says to reconnect", async (t) => {
  const reader = await usedBrowser(t);
  reader.trace.accounts = {};
  await reader.later(MINUTE);
  const answer = await reader.wake().handle({
    type: "TRACE_AUTO_TRACK",
    workKey: KEY,
    payload: { s: "ffn", at: "2026-12-01T12:00:00.000Z", item: {
      src: "ffn", ctx: "story", u: pageSender.tab.url, t: "A story", chn: 1, cht: 2,
    } },
  }, pageSender);
  assert.equal(answer.ok, false);
  assert.equal(answer.snapshot.state, "reconnect_required");
});

test("Trace's website is told about the account only on a recent check", async (t) => {
  const reader = await usedBrowser(t);
  await reader.later(29 * SECOND);
  assert.equal((await reader.wake().handle(STATUS, webSender)).connected, true);
  assert.deepEqual(await reader.requests(), []);

  reader.trace.accounts = {};
  await reader.later(MINUTE);
  assert.equal((await reader.wake().handle(STATUS, webSender)).connected, false);
  assert.deepEqual(await reader.requests(), ["account"]);
});

test("signing out leaves nothing for the next wake", async (t) => {
  const reader = await usedBrowser(t);
  await reader.wake().handle({ type: "TRACE_SESSION_ACTION", action: "disconnect" }, popupSender);
  await reader.requests();
  assert.equal(await reader.database.get(PRIVATE_RECORD_KEYS.sessionCheck), null);
  assert.equal(await reader.database.get(PRIVATE_RECORD_KEYS.projectionTimes), null);
  const answer = await reader.wake().handle(MARKS, pageSender);
  assert.equal(answer.snapshot.state, "signed_out");
  assert.deepEqual(answer.projection.entries, {});
  assert.deepEqual(await reader.requests(), []);
});

test("another account in the iPhone app is taken up on the page's first question", async (t) => {
  const native = { key: "key-a" };
  const reader = await usedBrowser(t, { os: "ios", native });
  reader.trace.accounts = { "key-b": "account-b" };
  native.key = "key-b";
  await reader.later(MINUTE);
  const awake = reader.wake();
  const answer = await awake.handle(MARKS, pageSender);
  assert.equal(answer.snapshot.state, "connected");
  assert.equal(awake.publicationScope().accountId, "account-b");
  assert.deepEqual(answer.projection.entries, {});
});

test("a clock that moved never keeps an old Library", async (t) => {
  const reader = await usedBrowser(t);
  await reader.later(-3 * HOUR);
  await reader.wake().handle(MARKS, pageSender);
  assert.deepEqual(await reader.requests(), ["account", "account", "library-overlay"]);
  await reader.later(3 * HOUR);
  await reader.wake().handle(MARKS, pageSender);
  assert.deepEqual(await reader.requests(), ["account", "library-overlay"]);
});

test("times without the Library they were for count for nothing", async (t) => {
  const reader = await usedBrowser(t);
  await reader.database.delete(PRIVATE_RECORD_KEYS.accountData);
  const answer = await reader.wake().handle(MARKS, pageSender);
  assert.equal(answer.projection.entries[KEY].status, "READING");
  assert.deepEqual(await reader.requests(), ["account", "library-overlay"]);

  for (const stored of ["yesterday", {}, { version: 2 }]) {
    await reader.database.put(PRIVATE_RECORD_KEYS.sessionCheck, stored);
    await reader.database.put(PRIVATE_RECORD_KEYS.projectionTimes, stored);
    await reader.wake().handle(MARKS, pageSender);
    assert.deepEqual(await reader.requests(), ["account", "account", "library-overlay"]);
  }
});

test("while the Library is full the account is as fresh as the Library", async (t) => {
  const reader = await usedBrowser(t);
  Object.assign(reader.trace, { status: null, full: true, libraryCount: 50 });
  await reader.later(MINUTE);
  const blocked = await reader.wake().handle({
    type: "TRACE_QUICK_ADD",
    workKey: KEY,
    payload: { s: "ffn", at: "2026-12-01T12:00:00.000Z", item: {
      src: "ffn", ctx: "story", u: pageSender.tab.url, t: "A story", chn: 1, cht: 2,
    } },
  }, pageSender);
  assert.equal(blocked.error, "free_limit_reached");
  await reader.requests();

  await reader.later(MINUTE);
  const still = await reader.wake().handle(MARKS, pageSender);
  assert.notEqual(still.projection.capacity, null);
  assert.deepEqual(await reader.requests(), ["account", "library-overlay"]);

  reader.trace.pro = true;
  await reader.later(MINUTE);
  const upgraded = await reader.wake().handle(MARKS, pageSender);
  assert.equal(upgraded.projection.capacity, null);
});

test("the popup reads the account, however recent the page's Library", async (t) => {
  const reader = await usedBrowser(t);
  await reader.later(MINUTE);
  await reader.wake().handle(MARKS, pageSender);
  await reader.requests();
  Object.assign(reader.trace, { pro: true, libraryCount: 9 });
  const popup = await reader.wake().handle({ type: "TRACE_POPUP_GET_STATE" }, popupSender);
  assert.equal(popup.pro, true);
  assert.equal(popup.libraryCount, 9);
  assert.deepEqual(await reader.requests(), ["account"]);
});

test("a change to the Library's details is asked for again after a wake", async (t) => {
  const reader = await usedBrowser(t);
  const listing = "https://www.fanfiction.net/book/Example/";
  const sent = await reader.wake().handle({
    type: "TRACE_LIBRARY_METADATA_REFRESH",
    payload: { items: [{ source: "ffn", sourceStoryId: "99200022", url: pageSender.tab.url, title: "A story" }] },
  }, { tab: { id: 4, url: listing }, frameId: 0 });
  assert.equal(sent.command.kind, "accepted");
  await reader.requests();
  await reader.wake().handle(MARKS, pageSender);
  assert.deepEqual(await reader.requests(), ["library-overlay"]);
});

test("offline after a wake keeps the last marks and tries again", async (t) => {
  const reader = await usedBrowser(t);
  reader.trace.offline = true;
  await reader.later(MINUTE);
  const awake = reader.wake();
  const answer = await awake.handle(MARKS, pageSender);
  assert.equal(answer.snapshot.state, "degraded");
  assert.equal(answer.projection.entries[KEY].status, "READING");
  assert.equal(reader.retries.length, 1);

  reader.trace.offline = false;
  reader.retries[0].run();
  await reader.settle();
  assert.equal((await awake.handle(MARKS, pageSender)).snapshot.state, "connected");
});

test("a Library read that fails while the account answers keeps the session", async (t) => {
  const reader = await usedBrowser(t);
  reader.trace.slowLibrary = true;
  await reader.later(MINUTE);
  const awake = reader.wake();
  const answer = await awake.handle(MARKS, pageSender);
  assert.equal(answer.snapshot.state, "connected");
  assert.equal(answer.projection.entries[KEY].status, "READING");
  assert.deepEqual(await reader.requests(), ["account", "library-overlay"]);
  await awake.handle(MARKS, pageSender);
  assert.deepEqual(await reader.requests(), [], "not asked again at once");
});

const story = (type) => ({
  type,
  workKey: KEY,
  payload: { s: "ffn", at: "2026-12-01T12:00:00.000Z", item: {
    src: "ffn", ctx: "story", u: pageSender.tab.url, t: "A story", chn: 1, cht: 2,
  } },
});

const turns = async (count) => {
  for (let turn = 0; turn < count; turn += 1) await new Promise((resolve) => setImmediate(resolve));
};

test("saves sent with the marks still work when the iPhone app has a new key", async (t) => {
  for (const account of ["account-a", "account-b"]) {
    for (const appTurns of [0, 4, 20]) {
      for (const before of [0, 1, 2, 3, 5, 8, 12, 18, 25, 40]) {
        const when = `${account}, app ${appTurns}, save ${before}`;
        const native = { key: "key-a", wait: () => turns(appTurns) };
        const reader = await usedBrowser(t, { os: "ios", native });
        reader.trace.accounts = { "key-new": account };
        native.key = "key-new";
        reader.trace.status = "PLANNING";
        await reader.later(MINUTE);
        const awake = reader.wake();
        const marks = awake.handle(MARKS, pageSender);
        await turns(before);
        const [seen, saved, status] = await Promise.all([
          marks,
          awake.handle(story("TRACE_AUTO_TRACK"), pageSender),
          awake.handle(STATUS, webSender),
        ]);
        assert.equal(seen.snapshot.state, "connected", when);
        assert.equal(saved.ok, true, `${when}: ${saved.error}`);
        if (account === "account-a") assert.equal(status.connected, true, when);
        assert.equal(awake.publicationScope().accountId, account, when);
        // The other account's marks, if any, are from the save just made in it.
        if (account === "account-a") assert.equal(seen.projection.entries[KEY]?.status, "PLANNING", when);
        else assert.notEqual(seen.projection.entries[KEY]?.status, "READING", when);
        await reader.settle();
        assert.equal(reader.asked.filter((path) => path === "track").length <= 2, true, when);
        t.mock.timers.reset();
      }
    }
  }
});

test("a save made just as a computer's old key is turned down waits for the new one", async (t) => {
  for (let before = 0; before < 60; before += 1) {
    const reader = await usedBrowser(t, { tabs: {
      async query() { return [{ id: 9, url: "https://www.tracefiction.com/library" }]; },
      async sendMessage(_tab, message) {
        await turns(4);
        return { ok: true, requestId: message.requestId, token: "key-new" };
      },
    } });
    reader.trace.accounts = { "key-new": "account-a" };
    await reader.later(MINUTE);
    const awake = reader.wake();
    const marks = awake.handle(MARKS, pageSender);
    await turns(before);
    const [seen, saved] = await Promise.all([marks, awake.handle(story("TRACE_AUTO_TRACK"), pageSender)]);
    assert.equal(seen.snapshot.state, "connected", `save ${before}`);
    assert.equal(saved.ok, true, `save ${before}: ${saved.error}`);
    t.mock.timers.reset();
  }
});

test("signing out doesn't wait for a key that's being replaced", async (t) => {
  let tabAsked = () => {};
  const asked = new Promise((resolve) => { tabAsked = resolve; });
  const reader = await usedBrowser(t, { tabs: {
    async query() { return [{ id: 9, url: "https://www.tracefiction.com/library" }]; },
    sendMessage() { tabAsked(); return new Promise(() => {}); },
  } });
  reader.trace.accounts = {};
  await reader.later(MINUTE);
  const awake = reader.wake();
  void awake.handle(MARKS, pageSender);
  await asked;
  const out = await awake.handle({ type: "TRACE_SESSION_ACTION", action: "disconnect" }, popupSender);
  assert.equal(out.snapshot.state, "signed_out");
  assert.equal(await reader.database.get(PRIVATE_RECORD_KEYS.sessionCheck), null);
});

test("a full Library doesn't hide a key that's been turned down", async (t) => {
  const reader = await usedBrowser(t);
  Object.assign(reader.trace, { status: null, full: true, libraryCount: 50 });
  await reader.later(MINUTE);
  assert.equal(
    (await reader.wake().handle(story("TRACE_QUICK_ADD"), pageSender)).error,
    "free_limit_reached",
  );
  await reader.settle();
  reader.trace.accounts = {};
  await reader.later(20 * HOUR);
  const answer = await reader.wake().handle(story("TRACE_QUICK_ADD"), pageSender);
  assert.equal(answer.ok, false);
  assert.equal(answer.snapshot.state, "reconnect_required");
});

test("a save or a filter sync ends the session of a deleted account", async (t) => {
  const reader = await usedBrowser(t);
  const { sessionEnvelope, sessionCredentials } = PRIVATE_RECORD_KEYS;
  const envelope = await reader.database.get(sessionEnvelope);
  const credentials = await reader.database.get(sessionCredentials);
  const listing = { tab: { id: 4, url: "https://archiveofourown.org/works" }, frameId: 0 };
  for (const [message, sender] of [
    [story("TRACE_QUICK_ADD"), pageSender],
    [story("TRACE_AUTO_TRACK"), pageSender],
    [{ type: "TRACE_AO3_SAVED_FILTERS_SYNC_REQUEST" }, listing],
  ]) {
    await reader.later(MINUTE);
    reader.trace.refuse = 410;
    const awake = reader.wake();
    await awake.handle(message, sender);
    assert.equal(awake.snapshot().state, "reconnect_required", message.type);
    await reader.settle();
    assert.equal(await reader.database.get(PRIVATE_RECORD_KEYS.sessionCheck), null);
    reader.trace.refuse = null;
    await reader.database.put(sessionEnvelope, envelope);
    await reader.database.put(sessionCredentials, credentials);
    await reader.wake().handle(MARKS, pageSender);
  }
});

test("Trace answering only with errors after a wake is tried again later", async (t) => {
  const reader = await usedBrowser(t);
  reader.trace.refuse = 503;
  await reader.later(MINUTE);
  const answer = await reader.wake().handle(MARKS, pageSender);
  assert.equal(answer.snapshot.state, "degraded");
  assert.equal(answer.projection.entries[KEY].status, "READING");
  assert.equal(reader.retries.length, 1);
});

test("a key that now answers for another account ends the session", async (t) => {
  const reader = await usedBrowser(t);
  reader.trace.accounts = { "key-a": "account-b" };
  await reader.later(2 * HOUR);
  const answer = await reader.wake().handle(MARKS, pageSender);
  assert.equal(answer.snapshot.state, "reconnect_required");
  assert.deepEqual(answer.projection.entries, {});
});

test("a Library that was full takes stories again once some are removed", async (t) => {
  const reader = await usedBrowser(t);
  // Read at 45, then filled from another device before the hour is up.
  reader.trace.libraryCount = 45;
  await reader.later(HOUR);
  await reader.wake().handle(MARKS, pageSender);
  Object.assign(reader.trace, { status: null, full: true, libraryCount: 50 });
  await reader.later(MINUTE);
  const awake = reader.wake();
  await awake.handle(MARKS, pageSender);
  assert.equal((await awake.handle(story("TRACE_QUICK_ADD"), pageSender)).error, "free_limit_reached");

  Object.assign(reader.trace, { full: false, libraryCount: 48 });
  await reader.later(MINUTE);
  const later = reader.wake();
  assert.equal((await later.handle(MARKS, pageSender)).projection.capacity, null);
  reader.trace.status = "PLANNING";
  assert.equal((await later.handle(story("TRACE_QUICK_ADD"), pageSender)).ok, true);
});

test("a Library read Trace refuses isn't repeated for every page", async (t) => {
  for (const libraryStatus of [429, 503]) {
    const reader = await usedBrowser(t);
    reader.trace.libraryStatus = libraryStatus;
    await reader.later(MINUTE);
    const awake = reader.wake();
    for (let page = 0; page < 5; page += 1) {
      const answer = await awake.handle(MARKS, pageSender);
      assert.equal(answer.snapshot.state, "connected");
      assert.equal(answer.projection.entries[KEY].status, "READING");
      await reader.later(SECOND);
    }
    assert.deepEqual(await reader.requests(), ["account", "library-overlay"]);
    t.mock.timers.reset();
  }
});
