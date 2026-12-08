import assert from "node:assert/strict";
import nodeCrypto from "node:crypto";
import test from "node:test";

import {
  FIRST_TAP_PAGE_FILES,
  installFirstTapSave,
} from "../../.trace-build/extension-runtime/first-tap-runtime.mjs";

const STORY_URL = "https://www.fanfiction.net/s/99200022/1/The-Adventure-of-the-Repeated-Tuesday";
const WORK_KEY = "ffn:99200022";
const FIVE = ["https://*.archiveofourown.org/*", "https://*.archiveofourown.gay/*", "https://archive.transformativeworks.org/*", "https://www.fanfiction.net/*", "https://m.fanfiction.net/*"];
const ENTRY_ID = "00000000-0000-4000-8000-000000000123";
const CONFIRMATION = {
  workKey: WORK_KEY, entryId: ENTRY_ID,
  entry: { status: "PLANNING", readerStatus: "PLANNING", canonicalReaderStatus: "SAVED", entryId: ENTRY_ID },
  syncVersion: "2026-10-12T12:00:00.000Z",
};

async function turns() {
  for (let turn = 0; turn < 40; turn += 1) await new Promise((resolve) => setImmediate(resolve));
}

const steadyCrypto = {
  getRandomValues: (bytes) => nodeCrypto.randomFillSync(bytes),
  subtle: {
    async digest(_algorithm, bytes) {
      const digest = nodeCrypto.createHash("sha256").update(bytes).digest();
      return digest.buffer.slice(digest.byteOffset, digest.byteOffset + digest.byteLength);
    },
  },
};

const REGISTERED = ["trace-archive-automation-v1", "trace-ao3-saved-filters-v1"];

function install({
  granted = false, registered = [], crypto = steadyCrypto, saveOnOpen = true,
  settleDelays = [], registrationSettled = null,
} = {}) {
  const state = {
    granted, registered, binding: "1.aaa", accountId: "account-a",
    listed: null,
    account: { state: "verified" },
    automaticSaving: "on",
    saveEnds: "confirmed",
    membership: { status: 200, body: { success: true, data: { work_key: WORK_KEY, membership: "absent" } } },
    setupAttempt: null,
    setupStatus: 200,
    tabs: {
      7: { id: 7, url: STORY_URL, page: null },
      9: { id: 9, url: "https://www.fanfiction.net/s/99800999/1/Other", page: "normal" },
      11: { id: 11, url: "https://example.com/", page: null },
    },
  };
  const calls = { injections: [], tabMessages: [], saves: [], presence: [], requests: [], store: {}, queries: [], reloads: [], setupRequests: [], accountCleanups: [] };
  const worker = () => {
    let connect = null;
    let admission = null;
    let absence = null;
    const messageListeners = [];
    const runtime = {
      id: "trace-test",
      onConnect: { addListener(fn) { connect = fn; } },
      onMessage: { addListener(fn) { messageListeners.push(fn); } },
    };
    const afterScriptsRegistered = installFirstTapSave({
      runtime,
      saveOnOpen,
      mode: "promise",
      origins: FIVE,
      registrationIds: REGISTERED,
      permissions: {
        async contains({ origins }) {
          assert.deepEqual(origins, FIVE);
          if (state.granted instanceof Error) throw state.granted;
          return state.granted;
        },
        async getAll() {
          if (state.listed instanceof Error) throw state.listed;
          return { origins: state.listed ?? (state.granted === true ? [...FIVE] : []) };
        },
        request() { assert.fail("the background never asks for website access"); },
      },
      scripting: {
        async executeScript(injection) {
          calls.injections.push(injection);
          const tab = state.tabs[injection.target.tabId];
          if (tab.page === null) tab.page = "manual";
        },
        async getRegisteredContentScripts() {
          if (state.registered instanceof Error) throw state.registered;
          return state.registered.map((id) => ({ id }));
        },
        async registerContentScripts() { assert.fail("a first tap registers nothing"); },
        async unregisterContentScripts() { assert.fail("a first tap unregisters nothing"); },
      },
      tabs: {
        async query(filter) {
          calls.queries.push(filter);
          assert.deepEqual(filter, { url: FIVE }, "only story-site tabs are ever asked for");
          assert.equal(state.granted, true, "and only once the reader has allowed those sites");
          return Object.values(state.tabs)
            .filter(({ url }) => /fanfiction\.net|archiveofourown/.test(url))
            .map(({ id, url }) => ({ id, url }));
        },
        async get() { assert.fail("no tab is looked up: the popup says which tab it was opened on"); },
        async create() { assert.fail("no tab is opened"); },
        async reload(tabId) { calls.reloads.push(tabId); },
        async sendMessage(tabId, message, options) {
          calls.tabMessages.push({ tabId, message, options });
          const tab = state.tabs[tabId];
          if (!tab || tab.page === null) throw new Error("no page script in that tab");
          if (message.type === "TRACE_PAGE_MANUAL_MODE_END") {
            if (tab.page !== "manual") return { ok: false, error: "refused" };
            tab.page = "normal";
            return { ok: true };
          }
          if (message.type !== "TRACE_FIRST_TAP_COLLECT") return { ok: true };
          return {
            ok: true, workKey: WORK_KEY, title: "The Adventure of the Repeated Tuesday", author: "someone",
            payload: { s: "ffn", at: "2026-10-12T12:00:00.000Z", item: { src: "ffn", ctx: "story", u: STORY_URL, t: "The Adventure of the Repeated Tuesday" } },
          };
        },
      },
      storage: {
        async get(key) { return Object.hasOwn(calls.store, key) ? { [key]: calls.store[key] } : {}; },
        async set(patch) { Object.assign(calls.store, patch); },
        async remove(key) { delete calls.store[key]; },
      },
      session: {
        async accountForThisOpen() {
          return state.account.state === "verified" ? { state: "verified", binding: state.binding } : state.account;
        },
        pageBinding() { return state.binding; },
        snapshot() { return { accountId: state.accountId }; },
        async automaticSaving() { return state.automaticSaving; },
        publicationScope() { return { accountId: state.accountId, epoch: 1 }; },
        async executeAuthenticated(effect) {
          const result = await effect("device-credential");
          if (result.kind === "success") return { kind: "published", value: result.value };
          return result.kind === "auth_rejected" ? { kind: "auth_rejected", recovery: "reconnect_required" } : { kind: "unavailable" };
        },
        async saveStoryWithEvidence(command, observer) {
          await observer.beforeWrite();
          calls.saves.push(command);
          if (state.saveEnds !== "confirmed") {
            return { result: { kind: "failed", reason: "confirmation_missing" }, dispatch: "sent_unconfirmed" };
          }
          return {
            result: { kind: "confirmed", intent: "ensure_saved", confirmation: CONFIRMATION, source: "mutation", projection: "published", receipt: "published", handoff: "not_present" },
            dispatch: "confirmed",
          };
        },
        async storyPresence(workKey) { calls.presence.push(workKey); return { kind: "unknown" }; },
        attachStoryAdmission(hooks) { admission = hooks; },
        attachStoryAbsence(check) { absence = check; },
        whenAccountLeaves(cleanup) { calls.accountCleanups.push(cleanup); },
      },
      async fetch(url, init) {
        if (String(url).endsWith("/api/extension/setup-milestones")) {
          calls.setupRequests.push({ authorization: init.headers.Authorization, body: JSON.parse(init.body) });
          return new Response(JSON.stringify({ accepted: true, duplicate: false }), { status: state.setupStatus });
        }
        calls.requests.push({ url: String(url), method: init.method, authorization: init.headers.Authorization });
        if (state.membership instanceof Error) throw state.membership;
        if (state.membership === "hang") {
          return new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted"))));
        }
        return new Response(JSON.stringify(state.membership.body), { status: state.membership.status });
      },
      apiBase: "https://api.trace.test",
      now: () => 1_800_000_000_000,
      ...(crypto === null ? {} : { crypto }),
      accessSettleDelaysMs: settleDelays,
      ...(registrationSettled === null ? {} : { registrationSettled: () => registrationSettled(state) }),
      async setupAttempt(accountId) {
        calls.setupPrepares = (calls.setupPrepares ?? 0) + 1;
        return accountId === state.accountId ? state.setupAttempt ?? undefined : undefined;
      },
    });
    const openPort = (sender = { id: "trace-test", url: "safari-web-extension://trace-test/popup.html" }, name = "trace-first-tap-popup-v1") => {
      const messages = [];
      let onMessage = null;
      let onDisconnect = null;
      connect({
        name, sender,
        postMessage(message) { messages.push(message); },
        onMessage: { addListener(fn) { onMessage = fn; } },
        onDisconnect: { addListener(fn) { onDisconnect = fn; } },
      });
      return {
        messages,
        get posted() { return messages.filter(({ view }) => view).map(({ view }) => view); },
        get access() { return messages.filter(({ access }) => access).map(({ access }) => access); },
        send: (command, tab = {}) => onMessage?.({ command, tabId: 7, url: state.tabs[7].url, private: false, ...tab }),
        close: () => onDisconnect?.(),
        attached: onMessage !== null,
      };
    };
    const fromPage = (message, sender) => new Promise((resolve) => {
      let answered = false;
      const respond = (value) => { if (!answered) { answered = true; resolve(value); } };
      const pending = messageListeners.map((listener) => listener(message, sender, respond));
      if (!pending.includes(true)) respond(undefined);
    });
    return { openPort, fromPage, admission: () => admission, absence: () => absence, afterScriptsRegistered };
  };
  return { state, calls, worker };
}

