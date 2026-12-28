// Reading progress on story pages: AO3's Entire Work view (including the
// "Show the whole work by default" preference), jumps ahead that wait for
// reading, and chapter 1 read to its end.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { JSDOM } = require("jsdom");
const {
  createCollectorBindings,
  withDefaultScopedStorageContext,
} = require("./collector-functions.js");

const RESOURCES = path.join(__dirname, "..", "Shared (Extension)", "Resources");
const COLLECTOR_SRC = fs.readFileSync(path.join(RESOURCES, "collector.js"), "utf8");
const FINISH_SRC = fs.readFileSync(path.join(RESOURCES, "trace-finish-qualify.js"), "utf8");
const KEYS_SRC = fs.readFileSync(path.join(RESOURCES, "library-overlay-keys.js"), "utf8");
const OVERLAY_SRC = fs.readFileSync(path.join(RESOURCES, "library-overlay.js"), "utf8");
const VIEWPORT = 800;
const CHAPTER_HEIGHT = 3_000;
const WORK_ID = "99077001";
const WORK_KEY = `ao3:${WORK_ID}`;
const ENTRY_ID = "00000000-0000-4000-8000-00000000a001";

function plainJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function chapterId(n) {
  return String(990_000_000 + n);
}

// An AO3 story page. `rendered` lists the chapters on the page.
function ao3Html({ posted, total = posted, complete = true, rendered, current = null }) {
  const options = Array.from({ length: posted }, (_, i) => {
    const n = i + 1;
    return `<option value="${chapterId(n)}"${n === current ? " selected" : ""}>${n}. Part ${n}</option>`;
  }).join("");
  const chapters = rendered.map((n) => `
    <div class="chapter" id="chapter-${n}">
      <div class="chapter preface group" role="complementary">
        <h3 class="title"><a href="/works/${WORK_ID}/chapters/${chapterId(n)}">Chapter ${n}</a>: Part ${n}</h3>
      </div>
      <div class="userstuff module" role="article" data-chapter-text="${n}">
        <h3 class="landmark heading">Chapter Text</h3>
        <p>Words of chapter ${n}.</p><p>More words of chapter ${n}.</p>
      </div>
    </div>`).join("");
  const nav = current
    ? `<ul class="work navigation actions"><li class="chapter" id="chapter_index"><form action="/works/${WORK_ID}/chapters/${chapterId(current)}"><select id="selected_id" name="selected_id">${options}</select></form></li></ul>`
    : "";
  return `<!doctype html><html><head><title>Lanterns - Archive of Our Own</title></head><body>
  <div id="main" class="works-show region" role="main">
    ${nav}
    <dl class="work meta group">
      <dt class="status">Status:</dt><dd class="status">${complete ? "Complete Work" : "Updated"}</dd>
      <dt class="stats">Stats:</dt><dd class="stats"><dl class="stats"><dt class="words">Words:</dt><dd class="words">40,000</dd><dt class="chapters">Chapters:</dt><dd class="chapters">${posted}/${total == null ? "?" : total}</dd></dl></dd>
    </dl>
    <div id="workskin">
      <div class="preface group">
        <h2 class="title heading">The Lanterns</h2>
        <h3 class="byline heading"><a rel="author" href="/users/someone/pseuds/someone">someone</a></h3>
      </div>
      <div id="chapters" role="region">${chapters}</div>
    </div>
  </div></body></html>`;
}

function entryFor(status, chapters, extra = {}) {
  return Object.assign(
    { entryId: ENTRY_ID, status, readerStatus: status, canonicalReaderStatus: status, chapters },
    extra,
  );
}

