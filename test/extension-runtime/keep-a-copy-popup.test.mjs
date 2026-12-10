import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { JSDOM } from "jsdom";

const HTML = fs.readFileSync(new URL("../../src/keep-a-copy/popup.html", import.meta.url), "utf8").replace(/<script[^>]*><\/script>/, "");
const NOW = new Date(2026, 9, 30, 14, 3).getTime();
const at = (hours, minutes, days = 0) => new Date(2026, 9, 30 + days, hours, minutes).getTime();

const SETTINGS = { enabled: true, triggers: { bookmark: true, later: true, subscribe: true, kudos: true, open: false }, weeklyCheck: false, format: "epub", locked: false };
const VIEW = {
  settings: SETTINGS, user: "Reader", kept: 1210, withCopy: 1204, waiting: 0, skipped: {}, run: null, stopped: null, backup: null,
  lastCopyAt: at(14, 2), canHideDownloads: true, htmlInstead: false,
};

let imports = 0;

async function open(first, { onMessage } = {}) {
  const dom = new JSDOM(HTML, { url: "chrome-extension://keep/popup.html" });
  const box = { view: first, sent: [], document: dom.window.document };
  const realNow = Date.now;
  Date.now = () => NOW;
  globalThis.document = dom.window.document;
  globalThis.chrome = {
    runtime: {
      sendMessage: async (message) => {
        box.sent.push(message);
        return onMessage?.(message, box) ?? box.view;
      },
    },
  };
  const interval = globalThis.setInterval;
  globalThis.setInterval = () => 0;
  imports += 1;
  await import(`../../.trace-build/extension-runtime/keep-a-copy-popup.mjs?open=${imports}`);
  globalThis.setInterval = interval;
  await new Promise((resolve) => setImmediate(resolve));
  box.text = (id) => dom.window.document.getElementById(id).textContent;
  box.shown = (id) => !dom.window.document.getElementById(id).hasAttribute("hidden");
  box.click = async (id) => {
    dom.window.document.getElementById(id).dispatchEvent(new dom.window.Event("click"));
    await new Promise((resolve) => setImmediate(resolve));
  };
  box.done = () => { Date.now = realNow; };
  return box;
}

const HOME_SECTIONS = ["off", "notice", "status", "backupBlock", "swapBlock", "triggers", "formatRow", "backupStart", "skippedRow", "foldRow"];
const shownOf = (box) => HOME_SECTIONS.filter((id) => box.shown(id));

test("off shows one line and the footer", async () => {
  const box = await open({ ...VIEW, settings: { ...SETTINGS, enabled: false } });
  assert.deepEqual(shownOf(box), ["off"]);
  assert.equal(box.text("off"), "Keeps AO3's own file of the stories you keep, on this computer.");
  assert.equal(box.document.getElementById("enabled").getAttribute("aria-pressed"), "false");
  assert.equal(box.document.getElementById("enabled").getAttribute("aria-label"), "Keep copies");
  assert.equal(box.text("name"), "Keep a Copy");
  assert.equal(box.document.querySelector(".unofficial").textContent, "Unofficial. Not affiliated with AO3 or the OTW.");
  assert.match(box.document.querySelector(".foot").textContent, /Source on GitHub.*From the maker of Trace/);
  const trace = [...box.document.querySelectorAll(".foot a")].find((link) => link.textContent === "From the maker of Trace");
  assert.equal(trace?.getAttribute("href"), "https://www.tracefiction.com/");
  assert.equal(trace?.getAttribute("rel"), "noopener");
  assert.equal(box.document.querySelector(".foot a").href, "https://github.com/tracefiction/trace-browser-extension");
  box.done();
});

