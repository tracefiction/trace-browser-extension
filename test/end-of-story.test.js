const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { JSDOM } = require("jsdom");
const { withDefaultScopedStorageContext } = require("./collector-functions.js");

const RESOURCES = path.join(__dirname, "..", "Shared (Extension)", "Resources");
const FIXTURES = path.join(__dirname, "fixtures", "end-of-story");
const COLLECTOR_SRC = fs.readFileSync(path.join(RESOURCES, "collector.js"), "utf8");
const FINISH_SRC = fs.readFileSync(path.join(RESOURCES, "trace-finish-qualify.js"), "utf8");
const READING_SRC = fs.readFileSync(path.join(RESOURCES, "trace-reading.js"), "utf8");
const DWELL_MS = 2_000;
const VIEWPORT = 800;

function plainJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function entryFor(entryId, status, chapters) {
  return {
    entryId,
    status,
    readerStatus: status,
    canonicalReaderStatus: status,
    chapters,
  };
}

function openStory({
  fixture,
  url,
  workKey,
  entry,
  bodySelector,
  initialRect,
  finishResponder,
  statusResponder,
  prepare,
  background = null,
  reading = false,
}) {
  const html = fs.readFileSync(path.join(FIXTURES, fixture), "utf8");
  const dom = new JSDOM(html, { url, contentType: "text/html", runScripts: "outside-only" });
  const { window } = dom;
  const sent = [];
  const storageListeners = [];
  const messageListeners = [];
  const network = { online: true };
  const clock = { now: 10_000, timers: new Map(), nextId: 1 };
  let rect = Object.assign({}, initialRect);
  const geometry = {
    set(next) {
      rect = Object.assign({}, next);
    },
  };

  if (typeof prepare === "function") prepare(window.document);
  const body = window.document.querySelector(bodySelector);
  assert.ok(body, `fixture ${fixture} has ${bodySelector}`);
  body.getBoundingClientRect = () => Object.assign({ left: 0, right: 600 }, rect);
  const chapters = window.document.querySelector("#chapters");
  if (chapters && chapters !== body) {
    chapters.getBoundingClientRect = () => ({
      top: rect.top - 600,
      bottom: rect.bottom + 180,
      left: 0,
      right: 600,
    });
  }
  Object.defineProperty(window, "innerHeight", { value: VIEWPORT, configurable: true });
  Object.defineProperty(window.document, "visibilityState", { value: "visible", configurable: true });
  Object.defineProperty(window.navigator, "onLine", { get: () => network.online, configurable: true });

  const storage = {
    authToken: "test-token",
    libraryOverlayCache: { entries: { [workKey]: entry } },
  };
  const chrome = {
    runtime: {
      id: "trace-test-extension",
      onMessage: { addListener(listener) { messageListeners.push(listener); } },
      lastError: null,
      sendMessage(message, callback) {
        sent.push(message);
        if (message.type === "TRACE_FINISH_QUALIFICATION_SIGNAL" && callback) {
          callback(finishResponder(message.payload, message));
          return;
        }
        if (message.type === "TRACE_SET_READER_STATUS" && callback) {
          callback(statusResponder ? statusResponder(message.payload) : { ok: true });
          return;
        }
        if (message.type === "TRACE_PATCH_LIBRARY_ENTRY" && callback) {
          callback({ ok: true });
          return;
        }
        if (!background || !callback) return;
        const snapshot = { state: "connected", reason: "none", canExecuteAuthenticated: true };
        const saved = background.entry
          ? { workKey, status: "saved", entryId: background.entry.entryId, entry: background.entry,
              syncVersion: background.syncVersion }
          : null;
        if (message.type === "TRACE_ACCOUNT_PROJECTION_GET") {
          callback({ ok: true, snapshot, binding: background.binding, projection: {
            entries: background.entry ? { [workKey]: background.entry } : {},
            workPreferences: {}, syncVersion: background.syncVersion, capacity: null } });
        } else if (message.type === "TRACE_WORK_STATE_GET") {
          callback({ ok: true, snapshot, binding: background.binding, state: saved });
        } else if (message.type === "TRACE_AUTO_TRACK") {
          callback({ ok: true, snapshot, binding: background.binding,
            command: { kind: "confirmed" }, state: saved });
        } else if (message.type === "TRACE_IOS_PENDING_FIRST_STORY_GET") {
          callback({ ok: false, error: "native_unavailable" });
        } else {
          callback(undefined);
        }
      },
    },
    storage: {
      local: {
        get(_keys, callback) {
          callback(storage);
        },
        set(_value, callback) {
          if (callback) callback();
        },
      },
      onChanged: { addListener(listener) { storageListeners.push(listener); } },
    },
  };
  window.chrome = withDefaultScopedStorageContext(chrome);
  delete window.browser;
  if (background) window.TRACE_SESSION_MODE = "kernel";

  window.eval(FINISH_SRC);
  const onReachEnd = window.TraceFinishQualify.onReachEnd;
  window.TraceFinishQualify.onReachEnd = (element, callback) =>
    onReachEnd(element, callback, {
      now: () => clock.now,
      setTimer(fn, delay) {
        const id = clock.nextId++;
        clock.timers.set(id, { fn, at: clock.now + delay });
        return id;
      },
      clearTimer(id) {
        clock.timers.delete(id);
      },
    });
  if (reading) window.eval(READING_SRC);
  window.eval(COLLECTOR_SRC);
  window.document.dispatchEvent(new window.Event("DOMContentLoaded", { bubbles: true }));

  function advance(ms) {
    const target = clock.now + ms;
    for (;;) {
      const due = [...clock.timers.entries()]
        .filter(([, timer]) => timer.at <= target)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      clock.timers.delete(due[0]);
      clock.now = due[1].at;
      due[1].fn();
    }
    clock.now = target;
  }

  function wheel() {
    body.dispatchEvent(new window.WheelEvent("wheel", { bubbles: true }));
  }

  function touch() {
    const target = body.querySelector("p") || body;
    target.dispatchEvent(new window.Event("touchend", { bubbles: true }));
  }

  function scrollTo(next) {
    geometry.set(next);
    window.dispatchEvent(new window.Event("scroll"));
  }

  function finishSignals(state) {
    return sent.filter(
      (message) =>
        message.type === "TRACE_FINISH_QUALIFICATION_SIGNAL" &&
        (!state || message.payload.state === state),
    );
  }

  let revision = 1;
  function accountChanged() {
    revision += 1;
    for (const listener of storageListeners) {
      listener({ traceAccountProjectionRevisionV1: { newValue: revision } }, "local");
    }
  }

  // A message from the background (sender: this extension, no tab).
  function fromBackground(message) {
    for (const listener of messageListeners) listener(message, { id: "trace-test-extension" }, () => {});
  }

  function goOnline() {
    network.online = true;
    window.dispatchEvent(new window.Event("online"));
  }

  return { dom, window, document: window.document, body, sent, advance, wheel, touch, scrollTo, finishSignals,
    accountChanged, network, fromBackground, goOnline };
}

