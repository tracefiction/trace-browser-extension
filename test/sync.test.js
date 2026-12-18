const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { JSDOM } = require("jsdom");

const SYNC_JS_PATH = path.join(
  __dirname,
  "..",
  "Shared (Extension)",
  "Resources",
  "sync.js",
);

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

function plainJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function tokenRequestMessages(h) {
  return plainJson(
    h.postedMessages.filter(
      (item) => item?.data?.type === "TRACE_FICTION_TOKEN_REQUEST",
    ),
  );
}

function nonTokenRequestMessages(h) {
  return plainJson(
    h.postedMessages.filter(
      (item) =>
        item?.data?.type !== "TRACE_FICTION_TOKEN_REQUEST" &&
        item?.data?.type !== "TRACE_EXTENSION_STATUS_READY",
    ),
  );
}

function statusReadyMessages(h) {
  return plainJson(
    h.postedMessages.filter(
      (item) => item?.data?.type === "TRACE_EXTENSION_STATUS_READY",
    ),
  );
}

function createSyncHarness(
  origin = "https://tracefiction.com",
  { sendMessageImpl, sessionMode = "legacy", runtimeId = "trace-test-extension" } = {},
) {
  const js = fs.readFileSync(SYNC_JS_PATH, "utf8");
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: origin,
    runScripts: "outside-only",
    contentType: "text/html",
  });
  const messages = [];
  const postedMessages = [];
  const consoleErrors = [];
  const originalPostMessage = dom.window.postMessage.bind(dom.window);
  dom.window.postMessage = (data, targetOrigin, transfer) => {
    postedMessages.push({ data, targetOrigin });
    return originalPostMessage(data, targetOrigin, transfer);
  };
  let onRuntimeMessage = null;
  const context = {
    console: {
      ...console,
      error(...args) {
        consoleErrors.push(args);
      },
    },
    window: dom.window,
    document: dom.window.document,
    self: dom.window,
    chrome: {
      runtime: {
        id: runtimeId,
        sendMessage(message, callback) {
          messages.push(message);
          if (sendMessageImpl) return sendMessageImpl(message, callback);
          if (typeof callback === "function") callback(undefined);
        },
        onMessage: {
          addListener(fn) {
            onRuntimeMessage = fn;
          },
        },
      },
    },
    browser: undefined,
    TRACE_SESSION_MODE: sessionMode,
    globalThis: null,
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(js, context);
  return {
    window: dom.window,
    messages,
    postedMessages,
    consoleErrors,
    emitRuntimeMessage(message, sender = {}, sendResponse = () => {}) {
      return onRuntimeMessage?.(message, sender, sendResponse);
    },
  };
}

function dispatchPageMessage(h, data, origin = "https://tracefiction.com") {
  h.window.dispatchEvent(
    new h.window.MessageEvent("message", {
      data,
      origin,
      source: h.window,
    }),
  );
}

function createFirstInstallHarness({
  url = "https://tracefiction.com/?activation=extension-installed",
  sessionMode = "kernel",
  authState = "signed_out",
} = {}) {
  return createSyncHarness(url, {
    sessionMode,
    sendMessageImpl(message, callback) {
      if (message.type === "TRACE_EXTENSION_STATUS_QUERY") {
        callback?.({
          installed: true,
          connected: false,
          authState,
        });
      } else if (message.type === "TRACE_SESSION_ACTION") {
        callback?.({
          ok: true,
          snapshot: {
            state: "connected",
            reason: "none",
            canExecuteAuthenticated: true,
          },
        });
      }
    },
  });
}

test("sync forwards same-origin TRACE_FICTION_TOKEN", async () => {
  const h = createSyncHarness();
  h.window.dispatchEvent(
    new h.window.MessageEvent("message", {
      data: { type: "TRACE_FICTION_TOKEN", token: "abc123" },
      origin: "https://tracefiction.com",
      source: h.window,
    }),
  );
  await flush();

  assert.deepEqual(plainJson(h.messages), [
    { type: "TRACE_AUTH_UPDATE", token: "abc123" },
  ]);
});

