import assert from "node:assert/strict";
import test from "node:test";

import {
  LARGE_LIBRARY_FROM,
  OverlayLookup,
  OverlayLookupApi,
  overlayMayBeIncomplete,
} from "../../.trace-build/extension-runtime/overlay-lookup.mjs";

const API = "https://api.trace.test";
const SCOPE = Object.freeze({ accountId: "account-a", epoch: 1 });
const ENTRY_ID = "00000000-0000-4000-8000-000000000456";
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const savedEntry = (overrides = {}) => ({
  status: "PLANNING",
  readerStatus: "PLANNING",
  canonicalReaderStatus: "SAVED",
  entryId: ENTRY_ID,
  ...overrides,
});
const answered = (entries = {}, workPreferences) => ({
  success: true,
  data: {
    entries,
    ...(workPreferences ? { workPreferences } : {}),
    syncVersion: "2026-07-19T12:00:00.000Z",
  },
});

function apiAnswering(answer) {
  const requests = [];
  const api = new OverlayLookupApi(async (url, init) => {
    requests.push({ url: String(url), init });
    return answer(String(url), init);
  }, `${API}/`);
  return { api, requests };
}

function accountData({ libraryCount = 12_000, stored = {} } = {}) {
  return Object.freeze({
    version: 1,
    scope: SCOPE,
    summary: { pro: true, libraryCount, firstStoryCompleted: true },
    overlay: { entries: stored, workPreferences: {}, syncVersion: "2026-07-15T12:00:00.000Z" },
    capacityRecovery: null,
  });
}

function harness(answer) {
  const state = { scope: SCOPE, revision: 1, stories: new Map(), now: 1_000_000, asked: [] };
  const lookup = new OverlayLookup({
    session: {
      publicationScope: () => state.scope,
      async executeAuthenticated(effect) {
        const result = await effect("credential");
        return result.kind === "success"
          ? { kind: "published", value: result.value }
          : result.kind === "auth_rejected"
            ? { kind: "auth_rejected", recovery: "reconnect_required" }
            : { kind: "unavailable" };
      },
    },
    api: {
      async read(_credential, workKeys) {
        state.asked.push([...workKeys]);
        return { kind: "success", value: await answer(workKeys, state) };
      },
    },
    revision: () => state.revision,
    storyRevision: (key) => state.stories.get(key) ?? 0,
    clock: { now: () => state.now },
  });
  return { lookup, state };
}

const found = (entries, workPreferences = {}) => ({ kind: "answered", entries, workPreferences });

test("the read names the stories and sends only the sign-in", async () => {
  const { api, requests } = apiAnswering(() => json(answered()));
  const result = await api.read("credential", ["ao3:99804521", "ffn:99800981"]);
  assert.deepEqual(result, {
    kind: "success",
    value: { kind: "answered", entries: {}, workPreferences: {} },
  });
  const [{ url, init }] = requests;
  assert.equal(url, `${API}/api/extension/library-overlay/entries?work_keys=ao3:99804521,ffn:99800981`);
  assert.deepEqual([...new URL(url).searchParams.keys()], ["work_keys"]);
  assert.equal(init.method, "GET");
  assert.equal(init.cache, "no-store");
  assert.deepEqual(init.headers, { Authorization: "Bearer credential" });
  assert.ok(init.signal instanceof AbortSignal);
});

test("the read refuses to send a key list the server would refuse", async () => {
  const { api, requests } = apiAnswering(() => json(answered()));
  const fiftyOne = Array.from({ length: 51 }, (_, index) => `ao3:${index + 1}`);
  for (const keys of [[], fiftyOne, ["ao3:1", "ao3:1"], ["ao3:0"], ["tumblr:1"], ["ao3:1,ao3:2"]]) {
    assert.deepEqual(await api.read("credential", keys), {
      kind: "success",
      value: { kind: "unavailable" },
    }, JSON.stringify(keys));
  }
  assert.equal(requests.length, 0);
});