function resolvedResponder(entryId, workKey, status, chapters) {
  return (payload) => ({
    ok: true,
    command: {
      kind: "acknowledged",
      state: payload.state,
      eventId: null,
      workKey,
      entry: entryFor(entryId, payload.state === "resolved" ? status : "READING", chapters),
    },
  });
}

function follows(a, b) {
  return !!(a.compareDocumentPosition(b) & 4);
}

const BELOW = { top: -300, bottom: 2_400 };
const END_IN_VIEW = { top: -700, bottom: 760 };
const SCROLLED_PAST = { top: -2_100, bottom: -600 };

test("AO3 last chapter note sits before the end notes", () => {
  const entryId = "00000000-0000-4000-8000-00000000e001";
  const page = openStory({
    fixture: "ao3_last_chapter.html",
    url: "https://archiveofourown.org/works/99055501/chapters/990777003",
    workKey: "ao3:99055501",
    entry: entryFor(entryId, "READING", { current: 3, total: 3 }),
    bodySelector: "[data-fixture-final-text]",
    initialRect: BELOW,
    finishResponder: resolvedResponder(entryId, "ao3:99055501", "FINISHED", { current: 3, total: 3 }),
  });

  assert.equal(page.finishSignals().length, 0, "opening the last chapter does not finish it");
  page.wheel();
  page.scrollTo(END_IN_VIEW);
  assert.equal(page.finishSignals().length, 0, "arriving at the last lines starts a dwell, not a finish");
  page.advance(DWELL_MS - 1);
  assert.equal(page.finishSignals().length, 0);
  page.advance(1);

  const signals = page.finishSignals();
  assert.equal(signals.length, 1);
  assert.deepEqual(plainJson(signals[0].payload), {
    entryId,
    workKey: "ao3:99055501",
    source: "ao3",
    chapter: 3,
    total: 3,
    state: "resolved",
    workStatus: "complete",
    resolutionSource: "source",
  });

  const note = page.document.querySelector("[data-trace-finish-done]");
  assert.ok(note, "the automatic finish is confirmed inline");
  assert.equal(page.document.querySelector("[data-trace-finish-toast]"), null, "no floating toast");
  assert.equal(page.body.nextElementSibling, note, "note directly follows the chapter text");
  assert.ok(follows(note, page.document.querySelector("#chapter_3_endnotes")), "before chapter end notes");
  assert.ok(follows(note, page.document.querySelector("#work_endnotes")), "before work end notes");
  assert.ok(follows(note, page.document.querySelector("#feedback")), "before kudos and comments");
  assert.equal(note.getAttribute("data-trace-finish-done"), "finished");
  assert.match(note.textContent, /You’ve reached the end/);
  assert.match(note.textContent, /Marked\s*Finished/);
  assert.ok(note.querySelector("[data-trace-finish-undo]"), "Undo is offered");
  assert.ok(note.querySelector("[data-trace-finish-open]"), "Open in Trace is offered");
  assert.equal(note.getAttribute("role"), "group");
  assert.doesNotMatch(note.getAttribute("style") || "", /position:\s*fixed/);
  const live = page.document.querySelector("[data-trace-page-live-region]");
  assert.ok(live, "the page live region exists");
  assert.ok(!note.contains(page.document.activeElement), "the note never steals focus");
});

test("with reading extras, the end-of-story note asks How was it? and saves the rating", async () => {
  const entryId = "00000000-0000-4000-8000-00000000e0a1";
  const page = openStory({
    fixture: "ao3_last_chapter.html",
    url: "https://archiveofourown.org/works/99055501/chapters/990777003",
    workKey: "ao3:99055501",
    entry: entryFor(entryId, "READING", { current: 3, total: 3 }),
    bodySelector: "[data-fixture-final-text]",
    initialRect: BELOW,
    finishResponder: resolvedResponder(entryId, "ao3:99055501", "FINISHED", { current: 3, total: 3 }),
    reading: true,
  });
  try {
    page.wheel();
    page.scrollTo(END_IN_VIEW);
    page.advance(DWELL_MS);
    const note = page.document.querySelector("[data-trace-finish-done]");
    assert.ok(note);
    await new Promise((resolve) => setTimeout(resolve, 10));
    const card = note.querySelector("[data-trace-end-card]");
    assert.ok(card, "the card sits inside the inline note");
    assert.match(card.textContent, /How was it\?/);
    card.querySelector("[data-trace-end-card-star='4']").click();
    const patch = page.sent.find((message) => message.type === "TRACE_PATCH_LIBRARY_ENTRY");
    assert.deepEqual(plainJson(patch.payload), { workKey: "ao3:99055501", entryId, patch: { rating: 4 } });
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(card.querySelector("[data-trace-end-card-message]").textContent, "Saved");
    assert.match(note.textContent, /You’ve reached the end/, "the note itself is unchanged");
  } finally {
    page.window.close();
  }
});

test("scrolling past the last AO3 lines doesn't finish", () => {
  const entryId = "00000000-0000-4000-8000-00000000e002";
  const page = openStory({
    fixture: "ao3_last_chapter.html",
    url: "https://archiveofourown.org/works/99055501/chapters/990777003",
    workKey: "ao3:99055501",
    entry: entryFor(entryId, "READING", { current: 3, total: 3 }),
    bodySelector: "[data-fixture-final-text]",
    initialRect: BELOW,
    finishResponder: resolvedResponder(entryId, "ao3:99055501", "FINISHED", { current: 3, total: 3 }),
  });

  page.wheel();
  page.scrollTo(SCROLLED_PAST);
  page.advance(10_000);
  assert.equal(page.finishSignals().length, 0, "passing the end is not reading it");

  page.wheel();
  page.scrollTo(END_IN_VIEW);
  page.advance(DWELL_MS / 2);
  page.wheel();
  page.scrollTo(SCROLLED_PAST);
  page.advance(10_000);
  assert.equal(page.finishSignals().length, 0, "a brief pass resets the dwell");
  assert.equal(page.document.querySelector("[data-trace-finish-done]"), null);

  page.scrollTo(END_IN_VIEW);
  page.advance(DWELL_MS);
  assert.equal(page.finishSignals().length, 0, "an unattributed return does not qualify");
  page.wheel();
  page.advance(DWELL_MS);
  assert.equal(page.finishSignals().length, 1);
});

test("AO3 Undo restores status and doesn't re-finish", () => {
  const entryId = "00000000-0000-4000-8000-00000000e003";
  const statusRequests = [];
  const page = openStory({
    fixture: "ao3_last_chapter.html",
    url: "https://archiveofourown.org/works/99055501/chapters/990777003",
    workKey: "ao3:99055501",
    entry: entryFor(entryId, "READING", { current: 3, total: 3 }),
    bodySelector: "[data-fixture-final-text]",
    initialRect: BELOW,
    finishResponder: resolvedResponder(entryId, "ao3:99055501", "FINISHED", { current: 3, total: 3 }),
    statusResponder(payload) {
      statusRequests.push(payload);
      return { ok: true };
    },
  });

  page.wheel();
  page.scrollTo(END_IN_VIEW);
  page.advance(DWELL_MS);
  const note = page.document.querySelector("[data-trace-finish-done]");
  const undo = note.querySelector("[data-trace-finish-undo]");
  assert.match(undo.getAttribute("aria-label"), /^Undo, keep this story as Reading$/);
  undo.click();

  assert.deepEqual(plainJson(statusRequests), [
    { workKey: "ao3:99055501", entryId, status: "READING", leaveFinished: "didNotFinish" },
  ]);
  assert.match(note.textContent, /Undone/);
  assert.match(note.textContent, /Your status is\s*Reading/);
  assert.equal(note.querySelector("[data-trace-finish-undo]"), null);
  assert.equal(page.document.activeElement, note, "focus stays on the note after Undo removes its button");

  page.scrollTo(BELOW);
  page.wheel();
  page.scrollTo(END_IN_VIEW);
  page.advance(DWELL_MS * 3);
  assert.equal(page.finishSignals().length, 1, "a used finish doesn't finish the story again");
});