function openStory({ url, html, entry, store = {}, autoTrackReply, finishReply, entryAfterPick, kernel = false, incognito = false, binding, session = {}, redirected = false }) {
  const dom = new JSDOM(html, { url, contentType: "text/html", runScripts: "outside-only" });
  const { window } = dom;
  for (const [key, value] of Object.entries(session)) window.sessionStorage.setItem(key, value);
  if (redirected) window.performance.getEntriesByType = (type) => (type === "navigation" ? [{ redirectCount: 1 }] : []);
  const sent = [];
  const storageListeners = [];
  const messageListeners = [];
  const account = { binding };
  const clock = { now: 50_000, timers: new Map(), nextId: 1 };
  let scrollY = 0;

  // Each chapter block takes CHAPTER_HEIGHT px of page, starting 400 px down.
  const blocks = [...window.document.querySelectorAll("#chapters > .chapter")];
  blocks.forEach((block, index) => {
    const top = 400 + index * CHAPTER_HEIGHT;
    const rect = (start, end) => () => ({ top: start - scrollY, bottom: end - scrollY, left: 0, right: 600 });
    block.getBoundingClientRect = rect(top, top + CHAPTER_HEIGHT);
    block.querySelector("[role='article']").getBoundingClientRect = rect(top + 200, top + CHAPTER_HEIGHT - 200);
  });
  const chaptersEl = window.document.querySelector("#chapters");
  chaptersEl.getBoundingClientRect = () => ({
    top: 400 - scrollY,
    bottom: 400 + blocks.length * CHAPTER_HEIGHT + 100 - scrollY,
    left: 0,
    right: 600,
  });
  Object.defineProperty(window, "innerHeight", { value: VIEWPORT, configurable: true });
  Object.defineProperty(window.document, "visibilityState", { value: "visible", configurable: true });
  Object.defineProperty(window.document, "hidden", { value: false, configurable: true });

  const storage = Object.assign(
    {
      authToken: "test-token",
      libraryOverlayCache: { entries: entry ? { [WORK_KEY]: entry } : {} },
    },
    store,
  );
  const chrome = {
    runtime: {
      id: "trace-test",
      onMessage: { addListener(listener) { messageListeners.push(listener); } },
      lastError: null,
      sendMessage(message, callback) {
        sent.push(message);
        if (typeof callback !== "function") return;
        if (message.type === "TRACE_AUTO_TRACK") {
          // Like Trace's server: progress only moves forward.
          const item = message.payload.item;
          const before = storage.libraryOverlayCache.entries[WORK_KEY];
          const beforeCurrent = (before && before.chapters && before.chapters.current) || 0;
          const current = Math.max(beforeCurrent, item.chn > 1 ? item.chn : 0);
          const saved = (autoTrackReply && autoTrackReply(message)) || entryFor(
            current > 0 && (!before || before.status === "SAVED") ? "READING" : (before ? before.status : "SAVED"),
            { current, total: item.cht || item.chPub || null },
          );
          callback({ ok: true, state: { workKey: WORK_KEY, status: "saved", entryId: ENTRY_ID, entry: saved } });
          return;
        }
        if (message.type === "TRACE_FINISH_QUALIFICATION_SIGNAL") {
          callback(finishReply ? finishReply(message.payload) : { ok: false });
          return;
        }
        if (message.type === "TRACE_SET_READER_STATUS") {
          if (entryAfterPick) storage.libraryOverlayCache.entries[WORK_KEY] = entryAfterPick(message.payload);
          callback({ ok: true, entryId: ENTRY_ID, status: message.payload.status });
          return;
        }
        if (message.type === "TRACE_WORK_STATE_GET") {
          callback({ ok: true, state: null });
          return;
        }
        if (message.type === "TRACE_ACCOUNT_PROJECTION_GET") {
          callback({
            ok: true,
            snapshot: { state: "connected", reason: "none", canExecuteAuthenticated: true },
            projection: { entries: storage.libraryOverlayCache.entries, workPreferences: {}, syncVersion: null },
            ...(account.binding === undefined ? {} : { binding: account.binding }),
          });
          return;
        }
        if (message.type === "TRACE_IOS_PENDING_FIRST_STORY_GET") {
          callback({ ok: false, error: "native_unavailable" });
          return;
        }
        callback(undefined);
      },
    },
    storage: {
      local: {
        get(keys, callback) {
          const list = Array.isArray(keys) ? keys : [keys];
          const out = {};
          for (const key of list) if (Object.hasOwn(storage, key)) out[key] = storage[key];
          callback(out);
        },
        set(value, callback) {
          Object.assign(storage, value);
          if (callback) callback();
        },
      },
      onChanged: { addListener(listener) { storageListeners.push(listener); } },
    },
  };
  if (incognito) chrome.extension = { inIncognitoContext: true };
  window.chrome = withDefaultScopedStorageContext(chrome);
  delete window.browser;
  if (kernel) window.TRACE_SESSION_MODE = "kernel";

  window.eval(FINISH_SRC);
  const clockOptions = {
    now: () => clock.now,
    setTimer(fn, delay) {
      const id = clock.nextId++;
      clock.timers.set(id, { fn, at: clock.now + delay });
      return id;
    },
    clearTimer(id) {
      clock.timers.delete(id);
    },
  };
  const detectors = window.TraceFinishQualify;
  const onReachEnd = detectors.onReachEnd;
  const onReadingEvidence = detectors.onReadingEvidence;
  const onChapterSettled = detectors.onChapterSettled;
  detectors.onReachEnd = (el, cb) => onReachEnd(el, cb, clockOptions);
  detectors.onReadingEvidence = (el, cb) => onReadingEvidence(el, cb, clockOptions);
  detectors.onChapterSettled = (els, cb, options) =>
    onChapterSettled(els, cb, Object.assign({}, options, clockOptions));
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
  function scrollTo(y) {
    scrollY = y;
    window.dispatchEvent(new window.Event("scroll"));
  }
  // Puts chapter n's top `into` px above the top of the screen.
  function scrollIntoChapter(n, into = 300) {
    scrollTo(400 + (n - 1) * CHAPTER_HEIGHT + into);
  }
  function touchText() {
    const target = window.document.querySelector("[role='article'] p");
    target.dispatchEvent(new window.Event("touchend", { bubbles: true }));
  }
  // Another account signs in: the background's Library changes under the page.
  let revision = 0;
  function switchAccount(nextBinding, nextEntry) {
    account.binding = nextBinding;
    storage.libraryOverlayCache = { entries: nextEntry ? { [WORK_KEY]: nextEntry } : {} };
    revision += 1;
    for (const listener of storageListeners) {
      listener({ traceAccountProjectionRevisionV1: { newValue: revision } }, "local");
    }
  }
  const handle = () => window.document.querySelector("[data-trace-story-handle]");
  const ofType = (type) => sent.filter((message) => message.type === type);
  const tracked = () => ofType("TRACE_AUTO_TRACK").map((message) => message.payload.item.chn);
  function receive(message, sender = { id: "trace-test" }) {
    let answer;
    for (const listener of messageListeners) listener(message, sender, (value) => { answer = value; });
    return answer;
  }
  return { dom, window, document: window.document, sent, advance, scrollTo, scrollIntoChapter, touchText,
    handle, ofType, tracked, storage, switchAccount, receive };
}

// P1 (a): AO3's "Show the whole work by default" preference.

