import assert from "node:assert/strict";
import test from "node:test";
import { IDBFactory } from "fake-indexeddb";

import {
  BrowserCredentialPort,
  ExplicitCredentialProvider,
  ACCOUNT_DATA_ALARM,
  ARCHIVE_ACCESS_REPORT_ALARM,
  LEGACY_ACCOUNT_KEYS,
  LEGACY_ACCOUNT_ALARMS,
  SAVED_FILTER_SYNC_ALARM,
  VerificationApi,
} from "../../.trace-build/extension-runtime/browser-adapters.mjs";
import {
  BrowserPrivateRecordDatabase,
  PRIVATE_RECORD_KEYS,
} from "../../.trace-build/extension-runtime/private-database.mjs";
import {
  installSessionRuntime,
} from "../../.trace-build/extension-runtime/controller.mjs";
import {
  readStoryMembership,
  StoryMembershipApi,
} from "../../.trace-build/extension-runtime/story-membership.mjs";
import { PENDING_PROGRESS_ALARM } from "../../.trace-build/extension-runtime/pending-progress.mjs";
import {
  ACCOUNT_PROJECTION_REVISION_KEY,
  hideReadEnabled,
  pageAccountBinding,
} from "../../.trace-build/extension-runtime/runtime-messages.mjs";

function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function nativeCredentialResponse(credential = "current-app-token") {
  return {
    ok: true,
    protocolVersion: 3,
    credential,
    credentialKind: "access_token",
  };
}

async function waitUntil(predicate, message) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.fail(message);
}

class FakeRetryClock {
  constructor() {
    this.pending = [];
  }

  setTimeout(callback, delayMs) {
    const handle = { callback, delayMs };
    this.pending.push(handle);
    return handle;
  }

  clearTimeout(handle) {
    this.pending = this.pending.filter((candidate) => candidate !== handle);
  }

  runNext() {
    const next = this.pending.shift();
    assert.ok(next, "expected a scheduled retry");
    next.callback();
    return next.delayMs;
  }
}

const archiveSender = {
  tab: { url: "https://www.fanfiction.net/s/99200022/1/The-Adventure-of-the-Repeated-Tuesday" },
};
const traceWebSender = {
  url: "https://www.tracefiction.com/setup",
  tab: { url: "https://www.tracefiction.com/setup" },
  frameId: 0,
  documentLifecycle: "active",
};
const popupSender = {
  url: "chrome-extension://trace-extension-id/popup.html",
};
const storyCommandMessage = {
  type: "TRACE_CONNECT_AND_SAVE",
  workKey: "ffn:99200022",
  payload: {
    s: "ffn",
    at: "2026-07-19T12:00:00.000Z",
    item: {
      src: "ffn",
      ctx: "story",
      u: "https://www.fanfiction.net/s/99200022/1/The-Adventure-of-the-Repeated-Tuesday",
      t: "The Adventure of the Repeated Tuesday",
      chn: 1,
      cht: 12,
    },
  },
};

class PromiseAlarms {
  constructor() {
    this.cleared = [];
  }

  async clear(name) {
    this.cleared.push(name);
    return true;
  }
}

const runtimeInstaller = installSessionRuntime;

function installTestRuntime(options) {
  return runtimeInstaller({
    alarms: new PromiseAlarms(),
    databaseFactory: new IDBFactory(),
    ...options,
  });
}

async function seedPrivateSession(databaseFactory, envelope, credentials) {
  const database = new BrowserPrivateRecordDatabase(databaseFactory);
  await database.put(PRIVATE_RECORD_KEYS.sessionEnvelope, envelope);
  await database.put(PRIVATE_RECORD_KEYS.sessionCredentials, credentials);
  return database;
}

class PromiseStorageArea {
  constructor(initial = {}) {
    this.values = { ...initial };
    this.removes = [];
    this.sets = [];
    this.nextRemove = null;
  }

  async get(keys) {
    const list = Array.isArray(keys) ? keys : [keys];
    return Object.fromEntries(
      list.filter((key) => Object.hasOwn(this.values, key)).map((key) => [key, this.values[key]]),
    );
  }

  async set(patch) {
    this.sets.push(patch);
    Object.assign(this.values, patch);
  }

  async remove(keys) {
    const list = Array.isArray(keys) ? [...keys] : [keys];
    this.removes.push(list);
    if (this.nextRemove) {
      const wait = this.nextRemove;
      this.nextRemove = null;
      await wait;
    }
    for (const key of list) delete this.values[key];
  }
}

class FailingThenHealthyIDBFactory {
  constructor(failures = 1) {
    this.factory = new IDBFactory();
    this.failures = failures;
  }

  open(...args) {
    if (this.failures > 0) {
      this.failures -= 1;
      throw new Error("injected database failure");
    }
    return this.factory.open(...args);
  }

  deleteDatabase(...args) {
    return this.factory.deleteDatabase(...args);
  }
}

const unavailableProvider = {
  async acquire() {
    return { kind: "absent" };
  },
  cancel() {},
};

test("iOS credential read retries transient errors but not sign-out", async () => {
  const responses = [
    { ok: false, error: "provider_unavailable" },
    {
      ok: true,
      protocolVersion: 3,
      credential: "current-app-token",
      credentialKind: "access_token",
    },
    { ok: false, error: "missing_token" },
    { ok: false, error: "provider_unavailable" },
    { ok: false, error: "provider_unavailable" },
  ];
  let nativeReads = 0;
  const provider = new ExplicitCredentialProvider({
    runtime: {
      async getPlatformInfo() {
        return { os: "ios" };
      },
      async sendNativeMessage() {
        nativeReads += 1;
        return responses.shift();
      },
    },
    tabs: {
      async query() {
        assert.fail("iOS credentials must not come from a browser tab");
      },
      async sendMessage() {
        assert.fail("iOS credentials must not come from a browser tab");
      },
    },
    mode: "promise",
    webOrigin: "https://www.tracefiction.com",
    randomId: () => "credential-id",
  });

  assert.deepEqual(await provider.acquire("refresh"), {
    kind: "credential",
    credential: "current-app-token",
  });
  assert.equal(nativeReads, 2);
  assert.deepEqual(await provider.acquire("refresh"), { kind: "absent" });
  assert.equal(nativeReads, 3);
  assert.deepEqual(await provider.acquire("refresh"), { kind: "unavailable" });
  assert.equal(nativeReads, 5);
});

test("an empty native reply counts as an unreadable account", async () => {
  for (const silent of [undefined, null, "busy", 0, []]) {
    const provider = new ExplicitCredentialProvider({
      runtime: {
        async getPlatformInfo() {
          return { os: "ios" };
        },
        async sendNativeMessage() {
          return silent;
        },
      },
      tabs: {
        async query() {
          assert.fail("iOS credentials must not come from a browser tab");
        },
        async sendMessage() {
          assert.fail("iOS credentials must not come from a browser tab");
        },
      },
      mode: "promise",
      webOrigin: "https://www.tracefiction.com",
      randomId: () => "credential-id",
    });
    assert.deepEqual(await provider.acquire("connect"), { kind: "unavailable" }, JSON.stringify(silent));
  }
});

test("iOS credential retry is cancelled before a second read", async () => {
  let nativeReads = 0;
  const provider = new ExplicitCredentialProvider({
    runtime: {
      async getPlatformInfo() {
        return { os: "ios" };
      },
      async sendNativeMessage() {
        nativeReads += 1;
        return { ok: false, error: "provider_unavailable" };
      },
    },
    tabs: {
      async query() {
        assert.fail("iOS credentials must not come from a browser tab");
      },
      async sendMessage() {
        assert.fail("iOS credentials must not come from a browser tab");
      },
    },
    mode: "promise",
    webOrigin: "https://www.tracefiction.com",
    randomId: () => "credential-id",
  });

  const acquisition = provider.acquire("refresh");
  while (nativeReads === 0) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  provider.cancel();

  assert.deepEqual(await acquisition, { kind: "cancelled" });
  assert.equal(nativeReads, 1);
});

test("store cleanup runs before an immediate credential write", async () => {
  const databaseFactory = new IDBFactory();
  const underlying = new BrowserPrivateRecordDatabase(databaseFactory);
  await underlying.put(PRIVATE_RECORD_KEYS.sessionCredentials, {
    version: 1,
    entries: { old: "old-token" },
  });
  const cleanup = deferred();
  const database = {
    get: (key) => underlying.get(key),
    put: (key, value) => underlying.put(key, value),
    async delete(key) {
      await cleanup.promise;
      await underlying.delete(key);
    },
    deleteDatabase: () => underlying.deleteDatabase(),
  };
  const credentials = new BrowserCredentialPort(database, unavailableProvider, () => "new-id");

  const clearing = credentials.clearAll();
  const storing = credentials.storeUnique("new-token", 2);
  await new Promise((resolve) => setImmediate(resolve));
  cleanup.resolve();
  await clearing;
  const reference = await storing;
  assert.equal(reference, "session:2:new-id");
  assert.equal(await credentials.load(reference), "new-token");
  assert.equal(await credentials.load("old"), null);
});

test("account check maps each status and rejects malformed replies", async () => {
  const responses = [
    new Response(JSON.stringify({ account_id: "account-a" }), { status: 200 }),
    new Response("", { status: 401 }),
    new Response("", { status: 410 }),
    new Response("", { status: 418 }),
    new Response("", { status: 429 }),
    new Response("", { status: 503 }),
    new Response(JSON.stringify({ nope: true }), { status: 200 }),
  ];
  const api = new VerificationApi(async () => responses.shift(), "https://api.tracefiction.com");
  assert.deepEqual(await api.verifyCredential("token"), {
    kind: "verified",
    accountId: "account-a",
  });
  assert.deepEqual(await api.verifyCredential("token"), { kind: "rejected" });
  assert.deepEqual(await api.verifyCredential("token"), { kind: "account_unavailable" });
  assert.deepEqual(await api.verifyCredential("token"), { kind: "account_unavailable" });
  assert.deepEqual(await api.verifyCredential("token"), { kind: "unavailable" });
  assert.deepEqual(await api.verifyCredential("token"), { kind: "unavailable" });
  assert.deepEqual(await api.verifyCredential("token"), { kind: "invalid_response" });
});

test("registers the message listener before async cleanup", async () => {
  const cleanup = deferred();
  const localPreset = { id: "local-only", dirty: true };
  const area = new PromiseStorageArea({
    traceAo3SavedFiltersV1: [localPreset],
  });
  area.nextRemove = cleanup.promise;
  const listeners = [];
  const extensionRuntime = {
    onMessage: {
      addListener(listener) {
        listeners.push(listener);
      },
    },
  };
  const controller = installTestRuntime({
    mode: "kernel",
    runtime: extensionRuntime,
    tabs: { async query() { return []; }, async sendMessage() { return null; } },
    storageArea: area,
    storageMode: "promise",
    fetch: async () => new Response("", { status: 503 }),
    apiBase: "https://api.tracefiction.com",
    webOrigin: "https://www.tracefiction.com",
    randomId: () => "id",
  });

  assert.equal(listeners.length, 1);
  assert.deepEqual(area.removes[0], [...LEGACY_ACCOUNT_KEYS]);
  cleanup.resolve();
  await controller.start();
  assert.equal(controller.snapshot().state, "signed_out");
  assert.deepEqual(area.values.traceAo3SavedFiltersV1, [localPreset]);
});

test("Trace-page status shares only a rough session state", async () => {
  const readinessAt = Date.now() - 1_000;
  const area = new PromiseStorageArea({
    traceArchiveReadiness: {
      lastArchiveSeenAt: readinessAt,
      lastArchiveHostKind: "ao3",
      lastArchiveErrorAt: readinessAt,
      lastArchiveErrorKind: "permission",
      url: "https://archiveofourown.org/works/private",
    },
  });
  const controller = installTestRuntime({
    mode: "kernel",
    runtime: { id: "trace-extension-id", onMessage: { addListener() {} } },
    tabs: { async query() { return []; }, async sendMessage() { return null; } },
    storageArea: area,
    storageMode: "promise",
    fetch: async () => new Response("", { status: 503 }),
    apiBase: "https://api.tracefiction.com",
    webOrigin: "https://www.tracefiction.com",
    randomId: () => "id",
  });
  await controller.start();

  assert.deepEqual(await controller.handle({
    type: "TRACE_EXTENSION_STATUS_QUERY",
    nonce: "status-1",
  }, { ...traceWebSender, id: "trace-extension-id" }), {
    installed: true,
    connected: false,
    authState: "signed_out",
    firstSaveSeen: false,
    browserKind: "unknown",
    capabilities: { firstStoryAdd: true },
    lastArchiveSeenAt: readinessAt,
    lastArchiveHostKind: "ao3",
    lastArchiveErrorKind: "permission",
  });
  assert.equal(await controller.handle({
    type: "TRACE_EXTENSION_STATUS_QUERY",
    nonce: "",
  }, { ...traceWebSender, id: "trace-extension-id" }), null);
  assert.equal(await controller.handle({
    type: "TRACE_EXTENSION_STATUS_QUERY",
    nonce: "status-wrong-extension",
  }, { ...traceWebSender, id: "other-extension" }), null);
  assert.equal(await controller.handle({
    type: "TRACE_EXTENSION_STATUS_QUERY",
    nonce: "status-archive",
  }, archiveSender), null);
  assert.equal(await controller.handle({
    type: "TRACE_SESSION_ACTION",
    action: "connect",
  }, archiveSender), null);
  assert.equal(await controller.handle({
    type: "TRACE_SESSION_ACTION",
    action: "connect",
    token: "must-not-be-accepted",
  }, { ...traceWebSender, id: "trace-extension-id" }), null);
});

test("Connect and save writes only after verification", async () => {
  const area = new PromiseStorageArea();
  const verification = deferred();
  let verificationStarted = false;
  const entryId = "00000000-0000-4000-8000-000000000123";
  const fetches = [];
  const controller = installTestRuntime({
    mode: "kernel",
    runtime: { onMessage: { addListener() {} } },
    tabs: {
      async query(filter) {
        assert.deepEqual(filter, { url: ["https://www.tracefiction.com/*"] });
        return [{ id: 7, url: "https://www.tracefiction.com/library", active: true }];
      },
      async sendMessage(_tabId, message) {
        return { ok: true, requestId: message.requestId, token: "explicit-token" };
      },
    },
    storageArea: area,
    storageMode: "promise",
    fetch: async (url, options) => {
      fetches.push({ url, options });
      assert.equal(options.headers.Authorization, "Bearer explicit-token");
      if (url.endsWith("/api/extension/account")) {
        verificationStarted = true;
        return verification.promise;
      }
      if (url.includes("/api/extension/library-overlay/entries?")) {
        assert.equal(new URL(url).searchParams.get("work_keys"), "ffn:99200022");
        return new Response(JSON.stringify({
          success: true,
          data: { entries: {}, syncVersion: "1970-01-01T00:00:00.000Z" },
        }), { status: 200 });
      }
      if (url.endsWith("/api/extension/library-overlay")) {
        return new Response(JSON.stringify({
          success: true,
          data: {
            entries: {},
            workPreferences: {},
            syncVersion: "1970-01-01T00:00:00.000Z",
          },
        }), { status: 200 });
      }
      assert.ok(url.endsWith("/api/extension/track"));
      return new Response(JSON.stringify({
        success: true,
        data: {
          entry_id: entryId,
          type: "created",
          work_key: "ffn:99200022",
          entry: {
            status: "PLANNING",
            readerStatus: "PLANNING",
            canonicalReaderStatus: "SAVED",
            entryId,
          },
          syncVersion: "2026-07-19T12:00:01.000Z",
        },
      }), { status: 200 });
    },
    apiBase: "https://api.tracefiction.com",
    webOrigin: "https://www.tracefiction.com",
    randomId: () => "id",
  });

  const result = controller.handle(storyCommandMessage, archiveSender);
  while (!verificationStarted) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(controller.snapshot().state, "verifying");
  verification.resolve(new Response(JSON.stringify({ account_id: "account-a" }), { status: 200 }));

  const response = await result;
  assert.equal(response.ok, true);
  assert.equal(response.snapshot.state, "connected");
  assert.deepEqual(response.action, { kind: "completed", state: "connected" });
  assert.equal(response.command.kind, "confirmed");
  assert.equal(response.command.source, "mutation");
  assert.equal(response.command.projection, "published");
  assert.equal(response.command.receipt, "unavailable");
  assert.equal(response.entryId, entryId);
  assert.deepEqual(
    area.sets.filter((patch) => Object.hasOwn(patch, ACCOUNT_PROJECTION_REVISION_KEY)),
    [{ [ACCOUNT_PROJECTION_REVISION_KEY]: 1 }, { [ACCOUNT_PROJECTION_REVISION_KEY]: 2 }],
  );
  assert.deepEqual(fetches.map(({ url }) => new URL(url).pathname), [
    "/api/extension/account",
    "/api/extension/library-overlay/entries",
    "/api/extension/track",
  ], "asks about the one story, never downloads the whole Library");
  const status = await controller.handle({
    type: "TRACE_EXTENSION_STATUS_QUERY",
    nonce: "status-after-first-save",
  }, traceWebSender);
  assert.equal(status.firstSaveSeen, true);
  assert.equal(status.lastArchiveHostKind, "ffn");
  assert.equal(status.lastArchiveActionKind, "quick_add");
  assert.equal(typeof status.lastArchiveSeenAt, "number");
  assert.equal(typeof status.lastArchiveActionAt, "number");
});

