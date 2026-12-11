import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test, { afterEach } from "node:test";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";

import { ao3HistoryLoopInTab } from "../../.trace-build/extension-runtime/ao3-history-import-runtime.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PANEL = fs.readFileSync(path.join(ROOT, "src", "ao3-history-import-panel.js"), "utf8");
const MESSAGE = "TRACE_AO3_HISTORY_IMPORT";
const TAB = 7;

const flush = async (window) => {
  for (let index = 0; index < 10; index += 1) await new Promise((resolve) => window.setTimeout(resolve, 0));
};

const windows = [];
afterEach(() => {
  for (const window of windows.splice(0)) window.close();
});

function view(overrides = {}) {
  return {
    status: "running", reason: null, pagesRead: 11, totalPages: 31, works: 214, later: 0, deleted: 0,
    unreadable: 0, waitingFor: null, waitingUntil: null, remainingMs: 186_000, startedAt: 0, finishedAt: null,
    ...overrides,
  };
}

function sheet({ readerView = true, replies = {}, userAgent = null } = {}) {
  const dom = new JSDOM(`<!doctype html><html><head></head><body>
    <div id="popup-earned-extras" ${readerView ? "" : "hidden"}><button id="popup-earned-settings-row">Settings</button></div>
    <div class="popup-actions"><button id="popup-import-open-tabs">Import open tabs</button><p id="popup-open-tabs-help"></p></div>
  </body></html>`, { runScripts: "outside-only", url: "safari-web-extension://trace-test/popup.html" });
  const { window } = dom;
  windows.push(window);
  if (userAgent) Object.defineProperty(window.navigator, "userAgent", { value: userAgent });
  const sent = [];
  window.browser = {
    runtime: {
      async sendMessage(message) {
        sent.push(message);
        const reply = replies[message.action];
        return typeof reply === "function" ? reply(message) : reply ?? { ok: true, view: { status: "idle" }, startable: true };
      },
    },
    tabs: { async query() { return [{ id: TAB }]; } },
  };
  window.eval(PANEL);
  const $ = (selector) => window.document.querySelector(selector);
  const visible = (node) => Boolean(node) && !node.hidden && !node.closest("[hidden]");
  const buttons = () => [...window.document.querySelectorAll("#popup-history button")]
    .filter(visible).map((node) => node.textContent);
  const text = () => [...window.document.querySelectorAll("#popup-history p")].filter(visible).map((node) => node.textContent);
  const click = async (label) => {
    const target = [...window.document.querySelectorAll("#popup-history button")].find((node) => visible(node) && node.textContent === label);
    assert.ok(target, `no ${label} button among ${buttons().join(", ")}`);
    target.click();
    await flush(window);
  };
  return { window, sent, $, buttons, text, click, visible };
}

test("offers the import where it can start and asks once first", async () => {
  const away = sheet({ replies: { status: { ok: true, view: { status: "idle" }, startable: false } } });
  await flush(away.window);
  assert.equal(away.visible(away.$("#popup-history")), false, "not on AO3, or not connected: nothing shows");

  const s = sheet({ replies: { start: { ok: true, view: view({ pagesRead: 0, works: 0, totalPages: null, remainingMs: null }) } } });
  await flush(s.window);
  assert.deepEqual(s.buttons(), ["Import your whole History"]);
  assert.match(s.text().join(" "), /then you pick what to add in Trace/);
  assert.equal(s.sent.filter((m) => m.action === "start").length, 0);
  await s.click("Import your whole History");
  assert.deepEqual(s.buttons(), ["Start reading", "Not now"]);
  assert.match(s.text().join(" "), /about 7 pages a minute/);
  await s.click("Not now");
  assert.deepEqual(s.buttons(), ["Import your whole History"]);
  await s.click("Import your whole History");
  await s.click("Start reading");
  const start = s.sent.find((m) => m.action === "start");
  assert.deepEqual({ ...start }, { type: MESSAGE, action: "start", tabId: TAB });
  assert.equal(s.$("#popup-history-heading").textContent, "Reading your History");
});

