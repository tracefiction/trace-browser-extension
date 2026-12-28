// What "+ Add to Trace" on a FanFiction.net list sends, from the minified
// scripts readers get. The unwrapped sources hide a reader that a script
// forgot to publish to the next one.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { JSDOM } = require("jsdom");

const RESOURCES = path.join(__dirname, "..", "Shared (Extension)", "Resources");
const read = (name) => fs.readFileSync(path.join(RESOURCES, name), "utf8");
const fixture = (name) => fs.readFileSync(path.join(__dirname, "fixtures", name), "utf8");

const DESKTOP_LIST = "https://www.fanfiction.net/book/Pride-and-Prejudice/";
const PHONE_LIST = "https://m.fanfiction.net/book/Sherlock-Holmes/";
const PACE = { samples: Array.from({ length: 6 }, (_, i) => ({ w: 5000, ms: 20 * 60_000, t: i + 1 })) };
// Trace's own words, which must never reach a story's details.
const TRACE_WORDS = /Add(?:ing|ed)?(?: to Trace|…)|Trace|Hide|≈|In Library|Couldn/;

function shippedScripts(url) {
  const context = {};
  vm.runInNewContext(read("popup-config.js"), context);
  const { registrations } = context.TRACE_IOS_EARNED_PERMISSION_ONBOARDING;
  const { origin } = new URL(url);
  return registrations
    .filter(({ matches }) => Array.from(matches).some((match) => match.startsWith(origin)))
    .flatMap(({ js }) => Array.from(js));
}

async function waitFor(check, label) {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const value = check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return assert.fail(`Timed out waiting for ${label}`);
}

async function openList(t, { html, url, pace }) {
  const dom = new JSDOM(html, { url, runScripts: "outside-only", contentType: "text/html" });
  t.after(() => dom.window.close());
  const { window } = dom;
  const sent = [];
  const cache = { entries: {}, apiBase: "https://trace.test", accountId: "acct-test", contextVersion: 1 };
  const stored = {
    authToken: "test-token",
    traceApiBase: "https://trace.test",
    traceAccountId: "acct-test",
    prefLibraryInlayEnabled: true,
    traceAuthState: { state: "connected" },
    libraryOverlayCache: cache,
    ...(pace ? { traceReadingPaceV1: pace, prefReadingTimeEnabled: true } : {}),
  };
  const chrome = {
    storage: {
      local: { get: (_keys, done) => done(structuredClone(stored)), set: (_patch, done) => done?.() },
      onChanged: { addListener() {} },
    },
    runtime: {
      lastError: null,
      onMessage: { addListener() {} },
      sendMessage(message, done) {
        sent.push(message);
        done?.(message.type === "TRACE_ACCOUNT_PROJECTION_GET"
          ? { ok: true, snapshot: { state: "connected", reason: "none", canExecuteAuthenticated: true }, projection: cache }
          : { ok: true });
      },
    },
  };
  window.chrome = chrome;
  window.browser = chrome;
  window.matchMedia = () => ({
    matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {},
  });
  const scripts = shippedScripts(url);
  assert.ok(scripts.includes("collector.min.js") && scripts.includes("library-overlay.min.js"), scripts.join());
  for (const name of scripts) window.eval(read(name));
  window.document.dispatchEvent(new window.Event("DOMContentLoaded", { bubbles: true }));

  return {
    document: window.document,
    async add(storyId) {
      const button = await waitFor(
        () => window.document.querySelector(`button[data-trace-quick-add="ffn:${storyId}"]`),
        `the Add button on ${storyId}`,
      );
      button.click();
      const message = await waitFor(() => sent.find(({ type }) => type === "TRACE_QUICK_ADD"), "the Add");
      const { item } = JSON.parse(JSON.stringify(message.payload));
      assert.doesNotMatch(JSON.stringify(item), TRACE_WORDS);
      return item;
    },
  };
}