function harness(options) {
  const world = install(options);
  return { state: world.state, calls: world.calls, world, ...world.worker() };
}

const told = (calls, type) => calls.tabMessages.filter(({ message }) => message.type === type).map(({ tabId }) => tabId);

test("sheet port saves the tapped story once and marks it on close", async () => {
  const h = harness();
  const port = h.openPort();
  port.send("open");
  await turns();

  assert.deepEqual(h.calls.injections, [{ target: { tabId: 7, frameIds: [0] }, files: [...FIRST_TAP_PAGE_FILES] }]);
  assert.equal(FIRST_TAP_PAGE_FILES[0], "page-manual-mode.js", "the mode is set before the page script runs");
  assert.deepEqual(FIRST_TAP_PAGE_FILES.slice(1), ["content-config.js", "trace-finish-qualify.min.js", "collector.min.js"]);
  assert.deepEqual(h.calls.tabMessages.map(({ message }) => message.type), ["TRACE_FIRST_TAP_COLLECT"]);
  assert.deepEqual(h.calls.tabMessages[0].options, { frameId: 0 });
  assert.equal(h.calls.saves.length, 1);
  assert.equal(h.calls.saves[0].mode, "bounded_manual");
  assert.deepEqual(port.posted.map(({ state }) => state), ["saving", "saving", "confirmed"]);
  assert.deepEqual(port.posted.map(({ story }) => story?.title ?? null), [null, "The Adventure of the Repeated Tuesday", "The Adventure of the Repeated Tuesday"]);
  assert.equal(port.posted.at(-1).provenance, "saved_now");

  port.close();
  await turns();
  assert.deepEqual(
    h.calls.tabMessages.at(-1),
    { tabId: 7, message: { type: "TRACE_FIRST_TAP_MARK", workKey: WORK_KEY }, options: { frameId: 0 } },
  );
});

test("without save-on-open, the port saves only on Save this story", async () => {
  const h = harness({ saveOnOpen: false });
  const port = h.openPort();
  port.send("open");
  await turns();
  assert.deepEqual(port.posted.map(({ state }) => state), ["awaiting_request"]);
  assert.equal(port.posted[0].preference, "on");
  assert.deepEqual(port.posted[0].story, { title: "The Adventure of the Repeated Tuesday", author: "someone", site: "FanFiction.net" }, "the offer names the story");
  assert.deepEqual(told(h.calls, "TRACE_FIRST_TAP_COLLECT"), [7], "read from its page, in manual mode");
  assert.deepEqual(h.calls.saves, [], "and nothing is saved");

  port.send("save");
  await turns();
  assert.equal(h.calls.injections.length, 2);
  assert.equal(h.calls.saves.length, 1, "one save, made by the reader's tap");
  assert.equal(h.calls.saves[0].mode, "bounded_manual");
  assert.equal(port.posted.at(-1).state, "confirmed");
});

