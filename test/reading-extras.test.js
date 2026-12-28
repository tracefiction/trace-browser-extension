const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { JSDOM } = require("jsdom");

const RESOURCES = path.join(__dirname, "..", "Shared (Extension)", "Resources");
const FIXTURES = path.join(__dirname, "fixtures");
const READING_SRC = fs.readFileSync(path.join(RESOURCES, "trace-reading.js"), "utf8");
const FINISH_SRC = fs.readFileSync(path.join(RESOURCES, "trace-finish-qualify.js"), "utf8");
const KEYS_SRC = fs.readFileSync(path.join(RESOURCES, "library-overlay-keys.js"), "utf8");
const OVERLAY_SRC = fs.readFileSync(path.join(RESOURCES, "library-overlay.js"), "utf8");

const DAY = 86_400_000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const fixture = (name) => fs.readFileSync(path.join(FIXTURES, name), "utf8");

function storageMock(initial = {}) {
  const state = Object.assign({}, initial);
  const writes = [];
  return {
    state,
    writes,
    local: {
      get(keys, cb) {
        const out = {};
        const list = keys == null ? Object.keys(state) : [].concat(keys);
        for (const key of list) if (key in state) out[key] = JSON.parse(JSON.stringify(state[key]));
        cb(out);
      },
      set(patch, cb) {
        writes.push(JSON.parse(JSON.stringify(patch)));
        Object.assign(state, JSON.parse(JSON.stringify(patch)));
        if (cb) cb();
      },
    },
  };
}

function rules() {
  const dom = new JSDOM("<!doctype html><body></body>", { url: "https://example.com/", runScripts: "outside-only" });
  dom.window.chrome = { storage: { local: storageMock().local }, runtime: { lastError: null, sendMessage() {} } };
  dom.window.eval(READING_SRC);
  return dom.window.TraceReading._rules;
}

// ---------------------------------------------------------------------------
// The place store
// ---------------------------------------------------------------------------

test("a place keeps only numbers: chapter, paragraph, fractions and time", () => {
  const r = rules();
  const place = r.cleanPlace({ ch: 17, cid: "991000117", p: 42, f: 0.4567, n: 90, cf: 0.46123, t: 1_700_000_000_000, text: "It was" });
  assert.deepEqual(JSON.parse(JSON.stringify(place)), { ch: 17, p: 42, f: 0.457, n: 90, cf: 0.461, t: 1_700_000_000_000, cid: "991000117" });
  assert.equal(r.cleanPlace({ ch: 0, p: 0, f: 0, n: 1, cf: 0, t: 1 }), null, "chapter numbers start at 1");
  assert.equal(r.cleanPlace({ ch: 2, p: 9, f: 0, n: 9, cf: 0, t: 1 }), null, "the paragraph is inside the chapter");
  assert.equal(r.cleanPlace({ ch: 2, p: 1, f: 0, n: 9, cf: 0 }), null, "a place has a time");
  assert.equal(r.cleanPlace({ ch: 2, p: 1, f: 0, n: 9, cf: 0, t: 5, cid: "../x" }).cid, undefined);
});

test("the place store keeps the newest stories and drops the oldest", () => {
  const r = rules();
  let places = {};
  for (let i = 1; i <= 5; i += 1) {
    places = r.rememberPlace(places, "ao3:" + i, { ch: 1, p: 0, f: 0, n: 3, cf: 0.1, t: i * 1000 }, 3);
  }
  assert.deepEqual(Object.keys(places).sort(), ["ao3:3", "ao3:4", "ao3:5"]);
  places = r.rememberPlace(places, "ao3:3", { ch: 2, p: 1, f: 0, n: 3, cf: 0.5, t: 9000 }, 3);
  places = r.rememberPlace(places, "ffn:6", { ch: 4, p: 1, f: 0, n: 3, cf: 0.5, t: 10_000 }, 3);
  assert.deepEqual(Object.keys(places).sort(), ["ao3:3", "ao3:5", "ffn:6"], "reading a story again keeps it");
  assert.equal(places["ao3:3"].ch, 2);
  assert.deepEqual(r.rememberPlace(places, "not-a-key", { ch: 1, p: 0, f: 0, n: 1, cf: 0, t: 1 }), places);
  assert.equal(r.PLACE_CAP, 300);
  const junk = r.rememberPlace({ "ao3:1": { ch: "x" }, "javascript:1": { ch: 1 } }, "ao3:2", { ch: 1, p: 0, f: 0, n: 1, cf: 0, t: 1 });
  assert.deepEqual(Object.keys(junk), ["ao3:2"], "anything stored that isn't a place is dropped");
});

test("a place goes back to its paragraph, or to the same share of a changed chapter", () => {
  const r = rules();
  const place = { ch: 17, p: 42, f: 0.25, n: 90, cf: 0.46, t: 1 };
  assert.deepEqual(JSON.parse(JSON.stringify(r.placeTarget(place, 90))), { exact: true, paragraph: 42, fraction: 0.25 });
  assert.deepEqual(JSON.parse(JSON.stringify(r.placeTarget(place, 93))), { exact: false, chapterFraction: 0.46 });
  const now = new Date(2026, 11, 11, 20, 0).getTime();
  const tuesday = new Date(2026, 11, 8, 22, 30).getTime();
  assert.equal(r.placeSummary(Object.assign({}, place, { t: tuesday }), now, true), "Ch 17 · 46% in · Tuesday");
  assert.equal(r.placeSummary(Object.assign({}, place, { t: tuesday }), now, false), "Ch 17 · about 46% in · Tuesday");
  assert.equal(r.dayLabel(now - 60_000, now), "Today");
  assert.equal(r.dayLabel(now - DAY, now), "Yesterday");
  assert.equal(r.dayLabel(new Date(2026, 10, 3).getTime(), now), "3 Nov");
  assert.equal(r.placeWorthOffering({ cf: 0.01 }), false, "the top of a chapter isn't worth a bar");
  assert.equal(r.placeWorthOffering({ cf: 0.99 }), false, "nor its end");
  assert.equal(r.placeWorthOffering({ cf: 0.46 }), true);
});

// ---------------------------------------------------------------------------
// Pace
// ---------------------------------------------------------------------------

test("pace says nothing until five chapters were read at a reading speed", () => {
  const r = rules();
  let pace = {};
  const minute = 60_000;
  pace = r.addPaceSample(pace, { w: 5000, ms: 20 * minute, t: 1 });
  pace = r.addPaceSample(pace, { w: 200, ms: 2 * minute, t: 2 }); // too short
  pace = r.addPaceSample(pace, { w: 9000, ms: 3 * minute, t: 3 }); // skimmed
  pace = r.addPaceSample(pace, { w: 1000, ms: 60 * minute, t: 4 }); // left open
  assert.equal(pace.samples.length, 1, "skims, tabs left open and short bits don't count");
  for (let i = 0; i < 3; i += 1) pace = r.addPaceSample(pace, { w: 5000, ms: 20 * minute, t: 10 + i });
  assert.equal(r.paceWordsPerMinute(pace), null, "four chapters isn't enough");
  pace = r.addPaceSample(pace, { w: 3000, ms: 10 * minute, t: 20 });
  assert.equal(Math.round(r.paceWordsPerMinute(pace)), Math.round(23000 / 90));
  for (let i = 0; i < 40; i += 1) pace = r.addPaceSample(pace, { w: 3000, ms: 10 * minute, t: 100 + i });
  assert.equal(pace.samples.length, 30, "keeps the latest 30");
  assert.equal(Math.round(r.paceWordsPerMinute(pace)), 300, "uses the latest chapters");
});