test("a failed Undo keeps the finish and offers Undo again", () => {
  const entryId = "00000000-0000-4000-8000-00000000e004";
  const page = openStory({
    fixture: "ao3_last_chapter.html",
    url: "https://archiveofourown.org/works/99055501/chapters/990777003",
    workKey: "ao3:99055501",
    entry: entryFor(entryId, "PAUSED", { current: 3, total: 3 }),
    bodySelector: "[data-fixture-final-text]",
    initialRect: BELOW,
    finishResponder: resolvedResponder(entryId, "ao3:99055501", "FINISHED", { current: 3, total: 3 }),
    statusResponder: () => ({ ok: false, error: "network_error" }),
  });

  page.wheel();
  page.scrollTo(END_IN_VIEW);
  page.advance(DWELL_MS);
  const note = page.document.querySelector("[data-trace-finish-done]");
  const undo = note.querySelector("[data-trace-finish-undo]");
  assert.match(undo.getAttribute("aria-label"), /Paused$/);
  undo.click();
  assert.ok(note.querySelector("[data-trace-finish-undo-error]"));
  assert.match(note.textContent, /Couldn’t undo/);
  assert.equal(undo.disabled, false);
  assert.equal(undo.textContent, "Undo");
  assert.match(note.textContent, /Marked\s*Finished/);
});

test("AO3 Entire Work counts only the final chapter's last lines", () => {
  const entryId = "00000000-0000-4000-8000-00000000e005";
  const page = openStory({
    fixture: "ao3_entire_work.html",
    url: "https://archiveofourown.org/works/99055501?view_full_work=true",
    workKey: "ao3:99055501",
    entry: entryFor(entryId, "READING", { current: 3, total: 3 }),
    bodySelector: "[data-fixture-final-text]",
    initialRect: { top: 2_600, bottom: 4_100 },
    finishResponder: resolvedResponder(entryId, "ao3:99055501", "FINISHED", { current: 3, total: 3 }),
  });

  page.advance(DWELL_MS * 2);
  assert.equal(page.finishSignals().length, 0, "rendering the full work does not finish it");
  page.scrollTo({ top: 200, bottom: 1_700 });
  page.wheel();
  page.scrollTo(END_IN_VIEW);
  page.advance(DWELL_MS);

  const signals = page.finishSignals();
  assert.equal(signals.length, 1);
  assert.equal(signals[0].payload.chapter, 3);
  assert.equal(signals[0].payload.total, 3);
  const note = page.document.querySelector("[data-trace-finish-done]");
  const articles = page.document.querySelectorAll("#chapters [role='article']");
  assert.equal(articles.length, 3);
  assert.equal(articles[2].nextElementSibling, note);
  assert.ok(follows(note, page.document.querySelector("#chapter_3_endnotes")));
  assert.ok(follows(note, page.document.querySelector("#work_endnotes")));
});

test("AO3 one-shot note follows the work text", () => {
  const entryId = "00000000-0000-4000-8000-00000000e006";
  const page = openStory({
    fixture: "ao3_oneshot.html",
    url: "https://archiveofourown.org/works/99055502",
    workKey: "ao3:99055502",
    entry: entryFor(entryId, "SAVED", { current: 0, total: 1 }),
    bodySelector: "#chapters",
    initialRect: { top: 300, bottom: 1_500 },
    finishResponder: resolvedResponder(entryId, "ao3:99055502", "FINISHED", { current: 1, total: 1 }),
  });

  page.wheel();
  page.scrollTo({ top: -200, bottom: 700 });
  page.advance(DWELL_MS);
  const signals = page.finishSignals();
  assert.equal(signals.length, 1);
  assert.equal(signals[0].payload.chapter, 1);
  assert.equal(signals[0].payload.total, 1);
  assert.equal(signals[0].payload.workStatus, "complete");
  const note = page.document.querySelector("[data-trace-finish-done]");
  assert.equal(page.document.querySelector("#chapters").nextElementSibling, note);
  assert.ok(follows(note, page.document.querySelector("#work_endnotes")));
  assert.match(
    note.querySelector("[data-trace-finish-undo]").getAttribute("aria-label"),
    /Saved$/,
    "Undo returns a story that was only Saved to Saved",
  );
});

test("AO3 WIP at its last chapter is Caught up, not Finished", () => {
  const entryId = "00000000-0000-4000-8000-00000000e007";
  const page = openStory({
    fixture: "ao3_wip_last_posted.html",
    url: "https://archiveofourown.org/works/99055503/chapters/990999004",
    workKey: "ao3:99055503",
    entry: entryFor(entryId, "READING", { current: 4, total: 7 }),
    bodySelector: "[data-fixture-final-text]",
    initialRect: BELOW,
    finishResponder: resolvedResponder(entryId, "ao3:99055503", "CAUGHT_UP", { current: 4, total: 7 }),
  });

  page.wheel();
  page.scrollTo(END_IN_VIEW);
  page.advance(DWELL_MS);
  const signals = page.finishSignals();
  assert.equal(signals.length, 1);
  assert.equal(signals[0].payload.workStatus, "wip");
  assert.equal(signals[0].payload.chapter, 4);
  assert.equal(signals[0].payload.total, 4, "total is the last posted chapter");
  const note = page.document.querySelector("[data-trace-finish-done]");
  assert.equal(note.getAttribute("data-trace-finish-done"), "caughtup");
  assert.match(note.textContent, /You’re caught up/);
  assert.match(note.textContent, /Marked\s*Caught up/);
  assert.match(note.textContent, /More chapters may follow/);
  assert.doesNotMatch(note.textContent, /reached the end|Finished/);
  assert.ok(follows(note, page.document.querySelector("#chapter_4_endnotes")));
});

test("AO3 mid-story chapter has no end-of-story note", () => {
  const entryId = "00000000-0000-4000-8000-00000000e008";
  const page = openStory({
    fixture: "ao3_wip_last_posted.html",
    url: "https://archiveofourown.org/works/99055503/chapters/990999004",
    workKey: "ao3:99055503",
    entry: entryFor(entryId, "READING", { current: 4, total: 7 }),
    bodySelector: "[data-fixture-final-text]",
    initialRect: BELOW,
    finishResponder: resolvedResponder(entryId, "ao3:99055503", "CAUGHT_UP", { current: 5, total: 7 }),
    prepare(document) {
      document.querySelector("dd.chapters").textContent = "5/7";
    },
  });

  page.wheel();
  page.scrollTo(END_IN_VIEW);
  page.advance(DWELL_MS * 3);
  assert.equal(page.finishSignals().length, 0);
  assert.equal(page.document.querySelector("[data-trace-finish-done],[data-trace-finish-qualify]"), null);
});