test("a background woken by the tap still makes the one save", async () => {
  const world = install({ saveOnOpen: false });
  const first = world.worker().openPort();
  first.send("open");
  await turns();
  assert.equal(first.posted.at(-1).state, "awaiting_request");
  assert.deepEqual(world.calls.saves, []);

  const woken = world.worker().openPort();
  woken.send("save", { look: 1 });
  await turns();
  assert.equal(world.calls.saves.length, 1);
  assert.equal(woken.messages.find(({ answered }) => answered === 1)?.view.state, "saving", "the tap's answer carries its number");
  assert.equal(woken.posted.at(-1).state, "confirmed");

  woken.send("save", { look: 1 });
  await turns();
  assert.equal(world.calls.saves.length, 1);
  assert.equal(woken.posted.at(-1).state, "confirmed");
});

test("an Add asks the one-story check, and only a clear absent skips the full Library read", async () => {
  const h = harness();
  const absent = h.absence();
  assert.equal(typeof absent, "function");
  assert.equal(await absent(WORK_KEY), true);
  assert.deepEqual(h.calls.requests.map(({ url }) => url), [
    `https://api.trace.test/api/extension/library-membership?work_key=${WORK_KEY}`,
  ]);
  for (const membership of [
    { status: 200, body: { success: true, data: { work_key: WORK_KEY, membership: "present", entry_id: ENTRY_ID, entry: CONFIRMATION.entry } } },
    { status: 503, body: { success: false } },
    { status: 401, body: { success: false } },
    { status: 200, body: { success: true, data: { work_key: "ffn:99800001", membership: "absent" } } },
    new Error("offline"),
  ]) {
    h.state.membership = membership;
    assert.equal(await absent(WORK_KEY), false);
  }
});

test("a hung one-story check gives up after 3 s and the Add falls back to the full read", async (t) => {
  const h = harness();
  const absent = h.absence();
  h.state.membership = "hang";
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let answer = "pending";
  absent(WORK_KEY).then((value) => { answer = value; });
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.calls.requests.length, 1);
  t.mock.timers.tick(2_999);
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(answer, "pending");
  t.mock.timers.tick(1);
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(answer, false, "a timeout is never taken as absent");
});

test("only Trace's own sheet can open that port", async () => {
  const h = harness();
  for (const [sender, name] of [
    [{ id: "trace-test", tab: { id: 7, url: STORY_URL }, url: STORY_URL }, "trace-first-tap-popup-v1"],
    [{ id: "another-extension", url: "safari-web-extension://other/popup.html" }, "trace-first-tap-popup-v1"],
    [{ id: "trace-test", url: "safari-web-extension://trace-test/popup.html", frameId: 2 }, "trace-first-tap-popup-v1"],
    [{ id: "trace-test", url: "safari-web-extension://trace-test/popup.html" }, "trace-popup-page-v1"],
  ]) {
    const port = h.openPort(sender, name);
    assert.equal(port.attached, false);
    port.send("open");
  }
  await turns();
  assert.deepEqual(h.calls.injections, []);
  assert.deepEqual(h.calls.saves, []);
});

test("Check again cannot save and unknown commands do nothing", async () => {
  const h = harness();
  const port = h.openPort();
  port.send("open");
  await turns();
  const saves = h.calls.saves.length;
  port.send("check");
  port.send("mutate");
  port.send(undefined);
  await turns();
  assert.deepEqual(h.calls.requests, []);
  assert.deepEqual(h.calls.presence, []);
  assert.equal(h.calls.saves.length, saves);
  assert.equal(h.calls.injections.length, 1);
});

test("Check again after an unanswered save asks Trace once", async () => {
  const h = harness();
  h.state.saveEnds = "unanswered";
  const port = h.openPort();
  port.send("open");
  await turns();
  assert.equal(port.posted.at(-1).dispatch, "sent_unconfirmed");
  assert.deepEqual(h.calls.requests, [], "opening Trace and saving ask nothing of the exact-story read");

  port.send("check");
  await turns();
  assert.deepEqual(h.calls.requests, [{
    url: `https://api.trace.test/api/extension/library-membership?work_key=${WORK_KEY}`,
    method: "GET", authorization: "Bearer device-credential",
  }], "the key the save was made under, with the account's own sign-in");
  assert.deepEqual(port.posted.at(-1), {
    state: "failed", workKey: WORK_KEY, reason: "unavailable", dispatch: "not_in_library",
    story: { title: "The Adventure of the Repeated Tuesday", author: "someone", site: "FanFiction.net" },
  });

  for (const membership of [
    { status: 429, body: { success: false } },
    { status: 503, body: { success: false } },
    { status: 200, body: { success: true, data: { work_key: "ffn:99800001", membership: "absent" } } },
    new TypeError("network unavailable"),
  ]) {
    h.state.membership = membership;
    port.send("check");
    await turns();
    assert.deepEqual(port.posted.at(-1), { state: "presence_unknown", workKey: WORK_KEY });
  }

  h.state.membership = { status: 401, body: { success: false } };
  port.send("check");
  await turns();
  assert.deepEqual(port.posted.at(-1), { state: "account_reconnect_required", workKey: WORK_KEY });

  h.state.membership = {
    status: 200,
    body: { success: true, data: { work_key: WORK_KEY, membership: "present", entry_id: ENTRY_ID, entry: CONFIRMATION.entry } },
  };
  port.send("check");
  await turns();
  assert.deepEqual(port.posted.at(-1), {
    state: "confirmed", workKey: WORK_KEY, provenance: "found", mode: null,
    story: { title: "The Adventure of the Repeated Tuesday", author: "someone", site: "FanFiction.net" },
    entry: { status: "PLANNING", readerStatus: "PLANNING", canonicalReaderStatus: "SAVED", chapters: null },
  });
  assert.equal(h.calls.requests.length, 7, "one request for each tap, and none besides");
  assert.equal(h.calls.saves.length, 1, "no look sent a save");
  assert.deepEqual(h.calls.presence, [], "and none read the whole Library");
});