test("sync requests a token on ready and lifecycle events", async () => {
  const h = createSyncHarness();

  const grantRequests = tokenRequestMessages(h);
  assert.deepEqual(grantRequests, [
    {
      data: {
        type: "TRACE_FICTION_TOKEN_REQUEST",
        reason: "sync_ready",
        at: grantRequests[0].data.at,
      },
      targetOrigin: "https://tracefiction.com",
    },
  ]);

  h.postedMessages.length = 0;
  h.window.dispatchEvent(new h.window.Event("pageshow"));
  await flush();

  assert.deepEqual(tokenRequestMessages(h), [
    {
      data: {
        type: "TRACE_FICTION_TOKEN_REQUEST",
        reason: "pageshow",
        at: h.postedMessages[0].data.at,
      },
      targetOrigin: "https://tracefiction.com",
    },
  ]);
});

function credentialGrantRequestMessages(h) {
  return tokenRequestMessages(h).filter(
    (item) => item.data.reason === "credential_grant",
  );
}

test("sync answers a credential grant only for its own request", async () => {
  const h = createSyncHarness("https://tracefiction.com", { sessionMode: "kernel" });
  assert.deepEqual(credentialGrantRequestMessages(h), []);
  const responses = [];

  assert.equal(
    h.emitRuntimeMessage(
      {
        type: "TRACE_CREDENTIAL_GRANT_REQUEST",
        protocolVersion: 1,
        requestId: "grant-1",
        purpose: "connect",
      },
      {},
      (response) => responses.push(response),
    ),
    true,
  );
  const explicitRequests = credentialGrantRequestMessages(h);
  assert.deepEqual(explicitRequests, [
    {
      data: {
        type: "TRACE_FICTION_TOKEN_REQUEST",
        reason: "credential_grant",
        at: explicitRequests[0].data.at,
        protocolVersion: 1,
        requestId: "grant-1",
      },
      targetOrigin: "https://tracefiction.com",
    },
  ]);

  h.window.dispatchEvent(
    new h.window.MessageEvent("message", {
      data: {
        type: "TRACE_FICTION_TOKEN",
        token: "wrong-token",
        protocolVersion: 1,
        requestId: "other-grant",
      },
      origin: "https://tracefiction.com",
    }),
  );
  assert.deepEqual(responses, []);
  h.window.dispatchEvent(
    new h.window.MessageEvent("message", {
      data: {
        type: "TRACE_FICTION_TOKEN",
        token: "current-token",
        protocolVersion: 1,
        requestId: "grant-1",
      },
      origin: "https://tracefiction.com",
    }),
  );
  assert.deepEqual(plainJson(responses), [
    { ok: true, requestId: "grant-1", token: "current-token" },
  ]);
  assert.deepEqual(h.messages, []);
});

test("sync asks a loaded page once whether it is signed in", async () => {
  const h = createSyncHarness("https://tracefiction.com", { sessionMode: "kernel" });
  h.window.dispatchEvent(new h.window.Event("pageshow"));
  h.window.dispatchEvent(new h.window.Event("focus"));
  await flush();
  const requests = tokenRequestMessages(h);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].data.reason, "sync_ready");
  assert.equal(Object.hasOwn(requests[0].data, "requestId"), false);
  assert.deepEqual(h.messages, []);
});

test("sync passes a ready signal but never the page token", async () => {
  const h = createSyncHarness("https://tracefiction.com", { sessionMode: "kernel" });
  dispatchPageMessage(h, { type: "TRACE_FICTION_TOKEN", token: null });
  dispatchPageMessage(h, { type: "TRACE_FICTION_TOKEN", token: "   " });
  dispatchPageMessage(h, { type: "TRACE_FICTION_TOKEN", token: "ambient-token" }, "https://evil.example");
  await flush();
  assert.deepEqual(h.messages, []);

  dispatchPageMessage(h, { type: "TRACE_FICTION_TOKEN", token: "ambient-token" });
  await flush();
  assert.deepEqual(plainJson(h.messages), [{ type: "TRACE_WEB_READY" }]);
  assert.equal(JSON.stringify(h.messages).includes("ambient-token"), false);
});

test("sync asks again after the page signs in", async () => {
  const h = createSyncHarness("https://tracefiction.com", { sessionMode: "kernel" });
  const responses = [];
  h.emitRuntimeMessage(
    {
      type: "TRACE_CREDENTIAL_GRANT_REQUEST",
      protocolVersion: 1,
      requestId: "grant-early",
      purpose: "connect",
    },
    {},
    (response) => responses.push(response),
  );
  assert.equal(credentialGrantRequestMessages(h).length, 1);

  dispatchPageMessage(h, { type: "TRACE_FICTION_TOKEN", token: "ambient-token" });
  const repeated = credentialGrantRequestMessages(h);
  assert.equal(repeated.length, 2);
  assert.equal(repeated[1].data.requestId, "grant-early");
  assert.deepEqual(responses, [], "an uncorrelated token never answers a grant");

  dispatchPageMessage(h, {
    type: "TRACE_FICTION_TOKEN",
    token: "current-token",
    protocolVersion: 1,
    requestId: "grant-early",
  });
  assert.deepEqual(plainJson(responses), [
    { ok: true, requestId: "grant-early", token: "current-token" },
  ]);
});

