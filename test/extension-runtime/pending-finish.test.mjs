import assert from "node:assert/strict";
import test from "node:test";
import { IDBFactory } from "fake-indexeddb";

import {
  BrowserPrivateRecordDatabase,
  PRIVATE_RECORD_KEYS,
} from "../../.trace-build/extension-runtime/private-database.mjs";
import {
  FINISH_WAITING_CLEARED_MESSAGE,
  PENDING_FINISH_ALARM,
  PENDING_FINISH_MAX_AGE_MS,
  PendingFinishQueue,
  keepsFinishAfterFailure,
  retriesFailedFinish,
} from "../../.trace-build/extension-runtime/pending-finish.mjs";
import { installSessionRuntime } from "../../.trace-build/extension-runtime/controller.mjs";

const ENTRY_ID = "00000000-0000-4000-8000-000000000123";
const OTHER_ENTRY_ID = "00000000-0000-4000-8000-000000000456";
const WORK_KEY = "ffn:99200022";

function finishCommand(workKey = WORK_KEY, overrides = {}) {
  return {
    kind: "finish_qualification",
    hostKind: "ffn",
    workKey,
    entryId: ENTRY_ID,
    source: "ffn",
    chapter: 12,
    total: 12,
    state: "resolved",
    workStatus: "complete",
    resolutionSource: "source",
    ...overrides,
  };
}

function libraryEntry(status, entryId = ENTRY_ID) {
  const legacy = status === "SAVED" ? "PLANNING"
    : status === "FINISHED" ? "COMPLETED"
      : status === "CAUGHT_UP" ? "READING"
        : status;
  return { status: legacy, readerStatus: legacy, canonicalReaderStatus: status, entryId,
    chapters: { current: 12, total: 12 } };
}

function queue(clock = { now: () => Date.parse("2026-12-11T12:00:00.000Z") }) {
  const database = new BrowserPrivateRecordDatabase(new IDBFactory());
  return { database, pending: new PendingFinishQueue(database, clock), clock };
}

test("only failures that mean Trace couldn't be reached keep a finish answer", () => {
  assert.equal(retriesFailedFinish("unavailable"), true);
  assert.equal(retriesFailedFinish("rate_limited"), true);
  for (const reason of ["free_limit_reached", "invalid_request", "invalid_response", "confirmation_missing",
    "finish_qualification_disabled", "not_authenticated", "auth_expired", "stale"]) {
    assert.equal(retriesFailedFinish(reason), false, reason);
  }
  assert.equal(keepsFinishAfterFailure("auth_expired"), true, "the account decides what happens then");
  assert.equal(keepsFinishAfterFailure("finish_qualification_disabled"), false);
});

test("one answer waits per account and story: the latest, with the status from before the first", async () => {
  const { pending, database } = queue();
  assert.equal(await pending.queue("account-a", finishCommand(), "READING"), true);
  assert.equal(await pending.queue("account-a", finishCommand(WORK_KEY, {
    workStatus: "wip", resolutionSource: "reader",
  }), "PAUSED"), true);
  assert.equal(await pending.queue("account-b", finishCommand(), "READING"), true);

  const due = await pending.due("account-a");
  assert.equal(due.length, 1);
  const { kept, ...sent } = due[0].command;
  assert.deepEqual(sent, finishCommand(WORK_KEY, { workStatus: "wip", resolutionSource: "reader" }));
  assert.equal(kept.at, Date.parse("2026-12-11T12:00:00.000Z"));
  const stored = await database.get(PRIVATE_RECORD_KEYS.pendingFinish);
  assert.equal(stored.entries.find((entry) => entry.accountId === "account-a").status, "READING");
  assert.equal(await pending.waiting("account-a", WORK_KEY), true);
  assert.equal(await pending.waiting("account-a", "ffn:1"), false);
});