test("a /works page showing every chapter is Entire Work", () => {
  const dom = new JSDOM(ao3Html({ posted: 3, rendered: [1, 2, 3] }), {
    url: `https://archiveofourown.org/works/${WORK_ID}`,
    contentType: "text/html",
    runScripts: "outside-only",
  });
  const { collectAO3Work, collectForSave } = createCollectorBindings(dom);
  assert.equal(collectAO3Work().chn, 3, "the page holds the whole story, like ?view_full_work=true");
  assert.equal(collectAO3Work().chu, null);
  assert.equal(collectForSave().items[0].chn, 1, "opening it saves chapter 1, as Entire Work does");
});

test("a /works page showing one chapter stays chapter 1", () => {
  const dom = new JSDOM(ao3Html({ posted: 3, rendered: [1] }), {
    url: `https://archiveofourown.org/works/${WORK_ID}`,
    contentType: "text/html",
    runScripts: "outside-only",
  });
  const { collectAO3Work } = createCollectorBindings(dom);
  assert.equal(collectAO3Work().chn, 1);
});

test("the whole-work preference arms the finish at the story's end", () => {
  const page = openStory({
    url: `https://archiveofourown.org/works/${WORK_ID}`,
    html: ao3Html({ posted: 3, rendered: [1, 2, 3] }),
    entry: entryFor("READING", { current: 3, total: 3 }),
    finishReply: (payload) => ({
      ok: true,
      command: { kind: "acknowledged", state: payload.state, eventId: null, workKey: WORK_KEY,
        entry: entryFor("FINISHED", { current: 3, total: 3 }) },
    }),
  });
  page.scrollIntoChapter(3, 2_400);
  page.window.document.querySelector("[data-chapter-text='3'] p").dispatchEvent(
    new page.window.Event("touchend", { bubbles: true }),
  );
  page.advance(2_000);
  const finishes = page.ofType("TRACE_FINISH_QUALIFICATION_SIGNAL");
  assert.equal(finishes.length, 1, "before, the page counted as chapter 1 and never finished");
  assert.equal(finishes[0].payload.chapter, 3);
  assert.equal(finishes[0].payload.total, 3);
});

// P1 (b): progress while reading in Entire Work.

test("Entire Work sends the chapter the reader settles in", () => {
  const page = openStory({
    url: `https://archiveofourown.org/works/${WORK_ID}?view_full_work=true`,
    html: ao3Html({ posted: 5, rendered: [1, 2, 3, 4, 5] }),
    entry: entryFor("READING", { current: 1, total: 5 }),
  });
  assert.deepEqual(page.tracked(), [1], "opening sends chapter 1, as before");

  page.scrollIntoChapter(2);
  page.advance(9_999);
  assert.deepEqual(page.tracked(), [1], "chapter 2 needs about 10 s settled");
  page.advance(1);
  assert.deepEqual(page.tracked(), [1, 2]);
  const sent = page.ofType("TRACE_AUTO_TRACK").at(-1).payload.item;
  assert.equal(sent.chu, null);
  assert.match(sent.u, new RegExp(`/works/${WORK_ID}`));

  page.scrollIntoChapter(3);
  page.advance(10_000);
  assert.deepEqual(page.tracked(), [1, 2, 3], "and again as the reader moves on");
  assert.match(page.handle().textContent, /Reading\s*3\/5/);
});

test("a fast scroll through Entire Work moves nothing", () => {
  const page = openStory({
    url: `https://archiveofourown.org/works/${WORK_ID}?view_full_work=true`,
    html: ao3Html({ posted: 5, rendered: [1, 2, 3, 4, 5] }),
    entry: entryFor("READING", { current: 2, total: 5 }),
  });
  for (const n of [2, 3, 4, 5]) {
    page.scrollIntoChapter(n);
    page.advance(1_500);
  }
  page.scrollIntoChapter(1);
  page.advance(60_000);
  assert.deepEqual(page.tracked(), [1], "skimming to the end and back sends nothing");

  page.scrollIntoChapter(5);
  page.advance(10_000);
  assert.deepEqual(page.tracked(), [1], "a jump past the next chapter needs longer than 10 s");
  page.advance(20_000);
  assert.deepEqual(page.tracked(), [1, 5], "30 s settled in it counts");

  page.scrollIntoChapter(3);
  page.advance(60_000);
  assert.deepEqual(page.tracked(), [1, 5], "scrolling back never moves the place back");
});

test("a jump to the comments below Entire Work moves nothing", () => {
  const page = openStory({
    url: `https://archiveofourown.org/works/${WORK_ID}?view_full_work=true`,
    html: ao3Html({ posted: 5, rendered: [1, 2, 3, 4, 5] }),
    entry: entryFor("READING", { current: 2, total: 5 }),
  });
  // Below the last chapter: end notes, kudos and comments.
  page.scrollTo(400 + 5 * CHAPTER_HEIGHT + 200);
  page.advance(120_000);
  assert.deepEqual(page.tracked(), [1], "lingering past the last chapter isn't reading it");

  page.scrollIntoChapter(5);
  page.advance(30_000);
  assert.deepEqual(page.tracked(), [1, 5], "staying in the last chapter still counts");
});