test("time left reads like a person would say it", () => {
  const r = rules();
  assert.equal(r.formatDuration(22), "20 min");
  assert.equal(r.formatDuration(131), "2 h 10 min");
  assert.equal(r.formatDuration(178), "3 h");
  assert.equal(r.formatDuration(725), "12 h");
  assert.equal(r.formatListEstimate(3), "≈ 5 min for you");
  assert.equal(r.formatListEstimate(42), "≈ 40 min for you");
  assert.equal(r.formatListEstimate(150), "≈ 2½ h for you");
  assert.equal(r.formatListEstimate(62), "≈ 1 h for you");
  assert.equal(r.formatListEstimate(540), "≈ 9 h for you");
  assert.equal(r.formatListEstimate(1500), "≈ 25 h for you");
  // 100,000 words, 20 chapters posted, 46% into chapter 17: 3.54 chapters left.
  assert.equal(r.storyWordsLeft(100_000, 20, 17, 0.46), 17_700);
  assert.equal(r.storyWordsLeft(100_000, 20, 21, 0), 0);
  assert.equal(r.storyWordsLeft(100_000, 0, 1, 0), null);
  assert.equal(r.timeLeftLine(39_000, 300, true), "About 2 h 10 min left at your pace");
  assert.equal(r.timeLeftLine(39_000, 300, false), "About 2 h 10 min to read at your pace");
  assert.equal(r.timeLeftLine(150, 300, true), null, "a page or so left isn't worth a line");
  assert.equal(r.parseCount("187,402"), 187402);
  assert.equal(r.parseCount("45k"), 45000);
  assert.equal(r.parseCount(" 74,310 "), 74310);
});

// ---------------------------------------------------------------------------
// Hide stories I've read: rules
// ---------------------------------------------------------------------------

test("only stories you've finished or dropped count as read", () => {
  const rows = [
    { id: 1, status: "FINISHED" },
    { id: 2, status: "DROPPED" },
    { id: 3, status: "FINISHED", newChapters: true },
    { id: 4, status: "DROPPED", newChapters: true },
    { id: 5, status: "READING" },
    { id: 6, status: "CAUGHT_UP" },
    { id: 7, status: "PAUSED" },
    { id: 8, status: "SAVED" },
    { id: 9, status: null },
    { id: 10, status: "FINISHED", hidden: true },
    { id: 11, status: "FINISHED", kept: true },
  ];
  assert.deepEqual([...rules().readRows(rows)].map((row) => row.id), [1, 2, 4]);
  assert.deepEqual([...rules().readRows(null)], []);
});

test("stories are hidden only on lists people look for stories in", () => {
  const r = rules();
  const on = (platform, address) => r.hidesReadHere(platform, new URL(address));
  for (const path of [
    "/works?tag_id=x", "/works/", "/works/search?work_search[query]=x", "/tags/Hurt*s*Comfort/works", "/tags/Hurt*s*Comfort",
    "/collections/yuletide2025/works", "/collections/yuletide2025", "/collections/yuletide2025/tags/Fluff/works",
    "/works?tag_id=x&user_id=",
  ]) assert.equal(on("ao3", "https://archiveofourown.org" + path), true, path);
  for (const path of [
    "/", "/users/someone", "/users/someone/works", "/users/someone/pseuds/x/works?fandom_id=1", "/users/someone/readings",
    "/users/someone/readings?show=to-read", "/users/someone/bookmarks", "/bookmarks", "/tags/x/bookmarks", "/series/12",
    "/works?user_id=someone&tag_id=x", "/works?pseud_id=someone", "/collections", "/collections/x/bookmarks", "/works/1/related_works",
  ]) assert.equal(on("ao3", "https://archiveofourown.org" + path), false, path);
  for (const path of [
    "/book/Pride-and-Prejudice/", "/anime/Naruto/?&srt=1", "/search/?keywords=x&type=story", "/Harry-Potter-and-Naruto-Crossovers/224/1402/",
    "/j/0/0/0/", "/community/Some-Community/123/",
  ]) assert.equal(on("ffn", "https://www.fanfiction.net" + path), true, path);
  for (const path of ["/", "/u/123/someone", "/favorites/story.php", "/alert/story.php", "/~someone"]) {
    assert.equal(on("ffn", "https://www.fanfiction.net" + path), false, path);
  }
  assert.equal(r.hidesReadHere("other", new URL("https://archiveofourown.org/works")), false);
});

test("the line says how many, why, and what the button does next", () => {
  const copy = (...args) => { const { text, action, label } = rules().hiddenLineCopy(...args); return `${text} · ${action} (${label})`; };
  assert.equal(copy(5, 0, false), "5 stories you’ve read are hidden · Show (Show stories you’ve read)");
  assert.equal(copy(1, 0, false), "1 story you’ve read is hidden · Show (Show stories you’ve read)");
  assert.equal(copy(5, 0, true), "Showing 5 stories you’ve read · Hide (Hide stories you’ve read)");
  assert.equal(copy(0, 3, false), "3 stories are hidden by your tags · Show (Show stories your tags hide)");
  assert.equal(copy(0, 1, false), "1 story is hidden by your tags · Show (Show stories your tags hide)");
  assert.equal(copy(0, 20, false, true), "All 20 stories here are hidden by your tags · Show (Show stories your tags hide)");
  assert.equal(copy(0, 3, true), "Showing 3 stories your tags hide · Hide (Hide stories your tags hide)");
  assert.equal(copy(2, 3, false), "5 stories are hidden: 2 you’ve read, 3 by your tags · Show (Show hidden stories)");
  assert.equal(copy(2, 3, true), "Showing 5 stories: 2 you’ve read, 3 your tags hide · Hide (Hide hidden stories)");
});

test("a tag hides that tag, however it's typed, and not longer ones", () => {
  const hidden = (tag, story, loose) => rules().hiddenFor([].concat(story), [{ tag, loose: loose === true }]).length > 0;
  assert.equal(hidden("major character death", "Major Character Death"), true);
  assert.equal(hidden("  Hurt/Comfort ", "Hurt/Comfort"), true);
  assert.equal(hidden("Eomer", "Éomer"), true);
  assert.equal(hidden("Lydia’s reputation", "Lydia's  reputation"), true);
  assert.equal(hidden("Character Death", ["Minor Character Death", "No Major Character Death"]), false);
  assert.equal(hidden("ABO", "Alpha/Beta/Omega Dynamics"), false);
  assert.equal(hidden("Choose Not To Use Archive Warnings", "Creator Chose Not To Use Archive Warnings"), true, "AO3 has two names for it");
  assert.equal(hidden("", "Fluff"), false);
  assert.equal(rules().hiddenFor(null, null).length, 0);
});

test("loosened, a tag hides longer ones with its words in them", () => {
  const reasons = (tag, story) => JSON.parse(JSON.stringify(rules().hiddenFor([].concat(story), [{ tag, loose: true }])));
  assert.deepEqual(reasons("death", ["Fluff", "Minor Character Death"]), [{ tag: "death", found: "Minor Character Death", exact: false }]);
  assert.deepEqual(reasons("death", ["Minor Character Death", "Death"]), [{ tag: "death", found: "Death", exact: true }], "the tag itself is the better reason");
  assert.deepEqual(reasons("death", "Deathly Hallows"), []);
  assert.deepEqual(reasons("a/b", "A/B/O"), [{ tag: "a/b", found: "A/B/O", exact: false }]);
  assert.deepEqual(reasons("転生", "異世界転生もの"), [{ tag: "転生", found: "異世界転生もの", exact: false }], "no spaces to go by");
});

test("the page's own tag is read from its address", () => {
  const on = (path) => rules().tagOfPage(new URL("https://archiveofourown.org" + path));
  assert.equal(on("/tags/Hurt*s*Comfort/works"), "Hurt/Comfort");
  assert.equal(on("/tags/Time%20Travel"), "Time Travel");
  assert.equal(on("/collections/yuletide2025/tags/Fluff/works"), "Fluff");
  assert.equal(on("/works?commit=Sort&tag_id=Dungeons+*a*+Dragons"), "Dungeons & Dragons");
  assert.equal(on("/works?tag_id=J*d*+K*d*+Rowling"), "J. K. Rowling");
  assert.equal(on("/works/search?work_search[query]=x"), "");
  assert.equal(on("/tags/%E0%A4%A/works"), "", "an address that can't be read");
});