test("reading shows page, stories, time left and the controls", async () => {
  const s = sheet({
    replies: {
      status: { ok: true, view: view(), startable: true },
      pause: { ok: true, view: view({ status: "paused", reason: "paused_by_you" }) },
    },
  });
  await flush(s.window);
  assert.deepEqual(s.text().slice(1, 3), [
    "Page 12 of 31 · 214 stories so far",
    "About 3 minutes left. Stay on this AO3 tab. If you switch tabs or apps, Trace waits and carries on when you’re back.",
  ]);
  assert.equal(s.$(".popup-history-fill").style.width, "35.5%");
  assert.deepEqual(s.buttons(), ["Pause", "Stop and delete…"]);
  await s.click("Pause");
  assert.equal(s.$("#popup-history-heading").textContent, "Paused");
  assert.equal(s.text()[1], "Paused on page 12. Your stories so far are kept.");
  assert.deepEqual(s.buttons(), ["Review what it found", "Continue", "Stop and delete…"], "Continue takes Pause's place");
});

test("waiting on AO3 says why, and when", async () => {
  const s = sheet({ replies: { status: { ok: true, view: view({ waitingFor: "slow_down", waitingUntil: Date.now() + 120_000 }), startable: true } } });
  await flush(s.window);
  assert.equal(s.text()[2], "AO3 asked Trace to slow down. Trying again in 2 minutes.");
});

test("Stop and delete asks first, and Keep leaves the run alone", async () => {
  const s = sheet({
    replies: {
      status: { ok: true, view: view(), startable: true },
      delete: { ok: true, view: { status: "idle" }, startable: true },
    },
  });
  await flush(s.window);
  await s.click("Stop and delete…");
  assert.equal(s.$("#popup-history-heading").textContent, "Delete what Trace found?");
  assert.match(s.text()[1], /214 stories from your History will be removed from this device\. Nothing in your Library changes\./);
  assert.equal(s.sent.some((m) => m.action === "delete"), false);
  assert.deepEqual(s.buttons(), ["Delete 214 stories", "Keep"]);
  assert.equal(s.$("#popup-history [data-action='delete']").dataset.tone, "warning");
  assert.equal(s.$("#popup-history [data-action='delete']").dataset.emphasis, "primary", "full width, in the warning colour");
  await s.click("Keep");
  assert.equal(s.$("#popup-history-heading").textContent, "Reading your History");
  await s.click("Stop and delete…");
  await s.click("Delete 214 stories");
  assert.equal(s.sent.some((m) => m.action === "delete"), true);
  assert.deepEqual(s.buttons(), ["Import your whole History"]);
});

test("a paused run explains what to do and when Continue helps", async () => {
  const signedOut = sheet({ replies: { status: { ok: true, view: view({ status: "paused", reason: "signed_out" }), startable: true } } });
  await flush(signedOut.window);
  assert.equal(signedOut.text()[1], "Sign in to AO3 in this tab, then tap Continue.");
  assert.deepEqual(signedOut.buttons(), ["Review what it found", "Continue", "Stop and delete…"]);

  const empty = sheet({ replies: { status: { ok: true, view: view({ status: "paused", reason: "history_empty", pagesRead: 0, works: 0 }), startable: true } } });
  await flush(empty.window);
  assert.deepEqual(empty.text().slice(1), ["Your AO3 History is empty or turned off. You can turn it on in AO3’s Preferences."]);
  assert.deepEqual(empty.buttons(), ["Stop and delete…"]);

  const off = sheet({ replies: { status: { ok: true, view: view({ status: "paused", reason: "history_off", pagesRead: 0, works: 0 }), startable: true } } });
  await flush(off.window);
  assert.deepEqual(off.text().slice(1), ["Your AO3 History is turned off. Turn it on in AO3’s Preferences, then tap Continue."]);
  assert.deepEqual(off.buttons(), ["Continue", "Stop and delete…"]);
  await off.click("Stop and delete…");
  assert.deepEqual(off.buttons(), ["Stop and delete", "Keep"], "nothing found: no count to delete");

  const strange = sheet({ replies: { status: { ok: true, view: view({ status: "paused", reason: "pagination_unexpected" }), startable: true } } });
  await flush(strange.window);
  assert.equal(strange.text()[1], "Trace can’t read AO3’s History right now. Nothing was added to your Library.");
});