test("Entire Work settling pauses while the page is hidden", () => {
  const page = openStory({
    url: `https://archiveofourown.org/works/${WORK_ID}?view_full_work=true`,
    html: ao3Html({ posted: 4, rendered: [1, 2, 3, 4] }),
    entry: entryFor("READING", { current: 2, total: 4 }),
  });
  page.scrollIntoChapter(3);
  page.advance(6_000);
  Object.defineProperty(page.document, "visibilityState", { value: "hidden", configurable: true });
  page.document.dispatchEvent(new page.window.Event("visibilitychange"));
  page.advance(60_000);
  assert.deepEqual(page.tracked(), [1]);
  Object.defineProperty(page.document, "visibilityState", { value: "visible", configurable: true });
  page.document.dispatchEvent(new page.window.Event("visibilitychange"));
  page.advance(3_999);
  assert.deepEqual(page.tracked(), [1]);
  page.advance(1);
  assert.deepEqual(page.tracked(), [1, 3]);
});

test("Entire Work tracking stays off with Automatic progress off", () => {
  const page = openStory({
    url: `https://archiveofourown.org/works/${WORK_ID}?view_full_work=true`,
    html: ao3Html({ posted: 3, rendered: [1, 2, 3] }),
    entry: entryFor("READING", { current: 1, total: 3 }),
    store: { prefAutoTrackEnabled: false },
  });
  page.scrollIntoChapter(2);
  page.advance(60_000);
  assert.deepEqual(page.tracked(), []);
});

// P6: jumps ahead wait for reading.

function chapterPage(current, { posted = 20, complete = false, entry, store, autoTrackReply, finishReply, entryAfterPick, kernel, incognito, binding, look, query = "", session, redirected } = {}) {
  return openStory({
    kernel,
    incognito,
    binding,
    session,
    redirected,
    url: `https://archiveofourown.org/works/${WORK_ID}/chapters/${chapterId(current)}${query}${look ? "#trace-look" : ""}`,
    html: ao3Html({ posted, total: complete ? posted : null, complete, rendered: [current], current }),
    entry,
    store,
    autoTrackReply,
    finishReply,
    entryAfterPick,
  });
}

test("the next chapter is logged as soon as it opens", () => {
  const page = chapterPage(6, { entry: entryFor("READING", { current: 5, total: null }) });
  assert.deepEqual(page.tracked(), [6]);
});

test("an earlier chapter is logged as soon as it opens", () => {
  const page = chapterPage(3, { entry: entryFor("READING", { current: 5, total: null }) });
  assert.deepEqual(page.tracked(), [3]);
});

test("a story with no place yet is logged as soon as it opens", () => {
  const page = chapterPage(12, {});
  assert.deepEqual(page.tracked(), [12]);
});

test("a jump ahead waits for 30 s and some scrolling", () => {
  const page = chapterPage(12, { entry: entryFor("READING", { current: 5, total: null }) });
  assert.deepEqual(page.tracked(), [], "opening chapter 12 from chapter 5 sends nothing yet");
  assert.match(page.handle().textContent, /Opened ch 12/);
  assert.equal(page.handle().getAttribute("data-trace-story-handle-state"), "opened");
  assert.match(page.handle().getAttribute("aria-label"), /opened chapter 12/i);

  page.advance(60_000);
  assert.deepEqual(page.tracked(), [], "time alone isn't reading");

  page.scrollTo(400);
  assert.deepEqual(page.tracked(), [12], "time plus scrolling in the story is");
  assert.match(page.handle().textContent, /Reading\s*12/);
});

test("a jump ahead waits when the background holds the Library too", () => {
  const page = chapterPage(12, { kernel: true, entry: entryFor("READING", { current: 5, total: null }) });
  assert.ok(page.ofType("TRACE_ACCOUNT_PROJECTION_GET").length > 0);
  assert.deepEqual(page.tracked(), []);
  assert.match(page.handle().textContent, /Opened ch 12/);
  page.advance(30_000);
  page.scrollTo(400);
  assert.deepEqual(page.tracked(), [12]);
});

test("a jump held when the account changes can still be logged for the new account", () => {
  const page = chapterPage(12, {
    kernel: true,
    binding: "1.first",
    entry: entryFor("READING", { current: 5, total: null }),
  });
  assert.deepEqual(page.tracked(), []);
  assert.match(page.handle().textContent, /Opened ch 12/);

  page.switchAccount("2.second", entryFor("READING", { current: 5, total: null }));
  // Safari brings the page back (pageshow): Trace looks at the chapter again.
  page.window.dispatchEvent(new page.window.Event("pageshow"));
  page.advance(30_000);
  page.scrollTo(400);
  assert.deepEqual(page.tracked(), [12], "the new account's jump waits for reading, then is logged");
});

test("scrolling soon after a jump still waits out the 30 s", () => {
  const page = chapterPage(12, { entry: entryFor("READING", { current: 5, total: null }) });
  page.scrollTo(600);
  page.advance(29_000);
  assert.deepEqual(page.tracked(), []);
  page.advance(1_000);
  assert.deepEqual(page.tracked(), [12]);
});

test("a jump from a Saved story's chapter 1 waits too", () => {
  const page = chapterPage(9, {
    entry: entryFor("SAVED", { current: 0, total: null }, { lastReadAt: new Date().toISOString() }),
  });
  assert.deepEqual(page.tracked(), []);
  assert.match(page.handle().textContent, /Opened ch 9/);
});