test("on a tag's own page that tag hides nothing, and the others still do", () => {
  const page = (tag, ...hidden) => JSON.parse(JSON.stringify(rules().hiddenOnPage(hidden, tag)));
  const copy = (tag, ...hidden) => rules().ownPageCopy(rules().hiddenOnPage(hidden, tag).own);
  assert.deepEqual(page("Fluff", { tag: "Angst" }), { hidden: [{ tag: "Angst" }], ignore: "fluff", own: null });
  assert.deepEqual(page("", { tag: "Angst" }), { hidden: [{ tag: "Angst" }], ignore: "", own: null });
  assert.deepEqual(page("Fluff", { tag: "fluff", loose: true }, { tag: "Angst" }).hidden, [{ tag: "Angst" }]);
  assert.equal(copy("Hurt/Comfort", { tag: "Hurt/Comfort" }), "You hide Hurt/Comfort, but not on its own page.");
  assert.deepEqual(page("Minor Character Death", { tag: "death", loose: true }).hidden, [{ tag: "death", loose: true }], "it still finds other deaths");
  assert.equal(copy("Minor Character Death", { tag: "death", loose: true }), "You hide “death”, but not Minor Character Death on its own page.");
});

test("a stored list that isn't one is dropped", () => {
  const clean = (raw) => JSON.parse(JSON.stringify(rules().cleanHiddenTags(raw)));
  assert.deepEqual(clean(undefined), { on: false, tags: [] });
  assert.deepEqual(clean({ on: "yes", tags: "Fluff" }), { on: false, tags: [] });
  assert.deepEqual(clean({ on: true, tags: [{ tag: "Fluff" }, { tag: "fluff" }, { tag: " " }, null, { tag: 5 }, { tag: "constructor", loose: 1 }] }),
    { on: true, tags: [{ tag: "Fluff", loose: false }, { tag: "constructor", loose: false }] });
  assert.equal(clean({ on: true, tags: Array.from({ length: 2100 }, (_, i) => ({ tag: "t" + i })) }).tags.length, 2000);
});

// ---------------------------------------------------------------------------
// The story page: where you stopped
// ---------------------------------------------------------------------------

function fakeLayout(window, body, { paragraphHeight = 100, top = 600, viewport = 800 } = {}) {
  let y = 0;
  const paragraphs = Array.from(body.querySelectorAll("p"));
  Object.defineProperty(window, "scrollY", { get: () => y, configurable: true });
  Object.defineProperty(window, "pageYOffset", { get: () => y, configurable: true });
  Object.defineProperty(window, "innerHeight", { value: viewport, configurable: true });
  const rect = (from, to) => ({ top: from - y, bottom: to - y, left: 0, right: 390, height: to - from, width: 390 });
  paragraphs.forEach((p, i) => {
    p.getBoundingClientRect = () => rect(top + i * paragraphHeight, top + (i + 1) * paragraphHeight);
  });
  body.getBoundingClientRect = () => rect(top, top + paragraphs.length * paragraphHeight);
  const scrolls = [];
  window.scrollTo = (x, nextY) => {
    y = typeof x === "object" ? x.top : nextY;
    scrolls.push(y);
    window.dispatchEvent(new window.Event("scroll"));
  };
  return {
    paragraphs,
    scrolls,
    readerScrollsTo(nextY) {
      y = nextY;
      window.document.dispatchEvent(new window.Event("touchstart"));
      window.dispatchEvent(new window.Event("scroll"));
    },
  };
}

async function openChapter({ url, places = {}, extra = {}, prepare } = {}) {
  const dom = new JSDOM(fixture("ao3_story.html"), {
    url: url || "https://archiveofourown.org/works/99100022/chapters/991000101",
    runScripts: "outside-only",
    pretendToBeVisual: true,
  });
  const { window } = dom;
  const storage = storageMock(Object.assign({ traceReadingPlacesV1: places }, extra));
  window.chrome = { storage: { local: storage.local }, runtime: { lastError: null, sendMessage() {} } };
  const body = window.document.querySelector("#chapters .userstuff[role='article']");
  const layout = fakeLayout(window, body);
  if (prepare) prepare(window);
  window.eval(READING_SRC);
  await sleep(900);
  return { dom, window, document: window.document, storage, layout, body };
}

const WORK = "ao3:99100022";

test("a chapter opened at the top offers where you stopped, and Jump goes there", async () => {
  const t = Date.now() - 60_000;
  const page = await openChapter({ places: { [WORK]: { ch: 1, cid: "991000101", p: 20, f: 0.5, n: 34, cf: 0.46, t } } });
  try {
    const bar = page.document.querySelector("[data-trace-place-bar]");
    assert.ok(bar, "the bar is offered");
    assert.equal(bar.getAttribute("data-trace-place-bar"), "place");
    assert.equal(bar.querySelector("[data-trace-place-title]").textContent, "Where you stopped");
    assert.equal(bar.querySelector("[data-trace-place-detail]").textContent, "Ch 1 · 46% in · Today");
    assert.match(bar.getAttribute("style"), /position:\s*fixed/);
    // The × is a 44 × 44 target, pulled into the gap and padding so it sits where the 40 pt one did.
    const close = bar.querySelector("[data-trace-place-close]");
    assert.equal(close.style.width, "44px");
    assert.equal(close.style.height, "44px");
    assert.equal(close.style.marginLeft, "-2px");
    assert.equal(close.style.marginRight, "-2px");
    const jump = bar.querySelector("[data-trace-place-action]");
    assert.equal(jump.textContent, "Jump");
    jump.click();
    // Paragraph 20 starts at 600 + 2000; half way in, under the reading line a fifth down the screen.
    assert.deepEqual(page.layout.scrolls, [600 + 2000 + 50 - 160]);
    assert.equal(page.document.querySelector("[data-trace-place-bar]"), null, "the bar goes once used");
  } finally {
    page.window.close();
  }
});

test("a changed chapter falls back to the same share of it and says about", async () => {
  const page = await openChapter({ places: { [WORK]: { ch: 1, p: 20, f: 0.5, n: 30, cf: 0.5, t: Date.now() } } });
  try {
    const bar = page.document.querySelector("[data-trace-place-bar]");
    assert.equal(bar.querySelector("[data-trace-place-detail]").textContent, "Ch 1 · about 50% in · Today");
    bar.querySelector("[data-trace-place-action]").click();
    assert.deepEqual(page.layout.scrolls, [600 + 1700 - 160], "half of the 3,400 px chapter");
  } finally {
    page.window.close();
  }
});

test("scrolling yourself puts the bar away", async () => {
  const page = await openChapter({ places: { [WORK]: { ch: 1, p: 20, f: 0.5, n: 34, cf: 0.46, t: Date.now() } } });
  try {
    assert.ok(page.document.querySelector("[data-trace-place-bar]"));
    page.layout.readerScrollsTo(60);
    assert.ok(page.document.querySelector("[data-trace-place-bar]"), "a nudge keeps it");
    page.layout.readerScrollsTo(400);
    assert.equal(page.document.querySelector("[data-trace-place-bar]"), null);
  } finally {
    page.window.close();
  }
});

test("opened from the Trace app, the chapter goes straight to your place", async () => {
  const page = await openChapter({
    url: "https://archiveofourown.org/works/99100022/chapters/991000101#trace-open",
    places: { [WORK]: { ch: 1, p: 10, f: 0, n: 34, cf: 0.3, t: Date.now() } },
  });
  try {
    assert.equal(page.document.querySelector("[data-trace-place-bar]"), null, "no question to answer");
    assert.deepEqual(page.layout.scrolls, [600 + 1000 - 160]);
  } finally {
    page.window.close();
  }
});