test("FFN complete last chapter note sits before navigation", () => {
  const entryId = "00000000-0000-4000-8000-00000000e009";
  const page = openStory({
    fixture: "ffn_last_chapter.html",
    url: "https://www.fanfiction.net/s/99135001/5/Letters-from-Pemberley",
    workKey: "ffn:99135001",
    entry: entryFor(entryId, "READING", { current: 5, total: 5 }),
    bodySelector: "#storytextp",
    initialRect: BELOW,
    finishResponder: resolvedResponder(entryId, "ffn:99135001", "FINISHED", { current: 5, total: 5 }),
  });

  page.wheel();
  page.scrollTo(END_IN_VIEW);
  page.advance(DWELL_MS);
  const signals = page.finishSignals();
  assert.equal(signals.length, 1);
  assert.deepEqual(plainJson(signals[0].payload), {
    entryId,
    workKey: "ffn:99135001",
    source: "ffn",
    chapter: 5,
    total: 5,
    state: "resolved",
    workStatus: "complete",
    resolutionSource: "source",
  });
  const note = page.document.querySelector("[data-trace-finish-done]");
  assert.equal(page.body.nextElementSibling, note);
  assert.ok(follows(note, page.document.querySelector("#review")));
  assert.match(note.getAttribute("style") || "", /margin:\s*16px auto/, "FFN centres the note on its column");
});

test("FFN WIP last chapter shows the compact question", () => {
  const entryId = "00000000-0000-4000-8000-00000000e010";
  const page = openStory({
    fixture: "ffn_wip_mobile.html",
    url: "https://m.fanfiction.net/s/99135002/6/",
    workKey: "ffn:99135002",
    entry: entryFor(entryId, "READING", { current: 6, total: 6 }),
    bodySelector: "#storycontent",
    initialRect: BELOW,
    finishResponder: resolvedResponder(entryId, "ffn:99135002", "CAUGHT_UP", { current: 6, total: 6 }),
  });

  page.touch();
  page.scrollTo(END_IN_VIEW);
  assert.equal(page.document.querySelector("[data-trace-finish-qualify]"), null);
  page.advance(DWELL_MS);

  assert.equal(page.finishSignals("open").length, 1);
  assert.equal(page.finishSignals("resolved").length, 0, "unknown work state is never resolved silently");
  const band = page.document.querySelector("[data-trace-finish-qualify]");
  assert.ok(band);
  assert.equal(page.body.parentElement.nextElementSibling, band, "after the story wrapper, before the bottom rule");
  assert.match(band.textContent, /You’ve reached the latest chapter/);
  assert.match(band.textContent, /Is this story complete on FanFiction\.net\?/);
  assert.doesNotMatch(band.textContent, /reached the end/);
  const dismiss = band.querySelector("[data-trace-finish-dismiss]");
  assert.equal(dismiss.getAttribute("aria-label"), "Decide later");
  assert.deepEqual(
    Array.from(band.querySelectorAll("[data-trace-work-choice]")).map((button) => button.textContent),
    ["It’s complete", "Still ongoing", "On hiatus", "Looks abandoned"],
  );

  band.querySelector("[data-trace-work-choice='wip']").click();
  const resolved = page.finishSignals("resolved");
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].payload.workStatus, "wip");
  assert.equal(resolved[0].payload.resolutionSource, "reader");
  assert.match(band.textContent, /Marked ongoing/);
  assert.match(band.textContent, /Caught up/);
});

test("short final chapter needs interaction then the dwell", () => {
  const entryId = "00000000-0000-4000-8000-00000000e011";
  const page = openStory({
    fixture: "ffn_last_chapter_mobile.html",
    url: "https://m.fanfiction.net/s/99135001/5/",
    workKey: "ffn:99135001",
    entry: entryFor(entryId, "READING", { current: 5, total: 5 }),
    bodySelector: "#storycontent",
    initialRect: { top: 180, bottom: 640 },
    finishResponder: resolvedResponder(entryId, "ffn:99135001", "FINISHED", { current: 5, total: 5 }),
  });

  page.advance(DWELL_MS / 2);
  assert.equal(page.finishSignals().length, 0, "a chapter on screen at load is not yet read");
  page.touch();
  assert.equal(page.finishSignals().length, 0, "the dwell is not complete yet");
  page.advance(DWELL_MS / 2);
  assert.equal(page.finishSignals().length, 1, "time on screen plus the reader's touch qualifies");
  const note = page.document.querySelector("[data-trace-finish-done]");
  assert.equal(page.body.parentElement.nextElementSibling, note);
});

test("short final chapter with no interaction never finishes", () => {
  const entryId = "00000000-0000-4000-8000-00000000e012";
  const page = openStory({
    fixture: "ffn_last_chapter_mobile.html",
    url: "https://m.fanfiction.net/s/99135001/5/",
    workKey: "ffn:99135001",
    entry: entryFor(entryId, "READING", { current: 5, total: 5 }),
    bodySelector: "#storycontent",
    initialRect: { top: 180, bottom: 640 },
    finishResponder: resolvedResponder(entryId, "ffn:99135001", "FINISHED", { current: 5, total: 5 }),
  });

  page.window.dispatchEvent(new page.window.Event("scroll"));
  page.advance(DWELL_MS * 10);
  assert.equal(page.finishSignals().length, 0);
});

