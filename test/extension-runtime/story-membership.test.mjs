import assert from "node:assert/strict";
import test from "node:test";

import {
  readStoryMembership,
  StoryMembershipApi,
} from "../../.trace-build/extension-runtime/story-membership.mjs";

const API = "https://api.trace.test";
const ENTRY_ID = "00000000-0000-4000-8000-000000000456";
const WORK_KEY = "ao3:99804521";
const present = (overrides = {}) => ({
  success: true,
  data: {
    work_key: WORK_KEY,
    membership: "present",
    entry_id: ENTRY_ID,
    entry: { status: "PLANNING", readerStatus: "PLANNING", canonicalReaderStatus: "SAVED", entryId: ENTRY_ID },
    ...overrides,
  },
});
const absent = (overrides = {}) => ({ success: true, data: { work_key: WORK_KEY, membership: "absent", ...overrides } });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const UNAVAILABLE = { kind: "success", value: { kind: "unavailable" } };
const INVALID = { kind: "success", value: { kind: "invalid_response" } };

function apiAnswering(answer) {
  const requests = [];
  const api = new StoryMembershipApi(async (url, init) => {
    requests.push({ url: String(url), init });
    return answer(url, init);
  }, `${API}/`);
  return { api, requests };
}

test("membership read sends one story key and the sign-in", async () => {
  for (const workKey of [WORK_KEY, "ffn:99800981"]) {
    const { api, requests } = apiAnswering(() => json(absent({ work_key: workKey })));
    assert.deepEqual(await api.read("credential", workKey), { kind: "success", value: { kind: "absent" } });
    assert.equal(requests.length, 1);
    const [{ url, init }] = requests;
    assert.equal(url, `${API}/api/extension/library-membership?work_key=${workKey}`);
    assert.deepEqual([...new URL(url).searchParams.keys()], ["work_key"], "the key is the only thing sent");
    assert.equal(init.method, "GET");
    assert.equal(init.cache, "no-store", "never answered from a kept copy");
    assert.deepEqual(init.headers, { Authorization: "Bearer credential" });
    assert.equal(init.body, undefined);
    assert.ok(init.signal instanceof AbortSignal, "and it does not wait for ever");
  }
});

test("present carries the entry status and absent stays absent", async () => {
  const found = apiAnswering(() => json(present()));
  assert.deepEqual(await found.api.read("credential", WORK_KEY), {
    kind: "success",
    value: { kind: "present", entry: { status: "PLANNING", readerStatus: "PLANNING", canonicalReaderStatus: "SAVED" } },
  });
  const marked = present();
  marked.data.entry.statusMark = "unset";
  assert.equal((await apiAnswering(() => json(marked)).api.read("credential", WORK_KEY)).value.entry.statusMark, "unset");
  const missing = apiAnswering(() => json(absent()));
  assert.deepEqual(await missing.api.read("credential", WORK_KEY), { kind: "success", value: { kind: "absent" } });
});

test("a refused sign-in is reported and its answer ignored", async () => {
  for (const status of [401, 403]) {
    const { api } = apiAnswering(() => json(absent(), status));
    assert.deepEqual(await api.read("credential", WORK_KEY), { kind: "auth_rejected" });
  }
});

test("rate limit, server or network errors count as unknown", async () => {
  for (const status of [400, 404, 429, 500, 502, 503]) {
    const { api } = apiAnswering(() => json(absent(), status));
    assert.deepEqual(await api.read("credential", WORK_KEY), UNAVAILABLE, String(status));
  }
  const offline = apiAnswering(() => { throw new TypeError("network unavailable"); });
  assert.deepEqual(await offline.api.read("credential", WORK_KEY), UNAVAILABLE);
  const cutOff = apiAnswering((_url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    init.signal.dispatchEvent(new Event("abort"));
  }));
  assert.deepEqual(await cutOff.api.read("credential", WORK_KEY), UNAVAILABLE);
});

test("an unreadable or wrong-story answer counts as unknown", async () => {
  for (const [name, answer] of [
    ["not JSON", () => new Response("<html>", { status: 200 })],
    ["an empty body", () => new Response("", { status: 200 })],
    ["no data", () => json({ success: true })],
    ["not a success", () => json({ ...absent(), success: false })],
    ["another story, absent", () => json(absent({ work_key: "ao3:99800009" }))],
    ["another story, present", () => json(present({ work_key: "ao3:99800009" }))],
    ["no key", () => json({ success: true, data: { membership: "absent" } })],
    ["an unknown answer", () => json(absent({ membership: "maybe" }))],
    ["present with no entry", () => json(present({ entry: undefined }))],
    ["present with no entry id", () => json(present({ entry_id: undefined }))],
    ["present with an entry id that is not one", () => json(present({ entry_id: "123" }))],
    ["present with another entry's id", () => json(present({ entry_id: "00000000-0000-4000-8000-000000000999" }))],
    ["present with no status at all", () => json(present({ entry: { entryId: ENTRY_ID } }))],
  ]) {
    const { api } = apiAnswering(answer);
    assert.deepEqual(await api.read("credential", WORK_KEY), INVALID, name);
  }
});