test("a peek at a complete story's last chapter doesn't finish it", () => {
  const page = chapterPage(20, {
    posted: 20,
    complete: true,
    entry: entryFor("READING", { current: 4, total: 20 }),
    finishReply: (payload) => ({
      ok: true,
      command: { kind: "acknowledged", state: payload.state, eventId: null, workKey: WORK_KEY,
        entry: entryFor("FINISHED", { current: 20, total: 20 }) },
    }),
  });
  page.scrollTo(2_400);
  page.touchText();
  page.advance(5_000);
  assert.equal(page.ofType("TRACE_FINISH_QUALIFICATION_SIGNAL").length, 0, "reaching the end isn't enough");
  assert.deepEqual(page.tracked(), []);

  page.advance(25_000);
  page.scrollTo(2_300);
  page.scrollTo(2_400);
  assert.deepEqual(page.tracked(), [20], "30 s and scrolling count as reading");
  assert.equal(page.ofType("TRACE_FINISH_QUALIFICATION_SIGNAL").length, 1, "so the end now finishes it");
});

test("the last chapter right after the reader's place finishes as before", () => {
  const page = chapterPage(20, {
    posted: 20,
    complete: true,
    entry: entryFor("READING", { current: 19, total: 20 }),
    finishReply: (payload) => ({
      ok: true,
      command: { kind: "acknowledged", state: payload.state, eventId: null, workKey: WORK_KEY,
        entry: entryFor("FINISHED", { current: 20, total: 20 }) },
    }),
  });
  assert.deepEqual(page.tracked(), [20]);
  page.scrollTo(2_400);
  page.touchText();
  page.advance(2_000);
  assert.equal(page.ofType("TRACE_FINISH_QUALIFICATION_SIGNAL").length, 1);
});

// P12: chapter 1.

test("reading to the end of chapter 1 counts the story as Reading", () => {
  const page = chapterPage(1, {
    posted: 3,
    entry: entryFor("SAVED", { current: 0, total: 3 }),
  });
  assert.equal(page.ofType("TRACE_SET_READER_STATUS").length, 0, "opening chapter 1 keeps it Saved");
  page.advance(120_000);
  assert.equal(page.ofType("TRACE_SET_READER_STATUS").length, 0, "leaving it open isn't reading it");

  page.scrollTo(2_400);
  page.touchText();
  page.advance(2_000);
  const updates = page.ofType("TRACE_SET_READER_STATUS");
  assert.equal(updates.length, 1);
  assert.deepEqual(plainJson(updates[0].payload), {
    workKey: WORK_KEY,
    entryId: ENTRY_ID,
    status: "READING",
    progress: { unit: "CHAPTER", value: 1, total: 3 },
    onlyFromStart: true,
  });
  assert.match(page.handle().textContent, /Reading\s*1\/3/);

  page.scrollTo(0);
  page.touchText();
  page.scrollTo(2_400);
  page.advance(10_000);
  assert.equal(page.ofType("TRACE_SET_READER_STATUS").length, 1, "only once");
});

test("chapter 1's end leaves a story already Reading alone", () => {
  const page = chapterPage(1, { posted: 3, entry: entryFor("READING", { current: 2, total: 3 }) });
  page.scrollTo(2_400);
  page.touchText();
  page.advance(5_000);
  assert.equal(page.ofType("TRACE_SET_READER_STATUS").length, 0);
});

const unsorted = (extra = {}) => entryFor("SAVED", { current: 0, total: 3 }, { statusMark: "unset", ...extra });

function readToEnd(page) {
  page.scrollTo(2_400);
  page.touchText();
  page.advance(5_000);
}

function pickOnSheet(page, status) {
  page.handle().click();
  page.document.querySelector(`[data-trace-story-sheet] [data-trace-status-choice='${status}']`).click();
}

test("chapter 1's end counts after Reading was picked without a chapter", () => {
  for (const [name, entryAfterPick] of [
    ["at chapter 0", () => entryFor("READING", { current: 0, total: 3 })],
    ["with no chapter", () => entryFor("READING", undefined, { catchupState: "UNKNOWN", newChapterCount: 0 })],
  ]) {
    const page = chapterPage(1, { posted: 3, entry: unsorted(), autoTrackReply: () => unsorted(), entryAfterPick });
    pickOnSheet(page, "READING");
    const updates = page.ofType("TRACE_SET_READER_STATUS");
    assert.equal(updates.length, 1, name);
    assert.equal("progress" in updates[0].payload, false, name);
    assert.equal(page.handle().textContent, "Reading", name);

    readToEnd(page);
    const [, atEnd, ...more] = page.ofType("TRACE_SET_READER_STATUS");
    assert.deepEqual(plainJson(atEnd?.payload ?? null), {
      workKey: WORK_KEY,
      entryId: ENTRY_ID,
      status: "READING",
      progress: { unit: "CHAPTER", value: 1, total: 3 },
      onlyFromStart: true,
    }, name);
    assert.equal(more.length, 0, name);
  }
});

test("chapter 1's end after a pick leaves other statuses and later chapters alone", () => {
  for (const [status, chapters] of [
    ["DROPPED", undefined], ["PAUSED", undefined], ["FINISHED", undefined], ["READING", { current: 2, total: 3 }],
  ]) {
    const page = chapterPage(1, {
      posted: 3, entry: unsorted(), autoTrackReply: () => unsorted(),
      entryAfterPick: () => entryFor(status, chapters, { catchupState: "UNKNOWN" }),
    });
    pickOnSheet(page, status);
    readToEnd(page);
    assert.equal(page.ofType("TRACE_SET_READER_STATUS").length, 1, status);
  }
});

test("chapter 1's end after picking Reading waits for Automatic progress", () => {
  const page = chapterPage(1, {
    posted: 3,
    entry: unsorted(),
    entryAfterPick: () => entryFor("READING", { current: 0, total: 3 }),
    store: { prefAutoTrackEnabled: false },
  });
  pickOnSheet(page, "READING");
  readToEnd(page);
  assert.equal(page.ofType("TRACE_SET_READER_STATUS").length, 1);
});