test("legacy mode never sends the ready signal", async () => {
  const h = createSyncHarness();
  dispatchPageMessage(h, { type: "TRACE_FICTION_TOKEN", token: "legacy-token" });
  await flush();
  assert.equal(h.messages.some((message) => message.type === "TRACE_WEB_READY"), false);
});

test("sync ignores unrelated or cross-origin messages", () => {
  const h = createSyncHarness();
  h.window.dispatchEvent(
    new h.window.MessageEvent("message", {
      data: { type: "TRACE_FICTION_TOKEN", token: "abc123" },
      origin: "https://evil.example",
      source: h.window,
    }),
  );
  h.window.postMessage({ type: "OTHER_EVENT", token: "abc123" }, "https://tracefiction.com");

  assert.deepEqual(h.messages, []);
});

test("sync suppresses transient Safari stale-tab sendMessage errors", async () => {
  const h = createSyncHarness("https://tracefiction.com", {
    sendMessageImpl() {
      throw new Error("Invalid call to runtime.sendMessage(). Tab not found.");
    },
  });

  h.window.dispatchEvent(
    new h.window.MessageEvent("message", {
      data: { type: "TRACE_FICTION_TOKEN", token: "abc123" },
      origin: "https://tracefiction.com",
      source: h.window,
    }),
  );
  await flush();

  assert.deepEqual(h.consoleErrors, []);
});

test("sync suppresses async sendMessage rejections", async () => {
  const h = createSyncHarness("https://tracefiction.com", {
    sendMessageImpl() {
      return Promise.reject(new Error("Extension context invalidated."));
    },
  });

  h.window.dispatchEvent(
    new h.window.MessageEvent("message", {
      data: { type: "TRACE_FICTION_TOKEN", token: "abc123" },
      origin: "https://tracefiction.com",
      source: h.window,
    }),
  );
  await flush();

  assert.deepEqual(h.consoleErrors, []);
});

test("sync answers status requests with sanitised state", async () => {
  const h = createSyncHarness("https://tracefiction.com", {
    sendMessageImpl(message, callback) {
      callback?.({
        installed: true,
        connected: true,
        authState: "connected",
        lastTokenSyncAt: Date.parse("2026-05-01T12:00:00.000Z"),
        firstSaveSeen: true,
        browserKind: "chrome",
        capabilities: { firstStoryAdd: true },
        lastArchiveSeenAt: Date.parse("2026-05-01T12:01:00.987Z"),
        lastArchiveHostKind: "ao3",
        lastArchiveActionAt: Date.parse("2026-05-01T12:02:00.987Z"),
        lastArchiveActionKind: "quick_add",
        lastArchiveErrorKind: "permission",
        authToken: "token-should-not-leak",
        userId: "user-should-not-leak",
        url: "https://archiveofourown.org/works/99800001",
        privateTags: ["private"],
        rating: "private",
        notes: "private note",
        rawError: "raw parser error",
        collectionData: { id: "collection-1" },
        storyData: { title: "should not leak" },
      });
    },
  });

  h.window.dispatchEvent(
    new h.window.MessageEvent("message", {
      data: { type: "TRACE_EXTENSION_STATUS_REQUEST", nonce: "nonce-1" },
      origin: "https://tracefiction.com",
      source: h.window,
    }),
  );
  await flush();

  assert.deepEqual(plainJson(h.messages), [
    { type: "TRACE_EXTENSION_STATUS_QUERY", nonce: "nonce-1" },
  ]);
  assert.deepEqual(nonTokenRequestMessages(h), [
    {
      data: {
        type: "TRACE_EXTENSION_STATUS_RESPONSE",
        nonce: "nonce-1",
        state: {
          installed: true,
          connected: true,
          authState: "connected",
          lastTokenSyncAt: Date.parse("2026-05-01T12:00:00.000Z"),
          firstSaveSeen: true,
          browserKind: "chrome",
          capabilities: { lookOnlyOpen: true, firstStoryAdd: true },
          lastArchiveSeenAt: Date.parse("2026-05-01T12:01:00.987Z"),
          lastArchiveHostKind: "ao3",
          lastArchiveActionAt: Date.parse("2026-05-01T12:02:00.987Z"),
          lastArchiveActionKind: "quick_add",
          lastArchiveErrorKind: "permission",
        },
      },
      targetOrigin: "https://tracefiction.com",
    },
  ]);
});