test("the read passes on a refused sign-in and names a missing read and a slow-down", async () => {
  for (const status of [401, 403]) {
    const { api } = apiAnswering(() => json({ error: "no" }, status));
    assert.deepEqual(await api.read("credential", ["ao3:1"]), { kind: "auth_rejected" });
  }
  for (const [status, kind] of [[404, "route_missing"], [429, "rate_limited"], [500, "unavailable"], [503, "unavailable"]]) {
    const { api } = apiAnswering(() => json({ error: "no" }, status));
    assert.deepEqual(await api.read("credential", ["ao3:1"]), {
      kind: "success",
      value: { kind },
    }, String(status));
  }
  const thrown = new OverlayLookupApi(async () => {
    throw new TypeError("offline");
  }, API);
  assert.deepEqual(await thrown.read("credential", ["ao3:1"]), {
    kind: "success",
    value: { kind: "unavailable" },
  });
});

test("an answer about a story it was not asked about, or a bad entry, is not used", async () => {
  const bodies = [
    { success: true, data: { entries: { "ao3:2": savedEntry() } } },
    { success: true, data: { entries: { "ao3:1": { status: "NOT_A_STATUS" } } } },
    { success: true, data: { entries: [] } },
    { success: true, data: { entries: {}, workPreferences: { "ao3:9": { browsePreference: { hidden: true } } } } },
    { success: false, data: { entries: {} } },
    "not json",
  ];
  for (const body of bodies) {
    const { api } = apiAnswering(() => (
      typeof body === "string" ? new Response(body, { status: 200 }) : json(body)
    ));
    assert.deepEqual(await api.read("credential", ["ao3:1"]), {
      kind: "success",
      value: { kind: "invalid_response" },
    }, JSON.stringify(body));
  }
});

test("a Library the overlay holds whole is never asked about", async () => {
  assert.equal(overlayMayBeIncomplete(null), false);
  assert.equal(overlayMayBeIncomplete(accountData({ libraryCount: LARGE_LIBRARY_FROM - 1 })), false);
  assert.equal(overlayMayBeIncomplete(accountData({ libraryCount: LARGE_LIBRARY_FROM })), true);
  const { lookup, state } = harness(() => found({}));
  const small = accountData({ libraryCount: 120 });
  assert.equal(await lookup.fill(small, ["ao3:1", "ao3:2"]), small);
  assert.equal(state.asked.length, 0);
});

test("a stored overlay at the size limit counts as large even with an old summary", async () => {
  const stored = {};
  for (let index = 1; index <= LARGE_LIBRARY_FROM; index += 1) stored[`ao3:${index}`] = { status: "READING" };
  assert.equal(overlayMayBeIncomplete(accountData({ libraryCount: 0, stored })), true);
});

test("only the page's stories missing from the overlay are asked about, and found ones are filled in", async () => {
  const { lookup, state } = harness((keys) => found(
    keys.includes("ao3:2") ? { "ao3:2": savedEntry() } : {},
    keys.includes("ao3:3") ? { "ao3:3": { browsePreference: { hidden: true } } } : {},
  ));
  const data = accountData({ stored: { "ao3:1": { status: "READING" } } });
  const filled = await lookup.fill(data, ["ao3:1", "ao3:2", "ao3:3", "ao3:2", "not-a-key"]);
  assert.deepEqual(state.asked, [["ao3:2", "ao3:3"]]);
  assert.deepEqual(filled.overlay.entries, {
    "ao3:1": { status: "READING" },
    "ao3:2": savedEntry(),
  });
  assert.deepEqual(filled.overlay.workPreferences, { "ao3:3": { browsePreference: { hidden: true } } });
  assert.equal(filled.overlay.syncVersion, data.overlay.syncVersion, "it does not claim the overlay is newer");
  assert.equal(data.overlay.entries["ao3:2"], undefined, "the stored overlay is not changed");
});

test("a long page is asked about fifty stories at a time, up to five requests", async () => {
  const { lookup, state } = harness(() => found({}));
  const keys = Array.from({ length: 260 }, (_, index) => `ao3:${index + 1}`);
  await lookup.fill(accountData(), keys);
  assert.deepEqual(state.asked.map((batch) => batch.length), [50, 50, 50, 50, 50]);
});

test("answers stand for a short while, then are asked again", async () => {
  const { lookup, state } = harness(() => found({ "ao3:2": savedEntry() }));
  const data = accountData();
  await lookup.fill(data, ["ao3:2"]);
  const again = await lookup.fill(data, ["ao3:2"]);
  assert.equal(state.asked.length, 1);
  assert.deepEqual(again.overlay.entries["ao3:2"], savedEntry());
  state.now += 30_000;
  await lookup.fill(data, ["ao3:2"]);
  assert.equal(state.asked.length, 2);
});