test("a status picked in the popup shows on the story page", () => {
  const page = chapterPage(1, {
    posted: 3, entry: unsorted(), autoTrackReply: () => unsorted(),
    entryAfterPick: () => entryFor("READING", undefined, { catchupState: "UNKNOWN" }),
  });
  assert.equal(page.handle().textContent, "No status yet");
  page.receive({ type: "TRACE_POPUP_SET_READER_STATUS", status: "READING", entry: { entryId: ENTRY_ID, status: "SAVED" } });
  assert.equal(page.handle().textContent, "Reading");
});

test("a one-chapter story's end is the finish's job, not chapter 1's", () => {
  const page = chapterPage(1, { posted: 1, entry: entryFor("SAVED", { current: 0, total: 1 }) });
  page.scrollTo(2_400);
  page.touchText();
  page.advance(5_000);
  assert.equal(page.ofType("TRACE_SET_READER_STATUS").length, 0);
});

test("chapter 1's end with Automatic progress off changes nothing", () => {
  const page = chapterPage(1, {
    posted: 3,
    entry: entryFor("SAVED", { current: 0, total: 3 }),
    store: { prefAutoTrackEnabled: false },
  });
  page.scrollTo(2_400);
  page.touchText();
  page.advance(5_000);
  assert.equal(page.ofType("TRACE_SET_READER_STATUS").length, 0);
});

test("chapter 1's end in Private Browsing changes nothing", () => {
  const page = chapterPage(1, {
    posted: 3,
    entry: entryFor("SAVED", { current: 0, total: 3 }),
    incognito: true,
  });
  page.scrollTo(2_400);
  page.touchText();
  page.advance(5_000);
  assert.equal(page.ofType("TRACE_SET_READER_STATUS").length, 0);
  assert.equal(page.ofType("TRACE_AUTO_TRACK").length, 0);
});

test("a chapter opened from Trace to look isn't logged", () => {
  const page = chapterPage(6, { entry: entryFor("READING", { current: 5, total: null }), look: true });
  page.scrollTo(1_000);
  page.touchText();
  page.advance(60_000);
  page.scrollTo(1_200);
  assert.deepEqual(page.tracked(), []);
});

function adultNotice() {
  return `<!doctype html><html><body class="logged-out"><div id="main" class="works-show region" role="main">
    <p class="caution">This work could have adult content. If you continue, you have agreed that you are willing to see such content.</p>
    <ul class="actions"><li><a href="/works/${WORK_ID}?view_adult=true">Yes, Continue</a></li><li><a href="/">No, Go Back</a></li></ul>
    <div id="chapters"></div>
  </div></body></html>`;
}

function afterNotice(work = WORK_ID, at = Date.now()) {
  return { traceLookPage: JSON.stringify({ work, at }) };
}

test("AO3's adult notice on a look page remembers the work for Continue", () => {
  const notice = openStory({ url: `https://archiveofourown.org/works/${WORK_ID}#trace-look`, html: adultNotice() });
  assert.equal(JSON.parse(notice.window.sessionStorage.getItem("traceLookPage")).work, WORK_ID);
  const look = chapterPage(6, { entry: entryFor("READING", { current: 5, total: null }), look: true });
  assert.equal(look.window.sessionStorage.getItem("traceLookPage"), null, "an ordinary look page remembers nothing");
});

test("AO3's adult-content Continue keeps a look page from counting", () => {
  const page = chapterPage(6, {
    entry: entryFor("READING", { current: 5, total: null }),
    query: "?view_adult=true",
    session: afterNotice(),
  });
  assert.deepEqual(page.tracked(), []);
  assert.equal(page.window.location.hash, "#trace-look", "the mark is back for tab reuse");
});

test("Continue redirected to the first chapter still counts as a look", () => {
  const page = chapterPage(1, {
    posted: 3,
    entry: entryFor("SAVED", { current: 0, total: 3 }),
    session: afterNotice(),
    redirected: true,
  });
  page.scrollTo(2_400);
  page.touchText();
  page.advance(5_000);
  assert.equal(page.ofType("TRACE_AUTO_TRACK").length, 0);
  assert.equal(page.ofType("TRACE_SET_READER_STATUS").length, 0);
});

test("the next chapter after the notice counts", () => {
  const page = chapterPage(6, { entry: entryFor("READING", { current: 5, total: null }), session: afterNotice() });
  assert.deepEqual(page.tracked(), [6]);
  assert.equal(page.window.sessionStorage.getItem("traceLookPage"), null);
});

test("another work, an anchor or an old notice counts", () => {
  const entry = entryFor("READING", { current: 5, total: null });
  assert.deepEqual(chapterPage(6, { entry, query: "?view_adult=true", session: afterNotice("99077999") }).tracked(), [6]);
  assert.deepEqual(chapterPage(6, { entry, query: "?view_adult=true#workskin", session: afterNotice() }).tracked(), [6]);
  const old = chapterPage(6, { entry, query: "?view_adult=true", session: afterNotice(WORK_ID, Date.now() - 11 * 60_000) });
  assert.deepEqual(old.tracked(), [6]);
  assert.equal(old.window.location.hash, "");
});