test("first install connects with an empty or full library", async () => {
  const statusHarness = createFirstInstallHarness();
  dispatchPageMessage(statusHarness, {
    type: "TRACE_EXTENSION_STATUS_REQUEST",
    nonce: "install-connect",
  });
  await flush();
  assert.deepEqual(plainJson(statusHarness.messages), [
    { type: "TRACE_EXTENSION_STATUS_QUERY", nonce: "install-connect" },
    { type: "TRACE_SESSION_ACTION", action: "connect" },
  ]);

  const readyHarness = createFirstInstallHarness();
  dispatchPageMessage(readyHarness, {
    type: "TRACE_EXTENSION_FIRST_INSTALL_READY",
    protocolVersion: 1,
  });
  await flush();
  assert.equal(readyHarness.messages[0].type, "TRACE_EXTENSION_STATUS_QUERY");
  assert.match(
    readyHarness.messages[0].nonce,
    /^first-install-[a-z0-9]+-[a-z0-9]+$/,
  );
  assert.deepEqual(plainJson(readyHarness.messages[1]), {
    type: "TRACE_SESSION_ACTION",
    action: "connect",
  });
});

test("first install reconnects a kept session at most once", async () => {
  const h = createFirstInstallHarness({ authState: "reconnect_required" });
  for (const nonce of ["install-reconnect-1", "install-reconnect-2"]) {
    dispatchPageMessage(h, {
      type: "TRACE_EXTENSION_STATUS_REQUEST",
      nonce,
    });
    await flush();
  }
  assert.deepEqual(
    plainJson(
      h.messages.filter((message) => message.type === "TRACE_SESSION_ACTION"),
    ),
    [{ type: "TRACE_SESSION_ACTION", action: "reconnect" }],
  );
});

test("first install needs Trace's setup page and a clean message", async () => {
  const invalidReadyCases = [
    {
      h: createFirstInstallHarness(),
      origin: "https://evil.example",
      data: {
        type: "TRACE_EXTENSION_FIRST_INSTALL_READY",
        protocolVersion: 1,
      },
    },
    {
      h: createFirstInstallHarness(),
      origin: "https://tracefiction.com",
      data: {
        type: "TRACE_EXTENSION_FIRST_INSTALL_READY",
        protocolVersion: 1,
        token: "must-not-be-accepted",
      },
    },
    {
      h: createFirstInstallHarness({ url: "https://tracefiction.com/library" }),
      origin: "https://tracefiction.com",
      data: {
        type: "TRACE_EXTENSION_FIRST_INSTALL_READY",
        protocolVersion: 1,
      },
    },
  ];
  for (const item of invalidReadyCases) {
    dispatchPageMessage(item.h, item.data, item.origin);
    await flush();
    assert.deepEqual(item.h.messages, []);
  }

  for (const h of [
    createFirstInstallHarness({ url: "https://tracefiction.com/library" }),
    createFirstInstallHarness({ sessionMode: "legacy" }),
  ]) {
    h.messages.length = 0;
    dispatchPageMessage(h, {
      type: "TRACE_EXTENSION_STATUS_REQUEST",
      nonce: "bounded-status",
    });
    await flush();
    assert.deepEqual(
      h.messages.filter((message) => message.type === "TRACE_SESSION_ACTION"),
      [],
    );
  }
});

test("sync drops invalid readiness without failing status", async () => {
  const h = createSyncHarness("https://tracefiction.com", {
    sendMessageImpl(message, callback) {
      callback?.({
        installed: true,
        connected: true,
        authState: "connected",
        lastArchiveSeenAt: "2026-05-01T12:01:00.987Z",
        lastArchiveHostKind: "archiveofourown.org",
        lastArchiveActionAt: Number.NaN,
        lastArchiveActionKind: "story_title",
        lastArchiveErrorKind: "raw_selector_failure",
      });
    },
  });

  h.window.dispatchEvent(
    new h.window.MessageEvent("message", {
      data: { type: "TRACE_EXTENSION_STATUS_REQUEST", nonce: "nonce-invalid" },
      origin: "https://tracefiction.com",
      source: h.window,
    }),
  );
  await flush();

  assert.deepEqual(nonTokenRequestMessages(h), [
    {
      data: {
        type: "TRACE_EXTENSION_STATUS_RESPONSE",
        nonce: "nonce-invalid",
        state: {
          installed: true,
          connected: true,
          authState: "connected",
          capabilities: { lookOnlyOpen: true },
        },
      },
      targetOrigin: "https://tracefiction.com",
    },
  ]);
});