test("on shows status, trigger, format, backup and skipped", async () => {
  const box = await open({ ...VIEW, skipped: { needs_sign_in: 4, gone: 1, not_a_file: 1 } });
  assert.deepEqual(shownOf(box), ["status", "triggers", "formatRow", "backupStart", "skippedRow"]);
  assert.equal(box.text("kept"), "1,204 stories copied");
  assert.equal(box.text("lastCopy"), "Last copy today, 14:02, in Downloads › Keep a Copy");
  assert.equal(box.text("skippedRowText"), "6 skipped");
  assert.equal(box.text("backupCaption"), "Bookmarks, Marked for Later and Subscriptions.");
  assert.deepEqual([...box.document.querySelectorAll("#triggers label")].map((label) => label.textContent), ["Bookmark it", "Mark it for Later", "Subscribe", "Leave kudos", "Every story I open"]);
  assert.equal(box.document.querySelector('[data-trigger="open"]').checked, false);
  assert.equal(box.document.querySelector('[data-trigger="kudos"]').checked, true);
  box.done();
});

test("no copies yet hides last-copy and skipped rows", async () => {
  const box = await open({ ...VIEW, withCopy: 0, lastCopyAt: null });
  assert.equal(box.text("kept"), "0 stories copied");
  assert.equal(box.shown("lastCopy"), false);
  assert.equal(box.shown("skippedRow"), false);
  box.done();
});

test("last copy says yesterday or its date", async () => {
  let box = await open({ ...VIEW, lastCopyAt: at(21, 40, -1) });
  assert.equal(box.text("lastCopy"), "Last copy yesterday, 21:40, in Downloads › Keep a Copy");
  box.done();
  box = await open({ ...VIEW, lastCopyAt: at(9, 5, -5) });
  assert.equal(box.text("lastCopy"), "Last copy 25 Oct, 09:05, in Downloads › Keep a Copy");
  box.done();
});

const running = { state: "running", done: 412, total: 1880, readingLists: false, estimateMs: 2 * 3_600_000 };

test("Firefox backup shows count, estimate, Pause and the fold", async () => {
  const box = await open({ ...VIEW, canHideDownloads: false, backup: running });
  assert.deepEqual(shownOf(box), ["backupBlock", "foldRow"]);
  assert.equal(box.text("backupEyebrow"), "Backing up my lists");
  assert.equal(box.text("backupCount"), "412 of 1,880 stories");
  assert.equal(box.document.getElementById("backupBar").style.width, "22%");
  assert.equal(box.text("backupLine"), "About 2 hours at AO3's pace. It carries on while Firefox is open.");
  assert.equal(box.shown("panelTip"), true);
  assert.equal(box.text("backupToggle"), "Pause");
  box.done();
});

test("Chrome backup names Chrome without the Firefox line", async () => {
  const box = await open({ ...VIEW, backup: running });
  assert.equal(box.text("backupLine"), "About 2 hours at AO3's pace. It carries on while Chrome is open.");
  assert.equal(box.shown("panelTip"), false);
  box.done();
});

test("Firefox says how to stop its downloads panel opening, only while copying is on", async () => {
  const box = await open({ ...VIEW, canHideDownloads: false });
  assert.equal(box.shown("panelTip"), true);
  assert.equal(box.text("panelTip"), "Firefox opens its downloads panel for every file. To stop that, type about:config in the address bar, search for browser.download.alwaysOpenPanel and set it to false.");
  assert.deepEqual([...box.document.querySelectorAll("#panelTip code")].map((code) => code.textContent), ["about:config", "browser.download.alwaysOpenPanel"]);
  box.done();
  const off = await open({ ...VIEW, canHideDownloads: false, settings: { ...SETTINGS, enabled: false } });
  assert.equal(off.shown("panelTip"), false);
  off.done();
  const chrome = await open(VIEW);
  assert.equal(chrome.shown("panelTip"), false);
  chrome.done();
});

test("estimates are rounded and hidden while lists are read", async () => {
  for (const [ms, words] of [[40 * 60_000, "About 40 minutes"], [42 * 60_000, "About 40 minutes"], [3 * 60_000, "About 3 minutes"], [60_000, "About a minute"], [70 * 60_000, "About 1 hour"], [50 * 3_600_000, "About 2 days"]]) {
    const box = await open({ ...VIEW, backup: { ...running, estimateMs: ms } });
    assert.equal(box.text("backupLine"), `${words} at AO3's pace. It carries on while Chrome is open.`);
    box.done();
  }
  const box = await open({ ...VIEW, backup: { ...running, done: 0, total: 240, readingLists: true, estimateMs: null } });
  assert.equal(box.text("backupCount"), "0 of 240 stories");
  assert.equal(box.text("backupLine"), "It carries on while Chrome is open.");
  box.done();
});