function addFetch({ membership, entries = "answered" }) {
  const entryId = "00000000-0000-4000-8000-000000000123";
  const fetches = [];
  const fetch = async (url, options) => {
    fetches.push({ url, method: options?.method ?? "GET" });
    if (url.endsWith("/api/extension/account")) {
      return new Response(JSON.stringify({ account_id: "account-a" }), { status: 200 });
    }
    if (url.includes("/api/extension/library-overlay/entries?")) {
      if (entries === "older_api") {
        return new Response(JSON.stringify({ error: "API route not found" }), { status: 404 });
      }
      if (entries === "unreadable") {
        return new Response(JSON.stringify({ success: true, data: { entries: [] } }), { status: 200 });
      }
      return new Response(JSON.stringify({
        success: true,
        data: { entries: {}, syncVersion: "1970-01-01T00:00:00.000Z" },
      }), { status: 200 });
    }
    if (url.includes("/api/extension/library-membership")) {
      return new Response(JSON.stringify({
        success: true,
        data: membership === "present"
          ? {
              work_key: "ffn:99200022",
              membership: "present",
              entry_id: entryId,
              entry: { entryId, status: "PLANNING", readerStatus: "PLANNING", canonicalReaderStatus: "SAVED" },
            }
          : { work_key: "ffn:99200022", membership: "absent" },
      }), { status: membership === "unavailable" ? 503 : 200 });
    }
    if (url.endsWith("/api/extension/library-overlay")) {
      return new Response(JSON.stringify({
        success: true,
        data: { entries: {}, workPreferences: {}, syncVersion: "1970-01-01T00:00:00.000Z" },
      }), { status: 200 });
    }
    assert.ok(url.endsWith("/api/extension/track"));
    return new Response(JSON.stringify({
      success: true,
      data: {
        entry_id: entryId,
        type: "created",
        work_key: "ffn:99200022",
        entry: { status: "PLANNING", readerStatus: "PLANNING", canonicalReaderStatus: "SAVED", entryId },
        syncVersion: "2026-07-19T12:00:01.000Z",
      },
    }), { status: 200 });
  };
  return { fetch, fetches, entryId };
}

async function addWithStoryCheck(membership, entries = "answered") {
  const { fetch, fetches, entryId } = addFetch({ membership, entries });
  const controller = installTestRuntime({
    mode: "kernel",
    runtime: { onMessage: { addListener() {} } },
    tabs: {
      async query() {
        return [{ id: 7, url: "https://www.tracefiction.com/library", active: true }];
      },
      async sendMessage(_tabId, message) {
        return { ok: true, requestId: message.requestId, token: "explicit-token" };
      },
    },
    storageArea: new PromiseStorageArea(),
    storageMode: "promise",
    fetch,
    apiBase: "https://api.tracefiction.com",
    webOrigin: "https://www.tracefiction.com",
    randomId: () => "id",
  });
  const membershipApi = new StoryMembershipApi(fetch, "https://api.tracefiction.com");
  controller.attachStoryAbsence((workKey) =>
    readStoryMembership(controller, membershipApi, workKey).then((answer) => answer.kind === "absent"));
  const response = await controller.handle(storyCommandMessage, archiveSender);
  return { response, entryId, paths: fetches.map(({ url }) => new URL(url).pathname) };
}

test("an Add with the one-story check never downloads the whole Library", async () => {
  const { response, entryId, paths } = await addWithStoryCheck("absent");
  assert.equal(response.ok, true);
  assert.equal(response.command.kind, "confirmed");
  assert.equal(response.command.source, "mutation");
  assert.equal(response.command.projection, "published");
  assert.equal(response.entryId, entryId);
  assert.deepEqual(paths, [
    "/api/extension/account",
    "/api/extension/library-membership",
    "/api/extension/track",
  ]);
  assert.equal(paths.includes("/api/extension/library-overlay"), false);
});

test("an Add the one-story check cannot call absent asks about that story by name", async () => {
  for (const membership of ["present", "unavailable"]) {
    const { response, paths } = await addWithStoryCheck(membership);
    assert.equal(response.ok, true, membership);
    assert.equal(response.command.kind, "confirmed", membership);
    assert.deepEqual(paths, [
      "/api/extension/account",
      "/api/extension/library-membership",
      "/api/extension/library-overlay/entries",
      "/api/extension/track",
    ], membership);
  }
});

test("an Add falls back to the full Library read when the by-name read gives no answer", async () => {
  for (const membership of ["present", "unavailable"]) {
    for (const entries of ["older_api", "unreadable"]) {
      const { response, paths } = await addWithStoryCheck(membership, entries);
      assert.equal(response.ok, true, `${membership} ${entries}`);
      assert.equal(response.command.kind, "confirmed", `${membership} ${entries}`);
      assert.deepEqual(paths, [
        "/api/extension/account",
        "/api/extension/library-membership",
        "/api/extension/library-overlay/entries",
        "/api/extension/library-overlay",
        "/api/extension/track",
      ], `${membership} ${entries}`);
    }
  }
});

test("iOS Connect and save adopts the app account first", async () => {
  const databaseFactory = new IDBFactory();
  const privateDatabase = await seedPrivateSession(databaseFactory, {
    version: 1,
    epoch: 1,
    desired: "connected",
    accountId: "account-a",
    credentialRef: "credential-a",
  }, {
    version: 1,
    entries: { "credential-a": "old-account-token" },
  });
  const nativeMessages = [];
  const authorizations = [];
  const entryId = "00000000-0000-4000-8000-000000000123";
  const controller = installTestRuntime({
    mode: "kernel",
    databaseFactory,
    privateDatabase,
    runtime: {
      onMessage: { addListener() {} },
      async getPlatformInfo() {
        return { os: "ios" };
      },
      async sendNativeMessage(message) {
        nativeMessages.push(message);
        if (message.type === "TRACE_IOS_AUTH_TOKEN_REQUEST") {
          return nativeCredentialResponse();
        }
        if (message.type === "TRACE_IOS_PENDING_FIRST_STORY_CLEAR") {
          return { ok: true, cleared: true };
        }
        return { ok: true };
      },
    },
    tabs: {
      async query() {
        assert.fail("iOS credentials must not come from a browser tab");
      },
      async sendMessage() {
        assert.fail("iOS credentials must not come from a browser tab");
      },
    },
    storageArea: new PromiseStorageArea(),
    storageMode: "promise",
    fetch: async (url, options) => {
      authorizations.push({
        path: new URL(url).pathname,
        authorization: options.headers.Authorization,
      });
      if (url.endsWith("/api/extension/account")) {
        const accountId = options.headers.Authorization === "Bearer old-account-token"
          ? "account-a"
          : "account-b";
        return new Response(JSON.stringify({ account_id: accountId }), { status: 200 });
      }
      if (url.endsWith("/api/extension/library-overlay")) {
        return new Response(JSON.stringify({
          success: true,
          data: {
            entries: {},
            workPreferences: {},
            syncVersion: "1970-01-01T00:00:00.000Z",
          },
        }), { status: 200 });
      }
      return new Response(JSON.stringify({
        success: true,
        data: {
          entry_id: entryId,
          type: "created",
          work_key: "ffn:99200022",
          entry: {
            status: "PLANNING",
            readerStatus: "PLANNING",
            canonicalReaderStatus: "SAVED",
            entryId,
          },
          syncVersion: "2026-07-19T12:00:01.000Z",
        },
      }), { status: 200 });
    },
    apiBase: "https://api.tracefiction.com",
    webOrigin: "https://www.tracefiction.com",
    randomId: (() => {
      let id = 0;
      return () => `id-${++id}`;
    })(),
  });
  await controller.start();
  assert.equal(controller.snapshot().accountId, "account-a");

  const response = await controller.handle({
    ...storyCommandMessage,
    handoffId: "handoff_99200022",
  }, archiveSender);
  assert.equal(response.ok, true);
  assert.equal(controller.snapshot().accountId, "account-b");
  const writes = authorizations.filter(({ path }) =>
    path === "/api/extension/track"
  );
  assert.deepEqual(writes, [{
    path: "/api/extension/track",
    authorization: "Bearer current-app-token",
  }]);
  assert.deepEqual(nativeMessages.filter(({ type }) => !type.startsWith("TRACE_IOS_TRACKING_PREFERENCE")).map((message) => message.type), [
    "TRACE_IOS_AUTH_TOKEN_REQUEST",
    "TRACE_IOS_SAVE_PREPARE",
    "TRACE_IOS_EXTENSION_HEARTBEAT",
    "TRACE_IOS_PENDING_FIRST_STORY_CLEAR",
  ]);
  assert.equal(nativeMessages.find(({ type }) => type === "TRACE_IOS_EXTENSION_HEARTBEAT").action, "quick_add");
  assert.equal(nativeMessages.find(({ type }) => type === "TRACE_IOS_EXTENSION_HEARTBEAT").handoffId, "handoff_99200022");
  assert.equal(nativeMessages.find(({ type }) => type === "TRACE_IOS_PENDING_FIRST_STORY_CLEAR").handoffId, "handoff_99200022");
  assert.equal(
    (await privateDatabase.get(PRIVATE_RECORD_KEYS.accountData)).scope.accountId,
    "account-b",
  );
  await controller.handle(
    { type: "TRACE_SESSION_ACTION", action: "disconnect" },
    popupSender,
  );
  assert.equal(await privateDatabase.get(PRIVATE_RECORD_KEYS.accountData), null);
});

test("iOS auto-track uses the app account and hands off the entry", async () => {
  const databaseFactory = new IDBFactory();
  const privateDatabase = await seedPrivateSession(databaseFactory, {
    version: 1,
    epoch: 1,
    desired: "connected",
    accountId: "account-a",
    credentialRef: "credential-a",
  }, {
    version: 1,
    entries: { "credential-a": "old-account-token" },
  });
  const nativeMessages = [];
  const writes = [];
  let providerReads = 0;
  const controller = installTestRuntime({
    mode: "kernel",
    databaseFactory,
    privateDatabase,
    runtime: {
      onMessage: { addListener() {} },
      async getPlatformInfo() {
        return { os: "ios" };
      },
      async sendNativeMessage(message) {
        nativeMessages.push(message);
        if (message.type === "TRACE_IOS_AUTH_TOKEN_REQUEST") {
          providerReads += 1;
          return providerReads === 1
            ? { ok: false, error: "provider_unavailable" }
            : nativeCredentialResponse();
        }
        if (message.type === "TRACE_IOS_SAVE_PREPARE") return { ok: true,
          context: { attemptID: "onboarding-attempt", operationID: "reading-operation", initiatedAt: 100 } };
        return { ok: true };
      },
    },
    tabs: {
      async query() {
        assert.fail("iOS credentials must not come from a browser tab");
      },
      async sendMessage() {
        assert.fail("iOS credentials must not come from a browser tab");
      },
    },
    storageArea: new PromiseStorageArea(),
    storageMode: "promise",
    fetch: async (url, options) => {
      const authorization = options.headers.Authorization;
      if (url.endsWith("/api/extension/account")) {
        return new Response(JSON.stringify({
          account_id: authorization === "Bearer old-account-token"
            ? "account-a"
            : "account-b",
        }), { status: 200 });
      }
      if (url.endsWith("/api/extension/library-overlay")) {
        return new Response(JSON.stringify({
          success: true,
          data: {
            entries: {},
            workPreferences: {},
            syncVersion: "2026-07-20T12:00:00.000Z",
          },
        }), { status: 200 });
      }
      if (url.endsWith("/api/extension/ao3-saved-filters/sync")) {
        return new Response("", { status: 503 });
      }
      writes.push({ authorization, body: JSON.parse(options.body) });
      return new Response(JSON.stringify({
        success: true,
        data: {
          entry_id: "00000000-0000-4000-8000-000000000123",
          type: "updated",
          work_key: "ffn:99200022",
          entry: {
            status: "READING",
            readerStatus: "READING",
            canonicalReaderStatus: "READING",
            entryId: "00000000-0000-4000-8000-000000000123",
            chapters: { current: 2, total: 12 },
          },
          syncVersion: "2026-07-20T12:00:01.000Z",
        },
      }), { status: 200 });
    },
    apiBase: "https://api.tracefiction.com",
    webOrigin: "https://www.tracefiction.com",
    randomId: (() => {
      let id = 0;
      return () => `id-${++id}`;
    })(),
  });
  await controller.start();

  const response = await controller.handle({
    ...storyCommandMessage,
    type: "TRACE_AUTO_TRACK",
    handoffId: "must-not-clear",
    payload: {
      ...storyCommandMessage.payload,
      item: {
        ...storyCommandMessage.payload.item,
        chn: 2,
      },
    },
  }, archiveSender);

  assert.equal(response.ok, true);
  assert.equal(response.command.kind, "confirmed");
  assert.equal(response.command.intent, "record_progress");
  assert.equal(response.command.receipt, "published");
  assert.equal(response.command.handoff, "not_present");
  assert.equal(response.state.entry.chapters.current, 2);
  assert.deepEqual(writes.map(({ authorization }) => authorization), [
    "Bearer current-app-token",
  ]);
  assert.deepEqual(nativeMessages.filter(({ type }) => !type.startsWith("TRACE_IOS_TRACKING_PREFERENCE")).map(({ type }) => type), [
    "TRACE_IOS_AUTH_TOKEN_REQUEST",
    "TRACE_IOS_AUTH_TOKEN_REQUEST",
    "TRACE_IOS_SAVE_PREPARE",
    "TRACE_IOS_SAVE_CONFIRMED",
  ]);
  assert.equal(nativeMessages.findLast(({ type }) => type === "TRACE_IOS_SAVE_CONFIRMED").accountID, "account-b");
  assert.equal(nativeMessages.findLast(({ type }) => type === "TRACE_IOS_SAVE_CONFIRMED").entryID, "00000000-0000-4000-8000-000000000123");
  assert.equal(
    (await privateDatabase.get(PRIVATE_RECORD_KEYS.accountData)).scope.accountId,
    "account-b",
  );
});

test("page binding names no account and follows its connection", () => {
  const first = pageAccountBinding({ accountId: "account-a", epoch: 1 });
  assert.match(first, /^[0-9a-z]{1,12}\.[0-9a-z]{1,8}$/);
  assert.equal(first.includes("account"), false);
  assert.equal(pageAccountBinding({ accountId: "account-a", epoch: 1 }), first, "the same session after a restart");
  assert.notEqual(pageAccountBinding({ accountId: "account-b", epoch: 1 }), first);
  assert.notEqual(pageAccountBinding({ accountId: "account-a", epoch: 2 }), first);
  assert.equal(pageAccountBinding(null), null);
});