test("a finished run says what it found and what it left out", async () => {
  const s = sheet({
    replies: {
      status: {
        ok: true,
        view: view({ status: "finished", reason: "reached_last_page", pagesRead: 31, works: 588, later: 2, deleted: 11, unreadable: 2, remainingMs: null }),
        startable: true,
      },
    },
  });
  await flush(s.window);
  assert.equal(s.$("#popup-history-heading").textContent, "Your History is ready");
  assert.equal(s.text()[1], "588 stories found. 2 marked for later · 11 deleted stories left out · 2 rows Trace couldn’t read.");
  assert.equal(s.visible(s.$(".popup-history-track")), false, "a full track says nothing");
  assert.deepEqual(s.buttons(), ["Review in Trace", "Clear from this device"]);
});

test("Review in Trace opens the History in the app", async () => {
  const handoffID = "00000000-0000-4000-8000-000000000002";
  const finished = view({ status: "finished", reason: "reached_last_page", pagesRead: 31, works: 588, remainingMs: null });
  const s = sheet({
    replies: {
      status: { ok: true, view: finished, startable: true },
      review: { ok: true, view: finished, handoff: { handoffID, expiresAtMs: Date.now() + 60_000 } },
    },
  });
  const opened = [];
  s.window.openTraceApp = (url) => opened.push(url);
  await flush(s.window);
  assert.deepEqual(s.buttons(), ["Review in Trace", "Clear from this device"]);
  assert.equal(s.text()[2], "You pick what to add when you review it in Trace.");
  await s.click("Review in Trace");
  const link = `traceauth://open?destination=history-import&handoff=${handoffID}`;
  assert.deepEqual(opened, [link], "Trace opens as soon as the History is ready");
  assert.deepEqual(s.buttons(), ["Open in Trace", "Clear from this device"], "and Open in Trace stays, in case it didn't");
  await s.click("Open in Trace");
  assert.deepEqual(opened, [link, link]);
});

test("on a computer, Review in Trace opens only the review page", async () => {
  const handoffID = "00000000-0000-4000-8000-0000000000aa";
  const finished = view({ status: "finished", reason: "reached_last_page", pagesRead: 31, works: 588, remainingMs: null });
  const page = `https://www.tracefiction.test/import/history#handoff=${handoffID}`;
  const run = async (url) => {
    const s = sheet({ replies: { status: { ok: true, view: finished, startable: true },
      review: { ok: true, view: finished, handoff: { handoffID, expiresAtMs: Date.now() + 60_000, url } } } });
    s.window.TRACE_EXTENSION_WEB_ORIGIN = "https://www.tracefiction.test";
    const tabs = [], apps = [];
    s.window.browser.tabs.create = async (details) => { tabs.push(details.url); };
    s.window.openTraceApp = (link) => apps.push(link);
    await flush(s.window);
    await s.click("Review in Trace");
    return { s, tabs, apps };
  };
  const desk = await run(page);
  assert.deepEqual(desk.tabs, [page], "Trace's review page opens");
  assert.deepEqual(desk.apps, [], "no app link on a computer");
  await desk.s.click("Open in Trace");
  assert.deepEqual(desk.tabs, [page, page], "and opens again from Open in Trace");
  const elsewhere = await run(`https://evil.example/import/history#handoff=${handoffID}`);
  assert.deepEqual(elsewhere.tabs, [], "a page off Trace's site is never opened");
});

test("a paused run can review what it found so far", async () => {
  const s = sheet({ replies: { status: { ok: true, view: view({ status: "paused", reason: "paused_by_you" }), startable: true } } });
  await flush(s.window);
  assert.deepEqual(s.buttons(), ["Review what it found", "Continue", "Stop and delete…"]);
  const failing = sheet({
    replies: {
      status: { ok: true, view: view({ status: "paused", reason: "paused_by_you" }), startable: true },
      review: { ok: false, error: "history_handoff_unavailable", view: view({ status: "paused", reason: "paused_by_you" }) },
    },
  });
  await flush(failing.window);
  await failing.click("Review what it found");
  assert.ok(failing.text().includes("Trace couldn’t pass your History to the app. Open Trace to check you’re connected, then try again."));
  const onComputer = sheet({
    replies: {
      status: { ok: true, view: view({ status: "paused", reason: "paused_by_you" }), startable: true },
      review: { ok: false, error: "history_handoff_unavailable", web: true, view: view({ status: "paused", reason: "paused_by_you" }) },
    },
  });
  await flush(onComputer.window);
  await onComputer.click("Review what it found");
  assert.ok(onComputer.text().includes("Trace couldn’t open your History in Trace. Check Trace is connected, then try again."),
    "a computer has no app to pass it to");
});