test("only the answer to the reader's tap carries its number", async () => {
  const h = harness();
  h.state.saveEnds = "unanswered";
  const port = h.openPort();
  port.send("open");
  await turns();
  assert.equal(port.messages.some((message) => "answered" in message), false, "an open with no number is answered with none");

  port.send("check", { look: 4 });
  await turns();
  const afterCheck = port.messages.filter((message) => "answered" in message);
  assert.deepEqual(afterCheck.map(({ answered, view }) => [answered, view.dispatch]), [[4, "not_in_library"]]);

  port.send("access_check", { look: 5 });
  await turns();
  assert.deepEqual(port.messages.at(-1), { access: { state: "not_asked" }, answered: 5 });

  port.send("open", { look: 6 });
  await turns();
  assert.equal(port.messages.at(-1).answered, 6);
  assert.equal(port.messages.at(-1).view.state, "failed");

  for (const look of ["7", 1.5, null, {}]) {
    port.send("check", { look });
    await turns();
    assert.equal("answered" in port.messages.at(-1), false, JSON.stringify(look));
  }
  h.state.granted = true;
  h.state.registered = REGISTERED;
  port.send("open", { look: 9 });
  await turns();
  assert.equal(port.messages.at(-1).answered, 9);
  assert.equal(port.messages.at(-1).view.state, "automatic");
  assert.equal(port.messages.at(-1).access.state, "allowed");
});

test("popup names its tab and the background searches for none", async () => {
  const h = harness();
  const port = h.openPort();
  port.send("open");
  await turns();
  assert.equal(h.calls.saves.length, 1);
  assert.deepEqual(h.calls.queries, [], "no tab is searched for");

  port.send("save", { tabId: 9, url: "https://www.fanfiction.net/s/99800999/1/Other" });
  await turns();
  assert.deepEqual([...new Set(h.calls.injections.map(({ target }) => target.tabId))], [7]);

  const elsewhere = harness();
  const other = elsewhere.openPort();
  other.send("open", { tabId: 11, url: "https://example.com/" });
  await turns();
  assert.deepEqual(other.posted, [{ state: "not_applicable" }]);
  assert.deepEqual(elsewhere.calls.injections, []);

  const unnamed = harness();
  const silent = unnamed.openPort();
  silent.send("open", { tabId: undefined });
  silent.send("open", { tabId: "7" });
  silent.send("open", { url: undefined });
  await turns();
  assert.deepEqual(silent.messages, []);
  assert.deepEqual(unnamed.calls.injections, []);
});

test("a private or non-ordinary tab leaves no record", async () => {
  for (const tab of [{ private: true }, { private: undefined }, { private: "no" }]) {
    const h = harness();
    const port = h.openPort();
    port.send("open", tab);
    await turns();
    assert.equal(port.posted.at(-1).state, "confirmed");
    assert.deepEqual(h.calls.store.traceFirstTapSaveV2?.records ?? [], []);
  }
});

test("background keeps a salted digest instead of the story", async () => {
  const h = harness();
  const port = h.openPort();
  port.send("open");
  await turns();
  const kept = JSON.stringify(h.calls.store);
  assert.match(kept, /traceFirstTapSaveV2/);
  for (const readable of ["ffn", "99200022", "fanfiction", "The Adventure of the Repeated Tuesday", "someone"]) {
    assert.equal(kept.includes(readable), false, `${readable} is not kept`);
  }
});

test("page carries on without reload once sites are allowed", async () => {
  const h = harness();
  const port = h.openPort();
  port.send("open");
  await turns();
  port.close();
  await turns();
  assert.equal(h.state.tabs[7].page, "manual");

  await h.afterScriptsRegistered();
  assert.deepEqual(told(h.calls, "TRACE_PAGE_MANUAL_MODE_END"), [], "not while the sites are not allowed");
  h.state.granted = true;
  await h.afterScriptsRegistered();
  assert.deepEqual(told(h.calls, "TRACE_PAGE_MANUAL_MODE_END"), [], "not until the scripts are registered");
  assert.deepEqual(h.calls.queries, [], "and no tab is asked for until then");

  h.state.registered = REGISTERED;
  await h.afterScriptsRegistered();
  assert.equal(h.state.tabs[7].page, "normal", "the same page script carries on");
  assert.deepEqual(
    h.calls.tabMessages.find(({ message }) => message.type === "TRACE_PAGE_MANUAL_MODE_END"),
    { tabId: 7, message: { type: "TRACE_PAGE_MANUAL_MODE_END", reload: false }, options: { frameId: 0 } },
  );
  assert.deepEqual(h.calls.reloads, [], "nothing is reloaded");
  assert.equal(h.calls.injections.length, 1, "and no second page script is put in");
  assert.equal(h.calls.saves.length, 1, "nor the story saved again");
  assert.equal(await h.admission().modeFor(7, WORK_KEY), "normal_automatic");

  await h.afterScriptsRegistered();
  assert.equal(h.state.tabs[7].page, "normal");
});

test("a background that slept still hands the page over", async () => {
  for (const [how, wake] of [
    ["told the scripts were registered", (worker) => worker.afterScriptsRegistered()],
    ["started with the sites already allowed", () => turns()],
  ]) {
    const world = install();
    const first = world.worker();
    const port = first.openPort();
    port.send("open");
    await turns();
    port.close();
    await turns();
    assert.equal(world.state.tabs[7].page, "manual", how);

    world.state.granted = true;
    world.state.registered = REGISTERED;
    const second = world.worker();
    await wake(second);
    await turns();
    assert.equal(world.state.tabs[7].page, "normal", `${how}: the page was told with nothing remembered`);
    assert.deepEqual(world.calls.queries.at(-1), { url: FIVE });
    assert.equal(world.calls.injections.length, 1, "no second page script");
    assert.equal(world.calls.saves.length, 1, "no second save");
    assert.equal(await second.admission().modeFor(7, WORK_KEY), "normal_automatic");
  }
});