test("sync ignores status requests without a non-empty nonce", async () => {
  const h = createSyncHarness();
  for (const nonce of [undefined, "", "   "]) {
    h.window.dispatchEvent(
      new h.window.MessageEvent("message", {
        data: { type: "TRACE_EXTENSION_STATUS_REQUEST", nonce },
        origin: "https://tracefiction.com",
        source: h.window,
      }),
    );
  }
  await flush();

  assert.deepEqual(h.messages, []);
  assert.deepEqual(nonTokenRequestMessages(h), []);
});

test("sync ignores cross-origin status requests", async () => {
  const h = createSyncHarness();
  h.window.dispatchEvent(
    new h.window.MessageEvent("message", {
      data: { type: "TRACE_EXTENSION_STATUS_REQUEST", nonce: "nonce-2" },
      origin: "https://evil.example",
      source: h.window,
    }),
  );
  await flush();

  assert.deepEqual(h.messages, []);
  assert.deepEqual(nonTokenRequestMessages(h), []);
});

test("sync forwards first-story adds and sanitises replies", async () => {
  const h = createSyncHarness("https://tracefiction.com", {
    sendMessageImpl(message, callback) {
      callback?.({
        ok: true,
        state: "saved",
        authToken: "token-should-not-leak",
        story: { title: "private" },
      });
    },
  });

  h.window.dispatchEvent(
    new h.window.MessageEvent("message", {
      data: {
        type: "TRACE_FIRST_STORY_ADD_REQUEST",
        nonce: "first-story-1",
        url: "https://archiveofourown.org/works/99800123",
      },
      origin: "https://tracefiction.com",
      source: h.window,
    }),
  );
  await flush();

  assert.deepEqual(plainJson(h.messages), [
    {
      type: "TRACE_FIRST_STORY_ADD",
      nonce: "first-story-1",
      url: "https://archiveofourown.org/works/99800123",
    },
  ]);
  assert.deepEqual(nonTokenRequestMessages(h), [
    {
      data: {
        type: "TRACE_FIRST_STORY_ADD_RESPONSE",
        nonce: "first-story-1",
        ok: true,
        state: "saved",
      },
      targetOrigin: "https://tracefiction.com",
    },
  ]);
});

test("sync returns sanitised first-story add failures", async () => {
  const h = createSyncHarness("https://tracefiction.com", {
    sendMessageImpl(message, callback) {
      callback?.({
        ok: false,
        error: "invalid_url",
        rawError: "do not leak",
      });
    },
  });

  h.window.dispatchEvent(
    new h.window.MessageEvent("message", {
      data: {
        type: "TRACE_FIRST_STORY_ADD_REQUEST",
        nonce: "first-story-2",
        url: "https://example.com/works/99800123",
      },
      origin: "https://tracefiction.com",
      source: h.window,
    }),
  );
  await flush();

  assert.deepEqual(plainJson(h.messages), [
    {
      type: "TRACE_FIRST_STORY_ADD",
      nonce: "first-story-2",
      url: "https://example.com/works/99800123",
    },
  ]);
  assert.deepEqual(nonTokenRequestMessages(h), [
    {
      data: {
        type: "TRACE_FIRST_STORY_ADD_RESPONSE",
        nonce: "first-story-2",
        ok: false,
        error: "invalid_url",
      },
      targetOrigin: "https://tracefiction.com",
    },
  ]);
});