test("on a computer, the year is reviewable once past 1 January", async () => {
  const handoffID = "00000000-0000-4000-8000-0000000000ac";
  const page = `https://www.tracefiction.test/import/history#handoff=${handoffID}`;
  const reading = view({ through: "2025-12-30", yearFirst: "2026-01-01" });
  let status = reading;
  const s = sheet({ replies: { status: () => ({ ok: true, view: status, startable: true }),
    review_year: { ok: true, view: reading, handoff: { handoffID, expiresAtMs: Date.now() + 60_000, url: page } },
    review: () => ({ ok: true, view: status, handoff: { handoffID: "00000000-0000-4000-8000-0000000000ad", expiresAtMs: Date.now() + 60_000,
      url: "https://www.tracefiction.test/import/history#handoff=00000000-0000-4000-8000-0000000000ad" } }) } });
  s.window.TRACE_EXTENSION_WEB_ORIGIN = "https://www.tracefiction.test";
  const tabs = [];
  s.window.browser.tabs.create = async (details) => { tabs.push(details.url); };
  await flush(s.window);
  assert.equal(s.$("#popup-history-heading").textContent, "Reading your History");
  assert.equal(s.text()[3], "Your 2026 stories are ready. You can review them now; Trace reads the rest of your History when you’re back on this tab.");
  assert.deepEqual(s.buttons(), ["Review 2026 in Trace", "Pause", "Stop and delete…"]);
  const acted = () => s.sent.map((message) => message.action).filter((action) => action !== "status");
  await s.click("Review 2026 in Trace");
  assert.deepEqual(acted(), ["review_year"]);
  assert.deepEqual(tabs, [page]);
  assert.equal(s.text()[3], "Your 2026 stories are open in Trace. If Trace didn’t open, tap Open in Trace.");
  assert.deepEqual(s.buttons(), ["Open in Trace", "Pause", "Stop and delete…"]);
  status = view({ status: "finished", reason: "reached_last_page", pagesRead: 31, works: 588, remainingMs: null, through: "2019-03-17", yearFirst: null });
  s.window.__traceAo3HistoryImportPanel.refresh();
  await flush(s.window);
  assert.deepEqual(s.buttons(), ["Review in Trace", "Clear from this device"]);
  await s.click("Review in Trace");
  assert.deepEqual(acted(), ["review_year", "review"]);
  assert.deepEqual(s.buttons(), ["Open in Trace", "Clear from this device"]);

  const paused = sheet({ replies: { status: { ok: true, view: reading, startable: true },
    review_year: { ok: true, view: reading, handoff: { handoffID, expiresAtMs: Date.now() + 60_000, url: page } },
    pause: { ok: true, view: view({ status: "paused", reason: "paused_by_you" }) } } });
  paused.window.TRACE_EXTENSION_WEB_ORIGIN = "https://www.tracefiction.test";
  paused.window.browser.tabs.create = async () => {};
  await flush(paused.window);
  await paused.click("Review 2026 in Trace");
  await paused.click("Pause");
  assert.deepEqual(paused.buttons(), ["Review what it found", "Continue", "Stop and delete…"]);

  const before = sheet({ replies: { status: { ok: true, view: view({ through: "2026-03-02", yearFirst: null }), startable: true } } });
  await flush(before.window);
  assert.deepEqual(before.buttons(), ["Pause", "Stop and delete…"], "not before the year is all kept, and never on iPhone");
});

test("History buttons are the popup's own ladder, in fixed slots", async () => {
  const s = sheet({ replies: { status: { ok: true, view: view({ through: "2025-12-30", yearFirst: "2026-01-01" }), startable: true } } });
  await flush(s.window);
  const slots = [...s.window.document.querySelectorAll(".popup-history-buttons button")];
  assert.deepEqual(slots.map((node) => [node.className, node.dataset.emphasis, node.dataset.tone ?? null]), [
    ["popup-cta", "primary", null], ["popup-cta", "secondary", null], ["popup-cta", "tertiary", "warning"],
  ]);
  assert.equal(s.window.document.querySelector("#popup-history .popup-earned-status-control"), null, "not the status chip");
  const ladder = s.$(".popup-history-buttons");
  assert.equal(ladder.dataset.slots, "fixed", "room for all three while it reads, so Settings stays put");
  const style = [...s.window.document.querySelectorAll("style")].map((node) => node.textContent).join("");
  assert.match(style, /\.popup-history-buttons\[data-slots="fixed"\]\{min-height:156px\}/, "48 + 48 + 44, with the gaps");
});