test("a page tells the background whether Trace opened it to look", () => {
  const look = chapterPage(6, { entry: entryFor("READING", { current: 5, total: null }), look: true });
  const reading = chapterPage(6, { entry: entryFor("READING", { current: 5, total: null }) });
  assert.deepEqual(plainJson(look.receive({ type: "TRACE_STORY_TAB_LOOK" })), { look: true });
  assert.deepEqual(plainJson(reading.receive({ type: "TRACE_STORY_TAB_LOOK" })), { look: false });
  assert.equal(look.receive({ type: "TRACE_STORY_TAB_LOOK" }, { id: "trace-test", tab: { id: 3 } }), undefined);
});

test("chapter 1's end on a page opened to look changes nothing", () => {
  const page = chapterPage(1, {
    posted: 3,
    entry: entryFor("SAVED", { current: 0, total: 3 }),
    look: true,
  });
  page.scrollTo(2_400);
  page.touchText();
  page.advance(5_000);
  assert.equal(page.ofType("TRACE_SET_READER_STATUS").length, 0);
  assert.equal(page.ofType("TRACE_AUTO_TRACK").length, 0);
});

test("a complete one-shot opened to look isn't finished at its end", () => {
  const finishReply = (payload) => ({
    ok: true,
    command: { kind: "acknowledged", state: payload.state, eventId: null, workKey: WORK_KEY,
      entry: entryFor("FINISHED", { current: 1, total: 1 }) },
  });
  const read = (look) => {
    const page = chapterPage(1, { posted: 1, complete: true, entry: entryFor("SAVED", { current: 0, total: 1 }), finishReply, look });
    page.scrollTo(2_400);
    page.touchText();
    page.advance(35_000);
    page.scrollTo(2_300);
    page.scrollTo(2_400);
    page.advance(5_000);
    return page.ofType("TRACE_FINISH_QUALIFICATION_SIGNAL").length;
  };
  assert.ok(read(false) > 0, "without the mark the end finishes it");
  assert.equal(read(true), 0);
});

function sheetPosition(page) {
  page.handle().click();
  return page.document.querySelector("[data-trace-story-sheet] [data-trace-story-position]");
}

test("the sheet says when a Saved story was opened, never Not started", () => {
  const yesterday = new Date();
  yesterday.setHours(12, 0, 0, 0);
  yesterday.setDate(yesterday.getDate() - 1);
  const page = chapterPage(1, {
    posted: 3,
    entry: entryFor("SAVED", { current: 0, total: 3 }, { lastReadAt: yesterday.toISOString() }),
    store: { prefAutoTrackEnabled: false },
  });
  const position = sheetPosition(page);
  assert.equal(position.querySelector(".chap").textContent, "Opened chapter 1 · yesterday");
  assert.doesNotMatch(position.textContent, /Not started/);
  assert.equal(position.querySelector("[data-trace-story-last-read]"), null, "the when is said once");
});

test("the sheet says when a story with no status yet was last opened on AO3", () => {
  const threeWeeksAgo = new Date();
  threeWeeksAgo.setHours(12, 0, 0, 0);
  threeWeeksAgo.setDate(threeWeeksAgo.getDate() - 21);
  for (const [extra, place] of [
    [{ lastReadAt: threeWeeksAgo.toISOString() }, "Last opened on AO3 3 weeks ago"],
    [{}, "Opened on AO3"],
  ]) {
    const page = chapterPage(1, {
      posted: 3,
      entry: entryFor("SAVED", { current: 0, total: 3 }, { statusMark: "unset", ...extra }),
      store: { prefAutoTrackEnabled: false },
    });
    assert.match(page.handle().textContent, /^No status yet$/);
    assert.equal(page.handle().getAttribute("aria-label"), "Trace: No status yet");
    const position = sheetPosition(page);
    assert.equal(position.querySelector(".chap").textContent, place);
    assert.doesNotMatch(position.textContent, /chapter 1|Not started/i);
    const choices = [...page.document.querySelectorAll("[data-trace-story-sheet] [data-trace-status-choices] [role='radio']")];
    assert.equal(choices.length, 6);
    assert.equal(choices.some((choice) => choice.getAttribute("aria-checked") === "true"), false);
    assert.deepEqual(choices.map((choice) => choice.tabIndex), [0, -1, -1, -1, -1, -1]);
    choices[1].click();
    const [sent] = page.ofType("TRACE_SET_READER_STATUS");
    assert.equal(sent.payload.status, "READING");
    assert.equal("progress" in sent.payload, false, "no chapter was given");
  }
});

test("the sheet shows Last read for a Saved story with a chapter", () => {
  const page = chapterPage(1, {
    posted: 12,
    entry: entryFor("SAVED", { current: 3, total: 12 }, { lastReadAt: new Date().toISOString() }),
    store: { prefAutoTrackEnabled: false },
  });
  const position = sheetPosition(page);
  assert.equal(position.querySelector(".chap").textContent, "Chapter 3 of 12");
  assert.equal(position.querySelector("[data-trace-story-last-read]").textContent, "Last read today");
});

test("the sheet keeps Not started for a story Trace never saw opened", () => {
  const page = chapterPage(1, {
    posted: 3,
    entry: entryFor("SAVED", { current: 0, total: 3 }),
    store: { prefAutoTrackEnabled: false },
  });
  assert.equal(sheetPosition(page).querySelector(".chap").textContent, "Not started");
});