test("iOS account change under open pages refuses the old finish", async () => {
  const databaseFactory = new IDBFactory();
  const privateDatabase = await seedPrivateSession(databaseFactory, {
    version: 1,
    epoch: 1,
    desired: "connected",
    accountId: "account-a",
    credentialRef: "credential-a",
  }, {
    version: 1,
    entries: { "credential-a": "first-reader-token" },
  });
  const storageArea = new PromiseStorageArea();
  const finishRequests = [];
  let saved = false;
  const secondReaderEntry = {
    status: "READING",
    readerStatus: "READING",
    canonicalReaderStatus: "READING",
    entryId: "00000000-0000-4000-8000-0000000b0002",
    chapters: { current: 12, total: 12 },
  };
  const controller = installTestRuntime({
    mode: "kernel",
    databaseFactory,
    privateDatabase,
    runtime: {
      onMessage: { addListener() {} },
      async getPlatformInfo() {
        return { os: "ios" };
      },
      async sendNativeMessage(message) {
        if (message.type === "TRACE_IOS_AUTH_TOKEN_REQUEST") return nativeCredentialResponse("second-reader-token");
        if (message.type === "TRACE_IOS_SAVE_PREPARE") return { ok: true,
          context: { attemptID: "attempt", operationID: "operation", initiatedAt: 100 } };
        return { ok: true };
      },
    },
    tabs: {
      async query() { return []; },
      async sendMessage() { return null; },
    },
    storageArea,
    storageMode: "promise",
    fetch: async (url, options) => {
      const authorization = options.headers.Authorization;
      if (url.endsWith("/api/extension/account")) {
        return new Response(JSON.stringify({
          account_id: authorization === "Bearer first-reader-token" ? "account-a" : "account-b",
        }), { status: 200 });
      }
      if (url.endsWith("/api/extension/library-overlay")) {
        return new Response(JSON.stringify({
          success: true,
          data: { entries: saved ? { "ffn:99200022": secondReaderEntry } : {}, workPreferences: {},
            syncVersion: "2026-10-09T12:00:00.000Z" },
        }), { status: 200 });
      }
      if (url.endsWith("/api/extension/finish-qualification")) {
        finishRequests.push({ authorization, body: JSON.parse(options.body) });
        return new Response("", { status: 404 });
      }
      saved = true;
      return new Response(JSON.stringify({
        success: true,
        data: {
          entry_id: secondReaderEntry.entryId,
          type: "created",
          work_key: "ffn:99200022",
          entry: secondReaderEntry,
          syncVersion: "2026-10-09T12:00:01.000Z",
        },
      }), { status: 200 });
    },
    apiBase: "https://api.tracefiction.com",
    webOrigin: "https://www.tracefiction.com",
    randomId: (() => {
      let id = 0;
      return () => `id-${++id}`;
    })(),
  });
  await controller.start();

  const before = await controller.handle(
    { type: "TRACE_WORK_STATE_GET", workKey: "ffn:99200022" },
    archiveSender,
  );
  assert.equal(before.binding, pageAccountBinding({ accountId: "account-a", epoch: 1 }));
  assert.equal(JSON.stringify(before).includes("account-a"), false);
  const revisionBefore = storageArea.values[ACCOUNT_PROJECTION_REVISION_KEY];

  const save = await controller.handle({
    ...storyCommandMessage,
    type: "TRACE_AUTO_TRACK",
    payload: {
      ...storyCommandMessage.payload,
      item: { ...storyCommandMessage.payload.item, chn: 12 },
    },
  }, archiveSender);
  assert.equal(save.ok, true);
  assert.equal(typeof save.binding, "string");
  assert.notEqual(save.binding, before.binding, "the reply names the new account session");
  assert.notEqual(storageArea.values[ACCOUNT_PROJECTION_REVISION_KEY], revisionBefore,
    "open pages are told to read the account again");
  const after = await controller.handle(
    { type: "TRACE_ACCOUNT_PROJECTION_GET", workKeys: ["ffn:99200022"] },
    archiveSender,
  );
  assert.equal(after.binding, save.binding);
  assert.equal(after.projection.entries["ffn:99200022"].entryId, secondReaderEntry.entryId);

  const finish = {
    type: "TRACE_FINISH_QUALIFICATION_SIGNAL",
    payload: {
      entryId: secondReaderEntry.entryId,
      workKey: "ffn:99200022",
      source: "ffn",
      chapter: 12,
      total: 12,
      state: "resolved",
      workStatus: "complete",
      resolutionSource: "source",
    },
  };
  for (const binding of [before.binding, "not a binding", 7, null]) {
    const refused = await controller.handle({ ...finish, binding }, archiveSender);
    assert.equal(refused.ok, false);
    assert.equal(refused.error, "stale");
    assert.deepEqual(refused.command, { kind: "failed", reason: "stale" });
    assert.equal(refused.binding, save.binding, "the refusal tells the page which session is current");
  }
  assert.deepEqual(finishRequests, [], "nothing is sent for another account session's reading");

  const { workStatus: _status, resolutionSource: _source, ...openPayload } = finish.payload;
  const open = { type: finish.type, payload: { ...openPayload, state: "open" } };
  assert.equal((await controller.handle({ ...open, binding: before.binding }, archiveSender)).error, "stale");
  assert.deepEqual(finishRequests, []);
  await controller.handle({ ...open, binding: save.binding }, archiveSender);
  assert.equal(finishRequests.length, 1);
  assert.equal(finishRequests[0].body.entryId, secondReaderEntry.entryId);
  await controller.handle(open, archiveSender);
  assert.equal(finishRequests.length, 2);
  assert.equal(finishRequests.every(({ authorization }) => authorization === "Bearer second-reader-token"), true);

  const popup = await controller.handle({ type: "TRACE_SESSION_GET_SNAPSHOT" }, popupSender);
  assert.equal(Object.hasOwn(popup, "binding"), false);
});

test("iOS metadata contribution adopts the app account", async () => {
  const databaseFactory = new IDBFactory();
  const privateDatabase = await seedPrivateSession(databaseFactory, {
    version: 1,
    epoch: 1,
    desired: "connected",
    accountId: "account-a",
    credentialRef: "credential-a",
  }, {
    version: 1,
    entries: { "credential-a": "old-account-token" },
  });
  const nativeMessages = [];
  const metadataWrites = [];
  const tabMessages = [];
  const controller = installTestRuntime({
    mode: "kernel",
    databaseFactory,
    privateDatabase,
    runtime: {
      onMessage: { addListener() {} },
      async getPlatformInfo() {
        return { os: "ios" };
      },
      async sendNativeMessage(message) {
        nativeMessages.push(message);
        return message.type === "TRACE_IOS_AUTH_TOKEN_REQUEST"
          ? nativeCredentialResponse()
          : { ok: true };
      },
    },
    tabs: {
      async query() {
        return [{ id: 91, url: "https://www.tracefiction.com/library" }];
      },
      async sendMessage(tabId, message) {
        tabMessages.push({ tabId, message });
        return { ok: true };
      },
    },
    storageArea: new PromiseStorageArea(),
    storageMode: "promise",
    fetch: async (url, options) => {
      const authorization = options.headers.Authorization;
      if (url.endsWith("/api/extension/account")) {
        return new Response(JSON.stringify({
          account_id: authorization === "Bearer old-account-token"
            ? "account-a"
            : "account-b",
        }), { status: 200 });
      }
      if (url.endsWith("/api/extension/metadata")) {
        metadataWrites.push({
          authorization,
          body: JSON.parse(options.body),
        });
        return new Response(JSON.stringify({
          success: true,
          data: { story_id: 99200022 },
        }), { status: 200 });
      }
      return new Response("", { status: 404 });
    },
    apiBase: "https://api.tracefiction.com",
    webOrigin: "https://www.tracefiction.com",
    randomId: (() => {
      let id = 0;
      return () => `metadata-id-${++id}`;
    })(),
  });
  await controller.start();
  assert.equal(controller.snapshot().accountId, "account-a");

  const response = await controller.handle({
    type: "TRACE_METADATA_BROADCAST",
    payload: {
      s: "ffn",
      at: "2026-07-20T12:00:00.000Z",
      item: {
        src: "ffn",
        ctx: "story",
        u: "https://www.fanfiction.net/s/99200022/1/The-Adventure-of-the-Repeated-Tuesday",
        t: "The Adventure of the Repeated Tuesday",
      },
    },
  }, archiveSender);

  assert.equal(response.ok, true);
  assert.deepEqual(response.command, {
    kind: "accepted",
    updated: true,
    projection: "invalidated",
    notification: "published",
  });
  assert.equal(controller.snapshot().accountId, "account-b");
  assert.deepEqual(metadataWrites.map(({ authorization }) => authorization), [
    "Bearer current-app-token",
  ]);
  assert.equal(metadataWrites[0].body.item.u, storyCommandMessage.payload.item.u);
  assert.deepEqual(nativeMessages.filter(({ type }) => !type.startsWith("TRACE_IOS_TRACKING_PREFERENCE")).map(({ type }) => type), [
    "TRACE_IOS_AUTH_TOKEN_REQUEST",
  ]);
  assert.deepEqual(
    tabMessages
      .filter(({ message }) => message.type === "TRACE_LIBRARY_INVALIDATED")
      .map(({ tabId, message }) => ({
        tabId,
        type: message.type,
        reason: message.reason,
      })),
    [{
      tabId: 91,
      type: "TRACE_LIBRARY_INVALIDATED",
      reason: "metadata",
    }],
  );
  await waitUntil(
    () => tabMessages.some(
      ({ message }) =>
        message.type === "TRACE_EXTENSION_STATUS_PUSH" &&
        message.state.lastArchiveActionKind === "metadata",
    ),
    "the settled readiness status was not sent",
  );
  const statusMessages = tabMessages.filter(
    ({ message }) => message.type === "TRACE_EXTENSION_STATUS_PUSH",
  );
  const settledStatus = statusMessages.at(-1).message.state;
  assert.equal(settledStatus.installed, true);
  assert.equal(settledStatus.connected, true);
  assert.equal(settledStatus.authState, "connected");
  assert.equal(settledStatus.firstSaveSeen, false);
  assert.equal(settledStatus.lastArchiveHostKind, "ffn");
  assert.equal(settledStatus.lastArchiveActionKind, "metadata");
});

test("concurrent iOS page writes all use the same account", async () => {
  const databaseFactory = new IDBFactory();
  const privateDatabase = await seedPrivateSession(databaseFactory, {
    version: 1,
    epoch: 1,
    desired: "connected",
    accountId: "account-a",
    credentialRef: "credential-a",
  }, {
    version: 1,
    entries: { "credential-a": "current-app-token" },
  });
  await privateDatabase.put(PRIVATE_RECORD_KEYS.accountData, {
    version: 1,
    scope: { accountId: "account-a", epoch: 1 },
    summary: {
      pro: false,
      libraryCount: 1,
      firstStoryCompleted: true,
    },
    overlay: {
      entries: {},
      workPreferences: {},
      syncVersion: "2026-07-20T12:00:00.000Z",
    },
  });

  const provider = deferred();
  const nativeMessages = [];
  const controller = installTestRuntime({
    mode: "kernel",
    databaseFactory,
    privateDatabase,
    runtime: {
      onMessage: { addListener() {} },
      async getPlatformInfo() {
        return { os: "ios" };
      },
      async sendNativeMessage(message) {
        nativeMessages.push(message);
        return message.type === "TRACE_IOS_AUTH_TOKEN_REQUEST"
          ? provider.promise
          : { ok: true };
      },
    },
    tabs: {
      async query() {
        return [];
      },
      async sendMessage() {
        return { ok: true };
      },
    },
    storageArea: new PromiseStorageArea(),
    storageMode: "promise",
    fetch: async (url) => {
      if (url.endsWith("/api/extension/account")) {
        return new Response(JSON.stringify({ account_id: "account-a" }), { status: 200 });
      }
      if (url.endsWith("/api/extension/metadata")) {
        return new Response(JSON.stringify({
          success: true,
          data: { story_id: 99200022 },
        }), { status: 200 });
      }
      if (url.endsWith("/api/extension/library-overlay")) {
        return new Response(JSON.stringify({
          success: true,
          data: {
            entries: {},
            workPreferences: {},
            syncVersion: "2026-07-20T12:00:00.000Z",
          },
        }), { status: 200 });
      }
      return new Response(JSON.stringify({
        success: true,
        data: {
          entry_id: "00000000-0000-4000-8000-000000000123",
          type: "updated",
          work_key: "ffn:99200022",
          entry: {
            status: "READING",
            readerStatus: "READING",
            canonicalReaderStatus: "READING",
            entryId: "00000000-0000-4000-8000-000000000123",
            chapters: { current: 2, total: 12 },
          },
          syncVersion: "2026-07-20T12:00:01.000Z",
        },
      }), { status: 200 });
    },
    apiBase: "https://api.tracefiction.com",
    webOrigin: "https://www.tracefiction.com",
    randomId: () => "same-account-id",
  });
  await controller.start();

  const metadata = controller.handle({
    type: "TRACE_METADATA_BROADCAST",
    payload: {
      s: "ffn",
      at: "2026-07-20T12:00:00.000Z",
      item: {
        src: "ffn",
        ctx: "story",
        u: storyCommandMessage.payload.item.u,
        t: "The Adventure of the Repeated Tuesday",
      },
    },
  }, archiveSender);
  const autoTrack = controller.handle({
    ...storyCommandMessage,
    type: "TRACE_AUTO_TRACK",
    payload: {
      ...storyCommandMessage.payload,
      item: {
        ...storyCommandMessage.payload.item,
        chn: 2,
      },
    },
  }, archiveSender);

  await waitUntil(
    () => nativeMessages.length === 1,
    "expected one coalesced native credential acquisition",
  );
  provider.resolve(nativeCredentialResponse());

  const [metadataResponse, autoTrackResponse] = await Promise.all([metadata, autoTrack]);
  assert.equal(metadataResponse.ok, true);
  assert.equal(autoTrackResponse.ok, true);
  assert.deepEqual(nativeMessages.filter(({ type }) => !type.startsWith("TRACE_IOS_TRACKING_PREFERENCE")).map(({ type }) => type), [
    "TRACE_IOS_AUTH_TOKEN_REQUEST",
    "TRACE_IOS_SAVE_PREPARE",
  ]);
  assert.equal(controller.snapshot().accountId, "account-a");
  const accountData = await privateDatabase.get(PRIVATE_RECORD_KEYS.accountData);
  assert.deepEqual(accountData.scope, { accountId: "account-a", epoch: 1 });
  assert.equal(accountData.summary.libraryCount, 1);
  assert.equal(accountData.overlay.entries["ffn:99200022"].chapters.current, 2);
});

test("iOS archive library read uses the app account after access", async () => {
  const databaseFactory = new IDBFactory();
  const privateDatabase = new BrowserPrivateRecordDatabase(databaseFactory);
  const nativeMessages = [];
  const authorizations = [];
  const controller = installTestRuntime({
    mode: "kernel",
    databaseFactory,
    privateDatabase,
    runtime: {
      onMessage: { addListener() {} },
      async getPlatformInfo() {
        return { os: "ios" };
      },
      async sendNativeMessage(message) {
        nativeMessages.push(message);
        return message.type === "TRACE_IOS_AUTH_TOKEN_REQUEST"
          ? nativeCredentialResponse()
          : { ok: true };
      },
    },
    tabs: {
      async query() {
        assert.fail("iOS credentials must not come from a browser tab");
      },
      async sendMessage() {
        assert.fail("iOS credentials must not come from a browser tab");
      },
    },
    storageArea: new PromiseStorageArea(),
    storageMode: "promise",
    fetch: async (url, options) => {
      authorizations.push(options.headers.Authorization);
      if (url.endsWith("/api/extension/account")) {
        return new Response(JSON.stringify({
          account_id: "account-a",
          pro: false,
          library_count: 1,
        }), { status: 200 });
      }
      if (url.endsWith("/api/extension/library-overlay")) {
        return new Response(JSON.stringify({
          success: true,
          data: {
            entries: {
              "ao3:99800123": {
                status: "READING",
                chapters: { current: 2, total: 15 },
              },
            },
            workPreferences: {},
            syncVersion: "2026-07-20T20:45:00.000Z",
          },
        }), { status: 200 });
      }
      return new Response("", { status: 404 });
    },
    apiBase: "https://api.tracefiction.com",
    webOrigin: "https://www.tracefiction.com",
    randomId: () => "delayed-permission-id",
  });
  await controller.start();
  assert.equal(controller.snapshot().state, "signed_out");

  const response = await controller.handle({
    type: "TRACE_ACCOUNT_PROJECTION_GET",
    workKeys: ["ao3:99800123"],
  }, {
    frameId: 0,
    tab: { url: "https://archiveofourown.org/works" },
  });

  assert.equal(response.snapshot.state, "connected");
  assert.equal(response.projection.entries["ao3:99800123"].chapters.current, 2);
  assert.deepEqual(nativeMessages.filter(({ type }) => !type.startsWith("TRACE_IOS_TRACKING_PREFERENCE")).map(({ type }) => type), [
    "TRACE_IOS_AUTH_TOKEN_REQUEST",
  ]);
  assert.ok(authorizations.length >= 2);
  assert.ok(authorizations.every((value) => value === "Bearer current-app-token"));
  const envelope = await privateDatabase.get(PRIVATE_RECORD_KEYS.sessionEnvelope);
  const accountData = await privateDatabase.get(PRIVATE_RECORD_KEYS.accountData);
  assert.equal(envelope.accountId, "account-a");
  assert.equal(envelope.desired, "connected");
  assert.equal(accountData.scope.accountId, "account-a");
});

function iosPopupSnapshotController(nativeReplies) {
  const nativeMessages = [];
  const controller = installTestRuntime({
    mode: "kernel",
    databaseFactory: new IDBFactory(),
    runtime: {
      onMessage: { addListener() {} },
      async getPlatformInfo() {
        return { os: "ios" };
      },
      async sendNativeMessage(message) {
        nativeMessages.push(message);
        if (message.type !== "TRACE_IOS_AUTH_TOKEN_REQUEST") return { ok: true };
        return nativeReplies.length > 0 ? nativeReplies.shift() : { ok: false, error: "missing_token" };
      },
    },
    tabs: {
      async query() {
        assert.fail("iOS credentials must not come from a browser tab");
      },
      async sendMessage() {
        assert.fail("iOS credentials must not come from a browser tab");
      },
    },
    storageArea: new PromiseStorageArea(),
    storageMode: "promise",
    fetch: async (url) => {
      if (url.endsWith("/api/extension/account")) {
        return new Response(JSON.stringify({ account_id: "account-a", pro: false, library_count: 1 }), { status: 200 });
      }
      if (url.endsWith("/api/extension/library-overlay")) {
        return new Response(JSON.stringify({
          success: true,
          data: { entries: {}, workPreferences: {}, syncVersion: "2026-10-09T10:00:00.000Z" },
        }), { status: 200 });
      }
      return new Response("", { status: 404 });
    },
    apiBase: "https://api.tracefiction.com",
    webOrigin: "https://www.tracefiction.com",
    randomId: () => "popup-snapshot-id",
  });
  const authRequests = () => nativeMessages.filter(({ type }) => type === "TRACE_IOS_AUTH_TOKEN_REQUEST").length;
  return { controller, authRequests };
}

test("iOS popup snapshot adopts the app account before signed out", async () => {
  const { controller, authRequests } = iosPopupSnapshotController([nativeCredentialResponse()]);
  await controller.start();
  assert.equal(controller.snapshot().state, "signed_out");

  const response = await controller.handle({ type: "TRACE_SESSION_GET_SNAPSHOT" }, popupSender);

  assert.equal(response.snapshot.state, "connected");
  assert.equal(authRequests(), 1);
  const again = await controller.handle({ type: "TRACE_SESSION_GET_SNAPSHOT" }, popupSender);
  assert.equal(again.snapshot.state, "connected");
  assert.equal(authRequests(), 1, "a connected popup does not read the app again");
});