test("a non-story key is never sent", async () => {
  for (const workKey of ["", "ao3:", "ao3:099800123", "ao3:99800012&x=1", "ao3:99800012 ", "wattpad:12", "ffn:99800012/3", "AO3:99800012"]) {
    const { api, requests } = apiAnswering(() => json(absent({ work_key: workKey })));
    assert.deepEqual(await api.read("credential", workKey), UNAVAILABLE, workKey);
    assert.deepEqual(requests, [], workKey);
  }
});

function session({ recoveries = [] } = {}) {
  const state = { scope: { accountId: "account-a", epoch: 1 }, credentials: [] };
  return {
    state,
    publicationScope: () => state.scope,
    async executeAuthenticated(effect) {
      if (state.scope === null) return { kind: "unavailable" };
      const starting = state.scope;
      state.credentials.push(`credential-${state.credentials.length + 1}`);
      const result = await effect(state.credentials.at(-1));
      if (state.scope !== starting) return { kind: "stale" };
      if (result.kind === "success") return { kind: "published", value: result.value };
      if (result.kind === "auth_rejected") return { kind: "auth_rejected", recovery: recoveries.shift() ?? "reconnect_required" };
      return { kind: "unavailable" };
    },
  };
}

test("results are scoped to the account that asked", async () => {
  const entry = { status: "READING", readerStatus: "READING", canonicalReaderStatus: "READING" };
  for (const [value, expected] of [
    [{ kind: "present", entry }, { kind: "present", entry }],
    [{ kind: "absent" }, { kind: "absent" }],
    [{ kind: "invalid_response" }, { kind: "unknown" }],
    [{ kind: "unavailable" }, { kind: "unknown" }],
  ]) {
    let asked = 0;
    const answer = await readStoryMembership(session(), {
      async read(credential, workKey) {
        asked += 1;
        assert.equal(credential, "credential-1");
        assert.equal(workKey, WORK_KEY);
        return { kind: "success", value };
      },
    }, WORK_KEY);
    assert.deepEqual(answer, expected);
    assert.equal(asked, 1, "one request");
  }
  const thrown = await readStoryMembership(session(), { async read() { throw new Error("offline"); } }, WORK_KEY);
  assert.deepEqual(thrown, { kind: "unknown" });
});

test("a refused sign-in is retried once after a reconnect", async () => {
  let asked = 0;
  const refuse = { async read() { asked += 1; return { kind: "auth_rejected" }; } };
  assert.deepEqual(await readStoryMembership(session(), refuse, WORK_KEY), { kind: "account_refused" });
  assert.equal(asked, 1);

  const answers = [{ kind: "auth_rejected" }, { kind: "success", value: { kind: "absent" } }];
  const reconnecting = session({ recoveries: ["connected"] });
  const second = await readStoryMembership(reconnecting, { async read() { return answers.shift(); } }, WORK_KEY);
  assert.deepEqual(second, { kind: "absent" });
  assert.deepEqual(reconnecting.state.credentials, ["credential-1", "credential-2"]);

  asked = 0;
  assert.deepEqual(
    await readStoryMembership(session({ recoveries: ["connected", "connected"] }), refuse, WORK_KEY),
    { kind: "unknown" },
    "refused again after reconnecting: not known, and not asked a third time",
  );
  assert.equal(asked, 2);
  assert.deepEqual(
    await readStoryMembership(session({ recoveries: ["stale"] }), refuse, WORK_KEY),
    { kind: "unknown" },
  );
});

test("no account or a changed account means unknown", async () => {
  const none = session();
  none.state.scope = null;
  let asked = 0;
  const api = { async read() { asked += 1; return { kind: "success", value: { kind: "absent" } }; } };
  assert.deepEqual(await readStoryMembership(none, api, WORK_KEY), { kind: "unknown" });
  assert.equal(asked, 0, "nothing is asked with no account");

  const changing = session();
  const answer = await readStoryMembership(changing, {
    async read() {
      changing.state.scope = { accountId: "account-b", epoch: 2 };
      return { kind: "success", value: { kind: "absent" } };
    },
  }, WORK_KEY);
  assert.deepEqual(answer, { kind: "unknown" }, "another account's Library says nothing of this one");
});

test("a caller can shorten the wait, and the default stays 12 s", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const hang = () => apiAnswering((_, init) =>
    new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted")))));
  const settle = async () => { for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
  const short = hang();
  let shortAnswer = null;
  short.api.read("credential", WORK_KEY, 3_000).then((value) => { shortAnswer = value; });
  await settle();
  t.mock.timers.tick(3_000);
  await settle();
  assert.deepEqual(shortAnswer, UNAVAILABLE);
  const full = hang();
  let fullAnswer = null;
  full.api.read("credential", WORK_KEY).then((value) => { fullAnswer = value; });
  await settle();
  t.mock.timers.tick(11_999);
  await settle();
  assert.equal(fullAnswer, null);
  t.mock.timers.tick(1);
  await settle();
  assert.deepEqual(fullAnswer, UNAVAILABLE);
});