test("the sheet claims no place when Trace doesn't know the chapter", () => {
  const at = (status, chapters, extra) => {
    const page = chapterPage(1, {
      posted: 3, entry: entryFor(status, chapters, extra), store: { prefAutoTrackEnabled: false },
    });
    assert.doesNotMatch(page.handle().textContent, /\d/, status);
    page.handle().click();
    const sheet = page.document.querySelector("[data-trace-story-sheet]");
    assert.doesNotMatch(sheet.textContent, /Not started|Chapter [01]\b|\d%/, status);
    return sheet.querySelector("[data-trace-story-position]");
  };
  for (const status of ["READING", "PAUSED", "DROPPED", "CAUGHT_UP", "FINISHED"]) {
    assert.equal(at(status, undefined, { catchupState: "UNKNOWN", newChapterCount: 0 }), null, status);
    assert.equal(at(status, { current: 0, total: 3 }), null, status);
    const read = at(status, undefined, { catchupState: "UNKNOWN", lastReadAt: new Date().toISOString() });
    assert.equal(read.textContent, "Last read today", status);
  }
});

async function listSheetFor(entry) {
  const dom = new JSDOM(
    `<!doctype html><html><body><ol><li class='work blurb group'><h4 class='heading'><a href='/works/${WORK_ID}'>The Lanterns</a></h4></li></ol></body></html>`,
    { url: "https://archiveofourown.org/works?tag_id=Lanterns", runScripts: "outside-only", contentType: "text/html" },
  );
  const { window } = dom;
  const cache = {
    entries: { [WORK_KEY]: entry },
    apiBase: "https://trace.test",
    accountId: "acct-test",
    contextVersion: 1,
  };
  const state = {
    authToken: "test-token",
    traceApiBase: "https://trace.test",
    traceAccountId: "acct-test",
    prefLibraryInlayEnabled: true,
    traceAuthState: { state: "connected" },
    libraryOverlayCache: cache,
  };
  const chrome = {
    storage: { local: { get(_keys, cb) { cb(Object.assign({}, state)); } }, onChanged: { addListener() {} } },
    runtime: {
      lastError: null,
      onMessage: { addListener() {} },
      sendMessage(_message, cb) { if (typeof cb === "function") cb({ ok: true }); },
    },
  };
  window.chrome = chrome;
  window.browser = chrome;
  window.TRACE_SESSION_MODE = "legacy";
  window.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {},
    addEventListener() {}, removeEventListener() {} });
  window.eval(KEYS_SRC);
  window.eval(OVERLAY_SRC);
  window.document.dispatchEvent(new window.Event("DOMContentLoaded", { bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 120));
  const lens = window.document.querySelector("[data-trace-library-lens]");
  assert.ok(lens, "the list shows Trace's lens");
  lens.click();
  return window.document.querySelector("[data-trace-action-surface]");
}

test("the list sheet says when a Saved story was opened", async () => {
  const surface = await listSheetFor(
    entryFor("SAVED", { current: 0, total: 3 }, { lastReadAt: new Date().toISOString() }),
  );
  const position = surface.querySelector("[data-trace-action-position]");
  assert.ok(position);
  assert.equal(position.querySelector(".chap").textContent, "Opened chapter 1 · today");
  assert.doesNotMatch(surface.textContent, /Not started|Chapter 0/);
});

test("the list sheet shows Last read under the chapter", async () => {
  const twoWeeks = new Date();
  twoWeeks.setHours(12, 0, 0, 0);
  twoWeeks.setDate(twoWeeks.getDate() - 15);
  const surface = await listSheetFor(
    entryFor("READING", { current: 4, total: 9 }, { lastReadAt: twoWeeks.toISOString() }),
  );
  const position = surface.querySelector("[data-trace-action-position]");
  assert.match(position.textContent, /Chapter\s*4\s*of\s*9/);
  assert.equal(position.querySelector("[data-trace-action-last-read]").textContent, "Last read 2 weeks ago");
});

test("the list sheet claims no place for a Saved story never opened", async () => {
  const surface = await listSheetFor(entryFor("SAVED", { current: 0, total: 3 }));
  assert.equal(surface.querySelector("[data-trace-action-position]"), null);
  assert.doesNotMatch(surface.textContent, /Chapter 0/);
});

test("the list sheet claims no place for a story at chapter 0", async () => {
  for (const status of ["READING", "PAUSED", "DROPPED"]) {
    const surface = await listSheetFor(entryFor(status, { current: 0, total: 3 }));
    assert.equal(surface.querySelector("[data-trace-action-position]"), null, status);
    assert.doesNotMatch(surface.textContent, /Chapter [01]\b/, status);
    const read = await listSheetFor(entryFor(status, undefined, { lastReadAt: new Date().toISOString() }));
    assert.equal(read.querySelector("[data-trace-action-position]")?.textContent, "Last read today", status);
  }
});

test("a new read on an Entire Work page counts its chapters again", () => {
  const page = openStory({
    url: `https://archiveofourown.org/works/${WORK_ID}?view_full_work=true`,
    html: ao3Html({ posted: 5, rendered: [1, 2, 3, 4, 5] }),
    entry: entryFor("FINISHED", { current: 5, total: 5 }),
    entryAfterPick: () => entryFor("READING", { current: 0, total: 5 }),
  });
  page.scrollIntoChapter(2);
  page.advance(10_000);
  assert.deepEqual(page.tracked(), [1]);
  page.scrollIntoChapter(5);
  page.handle().click();
  page.document.querySelector("[data-trace-status-choice='READING']").click();
  page.document.querySelector("[data-trace-status-answer='readAgain']").click();
  page.advance(60_000);
  assert.deepEqual(page.tracked(), [1], "the chapter it was picked in isn't read again");
  page.scrollTo(0);
  page.scrollIntoChapter(2);
  page.advance(10_000);
  page.scrollIntoChapter(3);
  page.advance(10_000);
  assert.deepEqual(page.tracked(), [1, 2, 3]);
});