test("stopped shows where it stopped and Resume", async () => {
  const box = await open({ ...VIEW, backup: { ...running, state: "stopped", estimateMs: null } }, {
    onMessage: (message, state) => {
      if (message.type === "KEEP_A_COPY_RESUME_BACKUP") state.view = { ...VIEW, backup: running };
    },
  });
  assert.deepEqual(shownOf(box), ["backupBlock", "foldRow"]);
  assert.equal(box.text("backupEyebrow"), "Back up my lists");
  assert.equal(box.text("backupCount"), "Stopped at 412 of 1,880");
  assert.equal(box.text("backupLine"), "Resume picks up where it stopped. Stories already copied stay as they are.");
  assert.equal(box.text("backupToggle"), "Resume");
  await box.click("backupToggle");
  assert.equal(box.sent.some((message) => message.type === "KEEP_A_COPY_RESUME_BACKUP"), true);
  assert.equal(box.text("backupToggle"), "Pause");
  await box.click("backupToggle");
  assert.equal(box.sent.some((message) => message.type === "KEEP_A_COPY_STOP_BACKUP"), true);
  box.done();
});

test("AO3 pause shows the resume time and pause mark", async () => {
  const box = await open({ ...VIEW, lastCopyAt: at(13, 48), stopped: { code: "slow_down", until: at(14, 5) } });
  assert.deepEqual(shownOf(box), ["notice", "status", "foldRow"]);
  assert.equal(box.text("noticeText"), "AO3 asked Keep a Copy to wait. Copying starts again at 14:05.");
  assert.equal(box.shown("noticePause"), true);
  assert.equal(box.shown("noticeClock"), false);
  assert.equal(box.text("lastCopy"), "Last copy today, 13:48, in Downloads › Keep a Copy");
  box.done();
});

test("HTML in place of the format is called out", async () => {
  const plain = await open(VIEW);
  assert.equal(plain.shown("htmlInstead"), false);
  plain.done();
  const box = await open({ ...VIEW, htmlInstead: true });
  assert.equal(box.shown("htmlInstead"), true);
  assert.equal(box.text("htmlInstead"), "AO3 isn't offering EPUB downloads at the moment, so new copies are HTML.");
  assert.deepEqual(shownOf(box), ["status", "triggers", "formatRow", "backupStart"]);
  box.done();
  const pdf = await open({ ...VIEW, htmlInstead: true, settings: { ...SETTINGS, format: "pdf" } });
  assert.equal(pdf.text("htmlInstead"), "AO3 isn't offering PDF downloads at the moment, so new copies are HTML.");
  pdf.done();
  const backing = await open({ ...VIEW, htmlInstead: true, backup: { ...running, estimateMs: null } });
  assert.equal(backing.shown("htmlInstead"), true);
  backing.done();
  const stopped = await open({ ...VIEW, htmlInstead: true, stopped: { code: "slow_down", until: at(14, 5) } });
  assert.equal(stopped.shown("htmlInstead"), false);
  stopped.done();
  const off = await open({ ...VIEW, htmlInstead: true, settings: { ...SETTINGS, enabled: false } });
  assert.equal(off.shown("htmlInstead"), false);
  off.done();
});