test("once sent to Trace, History is one line until it's cleared", async () => {
  const handoffID = "00000000-0000-4000-8000-000000000003";
  const finished = view({ status: "finished", reason: "reached_last_page", pagesRead: 31, works: 588, remainingMs: null });
  let status = finished;
  const s = sheet({
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
    replies: {
      status: () => ({ ok: true, view: status, startable: true }),
      review: () => {
        status = { ...finished, handedOffAt: Date.now() };
        return { ok: true, view: status, handoff: { handoffID, expiresAtMs: Date.now() + 60_000 } };
      },
      delete: () => {
        status = { status: "idle" };
        return { ok: true, view: status, startable: true };
      },
    },
  });
  const opened = [];
  s.window.openTraceApp = (url) => opened.push(url);
  await flush(s.window);
  assert.deepEqual(s.buttons(), ["Review in Trace", "Clear from this iPhone"]);
  await s.click("Review in Trace");
  const link = `traceauth://open?destination=history-import&handoff=${handoffID}`;
  assert.deepEqual(opened, [link]);
  assert.equal(s.$("#popup-history-heading").textContent, "History sent to Trace · 588 stories");
  assert.deepEqual(s.text().slice(1), [], "nothing more to read");
  assert.deepEqual(s.buttons(), ["Review again", "Clear"]);
  assert.equal(s.$(".popup-history-buttons").dataset.slots, "inline");
  await s.click("Review again");
  assert.deepEqual(opened, [link, link], "Review again reopens Trace while the hand-over lasts");

  await s.click("Clear");
  assert.equal(s.$("#popup-history-heading").textContent, "Clear your History from this iPhone?");
  assert.match(s.text()[1], /588 stories from your History will be removed from this iPhone\. Nothing in your Library changes\./);
  assert.deepEqual(s.buttons(), ["Clear 588 stories", "Keep"]);
  assert.equal(s.sent.some((m) => m.action === "delete"), false, "asks first");
  await s.click("Keep");
  assert.deepEqual(s.buttons(), ["Review again", "Clear"]);
  await s.click("Clear");
  await s.click("Clear 588 stories");
  assert.equal(s.sent.some((m) => m.action === "delete"), true);
  assert.deepEqual(s.buttons(), ["Import your whole History"]);

  const later = sheet({ replies: { status: { ok: true, view: { ...finished, handedOffAt: 1 }, startable: true },
    review: { ok: true, view: { ...finished, handedOffAt: 2 }, handoff: { handoffID, expiresAtMs: Date.now() + 60_000 } } } });
  const reopened = [];
  later.window.openTraceApp = (url) => reopened.push(url);
  await flush(later.window);
  assert.deepEqual(later.buttons(), ["Review again", "Clear"], "still one line on the next visit");
  await later.click("Review again");
  assert.deepEqual(later.sent.filter((m) => m.action !== "status").map((m) => m.action), ["review"], "a fresh hand-over once the last one lapsed");
  assert.deepEqual(reopened, [link]);
});

test("a start that cannot happen says why", async () => {
  const s = sheet({ replies: { start: { ok: false, error: "signed_out", view: { status: "idle" } } } });
  await flush(s.window);
  await s.click("Import your whole History");
  await s.click("Start reading");
  assert.ok(s.text().includes("Sign in to AO3 in this tab first, then try again."));
});

test("sits above Settings, or after the other imports", async () => {
  const reader = sheet();
  await flush(reader.window);
  assert.equal(reader.$("#popup-history").nextElementSibling, reader.$("#popup-earned-settings-row"));
  const ordinary = sheet({ readerView: false });
  await flush(ordinary.window);
  assert.equal(ordinary.$("#popup-history").previousElementSibling, ordinary.$("#popup-open-tabs-help"));
});