test("an earlier chapter of a story you're reading offers your chapter", async () => {
  const page = await openChapter();
  try {
    assert.equal(page.document.querySelector("[data-trace-place-bar]"), null, "waits for the Library");
    page.window.TraceReading.storyView({ workKey: WORK, status: "READING", chapters: { current: 5, total: null } });
    const bar = page.document.querySelector("[data-trace-place-bar]");
    assert.ok(bar);
    assert.equal(bar.getAttribute("data-trace-place-bar"), "continue");
    assert.equal(bar.querySelector("[data-trace-place-title]").textContent, "You’re on Chapter 5");
    const action = bar.querySelector("[data-trace-place-action]");
    assert.equal(action.textContent, "Continue");
    assert.equal(action.getAttribute("href"), "/works/99100022/chapters/991000105#trace-place", "chapter 5 from AO3's chapter menu");
  } finally {
    page.window.close();
  }
});

test("a finished story, or one on this chapter, gets no Continue", async () => {
  for (const view of [
    { status: "FINISHED", chapters: { current: 5, total: 22 } },
    { status: "READING", chapters: { current: 1, total: 22 } },
  ]) {
    const page = await openChapter();
    try {
      page.window.TraceReading.storyView(Object.assign({ workKey: WORK }, view));
      assert.equal(page.document.querySelector("[data-trace-place-bar]"), null, view.status);
    } finally {
      page.window.close();
    }
  }
});

test("reading the chapter keeps your place on this device, and no text", async () => {
  const page = await openChapter();
  try {
    page.layout.readerScrollsTo(600 + 1250 - 160); // the reading line half way into paragraph 12
    page.window.dispatchEvent(new page.window.Event("pagehide"));
    await sleep(20);
    const saved = page.storage.state.traceReadingPlacesV1[WORK];
    assert.equal(saved.ch, 1);
    assert.equal(saved.cid, "991000101");
    assert.equal(saved.p, 12);
    assert.equal(saved.f, 0.5);
    assert.equal(saved.n, 34);
    assert.equal(saved.cf, Math.round((1250 / 3400) * 1000) / 1000);
    assert.deepEqual(Object.keys(saved).sort(), ["cf", "ch", "cid", "f", "n", "p", "t"]);
    const everything = JSON.stringify(page.storage.writes);
    assert.doesNotMatch(everything, /truth universally/, "no story text is stored");
  } finally {
    page.window.close();
  }
});

test("in Private Browsing, reading keeps no place on this device", async () => {
  const page = await openChapter({
    prepare(window) {
      window.chrome.extension = { inIncognitoContext: true };
    },
  });
  try {
    page.layout.readerScrollsTo(600 + 1250 - 160);
    page.window.dispatchEvent(new page.window.Event("pagehide"));
    await sleep(20);
    assert.equal(page.storage.state.traceReadingPlacesV1[WORK], undefined);
  } finally {
    page.window.close();
  }
});

test("AO3's adult-content Continue after a look keeps no place either", async () => {
  const page = await openChapter({
    url: "https://archiveofourown.org/works/99100022/chapters/991000101?view_adult=true",
    prepare(window) {
      window.sessionStorage.setItem("traceLookPage", JSON.stringify({ work: "99100022", at: Date.now() }));
    },
  });
  try {
    page.layout.readerScrollsTo(600 + 1250 - 160);
    page.window.dispatchEvent(new page.window.Event("pagehide"));
    await sleep(20);
    assert.equal(page.storage.state.traceReadingPlacesV1[WORK], undefined);
  } finally {
    page.window.close();
  }
});

test("Continue redirected to the first chapter keeps no place either", async () => {
  const page = await openChapter({
    prepare(window) {
      window.sessionStorage.setItem("traceLookPage", JSON.stringify({ work: "99100022", at: Date.now() }));
      window.performance.getEntriesByType = (type) => (type === "navigation" ? [{ redirectCount: 1 }] : []);
    },
  });
  try {
    page.layout.readerScrollsTo(600 + 1250 - 160);
    page.window.dispatchEvent(new page.window.Event("pagehide"));
    await sleep(20);
    assert.equal(page.storage.state.traceReadingPlacesV1[WORK], undefined);
  } finally {
    page.window.close();
  }
});

for (const [name, url, work, at] of [
  ["the chapter after AO3's notice", "", "99100022", 0],
  ["Continue to another work", "?view_adult=true", "99100099", 0],
  ["an anchor after Continue", "?view_adult=true#workskin", "99100022", 0],
  ["a notice from long ago", "?view_adult=true", "99100022", 11 * 60_000],
]) {
  test(`${name} keeps your place as usual`, async () => {
    const page = await openChapter({
      url: `https://archiveofourown.org/works/99100022/chapters/991000101${url}`,
      prepare(window) {
        window.sessionStorage.setItem("traceLookPage", JSON.stringify({ work, at: Date.now() - at }));
      },
    });
    try {
      page.layout.readerScrollsTo(600 + 1250 - 160);
      page.window.dispatchEvent(new page.window.Event("pagehide"));
      await sleep(20);
      assert.equal(page.storage.state.traceReadingPlacesV1[WORK].p, 12);
    } finally {
      page.window.close();
    }
  });
}

test("a chapter Trace opened to look keeps no place on this device", async () => {
  const page = await openChapter({ url: "https://archiveofourown.org/works/99100022/chapters/991000101#trace-look" });
  try {
    page.layout.readerScrollsTo(600 + 1250 - 160);
    page.window.dispatchEvent(new page.window.Event("pagehide"));
    await sleep(20);
    assert.equal(page.storage.state.traceReadingPlacesV1[WORK], undefined);
  } finally {
    page.window.close();
  }
});

test("a page that opens at the top and isn't scrolled doesn't overwrite your place", async () => {
  const place = { ch: 1, p: 20, f: 0.5, n: 34, cf: 0.46, t: Date.now() - DAY };
  const page = await openChapter({ places: { [WORK]: place } });
  try {
    page.window.dispatchEvent(new page.window.Event("pagehide"));
    await sleep(20);
    assert.equal(page.storage.writes.length, 0);
  } finally {
    page.window.close();
  }
});

test("scrolling the bar away above the chapter text keeps your place", async () => {
  const place = { ch: 1, p: 20, f: 0.5, n: 34, cf: 0.46, t: Date.now() - DAY };
  const page = await openChapter({ places: { [WORK]: place } });
  try {
    assert.ok(page.document.querySelector("[data-trace-place-bar]"));
    page.layout.readerScrollsTo(400); // past the bar, the reading line still above the text
    assert.equal(page.document.querySelector("[data-trace-place-bar]"), null);
    page.window.dispatchEvent(new page.window.Event("pagehide"));
    await sleep(20);
    assert.equal(page.storage.writes.length, 0);
    assert.deepEqual(JSON.parse(JSON.stringify(page.storage.state.traceReadingPlacesV1[WORK])), place);
  } finally {
    page.window.close();
  }
});

test("the story sheet adds how far into the chapter, and time left once calibrated", async () => {
  const samples = Array.from({ length: 5 }, (_, i) => ({ w: 3000, ms: 600_000, t: 1 + i }));
  const page = await openChapter({
    places: { [WORK]: { ch: 1, p: 20, f: 0.5, n: 34, cf: 0.46, t: Date.now() } },
    extra: { traceReadingPaceV1: { samples } },
  });
  try {
    const position = page.document.createElement("section");
    position.innerHTML = '<div class="top"><span class="chap"><span class="big">Chapter 1</span> <span class="sm">of 22</span></span></div>';
    page.document.body.appendChild(position);
    page.window.TraceReading.storyView({ workKey: WORK, status: "READING", chapters: { current: 1, total: null } });
    page.window.TraceReading.decorateSheetPosition(position, WORK);
    assert.equal(position.querySelector(".sm").textContent, "of 22 · 46% in");
    // 74,310 words over 22 chapters; 21.54 chapters left at 300 words a minute.
    const left = position.querySelector("[data-trace-pace-left]");
    assert.ok(left);
    assert.equal(left.textContent, "About 4 h left at your pace");
    page.window.TraceReading.decorateSheetPosition(position, WORK);
    assert.equal(position.querySelectorAll("[data-trace-pace-left]").length, 1, "a re-render doesn't repeat it");
  } finally {
    page.window.close();
  }
});