test("a swap back to the format is announced and can be paused", async () => {
  const swap = { left: 12, estimateMs: 12 * 13_000 };
  const box = await open({ ...VIEW, held: false, swap });
  assert.deepEqual(shownOf(box), ["status", "swapBlock", "backupStart", "foldRow"]);
  assert.equal(box.text("swapEyebrow"), "AO3 is offering EPUB again");
  assert.equal(box.text("swapCount"), "Swapping 12 HTML copies");
  assert.equal(box.text("swapLine"), "About 3 minutes at AO3's pace. It carries on while Chrome is open.");
  assert.equal(box.text("swapToggle"), "Pause");
  box.view = { ...VIEW, held: true, swap: { left: 12, estimateMs: null } };
  await box.click("swapToggle");
  assert.equal(box.sent.some((message) => message.type === "KEEP_A_COPY_PAUSE"), true);
  assert.equal(box.text("swapEyebrow"), "Paused");
  assert.equal(box.text("swapCount"), "12 HTML copies left to swap");
  assert.equal(box.text("swapLine"), "Nothing is copied until you resume.");
  assert.equal(box.text("swapToggle"), "Resume");
  box.view = { ...VIEW, held: false, swap };
  await box.click("swapToggle");
  assert.equal(box.sent.some((message) => message.type === "KEEP_A_COPY_RESUME"), true);
  assert.equal(box.text("swapToggle"), "Pause");
  box.done();
  const one = await open({ ...VIEW, canHideDownloads: false, settings: { ...SETTINGS, format: "pdf" }, swap: { left: 1, estimateMs: null } });
  assert.equal(one.text("swapEyebrow"), "AO3 is offering PDF again");
  assert.equal(one.text("swapCount"), "Swapping 1 HTML copy");
  assert.equal(one.text("swapLine"), "It carries on while Firefox is open.");
  one.done();
  const backing = await open({ ...VIEW, swap, backup: running });
  assert.equal(backing.shown("swapBlock"), false);
  backing.done();
  const paused = await open({ ...VIEW, held: true, swap: null });
  assert.deepEqual(shownOf(paused), ["status", "swapBlock", "foldRow"]);
  assert.equal(paused.text("swapCount"), "Copying is paused");
  assert.equal(paused.text("swapToggle"), "Resume");
  paused.done();
  const off = await open({ ...VIEW, swap, settings: { ...SETTINGS, enabled: false } });
  assert.equal(off.shown("swapBlock"), false);
  off.done();
});