test("end-of-story notes keep the page style and reduced motion", () => {
  assert.match(FINISH_SRC, /prefers-reduced-motion:reduce\)\{@keyframes traceFinishArrive\{from\{opacity:0\}to\{opacity:1\}\}/);
  assert.doesNotMatch(FINISH_SRC, /border-left/);
  assert.doesNotMatch(FINISH_SRC, /text-transform:\s*uppercase/);
  assert.doesNotMatch(FINISH_SRC, /\.\.\./);
  assert.doesNotMatch(FINISH_SRC, /role', 'status'|aria-live/, "finish notes speak through the one page live region");
});

function twoAccountPage(firstAccount) {
  const background = Object.assign({}, firstAccount);
  const acknowledged = [];
  const page = openStory({
    fixture: "ao3_last_chapter.html",
    url: "https://archiveofourown.org/works/99055501/chapters/990777003",
    workKey: "ao3:99055501",
    entry: null,
    bodySelector: "[data-fixture-final-text]",
    initialRect: BELOW,
    background,
    finishResponder(payload, message) {
      if (message.binding !== undefined && message.binding !== background.binding) {
        return { ok: false, error: "stale", binding: background.binding,
          snapshot: { state: "connected" }, command: { kind: "failed", reason: "stale" } };
      }
      acknowledged.push(payload.entryId);
      const entry = entryFor(payload.entryId, "FINISHED", { current: 3, total: 3 });
      if (background.entry && background.entry.entryId === payload.entryId) background.entry = entry;
      return { ok: true, binding: background.binding, snapshot: { state: "connected" },
        command: { kind: "acknowledged", state: payload.state, eventId: null, workKey: "ao3:99055501", entry } };
    },
  });
  return { page, background, acknowledged };
}

function shownFinishNote(page) {
  return [...page.document.querySelectorAll("[data-trace-finish-done]")]
    .find((note) => note.style.opacity !== "0") || null;
}

const FIRST_READER = "00000000-0000-4000-8000-0000000a0001";
const SECOND_READER = "00000000-0000-4000-8000-0000000b0002";

test("a tab left at the end doesn't finish for the next account", () => {
  const { page, background, acknowledged } = twoAccountPage({
    binding: "1.first",
    syncVersion: "2026-10-09T12:00:00.000Z",
    entry: entryFor(FIRST_READER, "READING", { current: 3, total: 3 }),
  });

  page.wheel();
  page.scrollTo(END_IN_VIEW);
  page.advance(DWELL_MS);
  assert.deepEqual(acknowledged, [FIRST_READER]);
  assert.equal(page.finishSignals("resolved")[0].binding, "1.first", "the finish names the account session it was read under");
  assert.ok(shownFinishNote(page));

  background.binding = "2.second";
  background.syncVersion = "2026-10-09T13:00:00.000Z";
  background.entry = null;
  page.accountChanged();
  assert.equal(shownFinishNote(page), null, "the first reader's note and its Undo leave with their account");

  background.entry = entryFor(SECOND_READER, "READING", { current: 3, total: 3 });
  page.accountChanged();
  page.advance(DWELL_MS * 10);
  assert.deepEqual(acknowledged, [FIRST_READER], "the stale tab writes nothing for the second reader");
  assert.equal(page.finishSignals().filter((signal) => signal.payload.entryId === SECOND_READER).length, 0,
    "the first reader's finish isn't used for the second reader's story");
  assert.equal(shownFinishNote(page), null);

  page.wheel();
  page.advance(DWELL_MS);
  assert.deepEqual(acknowledged, [FIRST_READER, SECOND_READER]);
  const own = page.finishSignals("resolved").at(-1);
  assert.equal(own.payload.entryId, SECOND_READER);
  assert.equal(own.binding, "2.second");
});

test("a direct account switch drops the old account's reading", () => {
  const { page, background, acknowledged } = twoAccountPage({
    binding: "1.first",
    syncVersion: "2026-10-09T12:00:00.000Z",
    entry: entryFor(FIRST_READER, "PAUSED", { current: 3, total: 3 }),
  });
  page.wheel();
  page.scrollTo(END_IN_VIEW);
  page.advance(DWELL_MS);
  assert.deepEqual(acknowledged, [FIRST_READER]);

  background.binding = "2.second";
  background.syncVersion = "2026-10-09T13:00:00.000Z";
  background.entry = entryFor(SECOND_READER, "READING", { current: 3, total: 3 });
  page.accountChanged();
  page.advance(DWELL_MS * 10);
  assert.deepEqual(acknowledged, [FIRST_READER]);
  assert.equal(page.finishSignals().length, 1);
});

test("a finish refused as another account's isn't retried", () => {
  const { page, background, acknowledged } = twoAccountPage({
    binding: "1.first",
    syncVersion: "2026-10-09T12:00:00.000Z",
    entry: entryFor(FIRST_READER, "READING", { current: 3, total: 3 }),
  });
  background.binding = "2.second";
  background.entry = null;
  page.wheel();
  page.scrollTo(END_IN_VIEW);
  page.advance(DWELL_MS);

  assert.equal(page.finishSignals().length, 1);
  assert.equal(page.finishSignals()[0].binding, "1.first");
  assert.deepEqual(acknowledged, [], "nothing was written");
  assert.equal(shownFinishNote(page), null);
  assert.equal(page.document.querySelector("[data-trace-finish-recovery]"), null,
    "no retry is offered for another account's story");
  page.advance(DWELL_MS * 10);
  assert.equal(page.finishSignals().length, 1, "the page read the account again and stopped");
});

test("same account's reading still counts after a re-read", () => {
  const { page, background, acknowledged } = twoAccountPage({
    binding: "1.first",
    syncVersion: "2026-10-09T12:00:00.000Z",
    entry: null,
  });
  page.wheel();
  page.scrollTo(END_IN_VIEW);
  page.advance(DWELL_MS);
  assert.equal(page.finishSignals().length, 0, "nothing to finish before the story is saved");

  background.entry = entryFor(FIRST_READER, "READING", { current: 3, total: 3 });
  page.accountChanged();
  assert.deepEqual(acknowledged, [FIRST_READER], "the same reader's reading still counts once the save lands");
});

function ao3LastChapter(entryId, finishResponder, extra = {}) {
  return openStory(Object.assign({
    fixture: "ao3_last_chapter.html",
    url: "https://archiveofourown.org/works/99055501/chapters/990777003",
    workKey: "ao3:99055501",
    entry: entryFor(entryId, "READING", { current: 3, total: 3 }),
    bodySelector: "[data-fixture-final-text]",
    initialRect: BELOW,
    finishResponder,
  }, extra));
}

function ffnWipLastChapter(entryId, finishResponder, extra = {}) {
  return openStory(Object.assign({
    fixture: "ffn_wip_mobile.html",
    url: "https://m.fanfiction.net/s/99135002/6/",
    workKey: "ffn:99135002",
    entry: entryFor(entryId, "READING", { current: 6, total: 6 }),
    bodySelector: "#storycontent",
    initialRect: BELOW,
    finishResponder,
  }, extra));
}

const KEPT = { ok: false, error: "unavailable", queued: true, snapshot: { state: "connected" },
  command: { kind: "failed", reason: "unavailable" } };

function acknowledgement(entryId, workKey, status, chapters) {
  return { kind: "acknowledged", state: "resolved", eventId: null, operationId: null, workKey,
    entry: entryFor(entryId, status, chapters) };
}

function liveText(page) {
  return new Promise((resolve) => {
    page.window.setTimeout(() => {
      const live = page.document.querySelector("[data-trace-page-live-region]");
      resolve(live ? live.textContent : "");
    }, 5);
  });
}

test("an automatic Finished offline is kept, said plainly, and lands when the background sends it", () => {
  const entryId = "00000000-0000-4000-8000-00000000f001";
  const page = ao3LastChapter(entryId, () => KEPT);
  page.network.online = false;

  page.wheel();
  page.scrollTo(END_IN_VIEW);
  page.advance(DWELL_MS);

  assert.equal(page.finishSignals("resolved").length, 1);
  assert.equal(page.document.querySelector("[data-trace-finish-recovery]"), null, "no error card for a kept answer");
  const waiting = page.document.querySelector("[data-trace-finish-waiting]");
  assert.ok(waiting, "the page says the answer is waiting");
  assert.match(waiting.textContent, /You’re offline/);
  assert.match(waiting.textContent, /Trace will mark this Finished when you’re back online\./);
  assert.doesNotMatch(waiting.textContent, /Couldn’t update/);
  assert.equal(page.body.nextElementSibling, waiting, "in the note's place after the story");

  page.fromBackground({ type: "TRACE_FINISH_WAITING_CLEARED", workKey: "ao3:99055501",
    finish: acknowledgement(entryId, "ao3:99055501", "FINISHED", { current: 3, total: 3 }) });
  const note = page.document.querySelector("[data-trace-finish-done]");
  assert.ok(note, "the kept Finished is confirmed once it lands");
  assert.match(note.textContent, /Marked\s*Finished/);
  assert.ok(note.querySelector("[data-trace-finish-undo]"), "with its Undo");
  assert.equal(page.finishSignals("resolved").length, 1, "the page didn't send it again");
});

test("a kept answer dropped because the status changed elsewhere leaves quietly", () => {
  const entryId = "00000000-0000-4000-8000-00000000f002";
  const page = ao3LastChapter(entryId, () => KEPT);
  page.network.online = false;
  page.wheel();
  page.scrollTo(END_IN_VIEW);
  page.advance(DWELL_MS);
  const waiting = page.document.querySelector("[data-trace-finish-waiting]");
  assert.ok(waiting);

  page.fromBackground({ type: "TRACE_FINISH_WAITING_CLEARED", workKey: "ao3:99055501", finish: null });
  assert.equal(waiting.style.opacity, "0", "the waiting note goes");
  assert.equal(page.document.querySelector("[data-trace-finish-done]"), null);
  page.goOnline();
  assert.equal(page.finishSignals("resolved").length, 1, "nothing is sent over the other change");
});

test("another story's or a page's own message can't clear a kept answer", () => {
  const entryId = "00000000-0000-4000-8000-00000000f003";
  const page = ao3LastChapter(entryId, () => KEPT);
  page.network.online = false;
  page.wheel();
  page.scrollTo(END_IN_VIEW);
  page.advance(DWELL_MS);
  page.fromBackground({ type: "TRACE_FINISH_WAITING_CLEARED", workKey: "ao3:1", finish: null });
  assert.notEqual(page.document.querySelector("[data-trace-finish-waiting]").style.opacity, "0");
});

test("a real failure names the action and is sent again when the page is back online", () => {
  const entryId = "00000000-0000-4000-8000-00000000f004";
  let reachable = false;
  const ok = resolvedResponder(entryId, "ao3:99055501", "FINISHED", { current: 3, total: 3 });
  const page = ao3LastChapter(entryId, (payload) =>
    reachable ? ok(payload) : { ok: false, error: "unavailable", command: { kind: "failed", reason: "unavailable" } });
  page.network.online = false;
  page.wheel();
  page.scrollTo(END_IN_VIEW);
  page.advance(DWELL_MS);

  const card = page.document.querySelector("[data-trace-finish-recovery]");
  assert.ok(card, "not kept (an older background): the recovery card shows");
  assert.match(card.textContent, /Couldn’t mark this Finished/);
  assert.doesNotMatch(card.textContent, /Couldn’t update|couldn’t save the update/);
  assert.equal(card.getAttribute("aria-label"), "Trace: Couldn’t mark this Finished");

  reachable = true;
  page.goOnline();
  assert.equal(page.finishSignals("resolved").length, 2, "sent again on the page's online event");
  assert.ok(page.document.querySelector("[data-trace-finish-done]"));
  page.goOnline();
  assert.equal(page.finishSignals("resolved").length, 2, "only once");
});

test("a refused finish isn't sent again on the online event", () => {
  const entryId = "00000000-0000-4000-8000-00000000f005";
  const page = ao3LastChapter(entryId, () =>
    ({ ok: false, error: "finish_qualification_disabled", command: { kind: "failed", reason: "finish_qualification_disabled" } }));
  page.wheel();
  page.scrollTo(END_IN_VIEW);
  page.advance(DWELL_MS);
  assert.ok(page.document.querySelector("[data-trace-finish-recovery]"));
  page.goOnline();
  assert.equal(page.finishSignals("resolved").length, 1);
});

test("the reader's answer offline is kept and says which status it will set", () => {
  const entryId = "00000000-0000-4000-8000-00000000f006";
  const page = ffnWipLastChapter(entryId, (payload) => payload.state === "open"
    ? resolvedResponder(entryId, "ffn:99135002", "CAUGHT_UP", { current: 6, total: 6 })(payload)
    : KEPT);
  page.touch();
  page.scrollTo(END_IN_VIEW);
  page.advance(DWELL_MS);
  const band = page.document.querySelector("[data-trace-finish-qualify]");
  page.network.online = false;
  band.querySelector("[data-trace-work-choice='wip']").click();
  assert.equal(band.getAttribute("data-trace-finish-waiting"), "1");
  assert.match(band.textContent, /Trace will mark this Caught up when you’re back online\./);
  assert.equal(band.querySelector("[data-trace-work-choice]"), null, "the answer can't be sent twice");
});

test("online but unreachable, a kept answer doesn't claim the reader is offline", () => {
  const entryId = "00000000-0000-4000-8000-00000000f007";
  const page = ao3LastChapter(entryId, () => KEPT);
  page.wheel();
  page.scrollTo(END_IN_VIEW);
  page.advance(DWELL_MS);
  const waiting = page.document.querySelector("[data-trace-finish-waiting]");
  assert.doesNotMatch(waiting.textContent, /offline/);
  assert.match(waiting.textContent, /Trace will mark this Finished as soon as it can\./);
});

test("a failed answer to the question names the status it couldn't set", () => {
  const entryId = "00000000-0000-4000-8000-00000000f008";
  const page = ffnWipLastChapter(entryId, (payload) => payload.state === "open"
    ? resolvedResponder(entryId, "ffn:99135002", "CAUGHT_UP", { current: 6, total: 6 })(payload)
    : { ok: false, error: "invalid_response", command: { kind: "failed", reason: "invalid_response" } });
  page.touch();
  page.scrollTo(END_IN_VIEW);
  page.advance(DWELL_MS);
  const band = page.document.querySelector("[data-trace-finish-qualify]");
  band.querySelector("[data-trace-work-choice='complete']").click();
  assert.match(band.querySelector("[data-trace-finish-qualify-error]").textContent, /Couldn’t mark this Finished\. Try again\./);
});

test("the answered question offers the same Undo as the automatic note", () => {
  const entryId = "00000000-0000-4000-8000-00000000f009";
  const statusRequests = [];
  const page = ffnWipLastChapter(entryId, resolvedResponder(entryId, "ffn:99135002", "FINISHED", { current: 6, total: 6 }), {
    entry: entryFor(entryId, "PAUSED", { current: 6, total: 6 }),
    statusResponder(payload) {
      statusRequests.push(payload);
      return { ok: true };
    },
  });
  page.touch();
  page.scrollTo(END_IN_VIEW);
  page.advance(DWELL_MS);
  const band = page.document.querySelector("[data-trace-finish-qualify]");
  band.querySelector("[data-trace-work-choice='complete']").click();
  assert.match(band.textContent, /Marked complete/);
  const undo = band.querySelector("[data-trace-finish-undo]");
  assert.ok(undo, "Undo after a mis-tap");
  assert.equal(undo.getAttribute("aria-label"), "Undo, keep this story as Paused");
  assert.ok(band.querySelector("[data-trace-finish-open]"), "Open in Trace stays");
  undo.click();
  assert.deepEqual(plainJson(statusRequests), [
    { workKey: "ffn:99135002", entryId, status: "PAUSED", leaveFinished: "didNotFinish" },
  ]);
  assert.match(band.textContent, /Undone/);
  assert.match(band.textContent, /Your status is\s*Paused/);
  assert.equal(band.querySelector("[data-trace-finish-undo]"), null);
  assert.equal(page.document.activeElement, band, "focus stays on the band");

  page.scrollTo(BELOW);
  page.touch();
  page.scrollTo(END_IN_VIEW);
  page.advance(DWELL_MS * 3);
  assert.equal(page.document.querySelectorAll("[data-trace-work-choice]").length, 0, "not asked again");
});

test("the question is announced politely when it appears", async () => {
  const entryId = "00000000-0000-4000-8000-00000000f010";
  const page = ffnWipLastChapter(entryId, resolvedResponder(entryId, "ffn:99135002", "CAUGHT_UP", { current: 6, total: 6 }));
  page.touch();
  page.scrollTo(END_IN_VIEW);
  page.advance(DWELL_MS);
  assert.ok(page.document.querySelector("[data-trace-finish-qualify]"));
  assert.equal(await liveText(page), "Trace: you’ve reached the latest chapter. Is this story complete on FanFiction.net?");
  const live = page.document.querySelector("[data-trace-page-live-region]");
  assert.equal(live.getAttribute("aria-live"), "polite");
});

// Positions on the way down a long final chapter: each a separate scroll.
const READING_DOWN = [
  { top: -300, bottom: 2_400 },
  { top: -900, bottom: 1_800 },
  { top: -1_500, bottom: 1_200 },
];

test("scrolling through the story and staying at the end counts without a touch (VoiceOver, Reader)", () => {
  const entryId = "00000000-0000-4000-8000-00000000f011";
  const page = ao3LastChapter(entryId, resolvedResponder(entryId, "ao3:99055501", "FINISHED", { current: 3, total: 3 }));
  for (const position of READING_DOWN) {
    page.scrollTo(position);
    page.advance(1_500);
  }
  page.scrollTo(END_IN_VIEW);
  page.advance(DWELL_MS);
  assert.equal(page.finishSignals().length, 0, "the short dwell needs a touch");
  page.advance(8_000 - DWELL_MS - 1);
  assert.equal(page.finishSignals().length, 0);
  page.advance(1);
  assert.equal(page.finishSignals("resolved").length, 1, "the long stay at the end counts");
});

test("one jump to the end isn't reading, however long the page stays there", () => {
  const entryId = "00000000-0000-4000-8000-00000000f012";
  const page = ao3LastChapter(entryId, resolvedResponder(entryId, "ao3:99055501", "FINISHED", { current: 3, total: 3 }));
  // A link or restored position: several scroll events in one burst.
  page.scrollTo({ top: -300, bottom: 2_400 });
  page.advance(100);
  page.scrollTo({ top: -1_200, bottom: 1_500 });
  page.advance(100);
  page.scrollTo(END_IN_VIEW);
  page.advance(60_000);
  assert.equal(page.finishSignals().length, 0);
});

test("the passive stay doesn't count while the page is hidden", () => {
  const entryId = "00000000-0000-4000-8000-00000000f013";
  const page = ao3LastChapter(entryId, resolvedResponder(entryId, "ao3:99055501", "FINISHED", { current: 3, total: 3 }));
  for (const position of READING_DOWN) {
    page.scrollTo(position);
    page.advance(1_500);
  }
  page.scrollTo(END_IN_VIEW);
  page.advance(3_000);
  Object.defineProperty(page.document, "visibilityState", { value: "hidden", configurable: true });
  page.document.dispatchEvent(new page.window.Event("visibilitychange"));
  page.advance(60_000);
  assert.equal(page.finishSignals().length, 0);
  Object.defineProperty(page.document, "visibilityState", { value: "visible", configurable: true });
  page.document.dispatchEvent(new page.window.Event("visibilitychange"));
  page.advance(5_000);
  assert.equal(page.finishSignals().length, 1, "the time visible adds up");
});

test("the finish toast is centred on phones and shows the status dot", () => {
  const dom = new JSDOM("<!doctype html><html><head></head><body></body></html>", { runScripts: "outside-only" });
  dom.window.eval(FINISH_SRC);
  dom.window.TraceFinishQualify.toast({ kind: "finished", story: { title: "Stay Standing" }, autoDismissMs: 1 });
  const toast = dom.window.document.querySelector("[data-trace-finish-toast]");
  assert.equal(toast.querySelector("[data-trace-finish-toast-dot]").getAttribute("data-trace-finish-toast-dot"), "finished");
  assert.equal(toast.querySelector("svg"), null, "no generic check");
  const css = dom.window.document.getElementById("trace-finish-motion").textContent;
  assert.match(css, /@media \(max-width:600px\)\{\[data-trace-finish-toast\]\{left:12px!important;right:12px!important;margin:0 auto!important;max-width:420px!important/);
  dom.window.TraceFinishQualify.toast({ kind: "caughtup", autoDismissMs: 1 });
  assert.equal(dom.window.document.querySelectorAll("[data-trace-finish-toast-dot='caughtup']").length, 1);
});

// The story as Trace has it: Finished until the reader's answer is saved.
function finishedStory(options) {
  const { entryId, total } = options;
  const statusRequests = [];
  const background = { binding: "1.first", syncVersion: "2026-10-09T12:00:00.000Z",
    entry: entryFor(entryId, "FINISHED", { current: total, total }) };
  const page = openStory(Object.assign({
    entry: null,
    background,
    finishResponder: () => ({ ok: false }),
    statusResponder(payload) {
      statusRequests.push(plainJson(payload));
      background.syncVersion = "2026-10-09T12:01:00.000Z";
      background.entry = entryFor(entryId, payload.status, { current: payload.leaveFinished === "readAgain" ? 0 : total, total });
      return { ok: true };
    },
  }, options));
  return { page, background, statusRequests };
}

for (const answer of ["readAgain", "didNotFinish"]) {
  test(`${answer} on the last chapter isn't finished again straight away`, async () => {
    const { page, statusRequests } = finishedStory({
      fixture: "ao3_last_chapter.html",
      url: "https://archiveofourown.org/works/99055501/chapters/990777003",
      workKey: "ao3:99055501",
      entryId: "00000000-0000-4000-8000-00000000e003",
      total: 3,
      bodySelector: "[data-fixture-final-text]",
      initialRect: END_IN_VIEW,
    });
    page.wheel();
    page.advance(DWELL_MS);
    page.document.querySelector("[data-trace-story-handle]").click();
    page.document.querySelector("[data-trace-status-choice='READING']").click();
    page.document.querySelector(`[data-trace-status-answer='${answer}']`).click();
    assert.equal(statusRequests[0].leaveFinished, answer);
    assert.match(page.document.querySelector("[data-trace-story-handle]").textContent, /Reading/);
    page.wheel();
    page.advance(DWELL_MS * 3);
    assert.deepEqual(page.finishSignals(), []);
    const kept = Object.keys(JSON.parse(page.window.sessionStorage.getItem("trace:finish-qualify:dismissed") || "{}"));
    assert.equal(kept.length, answer === "didNotFinish" ? 1 : 0, "and not after a reload either");
    page.window.close();
  });
}

const markFinishedInThisTab = (entryId) => (document) => document.defaultView.sessionStorage.setItem(
  "trace:finish-qualify:dismissed", JSON.stringify({ [`ao3:99055502:${entryId}:1:1`]: 1 }));

function finishedOneShot(options) {
  return finishedStory(Object.assign({
    fixture: "ao3_oneshot.html",
    url: "https://archiveofourown.org/works/99055502",
    workKey: "ao3:99055502",
    total: 1,
    bodySelector: "#chapters",
    prepare: markFinishedInThisTab(options.entryId),
  }, options));
}

for (const way of ["sheet", "popup"]) {
  test(`a new read from the ${way} can be finished on the same page, in the same tab`, () => {
    const { page, background } = finishedOneShot({
      entryId: "00000000-0000-4000-8000-00000000e0a3",
      initialRect: { top: 300, bottom: 1_500 },
    });
    if (way === "popup") {
      page.fromBackground({ type: "TRACE_POPUP_SET_READER_STATUS", status: "READING", leaveFinished: "readAgain", entry: background.entry });
    } else {
      page.document.querySelector("[data-trace-story-handle]").click();
      page.document.querySelector("[data-trace-status-choice='READING']").click();
      page.document.querySelector("[data-trace-status-answer='readAgain']").click();
    }
    page.wheel();
    page.advance(DWELL_MS);
    assert.equal(page.finishSignals().length, 0);
    page.scrollTo({ top: -200, bottom: 700 });
    page.wheel();
    page.advance(DWELL_MS);
    assert.equal(page.finishSignals().length, 1);
    page.window.close();
  });
}

test("a new read picked at the end counts once the reader goes back to the start", () => {
  const { page } = finishedOneShot({
    entryId: "00000000-0000-4000-8000-00000000e0a4",
    initialRect: { top: -200, bottom: 700 },
  });
  page.document.querySelector("[data-trace-story-handle]").click();
  page.document.querySelector("[data-trace-status-choice='READING']").click();
  page.document.querySelector("[data-trace-status-answer='readAgain']").click();
  page.wheel();
  page.advance(DWELL_MS * 3);
  assert.equal(page.finishSignals().length, 0);
  page.scrollTo({ top: -20, bottom: 880 });
  page.scrollTo({ top: -200, bottom: 700 });
  page.wheel();
  page.advance(DWELL_MS * 3);
  assert.equal(page.finishSignals().length, 0, "a small scroll isn't reading it");
  page.scrollTo({ top: 300, bottom: 1_500 });
  page.scrollTo({ top: -200, bottom: 700 });
  page.wheel();
  page.advance(DWELL_MS);
  assert.equal(page.finishSignals().length, 1);
  page.window.close();
});

test("a new read of a story that fits on one screen can be finished", () => {
  const { page } = finishedOneShot({
    entryId: "00000000-0000-4000-8000-00000000e0a5",
    initialRect: { top: 200, bottom: 700 },
  });
  page.document.querySelector("[data-trace-story-handle]").click();
  page.document.querySelector("[data-trace-status-choice='READING']").click();
  page.document.querySelector("[data-trace-status-answer='readAgain']").click();
  page.advance(DWELL_MS * 3);
  assert.equal(page.finishSignals().length, 0);
  page.wheel();
  page.advance(DWELL_MS);
  assert.equal(page.finishSignals().length, 1);
  page.window.close();
});

test("Undo of a Caught up says nothing about a finish", () => {
  const entryId = "00000000-0000-4000-8000-00000000e007";
  const statusRequests = [];
  const page = openStory({
    fixture: "ao3_wip_last_posted.html",
    url: "https://archiveofourown.org/works/99055503/chapters/990999004",
    workKey: "ao3:99055503",
    entry: entryFor(entryId, "READING", { current: 4, total: 7 }),
    bodySelector: "[data-fixture-final-text]",
    initialRect: BELOW,
    finishResponder: resolvedResponder(entryId, "ao3:99055503", "CAUGHT_UP", { current: 4, total: 7 }),
    statusResponder(payload) { statusRequests.push(plainJson(payload)); return { ok: true }; },
  });
  page.wheel();
  page.scrollTo(END_IN_VIEW);
  page.advance(DWELL_MS);
  page.document.querySelector("[data-trace-finish-undo]").click();
  assert.deepEqual(statusRequests, [{ workKey: "ao3:99055503", entryId, status: "READING" }]);
  page.window.close();
});

test("Yes on a Finished story's first chapter starts a new read", async () => {
  const entryId = "00000000-0000-4000-8000-00000000e0a2";
  const { page, statusRequests } = finishedStory({
    fixture: "ao3_oneshot.html",
    url: "https://archiveofourown.org/works/99055502",
    workKey: "ao3:99055502",
    entryId,
    total: 1,
    bodySelector: "#chapters",
    initialRect: { top: 300, bottom: 1_500 },
    prepare: markFinishedInThisTab(entryId),
    reading: true,
  });
  try {
    await new Promise((resolve) => setTimeout(resolve, 900));
    const bar = page.document.querySelector("[data-trace-place-bar='again']");
    assert.ok(bar);
    assert.deepEqual(statusRequests, []);
    bar.querySelector("[data-trace-place-action]").click();
    assert.deepEqual(statusRequests, [
      { workKey: "ao3:99055502", entryId, status: "READING", leaveFinished: "readAgain" },
    ]);
    assert.equal(page.document.querySelector("[data-trace-place-bar]"), null);
    assert.match(page.document.querySelector("[data-trace-story-handle]").textContent, /Reading/);
    page.wheel();
    page.scrollTo({ top: -200, bottom: 700 });
    page.advance(DWELL_MS);
    assert.equal(page.finishSignals().length, 1, "reading it to the end counts again");
  } finally {
    page.window.close();
  }
});

test("Read it again in the popup clears the chapter this page was showing", async () => {
  const entryId = "00000000-0000-4000-8000-00000000e003";
  const { page, background } = finishedStory({
    fixture: "ao3_last_chapter.html",
    url: "https://archiveofourown.org/works/99055501/chapters/990777003",
    workKey: "ao3:99055501",
    entryId,
    total: 3,
    bodySelector: "[data-fixture-final-text]",
    initialRect: BELOW,
  });
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.ok(page.sent.some((message) => message.type === "TRACE_AUTO_TRACK"));
  page.fromBackground({ type: "TRACE_POPUP_SET_READER_STATUS", status: "READING", leaveFinished: "readAgain", entry: background.entry });
  const handle = page.document.querySelector("[data-trace-story-handle]").textContent;
  assert.match(handle, /Reading/);
  assert.doesNotMatch(handle, /3\/3/);
  page.window.close();
});