test("before five chapters the sheet says nothing about pace", async () => {
  const page = await openChapter({ extra: { traceReadingPaceV1: { samples: [{ w: 3000, ms: 600_000, t: 1 }] } } });
  try {
    const position = page.document.createElement("section");
    position.innerHTML = '<span class="big">Chapter 1</span> <span class="sm">of 22</span>';
    page.document.body.appendChild(position);
    page.window.TraceReading.decorateSheetPosition(position, WORK);
    assert.equal(position.querySelector("[data-trace-pace-left]"), null);
  } finally {
    page.window.close();
  }
});

// ---------------------------------------------------------------------------
// Lists: hide stories you've read (with the real list overlay)
// ---------------------------------------------------------------------------

async function openListing({ html, url, entries, extra = {} }) {
  const dom = new JSDOM(html, { url, runScripts: "outside-only", contentType: "text/html" });
  const { window } = dom;
  const storage = storageMock(Object.assign({
    authToken: "test-token",
    traceApiBase: "https://trace.test",
    traceAccountId: "acct-test",
    prefLibraryInlayEnabled: true,
    traceAuthState: { state: "connected" },
    libraryOverlayCache: { entries, apiBase: "https://trace.test", accountId: "acct-test", contextVersion: 1 },
  }, extra));
  const sent = [];
  const changed = [];
  const chrome = {
    storage: { local: storage.local, onChanged: { addListener(listener) { changed.push(listener); } } },
    runtime: {
      lastError: null,
      onMessage: { addListener() {} },
      sendMessage(message, cb) {
        sent.push(message);
        if (typeof cb === "function") cb({ ok: true });
      },
    },
  };
  window.chrome = chrome;
  window.browser = chrome;
  window.TRACE_SESSION_MODE = "legacy";
  window.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} });
  window.eval(READING_SRC);
  window.eval(KEYS_SRC);
  window.eval(OVERLAY_SRC);
  window.document.dispatchEvent(new window.Event("DOMContentLoaded", { bubbles: true }));
  await sleep(150);
  const change = (changes) => changed.forEach((listener) => listener(changes, "local"));
  return { window, document: window.document, storage, sent, change };
}

const entry = (status, extra = {}) => Object.assign({
  status, readerStatus: status, canonicalReaderStatus: status, entryId: "00000000-0000-4000-8000-" + Math.random().toString(16).slice(2, 14).padEnd(12, "0"),
}, extra);

const AO3_ENTRIES = {
  "ao3:99100013": entry("FINISHED", { rating: 5 }),
  "ao3:99100010": entry("FINISHED", { rating: 4 }),
  "ao3:99100006": entry("READING", { chapters: { current: 12, total: 30 } }),
  "ao3:99100022": entry("DROPPED", { chapters: { current: 3, total: 22 } }),
  "ao3:99100012": entry("PAUSED"),
};

const AO3_LIST = "https://archiveofourown.org/works?tag_id=x";
const AO3_READ = ["work_99100010", "work_99100013", "work_99100022"];
const HIDE_READ = { prefHideReadEnabled: true };
const hiddenRows = (page) => Array.from(page.document.querySelectorAll("[data-trace-read-hidden]")).map((row) => row.id).sort();
const readLine = (page) => page.document.querySelector("[data-trace-read-line]");
const ao3Page = (options = {}) => openListing(Object.assign({ html: fixture("ao3_listing.html"), url: AO3_LIST, entries: AO3_ENTRIES }, options));

test("off, a list has nothing hidden and nothing about it on the page", async () => {
  const page = await ao3Page();
  try {
    assert.deepEqual(hiddenRows(page), []);
    assert.equal(readLine(page), null);
    assert.doesNotMatch(page.document.body.textContent, /Fold what I’ve read|you’ve read/);
  } finally {
    page.window.close();
  }
});

test("on, finished and dropped stories go, with one line under AO3's count", async () => {
  const page = await ao3Page({ extra: HIDE_READ });
  try {
    assert.deepEqual(hiddenRows(page), AO3_READ);
    const display = (id) => page.window.getComputedStyle(page.document.getElementById(id)).display;
    assert.equal(display("work_99100013"), "none");
    assert.notEqual(display("work_99100006"), "none", "Reading stays");
    assert.notEqual(display("work_99100012"), "none", "Paused stays");
    assert.ok(page.document.querySelector("#work_99100001 [data-trace-library-overlay-wrap]"), "new stories keep their controls");

    const line = readLine(page);
    assert.equal(line.textContent, "3 stories you’ve read are hidden · Show");
    assert.match(line.previousElementSibling.textContent, /1 - 20 of 4,812 Works in/);
    assert.equal(page.document.querySelectorAll("[data-trace-read-line]").length, 1);
    assert.equal(page.document.querySelector("[role='switch']"), null);

    const button = line.querySelector("button");
    assert.equal(button.getAttribute("aria-label"), "Show stories you’ve read");
    button.focus();
    button.click();
    assert.deepEqual(hiddenRows(page), []);
    assert.notEqual(display("work_99100013"), "none");
    assert.equal(readLine(page), line, "the line is changed, not replaced");
    assert.equal(page.document.activeElement, button);
    assert.equal(line.textContent, "Showing 3 stories you’ve read · Hide");
    assert.equal(button.getAttribute("aria-label"), "Hide stories you’ve read");
    button.click();
    assert.deepEqual(hiddenRows(page), AO3_READ);

    assert.deepEqual(page.storage.writes, [], "Show changes this page, not the setting");
    assert.equal(page.sent.filter((m) => /HIDDEN|PREFERENCE/.test(m.type)).length, 0, "nothing is sent");
  } finally {
    page.window.close();
  }
});

test("folding on becomes this setting on, until the reader changes it", async () => {
  const folded = { on: true, answered: true, everOn: true };
  const cases = [
    [{ traceListFoldV1: folded }, AO3_READ],
    [{ traceListFoldV1: { on: false, answered: true, everOn: true } }, []],
    [{ traceListFoldV1: folded, prefHideReadEnabled: false }, []],
    [{ traceListFoldV1: { on: false }, prefHideReadEnabled: true }, AO3_READ],
  ];
  for (const [extra, expected] of cases) {
    const page = await ao3Page({ extra });
    try {
      assert.deepEqual(hiddenRows(page), expected, JSON.stringify(extra));
      assert.equal(page.document.querySelector("[data-trace-fold-line], [data-trace-fold-row]"), null);
    } finally {
      page.window.close();
    }
  }
});

test("a finished story with new chapters stays, whether Trace or the page knows about them", async () => {
  const entries = Object.assign({}, AO3_ENTRIES, {
    "ao3:99100013": entry("FINISHED", { catchupState: "BEHIND", newChapterCount: 2 }),
    "ao3:99100010": entry("FINISHED", { chapters: { current: 1, total: 1 } }),
  });
  const dom = new JSDOM(fixture("ao3_listing.html"));
  dom.window.document.querySelector("#work_99100010 dl.stats dd.chapters").textContent = "4/?";
  const page = await ao3Page({ html: dom.serialize(), entries, extra: HIDE_READ });
  try {
    assert.deepEqual(hiddenRows(page), ["work_99100022"]);
    assert.equal(readLine(page).textContent, "1 story you’ve read is hidden · Show");
  } finally {
    page.window.close();
  }
});

test("a finished AO3 story stays when the page has chapters past the reader's last one", async () => {
  // The row says 41/90. Trace's total is the 90 planned.
  const finishedAt = (current, more) => ({ "ao3:99100013": entry("FINISHED", Object.assign({ chapters: { current, total: 90 } }, more)) });
  for (const [entries, expected] of [
    [finishedAt(38, { catchupState: "UP" }), []],
    [finishedAt(41, { catchupState: "UP" }), ["work_99100013"]],
    [finishedAt(38), ["work_99100013"]], // Trace doesn't know how many were posted
  ]) {
    const page = await ao3Page({ entries, extra: HIDE_READ });
    try {
      assert.deepEqual(hiddenRows(page), expected, JSON.stringify(entries));
    } finally {
      page.window.close();
    }
  }
});