function pick(item, expected) {
  return Object.fromEntries(Object.keys(expected).map((key) => [key, item[key]]));
}

for (const pace of [undefined, PACE]) {
  const when = pace ? ", with reading times showing" : "";

  test(`Add on a desktop FanFiction.net list sends the row's details${when}`, async (t) => {
    const list = await openList(t, { html: fixture("ffn_listing.html"), url: DESKTOP_LIST, pace });
    if (pace) await waitFor(() => list.document.querySelector("[data-trace-pace-estimate]"), "a reading time");
    const title = [...list.document.querySelectorAll("a.stitle")]
      .find((a) => a.closest(".z-list").textContent.includes("Words: 357,168"));
    const storyId = title.getAttribute("href").match(/\/s\/(\d+)/)[1];
    const item = await list.add(storyId);
    const expected = {
      src: "ffn",
      ctx: "listing",
      w: 357168,
      chn: 1,
      cht: 52,
      cmp: "complete",
      gen: "Family/Humor",
      l: "Spanish",
      r: "T",
      rev: 371,
      fav: 560,
      fol: 4505,
      fms: ["Pride and Prejudice"],
      chars: ["Mary B.", "Elizabeth B.", "Kitty B."],
    };
    assert.deepEqual(pick(item, expected), expected);
    assert.match(item.u, new RegExp(`^https://www\\.fanfiction\\.net/s/${storyId}/`));
    assert.match(item.sm, /^Traducción autorizada de The Middle Daughter/);
    assert.doesNotMatch(item.sm, /Rated:|Chapters:|Words:|Complete$/);
  });

  test(`Add on a phone FanFiction.net list sends the row's details${when}`, async (t) => {
    const list = await openList(t, { html: fixture("ffn_listing_mobile.html"), url: PHONE_LIST, pace });
    if (pace) await waitFor(() => list.document.querySelector("[data-trace-pace-estimate]"), "a reading time");
    const item = await list.add("99200022");
    const expected = {
      src: "ffn",
      ctx: "listing",
      t: "The Adventure of the Repeated Tuesday",
      a: "grimpen_mire",
      w: 142000,
      chn: 1,
      cht: 31,
      cmp: null,
      gen: "Mystery/Friendship",
      l: "English",
      fms: ["Sherlock Holmes"],
    };
    assert.deepEqual(pick(item, expected), expected);
    assert.ok(item.chars.includes("Mrs. Hudson"), item.chars.join());
    assert.ok(item.sm.length > 20, item.sm);
    assert.doesNotMatch(item.sm, /chapters:|words:|English/);
  });
}

test("Add on a phone FanFiction.net list says a story is complete", async (t) => {
  const page = new JSDOM(fixture("ffn_listing_mobile.html"));
  const { document } = page.window;
  const row = document.querySelector('div.bs.brb a[href*="/s/99200022"]').closest("div.bs.brb");
  row.querySelector("div.gray").append(", complete");
  const list = await openList(t, { html: page.serialize(), url: PHONE_LIST, pace: PACE });
  await waitFor(() => list.document.querySelector("[data-trace-pace-estimate]"), "a reading time");
  const item = await list.add("99200022");
  assert.equal(item.cmp, "complete");
  assert.equal(item.w, 142000);
  assert.equal(item.cht, 31);
});

test("Add on a FanFiction.net list that mixes fandoms reads the row's own", async (t) => {
  const desktop = await openList(t, {
    html: fixture("ffn-author/desktop_author_stories.html"),
    url: "https://www.fanfiction.net/u/9900000042/Example-Author",
  });
  const mobile = await openList(t, {
    html: fixture("ffn-author/mobile_author_stories.html"),
    url: "https://m.fanfiction.net/u/9900000042/Example-Author",
  });
  const lantern = (list) => [...list.document.querySelectorAll('a[href*="/s/"]')]
    .find((a) => a.textContent.trim() === "The Lantern at Netherfield")
    .getAttribute("href").match(/\/s\/(\d+)/)[1];
  const expected = {
    t: "The Lantern at Netherfield",
    r: "T",
    l: "English",
    gen: "Mystery/Romance",
    chars: ["Elizabeth B.", "Fitzwilliam D."],
    w: 41000,
    cht: 9,
  };
  const fromDesktop = await desktop.add(lantern(desktop));
  assert.deepEqual(pick(fromDesktop, expected), expected);
  assert.deepEqual(fromDesktop.fms, ["Pride and Prejudice"]);
  const fromPhone = await mobile.add(lantern(mobile));
  assert.deepEqual(pick(fromPhone, expected), expected);
});