test("open signals and malformed answers aren't kept", async () => {
  const { pending } = queue();
  assert.equal(await pending.queue("account-a", { ...finishCommand(), state: "open" }), false);
  assert.equal(await pending.queue("account-a", finishCommand(WORK_KEY, { entryId: "nope" })), false);
  assert.equal(await pending.queue("account-a", finishCommand(WORK_KEY, { chapter: 11 })), false);
  assert.equal(await pending.queue("account-a", finishCommand(WORK_KEY, { workStatus: "abandoned" })), false,
    "the site never says abandoned");
  assert.equal(await pending.queue("", finishCommand()), false);
  assert.equal(await pending.any(), false);
});

test("a status changed elsewhere, a removal or Finished already drops the answer; unknown Library keeps it", async () => {
  const { pending } = queue();
  await pending.queue("account-a", finishCommand("ffn:1"), "READING");
  await pending.queue("account-a", finishCommand("ffn:2"), "READING");
  await pending.queue("account-a", finishCommand("ffn:3"), "READING");
  await pending.queue("account-a", finishCommand("ffn:4"), "READING");
  await pending.queue("account-a", finishCommand("ffn:5"), null);
  await pending.queue("account-a", finishCommand("ffn:6"), "READING");

  assert.deepEqual(await pending.prune("account-a", null), [], "nothing is dropped when the Library isn't known");
  const dropped = await pending.prune("account-a", {
    "ffn:1": libraryEntry("READING"),
    "ffn:2": libraryEntry("PAUSED"),
    "ffn:3": libraryEntry("FINISHED"),
    // ffn:4 removed
    "ffn:5": libraryEntry("PAUSED"),
    "ffn:6": libraryEntry("READING", OTHER_ENTRY_ID),
  });
  assert.deepEqual([...dropped].sort(), ["ffn:2", "ffn:3", "ffn:4", "ffn:6"]);
  assert.deepEqual((await pending.due("account-a")).map(({ command }) => command.workKey), ["ffn:1", "ffn:5"]);
});

test("this extension's own save moves the noted status, so it doesn't drop the answer", async () => {
  const { pending } = queue();
  await pending.queue("account-a", finishCommand(), "SAVED");
  await pending.settled("account-a", WORK_KEY, libraryEntry("READING"));
  assert.deepEqual(await pending.prune("account-a", { [WORK_KEY]: libraryEntry("READING") }), []);
  assert.deepEqual(await pending.prune("account-a", { [WORK_KEY]: libraryEntry("PAUSED") }), [WORK_KEY]);
});

test("a confirmed save showing Paused from elsewhere doesn't become the noted status", async () => {
  const { pending } = queue();
  await pending.queue("account-a", finishCommand(), "READING");
  // A save never pauses a story: the entry it returns shows a change made in the app.
  await pending.settled("account-a", WORK_KEY, libraryEntry("PAUSED"));
  assert.deepEqual(await pending.prune("account-a", { [WORK_KEY]: libraryEntry("PAUSED") }), [WORK_KEY]);
});

test("answers older than a week, other accounts' answers and everything on sign-out are thrown away", async () => {
  let now = Date.parse("2026-12-11T12:00:00.000Z");
  const { pending } = queue({ now: () => now });
  await pending.queue("account-a", finishCommand("ffn:1"));
  await pending.queue("account-b", finishCommand("ffn:2"));
  await pending.keepOnly("account-a");
  assert.equal(await pending.waiting("account-b", "ffn:2"), false);
  now += PENDING_FINISH_MAX_AGE_MS + 1;
  assert.equal(await pending.any(), false, "expired");
  now -= PENDING_FINISH_MAX_AGE_MS + 1;
  await pending.queue("account-a", finishCommand("ffn:3"));
  await pending.clear();
  assert.equal(await pending.any(), false);
});