test("manual page learns sites are allowed from its own extension", async () => {
  const h = harness();
  const page = { id: "trace-test", tab: { id: 7 }, frameId: 0 };
  const ask = { type: "TRACE_PAGE_MANUAL_MODE_QUERY" };
  assert.deepEqual(await h.fromPage(ask, page), { ok: true, manual: true, reload: false });
  h.state.granted = true;
  assert.deepEqual(await h.fromPage(ask, page), { ok: true, manual: true, reload: false }, "allowed, scripts not registered");
  h.state.registered = REGISTERED;
  assert.deepEqual(await h.fromPage(ask, page), { ok: true, manual: false, reload: false });
  assert.deepEqual(await h.world.worker().fromPage(ask, page), { ok: true, manual: false, reload: false });

  h.state.registered = new Error("unavailable");
  assert.deepEqual(await h.fromPage(ask, page), { ok: true, manual: true, reload: false }, "unreadable is not allowed");

  for (const sender of [
    { id: "another-extension", tab: { id: 7 }, frameId: 0 },
    { id: "trace-test", frameId: 0 },
    { id: "trace-test", tab: { id: 7 }, frameId: 3 },
  ]) {
    assert.deepEqual(await h.fromPage(ask, sender), { ok: false });
  }
  assert.equal(await h.fromPage({ type: "TRACE_SOMETHING_ELSE" }, page), undefined, "other messages are left to their owners");
});

async function savedSheet(options) {
  const h = harness(options);
  const port = h.openPort();
  port.send("open");
  await turns();
  assert.equal(port.posted.at(-1).state, "confirmed");
  return { h, port };
}
const ALLOWED = { state: "allowed", account: "connected", automaticSaving: "on", handOver: "in_place" };

test("ask waits on Safari and then rereads all sites", async () => {
  const { h, port } = await savedSheet();
  port.send("access_asking");
  await turns();
  assert.deepEqual(port.access, [{ state: "waiting" }]);
  assert.equal(h.state.tabs[7].page, "manual", "nothing changes on the page while Safari asks");

  h.state.granted = true;
  h.state.registered = REGISTERED;
  port.send("access_answered", { returned: true });
  await turns();
  assert.deepEqual(port.access.at(-1), ALLOWED);
  assert.equal(h.state.tabs[7].page, "normal", "and the page it saved from carries on by itself");
  assert.deepEqual(h.calls.reloads, []);
  assert.equal(h.calls.injections.length, 1, "one page script throughout");
  assert.equal(h.calls.saves.length, 1, "one save throughout");
  assert.deepEqual(port.posted.map(({ state }) => state), ["saving", "saving", "confirmed"], "the save shown is not taken back");
});

test("ask replies carry the request number and ack at once", async () => {
  const { h, port } = await savedSheet();
  port.send("access_asking", { order: 4 });
  await turns();
  assert.deepEqual(port.messages.at(-1), { access: { state: "waiting" }, order: 4 });

  h.state.granted = true;
  h.state.registered = REGISTERED;
  port.send("access_answered", { returned: true, order: 5 });
  assert.deepEqual(port.messages.at(-1), { checking: 5 }, "before anything is read");
  await turns();
  assert.deepEqual(port.messages.at(-1), { access: ALLOWED, order: 5 });
  assert.equal(port.messages.filter(({ checking }) => checking !== undefined).length, 1, "acknowledged once");

  port.send("access_check", { look: 2, order: 6 });
  await turns();
  assert.deepEqual(port.messages.at(-1), { access: ALLOWED, answered: 2, order: 6 });
  assert.equal(port.messages.filter(({ checking }) => checking !== undefined).length, 1);
});

test("the ask ignores what the request returned", async () => {
  const yes = await savedSheet();
  yes.h.state.granted = true;
  yes.h.state.registered = REGISTERED;
  yes.port.send("access_answered", { returned: false });
  await turns();
  assert.deepEqual(yes.port.access.at(-1), ALLOWED);

  const no = await savedSheet();
  no.port.send("access_answered", { returned: true });
  await turns();
  assert.deepEqual(no.port.access.at(-1), { state: "not_known" });
  assert.equal(no.h.state.tabs[7].page, "manual");

  const threw = await savedSheet();
  threw.h.state.granted = true;
  threw.h.state.registered = REGISTERED;
  threw.port.send("access_answered", { threw: true });
  await turns();
  assert.deepEqual(threw.port.access.at(-1), ALLOWED);
});

test("false from the request means not allowed", async () => {
  for (const detail of [{}, { elapsedMs: 30 }, { elapsedMs: 350 }, { elapsedMs: 2_500 }, { elapsedMs: 900_000 }]) {
    const { h, port } = await savedSheet();
    port.send("access_asking");
    port.send("access_answered", { returned: false, ...detail });
    await turns();
    assert.deepEqual(port.access, [{ state: "waiting" }, { state: "not_allowed", automaticSaving: "on" }], JSON.stringify(detail));
    assert.equal(h.state.tabs[7].page, "manual", "nothing changes on the page");
    assert.deepEqual(h.calls.queries, [], "and no tab is asked for");
  }

  const threw = await savedSheet();
  threw.port.send("access_answered", { threw: true });
  await turns();
  assert.deepEqual(threw.port.access.at(-1), { state: "could_not_ask", automaticSaving: "on" });

  for (const [preference, answer, expected] of [
    ["off", { returned: false }, "not_allowed"],
    ["unknown", { returned: false }, "not_allowed"],
    ["off", { threw: true }, "could_not_ask"],
  ]) {
    const off = await savedSheet();
    off.h.state.automaticSaving = preference;
    off.port.send("access_answered", answer);
    await turns();
    assert.deepEqual(off.port.access.at(-1), { state: expected, automaticSaving: preference });
  }
});

test("a request with no answer counts as not known", async () => {
  for (const returned of [undefined, null, "", 0, "false", {}]) {
    const { port } = await savedSheet();
    port.send("access_answered", { returned });
    await turns();
    assert.deepEqual(port.access.at(-1), { state: "not_known" }, JSON.stringify(returned));
  }
});