test("sync passes on the site-permission error and hides others", async () => {
  const responses = [
    { ok: false, error: "permission_required", rawError: "private" },
    { ok: false, error: "internal_stack_trace" },
  ];
  const h = createSyncHarness("https://tracefiction.com", {
    sendMessageImpl(_message, callback) {
      callback?.(responses.shift());
    },
  });

  for (const nonce of ["permission-1", "permission-2"]) {
    h.window.dispatchEvent(
      new h.window.MessageEvent("message", {
        data: {
          type: "TRACE_FIRST_STORY_ADD_REQUEST",
          nonce,
          url: "https://archiveofourown.org/works/99800123",
        },
        origin: "https://tracefiction.com",
        source: h.window,
      }),
    );
    await flush();
  }

  assert.deepEqual(
    nonTokenRequestMessages(h).map((message) => message.data),
    [
      {
        type: "TRACE_FIRST_STORY_ADD_RESPONSE",
        nonce: "permission-1",
        ok: false,
        error: "permission_required",
      },
      {
        type: "TRACE_FIRST_STORY_ADD_RESPONSE",
        nonce: "permission-2",
        ok: false,
        error: "unknown_error",
      },
    ],
  );
});

test("sync ignores first-story add requests without nonce or URL", async () => {
  const h = createSyncHarness();

  for (const data of [
    { type: "TRACE_FIRST_STORY_ADD_REQUEST", nonce: "", url: "https://archiveofourown.org/works/99800123" },
    { type: "TRACE_FIRST_STORY_ADD_REQUEST", nonce: "first-story-3", url: "" },
  ]) {
    h.window.dispatchEvent(
      new h.window.MessageEvent("message", {
        data,
        origin: "https://tracefiction.com",
        source: h.window,
      }),
    );
  }
  await flush();

  assert.deepEqual(h.messages, []);
  assert.deepEqual(nonTokenRequestMessages(h), []);
});

test("sync returns unknown state if status messaging fails", async () => {
  const h = createSyncHarness("https://tracefiction.com", {
    sendMessageImpl() {
      throw new Error("permission denied");
    },
  });

  h.window.dispatchEvent(
    new h.window.MessageEvent("message", {
      data: { type: "TRACE_EXTENSION_STATUS_REQUEST", nonce: "nonce-3" },
      origin: "https://tracefiction.com",
      source: h.window,
    }),
  );
  await flush();

  assert.deepEqual(plainJson(h.messages), [
    { type: "TRACE_EXTENSION_STATUS_QUERY", nonce: "nonce-3" },
  ]);
  assert.deepEqual(nonTokenRequestMessages(h), [
    {
      data: {
        type: "TRACE_EXTENSION_STATUS_RESPONSE",
        nonce: "nonce-3",
        state: {
          installed: true,
          connected: false,
          authState: "unknown",
        },
      },
      targetOrigin: "https://tracefiction.com",
    },
  ]);
});

test("sync still reports unexpected runtime sendMessage failures", async () => {
  const h = createSyncHarness("https://tracefiction.com", {
    sendMessageImpl() {
      throw new Error("permission denied");
    },
  });

  h.window.dispatchEvent(
    new h.window.MessageEvent("message", {
      data: { type: "TRACE_FICTION_TOKEN", token: "abc123" },
      origin: "https://tracefiction.com",
      source: h.window,
    }),
  );
  await flush();

  assert.equal(h.consoleErrors.length, 1);
  assert.equal(h.consoleErrors[0][0], "[Trace Sync] Failed to update auth state");
  assert.match(h.consoleErrors[0][1].message, /permission denied/);
});

test("sync forwards library invalidation to the page", async () => {
  const h = createSyncHarness();

  h.emitRuntimeMessage({
    type: "TRACE_LIBRARY_INVALIDATED",
    reason: "quick_add",
    at: "2026-04-11T15:00:00.000Z",
  });
  await flush();

  assert.deepEqual(nonTokenRequestMessages(h), [
    {
      data: {
        type: "TRACE_LIBRARY_INVALIDATED",
        reason: "quick_add",
        at: "2026-04-11T15:00:00.000Z",
      },
      targetOrigin: "https://tracefiction.com",
    },
  ]);
});

test("sync announces readiness to the page once on load", async () => {
  const h = createSyncHarness();
  await flush();

  const announcements = statusReadyMessages(h);
  assert.equal(announcements.length, 1);
  assert.equal(announcements[0].targetOrigin, "https://tracefiction.com");
  assert.equal(typeof announcements[0].data.at, "number");
});