test("locked stories box starts off and sends changes", async () => {
  const box = await open(VIEW);
  assert.equal(box.shown("lockedRow"), true);
  const input = box.document.getElementById("locked");
  assert.equal(input.checked, false);
  assert.equal(box.document.querySelector("#lockedRow label").textContent.trim(), "Copy locked stories");
  assert.equal(box.text("lockedCaption"), "Off: locked stories are left alone. On: they're copied too, while you're signed in to AO3.");
  input.checked = true;
  input.dispatchEvent(new box.document.defaultView.Event("change"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(box.sent.find((message) => message.type === "KEEP_A_COPY_SETTINGS"), { type: "KEEP_A_COPY_SETTINGS", patch: { locked: true } });
  box.done();
  const on = await open({ ...VIEW, settings: { ...SETTINGS, locked: true } });
  assert.equal(on.document.getElementById("locked").checked, true);
  on.done();
  const skipped = await open({ ...VIEW, skipped: { locked: 3 } });
  await skipped.click("skippedRow");
  assert.equal(skipped.shown("skippedOff"), true);
  assert.equal(skipped.text("skippedOffText"), "3 stories. Turn on \u201cCopy locked stories\u201d to copy them.");
  assert.equal(skipped.shown("skippedLocked"), false);
  skipped.done();
});

test("format not offered by AO3 is named with the pause mark", async () => {
  const stopped = { code: "format_off", until: at(20, 5), fromAO3: true };
  const box = await open({ ...VIEW, lastCopyAt: at(13, 48), stopped });
  assert.deepEqual(shownOf(box), ["notice", "status", "foldRow"]);
  assert.equal(box.text("noticeText"), "AO3 isn't offering EPUB downloads right now. Copies start again on their own when it does.");
  assert.equal(box.shown("noticePause"), true);
  assert.equal(box.shown("noticeClock"), false);
  assert.doesNotMatch(box.text("noticeText"), /[0-9]{2}:[0-9]{2}/);
  box.done();
  const pdf = await open({ ...VIEW, settings: { ...SETTINGS, format: "pdf" }, stopped });
  assert.equal(pdf.text("noticeText"), "AO3 isn't offering PDF downloads right now. Copies start again on their own when it does.");
  pdf.done();
  const backing = await open({ ...VIEW, backup: { ...running, estimateMs: null }, stopped });
  assert.deepEqual(shownOf(backing), ["notice", "backupBlock", "foldRow"]);
  assert.equal(backing.shown("backupLine"), false);
  backing.done();
});

test("AO3 busy or silent shows no time, estimate or \"down\"", async () => {
  const box = await open({ ...VIEW, lastCopyAt: at(21, 40, -1), stopped: { code: "slow_down", until: at(14, 5), unavailable: true } });
  assert.deepEqual(shownOf(box), ["notice", "status", "foldRow"]);
  assert.equal(box.text("noticeText"), "AO3 is busy. Trying again every minute.");
  assert.equal(box.shown("noticePause"), false);
  assert.equal(box.shown("noticeClock"), true);
  assert.doesNotMatch(box.document.body.textContent, /\bdown\b(?!loads|load)/i);
  box.done();
});

test("AO3 pausing a backup swaps the estimate for resume time", async () => {
  const box = await open({ ...VIEW, canHideDownloads: false, backup: { ...running, estimateMs: null }, stopped: { code: "slow_down", until: at(14, 5) } });
  assert.deepEqual(shownOf(box), ["notice", "backupBlock", "foldRow"]);
  assert.equal(box.text("noticeText"), "AO3 asked Keep a Copy to wait. Copying starts again at 14:05.");
  assert.equal(box.shown("backupLine"), false);
  box.done();
});

test("signed out and unreadable stories don't blame AO3", async () => {
  let box = await open({ ...VIEW, backup: { ...running, estimateMs: null }, stopped: { code: "signed_out", until: at(14, 5) } });
  assert.deepEqual(shownOf(box), ["notice", "backupBlock", "foldRow"]);
  assert.equal(box.text("noticeText"), "Sign in to AO3 to carry on backing up your lists.");
  box.done();
  box = await open({ ...VIEW, stopped: { code: "unreadable", until: at(14, 5) } });
  assert.equal(box.text("noticeText"), "Several stories in a row couldn't be copied. Copying starts again at 14:05.");
  box.done();
});

test("what starts a copy opens from its row and back", async () => {
  const box = await open({ ...VIEW, backup: running });
  await box.click("foldRow");
  assert.deepEqual(shownOf(box), ["triggers", "formatRow"]);
  assert.equal(box.text("subTitle"), "What starts a copy");
  assert.equal(box.shown("homeHead"), false);
  await box.click("back");
  assert.deepEqual(shownOf(box), ["backupBlock", "foldRow"]);
  box.done();
});

test("skipped list has counts and Try again only for file errors", async () => {
  const box = await open({ ...VIEW, skipped: { needs_sign_in: 4, gone: 1, not_a_file: 1 } }, {
    onMessage: (message, state) => {
      if (message.type === "KEEP_A_COPY_RETRY_SKIPPED") state.view = { ...VIEW, skipped: { needs_sign_in: 4, gone: 1 } };
    },
  });
  await box.click("skippedRow");
  assert.deepEqual(shownOf(box), []);
  assert.equal(box.text("subTitle"), "6 skipped");
  assert.equal(box.text("skippedLockedText"), "4 stories. They copy on their own once you're signed in.");
  assert.equal(box.text("skippedGoneText"), "1 story. There's nothing to copy right now.");
  assert.equal(box.text("skippedFileText"), "1 story.");
  assert.equal(box.document.querySelectorAll("#skippedLocked button, #skippedGone button").length, 0);
  await box.click("tryAgain");
  assert.equal(box.sent.some((message) => message.type === "KEEP_A_COPY_RETRY_SKIPPED"), true);
  assert.equal(box.shown("skippedFile"), false);
  assert.equal(box.text("subTitle"), "5 skipped");
  box.done();
});

test("switch and Back up my lists before any AO3 page", async () => {
  const box = await open(VIEW, {
    onMessage: (message, state) => {
      if (message.type === "KEEP_A_COPY_BACKUP") return "no_user";
      if (message.type === "KEEP_A_COPY_SETTINGS") state.view = { ...VIEW, settings: { ...SETTINGS, ...message.patch } };
      return undefined;
    },
  });
  await box.click("backup");
  assert.equal(box.text("backupCaption"), "Open any AO3 page while signed in first, then try again.");
  await box.click("enabled");
  assert.deepEqual(box.sent.find((message) => message.type === "KEEP_A_COPY_SETTINGS").patch, { enabled: false });
  assert.deepEqual(shownOf(box), ["off"]);
  box.done();
});

test("popup words avoid we, scrape and bulk", () => {
  assert.doesNotMatch(HTML, /\b(we|our team|scrape|download everything|bulk)\b/i);
});

test("AO3 refusing and a stop ending tomorrow are shown", async () => {
  for (const code of ["challenge", "forbidden"]) {
    const box = await open({ ...VIEW, stopped: { code, until: at(15, 0), fromAO3: true } });
    assert.equal(box.text("noticeText"), "AO3 isn't letting Keep a Copy in right now. It tries again at 15:00.", code);
    box.done();
    const again = await open({ ...VIEW, stopped: { code, until: at(15, 0), fromAO3: true, unavailable: true } });
    assert.equal(again.text("noticeText"), "AO3 isn't letting Keep a Copy in right now. It tries again at 15:00.", code);
    assert.equal(again.shown("noticePause"), true);
    assert.equal(again.shown("noticeClock"), false);
    again.done();
  }
  const elsewhere = await open({ ...VIEW, stopped: { code: "wrong_host", until: at(15, 0) } });
  assert.equal(elsewhere.text("noticeText"), "Copying is paused. It starts again at 15:00.");
  elsewhere.done();
  const tomorrow = await open({ ...VIEW, stopped: { code: "slow_down", until: at(9, 0, 1), fromAO3: true } });
  assert.equal(tomorrow.text("noticeText"), "AO3 asked Keep a Copy to wait. Copying starts again tomorrow at 09:00.");
  tomorrow.done();
});

test("not found and no download are told apart, single story too", async () => {
  const box = await open({ ...VIEW, skipped: { gone: 1, no_download: 2, locked: 1 } });
  await box.click("skippedRow");
  assert.equal(box.document.querySelector("#skippedGone strong").textContent, "Not found on AO3");
  assert.equal(box.text("skippedGoneText"), "1 story. There's nothing to copy right now.");
  assert.equal(box.shown("skippedNoDownload"), true);
  assert.equal(box.document.querySelector("#skippedNoDownload strong").textContent, "AO3 gave Keep a Copy no download");
  assert.equal(box.text("skippedNoDownloadText"), "2 stories.");
  assert.equal(box.document.querySelector("#skippedOff strong").textContent, "Locked on AO3");
  assert.equal(box.text("skippedOffText"), "1 story. Turn on \u201cCopy locked stories\u201d to copy it.");
  assert.equal(box.document.querySelector("#skippedLocked strong").textContent, "Sign in to AO3 to copy locked stories");
  box.done();
  const none = await open({ ...VIEW, skipped: { gone: 1 } });
  await none.click("skippedRow");
  assert.equal(none.shown("skippedNoDownload"), false);
  none.done();
});

test("copy triggers and the backup line say stories", async () => {
  const box = await open(VIEW);
  assert.equal(box.document.querySelector("#triggers .eyebrow").textContent, "Copy a story when I");
  box.done();
  const stopped = await open({ ...VIEW, backup: { state: "stopped", done: 12, total: 240, readingLists: false, estimateMs: null } });
  assert.equal(stopped.text("backupLine"), "Resume picks up where it stopped. Stories already copied stay as they are.");
  stopped.done();
});