// The summary and line of a story saved in December 2026 with the line and
// Trace's buttons on the end of its summary: fanfiction.net/s/12037246.
const REPORTED_LINE = "Rated: T - English - Romance/Humor - Chapters: 13 - Words: 66,402 - Reviews: 1775 - Favs: 6,647 - Follows: 6,360 - Updated: Aug 18, 2016 - Published: Jul 7, 2016 - Naruto U., Itachi U., Shisui U., Naruko U.";
const reportedList = (line) => `<!doctype html><html><head><title>Naruto FanFiction Archive | FanFiction</title></head><body><div id="content_wrapper_inner">
  <a href="/anime/">Anime/Manga</a> » Naruto
  <div class="z-list zhover zpointer"><a class="stitle" href="/s/12037246/1/Threads-of-Fate">Threads of Fate</a> by <a href="/u/1/somebody">somebody</a>
    <div class="z-indent z-padtop">Itachi x fem!Naruto, ItaNaru<div class="z-padtop2 xgray">${line}</div></div></div>
</div></body></html>`;

for (const complete of [false, true]) {
  test(`Add on the reported row saves its own summary and every fact${complete ? ", and that it's complete" : ""}`, async (t) => {
    const line = complete ? `${REPORTED_LINE} - Complete` : REPORTED_LINE;
    const list = await openList(t, { html: reportedList(line), url: "https://www.fanfiction.net/anime/Naruto/" });
    const indent = list.document.querySelector(".z-indent");
    // Extensions before this took all of this for the summary, with "Adding…" once tapped.
    await waitFor(() => indent.textContent === `Itachi x fem!Naruto, ItaNaru${line}+ Add to TraceHide`, "Trace's buttons under the line");
    const item = await list.add("12037246");
    const expected = {
      src: "ffn",
      ctx: "listing",
      t: "Threads of Fate",
      a: "somebody",
      sm: "Itachi x fem!Naruto, ItaNaru",
      w: 66402,
      chn: 1,
      cht: 13,
      r: "T",
      l: "English",
      gen: "Romance/Humor",
      rev: 1775,
      fav: 6647,
      fol: 6360,
      cmp: complete ? "complete" : null,
      chars: ["Naruto U.", "Itachi U.", "Shisui U.", "Naruko U."],
      rels: [],
    };
    assert.deepEqual(pick(item, expected), expected);
    assert.match(item.upd, /^(?:Aug 18, 2016|2016-08-18)/);
    assert.match(item.pub, /^(?:Jul 7, 2016|2016-07-07)/);
  });
}

test("Add on a FanFiction.net list says a story without a chapter count has one", async (t) => {
  const line = "Rated: K - English - Humor - Words: 1,200 - Published: Jul 7, 2016 - Complete";
  const desktop = await openList(t, { html: reportedList(line), url: "https://www.fanfiction.net/anime/Naruto/" });
  assert.deepEqual(pick(await desktop.add("12037246"), { w: 0, chn: 0, cht: 0, cmp: 0 }), { w: 1200, chn: 1, cht: 1, cmp: "complete" });
  const unread = await openList(t, { html: reportedList("Rated: K - English"), url: "https://www.fanfiction.net/anime/Naruto/" });
  assert.equal((await unread.add("12037246")).cht, null, "a line that couldn't be read says nothing of chapters");
});