test("sync forwards status pushes sanitised", async () => {
  const h = createSyncHarness();

  h.emitRuntimeMessage({
    type: "TRACE_EXTENSION_STATUS_PUSH",
    state: {
      installed: true,
      connected: true,
      authState: "connected",
      firstSaveSeen: false,
      browserKind: "chrome",
      capabilities: { firstStoryAdd: true },
      token: "must not reach the page",
    },
    at: "2026-07-11T12:00:00.000Z",
  });
  await flush();

  const forwarded = nonTokenRequestMessages(h);
  assert.equal(forwarded.length, 1);
  assert.equal(forwarded[0].targetOrigin, "https://tracefiction.com");
  assert.equal(forwarded[0].data.type, "TRACE_EXTENSION_STATUS_UPDATE");
  assert.deepEqual(forwarded[0].data.state, {
    installed: true,
    connected: true,
    authState: "connected",
    firstSaveSeen: false,
    browserKind: "chrome",
    capabilities: { lookOnlyOpen: true, firstStoryAdd: true },
  });
  assert.equal(typeof forwarded[0].data.at, "number");
});

test("sync turns malformed status pushes into disconnected", async () => {
  const h = createSyncHarness();

  h.emitRuntimeMessage({
    type: "TRACE_EXTENSION_STATUS_PUSH",
    state: "garbage",
  });
  await flush();

  const forwarded = nonTokenRequestMessages(h);
  assert.equal(forwarded.length, 1);
  assert.deepEqual(forwarded[0].data.state, {
    installed: true,
    connected: false,
    authState: "unknown",
  });
});

test("sync relays AO3 History part requests and answers", async () => {
  const handoffID = "00000000-0000-4000-8000-0000000000aa";
  const h = createSyncHarness("https://tracefiction.com", {
    sessionMode: "kernel",
    sendMessageImpl(message, callback) {
      callback?.(message.part === 0 ? { ok: true, kind: "part", handoffID, partIndex: 0, text: "{\"items\":[]}" } : undefined);
    },
  });
  dispatchPageMessage(h, { type: "TRACE_WEB_HISTORY_REQUEST", requestId: "r1", handoffID, part: 0, extra: "dropped" });
  dispatchPageMessage(h, { type: "TRACE_WEB_HISTORY_RECEIVED", requestId: "r2", handoffID });
  dispatchPageMessage(h, { type: "TRACE_WEB_HISTORY_REQUEST", requestId: "r3", handoffID, part: 0 }, "https://evil.example");
  dispatchPageMessage(h, { type: "TRACE_WEB_HISTORY_REQUEST", handoffID, part: 0 });
  await flush();
  const relayed = plainJson(h.messages).filter((m) => m.type.startsWith("TRACE_WEB_HISTORY"));
  assert.deepEqual(relayed, [
    { type: "TRACE_WEB_HISTORY_REQUEST", handoffID, part: 0 },
    { type: "TRACE_WEB_HISTORY_RECEIVED", handoffID },
  ], "only same-origin requests with an id, and only their own fields");
  const answers = plainJson(h.postedMessages).map((m) => m.data).filter((d) => d.type === "TRACE_WEB_HISTORY_RESPONSE");
  assert.deepEqual(answers, [
    { type: "TRACE_WEB_HISTORY_RESPONSE", requestId: "r1", answer: { ok: true, kind: "part", handoffID, partIndex: 0, text: "{\"items\":[]}" } },
    { type: "TRACE_WEB_HISTORY_RESPONSE", requestId: "r2", answer: { ok: false, error: "history_handoff_unavailable" } },
  ]);
});

function postedOfType(h, type) {
  return plainJson(h.postedMessages.filter((item) => item?.data?.type === type));
}

test("status tells the Trace page it can ask for a reconnect", async () => {
  const h = createFirstInstallHarness({ url: "https://tracefiction.com/setup", authState: "connected" });
  dispatchPageMessage(h, { type: "TRACE_EXTENSION_STATUS_REQUEST", nonce: "cap-1" });
  await flush();
  const [response] = postedOfType(h, "TRACE_EXTENSION_STATUS_RESPONSE");
  assert.deepEqual(response.data.state.capabilities, { lookOnlyOpen: true, sessionReconnect: true });
});

test("status tells the Trace page a story can be opened just to look", async () => {
  const h = createSyncHarness("https://tracefiction.com", {
    sendMessageImpl(message, callback) {
      callback?.({ installed: true, connected: false, authState: "signed_out" });
    },
  });
  dispatchPageMessage(h, { type: "TRACE_EXTENSION_STATUS_REQUEST", nonce: "look-1" });
  h.emitRuntimeMessage({ type: "TRACE_EXTENSION_STATUS_PUSH", state: { installed: true, connected: false, authState: "signed_out" } });
  await flush();
  assert.deepEqual(postedOfType(h, "TRACE_EXTENSION_STATUS_RESPONSE").map((item) => item.data.state.capabilities), [{ lookOnlyOpen: true }]);
  assert.deepEqual(postedOfType(h, "TRACE_EXTENSION_STATUS_UPDATE").map((item) => item.data.state.capabilities), [{ lookOnlyOpen: true }]);
});