test("a save or removal drops that story's answer and no other", async () => {
  const { lookup, state } = harness(() => found({}));
  const data = accountData();
  await lookup.fill(data, ["ao3:2", "ao3:3"]);
  state.stories.set("ao3:2", 1);
  await lookup.fill(data, ["ao3:2", "ao3:3"]);
  assert.deepEqual(state.asked, [["ao3:2", "ao3:3"], ["ao3:2"]]);
});

test("clearing the account data drops every answer", async () => {
  const { lookup, state } = harness(() => found({}));
  const data = accountData();
  await lookup.fill(data, ["ao3:2", "ao3:3"]);
  state.revision += 1;
  await lookup.fill(data, ["ao3:2", "ao3:3"]);
  assert.equal(state.asked.length, 2);
});

test("an answer that crossed a save of its story is not kept for that story", async () => {
  const { lookup, state } = harness((keys, current) => {
    if (current.asked.length === 1) current.stories.set("ao3:2", 1);
    return found(Object.fromEntries(keys.map((key) => [key, savedEntry()])));
  });
  const data = accountData();
  const filled = await lookup.fill(data, ["ao3:2", "ao3:3"]);
  assert.equal(filled.overlay.entries["ao3:2"], undefined, "the crossed answer is not used");
  assert.deepEqual(filled.overlay.entries["ao3:3"], savedEntry());
  await lookup.fill(data, ["ao3:2", "ao3:3"]);
  assert.deepEqual(state.asked, [["ao3:2", "ao3:3"], ["ao3:2"]]);
});

test("pages asking at once share one request per story", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const { lookup, state } = harness(async () => {
    await gate;
    return found({ "ao3:2": savedEntry() });
  });
  const data = accountData();
  const pages = [
    lookup.fill(data, ["ao3:2"]),
    lookup.fill(data, ["ao3:2", "ao3:3"]),
    lookup.fill(data, ["ao3:2"]),
  ];
  release();
  const [first, second, third] = await Promise.all(pages);
  assert.deepEqual(state.asked, [["ao3:2"], ["ao3:3"]]);
  for (const filled of [first, second, third]) {
    assert.deepEqual(filled.overlay.entries["ao3:2"], savedEntry());
  }
});

test("an API without the read, or one asking to slow down, is left alone for a while", async () => {
  for (const [kind, pauseMs] of [["route_missing", 10 * 60_000], ["rate_limited", 2 * 60_000]]) {
    const { lookup, state } = harness(() => ({ kind }));
    const data = accountData();
    assert.equal(await lookup.fill(data, ["ao3:2"]), data);
    state.now += pauseMs - 1;
    assert.equal(await lookup.fill(data, ["ao3:3"]), data);
    assert.equal(state.asked.length, 1, kind);
    state.now += 1;
    await lookup.fill(data, ["ao3:3"]);
    assert.equal(state.asked.length, 2, kind);
  }
});

test("another account or session gets nothing from the last one's answers", async () => {
  const { lookup, state } = harness(() => found({ "ao3:2": savedEntry() }));
  await lookup.fill(accountData(), ["ao3:2"]);
  state.scope = Object.freeze({ accountId: "account-b", epoch: 1 });
  const other = Object.freeze({ ...accountData(), scope: state.scope });
  await lookup.fill(other, ["ao3:2"]);
  assert.equal(state.asked.length, 2, "account-b was asked for itself");
});

test("data for an account that is no longer signed in is left as it is", async () => {
  const { lookup, state } = harness(() => found({ "ao3:2": savedEntry() }));
  state.scope = null;
  const data = accountData();
  assert.equal(await lookup.fill(data, ["ao3:2"]), data);
  state.scope = Object.freeze({ accountId: "account-a", epoch: 2 });
  assert.equal(await lookup.fill(data, ["ao3:2"]), data);
  assert.equal(state.asked.length, 0);
});

test("no answer leaves the page as the overlay has it", async () => {
  for (const outcome of [{ kind: "unavailable" }, { kind: "invalid_response" }]) {
    const { lookup } = harness(() => outcome);
    const data = accountData();
    assert.equal(await lookup.fill(data, ["ao3:2"]), data);
  }
});
