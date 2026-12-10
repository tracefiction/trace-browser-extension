import assert from "node:assert/strict";
import test from "node:test";

import {
  AccountProjectionApi,
} from "../../.trace-build/extension-runtime/account-summary.mjs";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

test("account API fetches library overlay and summary with the token", async () => {
  const calls = [];
  const api = new AccountProjectionApi(async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith("/api/extension/library-overlay")) {
      return jsonResponse({
        success: true,
        data: {
          entries: { "ffn:99200022": { status: "READING" } },
          workPreferences: {},
          syncVersion: "2026-07-20T12:00:00.000Z",
        },
      });
    }
    return jsonResponse({
      account_id: "account-a",
      pro: true,
      library_count: 4,
      first_story_completed_at: "2026-07-19T12:00:00.000Z",
    });
  }, "https://api.tracefiction.com/");

  const result = await api.load("private-token");

  assert.equal(result.kind, "success");
  assert.equal(result.value.overlay.kind, "value");
  assert.deepEqual(result.value.summary, {
    kind: "value",
    value: {
      accountId: "account-a",
      value: { pro: true, libraryCount: 4, firstStoryCompleted: true },
    },
  });
  assert.deepEqual(calls.map(({ url }) => new URL(url).pathname).sort(), [
    "/api/extension/account",
    "/api/extension/library-overlay",
  ]);
  assert.ok(calls.every(({ options }) =>
    options.headers.Authorization === "Bearer private-token"
  ));
});

test("account API reads the Free Library size from the account", async () => {
  const summaryFor = async (account) => {
    const api = new AccountProjectionApi(async (url) =>
      url.endsWith("/api/extension/library-overlay")
        ? jsonResponse({ success: true, data: { entries: {}, workPreferences: {}, syncVersion: "2026-07-20T12:00:00.000Z" } })
        : jsonResponse({ account_id: "account-a", pro: false, library_count: 3, first_story_completed_at: null, ...account }),
    "https://api.tracefiction.com");
    return (await api.load("token")).value.summary.value.value;
  };

  assert.deepEqual(await summaryFor({ cap: { limit: 50, remaining: 47, over: false } }),
    { pro: false, libraryCount: 3, firstStoryCompleted: true, libraryLimit: 50 });
  for (const account of [{}, { cap: null }, { cap: {} }, { cap: { limit: 0 } }, { cap: { limit: "100" } }, { cap: { limit: 12.5 } }]) {
    assert.deepEqual(await summaryFor(account),
      { pro: false, libraryCount: 3, firstStoryCompleted: true });
  }
});

test("account API keeps a valid part when the other fails", async () => {
  const api = new AccountProjectionApi(async (url) => {
    if (url.endsWith("/api/extension/library-overlay")) throw new Error("offline");
    return jsonResponse({
      account_id: "account-a",
      pro: false,
      library_count: 0,
      first_story_completed_at: null,
    });
  }, "https://api.tracefiction.com");

  const result = await api.load("token");

  assert.equal(result.kind, "success");
  assert.deepEqual(result.value.overlay, { kind: "unavailable" });
  assert.equal(result.value.summary.kind, "value");
});

test("a 401 from either account request rejects the sign-in", async () => {
  const api = new AccountProjectionApi(async (url) =>
    url.endsWith("/api/extension/account")
      ? new Response("", { status: 401 })
      : jsonResponse({
          success: true,
          data: {
            entries: {},
            workPreferences: {},
            syncVersion: "2026-07-20T12:00:00.000Z",
          },
        })
  , "https://api.tracefiction.com");

  assert.deepEqual(await api.load("token"), { kind: "auth_rejected" });
});

test("account API gives up on a body that never finishes", async () => {
  const api = new AccountProjectionApi(async (_url, options) => {
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("{\"success\":true,"));
        options.signal.addEventListener("abort", () => controller.error(new Error("aborted")));
      },
    });
    return new Response(body, { status: 200 });
  }, "https://api.tracefiction.com", 20);

  const result = await api.load("private-token");

  assert.equal(result.kind, "unavailable");
});

test("account API reads the server's Keep a Copy switch", async () => {
  const summaryFor = async (account) => {
    const api = new AccountProjectionApi(async (url) =>
      url.endsWith("/api/extension/library-overlay")
        ? jsonResponse({ success: true, data: { entries: {}, workPreferences: {}, syncVersion: "2026-07-20T12:00:00.000Z" } })
        : jsonResponse({ account_id: "account-a", pro: false, library_count: 3, first_story_completed_at: null, ...account }),
    "https://api.tracefiction.com");
    return (await api.load("token")).value.summary.value.value;
  };

  assert.deepEqual(await summaryFor({ features: { keep_a_copy: true } }),
    { pro: false, libraryCount: 3, firstStoryCompleted: true, keepACopy: true });
  for (const account of [{}, { features: null }, { features: {} }, { features: { keep_a_copy: false } }, { features: { keep_a_copy: "true" } }, { features: { keep_a_copy: 1 } }]) {
    assert.deepEqual(await summaryFor(account),
      { pro: false, libraryCount: 3, firstStoryCompleted: true });
  }
});

test("account API reads the server's Keep a Copy filters switch", async () => {
  const summaryFor = async (account) => {
    const api = new AccountProjectionApi(async (url) =>
      url.endsWith("/api/extension/library-overlay")
        ? jsonResponse({ success: true, data: { entries: {}, workPreferences: {}, syncVersion: "2026-07-20T12:00:00.000Z" } })
        : jsonResponse({ account_id: "account-a", pro: false, library_count: 3, first_story_completed_at: null, ...account }),
    "https://api.tracefiction.com");
    return (await api.load("token")).value.summary.value.value;
  };

  assert.deepEqual(await summaryFor({ features: { keep_a_copy: true, keep_a_copy_filters: true } }),
    { pro: false, libraryCount: 3, firstStoryCompleted: true, keepACopy: true, keepACopyFilters: true });
  for (const features of [{ keep_a_copy: true }, { keep_a_copy: true, keep_a_copy_filters: false }, { keep_a_copy: true, keep_a_copy_filters: "true" }]) {
    assert.deepEqual(await summaryFor({ features }),
      { pro: false, libraryCount: 3, firstStoryCompleted: true, keepACopy: true });
  }
});