test("Reconnect runs Connect when signed out", async () => {
  const h = createFirstInstallHarness({ url: "https://tracefiction.com/setup", authState: "signed_out" });
  dispatchPageMessage(h, { type: "TRACE_EXTENSION_RECONNECT_REQUEST", nonce: "8d1f0c2e-1b2a-4c3d-9e8f-0a1b2c3d4e5f" });
  await flush();
  await flush();
  assert.equal(h.messages[0].type, "TRACE_EXTENSION_STATUS_QUERY");
  assert.deepEqual(plainJson(h.messages[1]), { type: "TRACE_SESSION_ACTION", action: "connect" });
  assert.deepEqual(
    postedOfType(h, "TRACE_EXTENSION_RECONNECT_RESPONSE").map((item) => item.data),
    [{ type: "TRACE_EXTENSION_RECONNECT_RESPONSE", nonce: "8d1f0c2e-1b2a-4c3d-9e8f-0a1b2c3d4e5f", ok: true }],
  );
});

test("Reconnect runs Reconnect when needed", async () => {
  const h = createFirstInstallHarness({ url: "https://tracefiction.com/setup", authState: "reconnect_required" });
  dispatchPageMessage(h, { type: "TRACE_EXTENSION_RECONNECT_REQUEST", nonce: "r-2" });
  await flush();
  await flush();
  assert.deepEqual(plainJson(h.messages[1]), { type: "TRACE_SESSION_ACTION", action: "reconnect" });
});

test("Reconnect ignores legacy mode, other sites and bad nonces", async () => {
  const legacy = createFirstInstallHarness({ url: "https://tracefiction.com/setup", sessionMode: "legacy" });
  dispatchPageMessage(legacy, { type: "TRACE_EXTENSION_RECONNECT_REQUEST", nonce: "r-3" });
  const kernel = createFirstInstallHarness({ url: "https://tracefiction.com/setup" });
  dispatchPageMessage(kernel, { type: "TRACE_EXTENSION_RECONNECT_REQUEST", nonce: "r-4" }, "https://evil.example");
  dispatchPageMessage(kernel, { type: "TRACE_EXTENSION_RECONNECT_REQUEST", nonce: "bad nonce!" });
  await flush();
  await flush();
  assert.deepEqual(plainJson(legacy.messages).filter((m) => m.type !== "TRACE_AUTH_UPDATE"), []);
  assert.deepEqual(plainJson(kernel.messages), []);
  assert.deepEqual(postedOfType(legacy, "TRACE_EXTENSION_RECONNECT_RESPONSE"), []);
  assert.deepEqual(postedOfType(kernel, "TRACE_EXTENSION_RECONNECT_RESPONSE"), []);
});

test("sync reports the extension gone when context is invalid", async () => {
  const h = createSyncHarness("https://tracefiction.com/setup", {
    sessionMode: "kernel",
    sendMessageImpl() {
      throw new Error("Extension context invalidated.");
    },
  });
  dispatchPageMessage(h, { type: "TRACE_EXTENSION_STATUS_REQUEST", nonce: "gone-1" });
  await flush();
  assert.deepEqual(
    postedOfType(h, "TRACE_EXTENSION_STATUS_RESPONSE").map((item) => item.data),
    [
      {
        type: "TRACE_EXTENSION_STATUS_RESPONSE",
        nonce: "gone-1",
        state: { installed: false, connected: false, authState: "unknown" },
      },
    ],
  );
  assert.deepEqual(h.consoleErrors, []);
});

test("sync reports the extension gone when runtime has no id", async () => {
  const h = createSyncHarness("https://tracefiction.com/setup", {
    sessionMode: "kernel",
    runtimeId: null,
  });
  dispatchPageMessage(h, { type: "TRACE_EXTENSION_STATUS_REQUEST", nonce: "gone-2" });
  await flush();
  assert.deepEqual(plainJson(h.messages).filter((m) => m.type === "TRACE_EXTENSION_STATUS_QUERY"), []);
  assert.deepEqual(
    postedOfType(h, "TRACE_EXTENSION_STATUS_RESPONSE").map((item) => item.data.state),
    [{ installed: false, connected: false, authState: "unknown" }],
  );
});