test("iOS popup is signed out only when the app has no account", async () => {
  const { controller } = iosPopupSnapshotController([{ ok: false, error: "missing_token" }]);
  await controller.start();
  const response = await controller.handle({ type: "TRACE_SESSION_GET_SNAPSHOT" }, popupSender);
  assert.equal(response.snapshot.state, "signed_out");
  assert.equal(response.snapshot.reason, "credential_absent", "the app answered that it holds no account");
});

test("iOS popup shows an unreadable app account as unavailable", async () => {
  const { controller } = iosPopupSnapshotController([
    { ok: false, error: "provider_unavailable" },
    { ok: false, error: "provider_unavailable" },
  ]);
  await controller.start();
  const response = await controller.handle({ type: "TRACE_SESSION_GET_SNAPSHOT" }, popupSender);
  assert.equal(response.action?.kind, "unavailable");
  assert.equal(response.snapshot.state, "signed_out");
  assert.equal(response.snapshot.reason, "provider_unavailable");
});

test("iOS popup does not treat a silent app as no account", async () => {
  const { controller } = iosPopupSnapshotController([undefined, undefined]);
  await controller.start();
  const response = await controller.handle({ type: "TRACE_SESSION_GET_SNAPSHOT" }, popupSender);
  assert.equal(response.snapshot.state, "signed_out");
  assert.equal(response.snapshot.reason, "provider_unavailable");
});

test("popup state reply never reads the app's account", async () => {
  const { controller, authRequests } = iosPopupSnapshotController([nativeCredentialResponse()]);
  await controller.start();
  const state = await controller.handle({ type: "TRACE_POPUP_GET_STATE" }, popupSender);
  assert.equal(state.authState.state, "signed_out");
  assert.equal(state.authState.reason, "none", "not yet asked, which is not an answer");
  assert.equal(authRequests(), 0);

  const snapshot = await controller.handle({ type: "TRACE_SESSION_GET_SNAPSHOT" }, popupSender);
  assert.equal(snapshot.snapshot.state, "connected");
  assert.equal(authRequests(), 1);
});

test("a Trace page snapshot never reads the app's account", async () => {
  const { controller, authRequests } = iosPopupSnapshotController([nativeCredentialResponse()]);
  await controller.start();
  const response = await controller.handle({ type: "TRACE_SESSION_GET_SNAPSHOT" }, traceWebSender);
  assert.equal(response.snapshot.state, "signed_out");
  assert.equal(authRequests(), 0);
});

test("library reads return only the current account's records", async () => {
  const databaseFactory = new IDBFactory();
  const privateDatabase = await seedPrivateSession(databaseFactory, {
    version: 1,
    epoch: 1,
    desired: "connected",
    accountId: "account-a",
    credentialRef: "credential-a",
  }, {
    version: 1,
    entries: { "credential-a": "current-token" },
  });
  const controller = installTestRuntime({
    mode: "kernel",
    databaseFactory,
    privateDatabase,
    runtime: { onMessage: { addListener() {} } },
    tabs: { async query() { return []; }, async sendMessage() { return null; } },
    storageArea: new PromiseStorageArea(),
    storageMode: "promise",
    fetch: async (url) => {
      if (url.endsWith("/api/extension/account")) {
        return new Response(JSON.stringify({
          account_id: "account-a",
          pro: false,
          library_count: 2,
        }), { status: 200 });
      }
      return new Response(JSON.stringify({
        success: true,
        data: {
          entries: {
            "ffn:99200022": {
              status: "READING",
              chapters: { current: 2, total: 12 },
            },
            "ffn:99800999": { status: "PLANNING" },
            "ao3:99800123": { status: "READING" },
          },
          workPreferences: {
            "ffn:99200022": { browsePreference: { hidden: false } },
            "ffn:99800999": { browsePreference: { hidden: true } },
          },
          syncVersion: "2026-07-20T12:00:00.000Z",
        },
      }), { status: 200 });
    },
    apiBase: "https://api.tracefiction.com",
    webOrigin: "https://www.tracefiction.com",
    randomId: () => "id",
  });
  await controller.start();

  const projection = await controller.handle({
    type: "TRACE_ACCOUNT_PROJECTION_GET",
    workKeys: ["ffn:99200022"],
  }, {
    frameId: 0,
    tab: { url: "https://www.fanfiction.net/book/" },
  });
  assert.deepEqual(Object.keys(projection.projection.entries), ["ffn:99200022"]);
  assert.deepEqual(Object.keys(projection.projection.workPreferences), ["ffn:99200022"]);
  assert.equal(JSON.stringify(projection).includes("account-a"), false);
  assert.equal(JSON.stringify(projection).includes("current-token"), false);

  const workState = await controller.handle({
    type: "TRACE_WORK_STATE_GET",
    workKey: "ffn:99200022",
  }, archiveSender);
  assert.equal(workState.state.status, "saved");
  assert.equal(workState.state.entry.chapters.current, 2);
  assert.equal(await controller.handle({
    type: "TRACE_ACCOUNT_PROJECTION_GET",
    workKeys: ["ao3:99800123"],
  }, {
    frameId: 0,
    tab: { url: "https://www.fanfiction.net/book/" },
  }), null);
  assert.equal(await controller.handle({
    type: "TRACE_ACCOUNT_PROJECTION_GET",
    workKeys: ["ffn:99200022"],
  }, {
    frameId: 0,
    tab: { url: "https://www.fanfiction.net/login.php" },
  }), null);
});

test("Private Browsing tabs never save or move progress on their own", async () => {
  const databaseFactory = new IDBFactory();
  const privateDatabase = await seedPrivateSession(databaseFactory, {
    version: 1,
    epoch: 1,
    desired: "connected",
    accountId: "account-a",
    credentialRef: "credential-a",
  }, {
    version: 1,
    entries: { "credential-a": "current-token" },
  });
  const trackRequests = [];
  const controller = installTestRuntime({
    mode: "kernel",
    databaseFactory,
    privateDatabase,
    runtime: { id: "trace-extension", onMessage: { addListener() {} } },
    tabs: { async query() { return []; }, async sendMessage() { return null; } },
    storageArea: new PromiseStorageArea(),
    storageMode: "promise",
    fetch: async (url, options = {}) => {
      if (url.endsWith("/api/extension/account")) {
        return new Response(JSON.stringify({
          account_id: "account-a",
          pro: false,
          library_count: 1,
          first_story_completed_at: "2026-07-19T12:00:00.000Z",
        }), { status: 200 });
      }
      if (url.endsWith("/api/extension/library-overlay")) {
        return new Response(JSON.stringify({
          success: true,
          data: { entries: {}, workPreferences: {}, syncVersion: "2026-07-20T12:00:00.000Z" },
        }), { status: 200 });
      }
      if (url.endsWith("/api/extension/track")) {
        trackRequests.push(JSON.parse(options.body));
        return new Response(JSON.stringify({
          success: true,
          data: {
            entry_id: "00000000-0000-4000-8000-000000000321",
            type: "created",
            work_key: "ffn:99200022",
            entry: {
              status: "PLANNING",
              readerStatus: "PLANNING",
              canonicalReaderStatus: "PLANNING",
              entryId: "00000000-0000-4000-8000-000000000321",
              chapters: { current: 1, total: 12 },
            },
            syncVersion: "2026-07-20T12:00:01.000Z",
          },
        }), { status: 200 });
      }
      return new Response("", { status: 404 });
    },
    apiBase: "https://api.tracefiction.com",
    webOrigin: "https://www.tracefiction.com",
    randomId: () => "id",
  });
  await controller.start();
  const privateSender = { tab: { ...archiveSender.tab, incognito: true } };

  const automatic = await controller.handle({ ...storyCommandMessage, type: "TRACE_AUTO_TRACK" }, privateSender);
  assert.equal(automatic.ok, true);
  assert.equal(automatic.error, "private_browsing");
  assert.equal(automatic.command, undefined);
  assert.equal(trackRequests.length, 0, "nothing reaches Trace");

  const tapped = await controller.handle({ ...storyCommandMessage, type: "TRACE_QUICK_ADD" }, privateSender);
  assert.notEqual(tapped.error, "private_browsing");
  assert.equal(trackRequests.length, 1, "a tap on + Add to Trace still goes to Trace");

  const ordinary = await controller.handle({ ...storyCommandMessage, type: "TRACE_AUTO_TRACK" }, archiveSender);
  assert.notEqual(ordinary.error, "private_browsing");
  assert.equal(trackRequests.length, 2, "other tabs keep saving on their own");
});

test("capacity failures keep recovery state and existing progress", async () => {
  const databaseFactory = new IDBFactory();
  const privateDatabase = await seedPrivateSession(databaseFactory, {
    version: 1,
    epoch: 1,
    desired: "connected",
    accountId: "account-a",
    credentialRef: "credential-a",
  }, {
    version: 1,
    entries: { "credential-a": "current-token" },
  });
  let trackRequests = 0;
  const capacityEvents = [];
  const controller = installTestRuntime({
    mode: "kernel",
    databaseFactory,
    privateDatabase,
    runtime: { id: "trace-extension", onMessage: { addListener() {} } },
    tabs: { async query() { return []; }, async sendMessage() { return null; } },
    storageArea: new PromiseStorageArea(),
    storageMode: "promise",
    fetch: async (url, options = {}) => {
      if (url.endsWith("/api/extension/account")) {
        return new Response(JSON.stringify({
          account_id: "account-a",
          pro: false,
          library_count: 100,
          first_story_completed_at: "2026-07-19T12:00:00.000Z",
        }), { status: 200 });
      }
      if (url.endsWith("/api/extension/library-overlay")) {
        return new Response(JSON.stringify({
          success: true,
          data: {
            entries: {
              "ffn:99800999": {
                status: "READING",
                readerStatus: "READING",
                canonicalReaderStatus: "READING",
                entryId: "00000000-0000-4000-8000-000000000999",
                chapters: { current: 1, total: 5 },
              },
            },
            workPreferences: {},
            syncVersion: "2026-07-20T12:00:00.000Z",
          },
        }), { status: 200 });
      }
      if (url.endsWith("/api/extension/track")) {
        trackRequests += 1;
        const item = JSON.parse(options.body).item;
        if (item.u.includes("/99200022/")) {
          return new Response("", { status: 402 });
        }
        return new Response(JSON.stringify({
          success: true,
          data: {
            entry_id: "00000000-0000-4000-8000-000000000999",
            type: "updated",
            work_key: "ffn:99800999",
            entry: {
              status: "READING",
              readerStatus: "READING",
              canonicalReaderStatus: "READING",
              entryId: "00000000-0000-4000-8000-000000000999",
              chapters: { current: 2, total: 5 },
            },
            syncVersion: "2026-07-20T12:00:01.000Z",
          },
        }), { status: 200 });
      }
      if (url.endsWith("/api/extension/capacity-events")) {
        capacityEvents.push(JSON.parse(options.body));
        return new Response(JSON.stringify({ accepted: true }), { status: 200 });
      }
      return new Response("", { status: 404 });
    },
    apiBase: "https://api.tracefiction.com",
    webOrigin: "https://www.tracefiction.com",
    randomId: () => "id",
  });
  await controller.start();

  const blocked = await controller.handle({
    ...storyCommandMessage,
    type: "TRACE_AUTO_TRACK",
  }, archiveSender);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, "free_limit_reached");
  assert.deepEqual(blocked.capacity, { blocked: true, prompt: true });
  assert.equal(trackRequests, 1);

  const repeated = await controller.handle({
    ...storyCommandMessage,
    type: "TRACE_AUTO_TRACK",
  }, archiveSender);
  assert.equal(repeated.error, "free_limit_reached");
  assert.equal(trackRequests, 1);

  const existingSender = {
    tab: { url: "https://www.fanfiction.net/s/99800999/2/Existing" },
  };
  const existingProgress = await controller.handle({
    ...storyCommandMessage,
    type: "TRACE_AUTO_TRACK",
    workKey: "ffn:99800999",
    payload: {
      ...storyCommandMessage.payload,
      item: {
        ...storyCommandMessage.payload.item,
        u: "https://www.fanfiction.net/s/99800999/2/Existing",
        chn: 2,
        cht: 5,
      },
    },
  }, existingSender);
  assert.equal(existingProgress.ok, true);
  assert.equal(existingProgress.state.entry.chapters.current, 2);
  assert.equal(trackRequests, 2);

  const acknowledged = await controller.handle({
    type: "TRACE_CAPACITY_RECOVERY_ACKNOWLEDGE",
    action: "dismissed",
    surface: "story",
  }, archiveSender);
  assert.equal(acknowledged.ok, true);
  assert.deepEqual(acknowledged.capacity, { blocked: true, prompt: false });
  assert.deepEqual(capacityEvents, [{
    event: "prompt_dismissed",
    surface: "story",
  }]);

  const popup = await controller.handle(
    { type: "TRACE_POPUP_GET_STATE" },
    { ...popupSender, id: "trace-extension" },
  );
  assert.deepEqual(popup.capacity, { blocked: true, prompt: false });
  assert.equal(JSON.stringify(popup).includes("account-a"), false);
  assert.equal(await controller.handle({
    type: "TRACE_CAPACITY_RECOVERY_ACKNOWLEDGE",
    action: "dismissed",
    surface: "story",
  }, {
    frameId: 0,
    tab: { url: "https://www.fanfiction.net/login.php" },
  }), null);
});

test("popup state is a sanitised summary plus preferences", async () => {
  const databaseFactory = new IDBFactory();
  const privateDatabase = await seedPrivateSession(databaseFactory, {
    version: 1,
    epoch: 1,
    desired: "connected",
    accountId: "account-a",
    credentialRef: "credential-a",
  }, {
    version: 1,
    entries: { "credential-a": "current-token" },
  });
  const controller = installTestRuntime({
    mode: "kernel",
    databaseFactory,
    privateDatabase,
    runtime: { id: "trace-extension", onMessage: { addListener() {} } },
    tabs: {
      async query() {
        return [{ url: "https://www.fanfiction.net/s/99200022/1/Story" }];
      },
      async sendMessage() { return null; },
    },
    storageArea: new PromiseStorageArea({
      prefAutoTrackEnabled: false,
      prefLibraryInlayEnabled: true,
      prefAo3SavedFiltersEnabled: false,
      prefMetadataImproveEnabled: true,
    }),
    storageMode: "promise",
    fetch: async (url) => {
      if (url.endsWith("/api/extension/account")) {
        return new Response(JSON.stringify({
          account_id: "account-a",
          pro: true,
          library_count: 8,
          first_story_completed_at: "2026-07-19T12:00:00.000Z",
          cap: { limit: 50, remaining: null, over: false },
        }), { status: 200 });
      }
      return new Response(JSON.stringify({
        success: true,
        data: {
          entries: {},
          workPreferences: {},
          syncVersion: "2026-07-20T12:00:00.000Z",
        },
      }), { status: 200 });
    },
    apiBase: "https://api.tracefiction.com",
    webOrigin: "https://www.tracefiction.com",
    randomId: () => "id",
  });
  await controller.start();

  const popup = await controller.handle(
    { type: "TRACE_POPUP_GET_STATE" },
    {
      id: "trace-extension",
      url: "moz-extension://trace-extension/popup.html",
    },
  );
  assert.equal(popup.authState.state, "connected");
  assert.equal(popup.pro, true);
  assert.equal(popup.capacity, null);
  assert.equal(popup.libraryCount, 8);
  assert.equal(popup.libraryLimit, 50);
  assert.equal(popup.firstSaveSeen, true);
  assert.equal(popup.autoTrackEnabled, false);
  assert.equal(popup.ao3SavedFiltersEnabled, false);
  assert.equal(popup.hideReadEnabled, false);
  assert.deepEqual(popup.activeTab, {
    kind: "supported_story",
    site: "ffn",
    canImport: true,
  });
  assert.equal(popup.activeWork, null, "no confirmed entry means no saved story");
  assert.equal(JSON.stringify(popup).includes("current-token"), false);
  assert.equal(JSON.stringify(popup).includes("account-a"), false);
  assert.equal(await controller.handle(
    { type: "TRACE_POPUP_GET_STATE" },
    archiveSender,
  ), null);
});

test("Hide stories I've read starts on for a reader who had folding on", () => {
  assert.equal(hideReadEnabled({}), false);
  assert.equal(hideReadEnabled({ traceListFoldV1: { on: true, answered: true, everOn: true } }), true);
  assert.equal(hideReadEnabled({ traceListFoldV1: { on: false, answered: true, everOn: true } }), false);
  assert.equal(hideReadEnabled({ traceListFoldV1: { on: true }, prefHideReadEnabled: false }), false);
  assert.equal(hideReadEnabled({ prefHideReadEnabled: true }), true);
  for (const damaged of [null, "on", 1, []]) assert.equal(hideReadEnabled({ traceListFoldV1: damaged }), false);
});

