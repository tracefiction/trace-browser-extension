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

const onComputer = (state, extra = {}) => ({ ok: true, view: state, startable: true, web: true, pageMs: 8_000, ...extra });

function sheet({ readerView = true, replies = {}, userAgent = null } = {}) {
  const dom = new JSDOM(`<!doctype html><html><head></head><body>
    <div id="popup-earned-extras" ${readerView ? "" : "hidden"}><button id="popup-earned-settings-row">Settings</button></div>
    <div class="popup-actions"><button id="popup-import-open-tabs">Import open tabs</button><p id="popup-open-tabs-help"></p></div>
  </body></html>`, { runScripts: "outside-only", url: "safari-web-extension://trace-test/popup.html" });
  const { window } = dom;
  windows.push({ close: window.close.bind(window) });
  if (userAgent) Object.defineProperty(window.navigator, "userAgent", { value: userAgent });
  const sent = [];
  const opened = [];
  window.close = () => { opened.push("closed"); };
  window.browser = {
    runtime: {
      async sendMessage(message) {
        sent.push(message);
        const reply = replies[message.action];
        return typeof reply === "function" ? reply(message) : reply ?? { ok: true, view: { status: "idle" }, startable: true };
      },
    },
    tabs: { async query() { return [{ id: TAB }]; }, async create({ url }) { opened.push(url); } },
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
  const steps = () => [...window.document.querySelectorAll(".popup-history-steps li")].filter(visible).map((node) =>
    [...node.children].filter(visible).map((part) => part.textContent).join(" ") + (node.getAttribute("aria-current") ? " (current)" : ""));
  return { window, sent, opened, $, buttons, text, click, visible, steps };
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

test("on a computer, Continue in Trace opens only Trace's import page", async () => {
  const handoffID = "00000000-0000-4000-8000-0000000000aa";
  const finished = view({ status: "finished", reason: "reached_last_page", pagesRead: 31, works: 588, remainingMs: null });
  const page = `https://www.tracefiction.test/import/history#handoff=${handoffID}`;
  const run = async (url) => {
    const s = sheet({ replies: { status: onComputer(finished),
      review: { ok: true, view: finished, handoff: { handoffID, expiresAtMs: Date.now() + 60_000, url } } } });
    s.window.TRACE_EXTENSION_WEB_ORIGIN = "https://www.tracefiction.test";
    const tabs = [], apps = [];
    s.window.browser.tabs.create = async (details) => { tabs.push(details.url); };
    s.window.openTraceApp = (link) => apps.push(link);
    await flush(s.window);
    await s.click("Continue in Trace");
    return { s, tabs, apps };
  };
  const desk = await run(page);
  assert.deepEqual(desk.tabs, [page], "Trace's import page opens");
  assert.deepEqual(desk.apps, [], "no app link on a computer");
  await desk.s.click("Continue in Trace");
  assert.deepEqual(desk.tabs, [page, page], "and opens again from Continue in Trace");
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
  const finished = view({ status: "finished", reason: "reached_last_page", pagesRead: 31, works: 588, remainingMs: null });
  const desk = sheet({
    replies: {
      status: onComputer(finished),
      review: { ok: false, error: "history_handoff_unavailable", web: true, view: finished },
    },
  });
  await flush(desk.window);
  await desk.click("Continue in Trace");
  assert.ok(desk.text().includes("Trace couldn’t open your History. Check Trace is connected, then try again."),
    "a computer has no app to pass it to");
});

test("on a computer, the two steps and the words before starting", async () => {
  const s = sheet({ replies: { status: onComputer({ status: "idle" }), start: { ok: true, view: view({ pagesRead: 0, works: 0, totalPages: null, remainingMs: null }) } } });
  await flush(s.window);
  assert.deepEqual(s.buttons(), ["Import your whole History"]);
  assert.deepEqual(s.text(), ["Trace reads every page of your AO3 History, then you add the stories to your Library."]);
  s.$("#popup-history-entry").focus();
  await s.click("Import your whole History");
  assert.deepEqual(s.steps(), ["1 Read your History (current)", "2 Add to Library"]);
  assert.deepEqual(s.text(), [
    "Bring your AO3 History into Trace",
    "Trace reads your History list on AO3, page by page. Nothing on AO3 changes. When it’s done, you add the stories to your Library.",
    "500 stories take about 3 minutes. Keep this tab open in front of you while it works.",
    "Only you can see your AO3 History in Trace. It stays in this browser until you add it to your Library.",
  ]);
  assert.deepEqual(s.buttons(), ["Start", "Not now"]);
  assert.equal(s.window.document.activeElement, s.$("#popup-history-heading"), "the button the reader pressed is gone, so focus goes to the heading");
  const style = [...s.window.document.querySelectorAll("style")].map((node) => node.textContent).join("");
  assert.match(style, /#popup-history-heading:focus\{outline:none\}/, "like the popup's other headings that take focus");
  s.$("#popup-history [data-action='not_now']").focus();
  await s.click("Not now");
  assert.equal(s.window.document.activeElement, s.$("#popup-history-entry"));
  await s.click("Import your whole History");
  await s.click("Start");
  assert.deepEqual(s.sent.filter((m) => m.action === "start").map((m) => m.tabId), [TAB]);
  assert.equal(s.$("#popup-history-heading").textContent, "Reading your AO3 History");
});

test("on iPhone, focus stays where it was", async () => {
  const s = sheet({
    replies: {
      status: { ok: true, view: view(), startable: true },
      pause: { ok: true, view: view({ status: "paused", reason: "paused_by_you" }) },
    },
  });
  await flush(s.window);
  const pause = s.$("#popup-history [data-action='pause']");
  pause.focus();
  await s.click("Pause");
  assert.equal(s.$("#popup-history-heading").hasAttribute("tabindex"), false);
  assert.notEqual(s.window.document.activeElement, s.$("#popup-history-heading"));
  assert.equal(s.window.document.activeElement, pause, "still the button that was pressed");
});

test("Add stories doesn't promise a pick on a computer", async () => {
  const run = async (web, userAgent, touchPoints = 0) => {
    const dom = new JSDOM(`<!doctype html><html><head></head><body>
      <div id="popup-add-stories"><p id="popup-add-stories-lead">Bring in stories you’ve already read. You pick what to add in Trace.</p>
      <div id="popup-add-stories-list"></div></div><div class="popup-actions"></div>
    </body></html>`, { runScripts: "outside-only", url: "safari-web-extension://trace-test/popup.html" });
    windows.push(dom.window);
    Object.defineProperty(dom.window.navigator, "userAgent", { value: userAgent });
    Object.defineProperty(dom.window.navigator, "maxTouchPoints", { value: touchPoints });
    dom.window.browser = {
      runtime: { async sendMessage() { return { ok: true, view: { status: "idle" }, startable: true, web }; } },
      tabs: { async query() { return [{ id: TAB }]; } },
    };
    dom.window.eval(PANEL);
    await flush(dom.window);
    return dom.window.document.getElementById("popup-add-stories-lead").textContent;
  };
  const before = async (answer) => {
    const dom = new JSDOM(`<!doctype html><html><head></head><body>
      <div id="popup-add-stories"><p id="popup-add-stories-lead">Bring in stories you’ve already read. You pick what to add in Trace.</p>
      <div id="popup-add-stories-list"></div></div><div class="popup-actions"></div>
    </body></html>`, { runScripts: "outside-only", url: "chrome-extension://trace-test/popup.html" });
    windows.push(dom.window);
    let reply = null;
    dom.window.browser = {
      runtime: { sendMessage: () => new Promise((resolve, reject) => { reply = { resolve, reject }; }) },
      tabs: { async query() { return [{ id: TAB }]; } },
    };
    dom.window.eval(PANEL);
    await flush(dom.window);
    const lead = dom.window.document.getElementById("popup-add-stories-lead");
    const waiting = lead.style.visibility;
    answer(reply);
    await flush(dom.window);
    return [waiting, lead.style.visibility, lead.textContent];
  };
  assert.deepEqual(await before((reply) => reply.resolve({ ok: true, view: { status: "idle" }, startable: true, web: true })),
    ["hidden", "", "Bring in stories you’ve already read."], "no iPhone words before Trace says it's a computer");
  assert.deepEqual(await before((reply) => reply.reject(new Error("gone"))),
    ["hidden", "", "Bring in stories you’ve already read. You pick what to add in Trace."]);
  const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
  assert.equal(await run(true, "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36"),
    "Bring in stories you’ve already read.");
  assert.equal(await run(false, mac), "Bring in stories you’ve already read. You pick what to add in Trace.", "Safari on a Mac hands it to the app");
  assert.equal(await run(false, mac, 5), "Bring in stories you’ve already read. You pick what to add in Trace.", "and so does an iPad asking for the desktop site");
});

test("on a computer, reading has no year to review", async () => {
  const reading = view({ through: "2025-12-30", yearFirst: "2026-01-01" });
  const s = sheet({ replies: { status: onComputer(reading) } });
  await flush(s.window);
  assert.deepEqual(s.steps(), ["1 Read your History (current)", "2 Add to Library"]);
  assert.deepEqual(s.text(), [
    "Reading your AO3 History",
    "Page 12 of 31",
    "About 3 minutes left",
    "Keep this tab in front of you. If you switch to another, Trace waits, then carries on when you come back.",
  ]);
  assert.deepEqual(s.buttons(), ["Pause", "Cancel the import"]);
  assert.equal(s.$("#popup-history [data-action='ask_delete']").dataset.emphasis, "tertiary");

  const long = sheet({ replies: { status: onComputer(view({ pagesRead: 40, totalPages: 71, remainingMs: 20_000 })) } });
  await flush(long.window);
  assert.deepEqual(long.text().slice(1), [
    "Page 41 of 71",
    "Less than a minute left",
    "Keep this tab in front of you. If you switch to another, Trace waits, then carries on when you come back. You can also pause and finish another day.",
  ]);
  const unknown = sheet({ replies: { status: onComputer(view({ pagesRead: 0, totalPages: null, works: 0, remainingMs: null })) } });
  await flush(unknown.window);
  assert.deepEqual(unknown.text().slice(1, 2), ["Page 1 · 0 stories so far"]);
});

test("on a computer, a long time left is in hours", async () => {
  const left = async (remainingMs) => {
    const s = sheet({ replies: { status: onComputer(view({ pagesRead: 1, totalPages: 5_000, remainingMs })) } });
    await flush(s.window);
    return s.text()[2];
  };
  assert.equal(await left(90 * 60_000), "About 90 minutes left");
  assert.equal(await left(95 * 60_000), "About 2 hours left");
  assert.equal(await left(11 * 3_600_000), "About 11 hours left");
});

test("on a computer, Pause and Carry on", async () => {
  let release = null;
  const s = sheet({
    replies: {
      status: onComputer(view()),
      pause: { ok: true, view: view({ status: "paused", reason: "paused_by_you" }) },
      resume: () => new Promise((resolve) => { release = () => resolve({ ok: true, view: view() }); }),
    },
  });
  await flush(s.window);
  s.$("#popup-history [data-action='pause']").focus();
  await s.click("Pause");
  assert.equal(s.$("#popup-history-heading").textContent, "Paused");
  assert.deepEqual(s.text().slice(1), ["Trace has found 214 stories so far. Press Carry on to pick up from here."]);
  assert.deepEqual(s.buttons(), ["Carry on", "Cancel the import"], "nothing to add partway when the reader paused");
  assert.equal(s.window.document.activeElement, s.$("#popup-history-heading"), "Pause doesn't become Carry on under the reader's focus");
  await s.click("Carry on");
  assert.deepEqual(s.buttons(), ["Carrying on…", "Cancel the import"]);
  release();
  await flush(s.window);
  assert.equal(s.$("#popup-history-heading").textContent, "Reading your AO3 History");

  const early = sheet({ replies: { status: onComputer(view({ status: "paused", reason: "paused_by_you", pagesRead: 0, works: 0 })) } });
  await flush(early.window);
  assert.deepEqual(early.text().slice(1), ["Trace hasn’t found any stories yet. Press Carry on to pick up from here."]);

  const signedOut = sheet({ replies: { status: onComputer(view({ status: "paused", reason: "signed_out" })) } });
  await flush(signedOut.window);
  assert.deepEqual(signedOut.text().slice(1), ["Sign in to AO3 in this tab, then press Carry on.", "214 stories found so far."]);
  const words = async (reason) => {
    const paused = sheet({ replies: { status: onComputer(view({ status: "paused", reason })) } });
    await flush(paused.window);
    return paused.text()[1];
  };
  assert.equal(await words("server_error"), "AO3 isn’t answering properly right now. Try Carry on again later.");
  assert.equal(await words("retry_later"), "AO3 asked Trace to wait a while. Try Carry on again later; Trace waits until AO3 is ready.");
  assert.equal(await words("storage_full"), "This browser has no room to keep more. Free some space, then press Carry on.");
  const limit = sheet({ replies: { status: onComputer(view({ status: "paused", reason: "page_limit" })) } });
  await flush(limit.window);
  assert.deepEqual(limit.buttons(), ["Continue in Trace", "Cancel the import"], "nothing to carry on, but what it found can still go to Trace");
});

test("on a computer, a read AO3 stopped can still add what it found", async () => {
  const handoffID = "00000000-0000-4000-8000-0000000000af";
  const stopped = view({ status: "paused", reason: "server_error" });
  const s = sheet({ replies: { status: onComputer(stopped),
    review: { ok: true, view: { ...stopped, sentToWebAt: Date.now() }, handoff: { handoffID, expiresAtMs: Date.now() + 60_000,
      url: `https://www.tracefiction.test/import/history#handoff=${handoffID}` } } } });
  s.window.TRACE_EXTENSION_WEB_ORIGIN = "https://www.tracefiction.test";
  const tabs = [];
  s.window.browser.tabs.create = async (details) => { tabs.push(details.url); };
  await flush(s.window);
  assert.deepEqual(s.buttons(), ["Carry on", "Add what Trace has found so far", "Cancel the import"]);
  assert.equal(s.$("#popup-history [data-action='review']").dataset.emphasis, "tertiary", "quietly, below Carry on");
  await s.click("Add what Trace has found so far");
  assert.equal(tabs.length, 1);
  assert.deepEqual(s.buttons(), ["Carry on", "Continue in Trace", "Cancel the import"]);
  await s.click("Cancel the import");
  assert.deepEqual(s.text().slice(1),
    ["The 214 stories Trace has read so far will be removed from the extension. A copy may stay on Trace’s import page for up to 7 days, or until you add it."]);
  assert.deepEqual(s.buttons(), ["Cancel the import", "Keep the import"]);

  const empty = sheet({ replies: { status: onComputer(view({ status: "paused", reason: "server_error", works: 0 })) } });
  await flush(empty.window);
  assert.deepEqual(empty.buttons(), ["Carry on", "Cancel the import"]);
});

test("on a computer, Cancel the import asks first", async () => {
  const s = sheet({
    replies: {
      status: onComputer(view()),
      delete: { ok: true, view: { status: "idle" }, startable: true },
    },
  });
  await flush(s.window);
  s.$("#popup-history [data-action='ask_delete']").focus();
  await s.click("Cancel the import");
  assert.equal(s.$("#popup-history-heading").textContent, "Cancel the import?");
  assert.deepEqual(s.text().slice(1), ["The 214 stories Trace has read so far will be removed from this browser. Nothing in your Library or on AO3 changes."]);
  assert.deepEqual(s.buttons(), ["Cancel the import", "Keep the import"]);
  assert.equal(s.$("#popup-history [data-action='delete']").dataset.tone, "warning");
  assert.equal(s.window.document.activeElement, s.$("#popup-history-heading"), "a second press doesn't cancel");
  assert.equal(s.sent.some((m) => m.action === "delete"), false);
  await s.click("Keep the import");
  assert.equal(s.$("#popup-history-heading").textContent, "Reading your AO3 History");
  await s.click("Cancel the import");
  await s.click("Cancel the import");
  assert.equal(s.sent.some((m) => m.action === "delete"), true);
  assert.deepEqual(s.buttons(), ["Import your whole History"]);

  const nothing = sheet({ replies: { status: onComputer(view({ status: "paused", reason: "history_off", pagesRead: 0, works: 0 })) } });
  await flush(nothing.window);
  await nothing.click("Cancel the import");
  assert.deepEqual(nothing.text().slice(1), ["Nothing in your Library or on AO3 changes."]);
});

test("on a computer, the words when something fails", async () => {
  const full = sheet({ replies: { status: onComputer({ status: "idle" }), start: { ok: false, error: "storage_full", view: { status: "idle" } } } });
  await flush(full.window);
  await full.click("Import your whole History");
  await full.click("Start");
  assert.ok(full.text().includes("This browser has no room to keep your History."));
  const silent = sheet({ replies: { status: onComputer(view()), pause: () => Promise.reject(new Error("gone")) } });
  await flush(silent.window);
  await silent.click("Pause");
  assert.ok(silent.text().includes("Trace didn’t answer. Close and reopen this popup."));
});

test("on a computer, a finished read goes on to Add to Library", async () => {
  const handoffID = "00000000-0000-4000-8000-0000000000ae";
  const finished = view({ status: "finished", reason: "reached_last_page", pagesRead: 31, works: 588, later: 2, deleted: 11, unreadable: 2, remainingMs: null });
  let status = finished;
  const s = sheet({
    replies: {
      status: () => onComputer(status),
      review: () => {
        status = { ...finished, handedOffAt: Date.now(), sentToWebAt: Date.now() };
        return { ok: true, view: status, handoff: { handoffID, expiresAtMs: Date.now() + 60_000,
          url: `https://www.tracefiction.test/import/history#handoff=${handoffID}` } };
      },
      delete: () => {
        status = { status: "idle" };
        return { ok: true, view: status, startable: true };
      },
    },
  });
  s.window.TRACE_EXTENSION_WEB_ORIGIN = "https://www.tracefiction.test";
  s.window.browser.tabs.create = async () => {};
  await flush(s.window);
  assert.deepEqual(s.steps(), ["✓ Read your History , done", "2 Add to Library (current)"]);
  assert.deepEqual(s.text(), [
    "588 stories found",
    "Trace has finished reading. Next, add them to your Library.",
    "2 marked for later · 11 deleted stories left out · 2 rows Trace couldn’t read.",
  ]);
  assert.deepEqual(s.buttons(), ["Continue in Trace", "Cancel the import"]);
  await s.click("Cancel the import");
  assert.equal(s.text()[1], "The 588 stories Trace found will be removed from this browser. Nothing in your Library or on AO3 changes.");
  await s.click("Keep the import");
  await s.click("Continue in Trace");
  assert.equal(s.$("#popup-history-heading").textContent, "Ready in Trace · 588 stories");
  assert.deepEqual(s.buttons(), ["Continue in Trace", "Remove from the extension"]);
  await s.click("Remove from the extension");
  assert.equal(s.$("#popup-history-heading").textContent, "Remove your History from the extension?");
  assert.deepEqual(s.text().slice(1),
    ["The 588 stories Trace found will be removed from the extension. A copy may stay on Trace’s import page for up to 7 days, or until you add it."]);
  assert.deepEqual(s.buttons(), ["Remove from the extension", "Keep"]);
  await s.click("Remove from the extension");
  assert.equal(s.sent.some((m) => m.action === "delete"), true);

  const one = sheet({ replies: { status: onComputer(view({ status: "finished", reason: "reached_last_page", pagesRead: 1, totalPages: 1, works: 1, remainingMs: null })) } });
  await flush(one.window);
  assert.deepEqual(one.text(), ["1 story found", "Trace has finished reading. Next, add it to your Library."]);

  const none = sheet({ replies: { status: onComputer(view({ status: "finished", reason: "reached_last_page", pagesRead: 1, totalPages: 1, works: 0, remainingMs: null })) } });
  await flush(none.window);
  assert.deepEqual(none.text(), ["No stories found", "Your AO3 History is empty or turned off. You can turn it on in AO3’s Preferences."]);
  assert.deepEqual(none.buttons(), ["Close"], "nothing to add, and nothing to lose");
  await none.click("Close");
  assert.deepEqual(none.sent.filter((m) => m.action !== "status").map((m) => m.action), ["delete"], "without asking first");
});

test("on a computer, removing shows Removing…, not Preparing…", async () => {
  const finished = view({ status: "finished", reason: "reached_last_page", pagesRead: 31, works: 588, remainingMs: null });
  let release = null;
  const s = sheet({ replies: { status: onComputer(finished),
    delete: () => new Promise((resolve) => { release = () => resolve({ ok: true, view: { status: "idle" }, startable: true }); }) } });
  await flush(s.window);
  await s.click("Cancel the import");
  await s.click("Cancel the import");
  assert.deepEqual(s.buttons(), ["Removing…", "Keep the import"]);
  assert.equal(s.text().includes("Getting your History ready for Trace…"), false);
  release();
  await flush(s.window);
  assert.deepEqual(s.buttons(), ["Import your whole History"]);
});

test("on iPhone, a year ready mid-read changes nothing", async () => {
  const s = sheet({
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
    replies: { status: { ok: true, view: view({ through: "2025-12-30", yearFirst: "2026-01-01" }), startable: true, web: false } },
  });
  await flush(s.window);
  assert.deepEqual(s.steps(), [], "no steps: the app has its own");
  assert.equal(s.$("#popup-history-heading").textContent, "Reading your History");
  assert.deepEqual(s.buttons(), ["Pause", "Stop and delete…"]);
});

test("History buttons are the popup's own ladder, in fixed slots", async () => {
  const s = sheet({ replies: { status: { ok: true, view: view({ status: "paused", reason: "paused_by_you" }), startable: true } } });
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

test("the reading bar offers no year partway through", async () => {
  const year = view({ through: "2025-12-30", yearFirst: "2026-01-01" });
  for (const web of [false, true]) {
    const page = ao3Page([{ wait: 600_000, view: year }]);
    try {
      ao3HistoryLoopInTab(MESSAGE, 2_097_152, 20_000, web);
      await settle();
      const shown = bar(page.window);
      assert.deepEqual([shown.title, shown.line, shown.button.textContent, shown.close],
        web ? ["Reading your AO3 History", "Page 12 of 31 · About 3 minutes left", "Pause", null]
          : ["Reading your History", "Page 12 of 31 · 214 stories", "Pause", null]);
      shown.button.click();
      await settle();
      assert.equal(globalThis.__traceAo3HistoryImportLoopV1, undefined);
    } finally {
      page.restore();
    }
  }
});

test("on Android, the bar points at the browser's menu", async (t) => {
  const navigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { configurable: true,
    value: { userAgent: "Mozilla/5.0 (Android 15; Mobile; rv:146.0) Gecko/146.0 Firefox/146.0" } });
  t.after(() => { Object.defineProperty(globalThis, "navigator", navigator); });
  const page = ao3Page([{ stop: true, view: view({ status: "paused", reason: "paused_by_you" }) }]);
  try {
    ao3HistoryLoopInTab(MESSAGE, 2_097_152, 20_000, true);
    await settle();
    assert.equal(bar(page.window).line, "Trace has found 214 stories so far. To carry on, open Trace from your browser’s menu.");
  } finally {
    page.restore();
  }
});

const ANDROID = "Mozilla/5.0 (Android 15; Mobile; rv:146.0) Gecko/146.0 Firefox/146.0";

test("on Android, the popup closes once reading starts", async () => {
  const start = { ok: true, reading: true, view: view({ pagesRead: 0, works: 0, totalPages: null, remainingMs: null }) };
  for (const [userAgent, opened] of [[ANDROID, ["closed"]], [null, []]]) {
    const s = sheet({ userAgent, replies: { status: onComputer({ status: "idle" }), start } });
    await flush(s.window);
    await s.click("Import your whole History");
    await s.click("Start");
    assert.deepEqual(s.opened, opened);
  }
  const resumed = sheet({ userAgent: ANDROID, replies: {
    status: onComputer(view({ status: "paused", reason: "paused_by_you" })), resume: { ok: true, reading: true, view: view() } } });
  await flush(resumed.window);
  await resumed.click("Carry on");
  assert.deepEqual(resumed.opened, ["closed"]);
});

test("on Android, the popup stays when reading can't start", async () => {
  const refused = sheet({ userAgent: ANDROID, replies: {
    status: onComputer({ status: "idle" }), start: { ok: false, error: "signed_out" } } });
  await flush(refused.window);
  await refused.click("Import your whole History");
  await refused.click("Start");
  assert.deepEqual(refused.opened, []);
  assert.match(refused.text().join(" "), /Sign in to AO3/);

  const away = sheet({ userAgent: ANDROID, replies: {
    status: onComputer(view({ status: "paused", reason: "paused_by_you" })), resume: { ok: true, reading: false, view: view() } } });
  await flush(away.window);
  await away.click("Carry on");
  assert.deepEqual(away.opened, [], "the page didn't take it up");
});

test("on Android, the popup says to close it while reading", async () => {
  const s = sheet({ userAgent: ANDROID, replies: { status: onComputer(view()) } });
  await flush(s.window);
  assert.match(s.text().join(" "), /Close this to carry on\. Trace reads while the AO3 page is on your screen\./);
  assert.doesNotMatch(s.text().join(" "), /Keep this tab in front/);
});

test("on Android, Continue in Trace closes the popup too", async () => {
  const id = "11111111-2222-4333-8444-555555555555";
  const url = `https://tracefiction.com/import/history#handoff=${id}`;
  const done = view({ status: "finished", reason: "reached_last_page" });
  for (const [userAgent, opened] of [[ANDROID, [url, "closed"]], [null, [url]]]) {
    const s = sheet({ userAgent, replies: { status: onComputer(done),
      review: { ok: true, view: done, handoff: { handoffID: id, expiresAtMs: Date.now() + 60_000, url } } } });
    s.window.TRACE_EXTENSION_WEB_ORIGIN = "https://tracefiction.com";
    await flush(s.window);
    await s.click("Continue in Trace");
    assert.deepEqual(s.opened, opened);
  }
});

function wakeLocks(t, userAgent) {
  const locks = [];
  const navigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { userAgent, wakeLock: {
    async request() {
      const lock = { released: false, async release() { lock.released = true; } };
      locks.push(lock);
      return lock;
    },
  } } });
  t.after(() => { Object.defineProperty(globalThis, "navigator", navigator); });
  return locks;
}

const nextTick = async () => {
  globalThis.__traceAo3HistoryImportLoopV1.poke();
  await new Promise((resolve) => setTimeout(resolve, 560));
};

test("on Android, the screen stays on only while Trace reads", async (t) => {
  const locks = wakeLocks(t, ANDROID);
  const page = ao3Page([{ wait: 600_000, view: view() }, { wait: 600_000, view: view() },
    { stop: true, view: view({ status: "paused", reason: "paused_by_you" }) }]);
  try {
    ao3HistoryLoopInTab(MESSAGE, 2_097_152, 20_000, true);
    await settle();
    assert.deepEqual(locks.map((lock) => lock.released), [false]);
    locks[0].released = true;
    await nextTick();
    assert.deepEqual(locks.map((lock) => lock.released), [true, false], "asked again once the browser let go");
    bar(page.window).button.click();
    await settle();
    assert.deepEqual(locks.map((lock) => lock.released), [true, true]);
  } finally {
    page.restore();
  }
});

test("the popup says when it can't open a saved History", async () => {
  let failing = true;
  const s = sheet({ replies: { status: () => failing
    ? { ok: false, error: "storage_read_failed", startable: true, web: true } : onComputer({ status: "idle" }) } });
  await flush(s.window);
  assert.deepEqual(s.buttons(), []);
  assert.match(s.text().join(" "), /can’t open what it saved of your AO3 History right now/);
  failing = false;
  s.window.__traceAo3HistoryImportPanel.refresh();
  await flush(s.window);
  assert.deepEqual(s.buttons(), ["Import your whole History"]);
});

test("a Pause that fails says so and keeps reading", async () => {
  const page = ao3Page([{ wait: 600_000, view: view() }, { ok: false }, { stop: true, view: view({ status: "paused", reason: "paused_by_you" }) }]);
  try {
    ao3HistoryLoopInTab(MESSAGE, 2_097_152, 20_000, true);
    await settle();
    bar(page.window).button.click();
    await settle();
    assert.equal(bar(page.window).line, "Trace couldn’t pause. Try again.");
    assert.equal(bar(page.window).button.disabled, false);
    assert.ok(globalThis.__traceAo3HistoryImportLoopV1);
    bar(page.window).button.click();
    await settle();
    assert.equal(bar(page.window).title, "Paused");
    assert.equal(globalThis.__traceAo3HistoryImportLoopV1, undefined);
  } finally {
    page.restore();
  }
});

test("on Android, a tab showing the desktop site stays on, and sleeps when nothing is read", async (t) => {
  const locks = wakeLocks(t, "Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0");
  const page = ao3Page([{ wait: 600_000, view: view() }, { wait: 600_000, reading: false }, { stop: true }]);
  try {
    ao3HistoryLoopInTab(MESSAGE, 2_097_152, 20_000, true, true);
    await settle();
    assert.deepEqual(locks.map((lock) => lock.released), [false]);
    await nextTick();
    assert.deepEqual(locks.map((lock) => lock.released), [true]);
    await nextTick();
  } finally {
    page.restore();
  }
});

test("on Android, a screen lock granted after Pause is let go", async (t) => {
  const locks = wakeLocks(t, ANDROID);
  const request = navigator.wakeLock.request;
  let grant;
  navigator.wakeLock.request = () => new Promise((resolve) => { grant = async () => resolve(await request()); });
  const page = ao3Page([{ wait: 600_000, view: view() }, { stop: true, view: view({ status: "paused", reason: "paused_by_you" }) }]);
  try {
    ao3HistoryLoopInTab(MESSAGE, 2_097_152, 20_000, true);
    await settle();
    bar(page.window).button.click();
    await settle();
    await grant();
    await settle();
    assert.deepEqual(locks.map((lock) => lock.released), [true]);
  } finally {
    page.restore();
  }
});

test("on Android, the screen can turn off when Trace stops answering", async (t) => {
  const locks = wakeLocks(t, ANDROID);
  const page = ao3Page([{ wait: 600_000, view: view() }, "no answer", { stop: true }]);
  try {
    ao3HistoryLoopInTab(MESSAGE, 2_097_152, 20_000, true);
    await settle();
    await nextTick();
    assert.deepEqual(locks.map((lock) => lock.released), [true]);
    await nextTick();
  } finally {
    page.restore();
  }
});

test("on a computer, the screen is left alone", async (t) => {
  const locks = wakeLocks(t, "Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0");
  const page = ao3Page([{ wait: 600_000, view: view() }, { stop: true }]);
  try {
    ao3HistoryLoopInTab(MESSAGE, 2_097_152, 20_000, true);
    await settle();
    assert.equal(locks.length, 0);
    bar(page.window).button.click();
    await settle();
  } finally {
    page.restore();
  }
});

test("on a computer, the bar uses the popup's words", async () => {
  const paused = ao3Page([{ stop: true, view: view({ status: "paused", reason: "paused_by_you" }) }]);
  try {
    ao3HistoryLoopInTab(MESSAGE, 2_097_152, 20_000, true);
    await settle();
    const shown = bar(paused.window);
    assert.deepEqual([shown.title, shown.line, shown.button],
      ["Paused", "Trace has found 214 stories so far. To carry on, click the Trace button in your browser’s toolbar.", null]);
  } finally {
    paused.restore();
  }
  const finished = view({ status: "finished", reason: "reached_last_page", pagesRead: 31, works: 588, remainingMs: null });
  const page = ao3Page([{ stop: true, view: finished }, { ok: true, view: { ...finished, handedOffAt: 1 } }]);
  try {
    ao3HistoryLoopInTab(MESSAGE, 2_097_152, 20_000, true);
    await settle();
    let shown = bar(page.window);
    assert.deepEqual([shown.title, shown.line, shown.button.textContent], ["588 stories found", "Next, add them to your Library.", "Continue in Trace"]);
    tap(shown.button);
    await settle();
    shown = bar(page.window);
    assert.deepEqual([shown.title, shown.line, shown.button], ["Ready in Trace", "Next, add your 588 stories to your Library.", null]);
  } finally {
    page.restore();
  }
  const refused = ao3Page([{ stop: true, view: finished }, { ok: false, error: "history_handoff_unavailable", view: finished }]);
  try {
    ao3HistoryLoopInTab(MESSAGE, 2_097_152, 20_000, true);
    await settle();
    tap(bar(refused.window).button);
    await settle();
    assert.equal(bar(refused.window).line, "To add them, click the Trace button in your browser’s toolbar.");
  } finally {
    refused.restore();
  }
  const one = ao3Page([{ stop: true, view: { ...finished, works: 1 } },
    { ok: false, error: "history_handoff_unavailable", view: { ...finished, works: 1 } }, { ok: true, view: { ...finished, works: 1, handedOffAt: 1 } }]);
  try {
    ao3HistoryLoopInTab(MESSAGE, 2_097_152, 20_000, true);
    await settle();
    assert.deepEqual([bar(one.window).title, bar(one.window).line], ["1 story found", "Next, add it to your Library."]);
    tap(bar(one.window).button);
    await settle();
    assert.equal(bar(one.window).line, "To add it, click the Trace button in your browser’s toolbar.");
    tap(bar(one.window).button);
    await settle();
    assert.deepEqual([bar(one.window).title, bar(one.window).line], ["Ready in Trace", "Next, add your story to your Library."]);
  } finally {
    one.restore();
  }
  const none = ao3Page([{ stop: true, view: { ...finished, works: 0 } }]);
  try {
    ao3HistoryLoopInTab(MESSAGE, 2_097_152, 20_000, true);
    await settle();
    assert.deepEqual([bar(none.window).title, bar(none.window).line, bar(none.window).button],
      ["No stories found", "Your AO3 History is empty or turned off.", null]);
  } finally {
    none.restore();
  }
  const limit = ao3Page([{ stop: true, view: view({ status: "paused", reason: "page_limit" }) }]);
  try {
    ao3HistoryLoopInTab(MESSAGE, 2_097_152, 20_000, true);
    await settle();
    assert.equal(bar(limit.window).line, "Trace stopped at its page limit. To add what it found, click the Trace button in your browser’s toolbar.");
  } finally {
    limit.restore();
  }
  const off = ao3Page([{ stop: true, view: view({ status: "paused", reason: "history_empty", pagesRead: 0, works: 0 }) }]);
  try {
    ao3HistoryLoopInTab(MESSAGE, 2_097_152, 20_000, true);
    await settle();
    assert.equal(bar(off.window).line, "Your AO3 History is empty or turned off.", "nothing to carry on");
  } finally {
    off.restore();
  }
  const early = ao3Page([{ stop: true, view: view({ status: "paused", reason: "paused_by_you", pagesRead: 0, works: 0 }) }]);
  try {
    ao3HistoryLoopInTab(MESSAGE, 2_097_152, 20_000, true);
    await settle();
    assert.equal(bar(early.window).line, "To carry on, click the Trace button in your browser’s toolbar.");
  } finally {
    early.restore();
  }
});

test("on a computer, the bar gives a long time left in hours", async () => {
  const page = ao3Page([{ wait: 600_000, view: view({ pagesRead: 1, totalPages: 5_000, remainingMs: 11 * 3_600_000 }) }]);
  try {
    ao3HistoryLoopInTab(MESSAGE, 2_097_152, 20_000, true);
    await settle();
    const shown = bar(page.window);
    assert.equal(shown.line, "Page 2 of 5000 · About 11 hours left");
    shown.button.click();
    await settle();
  } finally {
    page.restore();
  }
});

test("the bar learns it's on a computer from Trace, not only when it starts", async () => {
  const finished = view({ status: "finished", reason: "reached_last_page", pagesRead: 31, works: 588, remainingMs: null });
  const page = ao3Page([{ stop: true, web: true, view: finished }]);
  try {
    ao3HistoryLoopInTab(MESSAGE, 2_097_152, 20_000, false);
    await settle();
    assert.deepEqual([bar(page.window).title, bar(page.window).button.textContent], ["588 stories found", "Continue in Trace"]);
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