test("in the Safari reader view, the History entry waits under Add stories to Trace", async () => {
  const dom = new JSDOM(`<!doctype html><html><head></head><body data-trace-reader-view="true">
    <div id="popup-add-stories-list" class="popup-earned-extras"><button id="popup-import-open-tabs">Import open tabs</button></div>
    <div id="popup-earned-extras"><button id="popup-earned-settings-row">Settings</button></div>
    <div class="popup-actions"></div>
  </body></html>`, { runScripts: "outside-only", url: "safari-web-extension://trace-test/popup.html" });
  const { window } = dom;
  windows.push(window);
  let reply = { ok: true, view: { status: "idle" }, startable: true };
  window.browser = {
    runtime: { async sendMessage() { return reply; } },
    tabs: { async query() { return [{ id: TAB }]; } },
  };
  window.eval(PANEL);
  await flush(window);
  const root = window.document.getElementById("popup-history");
  const list = window.document.getElementById("popup-add-stories-list");
  assert.equal(root.parentNode, list, "an idle History entry is one of the imports, not on the reader's sheet");
  assert.equal(root.previousElementSibling, window.document.getElementById("popup-import-open-tabs"));

  reply = { ok: true, view: view(), startable: true };
  window.__traceAo3HistoryImportPanel.refresh();
  await flush(window);
  assert.equal(root.nextElementSibling, window.document.getElementById("popup-earned-settings-row"),
    "a History read under way shows its progress on the reader's sheet");

  window.document.body.dataset.traceReaderView = "add-stories";
  window.__traceAo3HistoryImportPanel.render();
  assert.equal(root.parentNode, list, "and with the imports while they are open");
});

function ao3Page(replies) {
  const dom = new JSDOM("<!doctype html><html><body><div id=\"main\">History</div></body></html>", {
    url: "https://archiveofourown.org/users/Sample_Reader/readings",
    pretendToBeVisual: true,
  });
  const { window } = dom;
  windows.push(window);
  const sent = [];
  window.browser = {
    runtime: {
      async sendMessage(message) {
        sent.push(message);
        return replies.shift() ?? { stop: true };
      },
    },
  };
  const saved = {};
  for (const name of ["document", "browser", "HTMLElement", "fetch"]) saved[name] = globalThis[name];
  globalThis.document = window.document;
  globalThis.browser = window.browser;
  const restore = () => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
    }
  };
  return { window, sent, restore };
}