test("popup offers Import only in the app-paired package", async () => {
  const stateFor = async ({ nativeImportHandoff, os }) => {
    const databaseFactory = new IDBFactory();
    const privateDatabase = await seedPrivateSession(databaseFactory, {
      version: 1, epoch: 1, desired: "connected", accountId: "account-a", credentialRef: "credential-a",
    }, { version: 1, entries: { "credential-a": "current-token" } });
    const controller = installTestRuntime({
      mode: "kernel",
      databaseFactory,
      privateDatabase,
      nativeImportHandoff,
      runtime: {
        id: "trace-extension",
        onMessage: { addListener() {} },
        ...(os === undefined ? {} : { async getPlatformInfo() { return { os }; } }),
        async sendNativeMessage(message) {
          return message.type === "TRACE_IOS_AUTH_TOKEN_REQUEST"
            ? nativeCredentialResponse("current-token")
            : { ok: true };
        },
      },
      tabs: {
        async query() { return [{ url: "https://archiveofourown.org/users/kympton_parsonage/readings" }]; },
        async sendMessage() { return null; },
      },
      storageArea: new PromiseStorageArea(),
      storageMode: "promise",
      fetch: async (url) => new Response(JSON.stringify(url.endsWith("/api/extension/account")
        ? { account_id: "account-a", pro: false, library_count: 3 }
        : { success: true, data: { entries: {}, workPreferences: {}, syncVersion: "2026-10-09T12:00:00.000Z" } }),
      { status: 200 }),
      apiBase: "https://api.tracefiction.com",
      webOrigin: "https://www.tracefiction.com",
      randomId: () => "id",
    });
    await controller.start();
    return controller.handle({ type: "TRACE_POPUP_GET_STATE" },
      { id: "trace-extension", url: "safari-web-extension://trace-extension/popup.html" });
  };

  assert.equal((await stateFor({ nativeImportHandoff: true, os: "ios" })).nativeImport, true);
  assert.equal((await stateFor({ nativeImportHandoff: true })).nativeImport, true);
  assert.equal((await stateFor({ nativeImportHandoff: true, os: "mac" })).nativeImport, false);
  assert.equal((await stateFor({ nativeImportHandoff: false, os: "ios" })).nativeImport, false);
  assert.equal((await stateFor({ os: "ios" })).nativeImport, false);
  assert.deepEqual((await stateFor({ nativeImportHandoff: true, os: "ios" })).activeTab,
    { kind: "supported_archive", site: "ao3", canImport: true });
});

test("recovery state says if this browser ever verified an account", async () => {
  const snapshotFor = async (accountId) => {
    const databaseFactory = new IDBFactory();
    const privateDatabase = await seedPrivateSession(databaseFactory, {
      version: 1,
      epoch: 1,
      desired: "connected",
      accountId,
      credentialRef: "credential-a",
    }, {
      version: 1,
      entries: { "credential-a": "stale-token" },
    });
    const controller = installTestRuntime({
      mode: "kernel",
      databaseFactory,
      privateDatabase,
      runtime: { id: "trace-extension-id", onMessage: { addListener() {} } },
      tabs: { async query() { return []; }, async sendMessage() { return null; } },
      storageArea: new PromiseStorageArea(),
      storageMode: "promise",
      provider: unavailableProvider,
      fetch: async () => new Response("", { status: 401 }),
      apiBase: "https://api.tracefiction.com",
      webOrigin: "https://www.tracefiction.com",
      randomId: () => "id",
    });
    await controller.start();
    return (await controller.handle({ type: "TRACE_SESSION_GET_SNAPSHOT" }, popupSender)).snapshot;
  };

  assert.deepEqual(await snapshotFor(null), {
    state: "reconnect_required",
    reason: "credential_rejected",
    canExecuteAuthenticated: false,
    neverConnected: true,
  });
  assert.deepEqual(await snapshotFor("account-a"), {
    state: "reconnect_required",
    reason: "credential_rejected",
    canExecuteAuthenticated: false,
  });
});

test("popup state names only the active tab's confirmed story", async () => {
  const entryId = "00000000-0000-4000-8000-000000000123";
  let activeUrl = "https://www.fanfiction.net/s/99200022/3/Story";
  let unavailable = false;
  let connectPage;
  const databaseFactory = new IDBFactory();
  const privateDatabase = await seedPrivateSession(databaseFactory, {
    version: 1,
    epoch: 1,
    desired: "connected",
    accountId: "account-a",
    credentialRef: "credential-a",
  }, {
    version: 1,
    entries: { "credential-a": "current-token" },
  });
  const controller = installTestRuntime({
    mode: "kernel",
    databaseFactory,
    privateDatabase,
    runtime: { id: "trace-extension", onMessage: { addListener() {} }, onConnect: { addListener(fn) { connectPage = fn; } } },
    tabs: {
      async query() { return [{ id: 7, url: activeUrl }]; },
      async sendMessage() { throw new Error("broken Safari tab route"); },
    },
    storageArea: new PromiseStorageArea({}),
    storageMode: "promise",
    fetch: async (url) => {
      if (url.endsWith("/api/extension/account")) {
        return new Response(JSON.stringify({
          account_id: "account-a",
          pro: false,
          library_count: 1,
          first_story_completed_at: null,
        }), { status: 200 });
      }
      return new Response(JSON.stringify({
        success: true,
        data: {
          entries: {
            "ffn:99200022": {
              status: "PLANNING",
              readerStatus: "PLANNING",
              canonicalReaderStatus: "SAVED",
              entryId,
            },
          },
          workPreferences: {},
          syncVersion: "2026-07-20T12:00:00.000Z",
        },
      }), { status: 200 });
    },
    apiBase: "https://api.tracefiction.com",
    webOrigin: "https://www.tracefiction.com",
    randomId: () => "id",
  });
  await controller.start();
  const popupSender = { id: "trace-extension", url: "moz-extension://trace-extension/popup.html" };

  const matching = await controller.handle({ type: "TRACE_POPUP_GET_STATE" }, popupSender);
  assert.equal(matching.activeWork?.status, "saved");
  assert.equal(matching.activeWork?.workKey, "ffn:99200022");
  assert.equal(matching.activeWork?.entryId, entryId);
  assert.equal(matching.activeStoryUnavailable, false);
  assert.equal(JSON.stringify(matching).includes("fanfiction.net/s/"), false, "no URL leaves the runtime");

  activeUrl = "https://www.fanfiction.net/s/99734567/1/Other";
  unavailable = true;
  let receive;
  connectPage({ name: "trace-popup-page-v1",
    sender: { id: "trace-extension", frameId: 0, tab: { id: 7, url: activeUrl }, url: activeUrl },
    onDisconnect: { addListener() {} }, onMessage: { addListener(fn) { receive = fn; } },
    postMessage(request) { receive({ kind: "response", id: request.id, response: { ok: false, unavailable } }); },
  });
  const other = await controller.handle({ type: "TRACE_POPUP_GET_STATE" }, popupSender);
  assert.equal(other.activeWork, null, "another story's entry is never reused");
  assert.equal(other.activeStoryUnavailable, true, "a page without story text is not pending a save");
  assert.equal(JSON.stringify(other).includes("fanfiction.net/s/"), false);

  activeUrl = "https://www.fanfiction.net/login.php";
  const credentialPage = await controller.handle({ type: "TRACE_POPUP_GET_STATE" }, popupSender);
  assert.equal(credentialPage.activeWork, null);
  assert.equal(credentialPage.activeStoryUnavailable, false);
});

test("Connect and save claims no handoff without a credential", async () => {
  const area = new PromiseStorageArea();
  const controller = installTestRuntime({
    mode: "kernel",
    runtime: { onMessage: { addListener() {} } },
    tabs: { async query() { return []; }, async sendMessage() { return null; } },
    storageArea: area,
    storageMode: "promise",
    fetch: async () => assert.fail("verification must not run without a credential"),
    apiBase: "https://api.tracefiction.com",
    webOrigin: "https://www.tracefiction.com",
    randomId: () => "id",
  });

  const result = await controller.handle(storyCommandMessage, archiveSender);
  assert.equal(result.snapshot.state, "signed_out");
  assert.equal(result.ok, false);
  assert.equal(result.error, "not_authenticated");
  assert.equal(
    area.sets.some((patch) => Object.hasOwn(patch, ACCOUNT_PROJECTION_REVISION_KEY)),
    false,
  );
});

test("Connect and save rejects non-archive senders", async () => {
  const area = new PromiseStorageArea();
  let tabQueries = 0;
  const controller = installTestRuntime({
    mode: "kernel",
    runtime: { onMessage: { addListener() {} } },
    tabs: {
      async query() { tabQueries += 1; return []; },
      async sendMessage() { return null; },
    },
    storageArea: area,
    storageMode: "promise",
    fetch: async () => new Response("", { status: 503 }),
    apiBase: "https://api.tracefiction.com",
    webOrigin: "https://www.tracefiction.com",
    randomId: () => "id",
  });

  assert.equal(
    await controller.handle(
      { type: "TRACE_CONNECT_AND_SAVE" },
      { tab: { url: "https://www.tracefiction.com/library" } },
    ),
    null,
  );
  assert.equal(tabQueries, 0);
});

test("archive scripts get only a sanitised pending-story read", async () => {
  const area = new PromiseStorageArea();
  const nativeMessages = [];
  const controller = installTestRuntime({
    mode: "kernel",
    runtime: {
      onMessage: { addListener() {} },
      async sendNativeMessage(message) {
        nativeMessages.push(message);
        return {
          ok: true,
          url: "https://www.fanfiction.net/s/99200022/1/The-Adventure-of-the-Repeated-Tuesday",
          mode: "story",
          hostKind: "ffn",
          handoffId: "handoff_99200022",
          expiresAt: 1_800_000_000,
          token: "must-not-escape",
          accountId: "must-not-escape",
        };
      },
    },
    tabs: { async query() { return []; }, async sendMessage() { return null; } },
    storageArea: area,
    storageMode: "promise",
    fetch: async () => new Response("", { status: 503 }),
    apiBase: "https://api.tracefiction.com",
    webOrigin: "https://www.tracefiction.com",
    randomId: () => "id",
  });

  assert.deepEqual(
    await controller.handle({ type: "TRACE_IOS_PENDING_FIRST_STORY_GET" }, archiveSender),
    {
      ok: true,
      url: "https://www.fanfiction.net/s/99200022/1/The-Adventure-of-the-Repeated-Tuesday",
      mode: "story",
      hostKind: "ffn",
      handoffId: "handoff_99200022",
      expiresAt: 1_800_000_000,
    },
  );
  assert.deepEqual(nativeMessages, [{ type: "TRACE_IOS_PENDING_FIRST_STORY_GET" }]);
  assert.deepEqual(
    await controller.handle(
      { type: "TRACE_IOS_PENDING_FIRST_STORY_GET" },
      { tab: { url: "https://www.tracefiction.com/library" } },
    ),
    { ok: false, error: "native_unavailable" },
  );
  assert.equal(nativeMessages.length, 1);
});

test("retry sequence is 750ms, 2.5s, 8s and stops on success", async () => {
  const area = new PromiseStorageArea();
  const databaseFactory = new IDBFactory();
  const privateDatabase = await seedPrivateSession(databaseFactory, {
    version: 1,
    epoch: 1,
    desired: "connected",
    accountId: "account-a",
    credentialRef: "credential-a",
  }, {
    version: 1,
    entries: { "credential-a": "current-token" },
  });
  const retryClock = new FakeRetryClock();
  let verificationCalls = 0;
  const controller = installTestRuntime({
    mode: "kernel",
    runtime: { onMessage: { addListener() {} } },
    tabs: { async query() { return []; }, async sendMessage() { return null; } },
    databaseFactory,
    privateDatabase,
    storageArea: area,
    storageMode: "promise",
    fetch: async () => {
      verificationCalls += 1;
      return verificationCalls <= 3
        ? new Response("", { status: 503 })
        : new Response(JSON.stringify({ account_id: "account-a" }), { status: 200 });
    },
    apiBase: "https://api.tracefiction.com",
    webOrigin: "https://www.tracefiction.com",
    randomId: () => "id",
    retryClock,
  });

  await controller.start();
  assert.equal(controller.snapshot().state, "degraded");
  assert.deepEqual(retryClock.pending.map((entry) => entry.delayMs), [750]);
  const waiting = await controller.handle({ type: "TRACE_SESSION_GET_SNAPSHOT" }, popupSender);
  assert.equal(waiting.snapshot.retrying, true);
  await controller.handle({ type: "TRACE_SESSION_GET_SNAPSHOT" }, popupSender);
  assert.deepEqual(retryClock.pending.map((entry) => entry.delayMs), [750]);
  const revisionsWhileDegraded = revisions(area).length;

  assert.equal(retryClock.runNext(), 750);
  await waitUntil(() => verificationCalls === 2 && retryClock.pending.length === 1, "second retry was not scheduled");
  assert.deepEqual(retryClock.pending.map((entry) => entry.delayMs), [2_500]);
  assert.equal(retryClock.runNext(), 2_500);
  await waitUntil(() => verificationCalls === 3 && retryClock.pending.length === 1, "third retry was not scheduled");
  assert.deepEqual(retryClock.pending.map((entry) => entry.delayMs), [8_000]);
  assert.equal(revisions(area).length, revisionsWhileDegraded, "a retry that stays degraded tells no page");
  assert.equal(retryClock.runNext(), 8_000);
  await waitUntil(() => controller.snapshot().state === "connected", "retry sequence did not reconnect");
  // Archive pages drew the degraded state; the reconnect tells them to redraw.
  await waitUntil(
    () => revisions(area).length === revisionsWhileDegraded + 1,
    "archive pages were not told the retry reconnected",
  );
  assert.equal(verificationCalls, 4);
  assert.equal(retryClock.pending.length, 0);
  const settled = await controller.handle({ type: "TRACE_SESSION_GET_SNAPSHOT" }, popupSender);
  assert.equal(settled.snapshot.retrying, undefined);
});

test("storage outage uses the same retry clock", async () => {
  const area = new PromiseStorageArea();
  const retryClock = new FakeRetryClock();
  const controller = installTestRuntime({
    mode: "kernel",
    runtime: { onMessage: { addListener() {} } },
    tabs: { async query() { return []; }, async sendMessage() { return null; } },
    databaseFactory: new FailingThenHealthyIDBFactory(),
    storageArea: area,
    storageMode: "promise",
    fetch: async () => new Response("", { status: 503 }),
    apiBase: "https://api.tracefiction.com",
    webOrigin: "https://www.tracefiction.com",
    randomId: () => "id",
    retryClock,
  });

  await controller.start();
  assert.equal(controller.snapshot().state, "degraded");
  assert.equal(controller.snapshot().reason, "storage_unavailable");
  assert.deepEqual(retryClock.pending.map((entry) => entry.delayMs), [750]);
  assert.equal(retryClock.runNext(), 750);
  await waitUntil(() => controller.snapshot().state === "signed_out", "storage retry did not recover");
  assert.equal(retryClock.pending.length, 0);
});

test("HTTP 429 stays degraded until Retry and reports unknown", async () => {
  const area = new PromiseStorageArea();
  const databaseFactory = new IDBFactory();
  const privateDatabase = await seedPrivateSession(databaseFactory, {
    version: 1,
    epoch: 1,
    desired: "connected",
    accountId: "account-a",
    credentialRef: "credential-a",
  }, {
    version: 1,
    entries: { "credential-a": "current-token" },
  });
  const retryClock = new FakeRetryClock();
  const controller = installTestRuntime({
    mode: "kernel",
    runtime: { onMessage: { addListener() {} } },
    tabs: { async query() { return []; }, async sendMessage() { return null; } },
    databaseFactory,
    privateDatabase,
    storageArea: area,
    storageMode: "promise",
    fetch: async () => new Response("", { status: 429 }),
    apiBase: "https://api.tracefiction.com",
    webOrigin: "https://www.tracefiction.com",
    randomId: () => "id",
    retryClock,
  });

  await controller.start();
  assert.equal(controller.snapshot().state, "degraded");
  assert.equal(retryClock.pending.length, 0);
  assert.deepEqual(
    await controller.handle(
      { type: "TRACE_EXTENSION_STATUS_QUERY", nonce: "status-429" },
      traceWebSender,
    ),
    {
      installed: true,
      connected: false,
      authState: "unknown",
      firstSaveSeen: false,
      browserKind: "unknown",
      capabilities: { firstStoryAdd: true },
    },
  );
  await controller.handle(
    { type: "TRACE_SESSION_ACTION", action: "retry" },
    popupSender,
  );
  assert.equal(retryClock.pending.length, 0);
});

test("disabled mode deletes the database, alarms and legacy data", async () => {
  const area = new PromiseStorageArea({
    traceSessionEnvelopeV1: { version: 1 },
    traceSessionCredentialsV1: { version: 1, entries: { old: "secret" } },
    authToken: "secret",
    traceAo3SavedFiltersActiveV1: { id: "old" },
    traceArchiveReadiness: { lastArchiveSeenAt: 1, lastArchiveHostKind: "ao3" },
    traceArchiveAccessReportedAtV1: 1,
    traceArchiveAccessStateV1: { grantSeen: true, delivered: "complete:5:0" },
  });
  const alarms = new PromiseAlarms();
  const databaseFactory = new IDBFactory();
  const seededDatabase = await seedPrivateSession(databaseFactory, {
    version: 1,
    epoch: 1,
    desired: "connected",
    accountId: "account-a",
    credentialRef: "old",
  }, { version: 1, entries: { old: "secret" } });
  await seededDatabase.put(PRIVATE_RECORD_KEYS.accountData, {
    version: 1,
    scope: { accountId: "account-a", epoch: 1 },
    summary: null,
    overlay: null,
  });
  const controller = installTestRuntime({
    mode: "disabled",
    runtime: { onMessage: { addListener() {} } },
    tabs: { async query() { return []; }, async sendMessage() { return null; } },
    alarms,
    databaseFactory,
    privateDatabase: seededDatabase,
    storageArea: area,
    storageMode: "promise",
    fetch: async () => new Response("", { status: 503 }),
    apiBase: "https://api.tracefiction.com",
    webOrigin: "https://www.tracefiction.com",
    randomId: () => "id",
  });
  await controller.start();
  assert.deepEqual(area.values, {});
  const emptyDatabase = new BrowserPrivateRecordDatabase(databaseFactory);
  assert.equal(await emptyDatabase.get(PRIVATE_RECORD_KEYS.sessionEnvelope), null);
  assert.equal(await emptyDatabase.get(PRIVATE_RECORD_KEYS.sessionCredentials), null);
  assert.equal(await emptyDatabase.get(PRIVATE_RECORD_KEYS.accountData), null);
  assert.deepEqual(alarms.cleared, [
    ACCOUNT_DATA_ALARM,
    SAVED_FILTER_SYNC_ALARM,
    ARCHIVE_ACCESS_REPORT_ALARM,
    PENDING_PROGRESS_ALARM,
    ...LEGACY_ACCOUNT_ALARMS,
  ]);
  assert.deepEqual(controller.snapshot(), {
    state: "signed_out",
    accountId: null,
    canExecuteAuthenticated: false,
    reason: "none",
  });
});