test("checking again mid-request ends the wait only when allowed", async () => {
  const { h, port } = await savedSheet();
  port.send("access_asking");
  for (let look = 0; look < 40; look += 1) port.send("access_waiting");
  await turns();
  assert.deepEqual([...new Set(port.access.map(({ state }) => state))], ["waiting"]);
  assert.equal(h.state.tabs[7].page, "manual");

  h.state.granted = true;
  h.state.registered = REGISTERED;
  port.send("access_waiting");
  await turns();
  assert.deepEqual(port.access.at(-1), ALLOWED, "allowed, from the read alone");
  assert.equal(h.state.tabs[7].page, "normal");
  h.state.granted = false;
  h.state.registered = [];
  port.send("access_asking");
  await turns();
  assert.deepEqual(port.access.at(-1), { state: "waiting" });
});

test("an abandoned request is not known and can be asked again", async () => {
  const { h, port } = await savedSheet();
  port.send("access_asking");
  port.send("access_unanswered");
  await turns();
  assert.deepEqual(port.access, [{ state: "waiting" }, { state: "not_known" }]);
  assert.equal(h.state.tabs[7].page, "manual");
  port.send("access_asking");
  await turns();
  assert.deepEqual(port.access.at(-1), { state: "waiting" }, "a new ask is not blocked by the old one");

  const allowed = await savedSheet();
  allowed.h.state.granted = true;
  allowed.h.state.registered = REGISTERED;
  allowed.port.send("access_unanswered");
  await turns();
  assert.deepEqual(allowed.port.access.at(-1), ALLOWED);
  const partly = await savedSheet();
  partly.h.state.listed = FIVE.slice(0, 2);
  partly.port.send("access_unanswered");
  await turns();
  assert.deepEqual(partly.port.access.at(-1), { state: "partial", granted: 2, total: 5 });
});

test("allowed is dropped once access is removed", async () => {
  const { h, port } = await savedSheet();
  h.state.granted = true;
  h.state.registered = REGISTERED;
  port.send("access_answered", { returned: true });
  await turns();
  assert.deepEqual(port.access.at(-1), ALLOWED);

  h.state.granted = false;
  port.send("access_check");
  await turns();
  assert.deepEqual(port.access.at(-1), { state: "not_asked" });

  h.state.listed = FIVE.slice(0, 4);
  port.send("access_check");
  await turns();
  assert.deepEqual(port.access.at(-1), { state: "partial", granted: 4, total: 5 });
  h.state.granted = new Error("unavailable");
  h.state.listed = new Error("unavailable");
  port.send("access_check");
  await turns();
  assert.deepEqual(port.access.at(-1), { state: "not_known" });
});

test("some story sites allowed is partly allowed", async () => {
  for (const returned of [true, false]) {
    const { h, port } = await savedSheet();
    h.state.listed = FIVE.slice(0, 3);
    h.state.registered = REGISTERED;
    port.send("access_answered", { returned });
    await turns();
    assert.deepEqual(port.access.at(-1), { state: "partial", granted: 3, total: 5 });
    assert.equal(h.state.tabs[7].page, "manual", "the page is not handed over on a partial grant");
    assert.deepEqual(h.calls.queries, []);
  }
});

test("sites allowed without registered scripts is not allowed", async () => {
  for (const [registered, expected] of [
    [[], { state: "registration_failed" }],
    [["trace-archive-automation-v1"], { state: "registration_failed" }],
    [new Error("unavailable"), { state: "registration_unknown" }],
  ]) {
    const { h, port } = await savedSheet();
    h.state.granted = true;
    h.state.registered = registered;
    port.send("access_answered", { returned: true });
    await turns();
    assert.deepEqual(port.access.at(-1), expected);
    assert.equal(h.state.tabs[7].page, "manual");

    h.state.registered = REGISTERED;
    port.send("access_check");
    await turns();
    assert.deepEqual(port.access.at(-1), ALLOWED);
    assert.equal(h.state.tabs[7].page, "normal");
  }
});

test("unreadable access counts as not known", async () => {
  const { h, port } = await savedSheet();
  h.state.granted = new Error("unavailable");
  h.state.listed = new Error("unavailable");
  port.send("access_answered", { returned: false });
  await turns();
  assert.deepEqual(port.access.at(-1), { state: "not_known" });
  port.send("access_check");
  await turns();
  assert.deepEqual(port.access.at(-1), { state: "not_known" });

  h.state.listed = null;
  h.state.granted = false;
  port.send("access_check");
  await turns();
  assert.deepEqual(port.access.at(-1), { state: "not_asked" });
});

test("allowed reports only what it actually read", async () => {
  for (const [arrange, expected] of [
    [(state) => { state.account = { state: "missing" }; }, { ...ALLOWED, account: "missing" }],
    [(state) => { state.account = { state: "unknown" }; }, { ...ALLOWED, account: "unknown" }],
    [(state) => { state.account = { state: "reconnect_required" }; }, { ...ALLOWED, account: "reconnect_required" }],
    [(state) => { state.automaticSaving = "off"; }, { ...ALLOWED, automaticSaving: "off" }],
    [(state) => { state.automaticSaving = "unknown"; }, { ...ALLOWED, automaticSaving: "unknown" }],
  ]) {
    const { h, port } = await savedSheet();
    h.state.granted = true;
    h.state.registered = REGISTERED;
    arrange(h.state);
    port.send("access_answered", { returned: true });
    await turns();
    assert.deepEqual(port.access.at(-1), expected);
    assert.deepEqual(Object.keys(port.access.at(-1)).sort(), ["account", "automaticSaving", "handOver", "state"],
      "nothing says how long the access lasts");
  }
});

test("a second tap during the ask does nothing", async () => {
  const { h, port } = await savedSheet();
  port.send("access_asking");
  port.send("access_asking");
  port.send("access_asking");
  await turns();
  assert.deepEqual(port.access, [{ state: "waiting" }]);
  assert.deepEqual(h.calls.queries, []);

  port.send("access_answered", { returned: false });
  await turns();
  port.send("access_asking");
  await turns();
  assert.deepEqual(port.access, [{ state: "waiting" }, { state: "not_allowed", automaticSaving: "on" }, { state: "waiting" }]);
});

