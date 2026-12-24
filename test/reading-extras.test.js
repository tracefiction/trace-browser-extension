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
// Fold rules
// ---------------------------------------------------------------------------

test("fold rules: offer once from three, fold only Finished and Dropped", () => {
  const r = rules();
  const rows = [
    { workKey: "ao3:1", status: "FINISHED", inLibrary: true },
    { workKey: "ao3:2", status: "DROPPED", inLibrary: true },
    { workKey: "ao3:3", status: "READING", inLibrary: true },
    { workKey: "ao3:4", status: null, inLibrary: false },
    { workKey: "ao3:5", status: "FINISHED", inLibrary: true, hidden: true },
    { workKey: "ao3:6", status: "PAUSED", inLibrary: true },
    { workKey: "ao3:7", status: null, inLibrary: false },
  ];
  let plan = r.foldPlan(rows, null, {});
  assert.equal(plan.line, null, "two isn't enough to offer");
  assert.deepEqual([...plan.fold], []);
  rows.push({ workKey: "ao3:8", status: "FINISHED", inLibrary: true });
  plan = r.foldPlan(rows, null, {});
  assert.equal(plan.line, "offer");
  assert.equal(plan.candidates, 3);
  assert.equal(plan.fresh, 2);
  assert.deepEqual([...plan.fold], [], "nothing folds until you say so");
  assert.deepEqual({ ...r.foldLineCopy(plan, 0) }, { title: "Fold what I’ve read", detail: "3 stories here you’ve finished or dropped" });

  plan = r.foldPlan(rows, { on: true, answered: true }, {});
  assert.deepEqual([...plan.fold], [0, 1, 7], "Hidden rows stay as Hide left them; Reading and Paused stay full");
  assert.equal(plan.line, "on");
  assert.deepEqual({ ...r.foldLineCopy(plan, 3) }, { title: "Folded 3 you’ve finished or dropped", detail: "2 new to you on this page" });
  assert.deepEqual([...r.foldPlan(rows, { on: true, answered: true }, { "ao3:2": true }).fold], [0, 7], "a story you showed stays shown");

  assert.equal(r.foldPlan(rows, { on: false, answered: true }, {}).line, null, "after Not now it isn't offered again");
  assert.equal(r.foldPlan(rows, { on: false, answered: true, everOn: true }, {}).line, "off", "once used, the switch stays to hand");
  assert.equal(r.foldPlan(rows.slice(0, 1), { on: true, answered: true }, {}).line, "on");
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
// Lists: fold what you've read (with the real list overlay)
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
  const chrome = {
    storage: { local: storage.local, onChanged: { addListener() {} } },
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
  return { window, document: window.document, storage, sent };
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

test("AO3 list offers Fold once there are three stories you've finished or dropped", async () => {
  const page = await openListing({ html: fixture("ao3_listing.html"), url: "https://archiveofourown.org/works?tag_id=x", entries: AO3_ENTRIES });
  try {
    const line = page.document.querySelector("[data-trace-fold-line]");
    assert.ok(line, "the offer shows");
    assert.equal(line.getAttribute("data-trace-fold-line"), "offer");
    assert.match(line.textContent, /Fold what I’ve read/);
    assert.match(line.textContent, /3 stories here you’ve finished or dropped/);
    const list = page.document.querySelector("#work_99100013").parentElement;
    assert.equal(line.nextElementSibling, list, "the line sits above the list");
    assert.equal(page.document.querySelectorAll("[data-trace-folded]").length, 0, "nothing folds before you say so");
    const toggle = line.querySelector("[role='switch']");
    assert.equal(toggle.getAttribute("aria-checked"), "false");
    const addsBefore = page.document.querySelectorAll("[data-trace-library-overlay-wrap] button").length;

    toggle.click();
    await sleep(30);
    assert.deepEqual(JSON.parse(JSON.stringify(page.storage.state.traceListFoldV1)), { on: true, answered: true, everOn: true });
    const folded = Array.from(page.document.querySelectorAll("[data-trace-folded='1']")).map((row) => row.id).sort();
    assert.deepEqual(folded, ["work_99100010", "work_99100013", "work_99100022"]);
    const row = page.document.querySelector("#work_99100013");
    assert.equal(row.getAttribute("data-trace-row-hidden"), "1", "folded with Hide's own row code");
    const placeholder = row.querySelector("[data-trace-fold-row]");
    assert.ok(placeholder);
    assert.match(placeholder.textContent, /^Finished/);
    assert.equal(placeholder.querySelectorAll("svg").length, 5, "your stars");
    assert.match(placeholder.textContent, /Show$/);
    assert.match(page.document.querySelector("#work_99100022 [data-trace-fold-row]").textContent, /· ch 3/);
    const summary = page.document.querySelector("[data-trace-fold-line]");
    assert.equal(summary.getAttribute("data-trace-fold-line"), "on");
    assert.match(summary.textContent, /Folded 3 you’ve finished or dropped/);
    assert.match(summary.textContent, /15 new to you on this page/);
    assert.equal(page.document.querySelector("#work_99100006").getAttribute("data-trace-folded"), null, "Reading stays full");
    assert.equal(page.document.querySelector("#work_99100012").getAttribute("data-trace-folded"), null, "Paused stays full");
    const addsAfter = page.document.querySelectorAll("[data-trace-library-overlay-wrap] button").length;
    assert.ok(addsAfter >= addsBefore - 3, "+ Add to Trace rows are untouched");
    assert.ok(page.document.querySelector("#work_99100001 [data-trace-library-overlay-wrap]"), "new rows keep their controls");
    assert.equal(page.sent.filter((m) => /HIDDEN|PREFERENCE/.test(m.type)).length, 0, "folding sends nothing");

    placeholder.querySelector("[data-trace-fold-show]").click();
    await sleep(10);
    assert.equal(row.getAttribute("data-trace-row-hidden"), null, "Show puts the row back");
    assert.equal(row.querySelector("[data-trace-fold-row]"), null);
    assert.match(page.document.querySelector("[data-trace-fold-line]").textContent, /Folded 2 you’ve finished or dropped/);

    page.document.querySelector("[data-trace-fold-line] [role='switch']").click();
    await sleep(30);
    assert.equal(page.document.querySelectorAll("[data-trace-folded]").length, 0, "off unfolds everything");
    assert.equal(page.document.querySelector("[data-trace-fold-line]").getAttribute("data-trace-fold-line"), "off");
  } finally {
    page.window.close();
  }
});

test("the fold switch answers a tap anywhere in its 44 pt area", async () => {
  const page = await openListing({ html: fixture("ao3_listing.html"), url: "https://archiveofourown.org/works?tag_id=x", entries: AO3_ENTRIES });
  try {
    const toggle = page.document.querySelector("[data-trace-fold-line] [role='switch']");
    const hit = toggle.parentElement;
    assert.match(hit.getAttribute("style"), /min-height:\s*44px/);
    hit.dispatchEvent(new page.window.MouseEvent("click", { bubbles: true, cancelable: true }));
    await sleep(30);
    assert.equal(page.storage.state.traceListFoldV1.on, true);
    assert.equal(page.document.querySelectorAll("[data-trace-folded='1']").length, 3);
  } finally {
    page.window.close();
  }
});

test("Not now isn't asked again, and Hide keeps its own placeholder", async () => {
  const entries = Object.assign({}, AO3_ENTRIES, { "ao3:99100016": Object.assign(entry("FINISHED"), { browsePreference: { hidden: true } }) });
  const page = await openListing({ html: fixture("ao3_listing.html"), url: "https://archiveofourown.org/works?tag_id=x", entries });
  try {
    assert.ok(page.document.querySelector("#work_99100016 [data-trace-hidden-placeholder]"));
    // Not now (×) is a 44 × 44 target, pulled into the gap and padding so it sits where the 32 pt one did.
    const notNow = page.document.querySelector("[data-trace-fold-dismiss]");
    assert.equal(notNow.style.width, "44px");
    assert.equal(notNow.style.height, "44px");
    assert.equal(notNow.style.marginLeft, "-6px");
    assert.equal(notNow.style.marginRight, "-12px");
    notNow.click();
    await sleep(20);
    assert.equal(page.document.querySelector("[data-trace-fold-line]"), null);
    assert.deepEqual(JSON.parse(JSON.stringify(page.storage.state.traceListFoldV1)), { on: false, answered: true, everOn: false });
  } finally {
    page.window.close();
  }
  const again = await openListing({
    html: fixture("ao3_listing.html"), url: "https://archiveofourown.org/works?tag_id=x", entries,
    extra: { traceListFoldV1: { on: false, answered: true } },
  });
  try {
    assert.equal(again.document.querySelector("[data-trace-fold-line]"), null);
  } finally {
    again.window.close();
  }
  const on = await openListing({
    html: fixture("ao3_listing.html"), url: "https://archiveofourown.org/works?tag_id=x", entries,
    extra: { traceListFoldV1: { on: true, answered: true, everOn: true } },
  });
  try {
    const hidden = on.document.querySelector("#work_99100016");
    assert.ok(hidden.querySelector("[data-trace-hidden-placeholder]"), "Hidden by Trace stays as it was");
    assert.equal(hidden.querySelector("[data-trace-fold-row]"), null);
    assert.equal(on.document.querySelectorAll("[data-trace-folded='1']").length, 3);
  } finally {
    on.window.close();
  }
});

test("FanFiction.net lists fold too, and show time at your pace beside Words", async () => {
  const html = fixture("ffn_listing.html");
  const keys = Array.from(new Set(html.match(/\/s\/\d+\//g))).slice(0, 4).map((s) => "ffn:" + s.match(/\d+/)[0]);
  const entries = { [keys[0]]: entry("FINISHED"), [keys[1]]: entry("DROPPED"), [keys[2]]: entry("FINISHED"), [keys[3]]: entry("READING") };
  const samples = Array.from({ length: 6 }, (_, i) => ({ w: 3000, ms: 600_000, t: 1 + i }));
  const page = await openListing({
    html, url: "https://www.fanfiction.net/book/Pride-and-Prejudice/", entries,
    extra: { traceListFoldV1: { on: true, answered: true, everOn: true }, traceReadingPaceV1: { samples } },
  });
  try {
    assert.equal(page.document.querySelectorAll("[data-trace-folded='1']").length, 3);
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