function bar(window) {
  const root = window.document.getElementById("__traceAo3HistoryImportBarV1")?.shadowRoot ?? null;
  if (root === null) return null;
  const button = root.querySelector(".act");
  const close = root.querySelector(".close");
  return {
    title: root.querySelector(".title").textContent,
    line: root.querySelector(".line").textContent,
    button: button.hidden ? null : button,
    close: close.hidden ? null : close,
    track: !root.querySelector(".track").hidden,
    fill: root.querySelector(".fill").style.width,
    tokens: root.querySelector(".bar").getAttribute("style"),
    css: root.querySelector("style").textContent,
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

// A reader's own tap. jsdom's click() is untrusted, like a page script's, so
// mark the event trusted the way the browser does for a real tap.
const jsdomUtils = createRequire(import.meta.url)("jsdom/lib/jsdom/living/generated/utils.js");
function tap(button) {
  const event = new button.ownerDocument.defaultView.MouseEvent("click", { bubbles: true, cancelable: true, composed: true });
  const impl = jsdomUtils.implForWrapper(event);
  impl.isTrusted = true;
  jsdomUtils.implForWrapper(button)._dispatch(impl);
}

test("reading bar shows progress and its Pause stops the loop", async () => {
  const page = ao3Page([{ wait: 600_000, view: view() }, { stop: true, view: view({ status: "paused", reason: "paused_by_you" }) }]);
  try {
    assert.equal(ao3HistoryLoopInTab(MESSAGE, 2_097_152, 20_000), "started");
    await settle();
    let shown = bar(page.window);
    assert.deepEqual([shown.title, shown.line, shown.button.textContent], ["Reading your History", "Page 12 of 31 · 214 stories", "Pause"]);
    assert.equal(shown.close, null, "while it reads, Pause is the way to stop it");
    assert.equal(shown.fill, "35.5%");
    shown.button.click();
    await settle();
    assert.deepEqual(page.sent.map((m) => m.action), ["tab_tick", "tab_pause"]);
    shown = bar(page.window);
    assert.deepEqual([shown.title, shown.line, shown.button], ["Paused", "214 stories kept. To continue, tap the Trace button in your browser’s toolbar.", null]);
    assert.equal(shown.close.getAttribute("aria-label"), "Hide");
    shown.close.click();
    assert.equal(bar(page.window), null, "× takes the bar away");
    assert.equal(globalThis.__traceAo3HistoryImportLoopV1, undefined, "the loop is gone");
  } finally {
    page.restore();
  }
});

test("reading bar says when the year is ready, and Review sends it", async () => {
  const year = view({ through: "2025-12-30", yearFirst: "2026-01-01" });
  const page = ao3Page([{ wait: 600_000, view: year }, { ok: true, view: year }, { stop: true, view: view({ status: "paused", reason: "paused_by_you" }) }]);
  try {
    ao3HistoryLoopInTab(MESSAGE, 2_097_152, 20_000);
    await settle();
    let shown = bar(page.window);
    assert.deepEqual([shown.title, shown.line, shown.button.textContent, shown.button.dataset.emphasis],
      ["Your 2026 stories are ready", "Still reading: page 12 of 31.", "Review", "primary"]);
    assert.ok(shown.close, "and a small × to hide it");
    assert.equal(shown.track, true, "still reading, so the track stays");
    tap(shown.button);
    await settle();
    assert.deepEqual(page.sent.map((m) => m.action), ["tab_tick", "tab_review"]);
    shown = bar(page.window);
    assert.deepEqual([shown.title, shown.button.textContent], ["Your 2026 stories are in Trace", "Pause"]);
    shown.button.click();
    await settle();
    assert.equal(globalThis.__traceAo3HistoryImportLoopV1, undefined, "Pause still stops the loop");
  } finally {
    page.restore();
  }
});

test("reading bar shows History ready, hides with no run", async () => {
  const page = ao3Page([{ stop: true, view: view({ status: "finished", reason: "reached_last_page", pagesRead: 31, works: 588, remainingMs: null }) }]);
  try {
    ao3HistoryLoopInTab(MESSAGE, 2_097_152, 20_000);
    await settle();
    const shown = bar(page.window);
    assert.deepEqual([shown.title, shown.line, shown.button.textContent, shown.button.dataset.emphasis],
      ["Your History is ready", "588 stories found on AO3", "Review", "primary"]);
    assert.equal(shown.track, false, "no track once finished");
    assert.ok(shown.close);
    assert.equal(page.window.document.getElementById("__traceAo3HistoryImportBarV1").textContent, "", "no work or name on the page itself");
  } finally {
    page.restore();
  }
  const none = ao3Page([{ stop: true, view: { status: "idle" } }]);
  try {
    ao3HistoryLoopInTab(MESSAGE, 2_097_152, 20_000);
    await settle();
    assert.equal(bar(none.window), null);
  } finally {
    none.restore();
  }
});

test("the bar's Review sends the History, or points at the toolbar", async () => {
  const finished = view({ status: "finished", reason: "reached_last_page", pagesRead: 31, works: 588, remainingMs: null });
  const page = ao3Page([{ stop: true, view: finished }, { ok: true, view: { ...finished, handedOffAt: 1 } }]);
  try {
    ao3HistoryLoopInTab(MESSAGE, 2_097_152, 20_000);
    await settle();
    bar(page.window).button.click();
    await settle();
    assert.deepEqual(page.sent.map((m) => m.action), ["tab_tick"], "a page script's click hands nothing over");
    assert.equal(bar(page.window).title, "Your History is ready");
    tap(bar(page.window).button);
    await settle();
    assert.deepEqual(page.sent.map((m) => m.action), ["tab_tick", "tab_review"]);
    const shown = bar(page.window);
    assert.deepEqual([shown.title, shown.line, shown.button], ["History sent to Trace", "588 stories. You pick what to add in Trace.", null]);
  } finally {
    page.restore();
  }
  const refused = ao3Page([{ stop: true, view: finished }, { ok: false, error: "history_handoff_unavailable", view: finished }]);
  try {
    ao3HistoryLoopInTab(MESSAGE, 2_097_152, 20_000);
    await settle();
    tap(bar(refused.window).button);
    await settle();
    const shown = bar(refused.window);
    assert.deepEqual([shown.title, shown.line, shown.button.textContent],
      ["Your History is ready", "To review them, tap the Trace button in your browser’s toolbar.", "Review"]);
  } finally {
    refused.restore();
  }
});

test("with Increase Contrast, the bar takes the page panels' contrast greys", async () => {
  const finished = view({ status: "finished", reason: "reached_last_page", pagesRead: 31, works: 588, remainingMs: null });
  const savedMatchMedia = globalThis.matchMedia;
  const savedComputed = globalThis.getComputedStyle;
  let more = true;
  globalThis.matchMedia = (query) => ({ matches: more && query === "(prefers-contrast: more)" });
  const tokenValue = (tokens, name) => [...tokens.matchAll(new RegExp(`${name}:([^;]+)`, "g"))].at(-1)?.[1];
  try {
    const light = ao3Page([{ stop: true, view: finished }]);
    try {
      ao3HistoryLoopInTab(MESSAGE, 2_097_152, 20_000);
      await settle();
      const shown = bar(light.window);
      assert.equal(tokenValue(shown.tokens, "--text-2"), "#4a5561", "secondary ink: the app's Increase Contrast grey");
      assert.equal(tokenValue(shown.tokens, "--edge"), "#6b7681", "control edge, as on the status chips");
      assert.equal(tokenValue(shown.tokens, "--rule"), "#d8e0e7", "dividers stay");
      assert.match(shown.css, /\.close span\{[^}]*box-shadow:inset 0 0 0 1px var\(--edge\)/);
      assert.match(shown.css, /\.act\{[^}]*box-shadow:inset 0 0 0 1px var\(--edge\)/);
      assert.match(shown.css, /\.act\[data-emphasis=primary\]\{[^}]*box-shadow:none/, "the filled primary keeps no edge");
    } finally {
      light.restore();
    }
    const dark = ao3Page([{ stop: true, view: finished }]);
    dark.window.document.body.style.backgroundColor = "rgb(34, 34, 34)";
    globalThis.getComputedStyle = dark.window.getComputedStyle.bind(dark.window);
    try {
      ao3HistoryLoopInTab(MESSAGE, 2_097_152, 20_000);
      await settle();
      const shown = bar(dark.window);
      assert.equal(tokenValue(shown.tokens, "--text-2"), "#cbd2da");
      assert.equal(tokenValue(shown.tokens, "--edge"), "#9aa3ae");
    } finally {
      globalThis.getComputedStyle = savedComputed;
      dark.restore();
    }
    more = false;
    const plain = ao3Page([{ stop: true, view: finished }]);
    try {
      ao3HistoryLoopInTab(MESSAGE, 2_097_152, 20_000);
      await settle();
      const shown = bar(plain.window);
      assert.equal(tokenValue(shown.tokens, "--text-2"), "#5f6b76", "without it, the usual grey");
      assert.equal(tokenValue(shown.tokens, "--edge"), "transparent");
    } finally {
      plain.restore();
    }
  } finally {
    if (savedMatchMedia === undefined) delete globalThis.matchMedia;
    else globalThis.matchMedia = savedMatchMedia;
  }
});

test("the bar takes its colours from the page, not the phone", async () => {
  const finished = view({ status: "finished", reason: "reached_last_page", pagesRead: 31, works: 588, remainingMs: null });
  const light = ao3Page([{ stop: true, view: finished }]);
  try {
    ao3HistoryLoopInTab(MESSAGE, 2_097_152, 20_000);
    await settle();
    const shown = bar(light.window);
    assert.match(shown.tokens, /--surface:#ffffff/);
    assert.doesNotMatch(shown.css, /prefers-color-scheme/, "a dark phone on AO3's white skin gets a light bar");
  } finally {
    light.restore();
  }
  const dark = ao3Page([{ stop: true, view: finished }]);
  dark.window.document.body.style.backgroundColor = "rgb(34, 34, 34)";
  const saved = globalThis.getComputedStyle;
  globalThis.getComputedStyle = dark.window.getComputedStyle.bind(dark.window);
  try {
    ao3HistoryLoopInTab(MESSAGE, 2_097_152, 20_000);
    await settle();
    assert.match(bar(dark.window).tokens, /--surface:#121418/);
  } finally {
    globalThis.getComputedStyle = saved;
    dark.restore();
  }
});