test("closing the sheet mid-ask loses nothing", async () => {
  const granted = await savedSheet();
  granted.port.send("access_asking");
  granted.port.close();
  await turns();
  granted.h.state.granted = true;
  granted.h.state.registered = REGISTERED;
  const reopened = granted.h.openPort();
  reopened.send("open");
  await turns();
  assert.deepEqual(reopened.messages, [{ view: { state: "automatic" }, access: ALLOWED }]);
  assert.equal(granted.h.state.tabs[7].page, "normal", "the page is handed over on that open");
  assert.equal(granted.h.calls.saves.length, 1, "and nothing is saved again");

  const declined = await savedSheet();
  declined.port.send("access_asking");
  declined.port.close();
  await turns();
  const again = declined.h.openPort();
  again.send("open");
  await turns();
  assert.deepEqual(again.messages.map(({ view, access }) => [view?.state, access?.state]), [["confirmed", undefined]]);
  again.send("access_asking");
  await turns();
  assert.deepEqual(again.access, [{ state: "waiting" }], "a new sheet can ask");
  assert.equal(declined.h.calls.saves.length, 1);
});

test("a page's own save is labelled manual or automatic", async () => {
  const h = harness();
  const port = h.openPort();
  port.send("open");
  await turns();
  const hooks = h.admission();

  assert.equal(await hooks.modeFor(7, WORK_KEY), "bounded_manual", "a page this background injected, sites not allowed");
  assert.equal(await hooks.modeFor(8, WORK_KEY), null, "a page it did not inject, sites not allowed: neither");

  h.state.granted = true;
  assert.equal(await hooks.modeFor(7, WORK_KEY), null, "allowed but scripts not registered: neither");
  h.state.registered = ["trace-archive-automation-v1", "trace-ao3-saved-filters-v1"];
  assert.equal(await hooks.modeFor(7, WORK_KEY), "normal_automatic", "a debt armed in manual mode and paid after the grant is automatic");
  assert.equal(await hooks.modeFor(8, WORK_KEY), "normal_automatic");
});

test("port saves nothing once the story sites are allowed", async () => {
  const h = harness({ granted: true });
  const port = h.openPort();
  port.send("open");
  await turns();
  assert.deepEqual(port.posted, [{ state: "automatic" }]);
  assert.deepEqual(h.calls.injections, []);
  assert.deepEqual(h.calls.saves, []);
});

test("sheet closed at once still lets the page show its mark", async () => {
  const h = harness();
  const port = h.openPort();
  port.send("open");
  port.close();
  await turns();
  assert.equal(h.calls.saves.length, 1);
  assert.deepEqual(port.posted, [], "a closed sheet is told nothing");
  assert.deepEqual(
    h.calls.tabMessages.at(-1).message,
    { type: "TRACE_FIRST_TAP_MARK", workKey: WORK_KEY },
  );
});