test("an answer keeps the time and zone it was given in", async () => {
  const zone = process.env.TZ;
  let now = Date.parse("2026-12-11T22:30:00.000Z");
  const { pending, database } = queue({ now: () => now });
  try {
    process.env.TZ = "Asia/Tokyo";
    await pending.queue("account-a", finishCommand());
    process.env.TZ = "America/New_York";
    now += 2 * 24 * 60 * 60 * 1_000;
    assert.deepEqual((await pending.due("account-a"))[0].command.kept, {
      at: Date.parse("2026-12-11T22:30:00.000Z"), utcOffset: 540,
    });

    // Kept by an earlier version, or damaged: the zone the reader is in now.
    const stored = await database.get(PRIVATE_RECORD_KEYS.pendingFinish);
    for (const utcOffset of [undefined, "540", 900, 1.5]) {
      await database.put(PRIVATE_RECORD_KEYS.pendingFinish, {
        ...stored, entries: [{ ...stored.entries[0], utcOffset }],
      });
      assert.equal((await pending.due("account-a"))[0].command.kept.utcOffset, -300);
    }
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
});

test("retries back off like waiting progress saves", async () => {
  const { pending } = queue();
  assert.equal(await pending.nextRetryMinutes(), null);
  await pending.queue("account-a", finishCommand());
  assert.equal(await pending.nextRetryMinutes(), 1);
  assert.equal(await pending.failedAttempt(), 2);
  assert.equal(await pending.failedAttempt(), 5);
  await pending.queue("account-a", finishCommand());
  assert.equal(await pending.nextRetryMinutes(), 1, "a new answer starts again from the first step");
});

class StorageArea {
  async get() { return {}; }
  async set() {}
  async remove() {}
}

async function kernel({ reachable, overlayStatus = "READING" }) {
  const databaseFactory = new IDBFactory();
  const database = new BrowserPrivateRecordDatabase(databaseFactory);
  await database.put(PRIVATE_RECORD_KEYS.sessionEnvelope, {
    version: 1, epoch: 1, desired: "connected", accountId: "account-a", credentialRef: "credential-a",
  });
  await database.put(PRIVATE_RECORD_KEYS.sessionCredentials, {
    version: 1, entries: { "credential-a": "private-token" },
  });
  const state = { reachable, overlayReachable: true, overlayStatus, finishBodies: [], finishQueries: [], alarms: [], tabMessages: [], patches: [] };
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
  const controller = installSessionRuntime({
    mode: "kernel",
    runtime: { onMessage: { addListener() {} }, async getPlatformInfo() { return { os: "mac" }; } },
    tabs: {
      async query() { return [{ id: 7, url: "https://www.fanfiction.net/s/99200022/12/" }]; },
      async sendMessage(tabId, message) { state.tabMessages.push({ tabId, message }); return null; },
    },
    permissions: { async getAll() { return { origins: ["https://www.fanfiction.net/*"] }; } },
    alarms: {
      async clear(name) { state.alarms.push({ clear: name }); return true; },
      create(name, info) { state.alarms.push({ create: name, ...info }); },
    },
    storageArea: new StorageArea(),
    databaseFactory,
    privateDatabase: database,
    storageMode: "promise",
    fetch: async (url, options = {}) => {
      const path = new URL(url).pathname;
      if (path === "/api/extension/account") {
        return json({ account_id: "account-a", library_count: 1, pro: false });
      }
      if (path === "/api/extension/library-overlay") {
        if (!state.overlayReachable) return json({ success: false }, 503);
        return json({ success: true, data: {
          entries: { [WORK_KEY]: libraryEntry(state.overlayStatus) },
          workPreferences: {},
          syncVersion: "2026-12-11T12:00:00.000Z",
        } });
      }
      if (path === "/api/extension/finish-qualification") {
        if (!state.reachable) throw new TypeError("Load failed");
        const body = JSON.parse(options.body);
        state.finishBodies.push(body);
        state.finishQueries.push(new URL(url).search);
        return json({ success: true, data: {
          state: "resolved",
          eventId: "00000000-0000-4000-8000-000000000999",
          operationId: body.operationId,
          workKey: WORK_KEY,
          entry: libraryEntry("FINISHED"),
          syncVersion: "2026-12-11T12:00:01.000Z",
        } });
      }
      const patch = /^\/api\/extension\/library\/([0-9a-f-]{36})$/.exec(path);
      if (patch && options.method === "PATCH") {
        state.patches.push(JSON.parse(options.body));
        state.overlayStatus = JSON.parse(options.body).status ?? state.overlayStatus;
        return json({ data: { entry_id: patch[1] } });
      }
      return assert.fail(`unexpected ${path}`);
    },
    apiBase: "https://api.tracefiction.com",
    webOrigin: "https://www.tracefiction.com",
    randomId: () => "00000000-0000-4000-8000-000000000001",
  });
  await controller.start();
  return { controller, database, state };
}

const storySender = { frameId: 0, tab: { url: "https://www.fanfiction.net/s/99200022/12/" } };
const finishMessage = {
  type: "TRACE_FINISH_QUALIFICATION_SIGNAL",
  payload: { workKey: WORK_KEY, entryId: ENTRY_ID, source: "ffn", chapter: 12, total: 12,
    state: "resolved", workStatus: "complete", resolutionSource: "source" },
};

test("controller keeps a finish that couldn't reach Trace and sends it when back online", async () => {
  const { controller, database, state } = await kernel({ reachable: false });
  const response = await controller.handle(finishMessage, storySender);
  assert.equal(response.ok, false);
  assert.equal(response.error, "unavailable");
  assert.equal(response.queued, true, "the page is told the answer is kept");
  assert.ok(state.alarms.some((alarm) => alarm.create === PENDING_FINISH_ALARM && alarm.delayInMinutes === 1));
  assert.ok(await database.get(PRIVATE_RECORD_KEYS.pendingFinish));

  state.reachable = true;
  await controller.retryPendingFinish();
  assert.equal(state.finishBodies.length, 1);
  assert.equal(state.finishBodies[0].workStatus, "complete");
  assert.equal(await database.get(PRIVATE_RECORD_KEYS.pendingFinish), null, "sent, so no longer kept");
  const told = state.tabMessages.find(({ message }) => message.type === FINISH_WAITING_CLEARED_MESSAGE);
  assert.ok(told, "the open page hears it landed");
  assert.equal(told.tabId, 7);
  assert.equal(told.message.workKey, WORK_KEY);
  assert.equal(told.message.finish.kind, "acknowledged");
  assert.equal(told.message.finish.entry.canonicalReaderStatus, "FINISHED");
});

test("a kept finish is sent with the time the reader finished", async () => {
  const { controller, database, state } = await kernel({ reachable: false });
  assert.equal((await controller.handle(finishMessage, storySender)).queued, true);
  const stored = await database.get(PRIVATE_RECORD_KEYS.pendingFinish);
  const finishedAt = Date.now() - 2 * 24 * 60 * 60 * 1_000;
  await database.put(PRIVATE_RECORD_KEYS.pendingFinish, {
    ...stored, entries: [{ ...stored.entries[0], queuedAt: finishedAt, utcOffset: 540 }],
  });
  state.reachable = true;
  await controller.retryPendingFinish();
  const { readingActivity } = state.finishBodies[0];
  assert.equal(readingActivity.occurredAt, new Date(finishedAt).toISOString());
  assert.equal(readingActivity.calendarDate, new Date(finishedAt + 540 * 60_000).toISOString().slice(0, 10));
  assert.deepEqual(readingActivity.timeZone, { kind: "OFFSET", value: "+09:00" });
  const keptFor = Number(/^\?kept_for=(\d+)$/.exec(state.finishQueries[0])[1]);
  assert.ok(Math.abs(keptFor - 2 * 24 * 60 * 60) <= 5, String(keptFor));

  await controller.handle(finishMessage, storySender);
  assert.equal(state.finishQueries[1], "", "a finish sent straight away has no age");
});

test("a status changed elsewhere before the retry drops the kept finish", async () => {
  const { controller, database, state } = await kernel({ reachable: false });
  // The story page asked for its state when it opened, so the Library is known.
  await controller.handle({ type: "TRACE_WORK_STATE_GET", workKey: WORK_KEY }, storySender);
  assert.equal((await controller.handle(finishMessage, storySender)).queued, true);
  assert.equal((await database.get(PRIVATE_RECORD_KEYS.pendingFinish)).entries[0].status, "READING");
  state.reachable = true;
  state.overlayStatus = "PAUSED";
  await controller.retryPendingFinish();
  assert.equal(state.finishBodies.length, 0, "never sent over the other change");
  assert.equal(await database.get(PRIVATE_RECORD_KEYS.pendingFinish), null);
  const told = state.tabMessages.find(({ message }) => message.type === FINISH_WAITING_CLEARED_MESSAGE);
  assert.equal(told.message.finish, null);
});

test("a kept finish waits when the latest Library can't be loaded", async () => {
  const { controller, database, state } = await kernel({ reachable: false });
  await controller.handle({ type: "TRACE_WORK_STATE_GET", workKey: WORK_KEY }, storySender);
  assert.equal((await controller.handle(finishMessage, storySender)).queued, true);
  // Changed in the app, but the Library can't be loaded to see it.
  state.reachable = true;
  state.overlayReachable = false;
  state.overlayStatus = "PAUSED";
  state.alarms.length = 0;
  await controller.retryPendingFinish();
  assert.equal(state.finishBodies.length, 0, "not sent over a change the stored Library can't show");
  assert.ok(await database.get(PRIVATE_RECORD_KEYS.pendingFinish), "still kept");
  assert.ok(state.alarms.some((alarm) => alarm.create === PENDING_FINISH_ALARM && alarm.delayInMinutes === 2));
  state.overlayReachable = true;
  await controller.retryPendingFinish();
  assert.equal(state.finishBodies.length, 0, "dropped once the change is seen");
  assert.equal(await database.get(PRIVATE_RECORD_KEYS.pendingFinish), null);
});

test("the reader setting a status by hand drops the kept finish", async () => {
  const { controller, database, state } = await kernel({ reachable: false });
  assert.equal((await controller.handle(finishMessage, storySender)).queued, true);
  state.reachable = true;
  await controller.handle({
    type: "TRACE_SET_READER_STATUS",
    payload: { workKey: WORK_KEY, entryId: ENTRY_ID, status: "PAUSED" },
  }, storySender);
  assert.equal(await database.get(PRIVATE_RECORD_KEYS.pendingFinish), null);
  await controller.retryPendingFinish();
  assert.equal(state.finishBodies.length, 0);
});

test("chapter 1's end leaves a kept finish waiting", async () => {
  const { controller, state } = await kernel({ reachable: false });
  assert.equal((await controller.handle(finishMessage, storySender)).queued, true);
  state.reachable = true;
  const response = await controller.handle({
    type: "TRACE_SET_READER_STATUS",
    payload: { workKey: WORK_KEY, entryId: ENTRY_ID, status: "READING",
      progress: { unit: "CHAPTER", value: 1, total: 12 }, onlyFromStart: true },
  }, storySender);
  assert.equal(response.error, "stale");
  assert.equal(state.patches.length, 0);
  await controller.retryPendingFinish();
  assert.equal(state.finishBodies.length, 1);
});

test("a fresh answer from the page replaces the kept one", async () => {
  const { controller, database, state } = await kernel({ reachable: false });
  assert.equal((await controller.handle(finishMessage, storySender)).queued, true);
  state.reachable = true;
  const response = await controller.handle(finishMessage, storySender);
  assert.equal(response.ok, true);
  assert.equal(response.queued, undefined);
  await controller.retryPendingFinish();
  assert.equal(state.finishBodies.length, 1, "sent once");
  assert.equal(await database.get(PRIVATE_RECORD_KEYS.pendingFinish), null);
});

test("an open signal that can't reach Trace isn't kept", async () => {
  const { controller, database } = await kernel({ reachable: false });
  const response = await controller.handle({
    type: "TRACE_FINISH_QUALIFICATION_SIGNAL",
    payload: { workKey: WORK_KEY, entryId: ENTRY_ID, source: "ffn", chapter: 12, total: 12, state: "open" },
  }, storySender);
  assert.equal(response.ok, false);
  assert.equal(response.queued, undefined);
  assert.equal(await database.get(PRIVATE_RECORD_KEYS.pendingFinish), null);
});