test("native snapshot follows the account and keeps change time", async () => {
  const sent = [];
  const storage = new PromiseStorageArea({ prefAutoTrackEnabled: false, prefAutoTrackSetAt: 1000 });
  let accountID = "account-a";
  let providerAvailable = true;
  const controller = installTestRuntime({
    mode: "kernel", storageArea: storage, storageMode: "promise",
    apiBase: "https://api.tracefiction.com", webOrigin: "https://www.tracefiction.com",
    randomId: () => "tracking-test-credential",
    runtime: {
      onMessage: { addListener() {} },
      async getPlatformInfo() { return { os: "ios" }; },
      async sendNativeMessage(message) {
        if (message.type === "TRACE_IOS_AUTH_TOKEN_REQUEST") return nativeCredentialResponse(accountID);
        if (message.type === "TRACE_IOS_TRACKING_PREFERENCE_PREPARE") return providerAvailable
          ? { ok: true, provider: { sessionID: "provider", recordDigest: "digest" } } : { ok: false };
        if (message.type === "TRACE_IOS_TRACKING_PREFERENCE") sent.push(message);
        return { ok: true };
      },
    },
    tabs: { async query() { return []; }, async sendMessage() {} },
    fetch: async (url) => new Response(JSON.stringify(url.endsWith("/account")
      ? { account_id: accountID } : { success: true, data: {} }), { status: 200 }),
  });
  await controller.start();
  await controller.publishTrackingPreference();
  await controller.publishTrackingPreference();
  assert.equal(sent.length, 2);
  assert.equal(sent[0].accountID, "account-a");
  assert.equal(sent[0].enabled, false);
  assert.equal(sent[1].setAt, 1000);
  assert.deepEqual(Object.keys(sent[0]).sort(), ["type", "version", "apiOrigin", "accountID", "provider", "enabled", "setAt", "observedAt"].sort());
  storage.values.prefAutoTrackEnabled = true;
  storage.values.prefAutoTrackSetAt = 2000;
  accountID = "account-b";
  await controller.publishTrackingPreference();
  assert.equal(sent.at(-1).accountID, "account-b");
  assert.equal(sent.at(-1).enabled, true);
  assert.equal(sent.at(-1).setAt, 2000);
  providerAvailable = false;
  await controller.publishTrackingPreference();
  assert.equal(sent.length, 3, "Missing native provider publishes nothing");
});

const CONNECT_INTENT_KEY = "traceConnectIntentV1";

function connectFlowRuntime({ area, traceTabs, creates, grants = [], platform = "mac", updates = [], removes = [], beforeCreate = async () => {}, sourceAvailable = () => true, connectActive = () => true, activeTab = () => undefined, connectUrl = () => "https://www.tracefiction.com/" }) {
  return installTestRuntime({
    mode: "kernel",
    runtime: {
      onMessage: { addListener() {} },
      async getPlatformInfo() {
        return { os: platform };
      },
    },
    tabs: {
      async query(filter) {
        if (filter.active === true) {
          assert.deepEqual(filter, { active: true, currentWindow: true });
          const tab = activeTab();
          return tab ? [tab] : [];
        }
        assert.deepEqual(filter, { url: ["https://www.tracefiction.com/*"] });
        return traceTabs();
      },
      async sendMessage(tabId, message) {
        if (message.type !== "TRACE_CREDENTIAL_GRANT_REQUEST") return undefined;
        grants.push(tabId);
        const tab = traceTabs().find((candidate) => candidate.id === tabId);
        return tab?.signedIn
          ? { ok: true, requestId: message.requestId, token: "explicit-token" }
          : { ok: false, requestId: message.requestId, token: null };
      },
      async create(options) {
        creates.push(options);
        await beforeCreate();
        return { id: 99, url: options.url };
      },
      async get(id) {
        if (id === 99) return { id, url: connectUrl(), active: connectActive() };
        if (!sourceAvailable()) throw new Error("tab closed");
        return { id, url: "https://www.fanfiction.net/s/99200022/1/The-Adventure-of-the-Repeated-Tuesday" };
      },
      async update(id, options) { updates.push({ id, ...options }); },
      async remove(id) { removes.push(id); },
    },
    storageArea: area,
    storageMode: "promise",
    fetch: async (url) => {
      if (url.endsWith("/api/extension/account")) {
        return new Response(JSON.stringify({ account_id: "account-a" }), { status: 200 });
      }
      return new Response(JSON.stringify({
        success: true,
        data: { entries: {}, workPreferences: {}, syncVersion: "1970-01-01T00:00:00.000Z" },
      }), { status: 200 });
    },
    apiBase: "https://api.tracefiction.com",
    webOrigin: "https://www.tracefiction.com",
    randomId: () => "id",
  });
}

function revisions(area) {
  return area.sets.filter((patch) => Object.hasOwn(patch, ACCOUNT_PROJECTION_REVISION_KEY));
}

test("archive Connect uses a signed-in Trace tab", async () => {
  const area = new PromiseStorageArea();
  const creates = [];
  const controller = connectFlowRuntime({
    area,
    creates,
    traceTabs: () => [{ id: 7, url: "https://www.tracefiction.com/", signedIn: true }],
  });

  const response = await controller.handle({ type: "TRACE_ARCHIVE_CONNECT" }, archiveSender);

  assert.equal(response.snapshot.state, "connected");
  assert.deepEqual(response.action, { kind: "completed", state: "connected" });
  assert.equal(response.traceOpened, undefined);
  assert.deepEqual(creates, [], "an open signed-in Trace tab must be used, not a new one");
  assert.equal(revisions(area).length, 1, "archive pages re-read their state without a reload");
  assert.equal(Object.hasOwn(area.values, CONNECT_INTENT_KEY), false);
});

test("without a Trace page, Connect opens Trace to sign in", async () => {
  const area = new PromiseStorageArea();
  const creates = [];
  let tabs = [];
  const controller = connectFlowRuntime({ area, creates, traceTabs: () => tabs });

  const response = await controller.handle({ type: "TRACE_ARCHIVE_CONNECT" }, archiveSender);
  assert.equal(response.snapshot.state, "signed_out");
  assert.equal(response.traceOpened, true);
  assert.deepEqual(creates, [{ url: "https://www.tracefiction.com/" }]);
  assert.equal(typeof area.values[CONNECT_INTENT_KEY], "number");

  tabs = [{ id: 99, url: "https://www.tracefiction.com/", signedIn: true }];
  const ready = await controller.handle({ type: "TRACE_WEB_READY" }, traceWebSender);
  assert.equal(ready.snapshot.state, "connected");
  assert.equal(Object.hasOwn(area.values, CONNECT_INTENT_KEY), false);
  assert.ok(revisions(area).length >= 1);
});

test("a signed-in Trace page connects only when asked", async () => {
  const area = new PromiseStorageArea();
  const creates = [];
  const grants = [];
  const controller = connectFlowRuntime({
    area,
    creates,
    grants,
    traceTabs: () => [{ id: 7, url: "https://www.tracefiction.com/", signedIn: true }],
  });

  const ready = await controller.handle({ type: "TRACE_WEB_READY" }, traceWebSender);
  assert.equal(ready.snapshot.state, "signed_out");
  assert.deepEqual(grants, [], "no credential request without a pending connect");

  area.values[CONNECT_INTENT_KEY] = Date.now() + 60_000;
  await controller.handle({ type: "TRACE_SESSION_ACTION", action: "disconnect" }, popupSender);
  assert.equal(Object.hasOwn(area.values, CONNECT_INTENT_KEY), false, "Disconnect withdraws the request");
  const afterDisconnect = await controller.handle({ type: "TRACE_WEB_READY" }, traceWebSender);
  assert.equal(afterDisconnect.snapshot.state, "signed_out");
  assert.deepEqual(grants, []);

  area.values[CONNECT_INTENT_KEY] = Date.now() - 1;
  const expired = await controller.handle({ type: "TRACE_WEB_READY" }, traceWebSender);
  assert.equal(expired.snapshot.state, "signed_out");
  assert.deepEqual(grants, [], "an expired request is ignored");
});

test("archive Connect and readiness accept only their own senders", async () => {
  const area = new PromiseStorageArea();
  const creates = [];
  const controller = connectFlowRuntime({
    area,
    creates,
    traceTabs: () => [{ id: 7, url: "https://www.tracefiction.com/", signedIn: true }],
  });
  await controller.start();

  assert.equal(await controller.handle({ type: "TRACE_ARCHIVE_CONNECT" }, traceWebSender), null);
  assert.equal(await controller.handle({ type: "TRACE_ARCHIVE_CONNECT", action: "disconnect" }, archiveSender), null);
  assert.equal(
    await controller.handle({ type: "TRACE_ARCHIVE_CONNECT" }, {
      tab: { url: "https://archiveofourown.org/users/login" },
    }),
    null,
  );
  assert.equal(await controller.handle({ type: "TRACE_WEB_READY" }, archiveSender), null);
  assert.equal(await controller.handle({ type: "TRACE_WEB_READY", token: "x" }, traceWebSender), null);
  assert.equal(controller.snapshot().state, "signed_out");
  assert.deepEqual(creates, []);
});

test("on iPhone and iPad, archive Connect never opens the website", async () => {
  const area = new PromiseStorageArea();
  const creates = [];
  const controller = installTestRuntime({
    mode: "kernel",
    runtime: {
      onMessage: { addListener() {} },
      async getPlatformInfo() {
        return { os: "ios" };
      },
      async sendNativeMessage() {
        return { ok: false, error: "missing_token" };
      },
    },
    tabs: {
      async query() { return []; },
      async sendMessage() { return null; },
      async create(options) {
        creates.push(options);
        return { id: 99 };
      },
    },
    storageArea: area,
    storageMode: "promise",
    fetch: async () => new Response("{}", { status: 500 }),
    apiBase: "https://api.tracefiction.com",
    webOrigin: "https://www.tracefiction.com",
    randomId: () => "id",
  });

  const response = await controller.handle({ type: "TRACE_ARCHIVE_CONNECT" }, archiveSender);
  assert.notEqual(response.snapshot.state, "connected");
  assert.equal(response.traceOpened, undefined);
  assert.deepEqual(creates, []);
  assert.equal(Object.hasOwn(area.values, CONNECT_INTENT_KEY), false);
});

test("Android reconnect returns to the reading tab without a reload", async () => {
  const area = new PromiseStorageArea(), creates = [], updates = [], removes = [];
  let tabs = [];
  const controller = connectFlowRuntime({ area, creates, updates, removes, platform: "android", traceTabs: () => tabs });
  await controller.handle({ type: "TRACE_ARCHIVE_CONNECT" }, { ...archiveSender, tab: { ...archiveSender.tab, id: 42 } });
  assert.deepEqual(creates, [{ url: "https://www.tracefiction.com/" }]);
  tabs = [{ id: 99, url: "https://www.tracefiction.com/", signedIn: true }];
  await controller.handle({ type: "TRACE_WEB_READY" }, { ...traceWebSender, tab: { ...traceWebSender.tab, id: 99 } });
  assert.equal(controller.snapshot().state, "connected");
  assert.deepEqual(updates, [{ id: 42, active: true }]);
  assert.deepEqual(removes, [99], "the Trace tab opened to sign in closes");
  assert.equal(area.values.traceConnectReturnV1, undefined);
});

test("Android popup Connect returns to the story after sign-in", async () => {
  const area = new PromiseStorageArea(), creates = [], updates = [], removes = [];
  let tabs = [];
  const controller = connectFlowRuntime({
    area, creates, updates, removes, platform: "android", traceTabs: () => tabs,
    activeTab: () => ({ id: 42, url: "https://www.fanfiction.net/s/99200022/1/The-Adventure-of-the-Repeated-Tuesday", active: true }),
  });
  const response = await controller.handle({ type: "TRACE_SESSION_ACTION", action: "connect" }, popupSender);
  assert.equal(response.snapshot.state, "signed_out");
  assert.equal(response.traceOpened, true);
  assert.deepEqual(creates, [{ url: "https://www.tracefiction.com/" }]);
  assert.equal(typeof area.values[CONNECT_INTENT_KEY], "number", "signing in finishes it without another press");
  assert.deepEqual(area.values.traceConnectReturnV1?.sourceTabId, 42);

  tabs = [{ id: 99, url: "https://www.tracefiction.com/", signedIn: true }];
  await controller.handle({ type: "TRACE_WEB_READY" }, { ...traceWebSender, tab: { ...traceWebSender.tab, id: 99 } });
  assert.equal(controller.snapshot().state, "connected");
  assert.deepEqual(updates, [{ id: 42, active: true }]);
  assert.deepEqual(removes, [99]);
});

test("popup Connect off a story still connects", async () => {
  const area = new PromiseStorageArea(), creates = [], updates = [], removes = [];
  let tabs = [];
  const controller = connectFlowRuntime({
    area, creates, updates, removes, traceTabs: () => tabs,
    activeTab: () => ({ id: 42, url: "https://example.com/", active: true }),
  });
  const response = await controller.handle({ type: "TRACE_SESSION_ACTION", action: "connect" }, popupSender);
  assert.equal(response.traceOpened, true);
  assert.equal(area.values.traceConnectReturnV1, undefined);
  tabs = [{ id: 99, url: "https://www.tracefiction.com/", signedIn: true }];
  await controller.handle({ type: "TRACE_WEB_READY" }, { ...traceWebSender, tab: { ...traceWebSender.tab, id: 99 } });
  assert.equal(controller.snapshot().state, "connected");
  assert.deepEqual(updates, []);
  assert.deepEqual(removes, [], "the Trace tab stays when there is no story to go back to");
});

test("popup Connect with a signed-in Trace tab opens nothing", async () => {
  const area = new PromiseStorageArea(), creates = [];
  const controller = connectFlowRuntime({
    area, creates, traceTabs: () => [{ id: 7, url: "https://www.tracefiction.com/", signedIn: true }],
  });
  const response = await controller.handle({ type: "TRACE_SESSION_ACTION", action: "connect" }, popupSender);
  assert.equal(response.snapshot.state, "connected");
  assert.equal(response.traceOpened, undefined);
  assert.deepEqual(creates, []);
});

test("the sign-in tab stays open once it has left Trace's site", async () => {
  const area = new PromiseStorageArea(), creates = [], updates = [], removes = [];
  let tabs = [];
  const controller = connectFlowRuntime({
    area, creates, updates, removes, traceTabs: () => tabs, connectUrl: () => "https://example.com/elsewhere",
  });
  await controller.handle({ type: "TRACE_ARCHIVE_CONNECT" }, { ...archiveSender, tab: { ...archiveSender.tab, id: 42 } });
  tabs = [{ id: 99, url: "https://www.tracefiction.com/", signedIn: true }];
  await controller.handle({ type: "TRACE_WEB_READY" }, { ...traceWebSender, tab: { ...traceWebSender.tab, id: 99 } });
  assert.deepEqual(updates, [{ id: 42, active: true }]);
  assert.deepEqual(removes, []);
});

for (const condition of ["closed", "left-auth-tab"]) test(`reconnect remains successful when source is ${condition}`, async () => {
  const area = new PromiseStorageArea(), creates = [], updates = [];
  let tabs = [];
  const controller = connectFlowRuntime({ area, creates, updates, traceTabs: () => tabs,
    sourceAvailable: () => condition !== "closed", connectActive: () => condition !== "left-auth-tab" });
  await controller.handle({ type: "TRACE_ARCHIVE_CONNECT" }, { ...archiveSender, tab: { ...archiveSender.tab, id: 42 } });
  tabs = [{ id: 99, url: "https://www.tracefiction.com/", signedIn: true }];
  await controller.handle({ type: "TRACE_WEB_READY" }, { ...traceWebSender, tab: { ...traceWebSender.tab, id: 99 } });
  assert.equal(controller.snapshot().state, "connected");
  assert.deepEqual(updates, []);
});