test("the browser's digest finds the same story under the same key", async () => {
  const h = harness({ crypto: null });
  const port = h.openPort();
  port.send("open");
  for (let waited = 0; waited < 400 && port.posted.at(-1)?.state !== "confirmed"; waited += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(port.posted.at(-1)?.state, "confirmed");
  const kept = h.calls.store.traceFirstTapSaveV2;
  assert.match(kept.salt, /^[0-9a-f]{32}$/);
  assert.match(kept.records[0].k, /^[0-9a-f]{32}$/);
  assert.notEqual(kept.records[0].k, kept.records[0].s);

  const again = h.openPort();
  again.send("open");
  for (let waited = 0; waited < 400 && again.posted.length === 0; waited += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(again.posted[0].state, "confirmed");
  assert.equal(h.calls.saves.length, 1);
});

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("a yes missed by the first read is read again", async () => {
  const { h, port } = await savedSheet({ settleDelays: [5, 10] });
  port.send("access_asking");
  port.send("access_answered", { returned: true });
  setTimeout(() => { h.state.granted = true; h.state.registered = REGISTERED; }, 2);
  await wait(40);
  await turns();
  assert.deepEqual(port.access, [{ state: "waiting" }, ALLOWED], "allowed, never not known first");
  assert.equal(h.state.tabs[7].page, "normal");

  const still = await savedSheet({ settleDelays: [5, 10] });
  still.port.send("access_answered", { returned: true });
  await wait(40);
  await turns();
  assert.deepEqual(still.port.access, [{ state: "not_known" }]);

  const no = await savedSheet({ settleDelays: [5_000] });
  no.port.send("access_answered", { returned: false });
  await turns();
  assert.deepEqual(no.port.access, [{ state: "not_allowed", automaticSaving: "on" }]);
});

test("sites still registering scripts end up allowed", async () => {
  let settles = 0;
  const { h, port } = await savedSheet({
    registrationSettled: async (state) => {
      settles += 1;
      await wait(2);
      state.registered = REGISTERED;
      return true;
    },
  });
  h.state.granted = true;
  port.send("access_answered", { returned: true });
  await wait(20);
  await turns();
  assert.deepEqual(port.access.at(-1), ALLOWED);
  assert.equal(settles, 1);

  const failed = await savedSheet({ registrationSettled: async () => true, settleDelays: [1] });
  failed.h.state.granted = true;
  failed.port.send("access_check");
  await wait(20);
  await turns();
  assert.deepEqual(failed.port.access.at(-1), { state: "registration_failed" });
});

test("Check again right after the port opens asks Trace", async () => {
  const h = harness({ saveOnOpen: false });
  h.state.saveEnds = "unanswered";
  const first = h.openPort();
  first.send("open");
  await turns();
  first.send("save", { look: 1 });
  await turns();
  assert.equal(first.posted.at(-1).dispatch, "sent_unconfirmed");

  const next = h.world.worker().openPort();
  h.state.membership = { status: 200, body: { success: true, data: { work_key: WORK_KEY, membership: "absent" } } };
  next.send("open");
  next.send("check", { look: 2 });
  await turns();
  const answer = next.messages.find(({ answered }) => answered === 2);
  assert.ok(answer, "the look is answered under its number");
  assert.notEqual(answer.view.state, "presence_unknown", "and is about the story the open found");
  assert.equal(h.calls.requests.length, 1, "Trace was asked");
});

const SETUP_ATTEMPT = "b7c2328b-0738-4389-8ec7-31f51783210e";
const NOW = 1_800_000_000_000;
const setupUnderWay = (h) => {
  h.state.setupAttempt = { setupAttemptID: SETUP_ATTEMPT, setupAttemptExpiresAt: NOW + 3_600_000 };
};
const reported = (h) => h.calls.setupRequests.map(({ body }) => `${body.milestone}/${body.outcome}/${body.evidence_source}`);

test("setup steps report the ask's answer and skip plain checks", async () => {
  const cases = [
    [{ granted: true, registered: REGISTERED }, "access_answered", { returned: true }, "confirmed/extension_permission_granted"],
    [{}, "access_answered", { returned: false }, "failed/extension_permission_declined"],
    [{ listed: FIVE.slice(0, 2) }, "access_answered", { returned: true }, "failed/extension_permission_partial"],
    [{}, "access_answered", { returned: undefined }, "unknown/extension_permission_unanswered"],
    [{}, "access_answered", { threw: true }, "unknown/extension_permission_unanswered"],
    [{}, "access_unanswered", {}, "unknown/extension_permission_unanswered"],
    [{ granted: true, registered: REGISTERED }, "access_waiting", {}, "confirmed/extension_permission_granted"],
  ];
  for (const [given, command, detail, expected] of cases) {
    const { h, port } = await savedSheet();
    setupUnderWay(h);
    Object.assign(h.state, given);
    port.send(command, detail);
    await turns();
    assert.deepEqual(reported(h), [`safari_access_answered/${expected}`], `${command} ${JSON.stringify(detail)}`);
    assert.deepEqual(h.calls.setupRequests[0].body.attempt_id, SETUP_ATTEMPT);
    assert.equal(h.calls.setupRequests[0].authorization, "Bearer device-credential");
  }

  for (const command of ["access_check", "access_waiting", "access_asking"]) {
    const { h, port } = await savedSheet();
    setupUnderWay(h);
    port.send(command);
    await turns();
    assert.deepEqual(h.calls.setupRequests, [], `${command} is no answer`);
  }
});

test("setup steps report nothing with no setup or account", async () => {
  const none = await savedSheet();
  none.port.send("access_answered", { returned: false });
  await turns();
  assert.deepEqual(none.h.calls.setupRequests, []);
  assert.equal(Object.hasOwn(none.h.calls.store, "traceSetupMilestonesV1"), false, "and nothing is kept");

  const h = harness({ saveOnOpen: false });
  setupUnderWay(h);
  h.state.account = { state: "missing" };
  const popup = { id: "trace-test", url: "safari-web-extension://trace-test/popup.html" };
  await h.fromPage({ type: "TRACE_SETUP_STEP", step: "sheet_opened", page: "story" }, popup);
  await turns();
  assert.deepEqual(h.calls.setupRequests, []);
});

test("Trace's popup reports its opening once with the page kind", async () => {
  const h = harness({ saveOnOpen: false });
  setupUnderWay(h);
  const popup = { id: "trace-test", url: "safari-web-extension://trace-test/popup.html" };
  assert.deepEqual(await h.fromPage({ type: "TRACE_SETUP_STEP", step: "sheet_opened", page: "other" }, popup), { ok: true });
  await turns();
  assert.deepEqual(await h.world.worker().fromPage({ type: "TRACE_SETUP_STEP", step: "sheet_opened", page: "story" }, popup), { ok: true });
  await turns();
  assert.deepEqual(await h.fromPage({ type: "TRACE_SETUP_STEP", step: "access_answered", answer: "declined" }, popup), { ok: true });
  await turns();
  assert.deepEqual(reported(h), [
    "safari_sheet_opened/confirmed/extension_sheet_other_page",
    "safari_access_answered/failed/extension_permission_declined",
  ]);
  for (const { body } of h.calls.setupRequests) {
    assert.deepEqual(Object.keys(body).sort(), ["attempt_id", "evidence_source", "milestone", "outcome"], "no address, title or story");
  }

  for (const [message, sender] of [
    [{ type: "TRACE_SETUP_STEP", step: "access_answered", answer: "granted" }, { id: "trace-test", tab: { id: 7, url: STORY_URL }, frameId: 0, url: STORY_URL }],
    [{ type: "TRACE_SETUP_STEP", step: "access_answered", answer: "granted" }, { id: "another-extension", url: "safari-web-extension://another-extension/popup.html" }],
    [{ type: "TRACE_SETUP_STEP", step: "sheet_opened", page: STORY_URL }, popup],
  ]) {
    assert.deepEqual(await h.fromPage(message, sender), { ok: false });
  }
  await turns();
  assert.equal(h.calls.setupRequests.length, 2, "a page, another extension or a malformed step reports nothing");
  assert.deepEqual(h.calls.requests, [], "and the sheet's own requests are untouched");
});

test("a refused setup step is dropped and cleared on sign-out", async () => {
  const h = harness({ saveOnOpen: false });
  setupUnderWay(h);
  h.state.setupStatus = 409;
  const popup = { id: "trace-test", url: "safari-web-extension://trace-test/popup.html" };
  await h.fromPage({ type: "TRACE_SETUP_STEP", step: "sheet_opened", page: "story" }, popup);
  await turns();
  assert.equal(h.calls.setupRequests.length, 1);
  assert.deepEqual(h.calls.store.traceSetupMilestonesV1.pending, [], "dropped, never retried");

  assert.equal(h.calls.accountCleanups.length, 1, "the session is asked to clear on sign-out");
  await h.calls.accountCleanups[0]();
  assert.equal(Object.hasOwn(h.calls.store, "traceSetupMilestonesV1"), false);
});