test("FanFiction.net rows are checked for new chapters too, on a computer and a phone", async () => {
  for (const [name, url, id, chapters] of [
    ["ffn_listing.html", "https://www.fanfiction.net/book/Pride-and-Prejudice/", null, 41],
    ["ffn_listing_mobile.html", "https://m.fanfiction.net/book/Sherlock-Holmes/", "99200006", 31],
  ]) {
    const html = fixture(name);
    const key = "ffn:" + (id || html.match(/\/s\/(\d+)\//)[1]);
    for (const [read, hidden] of [[chapters, 1], [chapters - 1, 0]]) {
      const entries = { [key]: entry("FINISHED", { chapters: { current: read, total: read }, catchupState: "UP", newChapterCount: 0 }) };
      const page = await openListing({ html, url, entries, extra: HIDE_READ });
      try {
        assert.equal(page.document.querySelectorAll("[data-trace-read-hidden]").length, hidden, name + " read to " + read);
      } finally {
        page.window.close();
      }
    }
  }
});

test("a story hidden with Hide keeps its own line and isn't counted", async () => {
  const entries = Object.assign({}, AO3_ENTRIES, { "ao3:99100016": Object.assign(entry("FINISHED"), { browsePreference: { hidden: true } }) });
  const page = await ao3Page({ entries, extra: HIDE_READ });
  try {
    assert.ok(page.document.querySelector("#work_99100016 [data-trace-hidden-placeholder]"));
    assert.deepEqual(hiddenRows(page), AO3_READ);
    assert.match(readLine(page).textContent, /^3 stories/);
  } finally {
    page.window.close();
  }
});

test("when everything on the page is read, the line is still there to say so", async () => {
  const ids = Array.from(fixture("ao3_listing.html").matchAll(/<li id="work_(\d+)"/g)).map((m) => m[1]);
  const page = await ao3Page({ entries: Object.fromEntries(ids.map((id) => ["ao3:" + id, entry("FINISHED")])), extra: HIDE_READ });
  try {
    assert.equal(hiddenRows(page).length, ids.length);
    assert.equal(readLine(page).textContent, ids.length + " stories you’ve read are hidden · Show");
    assert.equal(readLine(page).closest("[data-trace-read-hidden]"), null);
  } finally {
    page.window.close();
  }
});

test("someone's own page, AO3 History and a series show every story", async () => {
  for (const path of ["/users/someone/works", "/users/someone/readings", "/series/12", "/works?user_id=someone"]) {
    const page = await ao3Page({ url: "https://archiveofourown.org" + path, extra: HIDE_READ });
    try {
      assert.deepEqual(hiddenRows(page), [], path);
      assert.equal(readLine(page), null, path);
      assert.ok(page.document.querySelector("#work_99100013 [data-trace-library-overlay-wrap]"), path + " keeps its badges");
    } finally {
      page.window.close();
    }
  }
});

test("it works with Trace's badges turned off", async () => {
  const entries = Object.assign({}, AO3_ENTRIES, { "ao3:99100016": Object.assign(entry("FINISHED"), { browsePreference: { hidden: true } }) });
  const page = await ao3Page({ entries, extra: Object.assign({ prefLibraryInlayEnabled: false }, HIDE_READ) });
  try {
    assert.equal(page.document.querySelector("[data-trace-library-overlay-wrap]"), null, "no badges");
    assert.deepEqual(hiddenRows(page), ["work_99100010", "work_99100013", "work_99100016", "work_99100022"]);
    assert.equal(readLine(page).textContent, "4 stories you’ve read are hidden · Show");
  } finally {
    page.window.close();
  }
});

test("changing the setting changes an open page, and a story finished there stays put", async () => {
  const page = await ao3Page();
  const set = async (values) => {
    Object.assign(page.storage.state, values);
    page.change(Object.fromEntries(Object.entries(values).map(([key, newValue]) => [key, { newValue }])));
    await sleep(100);
  };
  const cacheWith = (entries) => ({ libraryOverlayCache: Object.assign({}, page.storage.state.libraryOverlayCache, { entries }) });
  try {
    await set({ prefHideReadEnabled: true });
    assert.deepEqual(hiddenRows(page), AO3_READ);
    await set(cacheWith(Object.assign({}, AO3_ENTRIES, { "ao3:99100006": entry("FINISHED") })));
    assert.deepEqual(hiddenRows(page), AO3_READ, "the story the reader just finished here doesn't vanish");
    readLine(page).querySelector("button").click();
    await set({ prefHideReadEnabled: false });
    assert.equal(readLine(page), null);
    await set({ prefHideReadEnabled: true });
    assert.deepEqual(hiddenRows(page), AO3_READ, "Show doesn't outlast the setting");
    await set({ traceAuthState: { state: "signed_out" }, authToken: null, libraryOverlayCache: null });
    assert.deepEqual(hiddenRows(page), [], "signed out, every story is back");
    assert.equal(readLine(page), null);
  } finally {
    page.window.close();
  }
});

const hideTags = (...tags) => ({ traceHiddenTagsV1: { on: true, tags: tags.map((tag) => (typeof tag === "string" ? { tag } : tag)) } });
const reasonOn = (page, id) => page.document.querySelector(`#${id} [data-trace-tag-reason]`)?.textContent ?? null;
const rowsWith = (page, tag) => Array.from(page.document.querySelectorAll("li.work.blurb"))
  .filter((row) => Array.from(row.querySelectorAll("a.tag")).some((link) => link.textContent === tag)).map((row) => row.id).sort();

test("stories with a hidden tag go, signed out and before Trace answers, and Show says why", async () => {
  const page = await ao3Page({ entries: {}, extra: Object.assign({ authToken: null, traceAuthState: { state: "signed_out" } }, hideTags("time travel")) });
  try {
    const tagged = rowsWith(page, "Time Travel");
    assert.ok(tagged.includes("work_99100013"));
    assert.deepEqual(hiddenRows(page), tagged);
    assert.equal(page.window.getComputedStyle(page.document.getElementById("work_99100013")).display, "none");
    const line = readLine(page);
    assert.match(line.textContent, new RegExp(`^${tagged.length} stor(y is|ies are) hidden by your tags · Show$`));
    assert.match(line.previousElementSibling.textContent, /Works in/);
    assert.equal(page.document.querySelector("[data-trace-tag-reason]"), null);
    line.querySelector("button").click();
    assert.deepEqual(hiddenRows(page), []);
    assert.equal(reasonOn(page, "work_99100013"), "Hidden for Time Travel · Stop hiding this tag");
    line.querySelector("button").click();
    assert.deepEqual(hiddenRows(page), tagged);
    assert.equal(page.document.querySelector("[data-trace-tag-reason]"), null);
    assert.deepEqual(page.storage.writes, []);
    assert.equal(page.sent.filter((message) => /time travel/i.test(JSON.stringify(message))).length, 0, "the list isn't sent");
  } finally {
    page.window.close();
  }
});

test("a tag can be let go from the story it hid, and the others stay", async () => {
  const page = await ao3Page({ extra: hideTags("Time Travel", { tag: "comfort", loose: true }) });
  try {
    readLine(page).querySelector("button").click();
    assert.equal(reasonOn(page, "work_99100013"),
      "Hidden for Time Travel · Stop hiding this tagHidden for Hurt/Comfort, from your “comfort” · Stop hiding this tag");
    const button = page.document.querySelector("#work_99100013 [data-trace-tag-reason] button");
    assert.equal(button.getAttribute("aria-label"), "Stop hiding Time Travel");
    button.click();
    await sleep(50);
    assert.deepEqual(page.storage.state.traceHiddenTagsV1, { on: true, tags: [{ tag: "comfort", loose: true }] });
    assert.equal(reasonOn(page, "work_99100013"), "Hidden for Hurt/Comfort, from your “comfort” · Stop hiding this tag");
    page.document.querySelector("#work_99100013 [data-trace-tag-reason] button").click();
    await sleep(50);
    assert.equal(readLine(page), null, "nothing is left to say");
    assert.deepEqual(hiddenRows(page), []);
  } finally {
    page.window.close();
  }
});

test("read stories and hidden tags share one line, and each story is counted once", async () => {
  const page = await ao3Page({ extra: Object.assign({}, HIDE_READ, hideTags("Time Travel")) });
  try {
    const tagged = rowsWith(page, "Time Travel");
    const read = AO3_READ.filter((id) => !tagged.includes(id));
    assert.ok(read.length > 0 && tagged.length > 0 && AO3_READ.some((id) => tagged.includes(id)));
    assert.deepEqual(hiddenRows(page), [...new Set([...tagged, ...read])].sort());
    assert.equal(page.document.querySelectorAll("[data-trace-read-line]").length, 1);
    assert.equal(readLine(page).textContent, `${read.length + tagged.length} stories are hidden: ${read.length} you’ve read, ${tagged.length} by your tags · Show`);
    readLine(page).querySelector("button").click();
    page.change({ prefHideReadEnabled: {} });
    await sleep(100);
    assert.deepEqual(hiddenRows(page), [], "Trace drawing the list again doesn't undo Show");
  } finally {
    page.window.close();
  }
});

test("a tag every story has hides the whole page, except on its own page", async () => {
  const everywhere = await ao3Page({ extra: hideTags("Hurt/Comfort") });
  const own = await ao3Page({ url: "https://archiveofourown.org/tags/Hurt*s*Comfort/works", extra: hideTags("Hurt/Comfort", "Time Travel") });
  const note = (page) => page.document.querySelector("[data-trace-tag-own-page]")?.textContent ?? null;
  try {
    assert.equal(rowsWith(everywhere, "Hurt/Comfort").length, 20);
    assert.equal(hiddenRows(everywhere).length, 20);
    assert.equal(readLine(everywhere).textContent, "All 20 stories here are hidden by your tags · Show");
    assert.equal(note(everywhere), null);

    assert.deepEqual(hiddenRows(own), rowsWith(own, "Time Travel"), "the reader's other tags still hide theirs");
    assert.equal(note(own), "You hide Hurt/Comfort, but not on its own page.");
    readLine(own).querySelector("button").click();
    assert.equal(reasonOn(own, "work_99100013"), "Hidden for Time Travel · Stop hiding this tag");
    own.change({ traceHiddenTagsV1: { newValue: { on: false, tags: [{ tag: "Hurt/Comfort" }] } } });
    assert.equal(note(own), null, "off, there's nothing to explain");
  } finally {
    everywhere.window.close();
    own.window.close();
  }
});

test("changing the list in the popup changes an open page, and off shows everything", async () => {
  const page = await ao3Page();
  const set = (value) => page.change({ traceHiddenTagsV1: { newValue: value } });
  try {
    set(hideTags("Time Travel").traceHiddenTagsV1);
    assert.deepEqual(hiddenRows(page), rowsWith(page, "Time Travel"));
    set({ on: false, tags: [{ tag: "Time Travel" }] });
    assert.deepEqual(hiddenRows(page), []);
    assert.equal(readLine(page), null);
    set(hideTags({ tag: "a", loose: true }, "Harry Potter - J. K. Rowling", { tag: "bennet", loose: true }, "No Archive Warnings Apply").traceHiddenTagsV1);
    assert.ok(hiddenRows(page).length > 0);
    set(undefined);
    assert.deepEqual(hiddenRows(page), []);
  } finally {
    page.window.close();
  }
});

test("tags hide nothing on someone's own page, in AO3 History or in a series", async () => {
  for (const path of ["/users/someone/works", "/users/someone/readings", "/series/12", "/works?user_id=someone", "/users/someone/bookmarks"]) {
    const page = await ao3Page({ url: "https://archiveofourown.org" + path, extra: hideTags("Time Travel") });
    try {
      assert.deepEqual(hiddenRows(page), [], path);
      assert.equal(readLine(page), null, path);
    } finally {
      page.window.close();
    }
  }
});

test("it works with Trace's badges turned off, and a long list stays quick", async () => {
  const many = Array.from({ length: 1999 }, (_, i) => ({ tag: "Some tag nobody uses " + i, loose: true }));
  const page = await ao3Page({ extra: Object.assign({ prefLibraryInlayEnabled: false }, hideTags("Time Travel", ...many)) });
  try {
    assert.deepEqual(hiddenRows(page), rowsWith(page, "Time Travel"));
    const from = Date.now();
    page.change({ traceHiddenTagsV1: { newValue: page.storage.state.traceHiddenTagsV1 } });
    assert.ok(Date.now() - from < 500, "2,000 tags on a page of 20 stories");
  } finally {
    page.window.close();
  }
});

test("FanFiction.net lists hide read stories too, and show time at your pace beside Words", async () => {
  const html = fixture("ffn_listing.html");
  const keys = Array.from(new Set(html.match(/\/s\/\d+\//g))).slice(0, 4).map((s) => "ffn:" + s.match(/\d+/)[0]);
  const entries = { [keys[0]]: entry("FINISHED"), [keys[1]]: entry("DROPPED"), [keys[2]]: entry("FINISHED"), [keys[3]]: entry("READING") };
  const samples = Array.from({ length: 6 }, (_, i) => ({ w: 3000, ms: 600_000, t: 1 + i }));
  const page = await openListing({
    html, url: "https://www.fanfiction.net/book/Pride-and-Prejudice/", entries,
    extra: Object.assign({ traceReadingPaceV1: { samples } }, HIDE_READ),
  });
  try {
    const hidden = page.document.querySelectorAll("[data-trace-read-hidden]");
    assert.equal(hidden.length, 3);
    assert.equal(readLine(page).textContent, "3 stories you’ve read are hidden · Show");
    assert.equal(readLine(page).nextElementSibling, hidden[0], "right above the first story");
    const estimate = page.document.querySelector("[data-trace-pace-estimate]");
    assert.ok(estimate, "rows show time at your pace once calibrated");
    const meta = estimate.parentElement;
    assert.match(meta.textContent, /Words: [\d,]+ - .* - ≈ [\d½]+ h for you$/);
    assert.equal(meta.querySelector("[data-trace-pace-estimate]"), estimate);
  } finally {
    page.window.close();
  }
});

test("AO3 rows show ≈ time for you after Words, without touching AO3's word count", async () => {
  const samples = Array.from({ length: 5 }, (_, i) => ({ w: 3000, ms: 600_000, t: 1 + i }));
  const page = await openListing({
    html: fixture("ao3_listing.html"), url: "https://archiveofourown.org/works?tag_id=x", entries: {},
    extra: { traceReadingPaceV1: { samples } },
  });
  try {
    const row = page.document.querySelector("#work_99100013");
    const words = row.querySelector("dl.stats dd.words");
    const estimate = words.nextElementSibling;
    assert.equal(estimate.getAttribute("data-trace-pace-estimate"), "1");
    const count = Number(words.textContent.replace(/\D/g, ""));
    const hours = count / 300 / 60;
    assert.match(estimate.textContent, /^≈ .* for you$/);
    assert.ok(hours > 0, String(hours));
    assert.equal(words.textContent.includes("≈"), false);
  } finally {
    page.window.close();
  }
  const quiet = await openListing({ html: fixture("ao3_listing.html"), url: "https://archiveofourown.org/works?tag_id=x", entries: {} });
  try {
    assert.equal(quiet.document.querySelector("[data-trace-pace-estimate]"), null, "silent until calibrated");
  } finally {
    quiet.window.close();
  }
});

// ---------------------------------------------------------------------------
// End-of-story card
// ---------------------------------------------------------------------------

function endPage({ html, storage = {}, lookup } = {}) {
  const dom = new JSDOM(html || "<!doctype html><body><div id='text'><p>Last line.</p></div><div id='notes'>Notes</div></body>", {
    url: "https://archiveofourown.org/works/1/chapters/2",
    runScripts: "outside-only",
  });
  const { window } = dom;
  const store = storageMock(storage);
  const sent = [];
  window.chrome = {
    storage: { local: store.local },
    runtime: {
      lastError: null,
      sendMessage(message, cb) {
        sent.push(message);
        if (cb) cb(lookup ? lookup(message) : undefined);
      },
    },
  };
  window.eval(FINISH_SRC);
  window.eval(READING_SRC);
  const anchor = window.document.querySelector("#text") || window.document.querySelector("#chapters");
  return { window, document: window.document, store, sent, anchor };
}

test("the end-of-story note grows a rating card that saves your stars", async () => {
  const page = endPage();
  try {
    const done = page.window.TraceFinishQualify.done({ anchorEl: page.anchor, kind: "finished", onOpenInTrace() {} });
    const rated = [];
    page.window.TraceReading.attachEndCard(done.node, {
      kind: "finished", workKey: "ao3:1", rating: 0,
      rate(rating, cb) { rated.push(rating); cb(true); },
    });
    await sleep(10);
    const card = done.node.querySelector("[data-trace-end-card]");
    assert.ok(card, "the card is inside the note, under the last line");
    assert.match(card.textContent, /How was it\?/);
    assert.match(card.textContent, /Only you/);
    const stars = card.querySelectorAll("[data-trace-end-card-star]");
    assert.equal(stars.length, 5);
    assert.match(stars[0].getAttribute("style"), /width:\s*44px/);
    assert.match(stars[0].getAttribute("style"), /height:\s*44px/);
    assert.equal(page.store.state.traceEndCardV1.ignored, 1, "counted as passed over until a star is tapped");
    stars[3].click();
    await sleep(10);
    assert.deepEqual(rated, [4]);
    assert.equal(card.querySelector("[data-trace-end-card-message]").textContent, "Saved");
    assert.equal(card.querySelectorAll("[aria-pressed='true']").length, 1);
    assert.equal(page.store.state.traceEndCardV1.ignored, 0);
    assert.doesNotMatch(done.node.getAttribute("style"), /position:\s*fixed/);
    await sleep(50);
    assert.ok(done.node.isConnected, "an inline card never goes by itself");
  } finally {
    page.window.close();
  }
});

test("a failed rating says so and keeps the old stars", async () => {
  const page = endPage();
  try {
    const done = page.window.TraceFinishQualify.done({ anchorEl: page.anchor, kind: "finished" });
    page.window.TraceReading.attachEndCard(done.node, { kind: "finished", workKey: "ao3:1", rating: 2, rate(_r, cb) { cb(false); } });
    await sleep(10);
    const card = done.node.querySelector("[data-trace-end-card]");
    card.querySelector("[data-trace-end-card-star='5']").click();
    assert.equal(card.querySelector("[data-trace-end-card-message]").textContent, "Couldn’t save. Try again.");
    assert.equal(card.querySelector("[aria-pressed='true']").getAttribute("data-trace-end-card-star"), "2");
  } finally {
    page.window.close();
  }
});

test("caught up asks Rate it so far; three passes fall back to the compact note", async () => {
  const page = endPage({ storage: { traceEndCardV1: { ignored: 2 } } });
  try {
    const done = page.window.TraceFinishQualify.done({ anchorEl: page.anchor, kind: "caughtup" });
    page.window.TraceReading.attachEndCard(done.node, { kind: "caughtup", workKey: "ao3:1", rating: 0, rate() {} });
    await sleep(10);
    assert.match(done.node.querySelector("[data-trace-end-card]").textContent, /Rate it so far/);
    assert.equal(page.store.state.traceEndCardV1.ignored, 3);
    const next = page.window.TraceFinishQualify.done({ anchorEl: page.anchor, kind: "finished" });
    page.window.TraceReading.attachEndCard(next.node, { kind: "finished", workKey: "ao3:1", rating: 0, rate() {} });
    await sleep(10);
    assert.equal(next.node.querySelector("[data-trace-end-card]"), null, "the plain note, as before");
    const rated = page.window.TraceFinishQualify.done({ anchorEl: page.anchor, kind: "finished" });
    page.window.TraceReading.attachEndCard(rated.node, { kind: "finished", workKey: "ao3:1", rating: 3, rate() {} });
    await sleep(10);
    assert.ok(rated.node.querySelector("[data-trace-end-card-rating]"), "a rated story still shows its stars");
  } finally {
    page.window.close();
  }
});

const SERIES_HTML = `<!doctype html><body><dl class="work meta group"><dd class="series"><span class="series">
  <a class="previous" href="/works/7">← Previous Work</a><span class="position">Part 3 of <a href="/series/44">Tidewater</a></span>
  <a class="next" href="/works/9">Next Work →</a></span></dd></dl>
  <div id="chapters"><div id="text"><p>Last line.</p></div></div></body>`;

test("AO3 series: Read next names the next part and its status from your Library", async () => {
  const r = rules();
  const dom = new JSDOM(SERIES_HTML, { url: "https://archiveofourown.org/works/8" });
  assert.deepEqual(JSON.parse(JSON.stringify(r.seriesNextFrom(dom.window.document, dom.window.location.href))), {
    workKey: "ao3:9", href: "https://archiveofourown.org/works/9", series: "Tidewater", part: 4,
  });
  assert.equal(r.seriesNextStatusLine(null, true), "Not in your Library yet");
  assert.equal(r.seriesNextStatusLine({ status: "READING", chapters: { current: 2 } }, true), "In your Library · Reading · Ch 2");
  assert.equal(r.seriesNextStatusLine({ canonicalReaderStatus: "FINISHED" }, true), null);
  assert.equal(r.seriesNextStatusLine({ status: "PLANNING", statusMark: "unset" }, true), "In your Library · No status yet");
  assert.equal(r.seriesNextStatusLine(null, false), "");

  const page = endPage({
    html: SERIES_HTML,
    lookup: (message) => message.type === "TRACE_ACCOUNT_PROJECTION_GET"
      ? { ok: true, projection: { entries: { "ao3:9": entry("SAVED") } } } : undefined,
  });
  try {
    const done = page.window.TraceFinishQualify.done({ anchorEl: page.anchor, kind: "finished" });
    page.window.TraceReading.attachEndCard(done.node, { kind: "finished", workKey: "ao3:8", rating: 0, rate() {} });
    await sleep(10);
    assert.deepEqual(page.sent.map((m) => JSON.parse(JSON.stringify(m))), [{ type: "TRACE_ACCOUNT_PROJECTION_GET", workKeys: ["ao3:9"] }]);
    const row = done.node.querySelector("[data-trace-end-card-next]");
    assert.ok(row);
    assert.match(row.textContent, /Next in Tidewater · Part 4/);
    assert.match(row.textContent, /In your Library · Saved/);
    const link = row.querySelector("a");
    assert.equal(link.textContent, "Read next");
    assert.equal(link.href, "https://archiveofourown.org/works/9");
  } finally {
    page.window.close();
  }

  const finished = endPage({
    html: SERIES_HTML,
    lookup: () => ({ ok: true, projection: { entries: { "ao3:9": entry("FINISHED") } } }),
  });
  try {
    const done = finished.window.TraceFinishQualify.done({ anchorEl: finished.anchor, kind: "finished" });
    finished.window.TraceReading.attachEndCard(done.node, { kind: "finished", workKey: "ao3:8", rating: 0, rate() {} });
    await sleep(10);
    assert.equal(done.node.querySelector("[data-trace-end-card-next]"), null, "a part you've finished isn't offered");
  } finally {
    finished.window.close();
  }
});

test("Undo takes the card away with the note", async () => {
  const page = endPage();
  try {
    const done = page.window.TraceFinishQualify.done({
      anchorEl: page.anchor, kind: "finished", previousLabel: "Reading",
      onUndo(controls) { controls.resolve("Reading"); },
    });
    page.window.TraceReading.attachEndCard(done.node, { kind: "finished", workKey: "ao3:1", rating: 0, rate() {} });
    await sleep(10);
    assert.ok(done.node.querySelector("[data-trace-end-card]"));
    done.node.querySelector("[data-trace-finish-undo]").click();
    await sleep(10);
    assert.equal(done.node.querySelector("[data-trace-end-card]"), null);
  } finally {
    page.window.close();
  }
});