test("duplicate reconnect clicks share one tab", async () => {
  const area = new PromiseStorageArea(), creates = [], updates = [];
  const creation = deferred();
  let tabs = [];
  const controller = connectFlowRuntime({ area, creates, updates, traceTabs: () => tabs, beforeCreate: () => creation.promise });
  const sender = { ...archiveSender, tab: { ...archiveSender.tab, id: 42 } };
  const first = controller.handle({ type: "TRACE_ARCHIVE_CONNECT" }, sender);
  const second = controller.handle({ type: "TRACE_ARCHIVE_CONNECT" }, sender);
  await waitUntil(() => creates.length === 1, "connect did not open");
  tabs = [{ id: 99, url: "https://www.tracefiction.com/", signedIn: true }];
  const ready = controller.handle({ type: "TRACE_WEB_READY" }, { ...traceWebSender, tab: { ...traceWebSender.tab, id: 99 } });
  creation.resolve();
  await Promise.all([first, second, ready]);
  assert.equal(creates.length, 1);
  assert.deepEqual(updates, [{ id: 42, active: true }]);
});

test("a build without Trace's site never reads tab credentials", async () => {
  for (const getPlatformInfo of [async () => ({ os: "mac" }), async () => { throw new Error("unavailable"); }]) {
    let lookups = 0;
    const provider = new ExplicitCredentialProvider({
      runtime: { getPlatformInfo, getManifest: () => ({ host_permissions: [] }) },
      tabs: {
        async query() { lookups += 1; return [{ id: 1, url: "https://www.tracefiction.com/" }]; },
        async sendMessage() { lookups += 1; return null; },
      },
      mode: "promise",
      webOrigin: "https://www.tracefiction.com",
      randomId: () => "credential-id",
    });
    assert.deepEqual(await provider.acquire("connect"), { kind: "unavailable" });
    assert.deepEqual(await provider.acquire("refresh"), { kind: "unavailable" });
    assert.equal(lookups, 0, "no tab of Trace's site is looked for or asked");
  }
});

function firstTapSessionController(nativeReplies, { overlayEntries = {}, trackStatus = 404 } = {}) {
  const requests = [];
  const controller = installTestRuntime({
    mode: "kernel",
    databaseFactory: new IDBFactory(),
    runtime: {
      onMessage: { addListener() {} },
      async getPlatformInfo() { return { os: "ios" }; },
      async sendNativeMessage(message) {
        if (message.type !== "TRACE_IOS_AUTH_TOKEN_REQUEST") return { ok: true };
        return nativeReplies.length > 1 ? nativeReplies.shift() : nativeReplies[0];
      },
    },
    tabs: { async query() { return []; }, async sendMessage() { return null; } },
    storageArea: new PromiseStorageArea(),
    storageMode: "promise",
    fetch: async (url, options = {}) => {
      requests.push({ url, method: options.method ?? "GET" });
      if (url.endsWith("/api/extension/account")) {
        return new Response(JSON.stringify({ account_id: "account-a", pro: false, library_count: 1 }), { status: 200 });
      }
      if (url.endsWith("/api/extension/library-overlay")) {
        return new Response(JSON.stringify({
          success: true,
          data: { entries: overlayEntries, workPreferences: {}, syncVersion: "2026-10-09T10:00:00.000Z" },
        }), { status: 200 });
      }
      return new Response("", { status: url.endsWith("/api/extension/track") ? trackStatus : 404 });
    },
    apiBase: "https://api.tracefiction.com",
    webOrigin: "https://www.tracefiction.com",
    randomId: () => "first-tap-id",
  });
  const writes = () => requests.filter(({ url, method }) =>
    method !== "GET" && !url.endsWith("/api/extension/ao3-saved-filters/sync"));
  return { controller, requests, writes };
}

const firstTapCommand = Object.freeze({
  intent: "ensure_saved",
  hostKind: "ffn",
  workKey: "ffn:99200022",
  payload: storyCommandMessage.payload,
});

test("an unreadable first-tap account counts as unknown", async () => {
  const connected = firstTapSessionController([nativeCredentialResponse()]);
  const verified = await connected.controller.accountForThisOpen();
  assert.equal(verified.state, "verified");
  assert.match(verified.binding, /^[0-9a-z]+\.[0-9a-z]+$/);
  assert.equal(connected.controller.pageBinding(), verified.binding);

  const none = firstTapSessionController([{ ok: false, error: "missing_token" }]);
  assert.deepEqual(await none.controller.accountForThisOpen(), { state: "missing" });

  for (const replies of [
    [{ ok: false, error: "provider_unavailable" }, { ok: false, error: "provider_unavailable" }],
    [undefined, undefined],
  ]) {
    const unreadable = firstTapSessionController(replies);
    assert.deepEqual(await unreadable.controller.accountForThisOpen(), { state: "unknown" });
  }
});

test("a save reports its write result and lookups write nothing", async () => {
  const signedOut = firstTapSessionController([{ ok: false, error: "missing_token" }]);
  const unsent = await signedOut.controller.saveStoryWithEvidence(firstTapCommand);
  assert.equal(unsent.result.kind, "failed");
  assert.equal(unsent.dispatch, "never_sent");
  assert.deepEqual(signedOut.writes(), []);

  const lost = firstTapSessionController([nativeCredentialResponse()], { trackStatus: 503 });
  await lost.controller.accountForThisOpen();
  const unconfirmed = await lost.controller.saveStoryWithEvidence(firstTapCommand);
  assert.equal(unconfirmed.result.kind, "failed");
  assert.equal(unconfirmed.dispatch, "sent_unconfirmed");
  assert.equal(lost.writes().length, 1);

  const watched = firstTapSessionController([nativeCredentialResponse()], { trackStatus: 503 });
  await watched.controller.accountForThisOpen();
  let writesWhenTold = null;
  await watched.controller.saveStoryWithEvidence(firstTapCommand, {
    beforeWrite() { writesWhenTold = watched.writes().length; },
  });
  assert.equal(writesWhenTold, 0, "the caller is told before the write leaves");
  assert.equal(watched.writes().length, 1);

  const refused = firstTapSessionController([nativeCredentialResponse()], { trackStatus: 429 });
  await refused.controller.accountForThisOpen();
  assert.equal((await refused.controller.saveStoryWithEvidence(firstTapCommand)).dispatch, "refused");

  const looking = firstTapSessionController([nativeCredentialResponse()]);
  await looking.controller.accountForThisOpen();
  assert.deepEqual(await looking.controller.storyPresence("ffn:99200022"), { kind: "unknown" });
  assert.deepEqual(looking.writes(), [], "a look sends no write, found or not");

  const present = firstTapSessionController([nativeCredentialResponse()], {
    overlayEntries: { "ffn:99200022": {
      status: "READING", readerStatus: "READING", canonicalReaderStatus: "READING",
      entryId: "00000000-0000-4000-8000-000000000999",
    } },
  });
  await present.controller.accountForThisOpen();
  assert.equal((await present.controller.storyPresence("ffn:99200022")).kind, "found");
  assert.deepEqual(present.writes(), []);
});

test("auto-save preference is on, off or unknown", async () => {
  const area = new PromiseStorageArea();
  const controller = installTestRuntime({
    mode: "kernel",
    runtime: { onMessage: { addListener() {} } },
    tabs: { async query() { return []; }, async sendMessage() { return null; } },
    storageArea: area,
    storageMode: "promise",
    fetch: async () => new Response("", { status: 404 }),
    apiBase: "https://api.tracefiction.com",
    webOrigin: "https://www.tracefiction.com",
    randomId: () => "id",
  });
  assert.equal(await controller.automaticSaving(), "on", "never set");
  await area.set({ prefAutoTrackEnabled: false });
  assert.equal(await controller.automaticSaving(), "off");
  await area.set({ prefAutoTrackEnabled: true });
  assert.equal(await controller.automaticSaving(), "on");
  area.get = async () => { throw new Error("unavailable"); };
  assert.equal(await controller.automaticSaving(), "unknown", "a failed read is not taken as on");
});

test("page saves are stamped with the background's mode", async () => {
  const stamped = firstTapSessionController([nativeCredentialResponse()], { trackStatus: 503 });
  await stamped.controller.accountForThisOpen();
  const asked = [];
  const admitted = [];
  stamped.controller.attachStoryAdmission({
    async modeFor(tabId, workKey) { asked.push({ tabId, workKey }); return "normal_automatic"; },
    pageSaveAdmitted(tabId, workKey) { admitted.push({ tabId, workKey }); },
  });
  const sender = { tab: { id: 12, url: archiveSender.tab.url } };
  await stamped.controller.handle({ ...storyCommandMessage, type: "TRACE_QUICK_ADD", mode: "bounded_manual" }, sender);
  assert.deepEqual(asked, [{ tabId: 12, workKey: "ffn:99200022" }]);
  assert.deepEqual(admitted, [{ tabId: 12, workKey: "ffn:99200022" }]);
  const sent = stamped.requests.find(({ url, method }) => method === "POST" && url.endsWith("/api/extension/track"));
  assert.ok(sent, "the save went through the usual guarded path");

  const plain = firstTapSessionController([nativeCredentialResponse()], { trackStatus: 503 });
  await plain.controller.accountForThisOpen();
  const response = await plain.controller.handle({ ...storyCommandMessage, type: "TRACE_QUICK_ADD" }, sender);
  assert.equal(response.ok, false);
  assert.equal(plain.writes().length, 1);
});

test("account cache clears on sign-out or account change", async () => {
  const area = new PromiseStorageArea();
  let accountID = "account-a";
  const controller = installTestRuntime({
    mode: "kernel", storageArea: area, storageMode: "promise",
    apiBase: "https://api.tracefiction.com", webOrigin: "https://www.tracefiction.com",
    randomId: () => "account-leaves-test-credential",
    runtime: {
      onMessage: { addListener() {} },
      async getPlatformInfo() { return { os: "ios" }; },
      async sendNativeMessage(message) {
        if (message.type === "TRACE_IOS_AUTH_TOKEN_REQUEST") return nativeCredentialResponse(`${accountID}-token`);
        return { ok: true };
      },
    },
    tabs: { async query() { return []; }, async sendMessage() {} },
    fetch: async (url) => new Response(JSON.stringify(url.endsWith("/account")
      ? { account_id: accountID } : { success: true, data: {} }), { status: 200 }),
  });
  let left = 0;
  controller.whenAccountLeaves(async () => { left += 1; });
  assert.equal((await controller.accountForThisOpen()).state, "verified");
  assert.equal(left, 0, "signing in from nothing clears nothing");

  accountID = "account-b";
  await controller.handle({ type: "TRACE_SESSION_SNAPSHOT" }, popupSender);
  await controller.accountForThisOpen();
  assert.equal(controller.publicationScope()?.accountId, "account-b");
  assert.equal(left, 1, "another account in the app");

  await controller.handle({ type: "TRACE_SESSION_ACTION", action: "disconnect" }, popupSender);
  assert.equal(controller.snapshot().state, "signed_out");
  assert.ok(left >= 2, "and sign-out");
});

test("on iPhone, a degraded session reconnects when the sheet asks", async () => {
  let online = true;
  let accountReads = 0;
  const controller = installTestRuntime({
    mode: "kernel", storageArea: new PromiseStorageArea(), storageMode: "promise",
    apiBase: "https://api.tracefiction.com", webOrigin: "https://www.tracefiction.com",
    randomId: () => "degraded-recovery-credential",
    runtime: {
      onMessage: { addListener() {} },
      async getPlatformInfo() { return { os: "ios" }; },
      async sendNativeMessage(message) {
        if (message.type === "TRACE_IOS_AUTH_TOKEN_REQUEST") return nativeCredentialResponse();
        return { ok: true };
      },
    },
    tabs: { async query() { return []; }, async sendMessage() {} },
    fetch: async (url) => {
      if (!online) throw new TypeError("Load failed");
      if (url.endsWith("/api/extension/account")) {
        accountReads += 1;
        return new Response(JSON.stringify({ account_id: "account-a" }), { status: 200 });
      }
      return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
    },
  });
  assert.equal((await controller.accountForThisOpen()).state, "verified");
  assert.equal(controller.snapshot().state, "connected");

  online = false;
  await controller.handle(
    { type: "TRACE_ACCOUNT_PROJECTION_GET", workKeys: ["ffn:99200022"] },
    archiveSender,
  );
  assert.equal(controller.snapshot().state, "degraded");
  assert.equal(controller.snapshot().reason, "verification_unavailable");

  const offline = await controller.handle({ type: "TRACE_SESSION_GET_SNAPSHOT" }, popupSender);
  assert.equal(offline.snapshot.state, "degraded");

  online = true;
  const readsBefore = accountReads;
  const recovered = await controller.handle({ type: "TRACE_SESSION_GET_SNAPSHOT" }, popupSender);
  assert.equal(recovered.snapshot.state, "connected");
  assert.equal(controller.snapshot().state, "connected");
  assert.ok(accountReads > readsBefore, "the account was verified again");
  const page = await controller.handle(
    { type: "TRACE_ACCOUNT_PROJECTION_GET", workKeys: ["ffn:99200022"] },
    archiveSender,
  );
  assert.equal(page.snapshot.state, "connected");
});

test("on iPhone, coming back to an archive page tries a degraded session again", async () => {
  let online = true;
  let rateLimited = false;
  let accountReads = 0;
  const controller = installTestRuntime({
    mode: "kernel", storageArea: new PromiseStorageArea(), storageMode: "promise",
    apiBase: "https://api.tracefiction.com", webOrigin: "https://www.tracefiction.com",
    randomId: () => "page-recovery-credential",
    runtime: {
      onMessage: { addListener() {} },
      async getPlatformInfo() { return { os: "ios" }; },
      async sendNativeMessage(message) {
        if (message.type === "TRACE_IOS_AUTH_TOKEN_REQUEST") return nativeCredentialResponse();
        return { ok: true };
      },
    },
    tabs: { async query() { return []; }, async sendMessage() {} },
    fetch: async (url) => {
      if (!online) throw new TypeError("Load failed");
      if (url.endsWith("/api/extension/account")) {
        accountReads += 1;
        if (rateLimited) return new Response("", { status: 429 });
        return new Response(JSON.stringify({ account_id: "account-a" }), { status: 200 });
      }
      return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
    },
  });
  const read = () => controller.handle(
    { type: "TRACE_ACCOUNT_PROJECTION_GET", workKeys: ["ffn:7038840"] },
    archiveSender,
  );
  assert.equal((await controller.accountForThisOpen()).state, "verified");
  online = false;
  const offline = await controller.handle(
    { type: "TRACE_ACCOUNT_PROJECTION_GET", workKeys: ["ffn:7038840"] },
    archiveSender,
  );
  assert.equal(offline.snapshot.state, "degraded");
  assert.equal(offline.snapshot.retrying, undefined);

  online = true;
  const back = await controller.handle(
    { type: "TRACE_ACCOUNT_PROJECTION_GET", workKeys: ["ffn:7038840"] },
    archiveSender,
  );
  assert.equal(back.snapshot.state, "connected");

  // Another drop soon after: pages wait before trying again by themselves.
  online = false;
  assert.equal((await read()).snapshot.state, "degraded");
  online = true;
  const readsBefore = accountReads;
  assert.equal((await read()).snapshot.state, "degraded");
  assert.equal(accountReads, readsBefore);

  // The sheet can still try now, and a rate-limited answer stops page retries.
  rateLimited = true;
  await controller.handle({ type: "TRACE_SESSION_GET_SNAPSHOT" }, popupSender);
  assert.equal(controller.snapshot().state, "degraded");
  const originalNow = Date.now;
  Date.now = () => originalNow() + 60_000;
  try {
    const afterBackoff = accountReads;
    await read();
    assert.equal(accountReads, afterBackoff);
  } finally {
    Date.now = originalNow;
  }
});

test("off iPhone, reading never retries a degraded session", async () => {
  let online = true;
  const controller = installTestRuntime({
    mode: "kernel", storageArea: new PromiseStorageArea(), storageMode: "promise",
    apiBase: "https://api.tracefiction.com", webOrigin: "https://www.tracefiction.com",
    randomId: () => "desktop-degraded-credential",
    runtime: {
      onMessage: { addListener() {} },
      async getPlatformInfo() { return { os: "mac" }; },
    },
    tabs: {
      async query() { return [{ id: 7, url: "https://www.tracefiction.com/", active: true }]; },
      async sendMessage(_tabId, message) {
        return message.type === "TRACE_CREDENTIAL_GRANT_REQUEST"
          ? { ok: true, requestId: message.requestId, token: "explicit-token" }
          : undefined;
      },
    },
    fetch: async (url) => {
      if (!online) throw new TypeError("Load failed");
      return new Response(JSON.stringify(url.endsWith("/api/extension/account")
        ? { account_id: "account-a" } : { success: true, data: {} }), { status: 200 });
    },
  });
  await controller.handle({ type: "TRACE_SESSION_ACTION", action: "connect" }, popupSender);
  assert.equal(controller.snapshot().state, "connected");
  online = false;
  await controller.handle(
    { type: "TRACE_ACCOUNT_PROJECTION_GET", workKeys: ["ffn:99200022"] },
    archiveSender,
  );
  assert.equal(controller.snapshot().state, "degraded");
  online = true;
  const read = await controller.handle({ type: "TRACE_SESSION_GET_SNAPSHOT" }, popupSender);
  assert.equal(read.snapshot.state, "degraded", "the desktop popup keeps its own Retry");
  await controller.handle({ type: "TRACE_SESSION_ACTION", action: "retry" }, popupSender);
  assert.equal(controller.snapshot().state, "connected");
});

