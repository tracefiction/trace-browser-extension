import assert from "node:assert/strict";
import test from "node:test";
import { IDBFactory } from "fake-indexeddb";

import {
  LibraryCommandApi,
} from "../../.trace-build/extension-runtime/library-command.mjs";
import {
  finishQualificationCommandFromMessage,
  libraryMutationCommandFromMessage,
} from "../../.trace-build/extension-runtime/library-command-sender.mjs";
import {
  installSessionRuntime,
} from "../../.trace-build/extension-runtime/controller.mjs";
import {
  BrowserPrivateRecordDatabase,
  PRIVATE_RECORD_KEYS,
} from "../../.trace-build/extension-runtime/private-database.mjs";

const entryId = "00000000-0000-4000-8000-000000000123";
const finishOperationId = "00000000-0000-4000-8000-000000000001";
const authoritativeEntry = Object.freeze({
  status: "READING",
  readerStatus: "READING",
  canonicalReaderStatus: "CAUGHT_UP",
  entryId,
  chapters: Object.freeze({ current: 12, total: 12 }),
  workStatus: "wip",
  workStatusProvenance: "source",
});
function assertReadingActivity(context) {
  assert.deepEqual(Object.keys(context ?? {}).sort(), [
    "calendarDate", "occurredAt", "operationId", "timeZone",
  ]);
  assert.match(context.operationId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  assert.equal(new Date(context.occurredAt).toISOString(), context.occurredAt);
  assert.match(context.calendarDate, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(context.timeZone.kind, "OFFSET");
  assert.match(context.timeZone.value, /^[+-]\d{2}:\d{2}$/);
}
const storySender = {
  frameId: 0,
  tab: { url: "https://www.fanfiction.net/s/99200022/4/The-Adventure-of-the-Repeated-Tuesday" },
};
const listingSender = {
  frameId: 0,
  tab: { url: "https://www.fanfiction.net/book/" },
};

test("library sender turns page messages into same-site commands", () => {
  assert.deepEqual(libraryMutationCommandFromMessage({
    type: "TRACE_SET_READER_STATUS",
    payload: {
      workKey: "ffn:99200022",
      entryId,
      status: "PLANNING",
      progress: { unit: "CHAPTER", value: 1, total: 12 },
    },
  }, storySender), {
    kind: "entry_patch",
    hostKind: "ffn",
    workKey: "ffn:99200022",
    entryId,
    patch: {
      status: "SAVED",
      progress: { unit: "CHAPTER", value: 1, total: 12 },
    },
  });
  assert.deepEqual(libraryMutationCommandFromMessage({
    type: "TRACE_SET_HIDDEN_WORK",
    payload: { key: "ffn:99200022", hidden: true },
  }, listingSender), {
    kind: "work_preference",
    hostKind: "ffn",
    workKey: "ffn:99200022",
    hidden: true,
  });
});

test("library sender keeps onlyFromStart when it's true", () => {
  const send = (onlyFromStart) => libraryMutationCommandFromMessage({
    type: "TRACE_SET_READER_STATUS",
    payload: { workKey: "ffn:99200022", entryId, status: "READING", onlyFromStart },
  }, storySender);
  assert.equal(send(true).onlyFromStart, true);
  assert.equal("onlyFromStart" in send(false), false);
  assert.equal("onlyFromStart" in send("yes"), false);
});

test("library sender rejects subframes and other works", () => {
  const message = {
    type: "TRACE_PATCH_LIBRARY_ENTRY",
    payload: {
      workKey: "ffn:99200022",
      entryId,
      patch: { rating: 5 },
    },
  };
  assert.equal(libraryMutationCommandFromMessage(message, { ...storySender, frameId: 2 }), null);
  assert.equal(libraryMutationCommandFromMessage({
    ...message,
    payload: { ...message.payload, workKey: "ao3:99200022" },
  }, listingSender), null);
  assert.equal(libraryMutationCommandFromMessage({
    ...message,
    payload: { ...message.payload, workKey: "ffn:99800999" },
  }, storySender), null);
});

test("finish sender needs a matching site and a valid chapter", () => {
  const command = finishQualificationCommandFromMessage({
    type: "TRACE_FINISH_QUALIFICATION_SIGNAL",
    payload: {
      workKey: "ffn:99200022",
      entryId,
      source: "ffn",
      chapter: 12,
      total: 12,
      state: "resolved",
      workStatus: "hiatus",
      readerStatus: "CAUGHT_UP",
      resolutionSource: "source",
    },
  }, storySender);
  assert.equal(command.kind, "finish_qualification");
  assert.equal(command.workStatus, "hiatus");
  assert.equal(command.resolutionSource, "source");
  const legacyCommand = finishQualificationCommandFromMessage({
    type: "TRACE_FINISH_QUALIFICATION_SIGNAL",
    payload: {
      workKey: "ffn:99200022",
      entryId,
      source: "ffn",
      chapter: 12,
      total: 12,
      state: "resolved",
      workStatus: "complete",
    },
  }, storySender);
  assert.equal(legacyCommand.resolutionSource, "reader");
  assert.equal(finishQualificationCommandFromMessage({
    type: "TRACE_FINISH_QUALIFICATION_SIGNAL",
    payload: {
      workKey: "ffn:99200022",
      entryId,
      source: "ao3",
      chapter: 12,
      total: 12,
      state: "open",
    },
  }, storySender), null);
  assert.equal(finishQualificationCommandFromMessage({
    type: "TRACE_FINISH_QUALIFICATION_SIGNAL",
    payload: {
      workKey: "ffn:99200022",
      entryId,
      source: "ffn",
      chapter: 13,
      total: 12,
      state: "open",
    },
  }, storySender), null);
});

test("finish API posts the finish with its source and reading date", async () => {
  const calls = [];
  const api = new LibraryCommandApi(async (url, options) => {
    calls.push({ url, options });
    return new Response(JSON.stringify({
      success: true,
      data: {
        state: "resolved",
        eventId: null,
        operationId: finishOperationId,
        workKey: "ffn:99200022",
        entry: authoritativeEntry,
        syncVersion: "2026-07-20T09:00:00.000Z",
      },
    }), { status: 200 });
  }, "https://api.tracefiction.com");
  const command = {
    kind: "finish_qualification",
    hostKind: "ffn",
    workKey: "ffn:99200022",
    entryId,
    source: "ffn",
    chapter: 12,
    total: 12,
    state: "resolved",
    workStatus: "wip",
    resolutionSource: "source",
    operationId: finishOperationId,
  };

  assert.deepEqual(await api.qualifyFinish("trd_v1_device-credential", command), {
    kind: "success",
    value: {
      kind: "acknowledged",
      state: "resolved",
      eventId: null,
      operationId: finishOperationId,
      workKey: "ffn:99200022",
      entry: authoritativeEntry,
      syncVersion: "2026-07-20T09:00:00.000Z",
    },
  });
  assert.equal(new URL(calls[0].url).pathname, "/api/extension/finish-qualification");
  assert.equal(
    calls[0].options.headers.Authorization,
    "Bearer trd_v1_device-credential",
  );
  const {readingActivity, ...body}=JSON.parse(calls[0].options.body);
  assert.match(readingActivity.calendarDate,/^\d{4}-\d{2}-\d{2}$/);
  assert.equal(readingActivity.operationId,undefined);
  assert.deepEqual(body, {
    entryId,
    workKey: "ffn:99200022",
    source: "ffn",
    chapter: 12,
    total: 12,
    state: "resolved",
    operationId: finishOperationId,
    workStatus: "wip",
    resolutionSource: "source",
  });
});

test("finish API accepts open and ignored results", async () => {
  const responses = ["open", "ignored"];
  const api = new LibraryCommandApi(async () => new Response(JSON.stringify({
    success: true,
    data: {
      state: responses.shift(),
      eventId: null,
      operationId: null,
      workKey: "ffn:99200022",
      entry: authoritativeEntry,
    },
  }), { status: 200 }), "https://api.tracefiction.com");
  const command = {
    kind: "finish_qualification",
    hostKind: "ffn",
    workKey: "ffn:99200022",
    entryId,
    source: "ffn",
    chapter: 12,
    total: 12,
    state: "open",
  };

  for (const state of ["open", "ignored"]) {
    assert.deepEqual(await api.qualifyFinish("token", command), {
      kind: "success",
      value: {
        kind: "acknowledged",
        state,
        eventId: null,
        operationId: null,
        workKey: "ffn:99200022",
        entry: authoritativeEntry,
      },
    });
  }
});

test("finish API accepts an ignored deletion receipt", async () => {
  const api = new LibraryCommandApi(async () => new Response(JSON.stringify({
    success: true,
    data: {
      state: "ignored",
      eventId: null,
      operationId: finishOperationId,
      workKey: null,
      entry: null,
      syncVersion: null,
    },
  }), { status: 200 }), "https://api.tracefiction.com");
  const command = {
    kind: "finish_qualification",
    hostKind: "ffn",
    workKey: "ffn:99200022",
    entryId,
    source: "ffn",
    chapter: 12,
    total: 12,
    state: "resolved",
    operationId: finishOperationId,
    workStatus: "wip",
    resolutionSource: "source",
  };

  assert.deepEqual(await api.qualifyFinish("token", command), {
    kind: "success",
    value: {
      kind: "acknowledged",
      state: "ignored",
      eventId: null,
      operationId: finishOperationId,
      workKey: null,
      entry: null,
      syncVersion: null,
    },
  });
});

test("finish API accepts a replay after deletion", async () => {
  const eventId = "00000000-0000-4000-8000-000000000999";
  const api = new LibraryCommandApi(async () => new Response(JSON.stringify({
    success: true,
    data: {
      state: "resolved",
      eventId,
      operationId: finishOperationId,
      workKey: null,
      entry: null,
      syncVersion: null,
    },
  }), { status: 200 }), "https://api.tracefiction.com");
  const command = {
    kind: "finish_qualification",
    hostKind: "ffn",
    workKey: "ffn:99200022",
    entryId,
    source: "ffn",
    chapter: 12,
    total: 12,
    state: "resolved",
    operationId: finishOperationId,
    workStatus: "wip",
    resolutionSource: "source",
  };

  assert.deepEqual(await api.qualifyFinish("token", command), {
    kind: "success",
    value: {
      kind: "acknowledged",
      state: "resolved",
      eventId,
      operationId: finishOperationId,
      workKey: null,
      entry: null,
      syncVersion: null,
    },
  });
});

test("finish API accepts a replay with a newer library entry", async () => {
  const api = new LibraryCommandApi(async () => new Response(JSON.stringify({
    success: true,
    data: {
      state: "resolved",
      eventId: "00000000-0000-4000-8000-000000000999",
      operationId: finishOperationId,
      workKey: "ffn:99200022",
      entry: authoritativeEntry,
      syncVersion: "2026-07-20T09:00:02.000Z",
    },
  }), { status: 200 }), "https://api.tracefiction.com");
  const replayedCommand = {
    kind: "finish_qualification",
    hostKind: "ffn",
    workKey: "ffn:99200022",
    entryId,
    source: "ffn",
    chapter: 12,
    total: 12,
    state: "resolved",
    operationId: finishOperationId,
    workStatus: "hiatus",
    resolutionSource: "reader",
  };

  const result = await api.qualifyFinish("token", replayedCommand);
  assert.equal(result.kind, "success");
  assert.equal(result.value.kind, "acknowledged");
  assert.equal(result.value.operationId, finishOperationId);
  assert.equal(result.value.entry.workStatus, "wip");
});

test("finish API doesn't retry a conflict", async () => {
  const api = new LibraryCommandApi(async () => new Response(JSON.stringify({
    code: "FINISH_QUALIFICATION_OPERATION_CONFLICT",
  }), { status: 409 }), "https://api.tracefiction.com");
  const command = {
    kind: "finish_qualification",
    hostKind: "ffn",
    workKey: "ffn:99200022",
    entryId,
    source: "ffn",
    chapter: 12,
    total: 12,
    state: "resolved",
    operationId: finishOperationId,
    workStatus: "wip",
    resolutionSource: "source",
  };

  assert.deepEqual(await api.qualifyFinish("token", command), {
    kind: "success",
    value: { kind: "rejected", reason: "invalid_request" },
  });
});

test("finish API doesn't retry when finishing is disabled", async () => {
  const api = new LibraryCommandApi(async () => new Response(JSON.stringify({
    code: "EXTENSION_FINISH_QUALIFICATION_DISABLED",
    retryable: false,
  }), { status: 503 }), "https://api.tracefiction.com");
  const command = {
    kind: "finish_qualification",
    hostKind: "ffn",
    workKey: "ffn:99200022",
    entryId,
    source: "ffn",
    chapter: 12,
    total: 12,
    state: "resolved",
    operationId: finishOperationId,
    workStatus: "wip",
    resolutionSource: "source",
  };

  assert.deepEqual(await api.qualifyFinish("token", command), {
    kind: "success",
    value: {
      kind: "rejected",
      reason: "finish_qualification_disabled",
    },
  });
});

test("finish API leaves a plain 503 retryable", async () => {
  const api = new LibraryCommandApi(async () => new Response(JSON.stringify({
    error: "Temporarily unavailable",
  }), { status: 503 }), "https://api.tracefiction.com");
  const command = {
    kind: "finish_qualification",
    hostKind: "ffn",
    workKey: "ffn:99200022",
    entryId,
    source: "ffn",
    chapter: 12,
    total: 12,
    state: "resolved",
    operationId: finishOperationId,
    workStatus: "wip",
    resolutionSource: "source",
  };

  assert.deepEqual(await api.qualifyFinish("token", command), {
    kind: "success",
    value: { kind: "uncertain" },
  });
});

test("finish API rejects malformed or mismatched entries", async () => {
  const responses = [
    {
      state: "open",
      eventId: null,
      workKey: "ffn:99200022",
      entry: authoritativeEntry,
    },
    { state: "resolved", eventId: null, entry: authoritativeEntry },
    {
      state: "resolved",
      eventId: null,
      workKey: "ffn:99800999",
      entry: authoritativeEntry,
    },
    {
      state: "resolved",
      eventId: null,
      workKey: "ffn:99200022",
      entry: { ...authoritativeEntry, entryId: "00000000-0000-4000-8000-000000000456" },
    },
    {
      state: "resolved",
      eventId: null,
      workKey: "ffn:99200022",
      entry: { ...authoritativeEntry, canonicalReaderStatus: "INVALID" },
    },
  ];
  const api = new LibraryCommandApi(async () => new Response(JSON.stringify({
    success: true,
    data: { operationId: finishOperationId, ...responses.shift() },
  }), { status: 200 }), "https://api.tracefiction.com");
  const command = {
    kind: "finish_qualification",
    hostKind: "ffn",
    workKey: "ffn:99200022",
    entryId,
    source: "ffn",
    chapter: 12,
    total: 12,
    state: "resolved",
    workStatus: "wip",
    resolutionSource: "source",
    operationId: finishOperationId,
  };

  for (let index = 0; index < 5; index += 1) {
    assert.deepEqual(await api.qualifyFinish("token", command), {
      kind: "success",
      value: { kind: "invalid_response" },
    });
  }
});

test("library command API accepts only well-formed acks", async () => {
  const calls = [];
  const responses = [
    { data: { entry_id: entryId } },
    {
      success: true,
      data: {
        key: "ffn:99200022",
        browsePreference: { hidden: true },
      },
    },
  ];
  const api = new LibraryCommandApi(async (url, options) => {
    calls.push({ url, options });
    return new Response(JSON.stringify(responses.shift()), { status: 200 });
  }, "https://api.tracefiction.com");
  const patch = {
    kind: "entry_patch",
    hostKind: "ffn",
    workKey: "ffn:99200022",
    entryId,
    patch: { rating: 5 },
  };
  assert.deepEqual(await api.mutate("private-token", patch), {
    kind: "success",
    value: { kind: "accepted" },
  });
  assert.deepEqual(await api.mutate("private-token", {
    kind: "work_preference",
    hostKind: "ffn",
    workKey: "ffn:99200022",
    hidden: true,
  }), {
    kind: "success",
    value: { kind: "accepted" },
  });
  assert.equal(new URL(calls[0].url).pathname, `/api/extension/library/${entryId}`);
  assert.equal(calls[0].options.headers.Authorization, "Bearer private-token");
  assert.deepEqual(JSON.parse(calls[0].options.body), { rating: 5 });
  assert.equal(new URL(calls[1].url).pathname, "/api/extension/work-preferences");
});

test("library command API treats bad replies as uncertain", async () => {
  const responses = [
    new Response(JSON.stringify({ data: null }), { status: 200 }),
    new Response("", { status: 503 }),
    new Response("", { status: 401 }),
    new Response("", { status: 429 }),
  ];
  const api = new LibraryCommandApi(async () => responses.shift(), "https://api.tracefiction.com");
  const command = {
    kind: "entry_patch",
    hostKind: "ffn",
    workKey: "ffn:99200022",
    entryId,
    patch: { rating: 5 },
  };
  assert.deepEqual(await api.mutate("token", command), {
    kind: "success",
    value: { kind: "uncertain" },
  });
  assert.deepEqual(await api.mutate("token", command), {
    kind: "success",
    value: { kind: "uncertain" },
  });
  assert.deepEqual(await api.mutate("token", command), { kind: "auth_rejected" });
  assert.deepEqual(await api.mutate("token", command), {
    kind: "success",
    value: { kind: "rejected", reason: "rate_limited" },
  });
});

class StorageArea {
  async get() {
    return {};
  }
  async set() {}
  async remove() {}
}

test("controller runs the patch and confirms with a library read", async () => {
  const databaseFactory = new IDBFactory();
  const database = new BrowserPrivateRecordDatabase(databaseFactory);
  await database.put(PRIVATE_RECORD_KEYS.sessionEnvelope, {
    version: 1,
    epoch: 1,
    desired: "connected",
    accountId: "account-a",
    credentialRef: "credential-a",
  });
  await database.put(PRIVATE_RECORD_KEYS.sessionCredentials, {
    version: 1,
    entries: { "credential-a": "private-token" },
  });
  let rating = 0;
  const paths = [];
  const controller = installSessionRuntime({
    mode: "kernel",
    runtime: {
      onMessage: { addListener() {} },
      async getPlatformInfo() {
        return { os: "mac" };
      },
    },
    tabs: { async query() { return []; }, async sendMessage() { return null; } },
    alarms: { async clear() { return true; } },
    storageArea: new StorageArea(),
    databaseFactory,
    privateDatabase: database,
    storageMode: "promise",
    fetch: async (url, options = {}) => {
      const path = new URL(url).pathname;
      paths.push(path);
      if (path === "/api/extension/account") {
        return new Response(JSON.stringify({
          account_id: "account-a",
          library_count: 1,
          pro: false,
        }), { status: 200 });
      }
      if (path === "/api/extension/library-overlay") {
        return new Response(JSON.stringify({
          success: true,
          data: {
            entries: {
              "ffn:99200022": {
                status: "PLANNING",
                readerStatus: "PLANNING",
                canonicalReaderStatus: "SAVED",
                entryId,
                rating,
                chapters: { current: 0, total: 12 },
              },
            },
            workPreferences: {},
            syncVersion: `2026-07-20T09:00:0${rating}.000Z`,
          },
        }), { status: 200 });
      }
      assert.equal(path, `/api/extension/library/${entryId}`);
      assert.equal(options.headers.Authorization, "Bearer private-token");
      rating = JSON.parse(options.body).rating;
      return new Response(JSON.stringify({ data: { entry_id: entryId } }), { status: 200 });
    },
    apiBase: "https://api.tracefiction.com",
    webOrigin: "https://www.tracefiction.com",
    randomId: () => "id",
  });
  await controller.start();
  const response = await controller.handle({
    type: "TRACE_PATCH_LIBRARY_ENTRY",
    payload: {
      workKey: "ffn:99200022",
      entryId,
      patch: { rating: 5 },
    },
  }, storySender);
  assert.equal(response.ok, true);
  assert.equal(response.command.kind, "confirmed");
  assert.equal(response.command.source, "mutation");
  assert.equal(rating, 5);
  assert.equal(paths.filter((path) => path === `/api/extension/library/${entryId}`).length, 1);
  assert.ok(paths.filter((path) => path === "/api/extension/library-overlay").length >= 2);
});

test("controller returns the server's finish entry", async () => {
  const databaseFactory = new IDBFactory();
  const database = new BrowserPrivateRecordDatabase(databaseFactory);
  await database.put(PRIVATE_RECORD_KEYS.sessionEnvelope, {
    version: 1,
    epoch: 1,
    desired: "connected",
    accountId: "account-a",
    credentialRef: "credential-a",
  });
  await database.put(PRIVATE_RECORD_KEYS.sessionCredentials, {
    version: 1,
    entries: { "credential-a": "private-token" },
  });
  const finishBodies = [];
  const controller = installSessionRuntime({
    mode: "kernel",
    runtime: {
      onMessage: { addListener() {} },
      async getPlatformInfo() {
        return { os: "mac" };
      },
    },
    tabs: { async query() { return []; }, async sendMessage() { return null; } },
    alarms: { async clear() { return true; } },
    storageArea: new StorageArea(),
    databaseFactory,
    privateDatabase: database,
    storageMode: "promise",
    fetch: async (url, options = {}) => {
      const path = new URL(url).pathname;
      if (path === "/api/extension/account") {
        return new Response(JSON.stringify({
          account_id: "account-a",
          library_count: 1,
          pro: false,
        }), { status: 200 });
      }
      if (path === "/api/extension/library-overlay") {
        return new Response(JSON.stringify({
          success: true,
          data: {
            entries: { "ffn:99200022": authoritativeEntry },
            workPreferences: {},
            syncVersion: "2026-07-20T09:00:00.000Z",
          },
        }), { status: 200 });
      }
      assert.equal(path, "/api/extension/finish-qualification");
      assert.equal(options.headers.Authorization, "Bearer private-token");
      finishBodies.push(JSON.parse(options.body));
      return new Response(JSON.stringify({
        success: true,
        data: {
          state: "resolved",
          eventId: "00000000-0000-4000-8000-000000000999",
          operationId: finishOperationId,
          workKey: "ffn:99200022",
          entry: authoritativeEntry,
          syncVersion: "2026-07-20T09:00:01.000Z",
        },
      }), { status: 200 });
    },
    apiBase: "https://api.tracefiction.com",
    webOrigin: "https://www.tracefiction.com",
    randomId: () => finishOperationId,
  });
  await controller.start();

  const response = await controller.handle({
    type: "TRACE_FINISH_QUALIFICATION_SIGNAL",
    payload: {
      workKey: "ffn:99200022",
      entryId,
      source: "ffn",
      chapter: 12,
      total: 12,
      state: "resolved",
      workStatus: "wip",
    },
  }, storySender);

  assert.equal(response.ok, true);
  assert.deepEqual(response.command, {
    kind: "acknowledged",
    state: "resolved",
    eventId: "00000000-0000-4000-8000-000000000999",
    operationId: finishOperationId,
    workKey: "ffn:99200022",
    entry: authoritativeEntry,
    syncVersion: "2026-07-20T09:00:01.000Z",
  });
  assert.equal(finishBodies.length, 1);
  assert.equal(finishBodies[0].resolutionSource, "reader");
  assert.equal(finishBodies[0].operationId, finishOperationId);
});

test("status and progress match the server's PATCH format", async () => {
 const api = new LibraryCommandApi(async (url, options) => {
  assert.equal(new URL(url).pathname, `/api/extension/library/${entryId}`);
  assert.equal(options.headers.Authorization, "Bearer trd_v1_device");
  const body = JSON.parse(options.body);
  const supported = ["status", "progress", "rating", "readingActivity", "story_snapshot"];
  if (Object.keys(body).some(k => !supported.includes(k))) return new Response("unknown field", { status: 400 });
  assertReadingActivity(body.readingActivity);
  return new Response(JSON.stringify({ data: { entry_id: entryId } }), { status: 200 });
 }, "https://api.tracefiction.com");
 for (const status of ["READING", "SAVED", "CAUGHT_UP", "PAUSED", "FINISHED", "DROPPED"]) {
  const result = await api.mutate("trd_v1_device", { kind: "entry_patch", hostKind: "ffn", workKey: "ffn:99200022", entryId,
   patch: { status, ...(status === "READING" ? { progress: { unit: "CHAPTER", value: 1, total: 12 } } : {}) } });
  assert.deepEqual(result, { kind: "success", value: { kind: "accepted" } });
 }
});

function releasedTraceApi({ entries = {}, askWhenRead, readEarlier = false } = {}) {
  const rows = new Map(Object.entries(entries));
  const patches = [];
  const receipts = new Map();
  let clock = Date.parse("2026-09-26T00:00:00.000Z");
  const tick = () => new Date((clock += 1_000)).toISOString();
  const legacy = (status) =>
    status === "SAVED" ? "PLANNING"
      : status === "FINISHED" ? "COMPLETED"
        : status === "CAUGHT_UP" ? "READING"
          : status;
  const overlayEntry = (row) => ({
    status: legacy(row.status),
    readerStatus: legacy(row.status),
    canonicalReaderStatus: row.status,
    entryId: row.entryId,
    rating: 0,
    privateContext: { hasNotes: false, tagCount: 0 },
    workStatus: "wip",
    workStatusProvenance: "source",
    catchupState: "BEHIND",
    newChapterCount: 0,
    chapters: { current: row.current, total: row.total },
  });
  const json = (body, status = 200) =>
    new Response(JSON.stringify(body), { status });
  const fetch = async (url, options = {}) => {
    const path = new URL(url).pathname;
    const method = options.method ?? "GET";
    assert.equal(options.headers.Authorization, "Bearer private-token");
    if (path === "/api/extension/account") {
      return json({ account_id: server.accountId, pro: false, library_count: rows.size });
    }
    if (path === "/api/extension/library-overlay") {
      if (!server.overlayReachable) return json({ success: false }, 503);
      const data = { entries: {}, syncVersion: new Date(clock).toISOString() };
      for (const [workKey, row] of rows) data.entries[workKey] = overlayEntry(row);
      return json({ success: true, data });
    }
    if (path === "/api/extension/track" && method === "POST") {
      const body = JSON.parse(options.body);
      const workKey = `${body.s}:${/\/s\/(\d+)/.exec(body.item.u)[1]}`;
      const row = rows.get(workKey) ?? {
        entryId: "00000000-0000-4000-8000-000000000456",
        status: "SAVED",
        current: 0,
        total: body.item.cht ?? null,
      };
      rows.set(workKey, row);
      return json({
        success: true,
        data: {
          entry_id: row.entryId,
          type: "created",
          work_key: workKey,
          entry: overlayEntry(row),
          syncVersion: tick(),
          ...(askWhenRead === undefined ? {} : { ask_when_read: askWhenRead }),
        },
      });
    }
    if (path === "/api/extension/finish-qualification" && method === "POST") {
      if (!server.finishReachable) throw new TypeError("Load failed");
      const body = JSON.parse(options.body);
      const row = rows.get(body.workKey);
      if (body.state === "resolved") row.status = "FINISHED";
      return json({
        success: true,
        data: {
          state: body.state,
          eventId: null,
          operationId: body.operationId ?? null,
          workKey: body.workKey,
          entry: overlayEntry(row),
          syncVersion: tick(),
        },
      });
    }
    const rereadPath = /^\/api\/extension\/library\/([0-9a-f-]{36})\/reread$/.exec(path);
    if (rereadPath && method === "POST") {
      const body = JSON.parse(options.body);
      assert.deepEqual(Object.keys(body), ["operationId"]);
      server.rereads.push(body.operationId);
      if (server.rereadStatus !== null) return json({ error: "No" }, server.rereadStatus);
      const lose = server.loseReread;
      server.loseReread = null;
      if (lose !== null) server.overlayReachable = false;
      if (lose === "before") throw new TypeError("Load failed");
      const row = [...rows.values()].find((candidate) => candidate.entryId === rereadPath[1]);
      if (!receipts.has(body.operationId)) {
        if (row.status !== "FINISHED") return json({ error: "Conflict" }, 409);
        receipts.set(body.operationId, true);
        row.status = "READING";
        row.current = 0;
        row.reads = [...(row.reads ?? []), { finishedOn: null }];
        tick();
      }
      if (lose === "after") throw new TypeError("Load failed");
      return json({ data: { entry_id: row.entryId } });
    }
    const patchPath = /^\/api\/extension\/library\/([0-9a-f-]{36})$/.exec(path);
    if (patchPath && method === "PATCH") {
      if (server.refusePatch?.()) return json({ error: "Slow down" }, 429);
      const { readingActivity, ...body } = JSON.parse(options.body);
      if (body.status !== undefined || body.progress !== undefined) {
        assertReadingActivity(readingActivity);
      } else {
        assert.equal(readingActivity, undefined);
      }
      patches.push({ entryId: patchPath[1], body });
      server.operationIds.push(readingActivity?.operationId);
      const lose = server.losePatch;
      server.losePatch = null;
      if (lose !== null) server.overlayReachable = false;
      if (lose === "before") throw new TypeError("Load failed");
      if (receipts.get(readingActivity?.operationId) === options.body) {
        return json({ data: { entry_id: patchPath[1] } });
      }
      const allowed = ["status", "progress", "rating", "story_snapshot", ...(readEarlier ? ["readEarlier"] : [])];
      if (Object.keys(body).some((key) => !allowed.includes(key))) {
        return json({ error: "Invalid request" }, 400);
      }
      const row = [...rows.values()].find((candidate) => candidate.entryId === patchPath[1]);
      if (row === undefined) return json({ error: "Library entry not found" }, 404);
      if (body.readEarlier && [body.status, "FINISHED"].includes(row.status)) {
        return json({ error: "Conflict", code: "READ_EARLIER_NEEDS_STATUS_CHANGE" }, 409);
      }
      if (readingActivity) receipts.set(readingActivity.operationId, options.body);
      // Trace takes the finish away when a Finished story just changes status.
      if (row.reads && row.status === "FINISHED" && body.status !== undefined && body.status !== "FINISHED") {
        row.reads.at(-1).finishedOn = null;
      }
      if (body.status !== undefined) row.status = body.status;
      if (body.progress !== undefined) {
        row.current = body.progress.value;
        row.total = body.progress.total ?? row.total;
      }
      tick();
      if (lose === "after") throw new TypeError("Load failed");
      return json({ data: { entry_id: row.entryId } });
    }
    return assert.fail(`unexpected ${method} ${path}`);
  };
  const server = { fetch, rows, patches, accountId: "account-a", finishReachable: true, losePatch: null, overlayReachable: true, operationIds: [], rereads: [], rereadStatus: null, loseReread: null };
  return server;
}

async function connectedKernel(server, transport = {}) {
  const databaseFactory = new IDBFactory();
  const database = new BrowserPrivateRecordDatabase(databaseFactory);
  await signIn(database, "account-a");
  return startedKernel(server, databaseFactory, transport);
}

async function signIn(database, accountId) {
  await database.put(PRIVATE_RECORD_KEYS.sessionEnvelope, {
    version: 1,
    epoch: 1,
    desired: "connected",
    accountId,
    credentialRef: "credential-a",
  });
  await database.put(PRIVATE_RECORD_KEYS.sessionCredentials, {
    version: 1,
    entries: { "credential-a": "private-token" },
  });
}

async function startedKernel(server, databaseFactory, transport = {}) {
  const database = new BrowserPrivateRecordDatabase(databaseFactory);
  const controller = installSessionRuntime({
    mode: "kernel",
    runtime: {
      onMessage: { addListener() {} },
      async getPlatformInfo() {
        return { os: "mac" };
      },
    },
    tabs: { async query() { return []; }, async sendMessage() { return null; } },
    alarms: { async clear() { return true; } },
    storageArea: new StorageArea(),
    databaseFactory,
    privateDatabase: database,
    storageMode: "promise",
    fetch: server.fetch,
    apiBase: "https://api.tracefiction.com",
    webOrigin: "https://www.tracefiction.com",
    randomId: () => "id",
    ...transport,
  });
  await controller.start();
  return controller;
}

test("library read accepts an overlay without workPreferences", async () => {
  const { AccountProjectionApi } = await import(
    "../../.trace-build/extension-runtime/account-summary.mjs"
  );
  const server = releasedTraceApi({
    entries: { "ffn:99200022": { entryId, status: "READING", current: 3, total: 12 } },
  });
  const loaded = await new AccountProjectionApi(server.fetch, "https://api.tracefiction.com")
    .load("private-token");
  assert.equal(loaded.kind, "success");
  assert.equal(loaded.value.overlay.kind, "value");
  assert.deepEqual(loaded.value.overlay.value.workPreferences, {});
  assert.equal(loaded.value.overlay.value.entries["ffn:99200022"].entryId, entryId);
});

test("reading-status changes PATCH a saved story", async () => {
  const server = releasedTraceApi({
    entries: { "ffn:99200022": { entryId, status: "SAVED", current: 0, total: 12 } },
  });
  const controller = await connectedKernel(server);

  const fromPopup = await controller.handle({
    type: "TRACE_SET_READER_STATUS",
    payload: {
      workKey: "ffn:99200022",
      entryId,
      status: "READING",
      progress: { unit: "CHAPTER", value: 1, total: 12 },
    },
  }, storySender);
  assert.equal(fromPopup.ok, true, JSON.stringify(fromPopup));
  assert.equal(fromPopup.command.kind, "confirmed");
  assert.equal(fromPopup.command.source, "mutation");

  const fromPage = await controller.handle({
    type: "TRACE_SET_READER_STATUS",
    payload: { workKey: "ffn:99200022", entryId, status: "PAUSED" },
  }, storySender);
  assert.equal(fromPage.ok, true, JSON.stringify(fromPage));
  assert.equal(fromPage.command.kind, "confirmed");
  assert.equal(fromPage.command.entry.canonicalReaderStatus, "PAUSED");

  assert.deepEqual(server.patches, [
    {
      entryId,
      body: { status: "READING", progress: { unit: "CHAPTER", value: 1, total: 12 } },
    },
    { entryId, body: { status: "PAUSED" } },
  ]);
  assert.equal(server.rows.get("ffn:99200022").status, "PAUSED");
  assert.equal(server.rows.get("ffn:99200022").current, 1);
});

test("a story saved this session can change status at once", async () => {
  const server = releasedTraceApi();
  const controller = await connectedKernel(server);
  const saved = await controller.handle({
    type: "TRACE_QUICK_ADD",
    payload: {
      s: "ffn",
      at: "2026-09-26T00:00:00.000Z",
      item: {
        src: "ffn",
        ctx: "story",
        u: "https://www.fanfiction.net/s/99200022/4/The-Adventure-of-the-Repeated-Tuesday",
        t: "The Adventure of the Repeated Tuesday",
        chn: 4,
        cht: 12,
      },
    },
  }, storySender);
  assert.equal(saved.ok, true, JSON.stringify(saved));
  const savedEntryId = saved.entryId;
  assert.equal(savedEntryId, "00000000-0000-4000-8000-000000000456");

  const changed = await controller.handle({
    type: "TRACE_SET_READER_STATUS",
    payload: { workKey: "ffn:99200022", entryId: savedEntryId, status: "DROPPED" },
  }, storySender);
  assert.equal(changed.ok, true, JSON.stringify(changed));
  assert.equal(changed.command.kind, "confirmed");
  assert.deepEqual(server.patches, [{ entryId: savedEntryId, body: { status: "DROPPED" } }]);
  assert.equal(server.rows.get("ffn:99200022").status, "DROPPED");
});

test("popup port relay saves status when tab APIs fail", async () => {
  const server = releasedTraceApi({
    entries: { "ffn:99200022": { entryId, status: "SAVED", current: 0, total: 12 } },
  });
  const url = "https://www.fanfiction.net/s/99200022/1/Story";
  let connect, receive;
  const controller = await connectedKernel(server, {
    runtime: { id: "trace", onMessage: { addListener() {} },
      onConnect: { addListener(fn) { connect = fn; } }, async getPlatformInfo() { return { os: "mac" }; } },
    tabs: { async query() { return [{ id: 7, url }]; },
      sendMessage() { throw new Error("broken Safari route"); }, connect() { throw new Error("broken Safari route"); } },
  });
  connect({ name: "trace-popup-page-v1", sender: { id: "trace", frameId: 0, tab: { id: 7, url }, url },
    onMessage: { addListener(fn) { receive = fn; } }, onDisconnect: { addListener() {} },
    postMessage(envelope) {
      if (envelope.kind === "request") {
        receive({ kind: "command", id: envelope.id, command: {
          type: "TRACE_SET_READER_STATUS", payload: { workKey: "ffn:99200022", entryId,
            status: envelope.command.status, progress: { unit: "CHAPTER", value: 1, total: 12 } },
        } });
      } else if (envelope.kind === "commandResult") {
        receive({ kind: "response", id: envelope.id, response: envelope.response });
      }
    },
  });
  const response = await controller.handle({ type: "TRACE_POPUP_PAGE_RELAY", tabId: 7,
    command: { type: "TRACE_POPUP_SET_READER_STATUS", status: "READING", entry: { entryId } },
  }, { id: "trace", url: "safari-web-extension://trace/popup.html" });
  assert.deepEqual(response, { ok: true });
  assert.deepEqual(server.patches, [{ entryId, body: { status: "READING", progress: { unit: "CHAPTER", value: 1, total: 12 } } }]);
  assert.equal(server.rows.get("ffn:99200022").status, "READING");
});

test("library sender keeps a When did you read it answer", () => {
  const year = new Date().getFullYear();
  const send = (status, answer, type = "TRACE_SET_READER_STATUS") => libraryMutationCommandFromMessage({
    type,
    payload: type === "TRACE_SET_READER_STATUS"
      ? { workKey: "ffn:99200022", entryId, status, readEarlier: answer }
      : { workKey: "ffn:99200022", entryId, patch: { status, readEarlier: answer } },
  }, storySender);
  assert.deepEqual(send("FINISHED", { year }).patch, { status: "FINISHED", readEarlier: { year } });
  assert.deepEqual(send("DROPPED", { beforeYear: year }).patch, { status: "DROPPED", readEarlier: { beforeYear: year } });
  assert.deepEqual(send("FINISHED", { year: year - 1 }, "TRACE_PATCH_LIBRARY_ENTRY").patch,
    { status: "FINISHED", readEarlier: { year: year - 1 } });
  assert.equal(send("READING", { year }), null);
  assert.equal(send("FINISHED", { year: year + 1 }), null);
  assert.equal(send("FINISHED", { year, beforeYear: year }), null);
  assert.equal(send("FINISHED", { year: "2026" }), null);
  assert.equal(send("FINISHED", { day: 3 }), null);
  assert.equal(send(undefined, { year }, "TRACE_PATCH_LIBRARY_ENTRY"), null);
});

test("library command API sends the answer and reads its errors", async () => {
  const bodies = [];
  const replies = [
    [200, { data: { entry_id: entryId } }],
    [409, { error: "Conflict", code: "READ_EARLIER_NEEDS_STATUS_CHANGE" }],
    [400, { error: "Bad request", code: "FUTURE_READ_EARLIER_YEAR" }],
    [400, { error: "Invalid request" }],
    [409, { error: "Conflict" }],
  ];
  const api = new LibraryCommandApi(async (_url, options) => {
    bodies.push(JSON.parse(options.body));
    const [status, body] = replies.shift();
    return new Response(JSON.stringify(body), { status });
  }, "https://api.tracefiction.com");
  const command = {
    kind: "entry_patch",
    hostKind: "ffn",
    workKey: "ffn:99200022",
    entryId,
    patch: { status: "FINISHED", readEarlier: { beforeYear: 2026 } },
  };
  assert.deepEqual(await api.mutate("token", command), { kind: "success", value: { kind: "accepted" } });
  assert.deepEqual(bodies[0].readEarlier, { beforeYear: 2026 });
  assert.equal(bodies[0].status, "FINISHED");
  assertReadingActivity(bodies[0].readingActivity);
  assert.deepEqual(await api.mutate("token", command), {
    kind: "success", value: { kind: "rejected", reason: "already_set" },
  });
  assert.deepEqual(await api.mutate("token", command), {
    kind: "success", value: { kind: "rejected", reason: "future_year" },
  });
  assert.deepEqual(await api.mutate("token", command), {
    kind: "success", value: { kind: "rejected", reason: "invalid_request" },
  });
  assert.deepEqual(await api.mutate("token", command), { kind: "success", value: { kind: "uncertain" } });
});

const savedStory = {
  type: "TRACE_QUICK_ADD",
  payload: {
    s: "ffn",
    at: "2026-09-26T00:00:00.000Z",
    item: {
      src: "ffn",
      ctx: "story",
      u: "https://www.fanfiction.net/s/99200022/4/The-Adventure-of-the-Repeated-Tuesday",
      t: "The Adventure of the Repeated Tuesday",
      chn: 4,
      cht: 12,
    },
  },
};

test("a save that says to ask carries the answer through to the status change", async () => {
  const server = releasedTraceApi({ askWhenRead: true, readEarlier: true });
  const controller = await connectedKernel(server);
  const saved = await controller.handle(savedStory, storySender);
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal(saved.state.askWhenRead, true);

  const state = await controller.handle({ type: "TRACE_WORK_STATE_GET", workKey: "ffn:99200022" }, storySender);
  assert.equal(state.state.askWhenRead, true);

  const changed = await controller.handle({
    type: "TRACE_SET_READER_STATUS",
    payload: { workKey: "ffn:99200022", entryId: saved.entryId, status: "FINISHED", readEarlier: { year: 2025 } },
  }, storySender);
  assert.equal(changed.ok, true, JSON.stringify(changed));
  assert.deepEqual(server.patches, [
    { entryId: saved.entryId, body: { status: "FINISHED", readEarlier: { year: 2025 } } },
  ]);
  const after = await controller.handle({ type: "TRACE_WORK_STATE_GET", workKey: "ffn:99200022" }, storySender);
  assert.equal(Object.hasOwn(after.state, "askWhenRead"), false);
});

test("a save from an older Trace asks nothing", async () => {
  const server = releasedTraceApi();
  const controller = await connectedKernel(server);
  const saved = await controller.handle(savedStory, storySender);
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal(Object.hasOwn(saved.state, "askWhenRead"), false);
  const state = await controller.handle({ type: "TRACE_WORK_STATE_GET", workKey: "ffn:99200022" }, storySender);
  assert.equal(Object.hasOwn(state.state, "askWhenRead"), false);
  const projection = await controller.handle({ type: "TRACE_ACCOUNT_PROJECTION_GET", workKeys: ["ffn:99200022"] }, storySender);
  assert.equal(Object.hasOwn(projection.projection, "askWhenRead"), false);
});

test("the listing hears which stories to ask about", async () => {
  const server = releasedTraceApi({ askWhenRead: true });
  const controller = await connectedKernel(server);
  const saved = await controller.handle(savedStory, storySender);
  const projection = await controller.handle({ type: "TRACE_ACCOUNT_PROJECTION_GET", workKeys: ["ffn:99200022"] }, storySender);
  assert.deepEqual(projection.projection.askWhenRead, { "ffn:99200022": saved.state.askWhenReadUntil });
});

test("the answer to ask comes with when it runs out", async () => {
  const server = releasedTraceApi({ askWhenRead: true });
  const controller = await connectedKernel(server);
  const before = Date.now();
  const saved = await controller.handle(savedStory, storySender);
  const day = 24 * 60 * 60 * 1_000;
  assert.ok(saved.state.askWhenReadUntil >= before + day && saved.state.askWhenReadUntil <= Date.now() + day);
  const state = await controller.handle({ type: "TRACE_WORK_STATE_GET", workKey: "ffn:99200022" }, storySender);
  assert.equal(state.state.askWhenReadUntil, saved.state.askWhenReadUntil);
});

test("any status change forgets whether to ask", async () => {
  const server = releasedTraceApi({ askWhenRead: true });
  const controller = await connectedKernel(server);
  const saved = await controller.handle(savedStory, storySender);
  assert.equal(saved.state.askWhenRead, true);
  const changed = await controller.handle({
    type: "TRACE_SET_READER_STATUS",
    payload: { workKey: "ffn:99200022", entryId: saved.entryId, status: "PAUSED" },
  }, storySender);
  assert.equal(changed.ok, true, JSON.stringify(changed));
  const after = await controller.handle({ type: "TRACE_WORK_STATE_GET", workKey: "ffn:99200022" }, storySender);
  assert.equal(Object.hasOwn(after.state, "askWhenRead"), false);
});

test("a finish at the end of the story forgets whether to ask", async () => {
  const server = releasedTraceApi({ askWhenRead: true });
  const controller = await connectedKernel(server, { randomId: () => finishOperationId });
  const saved = await controller.handle(savedStory, storySender);
  assert.equal(saved.state.askWhenRead, true);
  const finished = await controller.handle({
    type: "TRACE_FINISH_QUALIFICATION_SIGNAL",
    payload: {
      workKey: "ffn:99200022",
      entryId: saved.entryId,
      source: "ffn",
      chapter: 12,
      total: 12,
      state: "resolved",
      workStatus: "complete",
    },
  }, storySender);
  assert.equal(finished.ok, true, JSON.stringify(finished));
  const after = await controller.handle({ type: "TRACE_WORK_STATE_GET", workKey: "ffn:99200022" }, storySender);
  assert.equal(Object.hasOwn(after.state, "askWhenRead"), false);
});

const storyUrl = "https://www.fanfiction.net/s/99200022/4/The-Adventure-of-the-Repeated-Tuesday";
const popupSender = { id: "trace", url: "chrome-extension://trace/popup.html" };
const finishedAtEnd = {
  type: "TRACE_FINISH_QUALIFICATION_SIGNAL",
  payload: {
    workKey: "ffn:99200022",
    entryId: "00000000-0000-4000-8000-000000000456",
    source: "ffn",
    chapter: 12,
    total: 12,
    state: "resolved",
    workStatus: "complete",
  },
};

async function savedThenRestarted() {
  const server = releasedTraceApi({ askWhenRead: true, readEarlier: true });
  const databaseFactory = new IDBFactory();
  const database = new BrowserPrivateRecordDatabase(databaseFactory);
  await signIn(database, "account-a");
  const start = () => startedKernel(server, databaseFactory, {
    runtime: { id: "trace", onMessage: { addListener() {} }, async getPlatformInfo() { return { os: "mac" }; } },
    tabs: { async query() { return [{ id: 7, url: storyUrl }]; }, async sendMessage() { return null; } },
    randomId: () => finishOperationId,
  });
  const saved = await (await start()).handle(savedStory, storySender);
  assert.equal(saved.state.askWhenRead, true);
  return { server, database, start, saved, controller: await start() };
}

async function asking(controller) {
  const page = await controller.handle({ type: "TRACE_WORK_STATE_GET", workKey: "ffn:99200022" }, storySender);
  const list = await controller.handle({ type: "TRACE_ACCOUNT_PROJECTION_GET", workKeys: ["ffn:99200022"] }, storySender);
  const popup = await controller.handle({ type: "TRACE_POPUP_GET_STATE" }, popupSender);
  return [
    page.state?.askWhenReadUntil,
    list.projection?.askWhenRead?.["ffn:99200022"],
    popup.activeWork?.askWhenReadUntil,
  ];
}

const nowhere = [undefined, undefined, undefined];

test("the page, the list and the popup still ask after the background restarts", async () => {
  const { controller, saved } = await savedThenRestarted();
  const until = saved.state.askWhenReadUntil;
  assert.deepEqual(await asking(controller), [until, until, until]);
});

test("after a restart, a status change stops it asking", async () => {
  const { controller, saved, start } = await savedThenRestarted();
  const changed = await controller.handle({
    type: "TRACE_SET_READER_STATUS",
    payload: { workKey: "ffn:99200022", entryId: saved.entryId, status: "PAUSED" },
  }, storySender);
  assert.equal(changed.ok, true, JSON.stringify(changed));
  assert.deepEqual(await asking(controller), nowhere);
  assert.deepEqual(await asking(await start()), nowhere);
});

test("after a restart, a finish at the end stops it asking", async () => {
  const { controller, start } = await savedThenRestarted();
  assert.equal((await controller.handle(finishedAtEnd, storySender)).ok, true);
  assert.deepEqual(await asking(await start()), nowhere);
});

test("after a restart, a finish sent later stops it asking", async () => {
  const { controller, server, start } = await savedThenRestarted();
  server.finishReachable = false;
  assert.equal((await controller.handle(finishedAtEnd, storySender)).queued, true);
  assert.ok((await asking(controller))[0]);
  server.finishReachable = true;
  const later = await start();
  await later.retryPendingFinish();
  assert.equal(server.rows.get("ffn:99200022").status, "FINISHED");
  assert.deepEqual(await asking(later), nowhere);
});

test("after a restart, signing out stops it asking", async () => {
  const { controller, database, start } = await savedThenRestarted();
  await controller.handle({ type: "TRACE_SESSION_ACTION", action: "disconnect" }, popupSender);
  assert.equal(controller.snapshot().state, "signed_out");
  assert.equal(await database.get(PRIVATE_RECORD_KEYS.askWhenRead), null);
  await signIn(database, "account-a");
  assert.deepEqual(await asking(await start()), nowhere);
});

test("after a restart, another account isn't asked", async () => {
  const { server, database, start } = await savedThenRestarted();
  server.accountId = "account-b";
  await signIn(database, "account-b");
  const other = await start();
  assert.equal(other.snapshot().state, "connected");
  assert.deepEqual(await asking(other), nowhere);
});

test("after a restart, it stops asking when the day is up", async () => {
  const { controller, database } = await savedThenRestarted();
  const record = await database.get(PRIVATE_RECORD_KEYS.askWhenRead);
  await database.put(PRIVATE_RECORD_KEYS.askWhenRead, {
    ...record, stories: record.stories.map((story) => ({ ...story, until: Date.now() - 1 })),
  });
  assert.deepEqual(await asking(controller), nowhere);
});

for (const [status, error] of [["FINISHED", "already_finished"], ["DROPPED", "already_dropped"]]) {
  test(`a year answer for a story already ${status} elsewhere isn't reported as saved`, async () => {
    const { controller, server, saved } = await savedThenRestarted();
    server.rows.get("ffn:99200022").status = status;
    const changed = await controller.handle({
      type: "TRACE_SET_READER_STATUS",
      payload: { workKey: "ffn:99200022", entryId: saved.entryId, status, readEarlier: { year: 2025 } },
    }, storySender);
    assert.equal(changed.ok, false);
    assert.equal(changed.error, error);
    assert.deepEqual(server.patches, []);
  });
}

test("a save and a status change work when asking can't be stored", async () => {
  const server = releasedTraceApi({ askWhenRead: true });
  const databaseFactory = new IDBFactory();
  const database = new BrowserPrivateRecordDatabase(databaseFactory);
  await signIn(database, "account-a");
  const refuse = (name) => (key, ...rest) => key === PRIVATE_RECORD_KEYS.askWhenRead
    ? Promise.reject(new Error("disk"))
    : database[name](key, ...rest);
  const controller = await startedKernel(server, databaseFactory, {
    privateDatabase: {
      get: refuse("get"), put: refuse("put"), delete: refuse("delete"),
      deleteDatabase: () => database.deleteDatabase(),
    },
  });
  const saved = await controller.handle(savedStory, storySender);
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal(Object.hasOwn(saved.state, "askWhenRead"), false);
  const changed = await controller.handle({
    type: "TRACE_SET_READER_STATUS",
    payload: { workKey: "ffn:99200022", entryId: saved.entryId, status: "DROPPED" },
  }, storySender);
  assert.equal(changed.ok, true, JSON.stringify(changed));
});

const finishedEarlier = (entryId, status = "FINISHED") => ({
  type: "TRACE_SET_READER_STATUS",
  payload: { workKey: "ffn:99200022", entryId, status, readEarlier: { year: 2025 } },
});

test("a year answer that never reached Trace isn't reported as saved when tried again", async () => {
  const { controller, server, saved } = await savedThenRestarted();
  server.losePatch = "before";
  assert.equal((await controller.handle(finishedEarlier(saved.entryId), storySender)).ok, false);
  server.overlayReachable = true;
  server.rows.get("ffn:99200022").status = "FINISHED";
  const again = await controller.handle(finishedEarlier(saved.entryId), storySender);
  assert.equal(again.ok, false);
  assert.equal(again.error, "already_finished");
  assert.equal(server.patches.length, 2);
});

test("a year answer Trace saved without a reply is confirmed when tried again", async () => {
  const { controller, server, saved } = await savedThenRestarted();
  server.losePatch = "after";
  assert.equal((await controller.handle(finishedEarlier(saved.entryId), storySender)).ok, false);
  server.overlayReachable = true;
  const again = await controller.handle(finishedEarlier(saved.entryId), storySender);
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(server.patches.length, 2);
  assert.ok(server.operationIds[0]);
  assert.equal(server.operationIds[0], server.operationIds[1]);
});

test("picking Dropped for a story Finished elsewhere says it's Finished", async () => {
  const { controller, server, saved } = await savedThenRestarted();
  server.rows.get("ffn:99200022").status = "FINISHED";
  const changed = await controller.handle(finishedEarlier(saved.entryId, "DROPPED"), storySender);
  assert.equal(changed.error, "already_finished");
});

test("a save that lands after signing out leaves no note", async () => {
  const server = releasedTraceApi({ askWhenRead: true });
  const databaseFactory = new IDBFactory();
  const database = new BrowserPrivateRecordDatabase(databaseFactory);
  await signIn(database, "account-a");
  const held = Promise.withResolvers();
  const reached = Promise.withResolvers();
  const puts = [];
  const controller = await startedKernel(server, databaseFactory, {
    runtime: { id: "trace", onMessage: { addListener() {} }, async getPlatformInfo() { return { os: "mac" }; } },
    privateDatabase: {
      async get(key) {
        const value = await database.get(key);
        if (key === PRIVATE_RECORD_KEYS.askWhenRead) {
          reached.resolve();
          await held.promise;
        }
        return value;
      },
      put(key, value) { puts.push(key); return database.put(key, value); },
      delete: (key) => database.delete(key),
      deleteDatabase: () => database.deleteDatabase(),
    },
  });
  const saving = controller.handle(savedStory, storySender);
  await reached.promise;
  const leaving = controller.handle({ type: "TRACE_SESSION_ACTION", action: "disconnect" }, popupSender);
  while (controller.snapshot().state !== "signed_out") await new Promise((resolve) => setTimeout(resolve, 1));
  held.resolve();
  await Promise.all([saving, leaving]);
  assert.equal(puts.includes(PRIVATE_RECORD_KEYS.askWhenRead), false);
  assert.equal(await database.get(PRIVATE_RECORD_KEYS.askWhenRead), null);
});

const finishedOn4March = () => releasedTraceApi({
  entries: { "ffn:99200022": { entryId, status: "FINISHED", current: 12, total: 12, reads: [{ finishedOn: "2026-03-04" }] } },
});

const leaveFinished = (status, answer) => ({
  type: "TRACE_SET_READER_STATUS",
  payload: { workKey: "ffn:99200022", entryId, status, ...(answer ? { leaveFinished: answer } : {}) },
});

test("Read it again keeps a 4 March finish and starts a second read", async () => {
  const server = finishedOn4March();
  const controller = await connectedKernel(server);
  const changed = await controller.handle(leaveFinished("READING", "readAgain"), storySender);

  assert.equal(changed.ok, true, JSON.stringify(changed));
  assert.equal(changed.command.entry.canonicalReaderStatus, "READING");
  assert.deepEqual(server.rows.get("ffn:99200022").reads, [{ finishedOn: "2026-03-04" }, { finishedOn: null }]);
  assert.deepEqual(server.patches, []);
});

test("Read it again for another status starts the read first", async () => {
  const server = finishedOn4March();
  const controller = await connectedKernel(server);
  const changed = await controller.handle(leaveFinished("PAUSED", "readAgain"), storySender);

  assert.equal(changed.ok, true, JSON.stringify(changed));
  assert.equal(server.rereads.length, 1);
  assert.deepEqual(server.patches, [{ entryId, body: { status: "PAUSED" } }]);
  assert.deepEqual(server.rows.get("ffn:99200022").reads, [{ finishedOn: "2026-03-04" }, { finishedOn: null }]);
});

test("I didn't finish it takes the finish away", async () => {
  const server = finishedOn4March();
  const controller = await connectedKernel(server);
  const changed = await controller.handle(leaveFinished("READING", "didNotFinish"), storySender);

  assert.equal(changed.ok, true, JSON.stringify(changed));
  assert.deepEqual(server.rereads, []);
  assert.deepEqual(server.patches, [{ entryId, body: { status: "READING" } }]);
  assert.deepEqual(server.rows.get("ffn:99200022").reads, [{ finishedOn: null }]);
});

for (const [name, setUp] of [
  ["isn't there yet", (server) => { server.rereadStatus = 404; }],
  ["is refused", (server) => { server.rereadStatus = 409; }],
  ["fails", (server) => { server.rereadStatus = 500; }],
  ["never arrives", (server) => { server.loseReread = "before"; }],
]) {
  test(`the finish stays when Read it again ${name}`, async () => {
    const server = finishedOn4March();
    setUp(server);
    const controller = await connectedKernel(server);
    const changed = await controller.handle(leaveFinished("PAUSED", "readAgain"), storySender);

    assert.equal(changed.ok, false);
    assert.deepEqual(server.patches, []);
    assert.equal(server.rows.get("ffn:99200022").status, "FINISHED");
    assert.deepEqual(server.rows.get("ffn:99200022").reads, [{ finishedOn: "2026-03-04" }]);
  });
}

for (const status of ["READING", "PAUSED"]) {
  test(`Read it again tried twice as ${status} is one new read`, async () => {
    const server = finishedOn4March();
    server.loseReread = "after";
    const controller = await connectedKernel(server);
    const first = await controller.handle(leaveFinished(status, "readAgain"), storySender);
    assert.equal(first.ok, false);

    server.overlayReachable = true;
    const again = await controller.handle(leaveFinished(status, "readAgain"), storySender);
    assert.equal(again.ok, true, JSON.stringify(again));
    assert.equal(new Set(server.rereads).size, 1);
    assert.equal(server.rows.get("ffn:99200022").status, status);
    assert.deepEqual(server.rows.get("ffn:99200022").reads, [{ finishedOn: "2026-03-04" }, { finishedOn: null }]);
  });
}

test("a story Finished elsewhere isn't changed without asking", async () => {
  const server = finishedOn4March();
  const controller = await connectedKernel(server);
  for (const message of [
    leaveFinished("READING"),
    { type: "TRACE_PATCH_LIBRARY_ENTRY", payload: { workKey: "ffn:99200022", entryId, patch: { status: "CAUGHT_UP" } } },
  ]) {
    const changed = await controller.handle(message, storySender);
    assert.equal(changed.ok, false);
    assert.equal(changed.error, "finished_elsewhere");
  }
  assert.deepEqual(server.patches, []);
  assert.deepEqual(server.rows.get("ffn:99200022").reads, [{ finishedOn: "2026-03-04" }]);
});

test("only the two answers are accepted, and never for Finished", () => {
  for (const [status, answer] of [["READING", "yes"], ["READING", true], ["FINISHED", "readAgain"], ["FINISHED", "didNotFinish"]]) {
    assert.equal(libraryMutationCommandFromMessage(leaveFinished(status, answer), storySender), null, `${status} ${answer}`);
  }
});

test("Undo after Trace finishes a story still takes that finish away", async () => {
  const server = releasedTraceApi({
    entries: { "ffn:99200022": { entryId, status: "READING", current: 12, total: 12, reads: [{ finishedOn: null }] } },
  });
  const controller = await connectedKernel(server);
  const row = server.rows.get("ffn:99200022");
  row.status = "FINISHED";
  row.reads[0].finishedOn = "2026-03-04";
  const undone = await controller.handle(leaveFinished("READING", "didNotFinish"), storySender);
  assert.equal(undone.ok, true, JSON.stringify(undone));
  assert.deepEqual(server.rereads, []);
  assert.deepEqual(server.patches, [{ entryId, body: { status: "READING" } }]);
  assert.deepEqual(row.reads, [{ finishedOn: null }]);
});

test("Read it again finishes the job when only the status was refused", async () => {
  const server = finishedOn4March();
  const controller = await connectedKernel(server);
  let refuse = true;
  server.refusePatch = () => refuse;
  const first = await controller.handle(leaveFinished("PAUSED", "readAgain"), storySender);
  assert.equal(first.error, "rate_limited");
  refuse = false;
  for (const status of ["READING", "DROPPED", "DROPPED"]) {
    const next = await controller.handle(leaveFinished(status, "readAgain"), storySender);
    assert.equal(next.ok, true, `${status} ${JSON.stringify(next)}`);
    assert.equal(server.rows.get("ffn:99200022").status, status);
  }
  assert.equal(server.rereads.length, 1);
  assert.deepEqual(server.rows.get("ffn:99200022").reads, [{ finishedOn: "2026-03-04" }, { finishedOn: null }]);
});