function pendingProgressController({ popupTabUrl } = {}) {
  const databaseFactory = new IDBFactory();
  const state = {
    online: true, chapters: 0, removed: false, status: "READING",
    tracks: [], trackQueries: [], alarms: [], cleared: [], pageMessages: [],
  };
  const entry = (current) => ({
    status: state.status,
    readerStatus: state.status,
    canonicalReaderStatus: state.status,
    entryId: "00000000-0000-4000-8000-000000000321",
    chapters: { current, total: 12 },
  });
  const ready = seedPrivateSession(databaseFactory, {
    version: 1,
    epoch: 1,
    desired: "connected",
    accountId: "account-a",
    credentialRef: "credential-a",
  }, {
    version: 1,
    entries: { "credential-a": "current-token" },
  });
  return ready.then((privateDatabase) => {
    const controller = installTestRuntime({
      mode: "kernel",
      databaseFactory,
      privateDatabase,
      alarms: {
        async clear(name) { state.cleared.push(name); return true; },
        async create(name, info) { state.alarms.push([name, info]); },
        onAlarm: { addListener() {} },
      },
      runtime: { id: "trace-extension", onMessage: { addListener() {} }, async getPlatformInfo() { return { os: "mac" }; } },
      tabs: {
        async query() { return popupTabUrl ? [{ id: 7, url: popupTabUrl }] : []; },
        async sendMessage(tabId, message) { state.pageMessages.push([tabId, message]); return null; },
      },
      permissions: {
        async getAll() { return { origins: ["https://www.fanfiction.net/*"] }; },
        async contains() { return true; },
      },
      storageArea: new PromiseStorageArea(),
      storageMode: "promise",
      fetch: async (url, options = {}) => {
        if (url.endsWith("/api/extension/account")) {
          return new Response(JSON.stringify({ account_id: "account-a" }), { status: 200 });
        }
        if (!state.online) throw new TypeError("Failed to fetch");
        if (url.endsWith("/api/extension/library-overlay")) {
          return new Response(JSON.stringify({
            success: true,
            data: {
              entries: state.chapters > 0 && !state.removed ? { "ffn:99200022": entry(state.chapters) } : {},
              workPreferences: {},
              syncVersion: "2026-12-08T12:00:00.000Z",
            },
          }), { status: 200 });
        }
        if (new URL(url).pathname === "/api/extension/track") {
          const chapter = JSON.parse(options.body).item.chn;
          state.tracks.push(chapter);
          state.trackQueries.push(new URL(url).search);
          state.chapters = Math.max(state.chapters, chapter);
          return new Response(JSON.stringify({
            success: true,
            data: {
              entry_id: entry(state.chapters).entryId,
              type: "updated",
              work_key: "ffn:99200022",
              entry: entry(state.chapters),
              syncVersion: "2026-12-08T12:00:01.000Z",
            },
          }), { status: 200 });
        }
        return new Response("", { status: 404 });
      },
      apiBase: "https://api.tracefiction.com",
      webOrigin: "https://www.tracefiction.com",
      randomId: () => "id",
    });
    return { controller, privateDatabase, state };
  });
}

function autoTrackAt(chapter) {
  return {
    ...storyCommandMessage,
    type: "TRACE_AUTO_TRACK",
    payload: {
      ...storyCommandMessage.payload,
      item: { ...storyCommandMessage.payload.item, chn: chapter },
    },
  };
}

test("a failed automatic save waits and is sent when Trace can be reached again", async () => {
  const { controller, privateDatabase, state } = await pendingProgressController({
    popupTabUrl: archiveSender.tab.url,
  });
  await controller.start();
  state.online = false;

  const failed = await controller.handle(autoTrackAt(3), archiveSender);
  assert.equal(failed.ok, false);
  assert.equal(failed.error, "unavailable");
  assert.equal(failed.queued, true, "the page is told the save will be sent later");
  assert.deepEqual(state.alarms.at(-1), [PENDING_PROGRESS_ALARM, { delayInMinutes: 1 }]);
  const stored = await privateDatabase.get(PRIVATE_RECORD_KEYS.pendingProgress);
  assert.equal(stored.entries.length, 1);
  assert.equal(stored.entries[0].accountId, "account-a");

  const reload = await controller.handle(
    { type: "TRACE_WORK_STATE_GET", workKey: "ffn:99200022" },
    archiveSender,
  );
  assert.equal(reload.waitingToSave, true, "a reloaded page still says the save is waiting");
  assert.equal(JSON.stringify(reload).includes("account-a"), false);
  await controller.retryPendingProgress();
  assert.deepEqual(state.alarms.at(-1), [PENDING_PROGRESS_ALARM, { delayInMinutes: 2 }],
    "a retry that still can't reach Trace backs off");

  const popup = await controller.handle(
    { type: "TRACE_POPUP_GET_STATE" },
    { ...popupSender, id: "trace-extension" },
  );
  assert.equal(popup.activeWorkWaitingToSave, true);
  await controller.retryPendingProgress();

  state.online = true;
  await controller.retryPendingProgress();
  assert.deepEqual(state.tracks, [3]);
  assert.equal(await privateDatabase.get(PRIVATE_RECORD_KEYS.pendingProgress), null);
  assert.equal(state.cleared.at(-1), PENDING_PROGRESS_ALARM);
  const after = await controller.handle(
    { type: "TRACE_WORK_STATE_GET", workKey: "ffn:99200022" },
    archiveSender,
  );
  assert.equal(Object.hasOwn(after, "waitingToSave"), false);
  assert.equal(after.state.entry.chapters.current, 3);
});

test("a later chapter saving drops the waiting save, and signing out drops the rest", async () => {
  const { controller, privateDatabase, state } = await pendingProgressController();
  await controller.start();
  state.online = false;
  assert.equal((await controller.handle(autoTrackAt(3), archiveSender)).queued, true);
  assert.equal((await controller.handle(autoTrackAt(2), archiveSender)).queued, true);
  assert.deepEqual(
    (await privateDatabase.get(PRIVATE_RECORD_KEYS.pendingProgress)).entries.map(({ progress }) => progress.current),
    [3],
    "the waiting save keeps the furthest chapter",
  );

  state.online = true;
  const later = await controller.handle(autoTrackAt(5), archiveSender);
  assert.equal(later.ok, true);
  await controller.retryPendingProgress();
  assert.deepEqual(state.tracks, [5], "chapter 3 is never sent after chapter 5");
  assert.equal(await privateDatabase.get(PRIVATE_RECORD_KEYS.pendingProgress), null);

  state.online = false;
  assert.equal((await controller.handle(autoTrackAt(7), archiveSender)).queued, true);
  await controller.handle({ type: "TRACE_SESSION_ACTION", action: "disconnect" }, popupSender);
  assert.equal(await privateDatabase.get(PRIVATE_RECORD_KEYS.pendingProgress), null);
  state.online = true;
  await controller.retryPendingProgress();
  assert.deepEqual(state.tracks, [5]);
});

test("manual saves and refusals aren't kept for later", async () => {
  const { controller, privateDatabase, state } = await pendingProgressController();
  await controller.start();
  state.online = false;
  const quickAdd = await controller.handle({ ...autoTrackAt(3), type: "TRACE_QUICK_ADD" }, archiveSender);
  assert.equal(quickAdd.ok, false);
  assert.equal(Object.hasOwn(quickAdd, "queued"), false);
  assert.equal(await privateDatabase.get(PRIVATE_RECORD_KEYS.pendingProgress), null);
});

/** Moves the clock past the Library's 30-second refresh, so the next check reads it again. */
async function later(run) {
  const realNow = Date.now;
  Date.now = () => realNow() + 60_000;
  try {
    return await run();
  } finally {
    Date.now = realNow;
  }
}

async function queuedWhileInLibrary(options) {
  const harness = await pendingProgressController(options);
  const { controller, state } = harness;
  await controller.start();
  state.chapters = 2;
  // The extension already holds the story at chapter 2.
  await controller.handle({ type: "TRACE_WORK_STATE_GET", workKey: "ffn:99200022" }, archiveSender);
  state.online = false;
  assert.equal((await controller.handle(autoTrackAt(5), archiveSender)).queued, true);
  return harness;
}

test("the page hears when a waiting save is sent", async () => {
  const { controller, privateDatabase, state } = await queuedWhileInLibrary({ popupTabUrl: archiveSender.tab.url });
  const stored = await privateDatabase.get(PRIVATE_RECORD_KEYS.pendingProgress);
  await privateDatabase.put(PRIVATE_RECORD_KEYS.pendingProgress, {
    ...stored, entries: stored.entries.map((entry) => ({ ...entry, queuedAt: entry.queuedAt - 3_500_000 })),
  });
  state.online = true;
  await later(() => controller.retryPendingProgress());
  assert.deepEqual(state.tracks, [5]);
  assert.match(state.trackQueries[0], /^\?kept_for=3[0-5]\d\d$/);
  const [tabId, message] = state.pageMessages.at(-1);
  assert.equal(tabId, 7);
  assert.equal(message.type, "TRACE_AUTO_TRACK_WAITING_CLEARED");
  assert.equal(message.workKey, "ffn:99200022");
  assert.equal(message.state.entry.chapters.current, 5);
});

test("a story removed from the Library isn't saved again", async () => {
  const { controller, privateDatabase, state } = await queuedWhileInLibrary({ popupTabUrl: archiveSender.tab.url });
  state.online = true;
  state.removed = true;
  await later(() => controller.retryPendingProgress());
  assert.deepEqual(state.tracks, [], "a removed story is never added back");
  assert.equal(await privateDatabase.get(PRIVATE_RECORD_KEYS.pendingProgress), null);
  assert.equal(state.pageMessages.at(-1)[1].state, null, "the page stops saying it will save");
});

test("a waiting save Trace already has, or that a change elsewhere replaced, isn't sent", async () => {
  const { controller, privateDatabase, state } = await queuedWhileInLibrary();
  state.online = true;
  state.chapters = 6;
  await later(() => controller.retryPendingProgress());
  assert.deepEqual(state.tracks, [], "Trace is already past chapter 5");
  assert.equal(await privateDatabase.get(PRIVATE_RECORD_KEYS.pendingProgress), null);

  const second = await queuedWhileInLibrary();
  second.state.online = true;
  second.state.status = "PAUSED";
  await later(() => second.controller.retryPendingProgress());
  assert.deepEqual(second.state.tracks, [], "the status changed in Trace since, so chapter 5 isn't sent");
  assert.equal(await second.privateDatabase.get(PRIVATE_RECORD_KEYS.pendingProgress), null);
});

test("a manual status or progress change drops the story's waiting save", async () => {
  const { controller, privateDatabase, state } = await queuedWhileInLibrary();
  await controller.handle({
    type: "TRACE_SET_READER_STATUS",
    payload: {
      workKey: "ffn:99200022",
      entryId: "00000000-0000-4000-8000-000000000321",
      status: "PAUSED",
    },
  }, { ...archiveSender, frameId: 0 });
  assert.equal(await privateDatabase.get(PRIVATE_RECORD_KEYS.pendingProgress), null);
  state.online = true;
  await later(() => controller.retryPendingProgress());
  assert.deepEqual(state.tracks, []);
});

test("chapter 1's end leaves a later chapter waiting", async () => {
  const { controller, privateDatabase, state } = await pendingProgressController();
  await controller.start();
  state.online = false;
  assert.equal((await controller.handle(autoTrackAt(5), archiveSender)).queued, true);
  state.online = true;
  const response = await controller.handle({
    type: "TRACE_SET_READER_STATUS",
    payload: {
      workKey: "ffn:99200022",
      entryId: "00000000-0000-4000-8000-000000000321",
      status: "READING",
      progress: { unit: "CHAPTER", value: 1, total: 12 },
      onlyFromStart: true,
    },
  }, { ...archiveSender, frameId: 0 });
  assert.equal(response.error, "stale");
  assert.deepEqual(
    (await privateDatabase.get(PRIVATE_RECORD_KEYS.pendingProgress))?.entries.map(({ progress }) => progress.current),
    [5],
  );
  await later(() => controller.retryPendingProgress());
  assert.deepEqual(state.tracks, [5]);
});

test("a save this extension confirmed isn't taken for a change elsewhere", async () => {
  const { controller, privateDatabase, state } = await queuedWhileInLibrary();
  // Back online, chapter 4 saves; chapter 5 still waits and is sent next.
  state.online = true;
  state.tracks.length = 0;
  const saved = await controller.handle(autoTrackAt(4), archiveSender);
  assert.equal(saved.ok, true);
  assert.notEqual(await privateDatabase.get(PRIVATE_RECORD_KEYS.pendingProgress), null);
  await later(() => controller.retryPendingProgress());
  assert.deepEqual(state.tracks, [4, 5]);
});

function largeLibraryController({ libraryCount, olderApi = false }) {
  const paths = [];
  const entryId = "00000000-0000-4000-8000-000000000789";
  const controller = installTestRuntime({
    mode: "kernel",
    databaseFactory: new IDBFactory(),
    runtime: {
      onMessage: { addListener() {} },
      async getPlatformInfo() {
        return { os: "ios" };
      },
      async sendNativeMessage(message) {
        return message.type === "TRACE_IOS_AUTH_TOKEN_REQUEST"
          ? nativeCredentialResponse()
          : { ok: true };
      },
    },
    tabs: {
      async query() {
        return [];
      },
      async sendMessage() {
        assert.fail("iOS credentials must not come from a browser tab");
      },
    },
    storageArea: new PromiseStorageArea(),
    storageMode: "promise",
    fetch: async (url) => {
      const { pathname, searchParams } = new URL(url);
      paths.push(searchParams.size ? `${pathname}?${searchParams}` : pathname);
      if (pathname === "/api/extension/account") {
        return new Response(JSON.stringify({
          account_id: "account-a",
          pro: true,
          library_count: libraryCount,
        }), { status: 200 });
      }
      if (pathname === "/api/extension/library-overlay") {
        return new Response(JSON.stringify({
          success: true,
          data: {
            entries: { "ao3:99800123": { status: "READING" } },
            workPreferences: {},
            syncVersion: "2026-07-20T20:45:00.000Z",
          },
        }), { status: 200 });
      }
      if (pathname === "/api/extension/library-overlay/entries") {
        if (olderApi) return new Response(JSON.stringify({ error: "API route not found" }), { status: 404 });
        return new Response(JSON.stringify({
          success: true,
          data: {
            entries: searchParams.get("work_keys").split(",").includes("ao3:99800124")
              ? { "ao3:99800124": { status: "COMPLETED", entryId } }
              : {},
            syncVersion: "2026-07-20T20:45:00.000Z",
          },
        }), { status: 200 });
      }
      return new Response("", { status: 404 });
    },
    apiBase: "https://api.tracefiction.com",
    webOrigin: "https://www.tracefiction.com",
    randomId: () => "large-library-id",
  });
  return { controller, paths, entryId };
}

const archiveListSender = { frameId: 0, tab: { url: "https://archiveofourown.org/works" } };

test("a Library larger than the overlay has the page's missing stories filled in by name", async () => {
  const { controller, paths, entryId } = largeLibraryController({ libraryCount: 12_000 });
  await controller.start();
  const response = await controller.handle({
    type: "TRACE_ACCOUNT_PROJECTION_GET",
    workKeys: ["ao3:99800123", "ao3:99800124", "ao3:99800125"],
  }, archiveListSender);
  assert.equal(response.ok, true);
  assert.equal(response.projection.entries["ao3:99800123"].status, "READING");
  assert.equal(response.projection.entries["ao3:99800124"].status, "COMPLETED");
  assert.equal(response.projection.entries["ao3:99800124"].entryId, entryId);
  assert.equal(response.projection.entries["ao3:99800125"], undefined);
  assert.deepEqual(
    paths.filter((path) => path.startsWith("/api/extension/library-overlay/entries")),
    ["/api/extension/library-overlay/entries?work_keys=ao3%3A99800124%2Cao3%3A99800125"],
    "only the stories the overlay does not hold",
  );

  const again = await controller.handle({
    type: "TRACE_ACCOUNT_PROJECTION_GET",
    workKeys: ["ao3:99800124"],
  }, archiveListSender);
  assert.equal(again.projection.entries["ao3:99800124"].status, "COMPLETED");
  assert.equal(
    paths.filter((path) => path.startsWith("/api/extension/library-overlay/entries")).length,
    1,
    "the answer is kept for a moment",
  );
});

test("a Library the overlay holds whole is never asked about by name", async () => {
  const { controller, paths } = largeLibraryController({ libraryCount: 300 });
  await controller.start();
  const response = await controller.handle({
    type: "TRACE_ACCOUNT_PROJECTION_GET",
    workKeys: ["ao3:99800123", "ao3:99800124"],
  }, archiveListSender);
  assert.equal(response.ok, true);
  assert.equal(response.projection.entries["ao3:99800124"], undefined);
  assert.equal(paths.some((path) => path.startsWith("/api/extension/library-overlay/entries")), false);
});

test("an API without the by-name read is asked once, and the page still shows the overlay", async () => {
  const { controller, paths } = largeLibraryController({ libraryCount: 12_000, olderApi: true });
  await controller.start();
  for (const workKeys of [["ao3:99800123", "ao3:99800124"], ["ao3:99800125"], ["ao3:99800126"]]) {
    const response = await controller.handle({ type: "TRACE_ACCOUNT_PROJECTION_GET", workKeys }, archiveListSender);
    assert.equal(response.ok, true);
  }
  assert.equal(
    paths.filter((path) => path.startsWith("/api/extension/library-overlay/entries")).length,
    1,
  );
});
