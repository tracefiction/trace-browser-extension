const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { setTimeout: delay } = require("node:timers/promises");
const { JSDOM } = require("jsdom");
const {
  createCollectorBindings,
  withDefaultScopedStorageContext,
} = require("./collector-functions.js");

const FIXTURES = path.join(__dirname, "fixtures");

function collectorTestSource(source) {
  return source.replace(/\n\}\)\(\);\s*$/, `
window.finishQualifyIsLastPostedChapter = finishQualifyIsLastPostedChapter;
window.removeQuickAddElements = removeQuickAddElements;
window.renderQuickAddButton = renderQuickAddButton;
window.renderKernelProjectionUnavailable = renderKernelProjectionUnavailable;
window.placeStorySheet = placeStorySheet;
window.__traceTestHooks = { sendAutoTrackForStory, storyHandlePresentation, applyStoryInlineHandleState, handleDisplay, storyHeadline, storyCaption, storyLastReadText, storySheetChapterJump, storySheetChapterJumpLabel, storySheetChapterUrl, storyChapterSaveFailed, storyChapterNotSavedText };
})();`);
}

function loadFixture(name) {
  return fs.readFileSync(path.join(FIXTURES, name), "utf8");
}

function domFromFixture(name, url) {
  return new JSDOM(loadFixture(name), {
    url,
    contentType: "text/html",
    runScripts: "outside-only",
  });
}

function assertIncludesAll(arr, subs, msg) {
  const hay = (arr || []).join("\0");
  for (const s of subs) {
    assert.ok(hay.includes(s), msg ? `${msg}: missing ${s}` : `missing ${s}`);
  }
}

function plainJson(v) {
  return JSON.parse(JSON.stringify(v));
}

function installCollectorChrome(dom, chrome) {
  const scoped = withDefaultScopedStorageContext(chrome);
  dom.window.chrome = scoped;
  delete dom.window.browser;
}

function installCollectorBrowser(dom, browser) {
  const scoped = withDefaultScopedStorageContext(browser);
  dom.window.browser = scoped;
  delete dom.window.chrome;
}

test("messaging goes through sendCollectorMessage", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "Shared (Extension)", "Resources", "collector.js"),
    "utf8",
  );
  const directRuntimeCalls = source.match(/ext\.runtime\.sendMessage\s*\(/g) || [];
  assert.equal(
    directRuntimeCalls.length,
    2,
    "only the Promise and callback branches inside sendCollectorMessage may call runtime.sendMessage",
  );

  const responseBearingOwners = [
    "sendListingMetadataRefreshForTrackedItems",
    "sendAutoTrackForStory",
    "queryBackgroundWorkStateForStory",
    "requestStoryAuthRefreshOnResume",
    "sendReaderStatusChoice",
    "appendStoryRatingControls",
    "appendStoryCatchupAction",
    "sendQuickAddAction",
    "processIosPendingFirstStoryAdd",
    "bindStoryHiddenPreferenceAction",
    "sendFinishQualifySignal",
    "renderQuickAddButton",
  ];
  for (const name of responseBearingOwners) {
    const start = source.indexOf(`function ${name}(`);
    assert.notEqual(start, -1, `expected ${name}`);
    const next = source.indexOf("\nfunction ", start + 1);
    const body = source.slice(start, next === -1 ? source.length : next);
    assert.match(body, /sendCollectorMessage\s*\(/, `${name} must use the portable adapter`);
  }
  assert.match(source, /function sendCollectorMessageBestEffort\(/);
});

test("callback messaging settles when Safari never calls back", async () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://archiveofourown.org/works/99800001",
  });
  const { sendCollectorMessage } = createCollectorBindings(dom, {
    chrome: {
      runtime: {
        sendMessage() {},
        lastError: null,
      },
    },
  });

  const response = await Promise.race([
    new Promise((resolve) => sendCollectorMessage({ type: "TEST" }, resolve, 5)),
    delay(200, "test_hung"),
  ]);

  assert.equal(response, null);
});

test("Promise messaging settles when Safari never resolves", async () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://archiveofourown.org/works/99800001",
  });
  const { sendCollectorMessage } = createCollectorBindings(dom, {
    browser: {
      runtime: {
        sendMessage() {
          return new Promise(() => {});
        },
      },
    },
  });

  const response = await Promise.race([
    new Promise((resolve) => sendCollectorMessage({ type: "TEST" }, resolve, 5)),
    delay(200, "test_hung"),
  ]);

  assert.equal(response, null);
});

test("messaging ignores settlements after timeout", async () => {
  let callback;
  let resolvePromise;
  const callbackResponses = [];
  const promiseResponses = [];
  const callbackDom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://archiveofourown.org/works/99800001",
  });
  const callbackBindings = createCollectorBindings(callbackDom, {
    chrome: {
      runtime: {
        sendMessage(_message, next) {
          callback = next;
        },
        lastError: null,
      },
    },
  });
  const promiseDom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://archiveofourown.org/works/99800001",
  });
  const promiseBindings = createCollectorBindings(promiseDom, {
    browser: {
      runtime: {
        sendMessage() {
          return new Promise((resolve) => {
            resolvePromise = resolve;
          });
        },
      },
    },
  });

  callbackBindings.sendCollectorMessage(
    { type: "TEST_CALLBACK" },
    (response) => callbackResponses.push(response),
    5,
  );
  promiseBindings.sendCollectorMessage(
    { type: "TEST_PROMISE" },
    (response) => promiseResponses.push(response),
    5,
  );
  await delay(20);
  callback({ ok: true });
  resolvePromise({ ok: true });
  await delay(0);

  assert.deepEqual(callbackResponses, [null]);
  assert.deepEqual(promiseResponses, [null]);
});

test("finish needs the reader on the latest posted chapter", () => {
  const collectorSrc = fs.readFileSync(
    path.join(__dirname, "..", "Shared (Extension)", "Resources", "collector.js"),
    "utf8",
  );
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://archiveofourown.org/works/99800001",
    runScripts: "outside-only",
  });
  installCollectorChrome(dom, {
    runtime: {
      onMessage: { addListener() {} },
      sendMessage(_message, callback) {
        if (callback) callback(null);
      },
      lastError: null,
    },
  });
  dom.window.eval(collectorTestSource(collectorSrc));

  assert.equal(dom.window.finishQualifyIsLastPostedChapter({ chn: 12, chPub: 12 }), true);
  assert.equal(dom.window.finishQualifyIsLastPostedChapter({ chn: 11, chPub: 12 }), false);
  assert.equal(dom.window.finishQualifyIsLastPostedChapter({ chn: 13, chPub: 12 }), false);
  assert.equal(dom.window.finishQualifyIsLastPostedChapter({ chn: 12.5, chPub: 12 }), false);
});

test("collectAO3Work (ao3_story.html) extracts full metadata", () => {
  const dom = domFromFixture(
    "ao3_story.html",
    "https://archiveofourown.org/works/99100022/chapters/991000101"
  );
  const { collectAO3Work } = createCollectorBindings(dom);
  const item = collectAO3Work();

  assert.equal(item.src, "ao3");
  assert.equal(item.ctx, "story");
  assert.equal(item.u, "https://archiveofourown.org/works/99100022");
  assert.equal(item.chu, "https://archiveofourown.org/works/99100022/chapters/991000101");
  assert.equal(item.t, "On the Improvement of Kitty Bennet, Who Was Not Consulted");
  assert.equal(item.a, "pemberley_pages");
  assert.equal(item.r, "General Audiences");
  assert.equal(item.l, "English");
  assert.equal(item.w, 74310);
  assert.equal(item.k, 4931);
  assert.equal(item.h, 88407);
  assert.equal(item.bk, 812);
  assert.equal(item.cc, 1206);
  assert.equal(item.chn, 1);
  assert.equal(item.chPub, 22, "AO3 first number = published chapters");
  assert.equal(item.cht, null, "22/? preserves unknown planned total");
  assert.equal(item.pub, "2025-08-19");
  assert.equal(item.upd, "2026-11-03");
  assertIncludesAll(item.fms, ["Pride and Prejudice - Jane Austen"]);
  assertIncludesAll(item.wrn, [
    "Creator Chose Not To Use Archive Warnings",
    "No Archive Warnings Apply",
  ]);
  assertIncludesAll(item.cat, ["F/M", "Gen"]);
  assertIncludesAll(item.chars, ['Catherine "Kitty" Bennet', "Jane Bennet"]);
  assertIncludesAll(item.rels, ['Catherine "Kitty" Bennet/Original Male Character(s)']);
  assertIncludesAll(item.tags, ["Kitty Bennet-centric"]);
  assert.ok(item.sm && item.sm.includes("curricle"));
  assert.deepEqual(plainJson(item.ser), {
    name: "The Younger Miss Bennets",
    pos: 2,
    url: "https://archiveofourown.org/series/9910004",
  });
  assert.equal(item.s, null, "bare chapters 22/? does not over-infer work status");
});

const WORK_SUMMARY = "A lamplighter keeps a ledger of every fog that crosses Baker Street.";

function collectSummaryFixture(name, url) {
  const dom = domFromFixture(path.join("ao3-work-summary", name), url);
  const { collectAO3Work } = createCollectorBindings(dom);
  return collectAO3Work();
}

test("collectAO3Work reads the summary from chapter 1's preface", () => {
  const item = collectSummaryFixture(
    "chapter-1.html",
    "https://archiveofourown.org/works/99077201/chapters/990990001",
  );
  assert.equal(item.chn, 1);
  assert.equal(item.sm, WORK_SUMMARY);
});

test("collectAO3Work skips chapter 2+ summaries", () => {
  const item = collectSummaryFixture(
    "chapter-2.html",
    "https://archiveofourown.org/works/99077201/chapters/990990002",
  );
  assert.equal(item.chn, 2);
  assert.equal(item.sm, null, "the work preface has no summary on later chapters");
});

test("collectAO3Work keeps the summary on Entire Work", () => {
  const item = collectSummaryFixture(
    "entire-work.html",
    "https://archiveofourown.org/works/99077201?view_full_work=true",
  );
  assert.equal(item.sm, WORK_SUMMARY, "chapter summaries further down are ignored");
});

test("collectAO3Work keeps summary paragraphs and line breaks", () => {
  const html = loadFixture(path.join("ao3-work-summary", "one-shot.html")).replace(
    "<p>One evening, one lamp, one detective.</p>",
    "<p>Set after the finale, canon-compliant.</p><p>1971 - 1995</p><p>This IS a <em>slow</em>\n   burn.<br>Mostly.</p>",
  );
  const dom = new JSDOM(html, { url: "https://archiveofourown.org/works/99077202", runScripts: "outside-only" });
  const { collectAO3Work } = createCollectorBindings(dom);
  assert.equal(
    collectAO3Work().sm,
    "Set after the finale, canon-compliant.\n\n1971 - 1995\n\nThis IS a slow burn.\nMostly.",
  );
});

test("collectAO3Work reads a one-shot's summary", () => {
  const item = collectSummaryFixture(
    "one-shot.html",
    "https://archiveofourown.org/works/99077202",
  );
  assert.equal(item.sm, "One evening, one lamp, one detective.");
});

const CHAPTER_2_URL = "https://archiveofourown.org/works/99077201/chapters/990990002";

function backfillHarness({ fetchImpl, prefs = {}, turn = () => ({ ok: true }) } = {}) {
  const dom = domFromFixture(path.join("ao3-work-summary", "chapter-2.html"), CHAPTER_2_URL);
  const sent = [];
  const fetchCalls = [];
  const chrome = {
    runtime: {
      onMessage: { addListener() {} },
      sendMessage(message, cb) {
        sent.push(message);
        if (typeof cb === "function") cb(message && message.type === "TRACE_AO3_TURN" ? turn(message) : { ok: true });
      },
      lastError: null,
    },
    storage: { local: { get(keys, cb) { cb({ ...prefs }); } } },
  };
  const fetch = (url, init) => {
    fetchCalls.push({ url, init });
    return fetchImpl(url, init);
  };
  const bindings = createCollectorBindings(dom, { chrome, fetch, scopeStorageContext: false });
  return { ...bindings, sent, fetchCalls, item: bindings.collectAO3Work() };
}

function okHtml(name) {
  const html = loadFixture(path.join("ao3-work-summary", name));
  return () => Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(html) });
}

function okSearchResult(workId, summary) {
  const html = `<ol class="work index group"><li id="work_${workId}" class="work blurb group" role="article">
    <div class="header module"><h4 class="heading"><a href="/works/${workId}">Fog Ledger</a> by <a rel="author" href="/users/a">a</a></h4></div>
    <blockquote class="userstuff summary"><p>${summary}</p></blockquote>
  </li></ol>`;
  return () => Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(html) });
}

test("summary backfill only targets chapter 2+ pages without one", () => {
  const { workSummaryBackfillWorkId, item } = backfillHarness({ fetchImpl: okHtml("chapter-1.html") });
  assert.equal(workSummaryBackfillWorkId(item), "99077201");
  assert.equal(workSummaryBackfillWorkId({ ...item, sm: "Known" }), null, "a page with a work summary needs nothing");
  assert.equal(workSummaryBackfillWorkId({ ...item, chn: 1 }), null, "chapter 1 carries the summary itself");
  assert.equal(workSummaryBackfillWorkId({ ...item, chu: null }), null, "Entire Work has no chapter URL");
  assert.equal(
    workSummaryBackfillWorkId({ ...item, chu: "https://archiveofourown.org/works/99800001/chapters/998000002" }),
    null,
    "the chapter URL must belong to the same work",
  );
  assert.equal(workSummaryBackfillWorkId({ ...item, src: "ffn" }), null);
  assert.equal(workSummaryBackfillWorkId({ ...item, ctx: "listing" }), null);
});

test("summary backfill reports it as the work's first page", () => {
  const { workSummaryBackfillItem, item } = backfillHarness({ fetchImpl: okHtml("chapter-1.html") });
  const out = workSummaryBackfillItem(item, WORK_SUMMARY);
  assert.equal(out.sm, WORK_SUMMARY);
  assert.equal(out.chn, 1);
  assert.equal(out.chu, null);
  assert.equal(out.u, item.u);
  assert.equal(out.t, item.t);
  assert.equal(item.sm, null, "the collected item is not changed");
  assert.equal(item.chn, 2);
});

function subscriptionsPageBindings(fetchImpl) {
  const fetchCalls = [];
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://archiveofourown.org/users/reader/subscriptions",
    runScripts: "outside-only",
  });
  const bindings = createCollectorBindings(dom, {
    fetch: (url, init) => {
      fetchCalls.push({ url, init });
      return fetchImpl(url, init);
    },
  });
  return { ...bindings, fetchCalls };
}

const readForSave = (bindings, workId) =>
  new Promise((resolve) => bindings.readAo3WorkForSave(workId, resolve));

test("bare-link save reads the work from AO3 search by ID", async () => {
  const h = subscriptionsPageBindings(() =>
    Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(loadFixture("ao3_listing.html")) }));
  assert.equal(h.exportedReadAo3WorkForSave, h.readAo3WorkForSave, "the overlay reaches it through one global");
  const item = await readForSave(h, "99100013");
  assert.equal(h.fetchCalls.length, 1);
  assert.equal(h.fetchCalls[0].url, "https://archiveofourown.org/works/search?work_search%5Bquery%5D=id%3A99100013");
  assert.equal(h.fetchCalls[0].init.credentials, "include");
  assert.equal(item.ctx, "listing");
  assert.equal(item.u, "https://archiveofourown.org/works/99100013");
  assert.equal(item.t, "A Second First Impression");
  assert.equal(item.a, "uppercross_walks");
  assert.equal(item.r, "Teen And Up Audiences");
  assert.equal(item.w, 212400);
  assert.equal(item.chn, 1);
  assert.ok(item.fms.length > 0, "fandoms from the listing row");
  assert.ok(item.sm, "summary from the listing row");
});

test("bare-link save skipped when AO3 refuses or has no result", async () => {
  const refused = subscriptionsPageBindings(() => Promise.resolve({ ok: false, status: 429, text: () => Promise.resolve("") }));
  const reasons = [];
  assert.equal(await new Promise((resolve) => refused.readAo3WorkForSave("99100013", (item, reason) => {
    reasons.push(reason);
    resolve(item);
  })), null);
  assert.deepEqual(reasons, ["unavailable"]);
  const listing = subscriptionsPageBindings(() =>
    Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(loadFixture("ao3_listing.html")) }));
  assert.equal(await readForSave(listing, "99077201"), null, "a result for another work is never saved as this one");
  assert.equal(await readForSave(listing, "../login"), null);
  assert.equal(listing.fetchCalls.length, 1, "a malformed ID never reaches AO3");
});

test("summary backfill searches AO3 once and doesn't open the work", async () => {
  const h = backfillHarness({ fetchImpl: okSearchResult("99077201", WORK_SUMMARY) });
  assert.equal(h.maybeBackfillWorkSummary(h.item), true);
  assert.equal(h.maybeBackfillWorkSummary(h.item), false, "a second save of the same work does not fetch again");
  await delay(1_800);
  assert.equal(h.fetchCalls.length, 1);
  assert.equal(h.fetchCalls[0].url, "https://archiveofourown.org/works/search?work_search%5Bquery%5D=id%3A99077201");
  assert.equal(h.fetchCalls[0].init.credentials, "include");
  const broadcasts = h.sent.filter((m) => m && m.type === "TRACE_METADATA_BROADCAST");
  assert.equal(broadcasts.length, 1);
  assert.equal(broadcasts[0].payload.item.sm, WORK_SUMMARY);
  assert.equal(broadcasts[0].payload.item.chn, 1);
  assert.equal(broadcasts[0].payload.item.chu, null);
  assert.equal(h.maybeBackfillWorkSummary(h.item), false, "remembered for the rest of the day");
});

test("packaged scripts never open a work with the reader's session", () => {
  const read = (name) => fs.readFileSync(path.join(__dirname, "..", "Shared (Extension)", "Resources", name), "utf8");
  assert.doesNotMatch(read("collector.js"), /view_adult=true/);
  // background.js is minified, so read the runtime sources it is bundled from.
  const runtimeDir = path.join(__dirname, "..", "src", "extension-runtime");
  const background = fs.readdirSync(runtimeDir).filter((name) => name.endsWith(".mts"))
    .map((name) => fs.readFileSync(path.join(runtimeDir, name), "utf8")).join("\n");
  const opened = background.split("\n").filter((line) => line.includes("view_adult=true"));
  for (const line of opened) assert.match(line, /\?view_adult=true`, "page", "omit"\)/, line.trim());
  if (opened.length > 0) assert.match(background, /if \(credentials === "include" && !mayUseSession\(url\)\) credentials = "omit";/);
});

test("summary backfill waits its turn at AO3 in Safari and hands it back", async () => {
  const takes = [];
  const h = backfillHarness({
    fetchImpl: () => Promise.resolve({ ok: false, status: 429, headers: new Map([["retry-after", "120"]]), text: () => Promise.resolve("") }),
    turn: (message) => {
      if (message.action === "take") takes.push(Date.now());
      return message.action === "take" ? { ok: true, wait: takes.length === 1 ? 300 : 0, turn: true, token: 41 } : { ok: true };
    },
  });
  assert.equal(h.maybeBackfillWorkSummary(h.item), true);
  await delay(1_600);
  assert.equal(h.fetchCalls.length, 0, "not while Keep a Copy has AO3");
  await delay(500);
  assert.equal(takes.length, 2);
  assert.equal(h.fetchCalls.length, 1);
  const gives = h.sent.filter((m) => m && m.type === "TRACE_AO3_TURN" && m.action === "give");
  assert.deepEqual(gives.map(({ token, status, retryAfter }) => ({ token, status, retryAfter })), [{ token: 41, status: 429, retryAfter: "120" }]);
});

test("summary backfill with nobody to ask reads AO3 as before", async () => {
  const h = backfillHarness({ fetchImpl: okSearchResult("99077201", WORK_SUMMARY), turn: () => undefined });
  assert.equal(h.maybeBackfillWorkSummary(h.item), true);
  await delay(1_800);
  assert.equal(h.fetchCalls.length, 1);
  assert.equal(h.sent.filter((m) => m && m.type === "TRACE_AO3_TURN" && m.action === "give").length, 0);
  assert.equal(h.sent.filter((m) => m && m.type === "TRACE_METADATA_BROADCAST").length, 1);
});

test("summary backfill keeps paragraphs from AO3 search", async () => {
  const h = backfillHarness({ fetchImpl: okSearchResult("99077201", "First line.</p><p>Second line.") });
  assert.equal(h.maybeBackfillWorkSummary(h.item), true);
  await delay(1_800);
  const broadcast = h.sent.find((m) => m && m.type === "TRACE_METADATA_BROADCAST");
  assert.equal(broadcast.payload.item.sm, "First line.\n\nSecond line.");
});

test("summary backfill sends nothing when search misses the work", async () => {
  const h = backfillHarness({ fetchImpl: okSearchResult("99800001", WORK_SUMMARY) });
  assert.equal(h.maybeBackfillWorkSummary(h.item), true);
  await delay(1_800);
  assert.equal(h.fetchCalls.length, 1);
  assert.equal(h.sent.filter((m) => m && m.type === "TRACE_METADATA_BROADCAST").length, 0);
});

test("summary backfill respects the metadata setting", async () => {
  const h = backfillHarness({
    fetchImpl: okSearchResult("99077201", WORK_SUMMARY),
    prefs: { prefMetadataImproveEnabled: false },
  });
  h.maybeBackfillWorkSummary(h.item);
  await delay(1_800);
  assert.equal(h.fetchCalls.length, 0);
  assert.equal(h.sent.filter((m) => m && m.type === "TRACE_METADATA_BROADCAST").length, 0);
});

test("summary backfill backs off quietly when AO3 refuses", async () => {
  const h = backfillHarness({
    fetchImpl: () => Promise.resolve({ ok: false, status: 429, text: () => Promise.resolve("") }),
  });
  assert.equal(h.maybeBackfillWorkSummary(h.item), true);
  await delay(1_800);
  assert.equal(h.fetchCalls.length, 1);
  assert.equal(h.sent.filter((m) => m && m.type === "TRACE_METADATA_BROADCAST").length, 0);
  const another = { ...h.item, u: "https://archiveofourown.org/works/99077299", chu: "https://archiveofourown.org/works/99077299/chapters/998000005" };
  assert.equal(h.maybeBackfillWorkSummary(another), false, "no new requests during the back-off");
});

test("summary backfill fails silently when the request throws", async () => {
  const h = backfillHarness({ fetchImpl: () => Promise.reject(new Error("offline")) });
  assert.equal(h.maybeBackfillWorkSummary(h.item), true);
  await delay(1_800);
  assert.equal(h.sent.filter((m) => m && m.type === "TRACE_METADATA_BROADCAST").length, 0);
});

function authorFixtureDom(name, url) {
  return domFromFixture(path.join("ao3-author", name), url);
}

test("collectAO3Work keeps the Anonymous byline as the author", () => {
  const dom = authorFixtureDom("anonymous-work-comments.html", "https://archiveofourown.org/works/99000010");
  const item = createCollectorBindings(dom).collectAO3Work();
  assert.equal(item.t, "The Lamplighter's Ledger");
  assert.equal(item.a, "Anonymous", "the plain-text byline stands in when there is no author link");
  assert.notEqual(item.a, "donwell_abbey", "a commenter's byline is never the author");
});

test("collectAO3Work joins every co-author, pseuds included", () => {
  const dom = authorFixtureDom("co-authored-work.html", "https://archiveofourown.org/works/99000012");
  assert.equal(createCollectorBindings(dom).collectAO3Work().a, "Barton Letters, Ink (donwell_abbey)");
});

test("bookmark blurbs never credit the bookmarker or recipient", () => {
  const dom = authorFixtureDom("anonymous-bookmarks.html", "https://archiveofourown.org/users/Northanger_Reader/bookmarks");
  const items = plainJson(createCollectorBindings(dom).collect().items);
  const anonymous = items.find((i) => i.u.includes("/works/99000011"));
  const coAuthored = items.find((i) => i.u.includes("/works/99000012"));
  assert.equal(anonymous.ctx, "bookmark");
  assert.equal(anonymous.a, "Anonymous");
  assert.equal(coAuthored.a, "Barton Letters, Ink (donwell_abbey)", "every co-author, never the gift recipient");
  assert.ok(items.every((i) => i.a !== "Northanger_Reader" && i.a !== "highbury_post"));
});

test("collection listings keep every co-author and the Anonymous byline", () => {
  const dom = domFromFixture("ao3_collection_listing.html", "https://archiveofourown.org/collections/midwinter_letters_2026/works");
  const items = plainJson(createCollectorBindings(dom).collectAO3Listings());
  const byId = (id) => items.find((i) => i.u.includes("/works/" + id));
  assert.equal(byId("99300001").a, "Anonymous", "never the gift recipient");
  assert.equal(byId("99300002").a, "Barton Letters, Ink (donwell_abbey)");
  assert.equal(byId("99300003").a, "grimpen_mire");
});

test("bookmarks page gives no item the bookmarker as author", () => {
  const dom = domFromFixture("ao3_bookmarks.html", "https://archiveofourown.org/users/Northanger_Reader/bookmarks");
  const items = plainJson(createCollectorBindings(dom).collect().items);
  assert.ok(items.length > 0);
  assert.ok(items.every((i) => i.a !== "norland_park"));
});

test("collectAO3Work emits the chapter URL without query or hash", () => {
  const dom = domFromFixture(
    "ao3_story.html",
    "https://archiveofourown.org/works/99100022/chapters/991000101?show_comments=true#workskin"
  );
  const { collectAO3Work } = createCollectorBindings(dom);
  const item = collectAO3Work();

  assert.equal(item.u, "https://archiveofourown.org/works/99100022");
  assert.equal(item.chu, "https://archiveofourown.org/works/99100022/chapters/991000101");
});

test("collectAO3Work treats Entire Work as the latest chapter", () => {
  const dom = new JSDOM(
    `<!doctype html><html><body>
      <h2 class="title heading">Entire Work</h2>
      <h3 class="byline heading"><a rel="author">Author</a></h3>
      <ul class="required-tags"><li><span title="Complete Work">Complete Work</span></li></ul>
      <dl class="work meta group"><dd class="chapters">3/3</dd></dl>
      <div id="chapters">
        <div class="chapter" id="chapter-101"><div class="userstuff module" role="article">One</div></div>
        <div class="chapter" id="chapter-205"><div class="userstuff module" role="article">Two</div></div>
        <div class="chapter" id="chapter-999"><div class="userstuff module" role="article">Three</div></div>
      </div>
    </body></html>`,
    {
      url: "https://archiveofourown.org/works/99800123?view_full_work=true",
      contentType: "text/html",
      runScripts: "outside-only",
    },
  );
  const { collectAO3Work } = createCollectorBindings(dom);
  const item = collectAO3Work();

  assert.equal(item.chn, 3);
  assert.equal(item.chPub, 3);
  assert.equal(item.cht, 3);
  assert.equal(item.chu, null, "Entire Work does not invent a single-chapter URL");

  dom.window.document.querySelector("#chapter-999").remove();
  assert.equal(
    collectAO3Work().chn,
    2,
    "a partially rendered Entire Work page must not claim the final published chapter",
  );
});

test("Entire Work save sends just chapter 1", () => {
  const dom = new JSDOM(
    `<!doctype html><html><body>
      <h2 class="title heading">Entire Work</h2>
      <h3 class="byline heading"><a rel="author">Author</a></h3>
      <dl class="work meta group"><dd class="chapters">3/3</dd></dl>
      <div id="chapters">
        <div class="chapter" id="chapter-101"><div class="userstuff module" role="article">One</div></div>
        <div class="chapter" id="chapter-205"><div class="userstuff module" role="article">Two</div></div>
        <div class="chapter" id="chapter-999"><div class="userstuff module" role="article">Three</div></div>
      </div>
    </body></html>`,
    {
      url: "https://archiveofourown.org/works/99800124?view_full_work=true",
      contentType: "text/html",
      runScripts: "outside-only",
    },
  );
  const { collect, collectForSave } = createCollectorBindings(dom);

  assert.equal(collect().items[0].chn, 3, "the page reading itself is unchanged");
  const [item] = collectForSave().items;
  assert.equal(item.chn, 1);
  assert.equal(item.chu, null);
  assert.equal(item.chPub, 3, "the posted count still goes with the save");
});

test("a save from one AO3 chapter page keeps that chapter", () => {
  const dom = new JSDOM(
    `<!doctype html><html><body>
      <h2 class="title heading">One Chapter</h2>
      <h3 class="byline heading"><a rel="author">Author</a></h3>
      <dl class="work meta group"><dd class="chapters">2/3</dd></dl>
      <div id="chapters"><div class="chapter" id="chapter-205"><div class="userstuff module" role="article">Two</div></div></div>
      <div id="selected_id"><select><option value="998000101">1. One</option><option value="998000205" selected>2. Two</option></select></div>
    </body></html>`,
    {
      url: "https://archiveofourown.org/works/99800125/chapters/998000205",
      contentType: "text/html",
      runScripts: "outside-only",
    },
  );
  const { collect, collectForSave } = createCollectorBindings(dom);
  assert.deepEqual(collectForSave().items[0].chn, collect().items[0].chn);
});

test("collection is off on pages with password fields", () => {
  const dom = new JSDOM(
    "<!doctype html><html><body><input type='password' name='password'></body></html>",
    {
      url: "https://archiveofourown.org/users/login",
      contentType: "text/html",
      runScripts: "outside-only",
    },
  );
  const { shouldDisableTraceContentScript } = createCollectorBindings(dom);
  assert.equal(shouldDisableTraceContentScript(), true);
});

test("chapter number prefers selected chapter over next link", () => {
  const html = `<!doctype html><html><body>
    <select id="selected_id">
      <option value="998000111">1. Beginning</option>
      <option value="998000222">2. Middle</option>
      <option value="998000456" selected>3. Current chapter</option>
      <option value="998000999">4. Next chapter</option>
    </select>
    <div class="chapter navigation actions">
      <a href="/works/99800123/chapters/998000999">Chapter 4</a>
    </div>
  </body></html>`;
  const dom = new JSDOM(html, {
    url: "https://archiveofourown.org/works/99800123/chapters/998000456",
    contentType: "text/html",
    runScripts: "outside-only",
  });
  const { detectAo3CurrentChapterNumber } = createCollectorBindings(dom);
  assert.equal(detectAo3CurrentChapterNumber(), 3);
});

test("chapter number prefers the option label over its index", () => {
  const html = `<!doctype html><html><body>
    <select id="selected_id">
      <option value="all">Entire Work</option>
      <option value="998000456" selected>10. Current chapter</option>
      <option value="998000789">11. Next chapter</option>
    </select>
  </body></html>`;
  const dom = new JSDOM(html, {
    url: "https://archiveofourown.org/works/99800123/chapters/998000456",
    contentType: "text/html",
    runScripts: "outside-only",
  });
  const { detectAo3CurrentChapterNumber } = createCollectorBindings(dom);
  assert.equal(detectAo3CurrentChapterNumber(), 10);
});

test("chapter number prefers AO3's ordinal over the title", () => {
  const html = `<!doctype html><html><body>
    <select id="selected_id">
      <option value="998000111">11. Chapter 10 - Previous</option>
      <option value="998000456" selected>12. Chapter 11 - Please Move On Good Lord</option>
    </select>
    <div id="chapters">
      <div class="chapter" id="chapter-12">
        <div class="chapter preface group">
          <h3 class="title"><a href="/works/99800123/chapters/998000456">Chapter 12</a>: Chapter 11 - Please Move On Good Lord</h3>
        </div>
      </div>
    </div>
  </body></html>`;
  const dom = new JSDOM(html, {
    url: "https://archiveofourown.org/works/99800123/chapters/998000456",
    contentType: "text/html",
    runScripts: "outside-only",
  });
  const { detectAo3CurrentChapterNumber } = createCollectorBindings(dom);
  assert.equal(detectAo3CurrentChapterNumber(), 12);
});

test("chapter number prefers the container id over the jump menu", () => {
  const html = `<!doctype html><html><body>
    <div id="chapters">
      <div class="chapter" id="chapter-10">
        <div class="chapter preface group">
          <h3 class="title"><a href="/works/99800123/chapters/998000456">Chapter 10</a>: Current</h3>
        </div>
      </div>
    </div>
    <select id="selected_id">
      <option value="all">Entire Work</option>
      <option value="998000010" selected>Current chapter title only</option>
      <option value="998000011">Next chapter title only</option>
    </select>
  </body></html>`;
  const dom = new JSDOM(html, {
    url: "https://archiveofourown.org/works/99800123/chapters/998000456",
    contentType: "text/html",
    runScripts: "outside-only",
  });
  const { detectAo3CurrentChapterNumber } = createCollectorBindings(dom);
  assert.equal(detectAo3CurrentChapterNumber(), 10);
});

test("chapter number matches the URL id before a wrong selection", () => {
  const html = `<!doctype html><html><body>
    <select id="selected_id">
      <option value="all">Entire Work</option>
      <option value="998000456">43. Current chapter</option>
      <option value="998000789" selected>44. Next chapter</option>
    </select>
  </body></html>`;
  const dom = new JSDOM(html, {
    url: "https://archiveofourown.org/works/99800123/chapters/998000456",
    contentType: "text/html",
    runScripts: "outside-only",
  });
  const { detectAo3CurrentChapterNumber } = createCollectorBindings(dom);
  assert.equal(detectAo3CurrentChapterNumber(), 43);
});

test("chapter number infers the ordinal from the AO3 chapter id", () => {
  const html = `<!doctype html><html><body>
    <select id="selected_id">
      <option value="all">Entire Work</option>
      <option value="998000111">Earlier chapter</option>
      <option value="998000456">Current chapter title only</option>
      <option value="998000789" selected>44. Next chapter</option>
    </select>
  </body></html>`;
  const dom = new JSDOM(html, {
    url: "https://archiveofourown.org/works/99800123/chapters/998000456",
    contentType: "text/html",
    runScripts: "outside-only",
  });
  const { detectAo3CurrentChapterNumber } = createCollectorBindings(dom);
  assert.equal(detectAo3CurrentChapterNumber(), 2);
});

test("stable chapter signal is false with only next-chapter state", () => {
  const html = `<!doctype html><html><body>
    <select id="selected_id">
      <option value="all">Entire Work</option>
      <option value="opaque-current-id">43. Current chapter</option>
      <option value="opaque-next-id" selected>44. Next chapter</option>
    </select>
  </body></html>`;
  const dom = new JSDOM(html, {
    url: "https://archiveofourown.org/works/99800123/chapters/998000456",
    contentType: "text/html",
    runScripts: "outside-only",
  });
  const { hasStableAo3ChapterSignal } = createCollectorBindings(dom);
  assert.equal(hasStableAo3ChapterSignal(), false);
});

test("stable chapter signal turns true once the title link matches", () => {
  const html = `<!doctype html><html><body>
    <select id="selected_id">
      <option value="opaque-current-id">43. Current chapter</option>
      <option value="opaque-next-id" selected>44. Next chapter</option>
    </select>
    <div class="chapter preface group">
      <h3 class="title"><a href="/works/99800123/chapters/998000456">Chapter 43</a>: Current</h3>
    </div>
  </body></html>`;
  const dom = new JSDOM(html, {
    url: "https://archiveofourown.org/works/99800123/chapters/998000456",
    contentType: "text/html",
    runScripts: "outside-only",
  });
  const { hasStableAo3ChapterSignal, detectAo3CurrentChapterNumber } = createCollectorBindings(dom);
  assert.equal(hasStableAo3ChapterSignal(), true);
  assert.equal(detectAo3CurrentChapterNumber(), 43);
});

test("shouldDelayAutoTrackUntilVisible waits for hidden documents", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://archiveofourown.org/works/99800123/chapters/998000456",
    contentType: "text/html",
    runScripts: "outside-only",
  });
  const { shouldDelayAutoTrackUntilVisible } = createCollectorBindings(dom);

  dom.window.document.hasFocus = () => false;
  Object.defineProperty(dom.window.document, "visibilityState", {
    configurable: true,
    get() {
      return "hidden";
    },
  });
  assert.equal(shouldDelayAutoTrackUntilVisible(), true);

  Object.defineProperty(dom.window.document, "visibilityState", {
    configurable: true,
    get() {
      return "visible";
    },
  });
  Object.defineProperty(dom.window.document, "prerendering", {
    configurable: true,
    get() {
      return true;
    },
  });
  assert.equal(shouldDelayAutoTrackUntilVisible(), true);

  Object.defineProperty(dom.window.document, "prerendering", {
    configurable: true,
    get() {
      return false;
    },
  });
  assert.equal(shouldDelayAutoTrackUntilVisible(), false);

  Object.defineProperty(dom.window.document, "visibilityState", {
    configurable: true,
    get() {
      return "hidden";
    },
  });
  dom.window.document.hasFocus = () => true;
  assert.equal(shouldDelayAutoTrackUntilVisible(), false);
});

test("storyMetadataFingerprint ignores current chapter progress", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://archiveofourown.org/works/99800123/chapters/998000456",
    contentType: "text/html",
    runScripts: "outside-only",
  });
  const { storyMetadataFingerprint } = createCollectorBindings(dom);

  const base = {
    src: "ao3",
    u: "https://archiveofourown.org/works/99800123",
    t: "Example",
    a: "Author",
    chn: 3,
    cht: 20,
    chPub: 18,
    chars: ["B", "A"],
    tags: ["Slow Burn"],
    sm: "Summary",
  };

  assert.equal(
    storyMetadataFingerprint(base),
    storyMetadataFingerprint({
      ...base,
      chn: 4,
      chu: "https://archiveofourown.org/works/99800123/chapters/998000789",
    }),
  );
});

test("story updates can clear stale auto-track pending state", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://www.fanfiction.net/s/99809001/15/Corrected-Total",
    contentType: "text/html",
    runScripts: "outside-only",
  });
  const { clearStoryOverlayTransientState } = createCollectorBindings(dom);
  const entry = clearStoryOverlayTransientState({
    entryId: "00000000-0000-4000-8000-000000009001",
    status: "READING",
    readerStatus: "READING",
    chapters: { current: 15, total: 15 },
    __traceAutoTrackPending: true,
  });

  assert.equal(entry.__traceAutoTrackPending, undefined);
  assert.equal(entry.status, "READING");
  assert.deepEqual(plainJson(entry.chapters), { current: 15, total: 15 });
});

test("auto-track dedupe lets upgraded chapter URLs through", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://archiveofourown.org/works/99800123/chapters/998000456",
    contentType: "text/html",
    runScripts: "outside-only",
  });
  const { rememberRecentAutoTrack, shouldSkipRecentAutoTrack } =
    createCollectorBindings(dom);
  const base = {
    src: "ao3",
    u: "https://archiveofourown.org/works/99800123",
    t: "Example",
    a: "Author",
    chn: 52,
    cht: 70,
  };

  rememberRecentAutoTrack(base);

  assert.equal(shouldSkipRecentAutoTrack(base), true);
  assert.equal(
    shouldSkipRecentAutoTrack({
      ...base,
      chu: "https://archiveofourown.org/works/99800123/chapters/998000789",
    }),
    false,
  );
});

test("shouldBroadcastMetadata skips repeat chapter navigation", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://archiveofourown.org/works/99800123/chapters/998000456",
    contentType: "text/html",
    runScripts: "outside-only",
  });
  const { shouldBroadcastMetadata, rememberMetadataBroadcast } = createCollectorBindings(dom);

  const chapter3 = {
    src: "ao3",
    u: "https://archiveofourown.org/works/99800123",
    t: "Example",
    a: "Author",
    chn: 3,
    cht: 20,
    chPub: 18,
    chars: ["A", "B"],
    tags: ["Slow Burn"],
    sm: "Summary",
  };
  const chapter4 = { ...chapter3, chn: 4 };

  assert.equal(shouldBroadcastMetadata(chapter3), true);
  rememberMetadataBroadcast(chapter3);
  assert.equal(shouldBroadcastMetadata(chapter4), false);
});

test("shouldBroadcastMetadata rebroadcasts on story-level changes", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://archiveofourown.org/works/99800123/chapters/998000456",
    contentType: "text/html",
    runScripts: "outside-only",
  });
  const { shouldBroadcastMetadata, rememberMetadataBroadcast } = createCollectorBindings(dom);

  const initial = {
    src: "ao3",
    u: "https://archiveofourown.org/works/99800123",
    t: "Example",
    a: "Author",
    chn: 3,
    cht: 20,
    chPub: 18,
    chars: ["A", "B"],
    tags: ["Slow Burn"],
    sm: "Summary",
  };
  const updated = { ...initial, chn: 4, chPub: 19 };

  rememberMetadataBroadcast(initial);
  assert.equal(shouldBroadcastMetadata(updated), true);
});

function createAutoTrackCollectorHarness(response, options = {}) {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://archiveofourown.org/works/99100022",
    contentType: "text/html",
    runScripts: "outside-only",
  });
  const store = {
    authToken: "test-token",
    libraryOverlayCache: { entries: {}, syncVersion: "v0" },
  };
  const sentMessages = [];
  const chrome = {
    runtime: {
      onMessage: { addListener() {} },
      lastError: null,
      sendMessage(message, cb) {
        sentMessages.push(message);
        if (message.type === "TRACE_CAPACITY_RECOVERY_ACKNOWLEDGE") {
          if (typeof cb === "function") cb({ ok: true });
          return;
        }
        if (options.lastError) {
          chrome.runtime.lastError = { message: options.lastError };
          cb();
          chrome.runtime.lastError = null;
          return;
        }
        cb(response);
      },
    },
    storage: {
      local: {
        get(keys, cb) {
          const list = Array.isArray(keys) ? keys : [keys];
          const out = {};
          for (const key of list) {
            if (Object.prototype.hasOwnProperty.call(store, key)) {
              out[key] = store[key];
            }
          }
          cb(out);
        },
        set(value, cb) {
          Object.assign(store, value || {});
          if (options.runStorageSetCallback && typeof cb === "function") cb();
        },
      },
      onChanged: { addListener() {} },
    },
  };
  if (options.userAgent) {
    Object.defineProperty(dom.window.navigator, "userAgent", {
      value: options.userAgent,
      configurable: true,
    });
  }
  const bindings = createCollectorBindings(dom, { chrome });
  return { dom, store, sentMessages, bindings };
}

test("auto-track clears retryable failures and keeps the limit block", () => {
  const failures = [
    undefined,
    { ok: false, error: "auth_expired" },
    { ok: false, error: "free_limit_reached", capacity: { blocked: true, prompt: true } },
    { ok: false, error: "http_503" },
    { ok: false, error: "network_error" },
    { ok: false, error: "auto_track_disabled" },
  ];
  const item = {
    src: "ao3",
    ctx: "story",
    u: "https://archiveofourown.org/works/99100022",
    t: "On the Improvement of Kitty Bennet, Who Was Not Consulted",
    chn: 3,
    cht: 17,
  };

  for (const response of failures) {
    const { dom, store, sentMessages, bindings } =
      createAutoTrackCollectorHarness(response);
    bindings.sendAutoTrackForStory(item);

    assert.equal(
      dom.window.sessionStorage.getItem("trace:auto-track:last") !== null,
      response?.error === "free_limit_reached",
    );
    assert.equal(
      sentMessages.filter((message) => message.type === "TRACE_AUTO_TRACK").length,
      1,
    );
    assert.deepEqual(plainJson(store.libraryOverlayCache.entries), {});
    if (response?.error === "free_limit_reached") {
      const notice = dom.window.document.querySelector("[data-trace-capacity-notice]");
      assert.ok(notice);
      const upgrade = Array.from(notice.querySelectorAll("a")).find((link) =>
        /See Trace Unlimited/i.test(link.textContent || "")
      );
      assert.equal(
        upgrade?.href,
        "https://tracefiction.com/?upgrade=1&source=extension_cap",
      );
      assert.deepEqual(
        plainJson(sentMessages.find((message) =>
          message.type === "TRACE_CAPACITY_RECOVERY_ACKNOWLEDGE"
        )),
        {
          type: "TRACE_CAPACITY_RECOVERY_ACKNOWLEDGE",
          action: "shown",
          surface: "story",
        },
      );
    }
  }
});

test("Free-limit notice shows only when spacing allows", () => {
  const item = {
    src: "ao3",
    ctx: "story",
    u: "https://archiveofourown.org/works/99100022",
    t: "On the Improvement of Kitty Bennet, Who Was Not Consulted",
    chn: 3,
    cht: 17,
  };
  for (const [capacity, shown] of [
    [{ blocked: true, prompt: true }, true],
    [{ blocked: true, prompt: false }, false],
    [undefined, false],
  ]) {
    const { dom, sentMessages, bindings } = createAutoTrackCollectorHarness({
      ok: false,
      error: "free_limit_reached",
      ...(capacity ? { capacity } : {}),
    });
    bindings.sendAutoTrackForStory(item);
    const notice = dom.window.document.querySelector("[data-trace-capacity-notice]");
    assert.equal(Boolean(notice), shown, JSON.stringify(capacity));
    assert.equal(
      sentMessages.some((message) => message.type === "TRACE_CAPACITY_RECOVERY_ACKNOWLEDGE"),
      shown,
    );
  }
});

test("Not now on Library full counts as a dismissal", () => {
  const { dom, sentMessages, bindings } = createAutoTrackCollectorHarness({
    ok: false,
    error: "free_limit_reached",
    capacity: { blocked: true, prompt: true },
  });
  bindings.sendAutoTrackForStory({
    src: "ao3",
    ctx: "story",
    u: "https://archiveofourown.org/works/99100022",
    t: "On the Improvement of Kitty Bennet, Who Was Not Consulted",
    chn: 3,
    cht: 17,
  });
  const notice = dom.window.document.querySelector("[data-trace-capacity-notice]");
  const dismiss = Array.from(notice.querySelectorAll("button")).find((button) =>
    button.textContent === "Not now"
  );
  dismiss.click();
  assert.equal(dom.window.document.querySelector("[data-trace-capacity-notice]"), null);
  assert.deepEqual(
    plainJson(sentMessages.filter((message) => message.type === "TRACE_CAPACITY_RECOVERY_ACKNOWLEDGE")),
    [
      { type: "TRACE_CAPACITY_RECOVERY_ACKNOWLEDGE", action: "shown", surface: "story" },
      { type: "TRACE_CAPACITY_RECOVERY_ACKNOWLEDGE", action: "dismissed", surface: "story" },
    ],
  );
});

test("Library full opens the app on iPhone and iPad or else the site", () => {
  for (const [userAgent, upgradeUrl, manageUrl, target] of [
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
      "traceauth://open?destination=unlimited",
      "traceauth://open?destination=library",
      null,
    ],
    [
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15",
      "https://tracefiction.com/?upgrade=1&source=extension_cap",
      "https://tracefiction.com/",
      "_blank",
    ],
  ]) {
    const { dom, bindings } = createAutoTrackCollectorHarness(
      { ok: false, error: "free_limit_reached", capacity: { blocked: true, prompt: true } },
      { userAgent },
    );
    bindings.sendAutoTrackForStory({
      src: "ao3",
      ctx: "story",
      u: "https://archiveofourown.org/works/99100022",
      t: "On the Improvement of Kitty Bennet, Who Was Not Consulted",
      chn: 3,
      cht: 17,
    });
    const links = Array.from(
      dom.window.document.querySelectorAll("[data-trace-capacity-notice] a"),
    );
    const upgrade = links.find((link) => link.textContent === "See Trace Unlimited");
    const manage = links.find((link) => link.textContent === "Open Library");
    assert.equal(upgrade.getAttribute("href"), upgradeUrl);
    assert.equal(manage.getAttribute("href"), manageUrl);
    assert.equal(upgrade.getAttribute("target"), target);
  }
});

test("auto-track clears dedupe marker when messaging fails", () => {
  const item = {
    src: "ao3",
    ctx: "story",
    u: "https://archiveofourown.org/works/99100022",
    t: "On the Improvement of Kitty Bennet, Who Was Not Consulted",
    chn: 3,
    cht: 17,
  };
  const { dom, store, sentMessages, bindings } =
    createAutoTrackCollectorHarness(undefined, { lastError: "message port closed" });

  bindings.sendAutoTrackForStory(item);

  assert.equal(sentMessages.length, 1);
  assert.equal(dom.window.sessionStorage.getItem("trace:auto-track:last"), null);
  assert.deepEqual(plainJson(store.libraryOverlayCache.entries), {});
});

test("auto-track clears dedupe for ignored senders", () => {
  const item = {
    src: "ao3",
    ctx: "story",
    u: "https://archiveofourown.org/works/99100022",
    t: "On the Improvement of Kitty Bennet, Who Was Not Consulted",
    chn: 3,
    cht: 17,
  };
  const { dom, store, bindings } = createAutoTrackCollectorHarness({
    ok: false,
    error: "ignored_sender",
  });

  bindings.sendAutoTrackForStory(item);

  assert.equal(dom.window.sessionStorage.getItem("trace:auto-track:last"), null);
  assert.deepEqual(plainJson(store.libraryOverlayCache.entries), {});
});

test("auto-track doesn't infer saved from an entryId-only ack", () => {
  const item = {
    src: "ao3",
    ctx: "story",
    u: "https://archiveofourown.org/works/99100022",
    t: "On the Improvement of Kitty Bennet, Who Was Not Consulted",
    chn: 3,
    cht: 17,
  };
  const { dom, store, bindings } = createAutoTrackCollectorHarness({
    ok: true,
    entryId: "00000000-0000-4000-8000-000000285349",
  });

  bindings.sendAutoTrackForStory(item);

  assert.notEqual(dom.window.sessionStorage.getItem("trace:auto-track:last"), null);
  assert.deepEqual(plainJson(store.libraryOverlayCache.entries), {});
});

function createScriptedAutoTrackHarness(replies) {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://archiveofourown.org/works/99100022",
    contentType: "text/html",
    runScripts: "outside-only",
  });
  const store = { authToken: "test-token", libraryOverlayCache: { entries: {}, syncVersion: "v0" } };
  const sentMessages = [];
  const chrome = {
    runtime: {
      onMessage: { addListener() {} },
      lastError: null,
      sendMessage(message, cb) {
        sentMessages.push(message);
        const reply = replies[message.type];
        const next = Array.isArray(reply) ? reply.shift() : reply;
        if (typeof cb === "function") cb(next);
      },
    },
    storage: {
      local: {
        get(keys, cb) {
          const list = Array.isArray(keys) ? keys : [keys];
          const out = {};
          for (const key of list) if (Object.prototype.hasOwnProperty.call(store, key)) out[key] = store[key];
          cb(out);
        },
        set(value, cb) {
          Object.assign(store, value || {});
          if (typeof cb === "function") cb();
        },
      },
      onChanged: { addListener() {} },
    },
  };
  const bindings = createCollectorBindings(dom, { chrome });
  return { dom, sentMessages, bindings };
}

const SCRIPTED_STORY = Object.freeze({
  src: "ao3",
  ctx: "story",
  u: "https://archiveofourown.org/works/99100022",
  t: "On the Improvement of Kitty Bennet, Who Was Not Consulted",
  chn: 1,
  cht: 1,
});
const SCRIPTED_ENTRY_ID = "00000000-0000-4000-8000-000000285349";
const SCRIPTED_SAVED_STATE = Object.freeze({
  workKey: "ao3:99100022",
  status: "saved",
  entryId: SCRIPTED_ENTRY_ID,
  entry: {
    status: "PLANNING",
    readerStatus: "PLANNING",
    canonicalReaderStatus: "SAVED",
    entryId: SCRIPTED_ENTRY_ID,
    chapters: { current: 1, total: 1 },
  },
});

test("an unchecked automatic save is sent once more before failing", async () => {
  const { sentMessages, bindings } = createScriptedAutoTrackHarness({
    TRACE_AUTO_TRACK: [
      { ok: false, error: "unavailable" },
      { ok: true, entryId: SCRIPTED_ENTRY_ID, state: SCRIPTED_SAVED_STATE },
    ],
  });
  bindings.sendAutoTrackForStory({ ...SCRIPTED_STORY });
  const autoTracks = () => sentMessages.filter((message) => message.type === "TRACE_AUTO_TRACK").length;
  assert.equal(autoTracks(), 1);
  const pending = bindings.optimisticStoryPageEntries()["ao3:99100022"];
  assert.equal(pending.__traceAutoTrackError ?? null, null, "no failure is shown before the retry");
  assert.equal(pending.__traceAutoTrackPending, true);
  await delay(1_700);
  assert.equal(autoTracks(), 2);
  const saved = bindings.optimisticStoryPageEntries()["ao3:99100022"];
  assert.equal(saved.__traceAutoTrackError, null);
  assert.equal(saved.entryId, SCRIPTED_ENTRY_ID);
});

test("an unchecked automatic save retries at most once", async () => {
  const { sentMessages, bindings } = createScriptedAutoTrackHarness({
    TRACE_AUTO_TRACK: [{ ok: false, error: "unavailable" }, { ok: false, error: "unavailable" }],
  });
  bindings.sendAutoTrackForStory({ ...SCRIPTED_STORY });
  await delay(1_700);
  assert.equal(sentMessages.filter((message) => message.type === "TRACE_AUTO_TRACK").length, 2);
  assert.equal(bindings.optimisticStoryPageEntries()["ao3:99100022"].__traceAutoTrackError, "unavailable");
});

test("a failed automatic save yields to a later saved check", () => {
  const { sentMessages, bindings } = createScriptedAutoTrackHarness({
    TRACE_AUTO_TRACK: [{ ok: false, error: "http_503" }],
    TRACE_WORK_STATE_GET: [{ ok: true, state: SCRIPTED_SAVED_STATE }],
  });
  bindings.sendAutoTrackForStory({ ...SCRIPTED_STORY });
  assert.equal(bindings.optimisticStoryPageEntries()["ao3:99100022"].__traceAutoTrackError, "http_503");
  bindings.recheckAutoTrackFailureForStory("ao3:99100022");
  assert.equal(sentMessages.filter((message) => message.type === "TRACE_WORK_STATE_GET").length, 1);
  const entry = bindings.optimisticStoryPageEntries()["ao3:99100022"];
  assert.equal(entry.__traceAutoTrackError, null);
  assert.equal(entry.entryId, SCRIPTED_ENTRY_ID);
  bindings.recheckAutoTrackFailureForStory("ao3:99100022");
  assert.equal(
    sentMessages.filter((message) => message.type === "TRACE_WORK_STATE_GET").length,
    1,
    "a page without a failure doesn't ask again",
  );
});

test("an automatic save Trace keeps for later says so quietly and isn't sent again here", async () => {
  const { sentMessages, bindings } = createScriptedAutoTrackHarness({
    TRACE_AUTO_TRACK: [{ ok: false, error: "unavailable", queued: true }],
    TRACE_WORK_STATE_GET: [
      { ok: true, state: null, waitingToSave: true },
      { ok: true, state: SCRIPTED_SAVED_STATE },
    ],
  });
  bindings.sendAutoTrackForStory({ ...SCRIPTED_STORY });
  const waiting = bindings.optimisticStoryPageEntries()["ao3:99100022"];
  assert.equal(waiting.__traceAutoTrackWaiting, true);
  assert.equal(waiting.__traceAutoTrackError, null, "a kept save isn't shown as a failure");
  assert.equal(waiting.__traceAutoTrackPending, false);
  await delay(1_700);
  assert.equal(
    sentMessages.filter((message) => message.type === "TRACE_AUTO_TRACK").length,
    1,
    "the page leaves the retry to Trace",
  );

  // A page opened later learns the save is still waiting.
  bindings.queryBackgroundWorkStateForStory("ao3:99100022");
  assert.equal(bindings.optimisticStoryPageEntries()["ao3:99100022"].__traceAutoTrackWaiting, true);
  // Once Trace has sent it, the next check shows the saved story.
  bindings.recheckAutoTrackFailureForStory("ao3:99100022");
  const saved = bindings.optimisticStoryPageEntries()["ao3:99100022"];
  assert.equal(saved.__traceAutoTrackWaiting, false);
  assert.equal(saved.entryId, SCRIPTED_ENTRY_ID);
});

test("the background clears a waiting save on the page once it's sent or dropped", () => {
  const { sentMessages, bindings } = createScriptedAutoTrackHarness({
    TRACE_AUTO_TRACK: [{ ok: false, error: "unavailable", queued: true }],
  });
  bindings.sendAutoTrackForStory({ ...SCRIPTED_STORY });
  assert.equal(bindings.optimisticStoryPageEntries()["ao3:99100022"].__traceAutoTrackWaiting, true);
  assert.equal(bindings.applyWaitingSaveCleared("ao3:99100022", SCRIPTED_SAVED_STATE), true);
  const saved = bindings.optimisticStoryPageEntries()["ao3:99100022"];
  assert.equal(saved.__traceAutoTrackWaiting, false);
  assert.equal(saved.entryId, SCRIPTED_ENTRY_ID);
  assert.equal(
    sentMessages.filter((sent) => sent.type === "TRACE_WORK_STATE_GET").length,
    0,
    "the page doesn't ask again (asking would start another retry)",
  );
});

test("a dropped save for a story not in the Library clears the page too", () => {
  const { bindings } = createScriptedAutoTrackHarness({
    TRACE_AUTO_TRACK: [{ ok: false, error: "unavailable", queued: true }],
  });
  bindings.sendAutoTrackForStory({ ...SCRIPTED_STORY });
  assert.equal(bindings.applyWaitingSaveCleared("ao3:99100022", null), true);
  const entry = bindings.optimisticStoryPageEntries()["ao3:99100022"];
  assert.equal(entry?.__traceAutoTrackWaiting === true, false);
});

test("only the background can clear this page's waiting save", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "Shared (Extension)", "Resources", "collector.js"), "utf8");
  const start = source.indexOf("function handleCollectorMessage(");
  const handler = source.slice(start, source.indexOf("TRACE_FIRST_TAP_COLLECT", start));
  assert.match(handler, /msg\?\.type === "TRACE_AUTO_TRACK_WAITING_CLEARED"/);
  assert.match(handler, /!sender \|\| !sender\.id \|\| sender\.id !== ext\.runtime\.id \|\| sender\.tab\) return false;/);
  assert.match(handler, /clearedWorkKey !== msg\.workKey\) return false;/);
  assert.match(handler, /applyWaitingSaveCleared\(clearedWorkKey, msg\.state\)/);
});

test("the story handle says \"Will save soon\" when the browser is online but Trace can't be reached", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://archiveofourown.org/works/99100022",
    contentType: "text/html",
    runScripts: "outside-only",
  });
  installCollectorChrome(dom, createChromeMockForHooks());
  dom.window.eval(collectorTestSource(fs.readFileSync(path.join(__dirname, "..", "Shared (Extension)", "Resources", "collector.js"), "utf8")));
  const hooks = dom.window.__traceTestHooks;
  const view = {
    hasAuth: true,
    entry: { status: "READING", readerStatus: "READING", chapters: { current: 2, total: 9 }, __traceAutoTrackWaiting: true },
  };
  assert.equal(dom.window.navigator.onLine, true);
  assert.equal(hooks.storyHandlePresentation(view).label, "Will save soon");
  assert.equal(hooks.handleDisplay(view), "Will save soon");
  dom.window.close();
});

test("the story handle shows a waiting save as \"Will save when online\" when offline", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://archiveofourown.org/works/99100022",
    contentType: "text/html",
    runScripts: "outside-only",
  });
  installCollectorChrome(dom, createChromeMockForHooks());
  dom.window.eval(collectorTestSource(fs.readFileSync(path.join(__dirname, "..", "Shared (Extension)", "Resources", "collector.js"), "utf8")));
  const hooks = dom.window.__traceTestHooks;
  Object.defineProperty(dom.window.navigator, "onLine", { configurable: true, get: () => false });
  const view = {
    hasAuth: true,
    entry: { status: "READING", readerStatus: "READING", chapters: { current: 2, total: 9 }, __traceAutoTrackWaiting: true },
  };
  const presentation = hooks.storyHandlePresentation(view);
  assert.equal(presentation.kind, "waiting");
  assert.equal(presentation.label, "Will save when online");
  assert.equal(presentation.spinner, false);
  assert.equal(hooks.handleDisplay(view), "Will save when online");
  const handle = dom.window.document.createElement("button");
  hooks.applyStoryInlineHandleState(handle, presentation);
  assert.equal(handle.getAttribute("aria-label"), "Trace: Will save when online");
  dom.window.close();
});

test("handle asks to reconnect only previously connected readers", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://archiveofourown.org/works/99100022",
    contentType: "text/html",
    runScripts: "outside-only",
  });
  installCollectorChrome(dom, createChromeMockForHooks());
  dom.window.eval(collectorTestSource(fs.readFileSync(path.join(__dirname, "..", "Shared (Extension)", "Resources", "collector.js"), "utf8")));
  const hooks = dom.window.__traceTestHooks;
  const returning = { hasAuth: false, authState: { state: "reconnect_required", reason: "credential_rejected" } };
  const firstTime = { hasAuth: false, authState: { ...returning.authState, neverConnected: true } };

  assert.equal(hooks.storyHeadline(returning), "Reconnect Trace");
  assert.equal(hooks.handleDisplay(returning), "Reconnect Trace");
  assert.equal(hooks.storyCaption(returning), "Open Trace to reconnect.");

  assert.equal(hooks.storyHeadline(firstTime), "Connect Trace");
  assert.equal(hooks.handleDisplay(firstTime), "Connect Trace");
  assert.doesNotMatch(hooks.storyCaption(firstTime), /reconnect|refresh/i);
  dom.window.close();
});

test("Library-full notices use the app's words", () => {
  const sentence = "Your Library is full, and nothing you’ve saved is removed. To add more, remove a story or get Trace Unlimited.";
  for (const [file, count] of [["collector.js", 2], ["library-overlay.js", 1]]) {
    const source = fs.readFileSync(path.join(__dirname, "..", "Shared (Extension)", "Resources", file), "utf8");
    assert.equal(source.split(sentence).length - 1, count, file);
    assert.doesNotMatch(source, /Make room in Trace, or see Trace Unlimited/, file);
  }
});

test("the story handle never shows a bare Error", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://archiveofourown.org/works/99100022",
    contentType: "text/html",
    runScripts: "outside-only",
  });
  installCollectorChrome(dom, createChromeMockForHooks());
  dom.window.eval(collectorTestSource(fs.readFileSync(path.join(__dirname, "..", "Shared (Extension)", "Resources", "collector.js"), "utf8")));
  const hooks = dom.window.__traceTestHooks;
  for (const error of ["network_error", "unavailable", "http_503", "reconnect_required"]) {
    const view = { hasAuth: true, entry: { __traceAutoTrackError: error } };
    assert.equal(hooks.storyHandlePresentation(view).label, "Not saved");
    assert.equal(hooks.handleDisplay(view), "Not saved");
  }
  assert.notEqual(hooks.handleDisplay({ hasAuth: false, authState: { state: "error" } }), "Error");
  for (const file of ["collector.js", "library-overlay.js"]) {
    const source = fs.readFileSync(path.join(__dirname, "..", "Shared (Extension)", "Resources", file), "utf8");
    assert.doesNotMatch(source, /(?:textContent = |label: |return )"Error"/, file);
  }
  dom.window.close();
});

test("story handle shows and speaks new chapters and the hiatus mark", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://archiveofourown.org/works/99100022",
    contentType: "text/html",
    runScripts: "outside-only",
  });
  installCollectorChrome(dom, createChromeMockForHooks());
  dom.window.eval(collectorTestSource(fs.readFileSync(path.join(__dirname, "..", "Shared (Extension)", "Resources", "collector.js"), "utf8")));
  const hooks = dom.window.__traceTestHooks;
  const drawn = (entry) => {
    const handle = dom.window.document.createElement("button");
    hooks.applyStoryInlineHandleState(handle, hooks.storyHandlePresentation({ hasAuth: true, entry }));
    return handle;
  };
  const caughtUp = {
    status: "CAUGHT_UP",
    readerStatus: "CAUGHT_UP",
    canonicalReaderStatus: "CAUGHT_UP",
    chapters: { current: 12, total: 15 },
  };

  const behind = drawn({ ...caughtUp, catchupState: "BEHIND", newChapterCount: 3 });
  const fresh = behind.querySelector("[data-trace-inline-new-chapters]");
  assert.equal(fresh.textContent, "+3 new");
  assert.match(fresh.getAttribute("style"), /color:\s*var\(--trace-page-ink\)/);
  assert.ok(precedesNode(behind.textContent, "12/15", "+3 new"), "the count follows the fraction");
  assert.equal(behind.getAttribute("aria-label"), "Trace: Caught up, chapter 12 of 15, 3 new chapters");

  const one = drawn({ ...caughtUp, catchupState: "BEHIND", newChapterCount: 1 });
  assert.equal(one.getAttribute("aria-label"), "Trace: Caught up, chapter 12 of 15, 1 new chapter");

  for (const quiet of [
    { ...caughtUp, catchupState: "UP", newChapterCount: 0 },
    { ...caughtUp, catchupState: "BEHIND", newChapterCount: 0 },
    { ...caughtUp, catchupState: "BEHIND" },
  ]) {
    const handle = drawn(quiet);
    assert.equal(handle.querySelector("[data-trace-inline-new-chapters]"), null);
    assert.equal(handle.getAttribute("aria-label"), "Trace: Caught up, chapter 12 of 15");
  }

  const hiatus = drawn({
    status: "READING",
    readerStatus: "READING",
    chapters: { current: 17, total: 52 },
    workMark: { kind: "hiatus", challenge: { kind: "chapter-count-changed", chapterDelta: 2 } },
  });
  assert.equal(hiatus.querySelector("[data-trace-inline-work-mark-challenge]").textContent, "+2 new");
  assert.doesNotMatch(hiatus.textContent, /\+2 ch\b/);
  assert.equal(
    hiatus.getAttribute("aria-label"),
    "Trace: Reading, chapter 17 of 52, marked on hiatus, 2 new chapters since you marked it",
  );

  const both = drawn({
    status: "CAUGHT_UP",
    readerStatus: "CAUGHT_UP",
    chapters: { current: 17, total: 52 },
    catchupState: "BEHIND",
    newChapterCount: 3,
    workMark: { kind: "abandoned", challenge: { kind: "chapter-count-changed", chapterDelta: 2 } },
  });
  assert.equal(both.querySelector("[data-trace-inline-new-chapters]").textContent, "+3 new");
  assert.equal(both.querySelector("[data-trace-inline-work-mark-challenge]"), null, "one count, not two");
  assert.equal(both.getAttribute("aria-label"), "Trace: Caught up, chapter 17 of 52, 3 new chapters, marked abandoned");

  const finished = drawn({
    status: "FINISHED",
    readerStatus: "FINISHED",
    chapters: { current: 12, total: 13 },
    catchupState: "BEHIND",
    newChapterCount: 1,
  });
  assert.equal(finished.querySelector("[data-trace-inline-new-chapters]").textContent, "+1 new");

  // Partway through, the chapters after your place are unread, not new:
  // the fraction already says how many are left.
  for (const status of ["READING", "PAUSED", "DROPPED"]) {
    const partway = drawn({
      status,
      readerStatus: status,
      chapters: { current: 3, total: 52 },
      catchupState: "BEHIND",
      newChapterCount: 49,
    });
    assert.equal(partway.querySelector("[data-trace-inline-new-chapters]"), null, status);
    assert.doesNotMatch(partway.getAttribute("aria-label"), /new chapter/, status);
  }
  dom.window.close();
});

test("story handle shows no new chapters on a saved story", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://archiveofourown.org/works/99100023",
    contentType: "text/html",
    runScripts: "outside-only",
  });
  installCollectorChrome(dom, createChromeMockForHooks());
  dom.window.eval(collectorTestSource(fs.readFileSync(path.join(__dirname, "..", "Shared (Extension)", "Resources", "collector.js"), "utf8")));
  const hooks = dom.window.__traceTestHooks;
  const drawn = (entry) => {
    const handle = dom.window.document.createElement("button");
    hooks.applyStoryInlineHandleState(handle, hooks.storyHandlePresentation({ hasAuth: true, entry }));
    return handle;
  };

  // Saved but not started: the server counts every chapter after "no place"
  // as new, which isn't news the moment the story is saved.
  for (const status of ["SAVED", "PLANNING"]) {
    const justSaved = drawn({
      status,
      readerStatus: status,
      chapters: { current: 0, total: 20 },
      catchupState: "BEHIND",
      newChapterCount: 20,
    });
    assert.equal(justSaved.querySelector("[data-trace-inline-new-chapters]"), null);
    assert.doesNotMatch(justSaved.textContent, /new/i);
    assert.equal(justSaved.getAttribute("aria-label"), "Trace: Saved to your Library");
  }

  const savedWithPlace = drawn({
    status: "SAVED",
    readerStatus: "SAVED",
    canonicalReaderStatus: "SAVED",
    chapters: { current: 3, total: 20 },
    catchupState: "BEHIND",
    newChapterCount: 17,
  });
  assert.equal(savedWithPlace.querySelector("[data-trace-inline-new-chapters]"), null);
  assert.equal(savedWithPlace.getAttribute("aria-label"), "Trace: Saved to your Library, chapter 3 of 20");

  // A hiatus mark's own count is news since the reader marked it, so it stays.
  const marked = drawn({
    status: "SAVED",
    readerStatus: "SAVED",
    chapters: { current: 0, total: 20 },
    catchupState: "BEHIND",
    newChapterCount: 20,
    workMark: { kind: "hiatus", challenge: { kind: "chapter-count-changed", chapterDelta: 2 } },
  });
  assert.equal(marked.querySelector("[data-trace-inline-new-chapters]"), null);
  assert.equal(marked.querySelector("[data-trace-inline-work-mark-challenge]").textContent, "+2 new");
  dom.window.close();
});

function precedesNode(text, first, second) {
  const a = text.indexOf(first);
  const b = text.indexOf(second);
  return a >= 0 && b > a;
}

test("saved handle names its chapter like the popup sheet", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://archiveofourown.org/works/99100022",
    contentType: "text/html",
    runScripts: "outside-only",
  });
  installCollectorChrome(dom, createChromeMockForHooks());
  dom.window.eval(collectorTestSource(fs.readFileSync(path.join(__dirname, "..", "Shared (Extension)", "Resources", "collector.js"), "utf8")));
  const hooks = dom.window.__traceTestHooks;
  const saved = (chapters) => ({
    hasAuth: true,
    entry: { status: "PLANNING", readerStatus: "PLANNING", canonicalReaderStatus: "SAVED", chapters },
  });
  const drawn = (view) => {
    const handle = dom.window.document.createElement("button");
    hooks.applyStoryInlineHandleState(handle, hooks.storyHandlePresentation(view));
    return handle;
  };

  for (const [chapters, label, spoken] of [
    [{ current: 31, total: null }, "Saved · Chapter 31", "Trace: Saved to your Library, chapter 31"],
    [{ current: 31, total: 40 }, "Saved · Chapter 31 of 40", "Trace: Saved to your Library, chapter 31 of 40"],
  ]) {
    const view = saved(chapters);
    assert.equal(hooks.storyHandlePresentation(view).label, label);
    assert.equal(hooks.handleDisplay(view), label);
    const handle = drawn(view);
    assert.equal(handle.textContent, label);
    assert.equal(handle.getAttribute("aria-label"), spoken);
    assert.equal(handle.getAttribute("data-trace-story-handle-state"), "status");
    assert.equal(handle.getAttribute("data-trace-story-status"), "SAVED");
    assert.ok(handle.querySelector("svg"), "the chevron still follows the label");
  }

  for (const chapters of [undefined, null, { current: null, total: 12 }, { current: 0, total: 12 }]) {
    const view = saved(chapters);
    assert.equal(hooks.storyHandlePresentation(view).label, "Saved");
    assert.equal(hooks.handleDisplay(view), "Saved");
    const handle = drawn(view);
    assert.equal(handle.textContent, "Saved");
    assert.equal(handle.getAttribute("aria-label"), "Trace: Saved to your Library");
  }

  const reading = { hasAuth: true, entry: { canonicalReaderStatus: "READING", chapters: { current: 2, total: 28 } } };
  assert.equal(hooks.storyHandlePresentation(reading).label, "Reading");
  assert.equal(hooks.storyHandlePresentation(reading).progress, "2/28");
  dom.window.close();
});

function createChromeMockForHooks() {
  return {
    runtime: { onMessage: { addListener() {} }, lastError: null, sendMessage() {} },
    storage: {
      local: { get(_keys, cb) { cb({}); }, set(_value, cb) { if (typeof cb === "function") cb(); } },
      onChanged: { addListener() {} },
    },
  };
}

test("chapter number prefers the visible chapter heading", () => {
  const html = `<!doctype html><html><body>
    <div id="chapters">
      <div class="chapter preface group">
        <h3 class="title">Chapter 42: Chapter 42</h3>
      </div>
    </div>
  </body></html>`;
  const dom = new JSDOM(html, {
    url: "https://archiveofourown.org/works/99800123/chapters/998000456",
    contentType: "text/html",
    runScripts: "outside-only",
  });
  const { detectAo3CurrentChapterNumber } = createCollectorBindings(dom);
  assert.equal(detectAo3CurrentChapterNumber(), 42);
});

test("collectAO3Listings keeps a blurb summary's paragraphs apart", () => {
  const html = `<!doctype html><html><body>
  <li id="work_99999992" class="work blurb group" role="article">
    <div class="header module">
      <h4 class="heading"><a href="/works/99999992">Two paragraphs</a></h4>
    </div>
    <blockquote class="userstuff summary"><p>canon-compliant.</p><p>1971 - 1995</p></blockquote>
  </li></body></html>`;
  const dom = new JSDOM(html, {
    url: "https://archiveofourown.org/tags/Example/works",
    contentType: "text/html",
    runScripts: "outside-only",
  });
  const { collectAO3Listings } = createCollectorBindings(dom);
  assert.equal(collectAO3Listings()[0].sm, "canon-compliant.\n\n1971 - 1995");
});

test("collectAO3Listings reads warnings from symbol titles", () => {
  const html = `<!doctype html><html><body>
  <li id="work_99999991" class="work blurb group" role="article">
    <div class="header module">
      <h4 class="heading"><a href="/works/99999991">Symbol-only blurbs</a></h4>
    </div>
    <ul class="required-tags">
      <li><span class="rating-explicit rating" title="Explicit"><span class="text">Explicit</span></span></li>
      <li><span class="warning-yes warnings" title="Graphic Depictions Of Violence, Major Character Death"><span class="text">Graphic Depictions Of Violence, Major Character Death</span></span></li>
    </ul>
  </li></body></html>`;
  const dom = new JSDOM(html, {
    url: "https://archiveofourown.org/tags/Example/works",
    contentType: "text/html",
    runScripts: "outside-only",
  });
  const { collectAO3Listings } = createCollectorBindings(dom);
  const items = collectAO3Listings();
  assert.equal(items.length, 1);
  assert.equal(items[0].u, "https://archiveofourown.org/works/99999991");
  assertIncludesAll(items[0].wrn, [
    "Graphic Depictions Of Violence",
    "Major Character Death",
  ]);
});

test("collectAO3Listings reads the first blurb and the Kitty Bennet row", () => {
  const dom = domFromFixture(
    "ao3_listing.html",
    "https://archiveofourown.org/tags/Hurt*s*Comfort/works"
  );
  const { collectAO3Listings } = createCollectorBindings(dom);
  const items = collectAO3Listings();
  assert.ok(items.length >= 3);

  const first = items.find((r) => r.u.includes("/works/99100013"));
  assert.ok(first);
  assert.equal(first.t, "A Second First Impression");
  assert.equal(first.ctx, "listing");
  assert.equal(first.a, "uppercross_walks");
  assert.equal(first.r, "Teen And Up Audiences");
  assert.equal(first.s, "wip");
  assert.equal(first.l, "English");
  assert.equal(first.w, 212400);
  assert.equal(first.k, 9874);
  assert.equal(first.h, 301552);
  assert.equal(first.bk, 2410);
  assert.equal(first.cc, 3977);
  assert.equal(first.chn, 1, "legacy chn stays 1 for auto-track compat");
  assert.equal(first.chPub, 41, "AO3 published count for import UI");
  assert.equal(first.cht, 90);
  assert.equal(first.pub, null);
  assert.equal(first.upd, "30 Oct 2026");
  assertIncludesAll(first.wrn, ["No Archive Warnings Apply"]);
  assertIncludesAll(first.cat, ["F/M"]);
  assert.ok(first.sm && first.sm.includes("Meryton assembly"));

  const kitty = items.find((r) => r.u.includes("/works/99100022"));
  assert.ok(kitty);
  assert.equal(kitty.t, "On the Improvement of Kitty Bennet, Who Was Not Consulted");
  assert.equal(kitty.ctx, "listing");
  assert.equal(kitty.a, "pemberley_pages");
  assert.equal(kitty.k, 4931);
  assert.equal(kitty.h, 88407);
  assert.equal(kitty.bk, 812);
  assert.equal(kitty.cc, 1206);
  assert.equal(kitty.w, 74310);
  assert.equal(kitty.chn, 1, "legacy chn stays 1");
  assert.equal(kitty.chPub, 22);
  assert.equal(kitty.cht, null, "22/? preserves unknown planned total");
  assertIncludesAll(kitty.wrn, [
    "Creator Chose Not To Use Archive Warnings",
    "No Archive Warnings Apply",
  ]);
  assertIncludesAll(kitty.cat, ["F/M", "Gen"]);
  assert.deepEqual(plainJson(kitty.ser), {
    name: "The Younger Miss Bennets",
    pos: 2,
    url: "https://archiveofourown.org/series/9910004",
  });
});

test("collectFFNStory desktop reads a one-shot as one chapter", () => {
  const html = loadFixture("ffn_story.html").replace(/Chapters:\s*31\s*-\s*/, "");
  const dom = new JSDOM(html, {
    url: "https://www.fanfiction.net/s/99200022/1/The-Adventure-of-the-Repeated-Tuesday",
    contentType: "text/html",
    runScripts: "outside-only",
  });
  const { collectFFNStory } = createCollectorBindings(dom);
  const item = collectFFNStory();

  assert.equal(item.chn, 1);
  assert.equal(item.cht, 1);
});

test("collectFFNStory desktop (ffn_story.html)", () => {
  const dom = domFromFixture(
    "ffn_story.html",
    "https://www.fanfiction.net/s/99200022/1/The-Adventure-of-the-Repeated-Tuesday"
  );
  const { collectFFNStory } = createCollectorBindings(dom);
  const item = collectFFNStory();

  assert.equal(item.src, "ffn");
  assert.equal(item.ctx, "story");
  assert.equal(item.u, "https://www.fanfiction.net/s/99200022/");
  assert.equal(item.t, "The Adventure of the Repeated Tuesday");
  assert.equal(item.a, "grimpen_mire");
  assert.equal(item.r, "T");
  assert.equal(item.l, "English");
  assert.equal(item.w, 142880);
  assert.equal(item.chn, 1);
  assert.equal(item.cht, 31);
  assert.equal(item.rev, 1184);
  assert.equal(item.fav, 3402);
  assert.equal(item.fol, 2718);
  assert.equal(item.gen, "Mystery/Friendship");
  assert.equal(item.pub, "1694510591");
  assert.equal(item.upd, "1709389391");
  assert.equal(item.cmp, "complete");
  assert.deepEqual(plainJson(item.fms), ["Sherlock Holmes"]);
  assert.deepEqual(plainJson(item.chars), [
    "Sherlock H.",
    "Dr. John W.",
    "Mrs. Hudson",
    "G. Lestrade",
  ]);
  assert.deepEqual(plainJson(item.rels), ["Sherlock H./Dr. John W."]);
  assert.ok(item.sm && item.sm.includes("same Tuesday"));
});

test("FFN desktop fandom fallback strips the decorated title", () => {
  const html = `<!doctype html><html><head>
    <title>Fanfic: A New Player In The Force Ch 1, Star Wars | FanFiction</title>
  </head><body>
    <div id="profile_top">
      <b class="xcontrast_txt">A New Player In The Force</b>
      <a href="/u/99800001/tester">tester</a>
      <span class="xgray xcontrast_txt">
        Rated: Fiction T - English - Adventure - Chapters: 5 - Words: 12,345
      </span>
      <div class="xcontrast_txt">A summary that is definitely long enough for extraction.</div>
    </div>
  </body></html>`;
  const dom = new JSDOM(html, {
    url: "https://www.fanfiction.net/s/99734567/1/A-New-Player-In-The-Force",
    contentType: "text/html",
    runScripts: "outside-only",
  });
  const { collectFFNStory } = createCollectorBindings(dom);
  const item = collectFFNStory();

  assert.equal(item.t, "A New Player In The Force");
  assert.deepEqual(plainJson(item.fms), ["Star Wars"]);
});

test("FFN desktop story summary drops Trace controls", () => {
  const html = `<!doctype html><html><body>
    <div id="profile_top">
      <b class="xcontrast_txt">Button Spillover</b>
      <a href="/u/99800001/tester">tester</a>
      <div class="xcontrast_txt">
        This is the actual FanFiction.net story description and it should remain clean.
        <button data-trace-story-handle="1">Add to Trace</button>
        <button data-trace-hidden-action="hide">Hide</button>
      </div>
      <span class="xgray xcontrast_txt">
        Rated: Fiction T - English - Adventure - Chapters: 5 - Words: 12,345
      </span>
    </div>
  </body></html>`;
  const dom = new JSDOM(html, {
    url: "https://www.fanfiction.net/s/99734567/1/Button-Spillover",
    contentType: "text/html",
    runScripts: "outside-only",
  });
  const { collectFFNStory } = createCollectorBindings(dom);
  const item = collectFFNStory();

  assert.equal(
    item.sm,
    "This is the actual FanFiction.net story description and it should remain clean."
  );
  assert.ok(!item.sm.includes("Add to Trace"));
  assert.ok(!item.sm.includes("Hide"));
});

test("collectFFNListings desktop reads a story row", () => {
  const dom = domFromFixture(
    "ffn_listing.html",
    "https://www.fanfiction.net/book/Pride-and-Prejudice/"
  );
  const { collectFFNListings } = createCollectorBindings(dom);
  const items = collectFFNListings();
  assert.ok(items.length >= 1);
  const row = items[0];
  assert.equal(row.src, "ffn");
  assert.equal(row.ctx, "listing");
  assert.equal(
    row.u,
    "https://www.fanfiction.net/s/99200049/1/A-Second-First-Impression"
  );
  assert.equal(row.t, "A Second First Impression");
  assert.equal(row.a, "uppercross_walks");
  assert.equal(row.r, "T");
  assert.equal(row.l, "English");
  assert.equal(row.w, 212400);
  assert.equal(row.chn, 1);
  assert.equal(row.cht, 41);
  assert.equal(row.rev, 4902);
  assert.equal(row.fav, 7719);
  assert.equal(row.fol, 9864);
  assert.equal(row.gen, "Romance/Angst");
  assert.equal(row.pub, "1704705791");
  assert.equal(row.upd, "1793370191");
  assert.equal(row.cmp, null, "no 'Status: Complete' in meta → null");
  assert.deepEqual(plainJson(row.fms), ["Pride and Prejudice"]);
  assert.ok(row.sm && row.sm.includes("Meryton"));
  assert.deepEqual(plainJson(row.chars), [
    "Elizabeth B.",
    "Fitzwilliam D.",
    "Jane B.",
    "Charlotte L.",
  ]);
  assert.deepEqual(plainJson(row.rels), []);
});

test("FFN listing reads the pairing from the gray line", () => {
  const dom = domFromFixture(
    "ffn_listing.html",
    "https://www.fanfiction.net/book/Pride-and-Prejudice/"
  );
  const { collectFFNListings } = createCollectorBindings(dom);
  const items = collectFFNListings();
  const row = items.find((i) => i.t === "Letters from Netherfield");
  assert.ok(row);
  assert.deepEqual(plainJson(row.chars), ["Elizabeth B.", "Fitzwilliam D."]);
  assert.deepEqual(plainJson(row.rels), ["Elizabeth B./Fitzwilliam D."]);
});

test("FFN listing row summary drops Trace controls", () => {
  const html = `<!doctype html><html><body>
    <div id="content_wrapper_inner">
      <div class="z-list zhover zpointer">
        <a class="stitle" href="/s/99754321/1/Button-Spillover">Button Spillover</a>
        by <a href="/u/99800001/tester">tester</a>
        <div class="z-indent">
          This is the real listing description that should be imported without controls.
          <span data-trace-quick-add-wrap="1"><button data-trace-quick-add="ffn:99754321">Add to Trace</button></span>
          <button data-trace-hidden-action="hide">Hide</button>
          <div class="z-padtop2 xgray">Rated: Fiction T - English - Adventure - Words: 12,345</div>
        </div>
      </div>
    </div>
  </body></html>`;
  const dom = new JSDOM(html, {
    url: "https://www.fanfiction.net/book/Example/",
    contentType: "text/html",
    runScripts: "outside-only",
  });
  const { collectFFNListings } = createCollectorBindings(dom);
  const [item] = collectFFNListings();

  assert.equal(
    item.sm,
    "This is the real listing description that should be imported without controls."
  );
  assert.ok(!item.sm.includes("Add to Trace"));
  assert.ok(!item.sm.includes("Hide"));
});

test("listing refresh keeps only tracked FFN rows", () => {
  const html = `<!doctype html><html><body>
    <div id="content_wrapper_inner">
      <div class="z-list zhover zpointer">
        <a class="stitle" href="/s/99754321/1/Tracked-Story">Tracked Story</a>
        by <a href="/u/99800001/tester">tester</a>
        <div class="z-indent">
          The listing summary that should enrich an existing library entry.
          <div class="z-padtop2 xgray">
            Rated: Fiction T - English - Adventure - Chapters: 7 - Words: 12,345 - Updated: Jan 2 - Published: Jan 1 - [Harry P., Hermione G.] - Complete
          </div>
        </div>
      </div>
      <div class="z-list zhover zpointer">
        <a class="stitle" href="/s/99711111/1/Untracked-Story">Untracked Story</a>
        by <a href="/u/99800002/other">other</a>
        <div class="z-indent">
          This untracked listing row must not be submitted.
          <div class="z-padtop2 xgray">Rated: Fiction K - English - Words: 999</div>
        </div>
      </div>
    </div>
  </body></html>`;
  const dom = new JSDOM(html, {
    url: "https://www.fanfiction.net/book/Example/",
    contentType: "text/html",
    runScripts: "outside-only",
  });
  const { collectTrackedListingMetadataRefreshItems } = createCollectorBindings(dom);

  const items = collectTrackedListingMetadataRefreshItems({
    "ffn:99754321": { status: "READING" },
  });

  assert.equal(items.length, 1);
  assert.deepEqual(plainJson(items[0]), {
    source: "ffn",
    sourceStoryId: "99754321",
    url: "https://www.fanfiction.net/s/99754321/1/Tracked-Story",
    title: "Tracked Story",
    author: "tester",
    summary: "The listing summary that should enrich an existing library entry.",
    chapters: 7,
    words: 12345,
    status: "complete",
    updatedAt: "Jan 2",
    publishedAt: "Jan 1",
    rating: "T",
    language: "English",
    characters: ["Harry P.", "Hermione G."],
    relationships: ["Harry P./Hermione G."],
    genre: "Adventure",
  });
});

test("listing refresh dedupes repeated submissions", () => {
  const html = `<!doctype html><html><body>
    <div id="content_wrapper_inner">
      <div class="z-list zhover zpointer">
        <a class="stitle" href="/s/99754321/1/Tracked-Story">Tracked Story</a>
        by <a href="/u/99800001/tester">tester</a>
        <div class="z-indent">
          The listing summary that should be sent once per page fingerprint.
          <div class="z-padtop2 xgray">Rated: Fiction T - English - Words: 12,345</div>
        </div>
      </div>
    </div>
  </body></html>`;
  const dom = new JSDOM(html, {
    url: "https://www.fanfiction.net/book/Example/",
    contentType: "text/html",
    runScripts: "outside-only",
  });
  const sentMessages = [];
  const chrome = {
    runtime: {
      onMessage: { addListener() {} },
      sendMessage(message) {
        sentMessages.push(message);
      },
      lastError: null,
    },
    storage: {
      local: {
        get(_keys, cb) {
          cb({
            authToken: "test-token",
            libraryOverlayCache: {
              entries: {
                "ffn:99754321": { status: "READING" },
              },
            },
          });
        },
      },
      onChanged: { addListener() {} },
    },
  };
  const { sendListingMetadataRefreshForTrackedItems } = createCollectorBindings(dom, { chrome });

  sendListingMetadataRefreshForTrackedItems(0);
  sendListingMetadataRefreshForTrackedItems(0);

  assert.equal(sentMessages.length, 1);
  assert.equal(sentMessages[0].type, "TRACE_LIBRARY_METADATA_REFRESH");
  assert.deepEqual(plainJson(sentMessages[0].payload.items), [
    {
      source: "ffn",
      sourceStoryId: "99754321",
      url: "https://www.fanfiction.net/s/99754321/1/Tracked-Story",
      title: "Tracked Story",
      author: "tester",
      summary: "The listing summary that should be sent once per page fingerprint.",
      words: 12345,
      rating: "T",
      language: "English",
    },
  ]);
});

test("listing refresh picks tracked rows by account", () => {
  const html = `<!doctype html><html><body>
    <div id="content_wrapper_inner">
      <div class="z-list zhover zpointer">
        <a class="stitle" href="/s/99754321/1/Tracked-Story">Tracked Story</a>
        by <a href="/u/99800001/tester">tester</a>
        <div class="z-indent">
          Tracked summary.
          <div class="z-padtop2 xgray">Rated: Fiction T - English - Words: 12,345</div>
        </div>
      </div>
      <div class="z-list zhover zpointer">
        <a class="stitle" href="/s/99799999/1/Untracked-Story">Untracked Story</a>
        by <a href="/u/99800002/tester">tester</a>
        <div class="z-indent">Untracked summary.</div>
      </div>
    </div>
  </body></html>`;
  const dom = new JSDOM(html, {
    url: "https://www.fanfiction.net/book/Example/",
    contentType: "text/html",
    runScripts: "outside-only",
  });
  const sentMessages = [];
  let storageReads = 0;
  const chrome = {
    runtime: {
      onMessage: { addListener() {} },
      sendMessage(message, callback) {
        sentMessages.push(message);
        if (message.type === "TRACE_ACCOUNT_PROJECTION_GET") {
          callback({
            ok: true,
            projection: {
              entries: {
                "ffn:99754321": { status: "READING" },
              },
              workPreferences: {},
              syncVersion: "2026-07-20T12:00:00.000Z",
            },
          });
        }
      },
      lastError: null,
    },
    storage: {
      local: {
        get() {
          storageReads += 1;
        },
      },
      onChanged: { addListener() {} },
    },
  };
  const { sendListingMetadataRefreshForTrackedItems } = createCollectorBindings(
    dom,
    { chrome, sessionMode: "kernel" },
  );

  sendListingMetadataRefreshForTrackedItems(0);

  assert.equal(storageReads, 0);
  assert.equal(sentMessages.length, 2);
  assert.deepEqual(plainJson(sentMessages[0]), {
    type: "TRACE_ACCOUNT_PROJECTION_GET",
    workKeys: ["ffn:99754321", "ffn:99799999"],
  });
  assert.equal(sentMessages[1].type, "TRACE_LIBRARY_METADATA_REFRESH");
  assert.deepEqual(
    plainJson(sentMessages[1].payload.items.map((item) => item.sourceStoryId)),
    ["99754321"],
  );
});

test("parseFFNMeta reads characters after Published", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://www.fanfiction.net/book/Pride-and-Prejudice/",
  });
  const { parseFFNMeta } = createCollectorBindings(dom);
  const meta =
    "Rated: T - English - Romance/Angst - Chapters: 41 - Words: 212,400 - Reviews: 4902 - Favs: 7,719 - Follows: 9,864 - Updated: Oct 30 - Published: Jan 8, 2024 - Elizabeth B., Fitzwilliam D., Jane B., Charlotte L.";
  const p = parseFFNMeta(meta, "");
  assert.deepEqual(plainJson(p.chars), [
    "Elizabeth B.",
    "Fitzwilliam D.",
    "Jane B.",
    "Charlotte L.",
  ]);
  assert.deepEqual(plainJson(p.rels), []);
});

test("parseFFNMeta reads bracket pairings after Published", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://www.fanfiction.net/s/99800001/1/x",
  });
  const { parseFFNMeta } = createCollectorBindings(dom);
  const meta =
    "Rated: K+ - English - Chapters: 23 - Words: 61,980 - Published: Feb 11, 2024 - [Elizabeth B., Fitzwilliam D.] - Complete";
  const p = parseFFNMeta(meta, "");
  assert.deepEqual(plainJson(p.chars), ["Elizabeth B.", "Fitzwilliam D."]);
  assert.deepEqual(plainJson(p.rels), ["Elizabeth B./Fitzwilliam D."]);
});

test("collectFFNStory mobile delegates to collectFFNStoryMobile", () => {
  const dom = domFromFixture(
    "ffn_story_mobile.html",
    "https://m.fanfiction.net/s/99200022/1/The-Adventure-of-the-Repeated-Tuesday"
  );
  const { collectFFNStory } = createCollectorBindings(dom);
  const item = collectFFNStory();

  assert.equal(item.src, "ffn");
  assert.equal(item.u, "https://www.fanfiction.net/s/99200022/");
  assert.equal(item.t, "The Adventure of the Repeated Tuesday");
  assert.equal(item.a, "grimpen_mire");
  assert.equal(item.r, "T");
  assert.equal(item.l, "English");
  assert.equal(item.w, 142000);
  assert.equal(item.chn, 1);
  assert.equal(item.cht, 31, "inferred from 'Ch 1 of 31' on page");
  assert.equal(item.rev, 1184, "from review link");
  assert.equal(item.fav, 3000);
  assert.equal(item.fol, 2000);
  assert.equal(item.gen, "Mystery/Friendship");
  assert.equal(item.pub, "1694510591");
  assert.equal(item.upd, "1709389391");
  assert.deepEqual(plainJson(item.fms), ["Sherlock Holmes"]);
  assert.deepEqual(plainJson(item.chars), [
    "Sherlock H.",
    "Dr. John W.",
    "Mrs. Hudson",
    "G. Lestrade",
  ]);
  assert.deepEqual(plainJson(item.rels), ["Sherlock H./Dr. John W."]);
});

const FFN_STORY_ID = "99200022";
const FFN_DESKTOP_FACTS = /<span class="xgray xcontrast_txt"[\s\S]*?id: 99200022\s*<\/span>/;
const FFN_PHONE_FACTS = /Rated: T, English, Mystery[\s\S]*?(?=<hr)/;

function ffnDesktopPage(facts, { summary, title } = {}) {
  let html = loadFixture("ffn_story.html");
  assert.match(html, FFN_DESKTOP_FACTS);
  if (facts !== undefined) html = html.replace(FFN_DESKTOP_FACTS, () => facts);
  if (summary !== undefined) html = html.replace(/Holmes wakes on the same Tuesday[^<]*/, () => summary);
  if (title !== undefined) {
    html = html.replace('<b class="xcontrast_txt">The Adventure of the Repeated Tuesday</b>', () => `<b class="xcontrast_txt">${title}</b>`);
  }
  return html;
}

function ffnPhonePage(facts, { chapter, story, title } = {}) {
  let html = loadFixture("ffn_story_mobile.html");
  assert.match(html, FFN_PHONE_FACTS);
  if (facts !== undefined) html = html.replace(FFN_PHONE_FACTS, () => facts);
  if (chapter !== undefined) html = html.replace("Chapter 1: The First Tuesday<br>", () => `Chapter 1: ${chapter}<br>`);
  if (title !== undefined) html = html.replace("<b>The Adventure of the Repeated Tuesday</b>", () => `<b>${title}</b>`);
  if (story !== undefined) html = html.replace("To Sherlock Holmes she is always", () => `${story} To Sherlock Holmes she is always`);
  return html;
}

function ffnCompletionOf(html, { phone = false } = {}) {
  const dom = new JSDOM(html, {
    url: `https://${phone ? "m" : "www"}.fanfiction.net/s/${FFN_STORY_ID}/1/The-Adventure-of-the-Repeated-Tuesday`,
    contentType: "text/html",
    runScripts: "outside-only",
  });
  const { collectFFNStory } = createCollectorBindings(dom);
  return collectFFNStory().cmp;
}

const FFN_FACTS_START = "Rated: Fiction T - English - Mystery/Friendship - Sherlock H., Dr. John W. - Chapters: 31 - Words: 142,880";
const ffnFactsSpan = (facts) => `<span class="xgray xcontrast_txt">${facts}</span>`;

test("a complete FFN story is read from its facts line however it's laid out", () => {
  const desktop = {
    "status before the dates": ffnFactsSpan(`${FFN_FACTS_START} - Status: Complete - Updated: Mar 2, 2024 - Published: Sep 12, 2023 - id: 99200022`),
    "status last": ffnFactsSpan(`${FFN_FACTS_START} - Published: Sep 12, 2023 - id: 99200022 - Status: Complete`),
    "no updated date or counts": ffnFactsSpan("Rated: Fiction K+ - English - Words: 900 - Published: Sep 12, 2023 - Status: Complete - id: 99200022"),
    "no status label": ffnFactsSpan(`${FFN_FACTS_START} - Published: Sep 12, 2023 - Complete - id: 99200022`),
    "non-breaking spaces": ffnFactsSpan(`${FFN_FACTS_START} - Published: Sep 12, 2023 - Status:&nbsp;Complete&nbsp;- id: 99200022`),
    "other dashes": ffnFactsSpan(`${FFN_FACTS_START} &#8210; Published: Sep 12, 2023 &#8722; Complete &#8213; id: 99200022`),
    "an invisible character": ffnFactsSpan(`${FFN_FACTS_START} - Published: Sep 12, 2023 - Status: &#8203;Complete - id: 99200022`),
    "a name with a dash": ffnFactsSpan("Rated: Fiction T - English - Mystery - The Irregulars - Wiggins, Sherlock H. - Chapters: 31 - Words: 142,880 - Published: Sep 12, 2023 - Status: Complete - id: 99200022"),
    "no gray class": `<span>${FFN_FACTS_START} - Published: Sep 12, 2023 - Complete - id: 99200022</span>`,
    "a gray line before it": `<span class="xgray">Crossover</span> <div>${FFN_FACTS_START} - Published: Sep 12, 2023 - Complete - id: 99200022</div>`,
    "tags inside it": ffnFactsSpan(`<b>Rated:</b> <a href="#">Fiction T</a> - English - Words: <i>900</i> - Published: Sep 12, 2023 - Status: <span>Complete</span> - id: 99200022`),
  };
  for (const [name, facts] of Object.entries(desktop)) {
    assert.equal(ffnCompletionOf(ffnDesktopPage(facts)), "complete", name);
  }

  const start = "Rated: T, English, Mystery &amp; Friendship, Sherlock H., Dr. John W., Chapters: 31, Words: 142k+";
  const phone = {
    "a labelled status": `${start}, Published: Sep 12, 2023, Status: Complete`,
    "no status label": `${start}, Published: <span data-xutime="1694510591">Sep 12, 2023</span>, Complete`,
    "no status label in the middle": `${start}, Complete, Published: Sep 12, 2023`,
    "a labelled status with only a space around it": `${start}, Published: Sep 12, 2023 Status: Complete Updated: Mar 2, 2024`,
    "after a dash": `${start} &#8212; Complete`,
    "in an element of its own": `<span class="gray">${start}, <span>Complete</span></span>`,
  };
  for (const [name, facts] of Object.entries(phone)) {
    assert.equal(ffnCompletionOf(ffnPhonePage(facts), { phone: true }), "complete", name);
  }
});

test("punctuation after FFN's Status: Complete doesn't hide it", () => {
  for (const status of ["Status: Complete.", "Status: Complete (12)", "| Status: Complete |"]) {
    const facts = ffnFactsSpan(`${FFN_FACTS_START} - Published: Sep 12, 2023 - ${status} - id: 99200022`);
    assert.equal(ffnCompletionOf(ffnDesktopPage(facts)), "complete", status);
  }
});

test("only FFN's facts line can call a story complete", () => {
  const facts = ffnFactsSpan(`${FFN_FACTS_START} - Updated: Mar 2, 2024 - Published: Sep 12, 2023 - id: 99200022`);
  for (const summary of [
    "Status: Complete. Holmes wakes on the same Tuesday, again and again.",
    "Holmes wakes on the same Tuesday - Complete - with a sequel on the way.",
    "Rated: M for one chapter. Words: 5k so far. Status: Complete, nearly.",
  ]) {
    assert.notEqual(ffnCompletionOf(ffnDesktopPage(facts, { summary })), "complete", summary);
  }
  assert.notEqual(ffnCompletionOf(ffnDesktopPage(facts, { title: "The Set - Complete" })), "complete");
  assert.notEqual(ffnCompletionOf(ffnDesktopPage(facts).replace("</body>",
    `<div class="z-list">Another story by grimpen_mire<div class="z-padtop2 xgray">${FFN_FACTS_START} - Complete</div></div></body>`)), "complete");
  for (const summary of [
    "Status: Complete. The facts line isn't on this page.",
    "Rated: M for one chapter. Words: 5k so far. Status: Complete.",
    "Rated: M - Words: 5,000 - Status: Complete - id: 99200022",
  ]) {
    assert.equal(ffnCompletionOf(ffnDesktopPage("", { summary })), null, summary);
  }
  assert.equal(ffnCompletionOf(ffnDesktopPage("", { title: "Rated: T - Words: 5 - Complete" })), null);
  for (const line of [
    "Rated: Fiction T - English - Mystery - Sherlock H., Complete Stranger - Words: 900 - Published: Sep 12, 2023 - id: 99200022",
    "Rated: Fiction T - English - Mystery - Complete Stranger - Words: 900 - Published: Sep 12, 2023 - id: 99200022",
    "Rated: Fiction T - English - Mystery - Sherlock H., Complete, Wiggins - Words: 900 - Published: Sep 12, 2023 - id: 99200022",
  ]) {
    assert.notEqual(ffnCompletionOf(ffnDesktopPage(ffnFactsSpan(line))), "complete", line);
  }

  for (const page of [
    ffnPhonePage("Rated: T, English, Mystery, Sherlock H., Complete Stranger, Words: 900"),
    ffnPhonePage("Rated: T, English, Mystery, Sherlock H., Complete Stranger - Words: 900"),
    ffnPhonePage(undefined, { title: "Rated: T, Words: 5, Complete" }),
    ffnPhonePage("", { title: "Rated: T, Words: 5, Complete" }),
    ffnPhonePage("", { chapter: "Rated: T, Words: 5, Complete" }),
    ffnPhonePage(undefined, { chapter: "The Set - Complete" }),
    ffnPhonePage(undefined, { chapter: "Status: Complete" }),
    ffnPhonePage("Rated: T, English, Words: 142k+, Published: Sep 12, 2023<br>The Set - Complete"),
    ffnPhonePage(undefined, { story: "Rated: T, English, Words: 5, Status: Complete." }),
    ffnPhonePage(undefined, { story: "Status: Complete." }).replace('id="content"', 'id="moved"'),
  ]) {
    assert.equal(ffnCompletionOf(page, { phone: true }), null);
  }
});

test("FFN's phone page doesn't say when a story is complete", () => {
  assert.equal(ffnCompletionOf(ffnDesktopPage()), "complete");
  assert.equal(ffnCompletionOf(ffnPhonePage(), { phone: true }), null, "the same story, whose phone page leaves it out");
});

test("FFN mobile Add saves without opening the sheet", () => {
  const dom = domFromFixture(
    "ffn_story_mobile.html",
    "https://m.fanfiction.net/s/99200022/1/The-Adventure-of-the-Repeated-Tuesday"
  );
  const collectorSrc = fs.readFileSync(
    path.join(
      __dirname,
      "..",
      "Shared (Extension)",
      "Resources",
      "collector.js",
    ),
    "utf8",
  );

  const sent = [];
  let pendingCallback;
  const chrome = {
    runtime: {
      onMessage: { addListener() {} },
      sendMessage(msg, cb) {
        sent.push(msg);
        pendingCallback = cb;
      },
      lastError: null,
    },
    storage: {
      local: {
        get(_keys, cb) {
          cb({
            authToken: "test-token",
            prefAutoTrackEnabled: false,
            libraryOverlayCache: { entries: {} },
          });
        },
        set(_value, cb) {
          if (typeof cb === "function") cb();
        },
      },
      onChanged: { addListener() {} },
    },
  };

  installCollectorChrome(dom, chrome);
  dom.window.eval(collectorTestSource(collectorSrc));
  dom.window.document.dispatchEvent(
    new dom.window.Event("DOMContentLoaded", { bubbles: true }),
  );

  const handle = dom.window.document.querySelector("[data-trace-story-handle]");
  assert.ok(handle, "expected Trace handle on FFN mobile story page");
  assert.equal(handle.textContent || "", "+ Add to Trace");
  assert.equal(handle.getAttribute("data-trace-story-handle-state"), "add");
  assert.match(handle.getAttribute("style") || "", /display:\s*inline-flex/i);
  assert.match(handle.getAttribute("style") || "", /background:\s*transparent/i);
  const sentBeforeClick = sent.length;
  handle.click();

  const sheet = dom.window.document.querySelector("[data-trace-story-sheet]");
  assert.ok(sheet, "expected Trace story sheet");
  assert.notEqual(sheet.getAttribute("aria-hidden"), "false");
  assert.equal(handle.disabled, true);
  assert.match(handle.textContent || "", /Adding…/);
  const spinnerSvg = handle.querySelector("svg");
  assert.ok(spinnerSvg, "expected pending story handle to render a spinner icon");
  assert.ok(spinnerSvg.querySelector("circle"), "expected spinner to include a centered ring");
  const spinnerAnimation = spinnerSvg.getElementsByTagName("animateTransform")[0];
  assert.ok(spinnerAnimation, "expected spinner to animate");
  assert.equal(spinnerAnimation.parentElement.tagName.toLowerCase(), "g");
  assert.equal(spinnerAnimation.getAttribute("from"), "0 7 7");
  assert.equal(spinnerAnimation.getAttribute("to"), "360 7 7");
  handle.click();
  assert.equal(sent.length, sentBeforeClick + 1);
  assert.equal(sent.at(-1).type, "TRACE_QUICK_ADD");
  assert.equal(sent.at(-1).payload.item.src, "ffn");
  pendingCallback({ ok: true });
});

test("iOS story label points to the app until linked", async () => {
  const h = createStoryAutoTrackPendingHarness({
    sessionMode: "kernel",
    store: { prefAutoTrackEnabled: false },
    pendingFirstStoryResponse: { ok: true, url: "" },
    mutateDom(dom) {
      Object.defineProperty(dom.window.navigator, "userAgent", {
        value: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
        configurable: true,
      });
    },
    projectionResponse() {
      return {
        ok: true,
        snapshot: { state: "signed_out", reason: "credential_absent", canExecuteAuthenticated: false },
        projection: { entries: {}, workPreferences: {}, syncVersion: null },
      };
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 180));
  const handle = h.dom.window.document.querySelector("[data-trace-story-handle]");
  assert.ok(handle);
  assert.match(handle.textContent || "", /Finish setup in Trace/);
  assert.doesNotMatch(handle.textContent || "", /^Connect$/);
});

test("a failed pre-link save retries when the reader returns", async () => {
  const harness = createStoryAutoTrackPendingHarness({ holdAutoTrack: true });
  const autoTracks = () => harness.sent.filter((message) => message.type === "TRACE_AUTO_TRACK").length;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    harness.autoTrackCallback({ ok: false, error: "not_authenticated" });
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  const before = autoTracks();
  assert.ok(before >= 1, "the page tries on load");

  harness.dom.window.document.dispatchEvent(new harness.dom.window.Event("visibilitychange"));
  await new Promise((resolve) => setTimeout(resolve, 1000));
  assert.equal(autoTracks(), before + 1, "the page retries once without a reload");

  harness.dom.window.document.dispatchEvent(new harness.dom.window.Event("visibilitychange"));
  await new Promise((resolve) => setTimeout(resolve, 1000));
  assert.equal(autoTracks(), before + 1);
});

test("a save landing mid-visit during linking counts as new", async () => {
  const entryId = "00000000-0000-4000-8000-000000000123";
  let linked = false;
  const h = createStoryAutoTrackPendingHarness({
    sessionMode: "kernel",
    store: { prefAutoTrackEnabled: false },
    pendingFirstStoryResponse: { ok: true, url: "" },
    projectionResponse() {
      return linked
        ? {
            ok: true,
            snapshot: { state: "connected", reason: "none", canExecuteAuthenticated: true },
            projection: {
              entries: { "ffn:99200022": { status: "PLANNING", readerStatus: "PLANNING", canonicalReaderStatus: "SAVED", entryId } },
              workPreferences: {},
              syncVersion: "v-linked",
            },
          }
        : {
            ok: true,
            snapshot: { state: "signed_out", reason: "credential_absent", canExecuteAuthenticated: false },
            projection: { entries: {}, workPreferences: {}, syncVersion: null },
          };
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 180));
  linked = true;
  h.dispatchStorageChange("traceAccountProjectionRevisionV1", 1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.dom.window.document.querySelector("trace-saved-note"), null, "no page note");
  assert.equal(h.handleAnimations().length, 1, "linking mid-visit still counts the save as new to this page");
});

test("an unavailable FFN story is never auto-saved", async () => {
  const h = createStoryAutoTrackPendingHarness({
    sessionMode: "kernel",
    store: { prefAutoTrackEnabled: true },
    pendingFirstStoryResponse: { ok: true, url: "" },
    mutateDom(dom) {
      dom.window.document.getElementById("storycontent")?.remove();
      dom.window.document.title = "FanFiction Mobile";
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(
    h.sent.some((message) => message.type === "TRACE_AUTO_TRACK"),
    false,
    "no automatic save without story text",
  );
  Object.defineProperty(h.dom.window.document, "readyState", {
    configurable: true,
    value: "complete",
  });
  const identity = await h.sendRuntimeMessage(
    { type: "TRACE_STORY_IDENTITY_GET" },
    { id: "trace-extension" },
  );
  assert.equal(identity.ok, false);
  assert.equal(identity.unavailable, true, "the popup can distinguish an unavailable page from a save still in flight");
});

function createStoryAutoTrackPendingHarness(options = {}) {
  const dom = domFromFixture(
    options.fixture || "ffn_story_mobile.html",
    options.url || "https://m.fanfiction.net/s/99200022/1/The-Adventure-of-the-Repeated-Tuesday",
  );
  if (typeof options.mutateDom === "function") options.mutateDom(dom);
  const handleAnimations = [];
  dom.window.HTMLElement.prototype.animate = function (keyframes, timing) {
    if (this.hasAttribute("data-trace-story-handle")) handleAnimations.push({ keyframes, timing });
    return { cancel() {}, finished: Promise.resolve() };
  };
  Object.defineProperty(dom.window.document, "visibilityState", {
    value: "visible",
    configurable: true,
  });
  Object.defineProperty(dom.window.document, "hidden", {
    value: false,
    configurable: true,
  });
  dom.window.document.hasFocus = () => true;
  const scrolledTargets = [];
  dom.window.HTMLElement.prototype.scrollIntoView = function () {
    scrolledTargets.push(this);
  };

  const collectorSrc = fs.readFileSync(
    path.join(
      __dirname,
      "..",
      "Shared (Extension)",
      "Resources",
      "collector.js",
    ),
    "utf8",
  );

  const store = Object.assign(
    {
      authToken: "test-token",
      libraryOverlayCache: { entries: {} },
    },
    options.store || {},
  );
  const sent = [];
  const projectionResponses = Array.isArray(options.projectionResponses)
    ? options.projectionResponses.slice()
    : null;
  let autoTrackCallback;
  let connectAndSaveCallback;
  let pendingFirstStoryCallback;
  let deferredAutoTrackPreferenceRead;
  let deferredWorkStateRead;
  let runtimeMessageListener = null;
  const storageChangeListeners = [];
  const chrome = {
    runtime: {
      id: "trace-extension",
      connect: options.connectPort,
      onMessage: {
        addListener(fn) {
          runtimeMessageListener = fn;
        },
      },
      sendMessage(msg, cb) {
        sent.push(msg);
        if (
          typeof options.onSendMessage === "function" &&
          options.onSendMessage(msg, cb) === true
        ) {
          return;
        }
        if (msg.type === "TRACE_WORK_STATE_GET") {
          if (options.holdWorkStateRead) {
            deferredWorkStateRead = cb;
            return;
          }
          if (typeof cb === "function") {
            cb(options.workStateResponse || { ok: true, state: null });
          }
          return;
        }
        if (msg.type === "TRACE_ACCOUNT_PROJECTION_GET") {
          if (typeof cb === "function") {
            const configuredResponse =
              typeof options.projectionResponse === "function"
                ? options.projectionResponse(msg)
                : options.projectionResponse;
            cb((projectionResponses && projectionResponses.length > 0
              ? projectionResponses.shift()
              : configuredResponse) || {
              ok: true,
              snapshot: {
                state: "connected",
                reason: "none",
                canExecuteAuthenticated: true,
              },
              projection: {
                entries: {},
                workPreferences: {},
                syncVersion: null,
              },
            });
          }
          return;
        }
        if (msg.type === "TRACE_AUTO_TRACK") {
          autoTrackCallback = cb;
          if (typeof cb !== "function" && Array.isArray(options.autoTrackPromiseReplies)) {
            const reply = options.autoTrackPromiseReplies.shift();
            if (reply && reply.throw) throw new Error(reply.throw);
            if (reply && reply.reject) return Promise.reject(new Error(reply.reject));
            if (reply && Object.hasOwn(reply, "resolve")) return Promise.resolve(reply.resolve);
            return Promise.resolve(options.autoTrackResponse || { ok: true });
          }
          if (Array.isArray(options.autoTrackLastErrors) && options.autoTrackLastErrors.length > 0) {
            chrome.runtime.lastError = { message: options.autoTrackLastErrors.shift() };
            cb();
            chrome.runtime.lastError = null;
            return;
          }
          if (!options.holdAutoTrack && typeof cb === "function") {
            cb(options.autoTrackResponse || { ok: true });
          }
          return;
        }
        if (msg.type === "TRACE_QUICK_ADD" && typeof cb === "function") {
          cb(options.quickAddResponse || { ok: true });
          return;
        }
        if (msg.type === "TRACE_SET_READER_STATUS" && typeof cb === "function") {
          cb(options.setReaderStatusResponse || { ok: true });
          return;
        }
        if (msg.type === "TRACE_IOS_PENDING_FIRST_STORY_GET") {
          const response = options.pendingFirstStoryResponse || { ok: true, url: "" };
          if (options.holdPendingFirstStoryRead) {
            pendingFirstStoryCallback = cb;
            return;
          }
          if (typeof cb === "function") {
            cb(response);
            return;
          }
          return Promise.resolve(response);
        }
        if (msg.type === "TRACE_CONNECT_AND_SAVE") {
          const response = options.connectAndSaveResponse || {
            ok: true,
            snapshot: {
              state: "connected",
              reason: "none",
              canExecuteAuthenticated: true,
            },
            error: "commands_unavailable",
          };
          if (options.holdConnectAndSave) {
            if (typeof cb === "function") {
              connectAndSaveCallback = cb;
              return;
            }
            return new Promise((resolve) => {
              connectAndSaveCallback = resolve;
            });
          }
          if (typeof cb === "function") {
            cb(response);
            return;
          }
          return Promise.resolve(response);
        }
        if (msg.type === "TRACE_IOS_PENDING_FIRST_STORY_CLEAR") {
          if (typeof cb === "function") cb({ ok: true });
          return;
        }
        if (msg.type === "TRACE_IOS_AUTH_REFRESH_REQUEST") {
          Object.assign(store, options.authRefreshStorePatch || {});
          if (typeof cb === "function") {
            cb(options.authRefreshResponse || { ok: false });
          }
        }
      },
      lastError: null,
    },
    storage: {
      local: {
        get(keys, cb) {
          const list = Array.isArray(keys) ? keys : [keys];
          const out = {};
          for (const key of list) {
            if (Object.prototype.hasOwnProperty.call(store, key)) {
              out[key] = store[key];
            }
          }
          if (
            options.holdAutoTrackPreferenceRead &&
            list.length === 1 &&
            list[0] === "prefAutoTrackEnabled"
          ) {
            deferredAutoTrackPreferenceRead = function () {
              cb(out);
            };
            return;
          }
          cb(out);
        },
        set(value, cb) {
          Object.assign(store, value || {});
          if (typeof cb === "function") cb();
        },
      },
      onChanged: {
        addListener(fn) {
          storageChangeListeners.push(fn);
        },
      },
    },
  };

  if (options.incognito) chrome.extension = { inIncognitoContext: true };
  if (options.scopedStorageContext === false) {
    dom.window.chrome = chrome;
    dom.window.browser = chrome;
  } else {
    installCollectorChrome(dom, chrome);
  }
  dom.window.TRACE_SESSION_MODE = options.sessionMode || "legacy";
  dom.window.eval(collectorTestSource(collectorSrc));
  if (!options.skipDomContentLoaded) {
    dom.window.document.dispatchEvent(
      new dom.window.Event("DOMContentLoaded", { bubbles: true }),
    );
  }

  return {
    dom,
    sent,
    scrolledTargets,
    store,
    handleAnimations() {
      return handleAnimations.slice();
    },
    dispatchStorageChange(key, value) {
      const oldValue = store[key];
      store[key] = value;
      const changes = { [key]: { oldValue, newValue: value } };
      storageChangeListeners.forEach((listener) => listener(changes, "local"));
    },
    autoTrackCallback(response) {
      autoTrackCallback(response);
    },
    resolveAutoTrackPreferenceRead() {
      assert.equal(typeof deferredAutoTrackPreferenceRead, "function");
      const resolve = deferredAutoTrackPreferenceRead;
      deferredAutoTrackPreferenceRead = null;
      resolve();
    },
    resolveWorkStateRead(response) {
      assert.equal(typeof deferredWorkStateRead, "function");
      const resolve = deferredWorkStateRead;
      deferredWorkStateRead = null;
      resolve(response || options.workStateResponse || { ok: true, state: null });
    },
    resolveConnectAndSave(response) {
      connectAndSaveCallback(response);
    },
    resolvePendingFirstStory(response) {
      assert.equal(typeof pendingFirstStoryCallback, "function");
      const resolve = pendingFirstStoryCallback;
      pendingFirstStoryCallback = null;
      resolve(response || options.pendingFirstStoryResponse || { ok: true, url: "" });
    },
    sendRuntimeMessage(message, sender = {}) {
      return new Promise((resolve) => {
        assert.equal(typeof runtimeMessageListener, "function");
        const asyncResponse = runtimeMessageListener(message, sender, resolve);
        if (asyncResponse !== true) {
          Promise.resolve().then(() => resolve(undefined));
        }
      });
    },
  };
}

test("story page reserves the Trace slot before DOMContentLoaded", () => {
  const { dom } = createStoryAutoTrackPendingHarness({
    holdAutoTrack: true,
    skipDomContentLoaded: true,
  });

  const wrap = dom.window.document.querySelector("[data-trace-quick-add-wrap]");
  const handle = dom.window.document.querySelector("[data-trace-story-handle]");
  assert.ok(wrap, "expected Trace story slot before DOMContentLoaded");
  assert.ok(handle, "expected Trace story handle before DOMContentLoaded");
  assert.match(wrap.getAttribute("style") || "", /min-height:\s*26px/i);
});

test("auto-track pending ignores manual add on an unknown work", () => {
  const { dom, sent } = createStoryAutoTrackPendingHarness({
    holdAutoTrack: true,
  });

  const handle = dom.window.document.querySelector("[data-trace-story-handle]");
  assert.ok(handle, "expected Trace story handle");
  assert.equal(handle.disabled, true);
  assert.match(handle.textContent || "", /Adding…/);

  const sentBeforeClick = sent.length;
  handle.click();
  assert.equal(sent.length, sentBeforeClick);
  assert.equal(
    sent.filter((msg) => msg.type === "TRACE_QUICK_ADD").length,
    0,
    "manual quick-add must not fire while auto-track is pending",
  );
});

test("story page keeps cached saved state while auto-track runs", () => {
  const { dom } = createStoryAutoTrackPendingHarness({
    holdAutoTrack: true,
    store: {
      libraryOverlayCache: {
        entries: {
          "ffn:99200022": {
            status: "PLANNING",
            readerStatus: "PLANNING",
            canonicalReaderStatus: "SAVED",
            entryId: "00000000-0000-4000-8000-000000721546",
            statusChoicesAvailable: true,
          },
        },
        syncVersion: "stale-sample-cache",
      },
    },
  });

  const handle = dom.window.document.querySelector("[data-trace-story-handle]");
  assert.ok(handle, "expected Trace story handle");
  assert.equal(handle.disabled, false);
  assert.match(handle.textContent || "", /Saved/i);
  assert.doesNotMatch(handle.textContent || "", /Adding…/);
});

test("confirmed overlay entry clears an old pending handle", () => {
  const { dom } = createStoryAutoTrackPendingHarness({
    holdAutoTrack: true,
    store: {
      libraryOverlayCache: {
        entries: {
          "ffn:99200022": {
            status: "READING",
            readerStatus: "READING",
            canonicalReaderStatus: "READING",
            entryId: "00000000-0000-4000-8000-000000721546",
            chapters: { current: 3, total: 31 },
          },
        },
        syncVersion: "confirmed-overlay-entry",
      },
    },
  });

  const handle = dom.window.document.querySelector("[data-trace-story-handle]");
  assert.ok(handle, "expected Trace story handle");
  assert.equal(handle.disabled, false);
  assert.match(handle.textContent || "", /Reading\s*3\/31/i);
  assert.doesNotMatch(handle.textContent || "", /Adding…/);
});

test("story page shows a new chapter while auto-track confirms", () => {
  const harness = createStoryAutoTrackPendingHarness({
    holdAutoTrack: true,
    url: "https://m.fanfiction.net/s/99200022/4/The-Adventure-of-the-Repeated-Tuesday",
    store: {
      libraryOverlayCache: {
        entries: {
          "ffn:99200022": {
            status: "READING",
            readerStatus: "READING",
            canonicalReaderStatus: "READING",
            entryId: "00000000-0000-4000-8000-000000721546",
            chapters: { current: 3, total: 31 },
          },
        },
        syncVersion: "chapter-three-projection",
      },
    },
  });

  const handle = harness.dom.window.document.querySelector(
    "[data-trace-story-handle]",
  );
  assert.ok(handle, "expected Trace story handle");
  assert.equal(handle.disabled, true);
  assert.equal(handle.getAttribute("data-trace-story-handle-state"), "tracking");
  assert.match(handle.textContent || "", /Reading\s*4\/31/i);
  assert.doesNotMatch(handle.textContent || "", /3\/31/);
  assert.ok(handle.querySelector("svg"), "expected pending progress to retain a spinner");

  // The story is in the Library: only chapter 4 is missing, so it keeps
  // its status and place (P10).
  harness.autoTrackCallback({ ok: false, error: "network_error" });
  assert.doesNotMatch(handle.textContent || "", /Not saved/);
  assert.match(handle.textContent || "", /Reading\s*3\/31/i);
  assert.equal(handle.getAttribute("data-trace-story-handle-state"), "status");
  assert.match(handle.getAttribute("aria-label") || "", /This chapter isn’t saved yet/);
  handle.disabled = false;
  handle.click();
  const sheet = harness.dom.window.document.querySelector("[data-trace-story-sheet]");
  assert.doesNotMatch(sheet.textContent || "", /wasn’t saved/);
  const note = sheet.querySelector("[data-trace-story-sheet-notice='chapter-not-saved']");
  assert.ok(note, "a quiet note says which chapter is missing");
  assert.equal(note.textContent, "Chapter 4 not saved yet");
  assert.match(note.getAttribute("style") || "", /var\(--trace-page-secondary\)/);
});

test("chapter two shows Saved to Reading during auto-track", () => {
  const harness = createStoryAutoTrackPendingHarness({
    holdAutoTrack: true,
    sessionMode: "kernel",
    url: "https://m.fanfiction.net/s/99200022/2/The-Adventure-of-the-Repeated-Tuesday",
    projectionResponse: {
      ok: true,
      snapshot: {
        state: "connected",
        reason: "none",
        canExecuteAuthenticated: true,
      },
      projection: {
        entries: {
          "ffn:99200022": {
            status: "PLANNING",
            readerStatus: "PLANNING",
            canonicalReaderStatus: "SAVED",
            entryId: "00000000-0000-4000-8000-000000721546",
            chapters: { current: 1, total: 31 },
          },
        },
        workPreferences: {},
        syncVersion: "saved-chapter-one-projection",
      },
    },
  });

  const handle = harness.dom.window.document.querySelector(
    "[data-trace-story-handle]",
  );
  assert.ok(handle, "expected Trace story handle");
  assert.equal(handle.disabled, true);
  assert.equal(handle.getAttribute("data-trace-story-handle-state"), "tracking");
  assert.match(handle.textContent || "", /Reading\s*2\/31/i);
  assert.doesNotMatch(handle.textContent || "", /^Saved$/);
  assert.ok(handle.querySelector("svg"), "expected pending transition to retain a spinner");

  // Already in the Library: it stays Saved at chapter 1 rather than
  // reading as if it fell out (P10).
  harness.autoTrackCallback({ ok: false, error: "network_error" });
  assert.doesNotMatch(handle.textContent || "", /Not saved/);
  assert.match(handle.textContent || "", /^Saved/);
  assert.equal(handle.getAttribute("data-trace-story-handle-state"), "status");
  assert.doesNotMatch(handle.textContent || "", /Reading\s*2\/31/i);
});

test("pending progress shows before the auto-track setting loads", () => {
  const harness = createStoryAutoTrackPendingHarness({
    holdAutoTrack: true,
    holdAutoTrackPreferenceRead: true,
    sessionMode: "kernel",
    url: "https://m.fanfiction.net/s/99200022/3/The-Adventure-of-the-Repeated-Tuesday",
    workStateResponse: {
      ok: true,
      state: {
        workKey: "ffn:99200022",
        status: "saved",
        entryId: "00000000-0000-4000-8000-000000721546",
        entry: {
          status: "READING",
          readerStatus: "READING",
          canonicalReaderStatus: "READING",
          entryId: "00000000-0000-4000-8000-000000721546",
          chapters: { current: 2, total: 31 },
        },
        syncVersion: "chapter-two-work-state",
      },
    },
  });

  const handle = harness.dom.window.document.querySelector(
    "[data-trace-story-handle]",
  );
  assert.equal(handle.getAttribute("data-trace-story-handle-state"), "tracking");
  assert.match(handle.textContent || "", /Reading\s*3\/31/i);
  assert.ok(handle.querySelector("svg"), "expected immediate pending progress to show a spinner");

  harness.resolveAutoTrackPreferenceRead();
  assert.equal(handle.getAttribute("data-trace-story-handle-state"), "tracking");
  assert.match(handle.textContent || "", /Reading\s*3\/31/i);
  assert.ok(handle.querySelector("svg"), "expected pending progress to show a spinner");

  harness.autoTrackCallback({ ok: false, error: "network_error" });
  // In the Library at chapter 2: chapter 3 is what is missing (P10).
  assert.match(handle.textContent || "", /^Reading\s*2\/31/);
  assert.doesNotMatch(handle.textContent || "", /Reading\s*3\/31/i);
});

test("disabling auto-track removes provisional progress", () => {
  const harness = createStoryAutoTrackPendingHarness({
    holdAutoTrack: true,
    holdAutoTrackPreferenceRead: true,
    sessionMode: "kernel",
    url: "https://m.fanfiction.net/s/99200022/3/The-Adventure-of-the-Repeated-Tuesday",
    store: { prefAutoTrackEnabled: false },
    workStateResponse: {
      ok: true,
      state: {
        workKey: "ffn:99200022",
        status: "saved",
        entryId: "00000000-0000-4000-8000-000000721546",
        entry: {
          status: "READING",
          readerStatus: "READING",
          canonicalReaderStatus: "READING",
          entryId: "00000000-0000-4000-8000-000000721546",
          chapters: { current: 2, total: 31 },
        },
        syncVersion: "chapter-two-auto-track-disabled",
      },
    },
  });

  const handle = harness.dom.window.document.querySelector(
    "[data-trace-story-handle]",
  );
  assert.equal(handle.getAttribute("data-trace-story-handle-state"), "tracking");
  assert.match(handle.textContent || "", /Reading\s*3\/31/i);

  harness.resolveAutoTrackPreferenceRead();
  assert.equal(handle.getAttribute("data-trace-story-handle-state"), "status");
  assert.match(handle.textContent || "", /Reading\s*2\/31/i);
  assert.equal(handle.querySelector("animateTransform"), null);
  assert.equal(
    harness.sent.some((message) => message.type === "TRACE_AUTO_TRACK"),
    false,
  );
});

test("pending progress beats a later stale work-state read", () => {
  const harness = createStoryAutoTrackPendingHarness({
    holdAutoTrack: true,
    holdWorkStateRead: true,
    sessionMode: "kernel",
    url: "https://m.fanfiction.net/s/99200022/3/The-Adventure-of-the-Repeated-Tuesday",
    projectionResponse: {
      ok: true,
      snapshot: {
        state: "connected",
        reason: "none",
        canExecuteAuthenticated: true,
      },
      projection: {
        entries: {
          "ffn:99200022": {
            status: "READING",
            readerStatus: "READING",
            canonicalReaderStatus: "READING",
            entryId: "00000000-0000-4000-8000-000000721546",
            chapters: { current: 2, total: 31 },
          },
        },
        workPreferences: {},
        syncVersion: "chapter-two-projection",
      },
    },
  });

  const handle = harness.dom.window.document.querySelector(
    "[data-trace-story-handle]",
  );
  assert.equal(handle.getAttribute("data-trace-story-handle-state"), "tracking");
  assert.match(handle.textContent || "", /Reading\s*3\/31/i);

  harness.resolveWorkStateRead({
    ok: true,
    state: {
      workKey: "ffn:99200022",
      status: "saved",
      entryId: "00000000-0000-4000-8000-000000721546",
      entry: {
        status: "READING",
        readerStatus: "READING",
        canonicalReaderStatus: "READING",
        entryId: "00000000-0000-4000-8000-000000721546",
        chapters: { current: 2, total: 31 },
      },
      syncVersion: "stale-chapter-two-work-state",
    },
  });

  assert.equal(handle.getAttribute("data-trace-story-handle-state"), "tracking");
  assert.match(handle.textContent || "", /Reading\s*3\/31/i);
  assert.ok(handle.querySelector("svg"), "expected pending progress to retain its spinner");
});

test("story page ignores unscoped cached saved state", () => {
  const { dom } = createStoryAutoTrackPendingHarness({
    holdAutoTrack: true,
    scopedStorageContext: false,
    store: {
      authToken: "test-token",
      traceAuthState: { state: "connected" },
      libraryOverlayCache: {
        entries: {
          "ffn:99200022": {
            entryId: "stale-entry",
            status: "READING",
            readerStatus: "READING",
            chapters: { current: 4, total: 31 },
          },
        },
        syncVersion: "stale-unscoped",
      },
    },
  });

  const handle = dom.window.document.querySelector("[data-trace-story-handle]");
  assert.ok(handle, "expected Trace story handle");
  assert.notEqual(handle.getAttribute("data-trace-story-handle-state"), "saved");
  assert.doesNotMatch(handle.textContent || "", /Reading/i);
});

test("story page reloads pending state from the background", () => {
  const { dom, sent } = createStoryAutoTrackPendingHarness({
    store: { prefAutoTrackEnabled: false },
    workStateResponse: {
      ok: true,
      state: {
        accountId: "acct-story",
        workKey: "ffn:99200022",
        operation: "auto_track",
        status: "pending",
      },
    },
  });

  const handle = dom.window.document.querySelector("[data-trace-story-handle]");
  assert.ok(handle, "expected Trace story handle");
  assert.equal(handle.disabled, true);
  assert.match(handle.textContent || "", /Adding…/);
  assert.equal(sent.some((msg) => msg.type === "TRACE_WORK_STATE_GET"), true);
});

test("story page shows saved when the background has the entry", () => {
  const entryId = "00000000-0000-4000-8000-000000000703";
  const { dom, store } = createStoryAutoTrackPendingHarness({
    store: { prefAutoTrackEnabled: false },
    workStateResponse: {
      ok: true,
      state: {
        accountId: "acct-story",
        workKey: "ffn:99200022",
        operation: "auto_track",
        status: "saved",
        entryId,
        entry: {
          status: "PLANNING",
          readerStatus: "PLANNING",
          canonicalReaderStatus: "SAVED",
          entryId,
        },
      },
    },
  });

  const handle = dom.window.document.querySelector("[data-trace-story-handle]");
  assert.ok(handle, "expected Trace story handle");
  assert.equal(handle.disabled, false);
  assert.match(handle.textContent || "", /Saved/i);
  assert.equal(store.libraryOverlayCache.entries["ffn:99200022"], undefined);
});

test("story page doesn't show saved from an unconfirmed ack", async () => {
  const { dom, sent, store } = createStoryAutoTrackPendingHarness({
    autoTrackResponse: { ok: true },
    workStateResponse: { ok: true, state: null },
  });

  await new Promise((resolve) => setTimeout(resolve, 0));

  const handle = dom.window.document.querySelector("[data-trace-story-handle]");
  assert.ok(handle, "expected Trace story handle");
  assert.match(handle.textContent || "", /Adding…/);
  assert.equal(store.libraryOverlayCache.entries["ffn:99200022"], undefined);
  assert.equal(sent.some((msg) => msg.type === "TRACE_WORK_STATE_GET"), true);
});

test("focus-add command uses the quick-add path", async () => {
  const { sent, sendRuntimeMessage } = createStoryAutoTrackPendingHarness({
    store: { prefAutoTrackEnabled: false },
  });
  const quickAddBefore = sent.filter((msg) => msg.type === "TRACE_QUICK_ADD").length;

  const response = await sendRuntimeMessage({
    type: "TRACE_FIRST_STORY_FOCUS_ADD",
  });

  assert.deepEqual(plainJson(response), { ok: true, state: "saved" });
  const quickAdds = sent.filter((msg) => msg.type === "TRACE_QUICK_ADD");
  assert.equal(quickAdds.length, quickAddBefore + 1);
  assert.equal(quickAdds.at(-1).payload.item.src, "ffn");
  assert.equal(
    quickAdds.at(-1).payload.item.u,
    "https://www.fanfiction.net/s/99200022/",
  );
});

test("matching iOS first-story URL quick-adds and clears pending", async () => {
  const { sent } = createStoryAutoTrackPendingHarness({
    store: { prefAutoTrackEnabled: false },
    pendingFirstStoryResponse: {
      ok: true,
      url: "https://m.fanfiction.net/s/99200022/1/The-Adventure-of-the-Repeated-Tuesday",
    },
  });

  await new Promise((resolve) => setTimeout(resolve, 180));

  const quickAdds = sent.filter((msg) => msg.type === "TRACE_QUICK_ADD");
  const pendingClears = sent.filter(
    (msg) => msg.type === "TRACE_IOS_PENDING_FIRST_STORY_CLEAR",
  );
  assert.equal(
    sent.filter((msg) => msg.type === "TRACE_IOS_PENDING_FIRST_STORY_GET").length,
    1,
  );
  assert.equal(quickAdds.length, 1);
  assert.equal(quickAdds[0].payload.item.src, "ffn");
  assert.equal(quickAdds[0].payload.item.u, "https://www.fanfiction.net/s/99200022/");
  assert.equal(pendingClears.length, 1);
});

test("iOS AO3 handoff on Entire Work quick-adds chapter 1", async () => {
  const { sent } = createStoryAutoTrackPendingHarness({
    fixture: "ao3_story.html",
    url: "https://archiveofourown.org/works/99100022?view_full_work=true",
    store: { prefAutoTrackEnabled: false },
    mutateDom(dom) {
      const doc = dom.window.document;
      const article = doc.querySelector("#chapters .userstuff.module[role='article']");
      for (let i = 0; i < 2; i += 1) {
        article.parentNode.appendChild(article.cloneNode(true));
      }
    },
    pendingFirstStoryResponse: {
      ok: true,
      mode: "story",
      hostKind: "ao3",
      handoffId: "handoff_entire_work",
      url: "https://archiveofourown.org/works/99100022",
    },
  });

  await new Promise((resolve) => setTimeout(resolve, 180));

  assert.equal(
    sent.filter(
      (message) =>
        message.type === "TRACE_ARCHIVE_SEEN" &&
        message.handoffId === "handoff_entire_work",
    ).length,
    1,
  );
  const quickAdds = sent.filter((msg) => msg.type === "TRACE_QUICK_ADD");
  assert.equal(quickAdds.length, 1);
  assert.equal(quickAdds[0].payload.item.src, "ao3");
  assert.equal(quickAdds[0].payload.item.chn, 1);
  assert.equal(
    sent.filter((msg) => msg.type === "TRACE_IOS_PENDING_FIRST_STORY_CLEAR").length,
    1,
  );
});

test("iOS handoff to a first page doesn't match a later chapter", async () => {
  const { sent } = createStoryAutoTrackPendingHarness({
    fixture: "ao3_story.html",
    url: "https://archiveofourown.org/works/99100022/chapters/991000102",
    store: { prefAutoTrackEnabled: false },
    mutateDom(dom) {
      for (const option of dom.window.document.querySelectorAll("#selected_id option")) {
        option.selected = option.value === "991000102";
        if (option.selected) option.setAttribute("selected", "selected");
        else option.removeAttribute("selected");
      }
    },
    pendingFirstStoryResponse: {
      ok: true,
      mode: "story",
      hostKind: "ao3",
      handoffId: "handoff_later_chapter",
      url: "https://archiveofourown.org/works/99100022",
    },
  });

  await new Promise((resolve) => setTimeout(resolve, 180));

  assert.equal(sent.filter((msg) => msg.type === "TRACE_QUICK_ADD").length, 0);
  assert.equal(
    sent.filter((message) => message.handoffId === "handoff_later_chapter").length,
    0,
  );
  assert.equal(
    sent.filter((msg) => msg.type === "TRACE_IOS_PENDING_FIRST_STORY_CLEAR").length,
    1,
  );
});

test("iOS handoff for another work doesn't match Entire Work", async () => {
  const { sent } = createStoryAutoTrackPendingHarness({
    fixture: "ao3_story.html",
    url: "https://archiveofourown.org/works/99100022?view_full_work=true",
    store: { prefAutoTrackEnabled: false },
    pendingFirstStoryResponse: {
      ok: true,
      mode: "story",
      hostKind: "ao3",
      handoffId: "handoff_other_work",
      url: "https://archiveofourown.org/works/99800001",
    },
  });

  await new Promise((resolve) => setTimeout(resolve, 180));

  assert.equal(sent.filter((msg) => msg.type === "TRACE_QUICK_ADD").length, 0);
  assert.equal(
    sent.filter((msg) => msg.type === "TRACE_IOS_PENDING_FIRST_STORY_CLEAR").length,
    1,
  );
});

test("first story sends one command and focuses the control", async () => {
  const h = createStoryAutoTrackPendingHarness({
    sessionMode: "kernel",
    holdConnectAndSave: true,
    store: { prefAutoTrackEnabled: false },
    pendingFirstStoryResponse: {
      ok: true,
      mode: "story",
      hostKind: "ffn",
      handoffId: "handoff_kernel_99200022",
      url: "https://m.fanfiction.net/s/99200022/1/The-Adventure-of-the-Repeated-Tuesday",
    },
  });

  await new Promise((resolve) => setTimeout(resolve, 180));
  const handle = h.dom.window.document.querySelector("[data-trace-story-handle]");
  assert.ok(handle);
  assert.match(handle.textContent || "", /Connecting/i);
  assert.equal(handle.disabled, true);
  assert.equal(h.dom.window.document.activeElement, handle);
  assert.ok(h.scrolledTargets.length >= 1);
  assert.equal(h.sent.filter((message) => message.type === "TRACE_QUICK_ADD").length, 0);
  assert.equal(
    h.sent.filter((message) => message.type === "TRACE_IOS_PENDING_FIRST_STORY_CLEAR").length,
    0,
  );

  h.dom.window.dispatchEvent(new h.dom.window.Event("focus"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  const commands = h.sent.filter((message) => message.type === "TRACE_CONNECT_AND_SAVE");
  assert.equal(commands.length, 1);
  assert.equal(commands[0].workKey, "ffn:99200022");
  assert.equal(commands[0].handoffId, "handoff_kernel_99200022");
  assert.equal(commands[0].payload.s, "ffn");
  assert.equal(commands[0].payload.item.ctx, "story");
  assert.equal(commands[0].payload.item.u, "https://www.fanfiction.net/s/99200022/");
  assert.equal(h.sent.filter((message) => message.type === "TRACE_QUICK_ADD").length, 0);

  const entryId = "00000000-0000-4000-8000-000000000123";
  h.resolveConnectAndSave({
    ok: true,
    snapshot: {
      state: "connected",
      reason: "none",
      canExecuteAuthenticated: true,
    },
    entryId,
    command: {
      kind: "confirmed",
      intent: "ensure_saved",
      confirmation: {
        workKey: "ffn:99200022",
        entryId,
        entry: {
          status: "PLANNING",
          readerStatus: "PLANNING",
          canonicalReaderStatus: "SAVED",
          entryId,
        },
        syncVersion: "2026-07-19T12:00:00.000Z",
      },
      source: "mutation",
      projection: "published",
      receipt: "published",
      handoff: "cleared",
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.match(handle.textContent || "", /Saved/i);
  assert.equal(handle.disabled, false);
  assert.equal(h.dom.window.document.activeElement, handle);
  assert.ok(h.scrolledTargets.length >= 2);
  assert.equal(h.sent.filter((message) => message.type === "TRACE_QUICK_ADD").length, 0);
  assert.equal(
    h.sent.filter((message) => message.type === "TRACE_IOS_PENDING_FIRST_STORY_CLEAR").length,
    0,
  );
});

test("story control leaves Checking when Trace is silent", async () => {
  let answering = false;
  let unanswered = 0;
  const h = createStoryAutoTrackPendingHarness({
    sessionMode: "kernel",
    store: { prefAutoTrackEnabled: false },
    mutateDom(dom) {
      const quick = dom.window.setTimeout.bind(dom.window);
      dom.window.setTimeout = (callback, _ms, ...args) => quick(callback, 0, ...args);
    },
    onSendMessage(message, cb) {
      if (message.type !== "TRACE_ACCOUNT_PROJECTION_GET" || answering) return false;
      unanswered += 1;
      void cb;
      return true;
    },
  });

  const handle = h.dom.window.document.querySelector("[data-trace-story-handle]");
  assert.ok(handle);
  for (let i = 0; i < 50 && handle.getAttribute("data-trace-story-handle-state") !== "unavailable"; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(handle.getAttribute("data-trace-story-handle-state"), "unavailable");
  assert.match(handle.textContent || "", /Try again/);
  assert.doesNotMatch(handle.textContent || "", /Checking/);
  assert.equal(handle.disabled, false);
  assert.ok(unanswered >= 1);

  answering = true;
  handle.click();
  for (let i = 0; i < 50 && handle.getAttribute("data-trace-story-handle-state") === "unavailable"; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.notEqual(handle.getAttribute("data-trace-story-handle-state"), "unavailable");
  assert.notEqual(handle.getAttribute("data-trace-story-handle-state"), "checking");
});

test("story control replaces the placeholder when lookup fails", async () => {
  let document = null;
  const h = createStoryAutoTrackPendingHarness({
    sessionMode: "kernel",
    store: { prefAutoTrackEnabled: false },
    mutateDom(dom) {
      document = dom.window.document;
      const quick = dom.window.setTimeout.bind(dom.window);
      dom.window.setTimeout = (callback, _ms, ...args) => quick(callback, 0, ...args);
    },
    projectionResponse: () => {
      const handle = document.querySelector("[data-trace-story-handle]");
      handle.setAttribute("data-trace-story-handle-state", "loading");
      handle.style.visibility = "hidden";
      return { ok: false, error: "runtime_unavailable" };
    },
  });
  const handle = h.dom.window.document.querySelector("[data-trace-story-handle]");
  for (let i = 0; i < 50 && handle.getAttribute("data-trace-story-handle-state") !== "unavailable"; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(handle.getAttribute("data-trace-story-handle-state"), "unavailable");
  assert.notEqual(handle.style.visibility, "hidden");
});

test("story control keeps its state when a later lookup fails", async () => {
  let fail = false;
  const h = createStoryAutoTrackPendingHarness({
    sessionMode: "kernel",
    store: { prefAutoTrackEnabled: false },
    projectionResponse: () => (fail ? { ok: false, error: "runtime_unavailable" } : {
      ok: true,
      snapshot: { state: "connected", reason: "none", canExecuteAuthenticated: true },
      projection: {
        entries: { "ffn:99200022": { status: "PLANNING", readerStatus: "PLANNING", canonicalReaderStatus: "SAVED" } },
        workPreferences: {},
        syncVersion: null,
      },
    }),
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  const handle = h.dom.window.document.querySelector("[data-trace-story-handle]");
  assert.equal(handle.getAttribute("data-trace-story-handle-state"), "status");

  fail = true;
  h.dom.window.renderQuickAddButton("ffn:99200022", 4);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(handle.getAttribute("data-trace-story-handle-state"), "status");
  assert.match(handle.textContent || "", /Saved/);
});

test("story control hides Add until the handoff lookup settles", async () => {
  const h = createStoryAutoTrackPendingHarness({
    sessionMode: "kernel",
    holdPendingFirstStoryRead: true,
    holdConnectAndSave: true,
    store: { prefAutoTrackEnabled: false },
  });

  const handle = h.dom.window.document.querySelector("[data-trace-story-handle]");
  assert.ok(handle);
  assert.equal(handle.disabled, true);
  assert.equal(handle.getAttribute("data-trace-story-handle-state"), "checking");
  assert.match(handle.textContent || "", /Checking/i);
  assert.doesNotMatch(handle.textContent || "", /Add to Trace/i);

  h.resolvePendingFirstStory({
    ok: true,
    mode: "story",
    hostKind: "ffn",
    handoffId: "handoff_kernel_no_false_add",
    url: "https://m.fanfiction.net/s/99200022/1/The-Adventure-of-the-Repeated-Tuesday",
  });
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.match(handle.textContent || "", /Connecting/i);
  assert.doesNotMatch(handle.textContent || "", /Add to Trace/i);

  const entryId = "00000000-0000-4000-8000-000000000124";
  h.resolveConnectAndSave({
    ok: true,
    snapshot: {
      state: "connected",
      reason: "none",
      canExecuteAuthenticated: true,
    },
    entryId,
    command: {
      kind: "confirmed",
      intent: "ensure_saved",
      confirmation: {
        workKey: "ffn:99200022",
        entryId,
        entry: {
          status: "PLANNING",
          readerStatus: "PLANNING",
          canonicalReaderStatus: "SAVED",
          entryId,
        },
        syncVersion: "2026-08-22T07:30:00.000Z",
      },
      source: "mutation",
      projection: "published",
      receipt: "published",
      handoff: "cleared",
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(handle.disabled, false);
  assert.match(handle.textContent || "", /Saved/i);
  assert.doesNotMatch(handle.textContent || "", /Add to Trace/i);
});

test("first-story automatic failure sends once and offers retry", async () => {
  const h = createStoryAutoTrackPendingHarness({
    sessionMode: "kernel",
    store: { prefAutoTrackEnabled: false },
    pendingFirstStoryResponse: {
      ok: true,
      mode: "browse",
      hostKind: "ffn",
      handoffId: "handoff_kernel_retry_99200022",
      url: "",
    },
    connectAndSaveResponse: {
      ok: false,
      snapshot: {
        state: "connected",
        reason: "none",
        canExecuteAuthenticated: true,
      },
      error: "confirmation_missing",
    },
  });

  await new Promise((resolve) => setTimeout(resolve, 180));
  const handle = h.dom.window.document.querySelector("[data-trace-story-handle]");
  assert.ok(handle);
  assert.match(handle.textContent || "", /Retry save/i);
  assert.equal(handle.disabled, false);
  assert.equal(
    h.sent.filter((message) => message.type === "TRACE_CONNECT_AND_SAVE").length,
    1,
  );

  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(
    h.sent.filter((message) => message.type === "TRACE_CONNECT_AND_SAVE").length,
    1,
  );

  handle.click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(
    h.sent.filter((message) => message.type === "TRACE_CONNECT_AND_SAVE").length,
    2,
  );
});

test("first story without an app handoff waits for Connect and save", async () => {
  const h = createStoryAutoTrackPendingHarness({
    sessionMode: "kernel",
    store: { prefAutoTrackEnabled: false },
    pendingFirstStoryResponse: {
      ok: true,
      mode: "story",
      hostKind: "ffn",
      url: "https://m.fanfiction.net/s/99200022/1/The-Adventure-of-the-Repeated-Tuesday",
    },
  });

  await new Promise((resolve) => setTimeout(resolve, 180));
  const handle = h.dom.window.document.querySelector("[data-trace-story-handle]");
  assert.ok(handle);
  assert.match(handle.textContent || "", /Connect and save/i);
  assert.equal(handle.disabled, false);
  assert.equal(
    h.sent.filter((message) => message.type === "TRACE_CONNECT_AND_SAVE").length,
    0,
  );
});

test("a saved story shows Reading with edit controls in the sheet", async () => {
  const entryId = "00000000-0000-4000-8000-000000000123";
  const h = createStoryAutoTrackPendingHarness({
    sessionMode: "kernel",
    store: { prefAutoTrackEnabled: false },
    pendingFirstStoryResponse: { ok: true, url: "" },
    projectionResponse: {
      ok: true,
      snapshot: {
        state: "connected",
        reason: "none",
        canExecuteAuthenticated: true,
      },
      projection: {
        entries: {
          "ffn:99200022": {
            status: "READING",
            readerStatus: "READING",
            canonicalReaderStatus: "READING",
            entryId,
            chapters: { current: 2, total: 12 },
            rating: 4,
          },
        },
        workPreferences: {},
        syncVersion: "2026-07-20T12:00:00.000Z",
      },
    },
  });

  await new Promise((resolve) => setTimeout(resolve, 180));
  const projectionRequest = h.sent.find(
    (message) => message.type === "TRACE_ACCOUNT_PROJECTION_GET",
  );
  assert.deepEqual(plainJson(projectionRequest.workKeys), ["ffn:99200022"]);

  const handle = h.dom.window.document.querySelector("[data-trace-story-handle]");
  assert.ok(handle);
  assert.match(handle.textContent || "", /Reading/i);
  handle.click();
  const sheet = h.dom.window.document.querySelector("[data-trace-story-sheet]");
  assert.equal(sheet.getAttribute("aria-hidden"), "false");
  assert.ok(sheet.querySelector("[data-trace-status-choices]"));
  assert.ok(sheet.querySelector("[data-trace-rating-control]"));
  assert.equal(sheet.querySelector("[data-trace-catchup-action]"), null);
  assert.ok(sheet.querySelector("[data-trace-hidden-action]"));
});

test("story page reads again after a save is confirmed", async () => {
  const entryId = "00000000-0000-4000-8000-000000000123";
  let confirmed = false;
  const h = createStoryAutoTrackPendingHarness({
    sessionMode: "kernel",
    store: { prefAutoTrackEnabled: false },
    pendingFirstStoryResponse: { ok: true, url: "" },
    projectionResponse() {
      return {
        ok: true,
        snapshot: {
          state: "connected",
          reason: "none",
          canExecuteAuthenticated: true,
        },
        projection: {
          entries: confirmed
            ? {
                "ffn:99200022": {
                  status: "PLANNING",
                  readerStatus: "PLANNING",
                  canonicalReaderStatus: "SAVED",
                  entryId,
                },
              }
            : {},
          workPreferences: {},
          syncVersion: confirmed ? "2026-08-22T08:30:00.000Z" : null,
        },
      };
    },
  });

  await new Promise((resolve) => setTimeout(resolve, 180));
  const handle = h.dom.window.document.querySelector("[data-trace-story-handle]");
  assert.ok(handle);
  assert.match(handle.textContent || "", /Add to Trace/i);

  const projectionsBeforeRevision = h.sent.filter(
    (message) => message.type === "TRACE_ACCOUNT_PROJECTION_GET",
  ).length;
  confirmed = true;
  h.dispatchStorageChange("traceAccountProjectionRevisionV1", 1);
  await new Promise((resolve) => setImmediate(resolve));

  assert.ok(
    h.sent.filter((message) => message.type === "TRACE_ACCOUNT_PROJECTION_GET").length >
      projectionsBeforeRevision,
  );
  assert.match(handle.textContent || "", /Saved/i);
  assert.doesNotMatch(handle.textContent || "", /Add to Trace/i);
});

function savedNoteHarness(initiallyConfirmed, extraStore = {}) {
  const entryId = "00000000-0000-4000-8000-000000000123";
  const state = { confirmed: initiallyConfirmed };
  const h = createStoryAutoTrackPendingHarness({
    sessionMode: "kernel",
    store: { prefAutoTrackEnabled: false, ...extraStore },
    pendingFirstStoryResponse: { ok: true, url: "" },
    projectionResponse() {
      return {
        ok: true,
        snapshot: { state: "connected", reason: "none", canExecuteAuthenticated: true },
        projection: {
          entries: state.confirmed
            ? { "ffn:99200022": { status: "PLANNING", readerStatus: "PLANNING", canonicalReaderStatus: "SAVED", entryId } }
            : {},
          workPreferences: {},
          syncVersion: state.confirmed ? "2026-08-22T08:30:00.000Z" : null,
        },
      };
    },
  });
  return { h, state };
}

function useReducedMotion(h) {
  h.dom.window.matchMedia = (query) => ({
    matches: String(query).includes("prefers-reduced-motion"),
    media: String(query),
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
  });
}

test("a fresh save gets no notice and the handle settles once", async () => {
  const { h, state } = savedNoteHarness(false);
  await delay(180);
  const doc = h.dom.window.document;
  assert.equal(h.handleAnimations().length, 0);

  state.confirmed = true;
  h.dispatchStorageChange("traceAccountProjectionRevisionV1", 1);
  await delay(20);

  assert.equal(doc.querySelector("trace-saved-note"), null, "no page note");
  assert.equal(doc.querySelector("[data-trace-saved-note]"), null);
  const live = doc.querySelector("[data-trace-page-live-region]");
  assert.doesNotMatch(live ? live.textContent : "", /Saved to your Library/);
  assert.equal(h.dom.window.sessionStorage.getItem("trace:saved-note:v1"), null, "no marker carries a note to the next page");
  const handle = doc.querySelector("[data-trace-story-handle]");
  assert.match(handle.textContent, /Saved/);
  const animations = h.handleAnimations();
  assert.equal(animations.length, 1, "one brief emphasis on the handle itself");
  assert.equal(animations[0].keyframes.at(-1).opacity, 1, "it ends fully visible");
  assert.ok(animations[0].timing.duration <= 500, "it is brief");
  assert.equal(doc.activeElement === handle, false, "it never takes focus");

  h.dispatchStorageChange("traceAccountProjectionRevisionV1", 2);
  await delay(20);
  assert.equal(h.handleAnimations().length, 1);
  h.dom.window.close();
});

test("Reduce Motion skips emphasis and notice on save", async () => {
  const { h, state } = savedNoteHarness(false);
  useReducedMotion(h);
  await delay(180);
  state.confirmed = true;
  h.dispatchStorageChange("traceAccountProjectionRevisionV1", 1);
  await delay(20);
  assert.equal(h.handleAnimations().length, 0);
  assert.equal(h.dom.window.document.querySelector("trace-saved-note"), null);
  h.dom.window.close();
});

test("a story already saved on load gets no emphasis or notice", async () => {
  const { h } = savedNoteHarness(true);
  await delay(180);
  h.dispatchStorageChange("traceAccountProjectionRevisionV1", 1);
  await delay(20);
  assert.equal(h.handleAnimations().length, 0);
  assert.equal(h.dom.window.document.querySelector("trace-saved-note"), null);
  h.dom.window.close();
});

test("saved-note dismiss is answered for the popup only", async () => {
  const { h } = savedNoteHarness(false);
  await delay(180);
  assert.equal((await h.sendRuntimeMessage({ type: "TRACE_SAVED_NOTE_DISMISS" }, { id: "trace-extension" })).ok, true);
  assert.equal((await h.sendRuntimeMessage({ type: "TRACE_SAVED_NOTE_DISMISS" }, {})).ok, false);
  h.dom.window.close();
});

test("a failed automatic save is still shown on the page", async () => {
  const h = createStoryAutoTrackPendingHarness({
    sessionMode: "kernel",
    store: { prefAutoTrackEnabled: true },
    pendingFirstStoryResponse: { ok: true, url: "" },
    autoTrackResponse: { ok: false, error: "http_503" },
    projectionResponse: {
      ok: true,
      snapshot: { state: "connected", reason: "none", canExecuteAuthenticated: true },
      projection: { entries: {}, workPreferences: {}, syncVersion: null },
    },
  });
  await delay(300);
  assert.ok(h.sent.some((message) => message.type === "TRACE_AUTO_TRACK"));
  const handle = h.dom.window.document.querySelector("[data-trace-story-handle]");
  assert.match(handle.textContent, /Not saved/, "the handle says the save failed");
  h.dom.window.close();
});

test("a failed library read is retried without saving", async () => {
  const entryId = "00000000-0000-4000-8000-000000000123";
  const h = createStoryAutoTrackPendingHarness({
    sessionMode: "kernel",
    store: { prefAutoTrackEnabled: false },
    pendingFirstStoryResponse: { ok: true, url: "" },
    projectionResponses: [
      { ok: false },
      {
        ok: true,
        snapshot: {
          state: "connected",
          reason: "none",
          canExecuteAuthenticated: true,
        },
        projection: {
          entries: {
            "ffn:99200022": {
              status: "READING",
              readerStatus: "READING",
              canonicalReaderStatus: "READING",
              entryId,
              chapters: { current: 3, total: 12 },
            },
          },
          workPreferences: {},
          syncVersion: "2026-07-20T12:00:00.000Z",
        },
      },
    ],
  });

  await new Promise((resolve) => setTimeout(resolve, 400));

  assert.equal(
    h.sent.filter((message) => message.type === "TRACE_ACCOUNT_PROJECTION_GET").length,
    2,
  );
  assert.equal(
    h.sent.filter((message) =>
      message.type === "TRACE_AUTO_TRACK" ||
      message.type === "TRACE_QUICK_ADD"
    ).length,
    0,
  );
  const handle = h.dom.window.document.querySelector("[data-trace-story-handle]");
  assert.ok(handle);
  assert.match(handle.textContent || "", /Reading/i);
});

test("matching iOS story handoff relays its run receipt", async () => {
  const { sent } = createStoryAutoTrackPendingHarness({
    store: { prefAutoTrackEnabled: false },
    pendingFirstStoryResponse: {
      ok: true,
      mode: "story",
      hostKind: "ffn",
      handoffId: "handoff_99200022",
      url: "https://m.fanfiction.net/s/99200022/1/The-Adventure-of-the-Repeated-Tuesday",
    },
  });

  await new Promise((resolve) => setTimeout(resolve, 180));

  const receipts = sent.filter(
    (message) =>
      message.type === "TRACE_ARCHIVE_SEEN" &&
      message.handoffId === "handoff_99200022",
  );
  assert.equal(receipts.length, 1);
  assert.equal(sent.filter((message) => message.type === "TRACE_QUICK_ADD").length, 1);
  assert.equal(
    sent.filter((message) => message.type === "TRACE_IOS_PENDING_FIRST_STORY_CLEAR").length,
    1,
  );
});

test("iOS browse handoff waits for a story then relays receipt", async () => {
  const { sent } = createStoryAutoTrackPendingHarness({
    store: { prefAutoTrackEnabled: false },
    pendingFirstStoryResponse: {
      ok: true,
      mode: "browse",
      hostKind: "ffn",
      handoffId: "browse_99200022",
      url: "",
    },
  });

  await new Promise((resolve) => setTimeout(resolve, 180));

  assert.equal(
    sent.filter(
      (message) =>
        message.type === "TRACE_ARCHIVE_SEEN" &&
        message.handoffId === "browse_99200022",
    ).length,
    1,
  );
  assert.equal(sent.filter((message) => message.type === "TRACE_QUICK_ADD").length, 1);
  assert.equal(
    sent.filter((message) => message.type === "TRACE_IOS_PENDING_FIRST_STORY_CLEAR").length,
    1,
  );
});

test("mismatched iOS browse handoff stays pending without a receipt", async () => {
  const { sent } = createStoryAutoTrackPendingHarness({
    store: { prefAutoTrackEnabled: false },
    pendingFirstStoryResponse: {
      ok: true,
      mode: "browse",
      hostKind: "ao3",
      handoffId: "browse_waiting",
      url: "",
    },
  });

  await new Promise((resolve) => setTimeout(resolve, 180));

  assert.equal(
    sent.filter(
      (message) =>
        message.type === "TRACE_ARCHIVE_SEEN" &&
        message.handoffId === "browse_waiting",
    ).length,
    0,
  );
  assert.equal(sent.filter((message) => message.type === "TRACE_QUICK_ADD").length, 0);
  assert.equal(
    sent.filter((message) => message.type === "TRACE_IOS_PENDING_FIRST_STORY_CLEAR").length,
    0,
  );
});

test("matching iOS first-story URL tries quick-add on stale auth", async () => {
  const { sent } = createStoryAutoTrackPendingHarness({
    store: {
      authToken: null,
      traceAuthState: { state: "signed_out" },
      prefAutoTrackEnabled: false,
    },
    pendingFirstStoryResponse: {
      ok: true,
      url: "https://m.fanfiction.net/s/99200022/1/The-Adventure-of-the-Repeated-Tuesday",
    },
  });

  await new Promise((resolve) => setTimeout(resolve, 180));

  const quickAdds = sent.filter((msg) => msg.type === "TRACE_QUICK_ADD");
  const pendingClears = sent.filter(
    (msg) => msg.type === "TRACE_IOS_PENDING_FIRST_STORY_CLEAR",
  );
  assert.equal(quickAdds.length, 1);
  assert.equal(quickAdds[0].payload.item.src, "ffn");
  assert.equal(pendingClears.length, 1);
});

test("mismatched iOS first-story URL clears without quick-add", async () => {
  const { sent } = createStoryAutoTrackPendingHarness({
    store: { prefAutoTrackEnabled: false },
    pendingFirstStoryResponse: {
      ok: true,
      url: "https://m.fanfiction.net/s/99799999/1/Other-Story",
    },
  });

  await new Promise((resolve) => setTimeout(resolve, 180));

  assert.equal(
    sent.filter((msg) => msg.type === "TRACE_IOS_PENDING_FIRST_STORY_GET").length,
    1,
  );
  assert.equal(sent.filter((msg) => msg.type === "TRACE_QUICK_ADD").length, 0);
  assert.equal(
    sent.filter((msg) => msg.type === "TRACE_IOS_PENDING_FIRST_STORY_CLEAR").length,
    1,
  );
});

test("auto-track success moves the handle to Reading progress", () => {
  const { dom, autoTrackCallback } = createStoryAutoTrackPendingHarness({
    holdAutoTrack: true,
    url: "https://m.fanfiction.net/s/99200022/2/The-Adventure-of-the-Repeated-Tuesday",
  });

  const handle = dom.window.document.querySelector("[data-trace-story-handle]");
  assert.match(handle.textContent || "", /Adding…/);

  autoTrackCallback({
    ok: true,
    entryId: "00000000-0000-4000-8000-000000721546",
    state: {
      accountId: "acct-story",
      workKey: "ffn:99200022",
      operation: "auto_track",
      status: "saved",
      entryId: "00000000-0000-4000-8000-000000721546",
      entry: {
        status: "READING",
        readerStatus: "READING",
        canonicalReaderStatus: "READING",
        entryId: "00000000-0000-4000-8000-000000721546",
        chapters: { current: 2, total: 31 },
      },
    },
  });

  assert.equal(handle.disabled, false);
  assert.match(handle.textContent || "", /Reading.*2\/31/i);
});

test("auto-track failure uses the compact error states", () => {
  const cases = [
    {
      response: {
        ok: false,
        error: "free_limit_reached",
        capacity: { blocked: true, prompt: true },
      },
      expected: /Full/i,
      disabled: false,
    },
    { response: { ok: false, error: "auth_expired" }, expected: /Reconnect/i, disabled: false },
    { response: { ok: false, error: "http_503" }, expected: /^Not saved$/, disabled: false },
  ];

  for (const item of cases) {
    const { dom, autoTrackCallback } = createStoryAutoTrackPendingHarness({
      holdAutoTrack: true,
    });
    const handle = dom.window.document.querySelector("[data-trace-story-handle]");
    assert.match(handle.textContent || "", /Adding…/);

    autoTrackCallback(item.response);

    assert.match(handle.textContent || "", item.expected);
    assert.equal(handle.disabled, item.disabled);
    if (item.response.error === "free_limit_reached") {
      assert.ok(dom.window.document.querySelector("[data-trace-capacity-notice]"));
      handle.click();
      const sheet = dom.window.document.querySelector("[data-trace-story-sheet]");
      assert.equal(sheet.getAttribute("data-trace-open"), "1");
      assert.match(sheet.textContent || "", /wasn’t added/i);
      assert.match(sheet.textContent || "", /See Trace Unlimited/i);
      assert.match(sheet.textContent || "", /Open Library/i);
    }
    if (item.response.error === "auth_expired") {
      handle.click();
      const sheet = dom.window.document.querySelector("[data-trace-story-sheet]");
      assert.equal(sheet.getAttribute("data-trace-open"), "1");
    }
  }
});

test("reconnect asks Safari to refresh native auth on resume", () => {
  const { dom, sent } = createStoryAutoTrackPendingHarness({
    store: {
      authToken: undefined,
      traceAuthState: { state: "reconnect_required" },
      prefAutoTrackEnabled: false,
    },
    authRefreshResponse: { ok: true },
    authRefreshStorePatch: {
      authToken: "refreshed-token",
      traceAuthState: { state: "connected" },
    },
  });

  const handle = dom.window.document.querySelector("[data-trace-story-handle]");
  assert.match(handle.textContent || "", /Reconnect/i);

  dom.window.dispatchEvent(new dom.window.Event("focus"));

  assert.equal(
    sent.filter((msg) => msg.type === "TRACE_IOS_AUTH_REFRESH_REQUEST").length,
    1,
  );
  assert.match(handle.textContent || "", /Add to Trace/i);
});

test("reconnect never calls the retired auth-refresh route", () => {
  const { dom, sent } = createStoryAutoTrackPendingHarness({
    sessionMode: "kernel",
    store: { prefAutoTrackEnabled: false },
    projectionResponse: {
      ok: true,
      snapshot: {
        state: "reconnect_required",
        reason: "credential_missing",
        canExecuteAuthenticated: false,
      },
      projection: {
        entries: {},
        workPreferences: {},
        syncVersion: null,
      },
    },
  });

  const handle = dom.window.document.querySelector("[data-trace-story-handle]");
  assert.match(handle.textContent || "", /Reconnect/i);
  dom.window.dispatchEvent(new dom.window.Event("focus"));

  assert.equal(
    sent.filter((msg) => msg.type === "TRACE_IOS_AUTH_REFRESH_REQUEST").length,
    0,
  );
  assert.match(handle.textContent || "", /Reconnect/i);
});

test("focus-add retries quick-add after a retryable failure", async () => {
  const entryId = "00000000-0000-4000-8000-000000721546";
  const { dom, sent, autoTrackCallback, sendRuntimeMessage } =
    createStoryAutoTrackPendingHarness({
      holdAutoTrack: true,
      quickAddResponse: {
        ok: true,
        entryId,
        state: {
          accountId: "acct-story",
          workKey: "ffn:99200022",
          operation: "quick_add",
          status: "saved",
          entryId,
          entry: {
            status: "PLANNING",
            readerStatus: "PLANNING",
            canonicalReaderStatus: "SAVED",
            entryId,
          },
        },
      },
    });

  const handle = dom.window.document.querySelector("[data-trace-story-handle]");
  assert.match(handle.textContent || "", /Adding…/);

  autoTrackCallback({ ok: false, error: "confirmation_missing" });

  assert.match(handle.textContent || "", /^Not saved$/);
  assert.equal(handle.disabled, false);

  const response = await sendRuntimeMessage({
    type: "TRACE_FIRST_STORY_FOCUS_ADD",
  });

  assert.deepEqual(plainJson(response), { ok: true, state: "saved" });
  assert.equal(
    sent.filter((msg) => msg.type === "TRACE_QUICK_ADD").length,
    1,
  );
});

test("AO3 handle sits centered below the title and byline", () => {
  const dom = new JSDOM(
    "<!doctype html><html><body><h2 class='title heading'>Demo AO3 Work</h2><h3 class='byline heading'><a rel='author' href='/users/demo/pseuds/demo'>demo</a></h3><dl class='work meta group'><dt class='chapters'>Chapters:</dt><dd class='chapters'>1/1</dd></dl></body></html>",
    {
      url: "https://archiveofourown.org/works/99812345",
      contentType: "text/html",
      runScripts: "outside-only",
    },
  );
  const collectorSrc = fs.readFileSync(
    path.join(
      __dirname,
      "..",
      "Shared (Extension)",
      "Resources",
      "collector.js",
    ),
    "utf8",
  );
  const chrome = {
    runtime: {
      onMessage: { addListener() {} },
      sendMessage(_msg, cb) {
        if (typeof cb === "function") cb({ ok: true });
      },
      lastError: null,
    },
    storage: {
      local: {
        get(_keys, cb) {
          cb({
            authToken: "test-token",
            prefAutoTrackEnabled: false,
            libraryOverlayCache: { entries: {} },
          });
        },
        set(_value, cb) {
          if (typeof cb === "function") cb();
        },
      },
      onChanged: { addListener() {} },
    },
  };

  installCollectorChrome(dom, chrome);
  dom.window.eval(collectorTestSource(collectorSrc));
  dom.window.document.dispatchEvent(
    new dom.window.Event("DOMContentLoaded", { bubbles: true }),
  );

  const byline = dom.window.document.querySelector("h3.byline.heading");
  const wrap = dom.window.document.querySelector("[data-trace-quick-add-wrap]");
  const handle = dom.window.document.querySelector("[data-trace-story-handle]");
  const sheet = dom.window.document.querySelector("[data-trace-story-sheet]");

  assert.ok(wrap);
  assert.equal(byline.nextElementSibling, wrap);
  assert.match(wrap.getAttribute("style") || "", /justify-content:\s*center/i);
  assert.ok(sheet);
  assert.equal(sheet.parentElement, dom.window.document.documentElement);
  assert.equal(sheet.getAttribute("data-trace-story-sheet-placement"), "popover");
  assert.match(sheet.getAttribute("style") || "", /position:\s*absolute/i);
  assert.match(sheet.getAttribute("style") || "", /top:/i);
  assert.match(sheet.getAttribute("style") || "", /left:/i);
  assert.match(sheet.getAttribute("style") || "", /bottom:\s*auto/i);
  assert.equal(handle.textContent || "", "+ Add to Trace");
  assert.equal(handle.getAttribute("data-trace-story-handle-state"), "add");
});

test("mobile story keeps Trace sheet as fixed bottom sheet", () => {
  const dom = domFromFixture(
    "ffn_story_mobile.html",
    "https://m.fanfiction.net/s/99200022/1/The-Adventure-of-the-Repeated-Tuesday",
  );
  dom.window.matchMedia = (query) => ({
    matches: String(query).includes("max-width: 640px"),
    media: String(query),
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {
      return false;
    },
  });
  const collectorSrc = fs.readFileSync(
    path.join(
      __dirname,
      "..",
      "Shared (Extension)",
      "Resources",
      "collector.js",
    ),
    "utf8",
  );
  const chrome = {
    runtime: {
      onMessage: { addListener() {} },
      sendMessage(_msg, cb) {
        if (typeof cb === "function") cb({ ok: true });
      },
      lastError: null,
    },
    storage: {
      local: {
        get(_keys, cb) {
          cb({
            authToken: "test-token",
            prefAutoTrackEnabled: false,
            libraryOverlayCache: {
              entries: {
                "ffn:99200022": {
                  entryId: "entry-mobile-bottom-sheet",
                  status: "READING",
                  readerStatus: "READING",
                  chapters: { current: 1, total: 31 },
                },
              },
            },
          });
        },
        set(_value, cb) {
          if (typeof cb === "function") cb();
        },
      },
      onChanged: { addListener() {} },
    },
  };

  installCollectorChrome(dom, chrome);
  dom.window.eval(collectorTestSource(collectorSrc));
  dom.window.document.dispatchEvent(
    new dom.window.Event("DOMContentLoaded", { bubbles: true }),
  );

  const sheet = dom.window.document.querySelector("[data-trace-story-sheet]");
  assert.ok(sheet);
  assert.equal(sheet.parentElement, dom.window.document.documentElement);
  assert.equal(sheet.getAttribute("data-trace-story-sheet-placement"), "bottom");
  assert.match(sheet.getAttribute("style") || "", /position:\s*fixed/i);
  assert.match(sheet.getAttribute("style") || "", /bottom:/i);
  assert.match(sheet.getAttribute("style") || "", /max-height:\s*calc\(100dvh - 8px\)/i);
  assert.doesNotMatch(sheet.getAttribute("style") || "", /max-height:\s*min\(70vh,\s*460px\)/i);
  // The shared sheet frame: edge to edge, like the saved-filters sheet.
  assert.match(sheet.getAttribute("style") || "", /(^|;)\s*width:\s*100%/i);
  assert.match(sheet.getAttribute("style") || "", /max-width:\s*430px/i);
  assert.match(sheet.getAttribute("style") || "", /left:\s*0/i);
  assert.doesNotMatch(sheet.getAttribute("style") || "", /translateX/i);

  const handle = dom.window.document.querySelector("[data-trace-story-handle]");
  assert.ok(handle);
  handle.click();
  assert.equal(sheet.getAttribute("aria-hidden"), "false");
  assert.equal(dom.window.document.body.style.overflow, "hidden");
  const grabber = sheet.querySelector("[data-trace-bottom-sheet-grabber]");
  assert.ok(grabber, "expected bottom sheet grabber");
  assert.match(grabber.getAttribute("style") || "", /height:\s*28px/i);
  assert.match(grabber.getAttribute("style") || "", /cursor:\s*grab/i);
  grabber.dispatchEvent(new dom.window.MouseEvent("pointerdown", { bubbles: true, clientY: 100 }));
  grabber.dispatchEvent(new dom.window.MouseEvent("pointermove", { bubbles: true, clientY: 172 }));
  grabber.dispatchEvent(new dom.window.MouseEvent("pointerup", { bubbles: true, clientY: 172 }));
  assert.equal(sheet.getAttribute("aria-hidden"), "true");
  assert.equal(dom.window.document.body.style.overflow, "");
});

function createStorySheetModalHarness(options = {}) {
  const dom = new JSDOM(
    "<!doctype html><html><body style='position:relative'><a id='before' href='#before'>Before</a><h2 class='title heading'>Accessible AO3 Work</h2><h3 class='byline heading'><a rel='author' href='/users/demo/pseuds/demo'>demo</a></h3><dl class='work meta group'><dt class='chapters'>Chapters:</dt><dd class='chapters'>4/12</dd></dl><div id='chapters'><div class='chapter' id='chapter-4'><p>Test chapter.</p></div></div></body></html>",
    {
      url: "https://archiveofourown.org/works/99877890/chapters/998000004",
      contentType: "text/html",
      runScripts: "outside-only",
    },
  );
  dom.window.matchMedia = (query) => ({
    matches:
      (options.mobile === true && String(query).includes("max-width: 640px")) ||
      (options.reducedMotion === true && String(query).includes("prefers-reduced-motion")),
    media: String(query),
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {
      return false;
    },
  });
  const collectorSrc = fs.readFileSync(
    path.join(__dirname, "..", "Shared (Extension)", "Resources", "collector.js"),
    "utf8",
  );
  const entry = {
    entryId: "entry-story-modal",
    status: "READING",
    readerStatus: "READING",
    chapters: { current: 4, total: 12 },
  };
  const chrome = {
    runtime: {
      onMessage: { addListener() {} },
      sendMessage(message, callback) {
        if (
          typeof options.onSendMessage === "function" &&
          options.onSendMessage(message, callback) === true
        ) {
          return;
        }
        if (typeof callback === "function") callback({ ok: true });
      },
      lastError: null,
    },
    storage: {
      local: {
        get(_keys, callback) {
          callback({
            authToken: "test-token",
            prefAutoTrackEnabled: false,
            libraryOverlayCache: {
              entries: { "ao3:99877890": entry },
            },
          });
        },
        set(_value, callback) {
          if (typeof callback === "function") callback();
        },
      },
      onChanged: { addListener() {} },
    },
  };
  installCollectorChrome(dom, chrome);
  dom.window.eval(collectorTestSource(collectorSrc));
  dom.window.document.dispatchEvent(
    new dom.window.Event("DOMContentLoaded", { bubbles: true }),
  );
  return { dom, entry };
}

test("bottom sheet traps focus and restores on Escape or click out", async () => {
  const { dom } = createStorySheetModalHarness({ mobile: true });
  Object.defineProperty(dom.window, "scrollX", { value: 8, configurable: true });
  Object.defineProperty(dom.window, "scrollY", { value: 360, configurable: true });
  const restoredScroll = [];
  dom.window.scrollTo = (x, y) => restoredScroll.push([x, y]);
  const handle = dom.window.document.querySelector("[data-trace-story-handle]");
  const sheet = dom.window.document.querySelector("[data-trace-story-sheet]");

  handle.focus();
  handle.click();
  await delay(20);
  assert.equal(handle.getAttribute("aria-haspopup"), "dialog");
  assert.equal(handle.getAttribute("aria-controls"), sheet.id);
  assert.equal(handle.getAttribute("aria-expanded"), "true");
  assert.equal(sheet.getAttribute("role"), "dialog");
  assert.equal(sheet.getAttribute("aria-modal"), "true");
  const title = dom.window.document.getElementById(sheet.getAttribute("aria-labelledby"));
  const description = dom.window.document.getElementById(sheet.getAttribute("aria-describedby"));
  assert.ok(title);
  assert.match(title.textContent || "", /Accessible AO3 Work/i);
  assert.ok(description);
  assert.match(description.textContent || "", /reading status or hide this story/i);
  const statusGroup = sheet.querySelector("[data-trace-status-choices] [role='radiogroup']");
  const ratingGroup = sheet.querySelector("[data-trace-rating-control] [role='group']");
  assert.equal(
    dom.window.document.getElementById(statusGroup.getAttribute("aria-labelledby")).textContent,
    "Reading status",
  );
  assert.equal(
    dom.window.document.getElementById(ratingGroup.getAttribute("aria-labelledby")).textContent,
    "Your rating",
  );
  const firstRating = sheet.querySelector("[data-trace-rating-choice='1']");
  assert.equal(firstRating.getAttribute("aria-label"), "Set rating to 1 out of 5");
  assert.equal(firstRating.getAttribute("aria-pressed"), "false");
  assert.equal(dom.window.document.body.hasAttribute("inert"), true);
  assert.equal(dom.window.document.body.style.position, "fixed");
  assert.equal(dom.window.document.body.style.top, "-360px");
  // Focus lands on the sheet's title, not the selected chip (P33).
  assert.equal(dom.window.document.activeElement.id, "trace-story-sheet-title");
  assert.equal(dom.window.document.activeElement.getAttribute("tabindex"), "-1");

  const focusables = Array.from(sheet.querySelectorAll("button:not([disabled]), a[href]"));
  focusables.at(-1).focus();
  sheet.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
  assert.equal(dom.window.document.activeElement, focusables[0]);
  focusables[0].focus();
  sheet.dispatchEvent(
    new dom.window.KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true }),
  );
  assert.equal(dom.window.document.activeElement, focusables.at(-1));

  Object.defineProperty(dom.window, "scrollY", { value: 0, configurable: true });
  dom.window.document.dispatchEvent(
    new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );
  assert.equal(sheet.getAttribute("aria-hidden"), "true");
  assert.equal(sheet.getAttribute("aria-modal"), "false");
  assert.equal(handle.getAttribute("aria-expanded"), "false");
  assert.equal(dom.window.document.body.hasAttribute("inert"), false);
  assert.equal(dom.window.document.body.style.position, "relative");
  assert.deepEqual(restoredScroll, [[8, 360]]);
  assert.equal(dom.window.document.activeElement, handle);

  handle.click();
  await delay(20);
  const outsideClick = new dom.window.MouseEvent("click", { bubbles: true, cancelable: true });
  const outsideDispatched = dom.window.document.body.dispatchEvent(outsideClick);
  assert.equal(outsideDispatched, false);
  assert.equal(outsideClick.defaultPrevented, true);
  assert.equal(sheet.getAttribute("aria-hidden"), "true");
  assert.equal(dom.window.document.activeElement, handle);
});

test("sheet teardown restores the page when its anchor goes", async () => {
  const { dom } = createStorySheetModalHarness({ mobile: true });
  const handle = dom.window.document.querySelector("[data-trace-story-handle]");
  handle.click();
  await delay(20);
  assert.equal(dom.window.document.body.hasAttribute("inert"), true);

  dom.window.eval("removeQuickAddElements()");

  assert.equal(dom.window.document.querySelector("[data-trace-story-sheet]"), null);
  assert.equal(dom.window.document.querySelector("[data-trace-story-handle]"), null);
  assert.equal(dom.window.document.body.hasAttribute("inert"), false);
  assert.equal(dom.window.document.body.style.position, "relative");
  assert.equal(dom.window.document.documentElement.style.overflow, "");
});

test("desktop popover scrolls with the page and closes off-screen", async () => {
  const { dom } = createStorySheetModalHarness();
  Object.defineProperty(dom.window, "innerWidth", { value: 1000, configurable: true });
  Object.defineProperty(dom.window, "innerHeight", { value: 700, configurable: true });
  Object.defineProperty(dom.window, "scrollY", { value: 600, configurable: true });
  const handle = dom.window.document.querySelector("[data-trace-story-handle]");
  const sheet = dom.window.document.querySelector("[data-trace-story-sheet]");
  let handleTop = 100;
  handle.getBoundingClientRect = () => ({
    top: handleTop, bottom: handleTop + 30, left: 460, right: 540, width: 80, height: 30,
  });
  handle.focus();
  handle.click();
  await delay(20);

  assert.equal(sheet.getAttribute("data-trace-story-sheet-placement"), "popover");
  assert.equal(sheet.getAttribute("aria-modal"), "false");
  assert.match(sheet.getAttribute("style") || "", /position:\s*absolute/i);
  assert.equal(sheet.style.top, "738px", "placed in document coordinates below the handle");
  const body = dom.window.document.body;
  assert.equal(body.hasAttribute("inert"), false);
  assert.equal(body.style.overflow, "");
  assert.equal(body.style.position, "relative");
  assert.equal(dom.window.document.documentElement.style.overflow, "");
  assert.ok(sheet.contains(dom.window.document.activeElement), "focus moves into the popover");

  handleTop = -10;
  dom.window.dispatchEvent(new dom.window.Event("scroll"));
  assert.equal(sheet.getAttribute("aria-hidden"), "false", "a partly visible handle keeps it open");

  handleTop = 720;
  dom.window.dispatchEvent(new dom.window.Event("scroll"));
  assert.equal(sheet.getAttribute("aria-hidden"), "true");
  assert.equal(handle.getAttribute("aria-expanded"), "false");
  assert.equal(dom.window.document.activeElement, handle);

  handleTop = 100;
  handle.click();
  await delay(20);
  dom.window.document.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  assert.equal(sheet.getAttribute("aria-hidden"), "true");
  handle.click();
  await delay(20);
  dom.window.document.body.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true }));
  assert.equal(sheet.getAttribute("aria-hidden"), "true");
});

test("desktop popover picks the visible side of its trigger", () => {
  const { dom } = createStorySheetModalHarness();
  Object.defineProperty(dom.window, "innerWidth", { value: 800, configurable: true });
  Object.defineProperty(dom.window, "innerHeight", { value: 640, configurable: true });
  const handle = dom.window.document.querySelector("[data-trace-story-handle]");
  const sheet = dom.window.document.querySelector("[data-trace-story-sheet]");
  handle.getBoundingClientRect = () => ({
    top: 590,
    right: 790,
    bottom: 620,
    left: 710,
    width: 80,
    height: 30,
  });
  sheet.getBoundingClientRect = () => ({
    top: 0,
    right: 360,
    bottom: 420,
    left: 0,
    width: 360,
    height: 420,
  });

  handle.click();
  assert.equal(sheet.getAttribute("data-trace-popover-side"), "above");
  assert.equal(sheet.style.top, "162px");
  assert.equal(sheet.style.left, "430px");
  assert.equal(sheet.style.maxHeight, "620px");
});

test("sheet keeps a pending change open and announces it", async () => {
  let pendingCallback = null;
  const { dom } = createStorySheetModalHarness({
    onSendMessage(message, callback) {
      if (message.type !== "TRACE_SET_READER_STATUS") return false;
      pendingCallback = callback;
      return true;
    },
  });
  const handle = dom.window.document.querySelector("[data-trace-story-handle]");
  handle.click();
  dom.window.document
    .querySelector("[data-trace-story-sheet] [data-trace-status-choice='FINISHED']")
    .click();
  await delay(20);

  const sheet = dom.window.document.querySelector("[data-trace-story-sheet]");
  const live = dom.window.document.querySelector("[data-trace-story-live-region]");
  assert.ok(live);
  assert.equal(sheet.getAttribute("data-trace-modal-pending"), "1");
  assert.equal(sheet.getAttribute("aria-busy"), "true");
  assert.match(live.textContent || "", /Saving reading status as Finished/i);
  dom.window.document.dispatchEvent(
    new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );
  assert.equal(sheet.getAttribute("aria-hidden"), "false");
  await delay(20);
  assert.match(live.textContent || "", /still in progress/i);

  pendingCallback({ ok: true, status: "FINISHED" });
  await delay(30);
  assert.match(live.textContent || "", /Reading status saved as Finished/i);
  assert.notEqual(sheet.getAttribute("data-trace-modal-pending"), "1");
  assert.equal(sheet.hasAttribute("aria-busy"), false);
});

function askingStorySheet(ask, onStatus, until = () => Date.now() + 24 * 60 * 60 * 1000) {
  const sent = [];
  const { dom, entry } = createStorySheetModalHarness({
    onSendMessage(message, callback) {
      if (message.type === "TRACE_WORK_STATE_GET") {
        const answer = typeof ask === "function" ? ask() : ask;
        callback({
          ok: true,
          state: {
            workKey: "ao3:99877890",
            status: "saved",
            entryId: "entry-story-modal",
            entry: {
              entryId: "entry-story-modal",
              status: "READING",
              readerStatus: "READING",
              chapters: { current: 4, total: 12 },
              lastReadAt: new Date().toISOString(),
            },
            syncVersion: new Date().toISOString(),
            ...(answer === undefined ? {} : { askWhenRead: answer, askWhenReadUntil: until() }),
          },
        });
        return true;
      }
      if (message.type !== "TRACE_SET_READER_STATUS") return false;
      sent.push(message);
      onStatus?.(message, callback);
      return true;
    },
  });
  return { dom, entry, sent };
}

test("sheet asks when it was read before marking it Finished", async () => {
  const { dom, sent } = askingStorySheet(true, (_message, callback) => callback({ ok: true }));
  await delay(20);
  const document = dom.window.document;
  document.querySelector("[data-trace-story-handle]").click();
  await delay(20);
  const sheet = document.querySelector("[data-trace-story-sheet]");
  assert.match(sheet.textContent || "", /Last read today/);
  sheet.querySelector("[data-trace-status-choice='FINISHED']").click();
  await delay(10);

  assert.equal(sent.length, 0);
  const panel = sheet.querySelector("[data-trace-status-question='FINISHED']");
  assert.ok(panel);
  assert.equal(panel.getAttribute("role"), "group");
  assert.equal(document.getElementById(panel.getAttribute("aria-labelledby")).textContent, "When did you read it?");
  const year = new Date().getFullYear();
  const january = new Date().getMonth() === 0;
  assert.deepEqual(
    Array.from(panel.querySelectorAll("button")).map((button) => button.textContent),
    ["Just now", january ? "Last year" : "Earlier this year", "Longer ago", "Cancel"],
  );
  assert.equal(document.activeElement, panel.querySelector("button"));

  panel.querySelector("[data-trace-status-answer='before']").click();
  await delay(30);
  const asked = january ? year - 1 : year;
  assert.equal(sent.length, 1);
  assert.deepEqual(plainJson(sent[0].payload), {
    workKey: "ao3:99877890",
    entryId: "entry-story-modal",
    status: "FINISHED",
    readEarlier: { beforeYear: asked },
  });
  assert.match(
    document.querySelector("[data-trace-story-live-region]").textContent || "",
    new RegExp(`Reading status saved as Finished, before ${asked}`),
  );
  assert.doesNotMatch(document.querySelector("[data-trace-story-sheet]").textContent || "", /Last read today/);
});

test("sheet Cancel goes back to the status choices", async () => {
  const { dom, sent } = askingStorySheet(true);
  await delay(20);
  const document = dom.window.document;
  document.querySelector("[data-trace-story-handle]").click();
  await delay(20);
  const sheet = document.querySelector("[data-trace-story-sheet]");
  const dropped = sheet.querySelector("[data-trace-status-choice='DROPPED']");
  dropped.click();
  await delay(10);
  sheet.querySelector("[data-trace-status-question-cancel]").click();

  assert.equal(sheet.querySelector("[data-trace-status-question]"), null);
  assert.notEqual(sheet.querySelector("[data-trace-status-choices] [role='radiogroup']").style.display, "none");
  assert.equal(document.activeElement, dropped);
  assert.equal(sent.length, 0);
});

test("sheet sends Just now as a plain status", async () => {
  const { dom, sent } = askingStorySheet(true, (_message, callback) => callback({ ok: true }));
  await delay(20);
  const document = dom.window.document;
  document.querySelector("[data-trace-story-handle]").click();
  await delay(20);
  const sheet = document.querySelector("[data-trace-story-sheet]");
  sheet.querySelector("[data-trace-status-choice='DROPPED']").click();
  await delay(10);
  sheet.querySelector("[data-trace-status-answer='now']").click();
  await delay(20);

  assert.equal(sent.length, 1);
  assert.equal(Object.hasOwn(sent[0].payload, "readEarlier"), false);
  assert.equal(sent[0].payload.status, "DROPPED");
});

function finishedStorySheet(onStatus) {
  const sent = [];
  const { dom } = createStorySheetModalHarness({
    onSendMessage(message, callback) {
      if (message.type === "TRACE_WORK_STATE_GET") {
        callback({ ok: true, state: {
          workKey: "ao3:99877890", status: "saved", entryId: "entry-story-modal",
          entry: { entryId: "entry-story-modal", status: "COMPLETED", readerStatus: "COMPLETED",
            canonicalReaderStatus: "FINISHED", chapters: { current: 12, total: 12 } },
          syncVersion: new Date().toISOString(),
        } });
        return true;
      }
      if (message.type !== "TRACE_SET_READER_STATUS") return false;
      sent.push(plainJson(message.payload));
      callback(onStatus ? onStatus(message) : { ok: true });
      return true;
    },
  });
  return { dom, sent };
}

async function openFinishedSheet(h) {
  await delay(20);
  h.dom.window.document.querySelector("[data-trace-story-handle]").click();
  await delay(20);
  return h.dom.window.document.querySelector("[data-trace-story-sheet]");
}

test("sheet asks before a story leaves Finished", async () => {
  const h = finishedStorySheet();
  const sheet = await openFinishedSheet(h);
  for (const [status, label] of [["SAVED", "Saved"], ["READING", "Reading"], ["CAUGHT_UP", "Caught up"], ["PAUSED", "Paused"], ["DROPPED", "Dropped"]]) {
    sheet.querySelector(`[data-trace-status-choice='${status}']`).click();
    const panel = sheet.querySelector(`[data-trace-status-question='${status}']`);
    assert.equal(h.dom.window.document.getElementById(panel.getAttribute("aria-labelledby")).textContent, `Change Finished to ${label}?`);
    assert.deepEqual([...panel.querySelectorAll("button")].map((button) => button.textContent),
      ["Read it again", "I didn’t finish it", "Cancel"]);
    panel.querySelector("[data-trace-status-question-cancel]").click();
    assert.equal(sheet.querySelector("[data-trace-status-question]"), null);
  }
  assert.deepEqual(h.sent, []);
  h.dom.window.close();
});

for (const answer of ["readAgain", "didNotFinish"]) {
  test(`sheet sends ${answer}`, async () => {
    const h = finishedStorySheet();
    const sheet = await openFinishedSheet(h);
    sheet.querySelector("[data-trace-status-choice='READING']").click();
    sheet.querySelector(`[data-trace-status-answer='${answer}']`).click();
    await delay(20);
    assert.deepEqual(h.sent, [
      { workKey: "ao3:99877890", entryId: "entry-story-modal", status: "READING", leaveFinished: answer },
    ]);
    assert.match(h.dom.window.document.querySelector("[data-trace-story-handle]").textContent, /Reading/);
    h.dom.window.close();
  });
}

for (const ask of [false, undefined]) {
  test(`sheet saves Finished straight away when Trace says ${String(ask)}`, async () => {
    const { dom, sent } = askingStorySheet(ask, (_message, callback) => callback({ ok: true }));
    await delay(20);
    const document = dom.window.document;
    document.querySelector("[data-trace-story-handle]").click();
    await delay(20);
    document.querySelector("[data-trace-story-sheet] [data-trace-status-choice='FINISHED']").click();
    await delay(20);

    assert.equal(document.querySelector("[data-trace-status-question]"), null);
    assert.equal(sent.length, 1);
    assert.equal(Object.hasOwn(sent[0].payload, "readEarlier"), false);
  });
}

async function chooseInSheet(dom, status) {
  const document = dom.window.document;
  if (!document.querySelector("[data-trace-story-sheet][data-trace-open='1']")) {
    document.querySelector("[data-trace-story-handle]").click();
    await delay(20);
  }
  document.querySelector(`[data-trace-story-sheet] [data-trace-status-choice='${status}']`).click();
  await delay(20);
}

test("sheet doesn't ask once Trace's answer has run out", async () => {
  const { dom, sent } = askingStorySheet(true, (_message, callback) => callback({ ok: true }), () => Date.now() - 1);
  await delay(20);
  await chooseInSheet(dom, "FINISHED");

  assert.equal(dom.window.document.querySelector("[data-trace-status-question]"), null);
  assert.equal(sent.length, 1);
});

test("sheet stops asking when Trace no longer has the answer", async () => {
  let ask = true;
  const { dom, sent } = askingStorySheet(() => ask, (_message, callback) => callback({ ok: true }));
  await delay(20);
  ask = undefined;
  dom.window.dispatchEvent(new dom.window.Event("online"));
  await delay(20);
  await chooseInSheet(dom, "FINISHED");

  assert.equal(dom.window.document.querySelector("[data-trace-status-question]"), null);
  assert.equal(sent.length, 1);
});

test("sheet stops asking after any status change", async () => {
  const { dom, sent } = askingStorySheet(true, (_message, callback) => callback({ ok: true }));
  await delay(20);
  await chooseInSheet(dom, "PAUSED");
  await chooseInSheet(dom, "FINISHED");

  assert.equal(dom.window.document.querySelector("[data-trace-status-question]"), null);
  assert.deepEqual(sent.map((message) => message.payload.status), ["PAUSED", "FINISHED"]);
});

test("sheet shows why a year answer was refused", async () => {
  const { dom } = askingStorySheet(true, (_message, callback) =>
    callback({ ok: false, error: "already_finished" }));
  await delay(20);
  const document = dom.window.document;
  document.querySelector("[data-trace-story-handle]").click();
  await delay(20);
  document.querySelector("[data-trace-story-sheet] [data-trace-status-choice='FINISHED']").click();
  await delay(10);
  document.querySelector("[data-trace-status-answer='year']").click();
  await delay(30);

  assert.match(
    document.querySelector("[data-trace-story-live-region]").textContent || "",
    /already Finished\. Open Trace to change its finish date/,
  );
});

for (const [status, error, label] of [
  ["FINISHED", "already_finished", "Finished"],
  ["DROPPED", "already_dropped", "Dropped"],
]) {
  test(`page button shows ${label} when the story already was`, async () => {
    const { dom } = askingStorySheet(true, (_message, callback) => callback({ ok: false, error }));
    await delay(20);
    await chooseInSheet(dom, status);
    const document = dom.window.document;
    document.querySelector("[data-trace-status-answer='year']").click();
    await delay(30);

    const handle = document.querySelector("[data-trace-story-handle]");
    assert.match(handle.textContent, new RegExp(label));
    assert.doesNotMatch(handle.textContent, /Update failed/);
    assert.equal(document.querySelector(`[data-trace-status-choice='${status}']`).getAttribute("aria-checked"), "true");
    assert.match(document.querySelector("[data-trace-status-choice-error]").textContent, new RegExp(`already ${label}`));
  });
}

test("page button still says Update failed for a real failure", async () => {
  const { dom } = askingStorySheet(false, (_message, callback) => callback({ ok: false, error: "unavailable" }));
  await delay(20);
  await chooseInSheet(dom, "FINISHED");

  assert.match(dom.window.document.querySelector("[data-trace-story-handle]").textContent, /Update failed/);
});

test("sheet says a story is already Dropped", async () => {
  const { dom } = askingStorySheet(true, (_message, callback) => callback({ ok: false, error: "already_dropped" }));
  await delay(20);
  await chooseInSheet(dom, "DROPPED");
  const document = dom.window.document;
  document.querySelector("[data-trace-status-answer='year']").click();
  await delay(30);

  const copy = /This story is already Dropped\. Your answer wasn’t saved\./;
  assert.match(document.querySelector("[data-trace-story-live-region]").textContent || "", copy);
  assert.match(document.querySelector("[data-trace-status-choice-error]").textContent || "", copy);
});

test("sheet keeps the question open when the page gets focus", async () => {
  const until = Date.now() + 60_000;
  const { dom, sent } = askingStorySheet(true, (_message, callback) => callback({ ok: true }), () => until);
  await delay(20);
  await chooseInSheet(dom, "FINISHED");
  const document = dom.window.document;
  const before = document.querySelector("[data-trace-status-question]");
  document.querySelector("[data-trace-status-answer='before']").focus();
  dom.window.dispatchEvent(new dom.window.Event("focus"));
  await delay(30);

  const panels = document.querySelectorAll("[data-trace-status-question='FINISHED']");
  assert.equal(panels.length, 1);
  assert.notEqual(panels[0], before);
  assert.equal(document.activeElement, panels[0].querySelector("[data-trace-status-answer='before']"));
  document.activeElement.click();
  await delay(20);
  assert.equal(sent.length, 1);
  assert.ok(sent[0].payload.readEarlier.beforeYear);
});

test("sheet drops the open question when Trace no longer has the answer", async () => {
  let ask = true;
  const { dom } = askingStorySheet(() => ask);
  await delay(20);
  await chooseInSheet(dom, "FINISHED");
  assert.ok(dom.window.document.querySelector("[data-trace-status-question]"));
  ask = undefined;
  dom.window.dispatchEvent(new dom.window.Event("online"));
  await delay(20);
  assert.equal(dom.window.document.querySelector("[data-trace-status-question]"), null);
});

test("sheet blocks overlapping changes during a save", async () => {
  let ratingCallback = null;
  let statusRequests = 0;
  const { dom } = createStorySheetModalHarness({
    onSendMessage(message, callback) {
      if (message.type === "TRACE_PATCH_LIBRARY_ENTRY") {
        ratingCallback = callback;
        return true;
      }
      if (message.type === "TRACE_SET_READER_STATUS") {
        statusRequests += 1;
        return true;
      }
      return false;
    },
  });
  dom.window.document.querySelector("[data-trace-story-handle]").click();
  await delay(20);
  const sheet = dom.window.document.querySelector("[data-trace-story-sheet]");
  sheet.querySelector("[data-trace-rating-choice='4']").click();
  sheet.querySelector("[data-trace-status-choice='FINISHED']").click();
  await delay(20);

  assert.equal(typeof ratingCallback, "function");
  assert.equal(statusRequests, 0);
  assert.equal(sheet.getAttribute("aria-busy"), "true");
  assert.match(
    dom.window.document.querySelector("[data-trace-story-live-region]").textContent || "",
    /still in progress/i,
  );

  ratingCallback({ ok: true });
  await delay(20);
  assert.equal(sheet.hasAttribute("aria-busy"), false);
});

test("bottom sheet drops drag motion under reduced motion", () => {
  const { dom } = createStorySheetModalHarness({ mobile: true, reducedMotion: true });
  const handle = dom.window.document.querySelector("[data-trace-story-handle]");
  handle.click();
  const sheet = dom.window.document.querySelector("[data-trace-story-sheet]");
  const grabber = sheet.querySelector("[data-trace-bottom-sheet-grabber]");
  grabber.dispatchEvent(new dom.window.MouseEvent("pointerdown", { bubbles: true, clientY: 100 }));
  grabber.dispatchEvent(new dom.window.MouseEvent("pointermove", { bubbles: true, clientY: 120 }));
  grabber.dispatchEvent(new dom.window.MouseEvent("pointerup", { bubbles: true, clientY: 120 }));
  assert.equal(sheet.style.transition, "");
  assert.equal(sheet.style.transform, "");
});

test("FFN desktop handle sits after the profile header", () => {
  const dom = new JSDOM(
    "<!doctype html><html><body><div id='profile_top'><b class='xcontrast_txt'>Demo FFN Work</b> by <a href='/u/99800001/demo'>demo</a><div class='xcontrast_txt'>A long enough story summary for Trace collection to ignore title-only nodes.</div><span class='xgray xcontrast_txt'>Rated: Fiction T - English - Chapters: 3 - Words: 12,345</span></div><div id='storytext'>Test chapter.</div></body></html>",
    {
      url: "https://www.fanfiction.net/s/99867890/1/Demo-FFN-Work",
      contentType: "text/html",
      runScripts: "outside-only",
    },
  );
  const collectorSrc = fs.readFileSync(
    path.join(
      __dirname,
      "..",
      "Shared (Extension)",
      "Resources",
      "collector.js",
    ),
    "utf8",
  );
  const chrome = {
    runtime: {
      onMessage: { addListener() {} },
      sendMessage(_msg, cb) {
        if (typeof cb === "function") cb({ ok: true });
      },
      lastError: null,
    },
    storage: {
      local: {
        get(_keys, cb) {
          cb({
            authToken: "test-token",
            prefAutoTrackEnabled: false,
            libraryOverlayCache: { entries: {} },
          });
        },
        set(_value, cb) {
          if (typeof cb === "function") cb();
        },
      },
      onChanged: { addListener() {} },
    },
  };

  installCollectorChrome(dom, chrome);
  dom.window.eval(collectorTestSource(collectorSrc));
  dom.window.document.dispatchEvent(
    new dom.window.Event("DOMContentLoaded", { bubbles: true }),
  );

  const profileTop = dom.window.document.querySelector("#profile_top");
  const wrap = dom.window.document.querySelector("[data-trace-quick-add-wrap]");
  const handle = dom.window.document.querySelector("[data-trace-story-handle]");

  assert.ok(wrap);
  assert.equal(profileTop.nextElementSibling, wrap);
  assert.equal(profileTop.querySelector("[data-trace-story-handle]"), null);
  assert.equal(handle.textContent || "", "+ Add to Trace");
  assert.equal(handle.getAttribute("data-trace-story-handle-state"), "add");
});

test("FFN mobile quick-add on chapter one shows planning", () => {
  const dom = domFromFixture(
    "ffn_story_mobile.html",
    "https://m.fanfiction.net/s/99200022/1/The-Adventure-of-the-Repeated-Tuesday"
  );
  const collectorSrc = fs.readFileSync(
    path.join(
      __dirname,
      "..",
      "Shared (Extension)",
      "Resources",
      "collector.js",
    ),
    "utf8",
  );

  const sent = [];
  const chrome = {
    runtime: {
      onMessage: { addListener() {} },
      sendMessage(msg, cb) {
        sent.push(msg);
        if (typeof cb === "function") cb({ ok: true, data: { entryId: "entry-1" } });
      },
      lastError: null,
    },
    storage: {
      local: {
        get(_keys, cb) {
          cb({
            authToken: "test-token",
            prefAutoTrackEnabled: false,
            libraryOverlayCache: { entries: {} },
          });
        },
        set(_value, cb) {
          if (typeof cb === "function") cb();
        },
      },
      onChanged: { addListener() {} },
    },
  };

  dom.window.setTimeout = (fn) => {
    fn();
    return 1;
  };
  installCollectorChrome(dom, chrome);
  dom.window.eval(collectorTestSource(collectorSrc));
  dom.window.document.dispatchEvent(
    new dom.window.Event("DOMContentLoaded", { bubbles: true }),
  );

  const handle = dom.window.document.querySelector("[data-trace-story-handle]");
  assert.ok(handle, "expected quick-add handle on FFN mobile story page");
  handle.click();

  const quickAdd1 = sent.find((msg) => msg && msg.payload && msg.payload.item);
  assert.ok(quickAdd1, "expected a quick-add message with a payload item");
  assert.equal(quickAdd1.payload.item.chn, 1);
  assert.match(handle.textContent || "", /Saved/i);
  assert.equal(dom.window.document.querySelector("[data-trace-status-choice]"), null);
});

test("FFN mobile quick-add on a later chapter shows progress", () => {
  const dom = domFromFixture(
    "ffn_story_mobile.html",
    "https://m.fanfiction.net/s/99200022/2/The-Adventure-of-the-Repeated-Tuesday"
  );
  const collectorSrc = fs.readFileSync(
    path.join(
      __dirname,
      "..",
      "Shared (Extension)",
      "Resources",
      "collector.js",
    ),
    "utf8",
  );

  const sent = [];
  const chrome = {
    runtime: {
      onMessage: { addListener() {} },
      sendMessage(msg, cb) {
        sent.push(msg);
        if (typeof cb === "function") cb({ ok: true });
      },
      lastError: null,
    },
    storage: {
      local: {
        get(_keys, cb) {
          cb({
            authToken: "test-token",
            prefAutoTrackEnabled: false,
            libraryOverlayCache: { entries: {} },
          });
        },
        set(_value, cb) {
          if (typeof cb === "function") cb();
        },
      },
      onChanged: { addListener() {} },
    },
  };

  dom.window.setTimeout = (fn) => {
    fn();
    return 1;
  };
  installCollectorChrome(dom, chrome);
  dom.window.eval(collectorTestSource(collectorSrc));
  dom.window.document.dispatchEvent(
    new dom.window.Event("DOMContentLoaded", { bubbles: true }),
  );

  const handle = dom.window.document.querySelector("[data-trace-story-handle]");
  assert.ok(handle, "expected quick-add handle on FFN mobile story page");
  handle.click();

  const quickAdd2 = sent.find((msg) => msg && msg.payload && msg.payload.item);
  assert.ok(quickAdd2, "expected a quick-add message with a payload item");
  assert.equal(quickAdd2.payload.item.chn, 2);
  assert.match(handle.textContent || "", /Reading.*2\/31/i);
});

test("FFN mobile quick-add offers status choices with an entryId", () => {
  const entryId = "00000000-0000-4000-8000-000000000321";
  const choices = [
    { label: "Saved", status: "SAVED", expected: /Saved/i },
    { label: "Reading", status: "READING", expected: /Reading/i },
    { label: "Caught up", status: "CAUGHT_UP", expected: /Caught up/i },
    { label: "Paused", status: "PAUSED", expected: /Paused/i },
    { label: "Finished", status: "FINISHED", expected: /Finished/i },
    { label: "Dropped", status: "DROPPED", expected: /Dropped/i },
  ];

  for (const choice of choices) {
    const dom = domFromFixture(
      "ffn_story_mobile.html",
      "https://m.fanfiction.net/s/99200022/1/The-Adventure-of-the-Repeated-Tuesday"
    );
    const collectorSrc = fs.readFileSync(
      path.join(
        __dirname,
        "..",
        "Shared (Extension)",
        "Resources",
        "collector.js",
      ),
      "utf8",
    );

    const sent = [];
    const chrome = {
      runtime: {
        onMessage: { addListener() {} },
        sendMessage(msg, cb) {
          sent.push(msg);
          if (msg.type === "TRACE_QUICK_ADD" && typeof cb === "function") {
            cb({ ok: true, entryId });
          } else if (msg.type === "TRACE_SET_READER_STATUS" && typeof cb === "function") {
            cb({ ok: true, entryId, status: msg.payload.status });
          }
        },
        lastError: null,
      },
      storage: {
        local: {
          get(_keys, cb) {
            cb({
              authToken: "test-token",
              prefAutoTrackEnabled: false,
              libraryOverlayCache: { entries: {} },
            });
          },
          set(_value, cb) {
            if (typeof cb === "function") cb();
          },
        },
        onChanged: { addListener() {} },
      },
    };

    dom.window.setTimeout = (fn) => {
      fn();
      return 1;
    };
    installCollectorChrome(dom, chrome);
    dom.window.eval(collectorTestSource(collectorSrc));
    dom.window.document.dispatchEvent(
      new dom.window.Event("DOMContentLoaded", { bubbles: true }),
    );

    const handle = dom.window.document.querySelector("[data-trace-story-handle]");
    handle.click();
    handle.click();

    const sheet = dom.window.document.querySelector("[data-trace-story-sheet]");
    assert.match(sheet.textContent || "", /Reading status/i);
    assert.deepEqual(
      Array.from(sheet.querySelectorAll("[data-trace-status-choice]")).map((button) => button.textContent),
      ["Saved", "Reading", "Caught up", "Paused", "Finished", "Dropped"],
    );
    const choiceBtn = sheet.querySelector(
      `[data-trace-status-choice='${choice.status}']`,
    );
    assert.ok(choiceBtn, `expected ${choice.label} status choice`);
    choiceBtn.click();

    assert.equal(sent.at(-1).type, "TRACE_SET_READER_STATUS");
    assert.deepEqual(plainJson(sent.at(-1).payload), {
      workKey: "ffn:99200022",
      entryId,
      status: choice.status,
    });
    assert.equal(sheet.getAttribute("data-trace-open"), "1");
    assert.equal(sheet.getAttribute("aria-hidden"), "false");
    assert.match(sheet.textContent || "", choice.expected);
  }
});

test("sheet shows status editing only for entries with an entryId", () => {
  const collectorSrc = fs.readFileSync(
    path.join(
      __dirname,
      "..",
      "Shared (Extension)",
      "Resources",
      "collector.js",
    ),
    "utf8",
  );
  const entryId = "00000000-0000-4000-8000-000000721546";

  for (const includeEntryId of [true, false]) {
    const dom = domFromFixture(
      "ffn_story_mobile.html",
      "https://m.fanfiction.net/s/99200022/1/The-Adventure-of-the-Repeated-Tuesday"
    );
    const sent = [];
    const entry = {
      status: "READING",
      readerStatus: "READING",
      chapters: { current: 3, total: 31 },
    };
    if (includeEntryId) entry.entryId = entryId;

    const chrome = {
      runtime: {
        onMessage: { addListener() {} },
        sendMessage(msg, cb) {
          sent.push(msg);
          if (msg.type === "TRACE_SET_READER_STATUS" && typeof cb === "function") {
            cb({ ok: true, entryId, status: msg.payload.status });
          }
        },
        lastError: null,
      },
      storage: {
        local: {
          get(_keys, cb) {
            cb({
              authToken: "test-token",
              libraryOverlayCache: {
                entries: {
                  "ffn:99200022": entry,
                },
              },
            });
          },
          set(_value, cb) {
            if (typeof cb === "function") cb();
          },
        },
        onChanged: { addListener() {} },
      },
    };

    installCollectorChrome(dom, chrome);
    dom.window.eval(collectorTestSource(collectorSrc));
    dom.window.document.dispatchEvent(
      new dom.window.Event("DOMContentLoaded", { bubbles: true }),
    );

    const handle = dom.window.document.querySelector("[data-trace-story-handle]");
    assert.ok(handle);
    assert.doesNotMatch(handle.getAttribute("style") || "", /inset 2px 0 0/i);
    handle.getBoundingClientRect = () => ({
      left: 120,
      top: 100,
      right: 200,
      bottom: 140,
      width: 80,
      height: 40,
    });
    handle.click();

    const sheet = dom.window.document.querySelector("[data-trace-story-sheet]");
    assert.equal(sheet.getAttribute("aria-hidden"), "false");
    assert.match(sheet.className || "", /\bx\b/);
    assert.match(sheet.className || "", /\bx-sheet\b/);
    assert.match(sheet.getAttribute("style") || "", /top:\s*148px/i);
    handle.click();
    assert.equal(sheet.getAttribute("aria-hidden"), "true");
    handle.click();
    assert.equal(sheet.getAttribute("aria-hidden"), "false");
    const header = sheet.querySelector("[data-trace-management-header]");
    assert.ok(header);
    assert.match(header.className || "", /\bx-sheet-head\b/);
    assert.match(header.textContent || "", /·\s*FanFiction\.net/i);
    assert.doesNotMatch(header.textContent || "", /Trace\s*·/i);
    assert.ok(sheet.querySelector(".x-sheet-body"));
    assert.ok(sheet.querySelector(".x-sheet-foot"));
    const choices = sheet.querySelector("[data-trace-status-choices]");
    if (!includeEntryId) {
      assert.equal(choices, null);
      continue;
    }

    assert.ok(choices);
    assert.ok(choices.querySelector(".x-sheet-label"));
    assert.ok(choices.querySelector(".x-seg"));
    const selected = choices.querySelector("[data-trace-status-selected='1']");
    assert.ok(selected);
    assert.equal(selected.getAttribute("data-trace-status-choice"), "READING");
    assert.equal(selected.getAttribute("role"), "radio");
    assert.equal(selected.getAttribute("aria-checked"), "true");
    assert.match(selected.className || "", /\bon\b/);
    assert.equal(sheet.querySelector("button[data-trace-quick-add]"), null);
    const hideBtn = sheet.querySelector("button[data-trace-hidden-action='hide']");
    assert.ok(hideBtn);
    assert.doesNotMatch(hideBtn.className || "", /\bicon-only\b/);
    assert.equal(hideBtn.textContent || "", "Hide in lists");
    assert.equal(hideBtn.getAttribute("aria-label"), "Hide this story in FanFiction.net lists");
    assert.deepEqual(
      Array.from(choices.querySelectorAll("[data-trace-status-choice]")).map((button) => button.textContent),
      ["Saved", "Reading", "Caught up", "Paused", "Finished", "Dropped"],
    );
    const finished = choices.querySelector("[data-trace-status-choice='FINISHED']");
    assert.ok(finished);
    finished.click();
    assert.deepEqual(plainJson(sent.at(-1)), {
      type: "TRACE_SET_READER_STATUS",
      payload: { workKey: "ffn:99200022", entryId, status: "FINISHED" },
    });
  }
});

test("selected status has a raised background and ink ring", () => {
  const dom = domFromFixture(
    "ffn_story_mobile.html",
    "https://m.fanfiction.net/s/99200022/1/The-Adventure-of-the-Repeated-Tuesday"
  );
  const collectorSrc = fs.readFileSync(
    path.join(
      __dirname,
      "..",
      "Shared (Extension)",
      "Resources",
      "collector.js",
    ),
    "utf8",
  );

  const chrome = {
    runtime: {
      onMessage: { addListener() {} },
      sendMessage() {},
      lastError: null,
    },
    storage: {
      local: {
        get(_keys, cb) {
          cb({
            authToken: "test-token",
            libraryOverlayCache: {
              entries: {
                "ffn:99200022": {
                  entryId: "00000000-0000-4000-8000-000000721546",
                  status: "PAUSED",
                  readerStatus: "PAUSED",
                  chapters: { current: 3, total: 31 },
                },
              },
            },
          });
        },
        set(_value, cb) {
          if (typeof cb === "function") cb();
        },
      },
      onChanged: { addListener() {} },
    },
  };

  installCollectorChrome(dom, chrome);
  dom.window.eval(collectorTestSource(collectorSrc));
  dom.window.document.dispatchEvent(
    new dom.window.Event("DOMContentLoaded", { bubbles: true }),
  );

  const handle = dom.window.document.querySelector("[data-trace-story-handle]");
  assert.ok(handle);
  handle.click();

  const sheet = dom.window.document.querySelector("[data-trace-story-sheet]");
  const selected = sheet.querySelector("[data-trace-status-selected='1']");
  assert.equal(selected.getAttribute("data-trace-status-choice"), "PAUSED");
  assert.match(selected.getAttribute("style") || "", /background:\s*var\(--trace-page-raised\)/i);
  assert.match(selected.getAttribute("style") || "", /box-shadow:\s*inset 0 0 0 2px var\(--trace-page-ink\)/i);
  assert.match(selected.getAttribute("style") || "", /border-radius:\s*12px/i);
  assert.match(
    selected.getAttribute("style") || "",
    /--sc:\s*var\(--trace-page-status-paused\)/i,
  );
  assert.doesNotMatch(
    selected.getAttribute("style") || "",
    /background:\s*rgba\(154,\s*149,\s*131,\s*0\.12\)/,
  );
});

test("Planning to Reading sends chapter 1 and shows 1/?", () => {
  const collectorSrc = fs.readFileSync(
    path.join(
      __dirname,
      "..",
      "Shared (Extension)",
      "Resources",
      "collector.js",
    ),
    "utf8",
  );
  const entryId = "00000000-0000-4000-8000-000000703885";
  const sent = [];
  const dom = domFromFixture(
    "ffn_story_mobile.html",
    "https://m.fanfiction.net/s/99200022/1/The-Adventure-of-the-Repeated-Tuesday"
  );
  const chrome = {
    runtime: {
      onMessage: { addListener() {} },
      sendMessage(msg, cb) {
        sent.push(msg);
        if (msg.type === "TRACE_AUTO_TRACK" && typeof cb === "function") {
          cb({
            ok: true,
            state: {
              workKey: "ffn:99200022",
              status: "saved",
              entryId,
              entry: {
                entryId,
                status: "PLANNING",
                readerStatus: "PLANNING",
                canonicalReaderStatus: "SAVED",
                chapters: { current: 0, total: null },
              },
            },
          });
          return;
        }
        if (msg.type === "TRACE_SET_READER_STATUS" && typeof cb === "function") {
          cb({ ok: true, entryId, status: msg.payload.status });
        }
      },
      lastError: null,
    },
    storage: {
      local: {
        get(_keys, cb) {
          cb({
            authToken: "test-token",
            libraryOverlayCache: {
              entries: {
                "ffn:99200022": {
                  entryId,
                  status: "PLANNING",
                  readerStatus: "PLANNING",
                  chapters: { current: 0, total: null },
                },
              },
            },
          });
        },
        set(_value, cb) {
          if (typeof cb === "function") cb();
        },
      },
      onChanged: { addListener() {} },
    },
  };

  installCollectorChrome(dom, chrome);
  dom.window.eval(collectorTestSource(collectorSrc));
  dom.window.document.dispatchEvent(
    new dom.window.Event("DOMContentLoaded", { bubbles: true }),
  );

  const handle = dom.window.document.querySelector("[data-trace-story-handle]");
  handle.click();
  const sheet = dom.window.document.querySelector("[data-trace-story-sheet]");
  const reading = sheet.querySelector("[data-trace-status-choice='READING']");
  assert.ok(reading);
  reading.click();

  assert.deepEqual(plainJson(sent.at(-1)), {
    type: "TRACE_SET_READER_STATUS",
    payload: {
      workKey: "ffn:99200022",
      entryId,
      status: "READING",
      progress: { unit: "CHAPTER", value: 1, total: null },
    },
  });
  assert.match(handle.textContent || "", /Reading\s*1\/\?/i);
  assert.equal(sheet.getAttribute("data-trace-open"), "1");
  assert.equal(sheet.getAttribute("aria-hidden"), "false");
  assert.doesNotMatch(handle.textContent || "", /·/i);
  assert.doesNotMatch(handle.textContent || "", /Reading\s*0\/\?/i);
});

test("finish watches AO3 chapter text and uses the finish endpoint", async () => {
  const collectorSrc = fs.readFileSync(
    path.join(__dirname, "..", "Shared (Extension)", "Resources", "collector.js"),
    "utf8",
  );
  const entryId = "00000000-0000-4000-8000-000000000777";
  const sent = [];
  let watchedBody = null;
  let toastShown = false;
  const dom = new JSDOM(
    `<!doctype html><html><body>
      <h2 class="title heading">AO3 Notes Boundary</h2>
      <h3 class="byline heading"><a rel="author" href="/users/demo/pseuds/demo">demo</a></h3>
      <ul class="required-tags"><li><span class="rating" title="Teen And Up Audiences"><span class="text">Teen</span></span><span title="Complete Work">Complete Work</span></li></ul>
      <dl class="work meta group"><dd class="chapters">1/1</dd><dd class="words">100</dd></dl>
      <div id="chapters">
        <div class="chapter" id="chapter-1">
          <div class="chapter preface group"><h3 class="title">Chapter 1</h3></div>
          <div class="userstuff module" role="article" data-test-id="chapter-text">
            <p>This is the actual story body.</p>
          </div>
          <div class="chapter preface group">
            <div class="end notes module" id="chapter_1_endnotes">
              <h3 class="heading">Notes:</h3>
              <blockquote class="userstuff"><p>Long end notes should not delay finish evidence.</p></blockquote>
            </div>
          </div>
        </div>
      </div>
    </body></html>`,
    {
      url: "https://archiveofourown.org/works/99800777/chapters/998000888",
      contentType: "text/html",
      runScripts: "outside-only",
    },
  );
  const chrome = {
    runtime: {
      onMessage: { addListener() {} },
      sendMessage(msg, cb) {
        sent.push(msg);
        if (
          msg.type === "TRACE_FINISH_QUALIFICATION_SIGNAL" &&
          msg.payload.state === "resolved" &&
          typeof cb === "function"
        ) {
          cb({
            ok: true,
            command: {
              kind: "acknowledged",
              state: "resolved",
              eventId: null,
              entry: {
                entryId,
                status: "FINISHED",
                readerStatus: "FINISHED",
                canonicalReaderStatus: "FINISHED",
                chapters: { current: 1, total: 1 },
              },
            },
          });
        }
      },
      lastError: null,
    },
    storage: {
      local: {
        get(_keys, cb) {
          cb({
            authToken: "test-token",
            libraryOverlayCache: {
              entries: {
                "ao3:99800777": {
                  entryId,
                  status: "READING",
                  readerStatus: "READING",
                  chapters: { current: 1, total: 1 },
                },
              },
            },
          });
        },
        set(_value, cb) {
          if (typeof cb === "function") cb();
        },
      },
      onChanged: { addListener() {} },
    },
  };

  dom.window.TraceFinishQualify = {
    onReachEnd(bodyEl, cb) {
      watchedBody = bodyEl;
      cb();
      return function () {};
    },
    toast() {
      toastShown = true;
    },
  };
  installCollectorChrome(dom, chrome);
  dom.window.eval(collectorTestSource(collectorSrc));
  dom.window.document.dispatchEvent(
    new dom.window.Event("DOMContentLoaded", { bubbles: true }),
  );
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(watchedBody, dom.window.document.querySelector("[data-test-id='chapter-text']"));
  assert.notEqual(watchedBody, dom.window.document.querySelector("#chapters"));
  assert.equal(toastShown, true);
  assert.equal(
    sent.filter((msg) => msg.type === "TRACE_FINISH_QUALIFICATION_SIGNAL").length,
    1,
  );
  assert.equal(sent.some((msg) => msg.type === "TRACE_PATCH_LIBRARY_ENTRY"), false);
  assert.deepEqual(plainJson(sent.find((msg) => msg.type === "TRACE_FINISH_QUALIFICATION_SIGNAL").payload), {
    entryId,
    workKey: "ao3:99800777",
    source: "ao3",
    chapter: 1,
    total: 1,
    state: "resolved",
    workStatus: "complete",
    resolutionSource: "source",
  });
});

test("one-shot finish progress survives the first Saved reply", async () => {
  const collectorSrc = fs.readFileSync(
    path.join(__dirname, "..", "Shared (Extension)", "Resources", "collector.js"),
    "utf8",
  );
  const entryId = "00000000-0000-4000-8000-000000000779";
  const sent = [];
  const endCallbacks = [];
  let autoTrackCallback = null;
  const dom = new JSDOM(
    `<!doctype html><html><body>
      <h2 class="title heading">Fast one-shot</h2>
      <h3 class="byline heading"><a rel="author">Author</a></h3>
      <ul class="required-tags"><li><span title="Complete Work">Complete Work</span></li></ul>
      <dl class="work meta group"><dd class="chapters">1/1</dd></dl>
      <div id="chapters"><div class="chapter" id="chapter-1">
        <div class="userstuff module" role="article"><p>A short story.</p></div>
      </div></div>
    </body></html>`,
    {
      url: "https://archiveofourown.org/works/99800779/chapters/998000880",
      contentType: "text/html",
      runScripts: "outside-only",
    },
  );
  const store = {
    authToken: "test-token",
    prefAutoTrackEnabled: true,
    libraryOverlayCache: { entries: {} },
  };
  const chrome = {
    runtime: {
      onMessage: { addListener() {} },
      sendMessage(message, callback) {
        sent.push(message);
        if (message.type === "TRACE_AUTO_TRACK") {
          autoTrackCallback = callback;
          return;
        }
        if (message.type === "TRACE_WORK_STATE_GET") {
          callback?.({ ok: false });
          return;
        }
        if (message.type === "TRACE_FINISH_QUALIFICATION_SIGNAL") {
          callback?.({
            ok: true,
            command: {
              kind: "acknowledged",
              state: "resolved",
              eventId: null,
              workKey: "ao3:99800779",
              entry: {
                entryId,
                status: "FINISHED",
                readerStatus: "FINISHED",
                canonicalReaderStatus: "FINISHED",
                chapters: { current: 1, total: 1 },
              },
            },
          });
        }
      },
      lastError: null,
    },
    storage: {
      local: {
        get(_keys, callback) {
          callback(store);
        },
        set(value, callback) {
          Object.assign(store, value);
          callback?.();
        },
      },
      onChanged: { addListener() {} },
    },
  };

  dom.window.TraceFinishQualify = {
    onReachEnd(_body, callback) {
      endCallbacks.push(callback);
      return function () {};
    },
    toast() {},
  };
  installCollectorChrome(dom, chrome);
  dom.window.eval(collectorTestSource(collectorSrc));
  dom.window.document.dispatchEvent(
    new dom.window.Event("DOMContentLoaded", { bubbles: true }),
  );
  await delay(0);

  assert.ok(endCallbacks.length > 0, "reading is watched before the save is confirmed");
  assert.equal(typeof autoTrackCallback, "function");
  endCallbacks[0]();
  assert.equal(
    sent.some((message) => message.type === "TRACE_FINISH_QUALIFICATION_SIGNAL"),
    false,
    "reaching the end alone doesn't create an entry",
  );

  autoTrackCallback({
    ok: true,
    entryId,
    state: {
      accountId: "acct-story",
      workKey: "ao3:99800779",
      operation: "auto_track",
      status: "saved",
      entryId,
      entry: {
        entryId,
        status: "SAVED",
        readerStatus: "SAVED",
        canonicalReaderStatus: "SAVED",
        chapters: { current: 0, total: 1 },
      },
    },
  });
  await delay(0);

  const finish = sent.find(
    (message) => message.type === "TRACE_FINISH_QUALIFICATION_SIGNAL",
  );
  assert.ok(finish, "once the save is confirmed the reached end is used");
  assert.deepEqual(plainJson(finish.payload), {
    entryId,
    workKey: "ao3:99800779",
    source: "ao3",
    chapter: 1,
    total: 1,
    state: "resolved",
    workStatus: "complete",
    resolutionSource: "source",
  });
});

test("AO3 Entire Work finish waits for the final chapter end", () => {
  const collectorSrc = fs.readFileSync(
    path.join(__dirname, "..", "Shared (Extension)", "Resources", "collector.js"),
    "utf8",
  );
  const finishSrc = fs.readFileSync(
    path.join(__dirname, "..", "Shared (Extension)", "Resources", "trace-finish-qualify.js"),
    "utf8",
  );
  const entryId = "00000000-0000-4000-8000-000000000778";
  const sent = [];
  const dom = new JSDOM(
    `<!doctype html><html><body>
      <h2 class="title heading">Entire Work Finish</h2>
      <h3 class="byline heading"><a rel="author">Author</a></h3>
      <ul class="required-tags"><li><span title="Complete Work">Complete Work</span></li></ul>
      <dl class="work meta group"><dd class="chapters">3/3</dd></dl>
      <div id="chapters">
        <div class="chapter" id="chapter-101"><div class="userstuff module" role="article">One</div></div>
        <div class="chapter" id="chapter-205"><div class="userstuff module" role="article">Two</div></div>
        <div class="chapter" id="chapter-999"><div data-final-body class="userstuff module" role="article">Three</div></div>
      </div>
    </body></html>`,
    {
      url: "https://archiveofourown.org/works/99800778?view_full_work=true",
      contentType: "text/html",
      runScripts: "outside-only",
    },
  );
  let finalRect = { top: 750, bottom: 1_250 };
  const finalBody = dom.window.document.querySelector("[data-final-body]");
  finalBody.getBoundingClientRect = () => finalRect;
  Object.defineProperty(dom.window, "innerHeight", { value: 800, configurable: true });
  Object.defineProperty(dom.window.document, "visibilityState", {
    value: "visible",
    configurable: true,
  });
  const chrome = {
    runtime: {
      onMessage: { addListener() {} },
      sendMessage(message, callback) {
        sent.push(message);
        if (message.type === "TRACE_FINISH_QUALIFICATION_SIGNAL" && callback) {
          callback({
            ok: true,
            command: {
              kind: "acknowledged",
              state: "resolved",
              eventId: null,
              workKey: "ao3:99800778",
              entry: {
                entryId,
                status: "COMPLETED",
                readerStatus: "COMPLETED",
                canonicalReaderStatus: "FINISHED",
                chapters: { current: 3, total: 3 },
              },
            },
          });
        }
      },
      lastError: null,
    },
    storage: {
      local: {
        get(_keys, callback) {
          callback({
            authToken: "test-token",
            libraryOverlayCache: {
              entries: {
                "ao3:99800778": {
                  entryId,
                  status: "READING",
                  readerStatus: "READING",
                  canonicalReaderStatus: "READING",
                  chapters: { current: 3, total: 3 },
                },
              },
            },
          });
        },
        set(_value, callback) {
          if (callback) callback();
        },
      },
      onChanged: { addListener() {} },
    },
  };

  installCollectorChrome(dom, chrome);
  dom.window.eval(finishSrc);
  const onReachEnd = dom.window.TraceFinishQualify.onReachEnd;
  dom.window.TraceFinishQualify.onReachEnd = (body, callback) =>
    onReachEnd(body, callback, { dwellMs: 0 });
  dom.window.eval(collectorTestSource(collectorSrc));
  dom.window.document.dispatchEvent(new dom.window.Event("DOMContentLoaded", { bubbles: true }));

  assert.equal(
    sent.filter((message) => message.type === "TRACE_FINISH_QUALIFICATION_SIGNAL").length,
    0,
    "rendering the full work must not finish it on page load",
  );
  const autoTrack = sent.find((message) => message.type === "TRACE_AUTO_TRACK");
  assert.equal(
    autoTrack?.payload?.item?.chn,
    1,
    "rendering all chapters alone must not auto-track final-chapter progress",
  );
  finalBody.dispatchEvent(new dom.window.WheelEvent("wheel", { bubbles: true }));
  finalRect = { top: 350, bottom: 850 };
  dom.window.dispatchEvent(new dom.window.Event("scroll"));

  const finishSignals = sent.filter(
    (message) => message.type === "TRACE_FINISH_QUALIFICATION_SIGNAL",
  );
  assert.equal(finishSignals.length, 1);
  assert.equal(finishSignals[0].payload.chapter, 3);
  assert.equal(finishSignals[0].payload.total, 3);
});

test("finish band marks an ongoing FFN last chapter caught up", () => {
  const collectorSrc = fs.readFileSync(
    path.join(__dirname, "..", "Shared (Extension)", "Resources", "collector.js"),
    "utf8",
  );
  const finishSrc = fs.readFileSync(
    path.join(__dirname, "..", "Shared (Extension)", "Resources", "trace-finish-qualify.js"),
    "utf8",
  );
  const entryId = "00000000-0000-4000-8000-000000000901";
  const sent = [];
  const dom = domFromFixture(
    "ffn_story_mobile.html",
    "https://m.fanfiction.net/s/99200022/31/The-Adventure-of-the-Repeated-Tuesday"
  );
  const chrome = {
    runtime: {
      onMessage: { addListener() {} },
      sendMessage(msg, cb) {
        sent.push(msg);
        if (msg.type === "TRACE_WORK_STATE_GET") {
          cb({
            ok: true,
            state: {
              workKey: "ffn:99200022",
              status: "saved",
              entryId,
              entry: { entryId, status: "READING", readerStatus: "READING", chapters: { current: 31, total: 31 } },
              syncVersion: "2026-07-20T09:00:00.000Z",
              askWhenRead: true,
              askWhenReadUntil: Date.now() + 60_000,
            },
          });
          return;
        }
        if (msg.type === "TRACE_FINISH_QUALIFICATION_SIGNAL" && typeof cb === "function") {
          if (msg.payload.state === "open") {
            cb({
              ok: true,
              command: {
                kind: "acknowledged",
                state: "open",
                eventId: null,
                entry: {
                  entryId,
                  status: "READING",
                  readerStatus: "READING",
                  canonicalReaderStatus: "READING",
                  chapters: { current: 31, total: 31 },
                },
              },
            });
            return;
          }
          cb({
            ok: true,
            command: {
              kind: "acknowledged",
              state: "resolved",
              eventId: null,
              entry: {
                entryId,
                status: "CAUGHT_UP",
                readerStatus: "CAUGHT_UP",
                canonicalReaderStatus: "CAUGHT_UP",
                chapters: { current: 31, total: 31 },
                workStatus: "wip",
                workStatusProvenance: "override",
              },
            },
          });
        }
      },
      lastError: null,
    },
    storage: {
      local: {
        get(_keys, cb) {
          cb({
            authToken: "test-token",
            libraryOverlayCache: {
              entries: {
                "ffn:99200022": {
                  entryId,
                  status: "READING",
                  readerStatus: "READING",
                  chapters: { current: 31, total: 31 },
                },
              },
            },
          });
        },
        set(_value, cb) {
          if (typeof cb === "function") cb();
        },
      },
      onChanged: { addListener() {} },
    },
  };

  installCollectorChrome(dom, chrome);
  Object.defineProperty(dom.window.document, "visibilityState", {
    value: "visible",
    configurable: true,
  });
  dom.window.eval(finishSrc);
  const onReachEnd = dom.window.TraceFinishQualify.onReachEnd;
  dom.window.TraceFinishQualify.onReachEnd = (body, callback) =>
    onReachEnd(body, callback, { dwellMs: 0 });
  dom.window.eval(collectorTestSource(collectorSrc));
  dom.window.document.dispatchEvent(
    new dom.window.Event("DOMContentLoaded", { bubbles: true }),
  );
  dom.window.document.querySelector("#storycontent").dispatchEvent(
    new dom.window.Event("touchend", { bubbles: true }),
  );

  const band = dom.window.document.querySelector("[data-trace-finish-qualify]");
  assert.ok(band);
  assert.match(band.textContent || "", /reached the latest chapter/i);
  const openSignal = sent.find(
    (msg) => msg.type === "TRACE_FINISH_QUALIFICATION_SIGNAL" && msg.payload.state === "open",
  );
  assert.deepEqual(plainJson(openSignal.payload), {
    entryId,
    workKey: "ffn:99200022",
    source: "ffn",
    chapter: 31,
    total: 31,
    state: "open",
  });
  assert.deepEqual(
    Array.from(band.querySelectorAll("[data-trace-work-choice]")).map((button) => button.textContent),
    ["It’s complete", "Still ongoing", "On hiatus", "Looks abandoned"],
  );
  const ongoing = band.querySelector("[data-trace-work-choice='wip']");
  assert.ok(ongoing);
  ongoing.click();

  assert.equal(sent.some((msg) => msg.type === "TRACE_PATCH_LIBRARY_ENTRY"), false);
  const resolvedSignal = sent.find(
    (msg) => msg.type === "TRACE_FINISH_QUALIFICATION_SIGNAL" && msg.payload.state === "resolved",
  );
  assert.deepEqual(plainJson(resolvedSignal.payload), {
    entryId,
    workKey: "ffn:99200022",
    source: "ffn",
    chapter: 31,
    total: 31,
    state: "resolved",
    workStatus: "wip",
    resolutionSource: "reader",
  });
  assert.match(band.textContent || "", /Caught up/i);
  assert.match(band.textContent || "", /Marked ongoing/i);
  assert.equal(band.querySelector("[data-trace-work-choice]"), null);
  assert.doesNotMatch(band.getAttribute("style") || "", /Geist|Manrope|rgb\(255,\s*253,\s*248\)/);

  dom.window.document.querySelector("[data-trace-status-choice='DROPPED']").click();
  assert.equal(dom.window.document.querySelector("[data-trace-status-question]"), null);
  assert.equal(sent.filter((msg) => msg.type === "TRACE_SET_READER_STATUS").length, 1);
});

test("AO3 finish prompt sits between chapter text and end notes", () => {
  const collectorSrc = fs.readFileSync(
    path.join(__dirname, "..", "Shared (Extension)", "Resources", "collector.js"),
    "utf8",
  );
  const finishSrc = fs.readFileSync(
    path.join(__dirname, "..", "Shared (Extension)", "Resources", "trace-finish-qualify.js"),
    "utf8",
  );
  const entryId = "00000000-0000-4000-8000-000000000903";
  const dom = new JSDOM(
    `<!doctype html><html><body>
      <h2 class="title heading">AO3 Two Notes</h2>
      <h3 class="byline heading"><a rel="author" href="/users/demo/pseuds/demo">demo</a></h3>
      <dl class="work meta group"><dd class="chapters">1/?</dd><dd class="words">100</dd></dl>
      <div id="chapters">
        <div class="chapter" id="chapter-1">
          <div class="chapter preface group"><h3 class="title">Chapter 1</h3></div>
          <div class="userstuff module" role="article"><p>This is the actual story body.</p></div>
          <div class="chapter preface group">
            <div class="end notes module" id="chapter_1_endnotes">
              <h3 class="heading">Notes:</h3>
              <blockquote class="userstuff"><p>Chapter notes.</p></blockquote>
            </div>
          </div>
        </div>
      </div>
      <div class="afterword preface group">
        <div id="work_endnotes" class="end notes module">
          <h3 class="heading">Notes:</h3>
          <blockquote class="userstuff"><p>Work notes.</p></blockquote>
        </div>
      </div>
      <div id="feedback" class="feedback"></div>
    </body></html>`,
    {
      url: "https://archiveofourown.org/works/99800903/chapters/998000904",
      contentType: "text/html",
      runScripts: "outside-only",
    },
  );
  const chrome = {
    runtime: {
      onMessage: { addListener() {} },
      sendMessage(_msg, cb) {
        if (typeof cb === "function") {
          cb({
            ok: true,
            command: {
              kind: "acknowledged",
              state: "open",
              eventId: null,
              entry: {
                entryId,
                status: "READING",
                readerStatus: "READING",
                canonicalReaderStatus: "READING",
                chapters: { current: 1, total: 1 },
              },
            },
          });
        }
      },
      lastError: null,
    },
    storage: {
      local: {
        get(_keys, cb) {
          cb({
            authToken: "test-token",
            libraryOverlayCache: {
              entries: {
                "ao3:99800903": {
                  entryId,
                  status: "READING",
                  readerStatus: "READING",
                  chapters: { current: 1, total: 1 },
                },
              },
            },
          });
        },
        set(_value, cb) {
          if (typeof cb === "function") cb();
        },
      },
      onChanged: { addListener() {} },
    },
  };

  installCollectorChrome(dom, chrome);
  Object.defineProperty(dom.window.document, "visibilityState", {
    value: "visible",
    configurable: true,
  });
  dom.window.eval(finishSrc);
  const onReachEnd = dom.window.TraceFinishQualify.onReachEnd;
  dom.window.TraceFinishQualify.onReachEnd = (body, callback) =>
    onReachEnd(body, callback, { dwellMs: 0 });
  dom.window.eval(collectorTestSource(collectorSrc));
  dom.window.document.dispatchEvent(
    new dom.window.Event("DOMContentLoaded", { bubbles: true }),
  );
  dom.window.document.querySelector("[role='article']").dispatchEvent(
    new dom.window.Event("touchend", { bubbles: true }),
  );

  const band = dom.window.document.querySelector("[data-trace-finish-qualify]");
  const article = dom.window.document.querySelector("[role='article']");
  const chapterEndNotes = dom.window.document.querySelector("#chapter_1_endnotes");
  const workEndNotes = dom.window.document.querySelector("#work_endnotes");
  assert.ok(band);
  assert.equal(article.nextElementSibling, band);
  assert.ok(band.compareDocumentPosition(chapterEndNotes) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING);
  assert.ok(band.compareDocumentPosition(workEndNotes) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING);
  assert.match(band.getAttribute("style") || "", /max-width:\s*520px/);
  assert.match(band.getAttribute("style") || "", /margin:\s*16px 0/);
});

test("finish falls back to the chapters boundary under a work skin", () => {
  const collectorSrc = fs.readFileSync(
    path.join(__dirname, "..", "Shared (Extension)", "Resources", "collector.js"),
    "utf8",
  );
  const finishSrc = fs.readFileSync(
    path.join(__dirname, "..", "Shared (Extension)", "Resources", "trace-finish-qualify.js"),
    "utf8",
  );
  const entryId = "00000000-0000-4000-8000-000000768805";
  const sent = [];
  const dom = new JSDOM(
    `<!doctype html><html><body>
      <h2 class="title heading">Unknown two-chapter work</h2>
      <h3 class="byline heading"><a rel="author">Author</a></h3>
      <dl class="work meta group"><dd class="chapters">2/?</dd></dl>
      <select id="selected_id">
        <option value="996225900">1. First chapter</option>
        <option selected value="997000001">2. Final posted chapter</option>
      </select>
      <div id="chapters"><div class="chapter" id="chapter-2">
        <div class="userstuff module" role="article"><p>Story body.</p></div>
      </div></div>
    </body></html>`,
    {
      url: "https://archiveofourown.org/works/99700002/chapters/997000001",
      contentType: "text/html",
      runScripts: "outside-only",
    },
  );
  const body = dom.window.document.querySelector("[role='article']");
  const chapters = dom.window.document.querySelector("#chapters");
  let chaptersRect = { top: 100, bottom: 1_400 };
  body.getBoundingClientRect = () => ({ top: 100, bottom: 1_400 });
  chapters.getBoundingClientRect = () => chaptersRect;
  Object.defineProperty(dom.window, "innerHeight", { value: 800, configurable: true });
  Object.defineProperty(dom.window.document, "visibilityState", {
    value: "visible",
    configurable: true,
  });

  const chrome = {
    runtime: {
      onMessage: { addListener() {} },
      lastError: null,
      sendMessage(message, callback) {
        sent.push(message);
        if (
          message.type === "TRACE_FINISH_QUALIFICATION_SIGNAL" &&
          message.payload.state === "open" &&
          typeof callback === "function"
        ) {
          callback({
            ok: true,
            command: {
              kind: "acknowledged",
              state: "open",
              eventId: null,
              workKey: "ao3:99700002",
              entry: {
                entryId,
                status: "READING",
                readerStatus: "READING",
                canonicalReaderStatus: "READING",
                chapters: { current: 2, total: 2 },
              },
            },
          });
        }
      },
    },
    storage: {
      local: {
        get(_keys, callback) {
          callback({
            authToken: "test-token",
            libraryOverlayCache: {
              entries: {
                "ao3:99700002": {
                  entryId,
                  status: "READING",
                  readerStatus: "READING",
                  canonicalReaderStatus: "READING",
                  chapters: { current: 2, total: 2 },
                },
              },
            },
          });
        },
        set(_value, callback) {
          if (callback) callback();
        },
      },
      onChanged: { addListener() {} },
    },
  };

  installCollectorChrome(dom, chrome);
  dom.window.eval(finishSrc);
  const onReachEnd = dom.window.TraceFinishQualify.onReachEnd;
  dom.window.TraceFinishQualify.onReachEnd = (endElement, callback) =>
    onReachEnd(endElement, callback, { dwellMs: 0 });
  dom.window.eval(collectorTestSource(collectorSrc));
  dom.window.document.dispatchEvent(
    new dom.window.Event("DOMContentLoaded", { bubbles: true }),
  );

  body.dispatchEvent(new dom.window.Event("touchstart", { bubbles: true }));
  chaptersRect = { top: -500, bottom: 850 };
  dom.window.dispatchEvent(new dom.window.Event("scroll"));
  dom.window.dispatchEvent(new dom.window.Event("scroll"));

  const openSignals = sent.filter(
    (message) =>
      message.type === "TRACE_FINISH_QUALIFICATION_SIGNAL" &&
      message.payload.state === "open",
  );
  assert.equal(openSignals.length, 1, "the fallback should settle only once");
  const openSignal = openSignals[0];
  assert.ok(openSignal, "the #chapters block starts the end-of-story check");
  assert.deepEqual(plainJson(openSignal.payload), {
    entryId,
    workKey: "ao3:99700002",
    source: "ao3",
    chapter: 2,
    total: 2,
    state: "open",
  });
  assert.ok(dom.window.document.querySelector("[data-trace-finish-qualify]"));
});

test("finish promotes a caught-up complete work (promise runtime)", async () => {
  const collectorSrc = fs.readFileSync(
    path.join(__dirname, "..", "Shared (Extension)", "Resources", "collector.js"),
    "utf8",
  );
  const finishSrc = fs.readFileSync(
    path.join(__dirname, "..", "Shared (Extension)", "Resources", "trace-finish-qualify.js"),
    "utf8",
  );
  const entryId = "00000000-0000-4000-8000-000000000902";
  const sent = [];
  const dom = new JSDOM(
    `<!doctype html><html><body>
      <div id="profile_top">
        <b class="xcontrast_txt">Complete Signal</b>
        <a href="/u/99800001/demo">Demo</a>
        <span class="xgray xcontrast_txt">Rated: T - English - Chapters: 1 - Status: Complete - Words: 100</span>
      </div>
      <div id="storytextp">Short sample chapter body.</div>
    </body></html>`,
    {
      url: "https://www.fanfiction.net/s/99809001/1/Complete-Signal",
      contentType: "text/html",
      runScripts: "outside-only",
    },
  );
  const chrome = {
    runtime: {
      onMessage: { addListener() {} },
      sendMessage(msg) {
        sent.push(msg);
        if (
          msg.type === "TRACE_FINISH_QUALIFICATION_SIGNAL" &&
          msg.payload.state === "resolved"
        ) {
          return Promise.resolve({
            ok: true,
            command: {
              kind: "acknowledged",
              state: "resolved",
              eventId: null,
              entry: {
                entryId,
                status: "FINISHED",
                readerStatus: "FINISHED",
                canonicalReaderStatus: "FINISHED",
                chapters: { current: 1, total: 1 },
                workStatus: "complete",
                workStatusProvenance: "source",
              },
            },
          });
        }
        return Promise.resolve({ ok: true });
      },
      lastError: null,
    },
    storage: {
      local: {
        get(_keys, cb) {
          cb({
            authToken: "test-token",
            libraryOverlayCache: {
              entries: {
                "ffn:99809001": {
                  entryId,
                  status: "CAUGHT_UP",
                  readerStatus: "CAUGHT_UP",
                  canonicalReaderStatus: "CAUGHT_UP",
                  chapters: { current: 1, total: 1 },
                },
              },
            },
          });
        },
        set(_value, cb) {
          if (typeof cb === "function") cb();
        },
      },
      onChanged: { addListener() {} },
    },
  };

  installCollectorBrowser(dom, chrome);
  Object.defineProperty(dom.window.document, "visibilityState", {
    value: "visible",
    configurable: true,
  });
  dom.window.eval(finishSrc);
  const onReachEnd = dom.window.TraceFinishQualify.onReachEnd;
  dom.window.TraceFinishQualify.onReachEnd = (body, callback) =>
    onReachEnd(body, callback, { dwellMs: 0 });
  dom.window.eval(collectorTestSource(collectorSrc));
  dom.window.document.dispatchEvent(
    new dom.window.Event("DOMContentLoaded", { bubbles: true }),
  );
  dom.window.document.querySelector("#storytextp").dispatchEvent(
    new dom.window.Event("touchend", { bubbles: true }),
  );
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(dom.window.document.querySelector("[data-trace-finish-qualify]"), null);
  assert.equal(sent.some((msg) => msg.type === "TRACE_PATCH_LIBRARY_ENTRY"), false);
  const finishSignal = sent.find((msg) => msg.type === "TRACE_FINISH_QUALIFICATION_SIGNAL");
  assert.ok(finishSignal);
  assert.deepEqual(plainJson(finishSignal.payload), {
    entryId,
    workKey: "ffn:99809001",
    source: "ffn",
    chapter: 1,
    total: 1,
    state: "resolved",
    workStatus: "complete",
    resolutionSource: "source",
  });
  const done = dom.window.document.querySelector("[data-trace-finish-done]");
  assert.ok(done, "the automatic finish is confirmed inline after the text");
  assert.equal(dom.window.document.querySelector("#storytextp").nextElementSibling, done);
  assert.equal(dom.window.document.querySelector("[data-trace-finish-toast]"), null);
});

test("open acknowledgement decides if the manual prompt mounts", () => {
  const collectorSrc = fs.readFileSync(
    path.join(__dirname, "..", "Shared (Extension)", "Resources", "collector.js"),
    "utf8",
  );
  const entryId = "00000000-0000-4000-8000-000000000904";
  const cases = [
    { name: "ignored with authoritative terminal entry", response: "ignored", expectedMounts: 0 },
    { name: "transport unavailable", response: "unavailable", expectedMounts: 1 },
  ];

  for (const item of cases) {
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <h2 class="title heading">Open signal ${item.name}</h2>
        <h3 class="byline heading"><a rel="author" href="/users/demo/pseuds/demo">demo</a></h3>
        <dl class="work meta group"><dd class="chapters">1/?</dd><dd class="words">100</dd></dl>
        <div id="chapters"><div class="chapter" id="chapter-1">
          <div class="userstuff module" role="article"><p>Story body.</p></div>
        </div></div>
      </body></html>`,
      {
        url: "https://archiveofourown.org/works/99800904/chapters/998000905",
        contentType: "text/html",
        runScripts: "outside-only",
      },
    );
    let mounts = 0;
    let removals = 0;
    let storedAuthToken = "test-token";
    let storedAccountId = "account-a";
    let storedAuthState = { state: "connected", accountId: "account-a" };
    let storedEntry = {
      entryId,
      status: "READING",
      readerStatus: "READING",
      canonicalReaderStatus: "READING",
      chapters: { current: 1, total: 1 },
    };
    const finishedEntry = {
      entryId,
      status: "FINISHED",
      readerStatus: "FINISHED",
      canonicalReaderStatus: "FINISHED",
      chapters: { current: 1, total: 1 },
    };
    const chrome = {
      runtime: {
        onMessage: { addListener() {} },
        lastError: null,
        sendMessage(message, callback) {
          if (
            message.type !== "TRACE_FINISH_QUALIFICATION_SIGNAL" ||
            message.payload.state !== "open" ||
            typeof callback !== "function"
          ) {
            return;
          }
          if (item.response === "unavailable") {
            this.lastError = { message: "worker suspended" };
            callback(undefined);
            this.lastError = null;
            return;
          }
          callback({
            ok: true,
            command: {
              kind: "acknowledged",
              state: "ignored",
              eventId: null,
              entry: finishedEntry,
            },
          });
        },
      },
      storage: {
        local: {
          get(_keys, callback) {
            callback({
              authToken: storedAuthToken,
              traceAccountId: storedAccountId,
              traceAuthState: storedAuthState,
              libraryOverlayCache: {
                accountId: storedAccountId,
                entries: {
                  "ao3:99800904": storedEntry,
                },
              },
            });
          },
          set(value, callback) {
            const projected = value?.libraryOverlayCache?.entries?.["ao3:99800904"];
            if (projected) storedEntry = projected;
            if (typeof callback === "function") callback();
          },
        },
        onChanged: { addListener() {} },
      },
    };
    dom.window.TraceFinishQualify = {
      onReachEnd(_body, callback) {
        callback();
        return function () {};
      },
      mount() {
        mounts += 1;
        return { remove() { removals += 1; } };
      },
    };

    installCollectorChrome(dom, chrome);
    dom.window.eval(collectorTestSource(collectorSrc));
    dom.window.document.dispatchEvent(
      new dom.window.Event("DOMContentLoaded", { bubbles: true }),
    );

    assert.equal(mounts, item.expectedMounts, item.name);
    if (item.response === "unavailable") {
      storedEntry = finishedEntry;
      dom.window.renderQuickAddButton("ao3:99800904");
      assert.equal(removals, 1, "a finished status removes the old prompt");
    }
    if (item.response === "ignored") {
      assert.match(
        dom.window.document.querySelector("[data-trace-story-handle]").textContent || "",
        /Finished/i,
      );
      assert.equal(
        Object.prototype.hasOwnProperty.call(dom.window, "confirmedStoryPageEntries"),
        false,
        "finish replies don't add a second library on the page",
      );
    }
  }
});

test("finish ignores a late open reply after completing", () => {
  const collectorSrc = fs.readFileSync(
    path.join(__dirname, "..", "Shared (Extension)", "Resources", "collector.js"),
    "utf8",
  );
  const entryId = "00000000-0000-4000-8000-000000000905";
  let storedEntry = {
    entryId,
    status: "READING",
    readerStatus: "READING",
    canonicalReaderStatus: "READING",
    chapters: { current: 1, total: 1 },
  };
  let openCallback = null;
  let mounts = 0;
  const dom = new JSDOM(
    `<!doctype html><html><body>
      <h2 class="title heading">Delayed Open</h2>
      <h3 class="byline heading"><a rel="author">Author</a></h3>
      <dl class="work meta group"><dd class="chapters">1/?</dd></dl>
      <div id="chapters"><div class="chapter" id="chapter-1">
        <div class="userstuff module" role="article">Story.</div>
      </div></div>
    </body></html>`,
    {
      url: "https://archiveofourown.org/works/99800905/chapters/998000906",
      contentType: "text/html",
      runScripts: "outside-only",
    },
  );
  const chrome = {
    runtime: {
      onMessage: { addListener() {} },
      lastError: null,
      sendMessage(message, callback) {
        if (
          message.type === "TRACE_FINISH_QUALIFICATION_SIGNAL" &&
          message.payload.state === "open"
        ) {
          openCallback = callback;
        }
      },
    },
    storage: {
      local: {
        get(_keys, callback) {
          callback({
            authToken: "test-token",
            libraryOverlayCache: { entries: { "ao3:99800905": storedEntry } },
          });
        },
        set(_value, callback) {
          if (callback) callback();
        },
      },
      onChanged: { addListener() {} },
    },
  };
  dom.window.TraceFinishQualify = {
    onReachEnd(_body, callback) {
      callback();
      return function () {};
    },
    mount() {
      mounts += 1;
      return { remove() {} };
    },
  };

  installCollectorChrome(dom, chrome);
  dom.window.eval(collectorTestSource(collectorSrc));
  dom.window.document.dispatchEvent(new dom.window.Event("DOMContentLoaded", { bubbles: true }));
  assert.equal(typeof openCallback, "function");

  storedEntry = {
    ...storedEntry,
    status: "COMPLETED",
    readerStatus: "COMPLETED",
    canonicalReaderStatus: "FINISHED",
  };
  dom.window.renderQuickAddButton("ao3:99800905");
  openCallback({
    ok: true,
    command: {
      kind: "acknowledged",
      state: "open",
      eventId: "00000000-0000-4000-8000-000000000001",
      workKey: "ao3:99800905",
      entry: storedEntry,
    },
  });

  assert.equal(mounts, 0);
});

test("known-source finish failures offer a lasting retry", () => {
  const collectorSrc = fs.readFileSync(
    path.join(__dirname, "..", "Shared (Extension)", "Resources", "collector.js"),
    "utf8",
  );
  const finishSrc = fs.readFileSync(
    path.join(__dirname, "..", "Shared (Extension)", "Resources", "trace-finish-qualify.js"),
    "utf8",
  );
  const entryId = "00000000-0000-4000-8000-000000000907";
  let storedEntry = {
    entryId,
    status: "READING",
    readerStatus: "READING",
    canonicalReaderStatus: "READING",
    chapters: { current: 1, total: 1 },
  };
  let attempts = 0;
  const dom = new JSDOM(
    `<!doctype html><html><body>
      <h2 class="title heading">Retry Finish</h2>
      <h3 class="byline heading"><a rel="author">Author</a></h3>
      <ul class="required-tags"><li><span title="Complete Work">Complete Work</span></li></ul>
      <dl class="work meta group"><dd class="chapters">1/1</dd></dl>
      <div id="chapters"><div class="chapter" id="chapter-1">
        <div class="userstuff module" role="article">Story.</div>
      </div></div>
    </body></html>`,
    {
      url: "https://archiveofourown.org/works/99800907/chapters/998000908",
      contentType: "text/html",
      runScripts: "outside-only",
    },
  );
  const chrome = {
    runtime: {
      onMessage: { addListener() {} },
      lastError: null,
      sendMessage(message, callback) {
        if (message.type !== "TRACE_FINISH_QUALIFICATION_SIGNAL" || !callback) return;
        attempts += 1;
        if (attempts === 1) {
          callback({ ok: false, error: "network_error" });
          return;
        }
        callback({
          ok: true,
          command: {
            kind: "acknowledged",
            state: "resolved",
            eventId: null,
            workKey: "ao3:99800907",
            entry: {
              entryId,
              status: "COMPLETED",
              readerStatus: "COMPLETED",
              canonicalReaderStatus: "FINISHED",
              chapters: { current: 1, total: 1 },
            },
          },
        });
      },
    },
    storage: {
      local: {
        get(_keys, callback) {
          callback({
            authToken: "test-token",
            libraryOverlayCache: { entries: { "ao3:99800907": storedEntry } },
          });
        },
        set(value, callback) {
          const projected = value?.libraryOverlayCache?.entries?.["ao3:99800907"];
          if (projected) storedEntry = projected;
          if (callback) callback();
        },
      },
      onChanged: { addListener() {} },
    },
  };

  installCollectorChrome(dom, chrome);
  Object.defineProperty(dom.window.document, "visibilityState", {
    value: "visible",
    configurable: true,
  });
  dom.window.eval(finishSrc);
  dom.window.TraceFinishQualify.onReachEnd = (_body, callback) => {
    callback();
    return function () {};
  };
  dom.window.eval(collectorTestSource(collectorSrc));
  dom.window.document.dispatchEvent(new dom.window.Event("DOMContentLoaded", { bubbles: true }));

  const recovery = dom.window.document.querySelector("[data-trace-finish-recovery]");
  assert.ok(recovery);
  assert.match(recovery.textContent || "", /Couldn’t mark this Finished/, "names what failed");
  assert.doesNotMatch(recovery.textContent || "", /couldn.t .*update/i);
  assert.ok(recovery.querySelector("[data-trace-finish-open]"));
  recovery.querySelector("[data-trace-finish-retry]").click();

  assert.equal(attempts, 2);
  assert.ok(dom.window.document.querySelector("[data-trace-finish-done]"));
  assert.ok(dom.window.document.querySelector("[data-trace-finish-undo]"));
});

test("finish replay after deletion settles cleanly", () => {
  const collectorSrc = fs.readFileSync(
    path.join(__dirname, "..", "Shared (Extension)", "Resources", "collector.js"),
    "utf8",
  );
  const finishSrc = fs.readFileSync(
    path.join(__dirname, "..", "Shared (Extension)", "Resources", "trace-finish-qualify.js"),
    "utf8",
  );
  const entryId = "00000000-0000-4000-8000-000000000908";
  let deleted = false;
  let attempts = 0;
  const dom = new JSDOM(
    `<!doctype html><html><body>
      <h2 class="title heading">Deleted Finish</h2>
      <h3 class="byline heading"><a rel="author">Author</a></h3>
      <ul class="required-tags"><li><span title="Complete Work">Complete Work</span></li></ul>
      <dl class="work meta group"><dd class="chapters">1/1</dd></dl>
      <div id="chapters"><div class="chapter" id="chapter-1">
        <div class="userstuff module" role="article">Story.</div>
      </div></div>
    </body></html>`,
    {
      url: "https://archiveofourown.org/works/99800908/chapters/998000909",
      contentType: "text/html",
      runScripts: "outside-only",
    },
  );
  const chrome = {
    runtime: {
      onMessage: { addListener() {} },
      lastError: null,
      sendMessage(message, callback) {
        if (message.type !== "TRACE_FINISH_QUALIFICATION_SIGNAL" || !callback) return;
        attempts += 1;
        deleted = true;
        callback({
          ok: true,
          command: {
            kind: "acknowledged",
            state: "resolved",
            eventId: "00000000-0000-4000-8000-000000000999",
            workKey: null,
            entry: null,
          },
        });
      },
    },
    storage: {
      local: {
        get(_keys, callback) {
          callback({
            authToken: "test-token",
            libraryOverlayCache: {
              entries: deleted
                ? {}
                : {
                    "ao3:99800908": {
                      entryId,
                      status: "READING",
                      readerStatus: "READING",
                      canonicalReaderStatus: "READING",
                      chapters: { current: 1, total: 1 },
                    },
                  },
            },
          });
        },
        set(_value, callback) {
          if (callback) callback();
        },
      },
      onChanged: { addListener() {} },
    },
  };

  installCollectorChrome(dom, chrome);
  Object.defineProperty(dom.window.document, "visibilityState", {
    value: "visible",
    configurable: true,
  });
  dom.window.eval(finishSrc);
  dom.window.TraceFinishQualify.onReachEnd = (_body, callback) => {
    callback();
    return function () {};
  };
  dom.window.eval(collectorTestSource(collectorSrc));
  dom.window.document.dispatchEvent(new dom.window.Event("DOMContentLoaded", { bubbles: true }));

  assert.equal(attempts, 1);
  assert.equal(dom.window.document.querySelector("[data-trace-finish-recovery]"), null);
  assert.equal(dom.window.document.querySelector("[data-trace-finish-toast]"), null);
});

test("short story finish needs story interaction and dwell", () => {
  const finishSrc = fs.readFileSync(
    path.join(__dirname, "..", "Shared (Extension)", "Resources", "trace-finish-qualify.js"),
    "utf8",
  );
  const dom = new JSDOM(
    "<!doctype html><html><body><div id='story'>Short story.</div></body></html>",
    { url: "https://archiveofourown.org/works/99800001", runScripts: "outside-only" },
  );
  const body = dom.window.document.querySelector("#story");
  body.getBoundingClientRect = () => ({ top: 100, bottom: 400 });
  Object.defineProperty(dom.window, "innerHeight", { value: 800, configurable: true });
  Object.defineProperty(dom.window, "scrollY", { value: 0, configurable: true });
  Object.defineProperty(dom.window.document, "visibilityState", {
    value: "visible",
    configurable: true,
  });
  let fired = 0;
  let now = 1_000;
  let timer = null;

  dom.window.eval(finishSrc);
  const cleanup = dom.window.TraceFinishQualify.onReachEnd(body, () => {
    fired += 1;
  }, {
    dwellMs: 2_000,
    now: () => now,
    setTimer(fn) {
      timer = fn;
      return 1;
    },
    clearTimer() {
      timer = null;
    },
  });

  assert.equal(fired, 0);
  dom.window.dispatchEvent(new dom.window.Event("touchend", { bubbles: true }));
  dom.window.dispatchEvent(new dom.window.Event("pointerup", { bubbles: true }));
  dom.window.dispatchEvent(new dom.window.KeyboardEvent("keyup", { key: "End", bubbles: true }));
  dom.window.dispatchEvent(new dom.window.Event("scroll"));
  assert.equal(fired, 0, "window and scripted events don't count as reading");
  dom.window.dispatchEvent(new dom.window.Event("resize"));
  assert.equal(fired, 0);

  body.dispatchEvent(new dom.window.Event("touchend", { bubbles: true }));
  assert.equal(fired, 0, "interaction alone does not bypass the dwell requirement");
  assert.equal(typeof timer, "function");
  now = 2_999;
  timer();
  assert.equal(fired, 0);
  body.dispatchEvent(new dom.window.KeyboardEvent("keyup", { key: "a", bubbles: true }));
  assert.equal(fired, 0, "ordinary typing doesn't count as reading");
  now = 3_000;
  body.dispatchEvent(new dom.window.KeyboardEvent("keyup", { key: "PageDown", bubbles: true }));
  assert.equal(fired, 1);
  cleanup();
});

test("fully visible short stories stay short when scrolled", () => {
  const finishSrc = fs.readFileSync(
    path.join(__dirname, "..", "Shared (Extension)", "Resources", "trace-finish-qualify.js"),
    "utf8",
  );
  const dom = new JSDOM(
    "<!doctype html><html><body><div id='story'><p id='text'>Short restored story.</p></div></body></html>",
    { url: "https://archiveofourown.org/works/99800005", runScripts: "outside-only" },
  );
  const body = dom.window.document.querySelector("#story");
  const text = dom.window.document.querySelector("#text");
  body.getBoundingClientRect = () => ({ top: 120, bottom: 420 });
  Object.defineProperty(dom.window, "innerHeight", { value: 800, configurable: true });
  Object.defineProperty(dom.window, "scrollY", { value: 640, configurable: true });
  Object.defineProperty(dom.window.document, "visibilityState", {
    value: "visible",
    configurable: true,
  });
  let fired = 0;

  dom.window.eval(finishSrc);
  const cleanup = dom.window.TraceFinishQualify.onReachEnd(body, () => {
    fired += 1;
  }, { dwellMs: 0 });

  assert.equal(fired, 0, "a scroll offset alone doesn't count for a short story");
  dom.window.dispatchEvent(new dom.window.Event("scroll"));
  assert.equal(fired, 0);
  text.dispatchEvent(new dom.window.Event("pointerup", { bubbles: true }));
  assert.equal(fired, 1);
  cleanup();
});

test("end detection waits for visibility and ignores story controls", () => {
  const finishSrc = fs.readFileSync(
    path.join(__dirname, "..", "Shared (Extension)", "Resources", "trace-finish-qualify.js"),
    "utf8",
  );
  const dom = new JSDOM(
    "<!doctype html><html><body><div id='story'><button id='control'>Bookmark</button><p id='text'>Story.</p></div></body></html>",
    { url: "https://archiveofourown.org/works/99800002", runScripts: "outside-only" },
  );
  const body = dom.window.document.querySelector("#story");
  const control = dom.window.document.querySelector("#control");
  const text = dom.window.document.querySelector("#text");
  body.getBoundingClientRect = () => ({ top: 100, bottom: 400 });
  Object.defineProperty(dom.window, "innerHeight", { value: 800, configurable: true });
  Object.defineProperty(dom.window, "scrollY", { value: 0, configurable: true });
  let visibility = "hidden";
  Object.defineProperty(dom.window.document, "visibilityState", {
    get: () => visibility,
    configurable: true,
  });
  let fired = 0;

  dom.window.eval(finishSrc);
  const cleanup = dom.window.TraceFinishQualify.onReachEnd(body, () => {
    fired += 1;
  }, { dwellMs: 0 });

  control.dispatchEvent(new dom.window.Event("pointerup", { bubbles: true }));
  assert.equal(fired, 0, "a button inside the story doesn't count as reading");
  text.dispatchEvent(new dom.window.Event("pointerup", { bubbles: true }));
  assert.equal(fired, 0, "hidden documents cannot finish");
  visibility = "visible";
  dom.window.document.dispatchEvent(new dom.window.Event("visibilitychange"));
  assert.equal(fired, 0, "hidden interactions don't count as reading");
  text.dispatchEvent(new dom.window.Event("pointerup", { bubbles: true }));
  assert.equal(fired, 1);
  cleanup();
});

test("short-story dwell pauses while the page is hidden", () => {
  const finishSrc = fs.readFileSync(
    path.join(__dirname, "..", "Shared (Extension)", "Resources", "trace-finish-qualify.js"),
    "utf8",
  );
  const dom = new JSDOM(
    "<!doctype html><html><body><div id='story'><p id='text'>Story.</p></div></body></html>",
    { url: "https://archiveofourown.org/works/99800004", runScripts: "outside-only" },
  );
  const body = dom.window.document.querySelector("#story");
  const text = dom.window.document.querySelector("#text");
  body.getBoundingClientRect = () => ({ top: 100, bottom: 400 });
  Object.defineProperty(dom.window, "innerHeight", { value: 800, configurable: true });
  Object.defineProperty(dom.window, "scrollY", { value: 0, configurable: true });
  let visibility = "visible";
  Object.defineProperty(dom.window.document, "visibilityState", {
    get: () => visibility,
    configurable: true,
  });
  let now = 0;
  let fired = 0;
  let timer = null;
  let scheduledDelay = null;

  dom.window.eval(finishSrc);
  const cleanup = dom.window.TraceFinishQualify.onReachEnd(body, () => {
    fired += 1;
  }, {
    dwellMs: 2_000,
    now: () => now,
    setTimer(fn, delay) {
      timer = fn;
      scheduledDelay = delay;
      return 1;
    },
    clearTimer() {
      timer = null;
      scheduledDelay = null;
    },
  });

  now = 500;
  text.dispatchEvent(new dom.window.Event("pointerup", { bubbles: true }));
  assert.equal(scheduledDelay, 1_500);
  now = 1_000;
  visibility = "hidden";
  dom.window.document.dispatchEvent(new dom.window.Event("visibilitychange"));
  assert.equal(timer, null, "hiding pauses the dwell timer");

  now = 5_000;
  visibility = "visible";
  dom.window.document.dispatchEvent(new dom.window.Event("visibilitychange"));
  assert.equal(fired, 0, "hidden wall-clock time does not satisfy dwell");
  assert.equal(scheduledDelay, 1_000, "only the remaining visible dwell is scheduled");

  now = 6_000;
  timer();
  assert.equal(fired, 1);
  cleanup();
});

test("long story finishes once its last lines stay in view", () => {
  const finishSrc = fs.readFileSync(
    path.join(__dirname, "..", "Shared (Extension)", "Resources", "trace-finish-qualify.js"),
    "utf8",
  );
  const dom = new JSDOM(
    "<!doctype html><html><body><div id='story'>Long story.</div></body></html>",
    { url: "https://archiveofourown.org/works/99800003", runScripts: "outside-only" },
  );
  const body = dom.window.document.querySelector("#story");
  let bottom = 1_400;
  body.getBoundingClientRect = () => ({ top: 100, bottom });
  Object.defineProperty(dom.window, "innerHeight", { value: 800, configurable: true });
  Object.defineProperty(dom.window, "scrollY", { value: 0, configurable: true });
  Object.defineProperty(dom.window.document, "visibilityState", {
    value: "visible",
    configurable: true,
  });
  let fired = 0;
  let now = 0;
  let timer = null;

  dom.window.eval(finishSrc);
  const cleanup = dom.window.TraceFinishQualify.onReachEnd(body, () => {
    fired += 1;
  }, {
    now: () => now,
    setTimer(fn) {
      timer = fn;
      return 1;
    },
    clearTimer() {
      timer = null;
    },
  });
  assert.equal(fired, 0);
  body.dispatchEvent(new dom.window.WheelEvent("wheel", { bubbles: true }));
  bottom = 850;
  dom.window.dispatchEvent(new dom.window.Event("scroll"));
  assert.equal(fired, 0, "arriving at the end starts the dwell");
  assert.equal(typeof timer, "function");
  now = 2_000;
  timer();
  assert.equal(fired, 1);
  cleanup();
});

test("delayed scroll restoration doesn't count as reading", () => {
  const finishSrc = fs.readFileSync(
    path.join(__dirname, "..", "Shared (Extension)", "Resources", "trace-finish-qualify.js"),
    "utf8",
  );
  const dom = new JSDOM(
    "<!doctype html><html><body><div id='story'>Restored story.</div></body></html>",
    { url: "https://archiveofourown.org/works/99800031", runScripts: "outside-only" },
  );
  const body = dom.window.document.querySelector("#story");
  let bottom = 1_400;
  body.getBoundingClientRect = () => ({ top: 100, bottom });
  Object.defineProperty(dom.window, "innerHeight", { value: 800, configurable: true });
  Object.defineProperty(dom.window.document, "visibilityState", {
    value: "visible",
    configurable: true,
  });
  let fired = 0;

  dom.window.eval(finishSrc);
  const cleanup = dom.window.TraceFinishQualify.onReachEnd(body, () => {
    fired += 1;
  }, { dwellMs: 0 });

  bottom = 850;
  dom.window.dispatchEvent(new dom.window.Event("scroll"));
  assert.equal(fired, 0, "a scroll the browser restored doesn't count as reading");

  body.dispatchEvent(new dom.window.Event("pointerdown", { bubbles: true }));
  assert.equal(fired, 1, "explicit story interaction can qualify the restored end state");
  cleanup();
});

test("a deep link below the story doesn't reach its end", () => {
  const finishSrc = fs.readFileSync(
    path.join(__dirname, "..", "Shared (Extension)", "Resources", "trace-finish-qualify.js"),
    "utf8",
  );
  const dom = new JSDOM(
    "<!doctype html><html><body><div id='story'>Story.</div><div id='comments'>Comments.</div></body></html>",
    {
      url: "https://archiveofourown.org/works/99800006#comments",
      runScripts: "outside-only",
    },
  );
  const body = dom.window.document.querySelector("#story");
  body.getBoundingClientRect = () => ({ top: -700, bottom: -120 });
  Object.defineProperty(dom.window, "innerHeight", { value: 800, configurable: true });
  Object.defineProperty(dom.window.document, "visibilityState", {
    value: "visible",
    configurable: true,
  });
  let fired = 0;

  dom.window.eval(finishSrc);
  const cleanup = dom.window.TraceFinishQualify.onReachEnd(body, () => {
    fired += 1;
  }, { dwellMs: 0 });

  dom.window.dispatchEvent(new dom.window.Event("scroll"));
  dom.window.document.body.dispatchEvent(
    new dom.window.KeyboardEvent("keyup", { key: "End", bubbles: true }),
  );
  body.dispatchEvent(new dom.window.Event("pointerup", { bubbles: true }));
  assert.equal(fired, 0);
  cleanup();
});

test("a PageDown key counts as reading a restored short story", () => {
  const finishSrc = fs.readFileSync(
    path.join(__dirname, "..", "Shared (Extension)", "Resources", "trace-finish-qualify.js"),
    "utf8",
  );
  const dom = new JSDOM(
    "<!doctype html><html><body><div id='story'>Short story.</div></body></html>",
    { url: "https://archiveofourown.org/works/99800007", runScripts: "outside-only" },
  );
  const body = dom.window.document.querySelector("#story");
  body.getBoundingClientRect = () => ({ top: 100, bottom: 500 });
  Object.defineProperty(dom.window, "innerHeight", { value: 800, configurable: true });
  Object.defineProperty(dom.window.document, "visibilityState", {
    value: "visible",
    configurable: true,
  });
  let fired = 0;

  dom.window.eval(finishSrc);
  const cleanup = dom.window.TraceFinishQualify.onReachEnd(body, () => {
    fired += 1;
  }, { dwellMs: 0 });

  dom.window.document.body.dispatchEvent(
    new dom.window.KeyboardEvent("keyup", { key: "PageDown", bubbles: true }),
  );
  assert.equal(fired, 1);
  cleanup();
});

test("a big scroll jump past the end doesn't count as reading", () => {
  const finishSrc = fs.readFileSync(
    path.join(__dirname, "..", "Shared (Extension)", "Resources", "trace-finish-qualify.js"),
    "utf8",
  );
  const makeDom = () => new JSDOM(
    "<!doctype html><html><body><div id='story'>Long story.</div></body></html>",
    { url: "https://archiveofourown.org/works/99800008", runScripts: "outside-only" },
  );

  for (const withEvidence of [false, true]) {
    const dom = makeDom();
    const body = dom.window.document.querySelector("#story");
    let rect = { top: 100, bottom: 1_400 };
    body.getBoundingClientRect = () => rect;
    Object.defineProperty(dom.window, "innerHeight", { value: 800, configurable: true });
    Object.defineProperty(dom.window.document, "visibilityState", {
      value: "visible",
      configurable: true,
    });
    let fired = 0;
    dom.window.eval(finishSrc);
    const cleanup = dom.window.TraceFinishQualify.onReachEnd(body, () => {
      fired += 1;
    }, { dwellMs: 0 });

    if (withEvidence) {
      dom.window.document.body.dispatchEvent(
        new dom.window.KeyboardEvent("keydown", { key: "PageDown", bubbles: true }),
      );
    }
    rect = { top: -900, bottom: -100 };
    dom.window.dispatchEvent(new dom.window.Event("scroll"));
    assert.equal(fired, 0, "scrolling past the last lines doesn't count either way");
    cleanup();
  }
});

test("position block shows unknown total without a stepper", () => {
  const collectorSrc = fs.readFileSync(
    path.join(
      __dirname,
      "..",
      "Shared (Extension)",
      "Resources",
      "collector.js",
    ),
    "utf8",
  );
  const dom = domFromFixture(
    "ffn_story_mobile.html",
    "https://m.fanfiction.net/s/99200022/3/The-Adventure-of-the-Repeated-Tuesday"
  );
  const chrome = {
    runtime: {
      onMessage: { addListener() {} },
      sendMessage() {},
      lastError: null,
    },
    storage: {
      local: {
        get(_keys, cb) {
          cb({
            authToken: "test-token",
            libraryOverlayCache: {
              entries: {
                "ffn:99200022": {
                  entryId: "00000000-0000-4000-8000-000000721546",
                  status: "READING",
                  readerStatus: "READING",
                  chapters: { current: 3, total: null },
                },
              },
            },
          });
        },
        set(_value, cb) {
          if (typeof cb === "function") cb();
        },
      },
      onChanged: { addListener() {} },
    },
  };

  installCollectorChrome(dom, chrome);
  dom.window.eval(collectorTestSource(collectorSrc));
  dom.window.document.dispatchEvent(
    new dom.window.Event("DOMContentLoaded", { bubbles: true }),
  );

  const handle = dom.window.document.querySelector("[data-trace-story-handle]");
  handle.click();
  const sheet = dom.window.document.querySelector("[data-trace-story-sheet]");
  const position = sheet.querySelector("[data-trace-story-position]");
  assert.ok(position);
  assert.match(position.className || "", /\bx-pos\b/);
  assert.match(position.textContent || "", /Chapter 3\s*of\s*\?/);
  assert.equal(position.querySelector(".bar"), null);
  assert.equal(position.querySelector(".step"), null);
  assert.doesNotMatch(sheet.textContent || "", /Set to current/i);
});

test("last-read line counts days, then shows the date", () => {
  const collectorSrc = fs.readFileSync(
    path.join(__dirname, "..", "Shared (Extension)", "Resources", "collector.js"),
    "utf8",
  );
  const dom = domFromFixture(
    "ffn_story_mobile.html",
    "https://m.fanfiction.net/s/99200022/3/The-Adventure-of-the-Repeated-Tuesday"
  );
  installCollectorChrome(dom, {
    runtime: { onMessage: { addListener() {} }, sendMessage() {}, lastError: null },
    storage: { local: { get(_keys, cb) { cb({}); }, set() {} }, onChanged: { addListener() {} } },
  });
  dom.window.eval(collectorTestSource(collectorSrc));
  const { storyLastReadText } = dom.window.__traceTestHooks;
  const now = new Date(2026, 9, 31, 10, 0);
  const at = (year, month, day, hour = 12) => new Date(year, month, day, hour).toISOString();
  const text = (lastReadAt, status = "READING") => storyLastReadText({ status, lastReadAt }, now);
  const date = (year, month, day, options) =>
    new Date(year, month, day, 12).toLocaleDateString(undefined, options);

  assert.equal(text(at(2026, 9, 31, 0)), "Last read today");
  assert.equal(text(at(2026, 9, 30, 23)), "Last read yesterday");
  assert.equal(text(at(2026, 9, 28)), "Last read 3 days ago");
  assert.equal(text(at(2026, 9, 24)), "Last read a week ago");
  assert.equal(text(at(2026, 9, 17)), "Last read 2 weeks ago");
  assert.equal(text(at(2026, 9, 4)), "Last read 3 weeks ago");
  assert.equal(text(at(2026, 9, 3)), "Last read " + date(2026, 9, 3, { day: "numeric", month: "short" }));
  assert.equal(
    text(at(2025, 6, 12)),
    "Last read " + date(2025, 6, 12, { day: "numeric", month: "short", year: "numeric" }),
  );
  assert.equal(text(at(2026, 10, 2)), "Last read today", "a date ahead of the clock reads as today");
  assert.equal(text(at(2026, 9, 28), "SAVED"), null);
  assert.equal(text(at(2026, 9, 28), "PLANNING"), null);
  assert.equal(text(undefined), null);
  assert.equal(text("not a date"), null);
});

test("sheet shows the last-read time under the chapter", () => {
  const collectorSrc = fs.readFileSync(
    path.join(__dirname, "..", "Shared (Extension)", "Resources", "collector.js"),
    "utf8",
  );
  const dom = domFromFixture(
    "ffn_story_mobile.html",
    "https://m.fanfiction.net/s/99200022/3/The-Adventure-of-the-Repeated-Tuesday"
  );
  const threeDaysAgo = new Date();
  threeDaysAgo.setHours(12, 0, 0, 0);
  threeDaysAgo.setDate(threeDaysAgo.getDate() - 3);
  installCollectorChrome(dom, {
    runtime: { onMessage: { addListener() {} }, sendMessage() {}, lastError: null },
    storage: {
      local: {
        get(_keys, cb) {
          cb({
            authToken: "test-token",
            libraryOverlayCache: {
              entries: {
                "ffn:99200022": {
                  entryId: "00000000-0000-4000-8000-000000721546",
                  status: "READING",
                  readerStatus: "READING",
                  chapters: { current: 3, total: 12 },
                  lastReadAt: threeDaysAgo.toISOString(),
                },
              },
            },
          });
        },
        set(_value, cb) {
          if (typeof cb === "function") cb();
        },
      },
      onChanged: { addListener() {} },
    },
  });
  dom.window.eval(collectorTestSource(collectorSrc));
  dom.window.document.dispatchEvent(
    new dom.window.Event("DOMContentLoaded", { bubbles: true }),
  );

  dom.window.document.querySelector("[data-trace-story-handle]").click();
  const position = dom.window.document.querySelector("[data-trace-story-sheet] [data-trace-story-position]");
  assert.match(position.textContent || "", /Chapter 3\s*of\s*12/);
  const lastRead = position.querySelector("[data-trace-story-last-read]");
  assert.ok(lastRead);
  assert.equal(lastRead.textContent, "Last read 3 days ago");
  assert.equal(lastRead.previousElementSibling.className, "top", "the line sits under the chapter row");
});

test("FFN mobile status failure after add keeps saved state", () => {
  const entryId = "00000000-0000-4000-8000-000000000322";
  const dom = domFromFixture(
    "ffn_story_mobile.html",
    "https://m.fanfiction.net/s/99200022/1/The-Adventure-of-the-Repeated-Tuesday"
  );
  const collectorSrc = fs.readFileSync(
    path.join(
      __dirname,
      "..",
      "Shared (Extension)",
      "Resources",
      "collector.js",
    ),
    "utf8",
  );

  const sent = [];
  const chrome = {
    runtime: {
      onMessage: { addListener() {} },
      sendMessage(msg, cb) {
        sent.push(msg);
        if (msg.type === "TRACE_QUICK_ADD" && typeof cb === "function") {
          cb({ ok: true, entryId });
        } else if (msg.type === "TRACE_SET_READER_STATUS" && typeof cb === "function") {
          cb({ ok: false, error: "http_500" });
        }
      },
      lastError: null,
    },
    storage: {
      local: {
        get(_keys, cb) {
          cb({
            authToken: "test-token",
            prefAutoTrackEnabled: false,
            libraryOverlayCache: { entries: {} },
          });
        },
        set(_value, cb) {
          if (typeof cb === "function") cb();
        },
      },
      onChanged: { addListener() {} },
    },
  };

  dom.window.setTimeout = (fn) => {
    fn();
    return 1;
  };
  installCollectorChrome(dom, chrome);
  dom.window.eval(collectorTestSource(collectorSrc));
  dom.window.document.dispatchEvent(
    new dom.window.Event("DOMContentLoaded", { bubbles: true }),
  );

  const handle = dom.window.document.querySelector("[data-trace-story-handle]");
  handle.click();
  handle.click();
  const sheet = dom.window.document.querySelector("[data-trace-story-sheet]");
  const reading = sheet.querySelector("[data-trace-status-choice='READING']");
  assert.ok(reading);
  reading.click();

  assert.equal(sent.at(-1).type, "TRACE_SET_READER_STATUS");
  assert.equal(sheet.getAttribute("data-trace-open"), "1");
  assert.equal(sheet.getAttribute("aria-hidden"), "false");
  assert.match(sheet.textContent || "", /Saved/i);
  assert.match(sheet.textContent || "", /Couldn’t update. Try again./i);
});

test("FFN mobile sheet shows status, progress, context and hidden", () => {
  const dom = domFromFixture(
    "ffn_story_mobile.html",
    "https://m.fanfiction.net/s/99200022/3/The-Adventure-of-the-Repeated-Tuesday"
  );
  const collectorSrc = fs.readFileSync(
    path.join(
      __dirname,
      "..",
      "Shared (Extension)",
      "Resources",
      "collector.js",
    ),
    "utf8",
  );

  const sent = [];
  const chrome = {
    runtime: {
      onMessage: { addListener() {} },
      sendMessage(msg, cb) {
        sent.push(msg);
        if (typeof cb === "function") cb({ ok: true });
      },
      lastError: null,
    },
    storage: {
      local: {
        get(_keys, cb) {
          cb({
            authToken: "test-token",
            libraryOverlayCache: {
              entries: {
                "ffn:99200022": {
                  entryId: "00000000-0000-4000-8000-000000721546",
                  status: "READING",
                  readerStatus: "READING",
                  chapters: { current: 3, total: 31 },
                  rating: 3,
                  catchupState: "BEHIND",
                  newChapterCount: 2,
                  browsePreference: { hidden: true },
                  privateContext: {
                    hasNotes: true,
                    tagCount: 4,
                    notePreview: "  My actual private note\nfor this story.  ",
                    tags: ["comfort", "reread", "favorite", "long"],
                  },
                  workMark: { kind: "abandoned" },
                },
              },
            },
          });
        },
        set(_value, cb) {
          if (typeof cb === "function") cb();
        },
      },
      onChanged: { addListener() {} },
    },
  };

  installCollectorChrome(dom, chrome);
  dom.window.eval(collectorTestSource(collectorSrc));
  dom.window.document.dispatchEvent(
    new dom.window.Event("DOMContentLoaded", { bubbles: true }),
  );

  const handle = dom.window.document.querySelector("[data-trace-story-handle]");
  assert.ok(handle);
  assert.match(handle.textContent || "", /Hidden/i);
  handle.click();

  const sheet = dom.window.document.querySelector("[data-trace-story-sheet]");
  assert.ok(sheet.querySelector(".x-sheet-head"));
  assert.ok(sheet.querySelector(".x-sheet-body"));
  assert.ok(sheet.querySelector(".x-seg"));
  assert.ok(sheet.querySelector(".x-pos"));
  assert.ok(sheet.querySelector(".x-meta"));
  assert.ok(sheet.querySelector(".x-sheet-foot"));
  assert.match(sheet.textContent || "", /Hidden/i);
  assert.match(sheet.textContent || "", /Chapter 3\s*of\s*31/);
  assert.match(sheet.textContent || "", /10%/);
  assert.match(sheet.textContent || "", /Mark read to 5/i);
  assert.doesNotMatch(sheet.textContent || "", /Catch up to/i);
  assert.match(sheet.textContent || "", /2 more chapters after your place/);
  assert.doesNotMatch(sheet.textContent || "", /since you last read/i);
  assert.equal(sheet.querySelector(".x-pos .bar"), null);
  assert.equal(sheet.querySelector(".x-pos .step"), null);
  assert.match(sheet.textContent || "", /Reading/i);
  assert.match(sheet.textContent || "", /My actual private note for this story\./i);
  assert.doesNotMatch(sheet.textContent || "", /Private note saved\s*·\s*edit in Trace/i);
  assert.ok(sheet.querySelector(".x-meta .note"));
  assert.match(sheet.textContent || "", /comfort/i);
  assert.match(sheet.textContent || "", /reread/i);
  assert.match(sheet.textContent || "", /favorite/i);
  assert.match(sheet.textContent || "", /\+1/i);
  assert.doesNotMatch(sheet.textContent || "", /long/i);
  assert.doesNotMatch(sheet.textContent || "", /4 private tags/i);
  const privateTagRow = sheet.querySelector(".x-meta");
  assert.ok(privateTagRow);
  assert.equal(privateTagRow.querySelectorAll(".x-utag").length, 3);
  assert.equal(privateTagRow.querySelector(".x-utag-more")?.textContent, "+1");
  assert.equal(privateTagRow.getAttribute("data-trace-record-well"), "1");
  assert.match(privateTagRow.textContent || "", /Your record/);
  assert.doesNotMatch(sheet.textContent || "", /Private context/);
  for (const tag of privateTagRow.querySelectorAll(".x-utag")) {
    assert.doesNotMatch(tag.getAttribute("style") || "", /border-bottom:\s*1px dotted/i);
    assert.match(tag.getAttribute("style") || "", /background:\s*transparent/i);
    assert.match(tag.getAttribute("style") || "", /color:\s*var\(--trace-page-ink\)/i);
    // One line per tag: a long tag ends in an ellipsis (P13).
    assert.match(tag.getAttribute("style") || "", /text-overflow:\s*ellipsis/i);
    assert.match(tag.getAttribute("style") || "", /white-space:\s*nowrap/i);
    assert.equal(tag.firstChild.textContent, "#");
    assert.match(tag.firstChild.getAttribute("style") || "", /var\(--trace-page-authored\)/);
  }
  assert.match(sheet.textContent || "", /Marked abandoned/i);
  assert.ok(sheet.querySelector("[data-trace-work-mark='abandoned']"));
  assert.doesNotMatch(sheet.textContent || "", /Hidden from future listings/i);
  const hiddenConfirmation = sheet.querySelector(".x-sheet-foot [data-trace-hidden-confirmation]");
  assert.ok(hiddenConfirmation, "the footer says the story is hidden");
  assert.match(hiddenConfirmation.textContent || "", /^Hidden from FanFiction\.net lists\s*·\s*Undo$/);
  const undoBtn = sheet.querySelector("button[data-trace-hidden-action='undo']");
  assert.ok(undoBtn);
  assert.ok(hiddenConfirmation.contains(undoBtn));
  assert.equal(undoBtn.textContent || "", "Undo");
  assert.doesNotMatch(undoBtn.className || "", /\bicon-only\b/);
  const ratingControl = sheet.querySelector("[data-trace-rating-control]");
  assert.ok(ratingControl);
  assert.deepEqual(
    Array.from(ratingControl.querySelectorAll("[data-trace-rating-choice] svg"))
      .map((star) => star.getAttribute("fill")),
    ["currentColor", "currentColor", "currentColor", "none", "none"],
  );
  assert.ok(ratingControl.closest("[data-trace-record-well]"));
  ratingControl.querySelector("[data-trace-rating-choice='5']").click();
  assert.deepEqual(plainJson(sent.at(-1)), {
    type: "TRACE_PATCH_LIBRARY_ENTRY",
    payload: {
      workKey: "ffn:99200022",
      entryId: "00000000-0000-4000-8000-000000721546",
      patch: { rating: 5 },
    },
  });
  const catchup = sheet.querySelector("[data-trace-catchup-action]");
  assert.ok(catchup);
  catchup.querySelector("button").click();
  assert.deepEqual(plainJson(sent.at(-1)), {
    type: "TRACE_PATCH_LIBRARY_ENTRY",
    payload: {
      workKey: "ffn:99200022",
      entryId: "00000000-0000-4000-8000-000000721546",
      patch: {
        status: "CAUGHT_UP",
        progress: { unit: "CHAPTER", value: 5, total: 31 },
      },
    },
  });
  assert.equal(sheet.getAttribute("data-trace-open"), "1");
  assert.equal(sheet.getAttribute("aria-hidden"), "false");
  const openInTrace = sheet.querySelector("[data-trace-open-trace]");
  assert.equal(
    openInTrace.getAttribute("href"),
    "https://tracefiction.com/?panel=details&entryId=00000000-0000-4000-8000-000000721546",
  );
  let preventedBeforeBrowserFallback = null;
  openInTrace.addEventListener("click", (event) => {
    preventedBeforeBrowserFallback = event.defaultPrevented;
    event.preventDefault();
  });
  openInTrace.dispatchEvent(
    new dom.window.MouseEvent("click", { bubbles: true, cancelable: true }),
  );
  assert.equal(
    preventedBeforeBrowserFallback,
    false,
    "the anchor must retain normal browser navigation if runtime messaging stalls",
  );
  assert.equal(
    sent.some((message) => message.type === "TRACE_OPEN_TRACE_URL"),
    false,
  );
});

test("Open in Trace opens the app on iPhone and iPad", () => {
  const entryId = "00000000-0000-4000-8000-000000721546";
  for (const [userAgent, maxTouchPoints, href, target] of [
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
      5,
      `traceauth://open?destination=story&entryId=${entryId}`,
      null,
    ],
    [
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15",
      5,
      `traceauth://open?destination=story&entryId=${entryId}`,
      null,
    ],
    [
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15",
      0,
      `https://tracefiction.com/?panel=details&entryId=${entryId}`,
      "_blank",
    ],
  ]) {
    const dom = domFromFixture(
      "ffn_story_mobile.html",
      "https://m.fanfiction.net/s/99200022/3/The-Adventure-of-the-Repeated-Tuesday"
    );
    Object.defineProperty(dom.window.navigator, "userAgent", { value: userAgent, configurable: true });
    Object.defineProperty(dom.window.navigator, "maxTouchPoints", { value: maxTouchPoints, configurable: true });
    const collectorSrc = fs.readFileSync(
      path.join(__dirname, "..", "Shared (Extension)", "Resources", "collector.js"),
      "utf8",
    );
    const sent = [];
    installCollectorChrome(dom, {
      runtime: {
        onMessage: { addListener() {} },
        sendMessage(msg, cb) {
          sent.push(msg);
          if (typeof cb === "function") cb({ ok: true });
        },
        lastError: null,
      },
      storage: {
        local: {
          get(_keys, cb) {
            cb({
              authToken: "test-token",
              libraryOverlayCache: {
                entries: {
                  "ffn:99200022": {
                    entryId: entryId.toUpperCase(),
                    status: "READING",
                    readerStatus: "READING",
                    chapters: { current: 3, total: 31 },
                  },
                },
              },
            });
          },
          set(_value, cb) {
            if (typeof cb === "function") cb();
          },
        },
        onChanged: { addListener() {} },
      },
    });
    dom.window.eval(collectorTestSource(collectorSrc));
    dom.window.document.dispatchEvent(
      new dom.window.Event("DOMContentLoaded", { bubbles: true }),
    );
    dom.window.document.querySelector("[data-trace-story-handle]").click();
    const sheet = dom.window.document.querySelector("[data-trace-story-sheet]");
    const openInTrace = sheet.querySelector(".x-sheet-foot [data-trace-open-trace]");
    assert.equal(openInTrace.getAttribute("href"), href, userAgent);
    assert.equal(openInTrace.getAttribute("target"), target, userAgent);
    assert.equal(sent.some((message) => message.type === "TRACE_OPEN_TRACE_URL"), false);
  }
});

test("a redraw while reading keeps the sheet closed", () => {
  const dom = domFromFixture(
    "ffn_story_mobile.html",
    "https://m.fanfiction.net/s/99200022/3/The-Adventure-of-the-Repeated-Tuesday"
  );
  const collectorSrc = fs.readFileSync(
    path.join(__dirname, "..", "Shared (Extension)", "Resources", "collector.js"),
    "utf8",
  );
  installCollectorChrome(dom, {
    runtime: {
      onMessage: { addListener() {} },
      sendMessage(_msg, cb) { if (typeof cb === "function") cb({ ok: true }); },
      lastError: null,
    },
    storage: {
      local: {
        get(_keys, cb) {
          cb({
            authToken: "test-token",
            libraryOverlayCache: {
              entries: {
                "ffn:99200022": {
                  entryId: "00000000-0000-4000-8000-000000721546",
                  status: "READING",
                  readerStatus: "READING",
                  chapters: { current: 3, total: 31 },
                },
              },
            },
          });
        },
        set(_value, cb) { if (typeof cb === "function") cb(); },
      },
      onChanged: { addListener() {} },
    },
  });
  dom.window.eval(collectorTestSource(collectorSrc));
  dom.window.document.dispatchEvent(new dom.window.Event("DOMContentLoaded", { bubbles: true }));
  const sheet = dom.window.document.querySelector("[data-trace-story-sheet]");
  const handle = dom.window.document.querySelector("[data-trace-story-handle]");
  assert.equal(sheet.getAttribute("data-trace-open"), "0");
  assert.equal(sheet.style.display, "none");
  dom.window.renderKernelProjectionUnavailable("ffn:99200022", handle.parentElement);
  dom.window.placeStorySheet(sheet, handle.parentElement, handle);
  assert.equal(sheet.style.display, "none", "a closed sheet stays closed");
  handle.click();
  assert.equal(sheet.getAttribute("data-trace-open"), "1");
  dom.window.placeStorySheet(sheet, handle.parentElement, handle);
  assert.equal(sheet.style.display, "block", "an open sheet stays open");
});

const RETURN_WORK_KEY = "ao3:99100022";
const RETURN_ENTRY = {
  entryId: "00000000-0000-4000-8000-000000285349",
  status: "READING",
  readerStatus: "READING",
  canonicalReaderStatus: "READING",
  chapters: { current: 3, total: 31 },
};

function connectedProjection(entries) {
  return {
    ok: true,
    snapshot: { state: "connected", reason: "none", canExecuteAuthenticated: true },
    projection: { entries: entries || {}, workPreferences: {}, syncVersion: null },
  };
}

function createStoryReturnHarness(options = {}) {
  const held = [];
  let projection = "answer";
  const h = createStoryAutoTrackPendingHarness(Object.assign({
    sessionMode: "kernel",
    fixture: "ao3_story.html",
    url: "https://archiveofourown.org/works/99100022/chapters/991000101",
    store: { prefAutoTrackEnabled: false },
    mutateDom(dom) {
      dom.window.matchMedia = (query) => ({
        matches: /max-width:\s*640px/.test(query),
        media: query,
        addListener() {},
        removeListener() {},
        addEventListener() {},
        removeEventListener() {},
      });
      const quick = dom.window.setTimeout.bind(dom.window);
      dom.window.setTimeout = (callback, ms, ...args) =>
        quick(callback, Math.min(Number(ms) || 0, 4), ...args);
    },
    onSendMessage(message, cb) {
      if (message.type !== "TRACE_ACCOUNT_PROJECTION_GET") return false;
      if (projection === "hold") {
        held.push(cb);
        return true;
      }
      if (projection === "refuse") {
        cb({ ok: false, error: "runtime_unavailable" });
        return true;
      }
      const reply = connectedProjection(options.entries || { [RETURN_WORK_KEY]: RETURN_ENTRY });
      if (options.capacity) reply.projection.capacity = options.capacity;
      cb(reply);
      return true;
    },
  }, options.harness || {}));

  const { window } = h.dom;
  const document = window.document;
  const shown = [];
  const observer = new window.MutationObserver(() => {
    const sheet = document.querySelector("[data-trace-story-sheet]");
    if (!sheet || !sheet.isConnected) return;
    if (sheet.getAttribute("data-trace-open") === "1" || sheet.style.display !== "none") {
      shown.push({
        step: h.step,
        open: sheet.getAttribute("data-trace-open"),
        display: sheet.style.display,
      });
    }
  });
  observer.observe(document.documentElement, {
    subtree: true,
    attributes: true,
    attributeFilter: ["style", "data-trace-open"],
  });

  function setVisible(visible) {
    Object.defineProperty(document, "visibilityState", {
      value: visible ? "visible" : "hidden",
      configurable: true,
    });
    Object.defineProperty(document, "hidden", { value: !visible, configurable: true });
  }

  return Object.assign(h, {
    step: "load",
    shown,
    held,
    setProjection(next) {
      projection = next;
    },
    answerHeld(response) {
      while (held.length) held.shift()(response);
    },
    leave() {
      h.step = "leave";
      const pagehide = new window.Event("pagehide");
      pagehide.persisted = true;
      window.dispatchEvent(pagehide);
      setVisible(false);
      document.dispatchEvent(new window.Event("visibilitychange"));
      window.dispatchEvent(new window.Event("blur"));
    },
    arrive() {
      h.step = "arrive";
      const pageshow = new window.Event("pageshow");
      pageshow.persisted = true;
      window.dispatchEvent(pageshow);
      setVisible(true);
      document.dispatchEvent(new window.Event("visibilitychange"));
      window.dispatchEvent(new window.Event("focus"));
    },
    sheet() {
      return document.querySelector("[data-trace-story-sheet]");
    },
    handle() {
      return document.querySelector("[data-trace-story-handle]");
    },
    assertClosed(message) {
      const sheet = document.querySelector("[data-trace-story-sheet]");
      assert.ok(sheet, "the story sheet exists");
      assert.notEqual(sheet.getAttribute("data-trace-open"), "1", message);
      assert.equal(sheet.style.display, "none", message);
      assert.deepEqual(shown, [], message);
    },
  });
}

function settle(ms = 30) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForHandleState(h, state) {
  for (let i = 0; i < 100 && h.handle().getAttribute("data-trace-story-handle-state") !== state; i += 1) {
    await settle(5);
  }
  assert.equal(h.handle().getAttribute("data-trace-story-handle-state"), state);
}

test("returning mid-chapter keeps the sheet closed", async () => {
  const h = createStoryReturnHarness();
  await waitForHandleState(h, "status");
  assert.match(h.handle().textContent || "", /3\/31/);
  h.assertClosed("loaded mid-chapter");

  h.setProjection("hold");
  h.leave();
  h.dispatchStorageChange("traceAccountProjectionRevisionV1", 1);
  await settle();
  h.assertClosed("after leaving");

  h.arrive();
  await settle(60);
  h.assertClosed("look-ups unanswered on arrival");

  h.setProjection("refuse");
  h.arrive();
  await settle(60);
  h.assertClosed("look-ups refused and retried");

  h.setProjection("answer");
  h.answerHeld(connectedProjection({ [RETURN_WORK_KEY]: RETURN_ENTRY }));
  h.arrive();
  await waitForHandleState(h, "status");
  await settle(60);
  h.assertClosed("answered after the retries");

  h.step = "storage";
  h.dispatchStorageChange("traceAccountProjectionRevisionV1", 2);
  h.dispatchStorageChange("libraryOverlayCache", { entries: {} });
  h.dispatchStorageChange("traceAuthState", { state: "connected" });
  h.dispatchStorageChange("traceWorkStatesV1", {});
  await settle(60);
  h.assertClosed("storage changes");

  h.step = "reinject";
  const collectorSrc = fs.readFileSync(
    path.join(__dirname, "..", "Shared (Extension)", "Resources", "collector.js"),
    "utf8",
  );
  h.dom.window.eval(collectorTestSource(collectorSrc));
  await settle(60);
  h.assertClosed("scripts injected again");

  h.step = "tap";
  h.handle().click();
  await settle();
  assert.equal(h.sheet().getAttribute("data-trace-open"), "1");
  assert.equal(h.sheet().style.display, "block");
  assert.ok(h.shown.length > 0, "the observer sees an open sheet");
});

test("a late lookup answer on return keeps the sheet closed", async () => {
  const h = createStoryReturnHarness();
  await waitForHandleState(h, "status");
  h.leave();
  h.setProjection("hold");
  h.arrive();
  await settle(2);
  h.answerHeld(connectedProjection({ [RETURN_WORK_KEY]: RETURN_ENTRY }));
  await settle(60);
  h.assertClosed("an answer between timeouts");
  h.dom.window.renderQuickAddButton(RETURN_WORK_KEY);
  await settle(60);
  h.setProjection("refuse");
  h.dom.window.renderQuickAddButton(RETURN_WORK_KEY);
  await settle(80);
  h.assertClosed("retries run out");
  assert.equal(h.handle().getAttribute("data-trace-story-handle-state"), "status");
});

test("an automatic save at the Free limit never opens the sheet", async () => {
  for (const capacity of [
    { blocked: true, prompt: true },
    { blocked: false, prompt: false },
    undefined,
  ]) {
    const h = createStoryReturnHarness({
      entries: {},
      harness: {
        store: { prefAutoTrackEnabled: true },
        autoTrackResponse: { ok: false, error: "free_limit_reached", capacity },
      },
    });
    await waitForHandleState(h, "full");
    assert.ok(h.sent.some((message) => message.type === "TRACE_AUTO_TRACK"));
    h.assertClosed(`automatic save at the limit (${JSON.stringify(capacity)})`);
    h.leave();

    h.arrive();
    await settle(60);
    h.assertClosed("return after an automatic save at the limit");

    h.step = "tap";
    h.handle().click();
    await settle();
    assert.equal(h.sheet().getAttribute("data-trace-open"), "1", "a tap opens it");
  }
});

test("a manual add at the Free limit opens the sheet to explain", async () => {
  const h = createStoryReturnHarness({
    entries: {},
    harness: {
      quickAddResponse: { ok: false, error: "free_limit_reached", capacity: { blocked: true, prompt: true } },
    },
  });
  await waitForHandleState(h, "add");
  h.assertClosed("before the add");
  h.step = "tap";
  h.handle().click();
  await settle(40);
  assert.equal(h.sheet().getAttribute("data-trace-open"), "1");
  assert.match(h.sheet().textContent || "", /wasn’t added/i);
});

function capacityNotice(h) {
  return h.dom.window.document.querySelector("[data-trace-capacity-notice]");
}

test("the Library-full reminder says the Library is full, not that this story wasn’t added", async () => {
  const h = createStoryReturnHarness({ entries: {}, capacity: { blocked: true, prompt: true } });
  await waitForHandleState(h, "add");
  const notice = capacityNotice(h);
  assert.ok(notice, "the reminder is due and the story isn't in the Library");
  assert.equal(notice.getAttribute("data-trace-capacity-reason"), "reminder");
  assert.equal(notice.querySelector("h2").textContent, "Your Library is full");
  assert.equal(
    notice.querySelector("p").textContent,
    "New stories won’t be added until you make room or get Trace Unlimited.",
  );
  assert.doesNotMatch(notice.textContent || "", /wasn’t added/);
  assert.deepEqual(
    Array.from(notice.querySelectorAll("a, button")).map((node) => node.textContent),
    ["See Trace Unlimited", "Open Library", "Not now"],
    "the reminder keeps its actions",
  );
  const mark = notice.querySelector("[data-trace-mark]");
  assert.ok(mark, "the card carries the Trace mark");
  assert.equal(mark.textContent, "Trace");
  assert.equal(notice.firstElementChild, mark, "at its top-left");
  assert.ok(h.sent.some((message) =>
    message.type === "TRACE_CAPACITY_RECOVERY_ACKNOWLEDGE" && message.action === "shown"));
});

test("no Library-full reminder on a story that's already in the Library", async () => {
  const h = createStoryReturnHarness({ capacity: { blocked: true, prompt: true } });
  await waitForHandleState(h, "status");
  await settle(20);
  assert.equal(capacityNotice(h), null);
  assert.ok(!h.sent.some((message) => message.type === "TRACE_CAPACITY_RECOVERY_ACKNOWLEDGE"),
    "the reminder isn't counted as shown");
});

test("a save refused on the page turns the reminder into “This story wasn’t added”", async () => {
  const capacity = { blocked: true, prompt: true };
  const h = createStoryReturnHarness({
    entries: {},
    capacity,
    harness: {
      store: { prefAutoTrackEnabled: true },
      autoTrackResponse: { ok: false, error: "free_limit_reached", capacity },
    },
  });
  await waitForHandleState(h, "full");
  const notices = h.dom.window.document.querySelectorAll("[data-trace-capacity-notice]");
  assert.equal(notices.length, 1, "one card");
  assert.equal(notices[0].getAttribute("data-trace-capacity-reason"), "refused");
  assert.equal(notices[0].querySelector("h2").textContent, "This story wasn’t added");
  assert.match(notices[0].querySelector("p").textContent, /^Your Library is full, and nothing you’ve saved is removed\./);
});

test("the full handle reads Library full in secondary ink, with an info glyph and its chevron", async () => {
  const h = createStoryReturnHarness({
    entries: {},
    harness: {
      store: { prefAutoTrackEnabled: true },
      autoTrackResponse: { ok: false, error: "free_limit_reached" },
    },
  });
  await waitForHandleState(h, "full");
  const handle = h.handle();
  assert.equal(handle.textContent, "Library full");
  assert.equal(handle.getAttribute("aria-label"), "Trace: Library full");
  const glyphs = handle.querySelectorAll("svg");
  assert.equal(glyphs.length, 2, "an info glyph before the label and the chevron after it");
  assert.ok(glyphs[0].querySelector("circle"), "the first is the info glyph");
  assert.equal(handle.lastElementChild.querySelector("svg path").getAttribute("d"), "M1 1.5 5 5.5l4-4");
  assert.doesNotMatch(handle.innerHTML, /trace-page-warning/, "not the warning red");
  assert.match(handle.innerHTML, /trace-page-secondary/);
});

test("Private Browsing: no automatic save, and the handle offers + Add to Trace", async () => {
  const h = createStoryReturnHarness({
    entries: {},
    harness: { incognito: true, store: { prefAutoTrackEnabled: true } },
  });
  await waitForHandleState(h, "add");
  await settle(40);
  assert.equal(h.handle().textContent, "+ Add to Trace");
  assert.equal(h.handle().title, "Private Browsing: Trace saves only when you tap Add.");
  assert.ok(!h.sent.some((message) =>
    ["TRACE_AUTO_TRACK", "TRACE_METADATA_BROADCAST"].includes(message.type)), "nothing is sent on its own");
  h.step = "tap";
  h.handle().click();
  await settle(20);
  assert.ok(h.sent.some((message) => message.type === "TRACE_QUICK_ADD"), "a tap still adds it");
});

test("Private Browsing: a saved story's place isn't sent, and its sheet says so", async () => {
  const h = createStoryReturnHarness({
    harness: { incognito: true, store: { prefAutoTrackEnabled: true } },
  });
  await waitForHandleState(h, "status");
  await settle(40);
  assert.ok(!h.sent.some((message) => message.type === "TRACE_AUTO_TRACK"), "no progress is sent");
  h.step = "tap";
  h.handle().click();
  await settle(20);
  const line = h.sheet().querySelector("[data-trace-story-sheet-notice='private-browsing']");
  assert.ok(line);
  assert.equal(line.textContent, "Private Browsing: Trace doesn’t save your place here.");
});

test("outside Private Browsing the same story page saves on its own", async () => {
  const h = createStoryReturnHarness({
    entries: {},
    harness: { store: { prefAutoTrackEnabled: true } },
  });
  for (let i = 0; i < 40 && !h.sent.some((message) => message.type === "TRACE_AUTO_TRACK"); i += 1) await settle(5);
  assert.ok(h.sent.some((message) => message.type === "TRACE_AUTO_TRACK"));
  assert.equal(h.sheet().querySelector("[data-trace-story-sheet-notice='private-browsing']"), null);
});

test("a story Trace opened to look saves nothing on its own, and a tap still adds it", async () => {
  const h = createStoryReturnHarness({
    entries: {},
    harness: {
      url: "https://archiveofourown.org/works/99100022/chapters/991000101#trace-look",
      store: { prefAutoTrackEnabled: true },
    },
  });
  await waitForHandleState(h, "add");
  await settle(40);
  assert.equal(h.handle().textContent, "+ Add to Trace");
  assert.ok(!h.sent.some((message) =>
    ["TRACE_AUTO_TRACK", "TRACE_METADATA_BROADCAST"].includes(message.type)), "nothing is sent on its own");
  h.step = "tap";
  h.handle().click();
  await settle(20);
  assert.ok(h.sent.some((message) => message.type === "TRACE_QUICK_ADD"), "a tap still adds it");
});

test("a saved story Trace opened to look sends no progress", async () => {
  const h = createStoryReturnHarness({
    harness: {
      url: "https://archiveofourown.org/works/99100022/chapters/991000101#trace-look",
      store: { prefAutoTrackEnabled: true },
    },
  });
  await waitForHandleState(h, "status");
  await settle(40);
  assert.ok(!h.sent.some((message) => message.type === "TRACE_AUTO_TRACK"));
});

test("a private_browsing reply clears the pending save without an error", () => {
  const { bindings } = createAutoTrackCollectorHarness({ ok: true, error: "private_browsing" });
  const item = {
    src: "ao3",
    ctx: "story",
    u: "https://archiveofourown.org/works/99100022",
    t: "On the Improvement of Kitty Bennet, Who Was Not Consulted",
    chn: 3,
    cht: 17,
  };
  bindings.sendAutoTrackForStory(item);
  assert.equal(bindings.optimisticStoryPageEntries()["ao3:99100022"], undefined);
});

test("FFN mobile hidden-preference auth failures become Connect", () => {
  const cases = [
    { error: "auth_expired", label: /Sign in/i },
    { error: "not_authenticated", label: /Connect/i },
  ];
  const collectorSrc = fs.readFileSync(
    path.join(
      __dirname,
      "..",
      "Shared (Extension)",
      "Resources",
      "collector.js",
    ),
    "utf8",
  );

  for (const item of cases) {
    const dom = domFromFixture(
      "ffn_story_mobile.html",
      "https://m.fanfiction.net/s/99200022/3/The-Adventure-of-the-Repeated-Tuesday",
    );
    const sent = [];
    const chrome = {
      runtime: {
        onMessage: { addListener() {} },
        sendMessage(msg, cb) {
          sent.push(msg);
          if (msg.type === "TRACE_SET_HIDDEN_WORK" && typeof cb === "function") {
            cb({ ok: false, error: item.error });
          }
        },
        lastError: null,
      },
      storage: {
        local: {
          get(_keys, cb) {
            cb({
              authToken: "test-token",
              libraryOverlayCache: {
                entries: {
                  "ffn:99200022": {
                    entryId: "00000000-0000-4000-8000-000000721546",
                    status: "READING",
                    readerStatus: "READING",
                    chapters: { current: 3, total: 31 },
                  },
                },
              },
            });
          },
          set(_value, cb) {
            if (typeof cb === "function") cb();
          },
        },
        onChanged: { addListener() {} },
      },
    };

    dom.window.setTimeout = () => 1;
    installCollectorChrome(dom, chrome);
    dom.window.eval(collectorTestSource(collectorSrc));
    dom.window.document.dispatchEvent(
      new dom.window.Event("DOMContentLoaded", { bubbles: true }),
    );

    const handle = dom.window.document.querySelector("[data-trace-story-handle]");
    handle.click();
    const sheet = dom.window.document.querySelector("[data-trace-story-sheet]");
    const hiddenBtn = sheet.querySelector("button[data-trace-hidden-action='hide']");
    assert.ok(hiddenBtn);

    hiddenBtn.click();

    assert.equal(sent.at(-1).type, "TRACE_SET_HIDDEN_WORK");
    assert.deepEqual(plainJson(sent.at(-1).payload), {
      key: "ffn:99200022",
      hidden: true,
    });
    assert.match(hiddenBtn.textContent || "", item.label);
    assert.doesNotMatch(hiddenBtn.textContent || "", /Error/i);
    assert.equal(hiddenBtn.getAttribute("data-trace-connect-action"), "1");
    assert.equal(hiddenBtn.getAttribute("data-trace-connect-error"), item.error);
    assert.equal(hiddenBtn.disabled, false);
  }
});

test("FFN mobile sheet hides mutations when not connected", () => {
  const collectorSrc = fs.readFileSync(
    path.join(
      __dirname,
      "..",
      "Shared (Extension)",
      "Resources",
      "collector.js",
    ),
    "utf8",
  );

  for (const authStateName of ["signed_out", "reconnect_required"]) {
    const dom = domFromFixture(
      "ffn_story_mobile.html",
      "https://m.fanfiction.net/s/99200022/1/The-Adventure-of-the-Repeated-Tuesday"
    );
    const chrome = {
      runtime: {
        onMessage: { addListener() {} },
        sendMessage() {},
        lastError: null,
      },
      storage: {
        local: {
          get(_keys, cb) {
            cb({
              authToken: "stale-token",
              traceAuthState: {
                state: authStateName,
                helpUrl: "https://tracefiction.com/apps",
              },
              libraryOverlayCache: {
                entries: {
                  "ffn:99200022": {
                    entryId: "00000000-0000-4000-8000-000000721546",
                    status: "READING",
                    readerStatus: "READING",
                    chapters: { current: 3, total: 31 },
                  },
                },
              },
            });
          },
          set(_value, cb) {
            if (typeof cb === "function") cb();
          },
        },
        onChanged: { addListener() {} },
      },
    };

    installCollectorChrome(dom, chrome);
    dom.window.eval(collectorTestSource(collectorSrc));
    dom.window.document.dispatchEvent(
      new dom.window.Event("DOMContentLoaded", { bubbles: true }),
    );

    const handle = dom.window.document.querySelector("[data-trace-story-handle]");
    assert.ok(handle);
    handle.click();
    const sheet = dom.window.document.querySelector("[data-trace-story-sheet]");
    assert.match(sheet.textContent || "", /(?:Connect|Reconnect) Trace/i);
    assert.equal(sheet.querySelector("[data-trace-quick-add]"), null);
    assert.equal(sheet.querySelector("[data-trace-status-choices]"), null);
    assert.match(sheet.querySelector("[data-trace-open-trace]").textContent || "", /OPEN TRACE/i);
  }
});

test("FFN mobile quick-add keeps free-limit and error states", () => {
  const responses = [
    { response: { ok: false, error: "free_limit_reached" }, text: /Full/i },
    { response: { ok: false, error: "http_500" }, text: /Couldn’t add/ },
    { response: { ok: false, error: "auth_expired" }, text: /Reconnect/i },
  ];

  for (const item of responses) {
    const dom = domFromFixture(
      "ffn_story_mobile.html",
      "https://m.fanfiction.net/s/99200022/1/The-Adventure-of-the-Repeated-Tuesday"
    );
    const collectorSrc = fs.readFileSync(
      path.join(
        __dirname,
        "..",
        "Shared (Extension)",
        "Resources",
        "collector.js",
      ),
      "utf8",
    );

    const chrome = {
      runtime: {
        onMessage: { addListener() {} },
        sendMessage(_msg, cb) {
          if (typeof cb === "function") cb(item.response);
        },
        lastError: null,
      },
      storage: {
        local: {
          get(_keys, cb) {
            cb({
              authToken: "test-token",
              libraryOverlayCache: { entries: {} },
            });
          },
          set(_value, cb) {
            if (typeof cb === "function") cb();
          },
        },
        onChanged: { addListener() {} },
      },
    };

    dom.window.setTimeout = () => 1;
    installCollectorChrome(dom, chrome);
    dom.window.eval(collectorTestSource(collectorSrc));
    dom.window.document.dispatchEvent(
      new dom.window.Event("DOMContentLoaded", { bubbles: true }),
    );

    const handle = dom.window.document.querySelector("[data-trace-story-handle]");
    handle.click();
    assert.match(handle.textContent || "", item.text);
  }
});

test("story sheet isn't rendered on password pages", () => {
  const dom = new JSDOM(
    "<!doctype html><html><body><input type='password'><div id='content'><b>Private</b></div></body></html>",
    {
      url: "https://m.fanfiction.net/login.php",
      contentType: "text/html",
      runScripts: "outside-only",
    },
  );
  const collectorSrc = fs.readFileSync(
    path.join(
      __dirname,
      "..",
      "Shared (Extension)",
      "Resources",
      "collector.js",
    ),
    "utf8",
  );
  const chrome = {
    runtime: {
      onMessage: { addListener() {} },
      sendMessage() {},
      lastError: null,
    },
    storage: {
      local: {
        get(_keys, cb) {
          cb({
            authToken: "test-token",
            libraryOverlayCache: { entries: {} },
          });
        },
        set(_value, cb) {
          if (typeof cb === "function") cb();
        },
      },
      onChanged: { addListener() {} },
    },
  };

  installCollectorChrome(dom, chrome);
  dom.window.eval(collectorTestSource(collectorSrc));
  dom.window.document.dispatchEvent(
    new dom.window.Event("DOMContentLoaded", { bubbles: true }),
  );

  assert.equal(dom.window.document.querySelector("[data-trace-story-handle]"), null);
  assert.equal(dom.window.document.querySelector("[data-trace-story-sheet]"), null);
});

test("auto-track keeps chapter-one stories as planning", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://tracefiction.test/",
    contentType: "text/html",
    runScripts: "outside-only",
  });
  const collectorSrc = fs.readFileSync(
    path.join(
      __dirname,
      "..",
      "Shared (Extension)",
      "Resources",
      "collector.js",
    ),
    "utf8",
  );

  const store = {
    authToken: "test-token",
    libraryOverlayCache: { entries: {} },
  };
  const chrome = {
    runtime: {
      onMessage: { addListener() {} },
      sendMessage(_msg, cb) {
        const entryId = "00000000-0000-4000-8000-000000000123";
        cb({
          ok: true,
          entryId,
          state: {
            accountId: "acct-story",
            workKey: "ao3:99800123",
            operation: "auto_track",
            status: "saved",
            entryId,
            entry: {
              status: "PLANNING",
              readerStatus: "PLANNING",
              canonicalReaderStatus: "SAVED",
              entryId,
              chapters: { current: 0, total: 10 },
            },
          },
        });
      },
      lastError: null,
    },
    storage: {
      local: {
        get(_keys, cb) {
          cb(store);
        },
        set(value, cb) {
          Object.assign(store, value);
          if (typeof cb === "function") cb();
        },
      },
      onChanged: { addListener() {} },
    },
  };

  installCollectorChrome(dom, chrome);
  dom.window.eval(
    collectorTestSource(collectorSrc),
  );

  dom.window.__traceTestHooks.sendAutoTrackForStory({
    src: "ao3",
    ctx: "story",
    u: "https://archiveofourown.org/works/99800123",
    t: "Chapter One",
    chn: 1,
    cht: 10,
  });

  assert.equal(store.libraryOverlayCache.entries["ao3:99800123"].status, "PLANNING");
});

test("auto-track promotes planning only after later chapters", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://tracefiction.test/",
    contentType: "text/html",
    runScripts: "outside-only",
  });
  const collectorSrc = fs.readFileSync(
    path.join(
      __dirname,
      "..",
      "Shared (Extension)",
      "Resources",
      "collector.js",
    ),
    "utf8",
  );

  const store = {
    authToken: "test-token",
    libraryOverlayCache: {
      entries: {
        "ao3:99800124": { status: "PLANNING", chapters: { current: 0, total: 10 } },
      },
    },
  };
  const chrome = {
    runtime: {
      onMessage: { addListener() {} },
      sendMessage(_msg, cb) {
        const entryId = "00000000-0000-4000-8000-000000000124";
        cb({
          ok: true,
          entryId,
          state: {
            accountId: "acct-story",
            workKey: "ao3:99800124",
            operation: "auto_track",
            status: "saved",
            entryId,
            entry: {
              status: "READING",
              readerStatus: "READING",
              canonicalReaderStatus: "READING",
              entryId,
              chapters: { current: 2, total: 10 },
            },
          },
        });
      },
      lastError: null,
    },
    storage: {
      local: {
        get(_keys, cb) {
          cb(store);
        },
        set(value, cb) {
          Object.assign(store, value);
          if (typeof cb === "function") cb();
        },
      },
      onChanged: { addListener() {} },
    },
  };

  installCollectorChrome(dom, chrome);
  dom.window.eval(
    collectorTestSource(collectorSrc),
  );

  dom.window.__traceTestHooks.sendAutoTrackForStory({
    src: "ao3",
    ctx: "story",
    u: "https://archiveofourown.org/works/99800124",
    t: "Chapter Two",
    chn: 2,
    cht: 10,
  });

  assert.equal(store.libraryOverlayCache.entries["ao3:99800124"].status, "READING");
  assert.deepEqual(
    plainJson(store.libraryOverlayCache.entries["ao3:99800124"].chapters),
    { current: 2, total: 10 },
  );
});

test("overlay keeps Reading over a stale Saved receipt", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://archiveofourown.org/works/99800125/chapters/998000003",
    runScripts: "outside-only",
  });
  const { mergeStoryOverlayEntries } = createCollectorBindings(dom);
  const merged = mergeStoryOverlayEntries(
    {
      status: "READING",
      readerStatus: "READING",
      canonicalReaderStatus: "READING",
      entryId: "00000000-0000-4000-8000-000000000125",
      chapters: { current: 3, total: 10 },
    },
    {
      status: "PLANNING",
      readerStatus: "PLANNING",
      canonicalReaderStatus: "SAVED",
      entryId: "00000000-0000-4000-8000-000000000125",
      chapters: { current: 1, total: 10 },
      statusChoicesAvailable: true,
      __traceStatusPending: true,
      __traceSyncVersion: "2026-07-14T07:00:00.000Z",
    },
    "2026-07-14T07:02:00.000Z",
  );

  assert.equal(merged.canonicalReaderStatus, "READING");
  assert.equal(merged.status, "READING");
  assert.deepEqual(plainJson(merged.chapters), { current: 3, total: 10 });
  assert.equal(merged.statusChoicesAvailable, true);
  assert.equal(merged.__traceStatusPending, true);
  dom.window.close();
});

test("story overlay accepts a genuinely newer work receipt", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://archiveofourown.org/works/99800126/chapters/998000003",
    runScripts: "outside-only",
  });
  const { mergeStoryOverlayEntries } = createCollectorBindings(dom);
  const merged = mergeStoryOverlayEntries(
    {
      status: "PLANNING",
      readerStatus: "PLANNING",
      canonicalReaderStatus: "SAVED",
      chapters: { current: 1, total: 10 },
    },
    {
      status: "READING",
      readerStatus: "READING",
      canonicalReaderStatus: "READING",
      chapters: { current: 2, total: 10 },
      __traceSyncVersion: "2026-07-14T07:03:00.000Z",
    },
    "2026-07-14T07:02:00.000Z",
  );

  assert.equal(merged.canonicalReaderStatus, "READING");
  assert.deepEqual(plainJson(merged.chapters), { current: 2, total: 10 });
  dom.window.close();
});

test("collectFFNStoryMobile (ffn_story_mobile.html)", () => {
  const dom = domFromFixture(
    "ffn_story_mobile.html",
    "https://m.fanfiction.net/s/99200022/1/The-Adventure-of-the-Repeated-Tuesday"
  );
  const { collectFFNStoryMobile } = createCollectorBindings(dom);
  const item = collectFFNStoryMobile();

  assert.equal(item.src, "ffn");
  assert.equal(item.u, "https://www.fanfiction.net/s/99200022/");
  assert.equal(item.t, "The Adventure of the Repeated Tuesday");
  assert.equal(item.a, "grimpen_mire");
  assert.equal(item.w, 142000);
  assert.equal(item.chn, 1);
  assert.equal(item.cht, 31, "inferred from 'Ch 1 of 31' on page");
  assert.equal(item.rev, 1184, "from review link");
  assert.equal(item.fav, 3000);
  assert.equal(item.fol, 2000);
  assert.equal(item.pub, "1694510591");
  assert.equal(item.upd, "1709389391");
  assert.deepEqual(plainJson(item.fms), ["Sherlock Holmes"]);
  assert.deepEqual(plainJson(item.chars), [
    "Sherlock H.",
    "Dr. John W.",
    "Mrs. Hudson",
    "G. Lestrade",
  ]);
  assert.deepEqual(plainJson(item.rels), ["Sherlock H./Dr. John W."]);
});

test("collectFFNListingsMobile reads a story row", () => {
  const dom = domFromFixture(
    "ffn_listing_mobile.html",
    "https://m.fanfiction.net/book/Sherlock-Holmes/"
  );
  const { collectFFNListingsMobile } = createCollectorBindings(dom);
  const items = collectFFNListingsMobile();
  const row = items.find((i) => i.t === "The Adventure of the Repeated Tuesday");
  assert.ok(row);
  assert.equal(row.src, "ffn");
  assert.ok(row.u.includes("99200022"));
  assert.equal(row.a, "grimpen_mire");
  assert.equal(row.w, 142000);
  assert.equal(row.chn, 1);
  assert.equal(row.cht, 31);
  assert.equal(row.rev, 1000);
  assert.equal(row.fav, 3000);
  assert.equal(row.fol, 2000);
  assert.equal(row.gen, "Mystery/Friendship");
  assert.equal(row.pub, "1694510591");
  assert.equal(row.upd, "1709389391");
  assert.ok(row.sm && row.sm.includes("November 1895"));
  assert.deepEqual(plainJson(row.fms), ["Sherlock Holmes"]);
  assert.deepEqual(plainJson(row.chars), [
    "Sherlock H.",
    "Dr. John W.",
    "Mrs. Hudson",
    "G. Lestrade",
  ]);
  assert.deepEqual(plainJson(row.rels), ["Sherlock H./Dr. John W."]);
});

test("collectFFNListingsMobile reads author-page rows", () => {
  const html = `<!doctype html><html><head>
    <title>Author: fullerton_parsonage | FanFiction</title>
  </head><body>
    <div id="content">
      <div class="bs brb">
        <a href="https://m.fanfiction.net/s/99700001/1/we-were-never-strangers">we were never strangers</a>
        <a href="https://m.fanfiction.net/s/99700001/3/we-were-never-strangers">»</a>
        Éponine and Cosette, once as children at the inn in Montfermeil and again years later
        in Paris. Canon divergence, they both live.
        <div class="gray">
          Les Misérables, T, English, Romance &amp; Friendship, chapters: 3, words: 8k+, favs: 412,
          follows: 96, updated: <span data-xutime="1761920591">Oct 31, 2025</span>
          published: <span data-xutime="1761902591">Oct 31, 2025</span>,
          [Cosette F., Éponine T.] Marius P., Jean V.
        </div>
      </div>
    </div>
  </body></html>`;
  const dom = new JSDOM(html, {
    url: "https://m.fanfiction.net/u/99923456/fullerton-parsonage",
    contentType: "text/html",
    runScripts: "outside-only",
  });
  const { collectFFNListingsMobile } = createCollectorBindings(dom);
  const [row] = collectFFNListingsMobile();

  assert.ok(row);
  assert.equal(row.src, "ffn");
  assert.equal(row.ctx, "listing");
  assert.equal(row.u, "https://www.fanfiction.net/s/99700001/1/we-were-never-strangers");
  assert.equal(row.a, null);
  assert.match(row.sm || "", /once as children at the inn/);
  assert.doesNotMatch(row.sm || "", /Les Misérables, T/);
  assert.equal(row.w, 8000);
  assert.equal(row.cht, 3);
  assert.equal(row.upd, "1761920591");
  assert.equal(row.pub, "1761902591");
  assert.equal(row.r, "T");
  assert.equal(row.l, "English");
  assert.equal(row.gen, "Romance/Friendship");
  assert.deepEqual(plainJson(row.chars), ["Cosette F.", "Éponine T.", "Marius P.", "Jean V."]);
  assert.deepEqual(plainJson(row.fms), []);
});

test("parseFFNMeta gives empty chars for a genre-only segment", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://www.fanfiction.net/s/99800001/1/x",
  });
  const { parseFFNMeta } = createCollectorBindings(dom);
  const p = parseFFNMeta(
    "Rated: Fiction K+ - English - General - Chapters: 1 - Words: 500"
  );
  assert.equal(Array.isArray(p.chars), true);
  assert.equal(p.chars.length, 0);
});

test("parseFFNMeta reads a desktop line with xutime spans", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://www.fanfiction.net/s/99200022/1/x",
  });
  const { parseFFNMeta } = createCollectorBindings(dom);
  const meta =
    "Rated: Fiction T - English - Mystery/Friendship - [Sherlock H., Dr. John W.] Mrs. Hudson, G. Lestrade - Chapters: 31 - Words: 142,880 - Reviews: 1,184 - Favs: 3,402 - Follows: 2,718 - Updated: Mar 2, 2024 - Published: Sep 12, 2023 - Status: Complete - id: 99200022";
  const metaHtml =
    'Updated: <span data-xutime="1709389391">Mar 2, 2024</span> - Published: <span data-xutime="1694510591">Sep 12, 2023</span>';
  const p = parseFFNMeta(meta, metaHtml);
  assert.equal(p.r, "T");
  assert.equal(p.l, "English");
  assert.equal(p.chn, 31);
  assert.equal(p.w, 142880);
  assert.equal(p.rev, 1184);
  assert.equal(p.fav, 3402);
  assert.equal(p.fol, 2718);
  assert.equal(p.gen, "Mystery/Friendship");
  assert.equal(p.cmp, "complete");
  assert.equal(p.pub, "1694510591");
  assert.equal(p.upd, "1709389391");
  assert.deepEqual(plainJson(p.chars), [
    "Sherlock H.",
    "Dr. John W.",
    "Mrs. Hudson",
    "G. Lestrade",
  ]);
  assert.deepEqual(plainJson(p.rels), ["Sherlock H./Dr. John W."]);
});

test("parseFFNMeta reads a typical desktop line", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://www.fanfiction.net/s/99800099/1/x",
  });
  const { parseFFNMeta } = createCollectorBindings(dom);
  const line =
    "Rated: Fiction K+ - English - Adventure/Romance - Morgan Q., Sam T. - Chapters: 12 - Words: 45,000";
  const p = parseFFNMeta(line);
  assert.equal(p.r, "K+");
  assert.equal(p.l, "English");
  assert.equal(p.chn, 12);
  assert.equal(p.w, 45000);
  assert.deepEqual(plainJson(p.chars), ["Morgan Q.", "Sam T."]);
});

test("parseFFNMeta reads the current comma-separated line", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://www.fanfiction.net/s/99200022/1/x",
  });
  const { parseFFNMeta } = createCollectorBindings(dom);
  const line =
    "Rated: T, English, Mystery & Friendship, [Sherlock H., Dr. John W.] Mrs. Hudson, G. Lestrade, Words: 142k+, Favs: 3k+, Follows: 2k+, Published: Sep 12, 2023 Updated: Mar 2, 2024";
  const p = parseFFNMeta(line, "");
  assert.equal(p.r, "T");
  assert.equal(p.l, "English");
  assert.equal(p.gen, "Mystery & Friendship");
  assert.equal(p.w, 142000);
  assert.deepEqual(plainJson(p.chars), [
    "Sherlock H.",
    "Dr. John W.",
    "Mrs. Hudson",
    "G. Lestrade",
  ]);
  assert.deepEqual(plainJson(p.rels), ["Sherlock H./Dr. John W."]);
});

test("parseFFNMeta keeps genre and characters apart in comma lines", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://www.fanfiction.net/s/99923456/1/x",
  });
  const { parseFFNMeta } = createCollectorBindings(dom);
  const line =
    "Rated: T, English, Adventure, OC, Chapters: 12, Words: 45,000";
  const p = parseFFNMeta(line, "");
  assert.equal(p.gen, "Adventure");
  assert.deepEqual(plainJson(p.chars), ["OC"]);
  assert.deepEqual(plainJson(p.rels), []);
});

test("parseFFNMetaMobile reads abbreviated counts and xutime dates", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://m.fanfiction.net/s/99200022/1/x",
  });
  const { parseFFNMetaMobile } = createCollectorBindings(dom);
  const text =
    "Rated: T, English, Mystery & Friendship,  [Sherlock H., Dr. John W.] Mrs. Hudson, G. Lestrade, Words: 142k+, Favs: 3k+, Follows: 2k+, Published: Sep 12, 2023 Updated: Mar 2, 2024";
  const html =
    'Published: <span data-xutime="1694510591">Sep 12, 2023</span> Updated: <span data-xutime="1709389391">Mar 2, 2024</span>';
  const p = parseFFNMetaMobile(text, html);
  assert.equal(p.r, "T");
  assert.equal(p.l, "English");
  assert.equal(p.w, 142000);
  assert.equal(p.fav, 3000);
  assert.equal(p.fol, 2000);
  assert.equal(p.pub, "1694510591");
  assert.equal(p.upd, "1709389391");
  assert.deepEqual(plainJson(p.chars), [
    "Sherlock H.",
    "Dr. John W.",
    "Mrs. Hudson",
    "G. Lestrade",
  ]);
  assert.deepEqual(plainJson(p.rels), ["Sherlock H./Dr. John W."]);
});

test("parseFFNMetaMobile keeps genre and characters apart", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://m.fanfiction.net/s/99923456/1/x",
  });
  const { parseFFNMetaMobile } = createCollectorBindings(dom);
  const text =
    "Rated: T, English, Adventure, OC, Chapters: 12, Words: 45k+";
  const p = parseFFNMetaMobile(text, "");
  assert.equal(p.gen, "Adventure");
  assert.deepEqual(plainJson(p.chars), ["OC"]);
  assert.deepEqual(plainJson(p.rels), []);
});

test("parseFFNMobileListingMeta reads gray line and xutime html", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://m.fanfiction.net/book/Sherlock-Holmes/",
  });
  const { parseFFNMobileListingMeta } = createCollectorBindings(dom);
  const text =
    "T, English, Mystery & Friendship, chapters: 31, words: 142k+, favs: 3k+, follows: 2k+, updated: Mar 2, 2024 published: Sep 12, 2023, [Sherlock H., Dr. John W.] Mrs. Hudson, G. Lestrade";
  const html =
    'updated: <span data-xutime="1709389391">Mar 2, 2024</span> published: <span data-xutime="1694510591">Sep 12, 2023</span>';
  const p = parseFFNMobileListingMeta(text, html);
  assert.equal(p.l, "English");
  assert.equal(p.chn, 31);
  assert.equal(p.w, 142000);
  assert.equal(p.fav, 3000);
  assert.equal(p.fol, 2000);
  assert.equal(p.gen, "Mystery & Friendship");
  assert.equal(p.pub, "1694510591");
  assert.equal(p.upd, "1709389391");
  assert.deepEqual(plainJson(p.chars), [
    "Sherlock H.",
    "Dr. John W.",
    "Mrs. Hudson",
    "G. Lestrade",
  ]);
  assert.deepEqual(plainJson(p.rels), ["Sherlock H./Dr. John W."]);
});

test("parseFFNMobileListingMeta keeps genre and characters apart", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://m.fanfiction.net/book/Sherlock-Holmes/",
  });
  const { parseFFNMobileListingMeta } = createCollectorBindings(dom);
  const text =
    "T, English, Adventure, OC, chapters: 12, words: 45k+";
  const p = parseFFNMobileListingMeta(text, "");
  assert.equal(p.gen, "Adventure");
  assert.deepEqual(plainJson(p.chars), ["OC"]);
  assert.deepEqual(plainJson(p.rels), []);
});

test("extractFFNDesktopCharacters splits on ampersands", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://www.fanfiction.net/s/99800001/1/x",
  });
  const { extractFFNDesktopCharacters } = createCollectorBindings(dom);
  const meta =
    "Rated: T - English - Drama - Jordan A. & Riley B. - Chapters: 2 - Words: 900";
  assert.deepEqual([...extractFFNDesktopCharacters(meta)], [
    "Jordan A.",
    "Riley B.",
  ]);
});

test("collect() routes AO3 work vs listing", () => {
  const domWork = domFromFixture(
    "ao3_story.html",
    "https://archiveofourown.org/works/99100022/chapters/991000101"
  );
  const { collect: collectWork } = createCollectorBindings(domWork);
  const w = collectWork();
  assert.equal(w.source, "ao3");
  assert.equal(w.items.length, 1);
  assert.equal(w.items[0].t, "On the Improvement of Kitty Bennet, Who Was Not Consulted");

  const domList = domFromFixture(
    "ao3_listing.html",
    "https://archiveofourown.org/tags/Hurt*s*Comfort/works"
  );
  const { collect: collectList } = createCollectorBindings(domList);
  const L = collectList();
  assert.equal(L.source, "ao3");
  assert.ok(L.items.length >= 2);
  assert.ok(L.items.some((i) => i.t === "A Second First Impression"));
});

test("collect() routes FFN story URL to single item", () => {
  const dom = domFromFixture(
    "ffn_story.html",
    "https://www.fanfiction.net/s/99200022/1/The-Adventure-of-the-Repeated-Tuesday"
  );
  const { collect } = createCollectorBindings(dom);
  const res = collect();
  assert.equal(res.source, "ffn");
  assert.equal(res.items.length, 1);
  assert.equal(res.items[0].t, "The Adventure of the Repeated Tuesday");
  assert.ok(res.items[0].chars && res.items[0].chars.length >= 1);
});

function createStaticEarnedPermissionCollectorHarness() {
  const dom = domFromFixture(
    "ao3_story.html",
    "https://archiveofourown.org/works/99100022/chapters/991000101",
  );
  const sent = [];
  let listener = null;
  dom.window.TRACE_IOS_EARNED_PERMISSION_ONBOARDING = {
    registrationMode: "static",
  };
  dom.window.TRACE_EARNED_PERMISSION_COMPLETE = false;
  dom.window.TRACE_SESSION_MODE = "kernel";
  installCollectorChrome(dom, {
    runtime: {
      lastError: null,
      onMessage: {
        addListener(fn) {
          listener = fn;
        },
      },
      sendMessage(message, callback) {
        sent.push(message);
        callback?.({ ok: true });
      },
    },
    storage: {
      local: {
        get(_keys, callback) {
          callback?.({
            prefAutoTrackEnabled: true,
            prefLibraryInlayEnabled: true,
            traceAuthState: { state: "connected" },
          });
        },
        set(_values, callback) {
          callback?.();
        },
      },
      onChanged: { addListener() {} },
    },
  });
  const collectorSource = fs.readFileSync(
    path.join(__dirname, "..", "Shared (Extension)", "Resources", "collector.js"),
    "utf8",
  );
  dom.window.eval(collectorSource);
  assert.equal(typeof listener, "function");
  return { dom, sent, listener };
}

test("collector waits until website access is complete", async () => {
  const harness = createStaticEarnedPermissionCollectorHarness();
  const response = await new Promise((resolve) => {
    const keepsWorkerAlive = harness.listener(
      { type: "TRACE_COLLECT" },
      {},
      resolve,
    );
    assert.equal(keepsWorkerAlive, false);
  });
  assert.deepEqual(plainJson(response), {
    ok: false,
    error: "website_access_incomplete",
  });
  assert.deepEqual(harness.sent, []);
  assert.equal(
    harness.dom.window.document.querySelector("[data-trace-quick-add-wrap]"),
    null,
  );

  harness.dom.window.TRACE_EARNED_PERMISSION_COMPLETE = true;
  harness.dom.window.document.dispatchEvent(
    new harness.dom.window.CustomEvent("trace-earned-permission-ready"),
  );
  harness.dom.window.document.dispatchEvent(
    new harness.dom.window.Event("DOMContentLoaded", { bubbles: true }),
  );
  await delay(80);

  assert.ok(
    harness.sent.some((message) => message.type === "TRACE_ARCHIVE_SEEN"),
  );
  assert.ok(
    harness.dom.window.document.querySelector("[data-trace-quick-add-wrap]"),
  );
});

function createManualModeCollectorHarness(fixture, url, { manual = true, html = null, reply = null, privateTab } = {}) {
  const reloads = [];
  const virtualConsole = new (require("jsdom").VirtualConsole)();
  virtualConsole.on("jsdomError", (error) => {
    if (/navigation/i.test(String(error && error.message))) reloads.push(error.message);
  });
  const dom = new JSDOM(html === null ? loadFixture(fixture) : html, {
    url, contentType: "text/html", runScripts: "outside-only", virtualConsole,
  });
  const sent = [];
  let listener = null;
  if (manual) {
    dom.window.eval(fs.readFileSync(path.join(__dirname, "..", "src", "page-manual-mode.js"), "utf8"));
  }
  dom.window.TRACE_SESSION_MODE = "kernel";
  installCollectorChrome(dom, {
    runtime: {
      id: "trace-test",
      lastError: null,
      onMessage: { addListener(fn) { listener = fn; } },
      sendMessage(message, callback) {
        sent.push(message);
        callback?.((reply && reply(message)) ?? { ok: true });
      },
    },
    ...(privateTab === undefined ? {} : { extension: { inIncognitoContext: privateTab } }),
    storage: {
      local: {
        get(_keys, callback) {
          callback?.({
            prefAutoTrackEnabled: true,
            prefLibraryInlayEnabled: true,
            traceAuthState: { state: "connected" },
          });
        },
        set(_values, callback) { callback?.(); },
      },
      onChanged: { addListener() {} },
    },
  });
  dom.window.eval(fs.readFileSync(
    path.join(__dirname, "..", "Shared (Extension)", "Resources", "collector.js"),
    "utf8",
  ));
  assert.equal(typeof listener, "function");
  const background = { id: "trace-test" };
  const ask = (message, sender = background) => new Promise((resolve) => {
    assert.equal(listener(message, sender, resolve), false);
  });
  const stir = async () => {
    dom.window.document.dispatchEvent(new dom.window.Event("DOMContentLoaded", { bubbles: true }));
    dom.window.dispatchEvent(new dom.window.Event("focus"));
    dom.window.dispatchEvent(new dom.window.Event("pageshow"));
    dom.window.document.dispatchEvent(new dom.window.Event("visibilitychange"));
    dom.window.dispatchEvent(new dom.window.Event("scroll"));
    await delay(120);
  };
  const wake = async (how) => {
    if (how === "visibilitychange") {
      Object.defineProperty(dom.window.document, "hidden", { value: false, configurable: true });
      dom.window.document.dispatchEvent(new dom.window.Event(how));
    } else {
      dom.window.dispatchEvent(new dom.window.Event(how));
    }
    await delay(20);
  };
  const of = (type) => sent.filter((message) => message.type === type);
  return { dom, sent, listener, ask, stir, wake, of, reloads, background, currentListener: () => listener };
}

const SENT_BY_ITSELF = [
  "TRACE_AUTO_TRACK",
  "TRACE_ARCHIVE_SEEN",
  "TRACE_METADATA_BROADCAST",
  "TRACE_LIBRARY_METADATA_REFRESH",
  "TRACE_FINISH_QUALIFICATION_SIGNAL",
  "TRACE_CONNECT_AND_SAVE",
  "TRACE_QUICK_ADD",
];

for (const fixture of [
  {
    name: "AO3",
    file: "ao3_story.html",
    url: "https://archiveofourown.org/works/99100022/chapters/991000101",
    source: "ao3",
    workKey: "ao3:99100022",
  },
  {
    name: "FFN",
    file: "ffn_story.html",
    url: "https://www.fanfiction.net/s/99200022/1/The-Adventure-of-the-Repeated-Tuesday",
    source: "ffn",
    workKey: "ffn:99200022",
  },
]) {
  test(`manual-mode ${fixture.name} page acts only when asked`, async () => {
    const h = createManualModeCollectorHarness(fixture.file, fixture.url);
    await h.stir();
    assert.deepEqual(h.sent.filter(({ type }) => SENT_BY_ITSELF.includes(type)), [], "nothing is sent by itself");
    assert.equal(h.dom.window.document.querySelector("[data-trace-quick-add-wrap]"), null, "no mark yet");

    const collected = plainJson(await h.ask({ type: "TRACE_FIRST_TAP_COLLECT" }));
    assert.equal(collected.ok, true);
    assert.equal(collected.workKey, fixture.workKey);
    assert.equal(typeof collected.title, "string");
    assert.equal(collected.payload.s, fixture.source);
    assert.equal(collected.payload.item.ctx, "story");
    assert.equal(collected.payload.item.src, fixture.source);
    assert.deepEqual(h.sent.filter(({ type }) => SENT_BY_ITSELF.includes(type)), [], "reading the story sends nothing to Trace");
    assert.equal(h.dom.window.document.querySelector("[data-trace-quick-add-wrap]"), null, "and draws nothing");

    assert.deepEqual(
      plainJson(await h.ask({ type: "TRACE_FIRST_TAP_MARK", workKey: "ao3:99800001" })),
      { ok: false, error: "refused" },
      "a mark for another story is refused",
    );
    assert.deepEqual(plainJson(await h.ask({ type: "TRACE_FIRST_TAP_MARK", workKey: fixture.workKey })), { ok: true });
    await h.stir();
    assert.ok(h.dom.window.document.querySelector("[data-trace-quick-add-wrap]"), "the mark is on the page");
    assert.deepEqual(
      h.sent.filter(({ type }) => ["TRACE_AUTO_TRACK", "TRACE_ARCHIVE_SEEN", "TRACE_METADATA_BROADCAST",
        "TRACE_LIBRARY_METADATA_REFRESH", "TRACE_FINISH_QUALIFICATION_SIGNAL"].includes(type)),
      [],
      "the page still saves and reports nothing by itself",
    );
  });
}

test("manual-mode messages answer only our own background", async () => {
  const url = "https://archiveofourown.org/works/99100022/chapters/991000101";
  const manual = createManualModeCollectorHarness("ao3_story.html", url);
  for (const sender of [
    {},
    { id: "another-extension" },
    { id: "trace-test", tab: { id: 4, url } },
  ]) {
    for (const type of ["TRACE_FIRST_TAP_COLLECT", "TRACE_FIRST_TAP_MARK"]) {
      assert.deepEqual(
        plainJson(await manual.ask({ type, workKey: "ao3:99100022" }, sender)),
        { ok: false, error: "refused" },
      );
    }
  }
  assert.equal(manual.dom.window.document.querySelector("[data-trace-quick-add-wrap]"), null);

  const normal = createManualModeCollectorHarness("ao3_story.html", url, { manual: false });
  assert.deepEqual(plainJson(await normal.ask({ type: "TRACE_FIRST_TAP_COLLECT" })), { ok: false, error: "refused" });
});

test("FFN phone sheet read sends the author with the payload", async () => {
  const h = createManualModeCollectorHarness(
    "ffn_story_mobile.html",
    "https://www.fanfiction.net/s/99200022/1/The-Adventure-of-the-Repeated-Tuesday",
  );
  const collected = plainJson(await h.ask({ type: "TRACE_FIRST_TAP_COLLECT" }));
  assert.equal(collected.ok, true);
  assert.equal(collected.payload.item.src, "ffn");
  assert.equal(collected.ffnAuthorId, "99300002");
  assert.equal("ffnAuthorId" in collected.payload.item, false, "never inside what goes to Trace");

  const desktop = createManualModeCollectorHarness(
    "ffn_story.html",
    "https://www.fanfiction.net/s/99200022/1/The-Adventure-of-the-Repeated-Tuesday",
  );
  assert.equal("ffnAuthorId" in plainJson(await desktop.ask({ type: "TRACE_FIRST_TAP_COLLECT" })), false);
});

test("a page with no story says so", async () => {
  for (const [url, html] of [
    ["https://archiveofourown.org/works/99100022", "<!doctype html><html><body><h2>Error 404</h2><p>The page you were looking for doesn't exist.</p></body></html>"],
    ["https://www.fanfiction.net/s/99200022/1/The-Adventure-of-the-Repeated-Tuesday", "<!doctype html><html><body><span>Story Not Found</span></body></html>"],
  ]) {
    const h = createManualModeCollectorHarness(null, url, { html });
    assert.deepEqual(plainJson(await h.ask({ type: "TRACE_FIRST_TAP_COLLECT" })), { ok: false, error: "story_unavailable" });
    assert.deepEqual(h.sent.filter(({ type }) => SENT_BY_ITSELF.includes(type)), []);
  }
});

test("AO3 adult-content notice is not saved", async () => {
  const h = createManualModeCollectorHarness(
    "ao3_adult_content_notice.html",
    "https://archiveofourown.org/works/99100022",
  );
  await h.stir();
  assert.deepEqual(plainJson(await h.ask({ type: "TRACE_FIRST_TAP_COLLECT" })), { ok: false, error: "story_unavailable" });
  assert.deepEqual(h.sent.filter(({ type }) => SENT_BY_ITSELF.includes(type)), []);
  assert.equal(h.dom.window.document.querySelector("[data-trace-quick-add-wrap]"), null);
});

test("allowed sites let the same script carry on without repeats", async () => {
  const url = "https://archiveofourown.org/works/99100022/chapters/991000101";
  const h = createManualModeCollectorHarness("ao3_story.html", url);
  const collectorSource = fs.readFileSync(
    path.join(__dirname, "..", "Shared (Extension)", "Resources", "collector.js"),
    "utf8",
  );
  const listenerBefore = h.listener;
  await h.ask({ type: "TRACE_FIRST_TAP_COLLECT" });
  assert.deepEqual(plainJson(await h.ask({ type: "TRACE_FIRST_TAP_MARK", workKey: "ao3:99100022" })), { ok: true });
  await h.stir();
  assert.deepEqual(h.sent.filter(({ type }) => SENT_BY_ITSELF.includes(type)), [], "manual mode: nothing by itself");

  assert.deepEqual(plainJson(await h.ask({ type: "TRACE_PAGE_MANUAL_MODE_END" })), { ok: true });
  h.dom.window.eval(collectorSource);
  h.dom.window.eval(collectorSource);
  await h.stir();
  await h.stir();

  assert.equal(h.dom.window.TRACE_PAGE_MANUAL_MODE, false);
  assert.equal(h.currentListener(), listenerBefore, "the same script answers: no second one was started");
  assert.equal(h.dom.window.document.querySelectorAll("[data-trace-quick-add-wrap]").length, 1, "one mark");
  const seen = h.sent.filter(({ type }) => type === "TRACE_ARCHIVE_SEEN");
  assert.ok(seen.length >= 1, "the page now reports itself");
  assert.equal(
    h.sent.filter(({ type }) => type === "TRACE_CONNECT_AND_SAVE" || type === "TRACE_QUICK_ADD").length,
    0,
    "the story is not saved a second time",
  );
  assert.equal(
    h.sent.filter(({ type }) => type === "TRACE_AUTO_TRACK").length,
    1,
    "its place in the story goes out once, as on any story page",
  );
  assert.deepEqual(h.reloads, [], "nothing was reloaded");
  assert.deepEqual(
    plainJson(await h.ask({ type: "TRACE_PAGE_MANUAL_MODE_END" })),
    { ok: false, error: "refused" },
    "and the page is no longer in manual mode to be told twice",
  );
});

test("manual page rechecks sites on return and carries on", async () => {
  const url = "https://archiveofourown.org/works/99100022/chapters/991000101";
  for (const how of ["pageshow", "focus", "visibilitychange"]) {
    let allowed = false;
    const h = createManualModeCollectorHarness("ao3_story.html", url, {
      reply: (message) => message.type === "TRACE_PAGE_MANUAL_MODE_QUERY"
        ? { ok: true, manual: !allowed, reload: false }
        : null,
    });
    const listenerBefore = h.listener;
    await h.ask({ type: "TRACE_FIRST_TAP_COLLECT" });
    await h.ask({ type: "TRACE_FIRST_TAP_MARK", workKey: "ao3:99100022" });

    await h.wake(how);
    assert.deepEqual(plainJson(h.of("TRACE_PAGE_MANUAL_MODE_QUERY")), [{ type: "TRACE_PAGE_MANUAL_MODE_QUERY" }],
      `${how}: it asks, and says nothing of the page or the story`);
    assert.equal(h.dom.window.TRACE_PAGE_MANUAL_MODE, true, "not allowed yet: it stays as it was");
    assert.deepEqual(h.sent.filter(({ type }) => SENT_BY_ITSELF.includes(type)), []);

    await h.wake(how);
    assert.equal(h.of("TRACE_PAGE_MANUAL_MODE_QUERY").length, 1);

    allowed = true;
    h.dom.window.Date.now = () => Date.now() + 60_000;
    await h.wake(how);
    await h.stir();
    assert.equal(h.dom.window.TRACE_PAGE_MANUAL_MODE, false, `${how}: the page carries on by itself`);
    assert.equal(h.currentListener(), listenerBefore, "the same script: no second one was started");
    assert.equal(h.dom.window.document.querySelectorAll("[data-trace-quick-add-wrap]").length, 1, "one mark");
    assert.ok(h.of("TRACE_ARCHIVE_SEEN").length >= 1, "the page now reports itself");
    assert.equal(h.of("TRACE_AUTO_TRACK").length, 1, "its place in the story goes out, once");
    assert.equal(h.of("TRACE_CONNECT_AND_SAVE").length + h.of("TRACE_QUICK_ADD").length, 0, "the story is not saved a second time");
    assert.deepEqual(h.reloads, [], "and nothing was reloaded");

    const asked = h.of("TRACE_PAGE_MANUAL_MODE_QUERY").length;
    h.dom.window.Date.now = () => Date.now() + 120_000;
    await h.wake(how);
    assert.equal(h.of("TRACE_PAGE_MANUAL_MODE_QUERY").length, asked);
  }
});

test("a page that was never in manual mode never asks about it", async () => {
  const h = createManualModeCollectorHarness(
    "ao3_story.html",
    "https://archiveofourown.org/works/99100022/chapters/991000101",
    { manual: false },
  );
  await h.stir();
  for (const how of ["pageshow", "focus", "visibilitychange"]) await h.wake(how);
  assert.deepEqual(h.of("TRACE_PAGE_MANUAL_MODE_QUERY"), []);
});

test("told to reload, a manual page reloads once", async () => {
  const url = "https://archiveofourown.org/works/99100022/chapters/991000101";
  const pushed = createManualModeCollectorHarness("ao3_story.html", url);
  assert.deepEqual(plainJson(await pushed.ask({ type: "TRACE_PAGE_MANUAL_MODE_END", reload: true })), { ok: true });
  const asked = createManualModeCollectorHarness("ao3_story.html", url, {
    reply: (message) => message.type === "TRACE_PAGE_MANUAL_MODE_QUERY" ? { ok: true, manual: false, reload: true } : null,
  });
  await asked.wake("pageshow");
  for (const h of [pushed, asked]) {
    await delay(20);
    assert.equal(h.reloads.length, 1, "the reload was asked for");
    assert.equal(h.dom.window.TRACE_PAGE_MANUAL_MODE, true, "the old document stays as it was");
    assert.deepEqual(h.sent.filter(({ type }) => SENT_BY_ITSELF.includes(type)), [], "and sends nothing by itself");
  }
});

test("Mark read on the story page keeps a Finished story Finished", async () => {
  const h = storySheetRowsHarness({
    entries: {
      "ao3:99877891": {
        entryId: "entry-mark-read", status: "COMPLETED", readerStatus: "COMPLETED", canonicalReaderStatus: "FINISHED",
        chapters: { current: 12, total: 14 }, catchupState: "BEHIND", newChapterCount: 2, workStatus: "wip",
      },
    },
  });
  h.handle().click();
  await delay(20);
  h.sheet().querySelector("[data-trace-catchup-action] button").click();
  await delay(20);
  const patches = h.sent.filter((message) => message.type === "TRACE_PATCH_LIBRARY_ENTRY");
  assert.equal(patches.length, 1);
  assert.equal(patches[0].payload.patch.status, "FINISHED");
  h.dom.window.close();
});

test("Mark read on the story page says when a story was Finished somewhere else", async () => {
  const h = storySheetRowsHarness({
    entries: {
      "ao3:99877891": {
        entryId: "entry-mark-read", status: "READING", readerStatus: "READING",
        chapters: { current: 12, total: 14 }, catchupState: "BEHIND", newChapterCount: 2, workStatus: "wip",
      },
    },
    reply: (message) => message.type === "TRACE_PATCH_LIBRARY_ENTRY" ? { ok: false, error: "finished_elsewhere" } : null,
  });
  h.handle().click();
  await delay(20);
  h.sheet().querySelector("[data-trace-catchup-action] button").click();
  await delay(20);
  assert.match(h.sheet().textContent, /This story is Finished now\. Pick a status again to change it\./);
  h.dom.window.close();
});

test("page reports whether its tab is private on handoff", async () => {
  const url = "https://archiveofourown.org/works/99100022/chapters/991000101";
  for (const [privateTab, expected] of [[true, true], [false, false], [undefined, null]]) {
    const h = createManualModeCollectorHarness("ao3_story.html", url, { privateTab });
    assert.equal(plainJson(await h.ask({ type: "TRACE_FIRST_TAP_COLLECT" })).private, expected);
  }
});

test("lifting manual mode lets the page report itself", async () => {
  const h = createManualModeCollectorHarness(
    "ao3_story.html",
    "https://archiveofourown.org/works/99100022/chapters/991000101",
  );
  await h.stir();
  assert.equal(h.sent.some(({ type }) => type === "TRACE_ARCHIVE_SEEN"), false);

  h.dom.window.TRACE_PAGE_MANUAL_MODE = false;
  h.dom.window.document.dispatchEvent(new h.dom.window.CustomEvent("trace-earned-permission-ready"));
  await h.stir();

  assert.ok(h.sent.some(({ type }) => type === "TRACE_ARCHIVE_SEEN"), "the page reports itself once the mode is lifted");
  assert.ok(h.dom.window.document.querySelector("[data-trace-quick-add-wrap]"), "and draws its mark as on any story");
  assert.deepEqual(
    plainJson(await h.ask({ type: "TRACE_FIRST_TAP_COLLECT" })),
    { ok: false, error: "refused" },
    "and no longer answers the manual-mode messages",
  );
});

test("page theme follows body, html fallback and dark body", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  const { traceHostPageTokens, traceRefreshPageTokens } = createCollectorBindings(dom);
  assert.equal(traceHostPageTokens().teal, "#176E72");
  dom.window.document.documentElement.style.backgroundColor = "rgb(17, 17, 17)";
  assert.equal(traceHostPageTokens().teal, "#8BCDC8");
  dom.window.document.body.style.backgroundColor = "white";
  assert.equal(traceHostPageTokens().teal, "#176E72");
  dom.window.document.body.style.backgroundColor = "#111";
  traceRefreshPageTokens();
  assert.equal(dom.window.document.body.style.getPropertyValue("--trace-page-surface"), "#121418");
});

test("Increase Contrast darkens control edges and secondary ink, light and dark", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  let more = false;
  dom.window.matchMedia = (query) => ({ matches: more && /prefers-contrast:\s*more/.test(query), media: query });
  const { traceHostPageTokens } = createCollectorBindings(dom);
  assert.equal(traceHostPageTokens().control, "#D8E0E7");
  assert.equal(traceHostPageTokens().secondary, "#5F6B76");
  more = true;
  const light = traceHostPageTokens();
  assert.deepEqual([light.control, light.secondary, light.tertiary, light.rule], ["#6B7681", "#4A5561", "#4A5561", "#D8E0E7"]);
  dom.window.document.body.style.backgroundColor = "#111";
  const dark = traceHostPageTokens();
  assert.deepEqual([dark.control, dark.secondary, dark.tertiary, dark.rule], ["#9AA3AE", "#CBD2DA", "#B8C0CA", "#212429"]);
  more = false;
  assert.equal(traceHostPageTokens().control, "#686D75", "the default look is unchanged");
});

function chapterKeptHarness(count, { firstNote = true, autoTrack = true, hidden = false } = {}) {
  const state = { chapter: 1 };
  const h = createStoryAutoTrackPendingHarness({
    sessionMode: "kernel",
    store: { prefAutoTrackEnabled: autoTrack,
      traceSavedNoteFirstStoryShownV1: firstNote, traceChapterKeptNotesShownV1: count },
    pendingFirstStoryResponse: { ok: true, url: "" },
    projectionResponse() {
      return { ok: true,
        snapshot: { state: "connected", reason: "none", canExecuteAuthenticated: true },
        projection: { entries: { "ffn:99200022": { entryId: "00000000-0000-4000-8000-000000000123",
          status: "READING", canonicalReaderStatus: "READING",
          chapters: { current: state.chapter, total: 12 } } },
          workPreferences: hidden ? { "ffn:99200022": { hidden: true } } : {},
          syncVersion: "2026-08-22T08:30:00.000Z" } };
    },
  });
  return { h, state };
}

test("chapter progress updates the handle without a notice", async () => {
  for (const prior of [0, 1, 2]) {
    const { h, state } = chapterKeptHarness(prior);
    await delay(180);
    state.chapter = 2;
    h.dispatchStorageChange("traceAccountProjectionRevisionV1", 1);
    await delay(20);
    const doc = h.dom.window.document;
    assert.equal(doc.querySelector("trace-saved-note"), null, "no page note");
    const live = doc.querySelector("[data-trace-page-live-region]");
    assert.doesNotMatch(live ? live.textContent : "", /kept/);
    assert.equal(h.handleAnimations().length, 0, "progress is not emphasized");
    assert.equal(h.store.traceChapterKeptNotesShownV1, prior, "nothing is counted");
    assert.match(doc.querySelector("[data-trace-story-handle]").textContent, /2/);
    h.dom.window.close();
  }
});

test("popup quick-add and status use the page commands", async () => {
  const h = createStoryAutoTrackPendingHarness({ sessionMode: "kernel",
    store: { prefAutoTrackEnabled: false },
    pendingFirstStoryResponse: { ok: true, url: "" } });
  await delay(180);
  const sender = { id: "trace-extension" };
  const saved = await h.sendRuntimeMessage({ type: "TRACE_POPUP_QUICK_ADD" }, sender);
  assert.equal(saved.ok, true);
  const quickAdds = h.sent.filter((message) => message.type === "TRACE_QUICK_ADD");
  assert.equal(quickAdds.length, 1);
  assert.equal(quickAdds[0].payload.s, "ffn");
  assert.equal(quickAdds[0].payload.item.t, "The Adventure of the Repeated Tuesday");
  const changed = await h.sendRuntimeMessage({ type: "TRACE_POPUP_SET_READER_STATUS",
    status: "READING", entry: { entryId: "00000000-0000-4000-8000-000000000123",
      canonicalReaderStatus: "SAVED", chapters: { current: 0, total: 12 } } }, sender);
  assert.equal(changed.ok, true);
  const updates = h.sent.filter((message) => message.type === "TRACE_SET_READER_STATUS");
  assert.equal(updates.length, 1);
  assert.equal(updates[0].payload.workKey, "ffn:99200022");
  assert.equal(updates[0].payload.status, "READING");
  for (const answer of ["readAgain", "didNotFinish"]) {
    await h.sendRuntimeMessage({ type: "TRACE_POPUP_SET_READER_STATUS", status: "PAUSED", leaveFinished: answer,
      entry: { entryId: "00000000-0000-4000-8000-000000000123", canonicalReaderStatus: "FINISHED" } }, sender);
    assert.equal(h.sent.filter((message) => message.type === "TRACE_SET_READER_STATUS").at(-1).payload.leaveFinished, answer);
  }
  h.dom.window.close();
});

test("page button follows when the popup finds a story already Dropped", async () => {
  const id = "00000000-0000-4000-8000-000000000123";
  const workStateResponse = { ok: true, state: null };
  const work = (status) => ({ workKey: "ffn:99200022", status: "saved", entryId: id,
    entry: { entryId: id, status, readerStatus: status, canonicalReaderStatus: status, chapters: { current: 1, total: 12 } },
    syncVersion: new Date().toISOString() });
  workStateResponse.state = work("READING");
  const h = createStoryAutoTrackPendingHarness({ sessionMode: "kernel",
    store: { prefAutoTrackEnabled: false },
    pendingFirstStoryResponse: { ok: true, url: "" },
    workStateResponse,
    setReaderStatusResponse: { ok: false, error: "already_dropped" } });
  await delay(180);
  const handle = () => h.dom.window.document.querySelector("[data-trace-story-handle]").textContent;
  assert.match(handle(), /Reading/);
  workStateResponse.state = work("DROPPED");
  await h.sendRuntimeMessage({ type: "TRACE_POPUP_SET_READER_STATUS", status: "DROPPED",
    readEarlier: { beforeYear: 2026 }, entry: { entryId: id, canonicalReaderStatus: "READING" } }, { id: "trace-extension" });
  await delay(30);
  assert.match(handle(), /Dropped/);
  h.dom.window.close();
});

test("page scripts avoid old palette colours and text under 12px", () => {
  for (const name of ["collector.js", "library-overlay.js"]) {
    const source = fs.readFileSync(path.join(__dirname, "..", "Shared (Extension)", "Resources", name), "utf8");
    assert.doesNotMatch(source, /#2d4b43|#2a5d53|#bf8a1f|#fffdf8|Manrope|Geist/i, name);
    for (const match of source.matchAll(/\bfont(?:-size)?\s*:\s*[^;"']*?\b(\d+(?:\.\d+)?)px\b/g)) {
      assert.ok(Number(match[1]) >= 12, `${name}: ${match[0]}`);
    }
  }
});

test("unavailable FFN cannot offer or execute manual Add", async () => {
  const h = createStoryAutoTrackPendingHarness({ sessionMode: "kernel",
    store: { prefAutoTrackEnabled: false },
    mutateDom(dom) { dom.window.document.querySelectorAll("#storytext, #storytextp, #storycontent").forEach(n => n.remove()); }
  });
  await delay(180);
  assert.doesNotMatch(h.dom.window.document.querySelector("[data-trace-quick-add-wrap]")?.textContent || "", /Add to Trace/);
  const response = await h.sendRuntimeMessage({ type: "TRACE_POPUP_QUICK_ADD" }, { id: "trace-extension" });
  assert.equal(response.ok, false);
  assert.equal(h.sent.filter(m => m.type === "TRACE_QUICK_ADD").length, 0);
  h.dom.window.close();
});

test("enabling auto-save collects the open page", async () => {
 const h = createStoryAutoTrackPendingHarness({ sessionMode: "kernel", store: { prefAutoTrackEnabled: false } });
 await delay(180);
 assert.equal(h.sent.filter(m => m.type === "TRACE_AUTO_TRACK").length, 0);
 h.store.prefAutoTrackEnabled = true;
 h.dispatchStorageChange("prefAutoTrackEnabled", true);
 await delay(180);
 assert.equal(h.sent.filter(m => m.type === "TRACE_AUTO_TRACK").length, 1);
 h.dom.window.close();
});

test("a chapter confirmed early shows no notice on the next page", async () => {
  const h = createStoryAutoTrackPendingHarness({ sessionMode: "kernel",
    store: { traceSavedNoteFirstStoryShownV1: true, traceChapterKeptNotesShownV1: 1 },
    mutateDom(dom) { dom.window.sessionStorage.setItem("trace:confirmed-chapter:v1", JSON.stringify({ workKey: "ffn:99200022", chapter: 2 })); },
    projectionResponse: { ok: true, snapshot: { state: "connected" }, projection: { entries: {
      "ffn:99200022": { entryId: "00000000-0000-4000-8000-000000000123", canonicalReaderStatus: "READING", chapters: { current: 3, total: 12 } }
    } } }
  });
  await delay(180);
  assert.equal(h.dom.window.document.querySelector("trace-saved-note"), null);
  assert.equal(h.handleAnimations().length, 0);
  h.dom.window.close();
});

test("content script reopens its relay port after reload", async () => {
  const ports = [];
  const h = createStoryAutoTrackPendingHarness({ sessionMode: "kernel", store: { prefAutoTrackEnabled: false },
    connectPort(options) {
      assert.equal(options.name, "trace-popup-page-v1");
      const page = { sent: [], postMessage(message) { this.sent.push(message); },
        onMessage: { addListener(fn) { page.receive = fn; } },
        onDisconnect: { addListener(fn) { page.disconnected = fn; } }, disconnect() {} };
      ports.push(page); return page;
    },
  });
  assert.equal(ports.length, 1);
  let extraListeners = 0;
  h.dom.window.chrome.runtime.onMessage.addListener = () => { extraListeners++; };
  h.dom.window.eval(fs.readFileSync(path.join(__dirname, "..", "Shared (Extension)", "Resources", "collector.js"), "utf8"));
  assert.equal(extraListeners, 0, "reinjection must not initialize another collector");
  assert.equal(ports.length, 2, "reinjection replaces only the relay port");
  ports[1].receive({ kind: "request", id: 1, command: { type: "TRACE_STORY_IDENTITY_GET" } });
  assert.equal(ports[1].sent[0].response.ok, true);
  assert.ok(ports[1].sent[0].response.title);
  ports[1].disconnected();
  await new Promise(resolve => setTimeout(resolve, 1_100));
  assert.equal(ports.length, 3);
  ports[2].receive({ kind: "request", id: 2, command: { type: "TRACE_POPUP_SET_READER_STATUS", status: "PAUSED", entry: { entryId: "entry" } } });
  assert.equal(ports[2].sent[0].kind, "command");
  assert.equal(ports[2].sent[0].command.type, "TRACE_SET_READER_STATUS");
  assert.equal(h.sent.some(message => message.type === "TRACE_SET_READER_STATUS"), false, "relay mutations remain bound to the pending account-scoped request");
  ports[2].receive({ kind: "commandResult", id: 2, response: { ok: true } });
  assert.equal(ports[2].sent.at(-1).response.ok, true);
  h.dom.window.dispatchEvent(new h.dom.window.Event("pagehide"));
  h.dom.window.close();
});

function relayPortRecorder(ports) {
  return function connectPort(options) {
    assert.equal(options.name, "trace-popup-page-v1");
    const page = { sent: [], disconnectCalls: 0, postMessage(message) { this.sent.push(message); },
      onMessage: { addListener(fn) { page.receive = fn; } },
      onDisconnect: { addListener(fn) { page.disconnected = fn; } }, disconnect() { page.disconnectCalls++; } };
    ports.push(page); return page;
  };
}

function pageshowEvent(window, persisted) {
  const event = new window.Event("pageshow");
  Object.defineProperty(event, "persisted", { value: persisted });
  return event;
}

test("bfcache restore replaces a stale relay port and reruns", async () => {
  const ports = [];
  const h = createStoryAutoTrackPendingHarness({ sessionMode: "kernel", store: { prefAutoTrackEnabled: false },
    connectPort: relayPortRecorder(ports) });
  assert.equal(ports.length, 1);
  const projectionReadsBefore = h.sent.filter(message => message.type === "TRACE_ACCOUNT_PROJECTION_GET").length;

  h.dom.window.dispatchEvent(pageshowEvent(h.dom.window, true));
  assert.equal(ports.length, 2, "a restored page opens a fresh relay port");
  assert.equal(ports[0].disconnectCalls, 1, "the stale port is released, never reused");
  ports[1].receive({ kind: "request", id: 1, command: { type: "TRACE_STORY_IDENTITY_GET" } });
  assert.equal(ports[1].sent[0].response.ok, true);
  ports[0].receive({ kind: "request", id: 2, command: { type: "TRACE_STORY_IDENTITY_GET" } });
  assert.equal(ports[0].sent.length, 0, "the replaced port no longer answers");
  await delay(20);
  assert.ok(
    h.sent.filter(message => message.type === "TRACE_ACCOUNT_PROJECTION_GET").length > projectionReadsBefore,
    "the story handle asks the background again after the restore",
  );

  h.dom.window.dispatchEvent(pageshowEvent(h.dom.window, false));
  assert.equal(ports.length, 2);
  h.dom.window.dispatchEvent(new h.dom.window.Event("pagehide"));
  h.dom.window.close();
});

test("a dropping relay port reconnects with backoff", async () => {
  const ports = [];
  const delays = [];
  const h = createStoryAutoTrackPendingHarness({ sessionMode: "kernel", store: { prefAutoTrackEnabled: false },
    connectPort: relayPortRecorder(ports),
    mutateDom(dom) {
      const original = dom.window.setTimeout.bind(dom.window);
      dom.window.setTimeout = (callback, ms, ...args) => { delays.push(ms); return original(callback, ms, ...args); };
    },
  });
  delays.length = 0;
  ports[0].disconnected();
  assert.deepEqual(delays, [1_000]);
  await delay(1_050);
  assert.equal(ports.length, 2);
  delays.length = 0;
  ports[1].disconnected();
  assert.deepEqual(delays, [2_000], "a second immediate drop waits longer");
  h.dom.window.dispatchEvent(pageshowEvent(h.dom.window, false));
  assert.equal(ports.length, 3, "pageshow reconnects at once");
  ports[2].receive({ kind: "request", id: 1, command: { type: "TRACE_STORY_IDENTITY_GET" } });
  delays.length = 0;
  ports[2].disconnected();
  assert.deepEqual(delays, [1_000], "a port that carried traffic starts over at the base delay");
  h.dom.window.dispatchEvent(new h.dom.window.Event("pagehide"));
  h.dom.window.close();
});

test("a save refused while the background wakes is re-sent", async () => {
  const entryId = "00000000-0000-4000-8000-000000000704";
  const savedState = { accountId: "acct-story", workKey: "ffn:99200022", operation: "auto_track", status: "saved", entryId,
    entry: { status: "READING", readerStatus: "READING", canonicalReaderStatus: "READING", entryId } };
  const h = createStoryAutoTrackPendingHarness({
    autoTrackLastErrors: ["Could not establish connection. Receiving end does not exist."],
    autoTrackResponse: { ok: true, state: savedState },
    workStateResponse: { ok: true, state: savedState },
  });
  await delay(20);
  assert.equal(h.sent.filter(message => message.type === "TRACE_AUTO_TRACK").length, 1);
  const pending = h.dom.window.document.querySelector("[data-trace-story-handle]");
  assert.doesNotMatch(pending.textContent || "", /Error/, "an undelivered save is not reported as failed yet");
  await delay(1_100);
  const saves = h.sent.filter(message => message.type === "TRACE_AUTO_TRACK");
  assert.equal(saves.length, 2, "the save is sent once more after the background wakes");
  assert.deepEqual(plainJson(saves[1].payload.item), plainJson(saves[0].payload.item));
  const handle = h.dom.window.document.querySelector("[data-trace-story-handle]");
  assert.match(handle.textContent || "", /Reading|Saved/);
  h.dom.window.close();
});

test("an unknown-outcome save is never re-sent", async () => {
  const h = createStoryAutoTrackPendingHarness({
    autoTrackLastErrors: Array(4).fill("The message port closed before a response was received."),
  });
  await delay(20);
  const saves = () => h.sent.filter(message => message.type === "TRACE_AUTO_TRACK").length;
  const initial = saves();
  assert.ok(initial >= 1);
  await delay(1_100);
  assert.equal(saves(), initial, "no delayed re-send of a save that may have landed");
  assert.match(h.dom.window.document.querySelector("[data-trace-story-handle]").textContent || "", /Not saved|Reconnect|Try/i);
  h.dom.window.close();
});

const NO_RECEIVER = "Could not establish connection. Receiving end does not exist.";

function autoTrackSends(h) {
  return h.sent.filter(message => message.type === "TRACE_AUTO_TRACK").length;
}

test("browser.* path re-sends a save never dispatched", async () => {
  for (const refusal of [{ throw: "sendMessage unavailable" }, { reject: NO_RECEIVER }]) {
    const h = createStoryAutoTrackPendingHarness({
      scopedStorageContext: false,
      autoTrackPromiseReplies: [refusal],
    });
    await delay(50);
    assert.equal(autoTrackSends(h), 1, JSON.stringify(refusal));
    await delay(1_100);
    assert.equal(autoTrackSends(h), 2, `${JSON.stringify(refusal)} is re-sent once the wait passes`);
    h.dom.window.close();
  }
});

test("browser.* path never re-sends empty or unknown rejections", async () => {
  for (const outcome of [{ resolve: undefined }, { reject: "The operation couldn't be completed." }]) {
    const h = createStoryAutoTrackPendingHarness({
      scopedStorageContext: false,
      autoTrackPromiseReplies: [outcome, outcome, outcome, outcome],
    });
    await delay(50);
    const initial = autoTrackSends(h);
    assert.ok(initial >= 1);
    await delay(1_100);
    assert.equal(autoTrackSends(h), initial, `${JSON.stringify(outcome)} is not re-sent`);
    h.dom.window.close();
  }
});

test("a timed-out story save is never re-sent", async () => {
  const h = createStoryAutoTrackPendingHarness({
    holdAutoTrack: true,
    mutateDom(dom) {
      const original = dom.window.setTimeout.bind(dom.window);
      dom.window.setTimeout = (callback, ms, ...args) => original(callback, ms === 20_000 ? 10 : ms, ...args);
    },
  });
  await delay(1_200);
  assert.equal(autoTrackSends(h), 1);
  assert.match(h.dom.window.document.querySelector("[data-trace-story-handle]").textContent || "", /Not saved|Reconnect|Try/i);
  h.dom.window.close();
});

test("re-sends of a refused story save stop at the cap", async () => {
  const h = createStoryAutoTrackPendingHarness({ autoTrackLastErrors: Array(6).fill(NO_RECEIVER) });
  await delay(4_300);
  assert.equal(autoTrackSends(h), 3, "the first send plus two re-sends");
  await delay(3_200);
  assert.equal(autoTrackSends(h), 3, "no further re-send after the cap");
  h.dom.window.close();
});

function setPrerendering(window, prerendering) {
  Object.defineProperty(window.document, "prerendering", { value: prerendering, configurable: true });
}

test("prerendered chapter records progress when opened", async () => {
  const ports = [];
  const h = createStoryAutoTrackPendingHarness({
    sessionMode: "kernel",
    connectPort: relayPortRecorder(ports),
    mutateDom(dom) { setPrerendering(dom.window, true); },
  });
  await delay(50);
  assert.equal(autoTrackSends(h), 0, "nothing is saved while the page is only prerendered");
  assert.equal(ports.length, 0, "no relay port from a prerendered page");
  const seenBefore = h.sent.filter(message => message.type === "TRACE_ARCHIVE_SEEN").length;
  const lookupsBefore = h.sent.filter(message => message.type === "TRACE_WORK_STATE_GET").length;

  h.dom.window.document.dispatchEvent(new h.dom.window.Event("visibilitychange"));
  await delay(20);
  assert.equal(autoTrackSends(h), 0);

  setPrerendering(h.dom.window, false);
  h.dom.window.document.dispatchEvent(new h.dom.window.Event("prerenderingchange"));
  await delay(50);
  assert.equal(autoTrackSends(h), 1, "the chapter is recorded without the reader leaving the tab");
  assert.equal(ports.length, 1, "the relay port opens once the page is opened");
  assert.ok(h.sent.filter(message => message.type === "TRACE_ARCHIVE_SEEN").length > seenBefore);
  assert.ok(h.sent.filter(message => message.type === "TRACE_WORK_STATE_GET").length > lookupsBefore);

  h.dom.window.document.dispatchEvent(new h.dom.window.Event("visibilitychange"));
  h.dom.window.dispatchEvent(new h.dom.window.Event("focus"));
  await delay(20);
  assert.equal(autoTrackSends(h), 1);
  h.dom.window.dispatchEvent(new h.dom.window.Event("pagehide"));
  h.dom.window.close();
});

test("a normal page load records progress straight away", async () => {
  const h = createStoryAutoTrackPendingHarness({ sessionMode: "kernel" });
  await delay(50);
  assert.equal(autoTrackSends(h), 1);
  h.dom.window.close();
});

function setHidden(window, hidden) {
  Object.defineProperty(window.document, "hidden", { value: hidden, configurable: true });
  Object.defineProperty(window.document, "visibilityState", { value: hidden ? "hidden" : "visible", configurable: true });
}

test("relay reconnects stop at a cap and resume on return", async () => {
  const ports = [];
  const scheduled = [];
  const h = createStoryAutoTrackPendingHarness({ sessionMode: "kernel", store: { prefAutoTrackEnabled: false },
    connectPort: relayPortRecorder(ports),
    mutateDom(dom) {
      const original = dom.window.setTimeout.bind(dom.window);
      dom.window.setTimeout = (callback, ms, ...args) => {
        if (ms >= 1_000 && ms <= 30_000 && ms !== 20_000) { scheduled.push(ms); return original(callback, 0, ...args); }
        return original(callback, ms, ...args);
      };
    },
  });
  scheduled.length = 0;
  for (let index = 0; index < 10; index += 1) {
    ports.at(-1).disconnected();
    await delay(5);
  }
  assert.deepEqual(scheduled, [1_000, 2_000, 4_000, 8_000, 16_000, 30_000]);
  assert.equal(ports.length, 7, "one initial port plus six capped reconnects");
  h.dom.window.dispatchEvent(new h.dom.window.Event("focus"));
  assert.equal(ports.length, 8, "the reader returning starts a fresh round");
  ports.at(-1).disconnected();
  assert.equal(scheduled.at(-1), 1_000);
  h.dom.window.dispatchEvent(new h.dom.window.Event("pagehide"));
  h.dom.window.close();
});

test("hidden page waits to reconnect its relay port", async () => {
  const ports = [];
  const h = createStoryAutoTrackPendingHarness({ sessionMode: "kernel", store: { prefAutoTrackEnabled: false },
    connectPort: relayPortRecorder(ports) });
  setHidden(h.dom.window, true);
  ports[0].disconnected();
  await delay(1_100);
  assert.equal(ports.length, 1, "no reconnect while hidden");
  h.dom.window.document.dispatchEvent(new h.dom.window.Event("visibilitychange"));
  assert.equal(ports.length, 1);
  setHidden(h.dom.window, false);
  h.dom.window.document.dispatchEvent(new h.dom.window.Event("visibilitychange"));
  assert.equal(ports.length, 2, "visible again: reconnect at once");
  h.dom.window.dispatchEvent(new h.dom.window.Event("pagehide"));
  h.dom.window.close();
});

test("a stable relay port resets the backoff", async () => {
  const ports = [];
  const delays = [];
  let now = 1_000_000;
  const h = createStoryAutoTrackPendingHarness({ sessionMode: "kernel", store: { prefAutoTrackEnabled: false },
    connectPort: relayPortRecorder(ports),
    mutateDom(dom) {
      dom.window.Date.now = () => now;
      const original = dom.window.setTimeout.bind(dom.window);
      dom.window.setTimeout = (callback, ms, ...args) => {
        if (ms >= 1_000 && ms <= 30_000 && ms !== 20_000) { delays.push(ms); return original(callback, 0, ...args); }
        return original(callback, ms, ...args);
      };
    },
  });
  delays.length = 0;
  ports.at(-1).disconnected();
  await delay(5);
  ports.at(-1).disconnected();
  await delay(5);
  assert.deepEqual(delays, [1_000, 2_000]);
  now += 6_000;
  ports.at(-1).disconnected();
  assert.equal(delays.at(-1), 1_000, "a successful reconnect starts over at the base delay");
  h.dom.window.dispatchEvent(new h.dom.window.Event("pagehide"));
  h.dom.window.close();
});

test("page scripts avoid bars, AO3 red and ASCII ellipses", () => {
  const files = ["collector.js", "library-overlay.js", "trace-finish-qualify.js", "ao3-saved-filters.js"];
  for (const file of files) {
    const src = fs.readFileSync(path.join(__dirname, "..", "Shared (Extension)", "Resources", file), "utf8");
    assert.doesNotMatch(src, /#8A6420|#DCB976/i, `${file}: the retired brass`);
    assert.doesNotMatch(src, /border-left:\s*(?:[2-9]|\d{2,})px/i, `${file}: coloured bars`);
    assert.doesNotMatch(src, /text-transform:\s*uppercase/i, `${file}: uppercase labels`);
    assert.doesNotMatch(src, /(?:textContent\s*=|return)\s*[^;\n]*\.\.\.["']/, `${file}: ASCII ellipsis in copy`);
    assert.doesNotMatch(src, /#900\b|#990000|#700\b/i, `${file}: AO3-red fills`);
    assert.doesNotMatch(src, /Georgia|Geist|Manrope/, `${file}: off-system faces`);
    assert.doesNotMatch(src, /Get Trace Unlimited|Private context"/, `${file}: retired lexicon`);
    for (const [, size] of src.matchAll(/font:\s*\d{3}\s+([\d.]+)px/g)) {
      assert.ok(Number(size) >= 12, `${file}: ${size}px text is below the 12 px page floor`);
    }
  }
  const collector = fs.readFileSync(path.join(__dirname, "..", "Shared (Extension)", "Resources", "collector.js"), "utf8");
  assert.match(collector, /authored: "#9C6212"/);
  assert.match(collector, /authored: "#DDA74E"/);
  assert.match(collector, /"record-well": "#F1F4F7"/);
  assert.match(collector, /"record-well": "#0D0F12"/);
});

test("finish band shows status choices as words", () => {
  const dom = new JSDOM("<!doctype html><html><body><div id='end'></div></body></html>", { runScripts: "outside-only" });
  dom.window.eval(fs.readFileSync(path.join(__dirname, "..", "Shared (Extension)", "Resources", "trace-finish-qualify.js"), "utf8"));
  const band = dom.window.TraceFinishQualify.mount({
    anchorEl: dom.window.document.getElementById("end"), placement: "inline", story: { src: "AO3" },
    onQualify() { return false; },
  }).node;
  const choices = Array.from(band.querySelectorAll("[data-trace-work-choice]"));
  assert.equal(choices.length, 4);
  for (const choice of choices) {
    assert.equal(choice.children.length, 0, "no dot or glyph inside a work-status choice");
    assert.match(choice.getAttribute("style") || "", /border-radius:\s*12px/);
    assert.match(choice.getAttribute("style") || "", /min-height:\s*44px/);
  }
  assert.notEqual(band.getAttribute("role"), "alert");
  assert.match(band.getAttribute("style") || "", /--trace-page-surface:\s*#FFFFFF/i);
  assert.doesNotMatch(band.getAttribute("style") || "", /rgb\(255,\s*253,\s*248\)|Geist|Manrope/);
});

test("Connect runs connect and then saves the story", async () => {
  let state = "signed_out";
  const harness = createStoryAutoTrackPendingHarness({
    sessionMode: "kernel",
    store: { prefAutoTrackEnabled: false },
    projectionResponse: () => ({
      ok: true,
      snapshot: { state, reason: "none", canExecuteAuthenticated: state === "connected" },
      projection: { entries: {}, workPreferences: {}, syncVersion: null },
    }),
    onSendMessage(msg, cb) {
      if (msg.type !== "TRACE_ARCHIVE_CONNECT") return false;
      state = "connected";
      setTimeout(() => cb({
        ok: true,
        snapshot: { state, reason: "none", canExecuteAuthenticated: true },
        action: { kind: "completed", state: "connected" },
      }), 5);
      return true;
    },
  });
  const document = harness.dom.window.document;
  await delay(30);
  const handle = document.querySelector("[data-trace-story-handle]");
  assert.match(handle.textContent || "", /Connect/);
  handle.click();
  await delay(20);
  const connect = document.querySelector("[data-trace-story-connect]");
  assert.ok(connect, "the story sheet offers Connect, not only a Trace link");
  assert.equal(connect.tagName, "BUTTON");
  assert.equal(connect.textContent, "Connect");
  connect.click();
  assert.deepEqual(
    plainJson(harness.sent.filter((msg) => msg.type === "TRACE_ARCHIVE_CONNECT")),
    [{ type: "TRACE_ARCHIVE_CONNECT" }],
  );
  await delay(60);
  assert.match(handle.textContent || "", /Add to Trace/i);
  handle.click();
  assert.equal(harness.sent.at(-1).type, "TRACE_QUICK_ADD");
});

test("Connect says where to sign in after opening Trace", async () => {
  const harness = createStoryAutoTrackPendingHarness({
    sessionMode: "kernel",
    store: { prefAutoTrackEnabled: false },
    projectionResponse: () => ({
      ok: true,
      snapshot: { state: "signed_out", reason: "none", canExecuteAuthenticated: false },
      projection: { entries: {}, workPreferences: {}, syncVersion: null },
    }),
    onSendMessage(msg, cb) {
      if (msg.type !== "TRACE_ARCHIVE_CONNECT") return false;
      setTimeout(() => cb({
        ok: true,
        snapshot: { state: "signed_out", reason: "provider_unavailable", canExecuteAuthenticated: false },
        action: { kind: "unavailable" },
        traceOpened: true,
      }), 5);
      return true;
    },
  });
  const document = harness.dom.window.document;
  await delay(30);
  document.querySelector("[data-trace-story-handle]").click();
  await delay(20);
  document.querySelector("[data-trace-story-connect]").click();
  await delay(60);
  const sheet = document.querySelector("[data-trace-story-sheet]");
  assert.match(sheet.textContent || "", /Sign in to Trace in the tab that opened/);
});

test("AO3 History rows carry the last-visited date and visit count", () => {
  const dom = domFromFixture(
    "ao3_history.html",
    "https://archiveofourown.org/users/Northanger_Reader/readings",
  );
  const { collect } = createCollectorBindings(dom);
  const res = plainJson(collect());
  assert.equal(res.source, "ao3");
  assert.deepEqual(res.items.map((i) => i.u), [
    "https://archiveofourown.org/works/99000005",
    "https://archiveofourown.org/works/99000001",
    "https://archiveofourown.org/works/99000009",
    "https://archiveofourown.org/works/99000006",
    "https://archiveofourown.org/works/99000007",
    "https://archiveofourown.org/works/99000003",
    "https://archiveofourown.org/works/99000008",
    "https://archiveofourown.org/works/99000010",
    "https://archiveofourown.org/works/99000002",
    "https://archiveofourown.org/works/99000004",
  ]);
  const [ledger, letter, fog, rain] = ["99000001", "99000002", "99000003", "99000004"]
    .map((id) => res.items.find((i) => i.u.endsWith(id)));
  assert.equal(ledger.ctx, "listing");
  assert.equal(ledger.t, "The Lamplighter's Ledger");
  assert.equal(ledger.lv, "2026-10-08");
  assert.equal(ledger.vc, 3);
  assert.equal(ledger.s, "complete");
  assert.equal(letter.lv, "2024-02-29");
  assert.equal(letter.vc, 1);
  assert.equal("lv" in fog, false);
  assert.equal("vc" in fog, false);
  assert.equal(rain.lv, "2019-03-17");
  assert.equal(rain.vc, 1204);
});

test("AO3 Marked for Later and other listings carry no visit fields", () => {
  const later = domFromFixture(
    "ao3_history.html",
    "https://archiveofourown.org/users/Northanger_Reader/readings?show=to-read",
  );
  const laterItems = plainJson(createCollectorBindings(later).collect().items);
  assert.equal(laterItems.length, 10);
  assert.ok(laterItems.every((i) => !("lv" in i) && !("vc" in i)));

  const listing = domFromFixture(
    "ao3_history.html",
    "https://archiveofourown.org/tags/Sherlock%20Holmes/works",
  );
  const listingItems = plainJson(createCollectorBindings(listing).collect().items);
  assert.equal(listingItems.length, 10);
  assert.ok(listingItems.every((i) => !("lv" in i) && !("vc" in i)));

  const bookmarks = domFromFixture(
    "ao3_bookmarks.html",
    "https://archiveofourown.org/users/Northanger_Reader/bookmarks",
  );
  const bookmarkItems = plainJson(createCollectorBindings(bookmarks).collect().items);
  assert.ok(bookmarkItems.length > 0);
  assert.ok(bookmarkItems.every((i) => !("lv" in i) && !("vc" in i)));
});

test("AO3 History dates normalise and reject impossible ones", () => {
  const dom = domFromFixture("ao3_history.html", "https://archiveofourown.org/users/Northanger_Reader/readings");
  const { parseAO3HistoryDate } = createCollectorBindings(dom);
  assert.equal(parseAO3HistoryDate("08 Oct 2026"), "2026-10-08");
  assert.equal(parseAO3HistoryDate("8 Oct 2026"), "2026-10-08");
  assert.equal(parseAO3HistoryDate(" 01 Sept 2025 "), "2025-09-01");
  assert.equal(parseAO3HistoryDate("29 Feb 2024"), "2024-02-29");
  assert.equal(parseAO3HistoryDate("29 Feb 2025"), null);
  assert.equal(parseAO3HistoryDate("31 Apr 2025"), null);
  assert.equal(parseAO3HistoryDate("08 Foo 2026"), null);
  assert.equal(parseAO3HistoryDate("08 Oct 1999"), null);
  assert.equal(parseAO3HistoryDate(""), null);
  assert.equal(parseAO3HistoryDate(null), null);
});

test("page answers the Import request over its own channel", async () => {
  const ports = [];
  const h = createStoryAutoTrackPendingHarness({ sessionMode: "kernel", store: { prefAutoTrackEnabled: false },
    connectPort: relayPortRecorder(ports) });
  assert.equal(ports.length, 1);
  ports[0].receive({ kind: "request", id: 1, command: { type: "TRACE_COLLECT" } });
  const reply = ports[0].sent.at(-1);
  assert.equal(reply.kind, "response");
  assert.equal(reply.id, 1);
  assert.equal(reply.response.ok, true);
  assert.equal(reply.response.payload.s, "ffn");
  assert.equal(reply.response.payload.items.length, 1);
  assert.equal(reply.response.payload.items[0].u, "https://www.fanfiction.net/s/99200022/");
  ports[0].receive({ kind: "request", id: 2, command: { type: "TRACE_AUTO_TRACK" } });
  assert.equal(ports[0].sent.at(-1), reply);
  h.dom.window.dispatchEvent(new h.dom.window.Event("pagehide"));
  h.dom.window.close();
});

function accountSwitchHarness(options = {}) {
  const account = { binding: "1.first", entries: {} };
  const reply = (extra) => ({ ok: true, binding: account.binding,
    snapshot: { state: "connected", reason: "none", canExecuteAuthenticated: true }, ...extra });
  const h = createStoryAutoTrackPendingHarness({
    sessionMode: "kernel",
    pendingFirstStoryResponse: { ok: true, url: "" },
    projectionResponse: () => reply({ projection: { entries: account.entries, workPreferences: {},
      syncVersion: "2026-10-09T12:00:00.000Z" } }),
    workStateResponse: reply({ state: null }),
    ...options,
  });
  return { h, account };
}

test("a waking-background refusal isn't re-sent to a new account", async () => {
  const { h, account } = accountSwitchHarness({ autoTrackLastErrors: [NO_RECEIVER], holdAutoTrack: true });
  await delay(50);
  assert.equal(autoTrackSends(h), 1);
  account.binding = "2.second";
  h.dispatchStorageChange("traceAccountProjectionRevisionV1", 2);
  await delay(1_200);
  assert.equal(autoTrackSends(h), 1, "the first account's pending save is not carried to the second");
  h.dom.window.close();

  const same = accountSwitchHarness({ autoTrackLastErrors: [NO_RECEIVER], holdAutoTrack: true });
  await delay(50);
  same.h.dispatchStorageChange("traceAccountProjectionRevisionV1", 2);
  await delay(1_200);
  assert.equal(autoTrackSends(same.h), 2);
  same.h.dom.window.close();
});

function owedSaveHarness({ binding = null, tab = null, storyTextLater = false, stateReplyMs = 0 } = {}) {
  const world = tab || { binding, savedFor: null, marker: null };
  const held = [];
  const neverLeaves = [];
  let holding = false;
  let storyText = null;
  const entryId = "00000000-0000-4000-8000-0000000a0002";
  const snapshot = () => world.binding === null
    ? { state: "signed_out", reason: "provider_unavailable", canExecuteAuthenticated: false }
    : { state: "connected", reason: "none", canExecuteAuthenticated: true };
  const reply = (extra) => ({ ok: true, binding: world.binding, snapshot: snapshot(), ...extra });
  const projection = () => reply({ projection: { entries: {}, workPreferences: {},
    syncVersion: "2026-10-09T12:00:00.000Z" } });
  const savedState = () => ({ workKey: "ffn:99200022", status: "saved", entryId,
    entry: { entryId, status: "PLANNING", readerStatus: "PLANNING", canonicalReaderStatus: "SAVED",
      chapters: { current: 1, total: 12 } },
    syncVersion: "2026-10-09T12:00:00.000Z" });
  const workState = () => reply({
    state: world.binding !== null && world.savedFor === world.binding ? savedState() : null,
  });
  const h = createStoryAutoTrackPendingHarness({
    sessionMode: "kernel",
    holdAutoTrack: true,
    autoTrackLastErrors: neverLeaves,
    pendingFirstStoryResponse: { ok: true, url: "" },
    mutateDom(dom) {
      if (world.marker !== null) dom.window.sessionStorage.setItem(AUTO_TRACK_MARKER, world.marker);
      if (storyTextLater) {
        const node = dom.window.document.querySelector("#storytext, #storytextp, #storycontent");
        storyText = { node, parent: node.parentNode, next: node.nextSibling };
        node.remove();
      }
    },
    onSendMessage(message, respond) {
      if (message.type === "TRACE_WORK_STATE_GET") {
        if (holding) held.push(() => respond(workState()));
        else if (typeof respond !== "function") return true;
        else if (stateReplyMs > 0) setTimeout(() => respond(workState()), stateReplyMs);
        else respond(workState());
        return true;
      }
      if (message.type === "TRACE_ACCOUNT_PROJECTION_GET") {
        if (holding) held.push(() => respond(projection()));
        else if (typeof respond === "function") respond(projection());
        return true;
      }
      return false;
    },
  });
  return {
    h,
    sends: () => autoTrackSends(h),
    stateReads: () => h.sent.filter((message) => message.type === "TRACE_WORK_STATE_GET").length,
    answerAs(next) { world.binding = next; },
    announce() { h.dispatchStorageChange("traceAccountProjectionRevisionV1", Date.now()); },
    hold() { holding = true; },
    release() { holding = false; held.splice(0).forEach((send) => send()); },
    refuse(error = "unavailable") {
      h.autoTrackCallback({ ok: false, error, binding: world.binding, snapshot: snapshot() });
    },
    confirm() {
      world.savedFor = world.binding;
      h.autoTrackCallback(reply({ state: savedState() }));
    },
    savedWithoutAnswer() { world.savedFor = world.binding; },
    nextSaveNeverLeaves() { neverLeaves.push(NO_RECEIVER); },
    show(visible) {
      const doc = h.dom.window.document;
      Object.defineProperty(doc, "visibilityState", { value: visible ? "visible" : "hidden", configurable: true });
      Object.defineProperty(doc, "hidden", { value: !visible, configurable: true });
      doc.hasFocus = () => visible;
      doc.dispatchEvent(new h.dom.window.Event("visibilitychange"));
    },
    returnToTab() {
      this.show(false);
      this.show(true);
      h.dom.window.dispatchEvent(new h.dom.window.Event("focus"));
    },
    storyTextArrives() {
      storyText.parent.insertBefore(storyText.node, storyText.next);
      this.pageshow();
    },
    pageshow() { h.dom.window.dispatchEvent(new h.dom.window.Event("pageshow")); },
    marker() { return JSON.parse(h.dom.window.sessionStorage.getItem(AUTO_TRACK_MARKER) || "null"); },
    reload(options = {}) {
      world.marker = h.dom.window.sessionStorage.getItem(AUTO_TRACK_MARKER);
      h.dom.window.close();
      return owedSaveHarness({ tab: world, ...options });
    },
    handle: () => h.dom.window.document.querySelector("[data-trace-story-handle]").textContent || "",
    close() { h.dom.window.close(); },
  };
}
const AUTO_TRACK_MARKER = "trace:auto-track:last";

const OWED_SAVE_ORDERINGS = [
  { name: "a reply names the account before the quiet retry is due", sends: 2,
    async run(p) { p.refuse(); await delay(300); p.answerAs("1.first"); p.announce(); await delay(400); } },
  { name: "the storage change comes first and the reply late, still before the quiet retry", sends: 2,
    async run(p) {
      p.refuse(); await delay(300); p.hold(); p.answerAs("1.first"); p.announce();
      await delay(900); p.release(); await delay(300);
    } },
  { name: "the storage change comes first and the reply after the quiet retry has gone out", sends: 2,
    async run(p) {
      p.refuse(); await delay(300); p.hold(); p.answerAs("1.first"); p.announce();
      await delay(1_500); p.release(); await delay(400);
    } },
  { name: "the quiet retry goes out first and a reply names the account while it is unanswered", sends: 2,
    async run(p) { p.refuse(); await delay(1_700); p.answerAs("1.first"); p.announce(); await delay(400); } },
  { name: "the quiet retry's own answer is the first reply to name the account", sends: 2,
    async run(p) { p.refuse(); await delay(1_700); p.answerAs("1.first"); } },
  { name: "the quiet retry is refused too, and the account connects later", sends: 3,
    async run(p) {
      p.refuse(); await delay(1_700); p.refuse(); await delay(200);
      p.answerAs("1.first"); p.announce(); await delay(400);
    } },
  { name: "the account is named while the quiet retry is unanswered, and that retry is then refused", sends: 3,
    async run(p) {
      p.refuse(); await delay(1_700); p.answerAs("1.first"); p.announce(); await delay(300);
      p.refuse(); await delay(400);
    } },
  { name: "the refusal itself is the first reply to name the account", sends: 2,
    async run(p) { p.answerAs("1.first"); p.refuse(); await delay(400); } },
];

test.describe("a save refused before any account connected", { concurrency: true }, () => {
for (const ordering of OWED_SAVE_ORDERINGS) {
  test(`saved once after connecting (${ordering.name})`, async () => {
    const p = owedSaveHarness();
    await delay(50);
    assert.equal(p.sends(), 1, "the page asks once on load");
    await ordering.run(p);
    assert.equal(p.sends(), ordering.sends, "one save is outstanding for the connected account");
    p.confirm();
    await delay(1_800);
    p.announce();
    p.returnToTab();
    await delay(1_200);
    assert.equal(p.sends(), ordering.sends, "nothing more is asked once that save is confirmed");
    const handle = p.h.dom.window.document.querySelector("[data-trace-story-handle]");
    assert.match(handle.textContent || "", /Saved/, "the page shows the story as saved");
    p.close();
  });
}
});

test("a reader with no account isn't re-asked on return", async () => {
  const p = owedSaveHarness();
  await delay(50);
  p.refuse();
  await delay(1_700);
  assert.equal(p.sends(), 2, "the one quiet retry");
  p.refuse();
  for (let visit = 0; visit < 3; visit += 1) {
    await delay(400);
    p.returnToTab();
    p.announce();
    await delay(1_200);
  }
  assert.equal(p.sends(), 2, "no account has connected, so nothing more is sent");
  p.close();
});

test("a transient refusal isn't re-asked on return", async () => {
  const p = owedSaveHarness({ binding: "1.first" });
  await delay(50);
  p.refuse();
  await delay(1_700);
  p.refuse();
  await delay(300);
  p.returnToTab();
  await delay(1_200);
  assert.equal(p.sends(), 2);
  p.close();
});

test("a refusal under one account isn't re-asked for the next", async () => {
  const p = owedSaveHarness({ binding: "1.first" });
  await delay(50);
  p.refuse();
  await delay(300);
  p.answerAs("2.second");
  p.announce();
  await delay(2_500);
  assert.equal(p.sends(), 1, "neither the quiet retry nor a new request is sent for the second account");
  p.close();
});

test("a re-asked save doesn't carry to a replacing account", async () => {
  const p = owedSaveHarness();
  await delay(50);
  p.refuse();
  await delay(200);
  p.answerAs("1.first");
  p.announce();
  await delay(1_000);
  assert.equal(p.sends(), 2, "asked again for the first account");
  p.refuse();
  await delay(200);
  p.answerAs("2.second");
  p.announce();
  await delay(2_500);
  assert.equal(p.sends(), 2);
  p.close();
});

test("a save sent for a known account isn't resent for the next", async () => {
  const p = owedSaveHarness({ binding: "1.first" });
  await delay(50);
  p.refuse();
  await delay(1_700);
  assert.equal(p.sends(), 2);
  p.answerAs("2.second");
  p.refuse();
  await delay(2_500);
  assert.equal(p.sends(), 2);
  p.close();
});

test("an account that leaves doesn't pass the save on", async () => {
  const p = owedSaveHarness();
  await delay(50);
  p.refuse();
  await delay(1_700);
  assert.equal(p.sends(), 2, "the quiet retry is out, unanswered");
  p.answerAs("1.first");
  p.announce();
  await delay(300);
  p.answerAs(null);
  p.announce();
  await delay(300);
  p.answerAs("2.second");
  p.announce();
  await delay(300);
  p.refuse();
  await delay(2_500);
  assert.equal(p.sends(), 2);
  p.close();
});

test("an account connecting while hidden gets its save on return", async () => {
  const p = owedSaveHarness();
  await delay(50);
  p.refuse();
  await delay(100);
  p.show(false);
  p.answerAs("1.first");
  p.announce();
  await delay(2_500);
  assert.equal(p.sends(), 1, "nothing is sent from a hidden page");
  p.show(true);
  await delay(1_200);
  assert.equal(p.sends(), 2);
  p.close();
});

test("connect then replace while hidden leaves nothing to send", async () => {
  const p = owedSaveHarness();
  await delay(50);
  p.refuse();
  await delay(100);
  p.show(false);
  p.answerAs("1.first");
  p.announce();
  await delay(300);
  p.answerAs("2.second");
  p.announce();
  await delay(300);
  p.show(true);
  await delay(2_000);
  assert.equal(p.sends(), 1);
  p.close();
});

test("after sending, a refusal is handled normally", async () => {
  const p = owedSaveHarness();
  await delay(50);
  p.refuse();
  await delay(200);
  p.answerAs("1.first");
  p.announce();
  await delay(600);
  assert.equal(p.sends(), 2, "asked again for the account that connected");
  p.refuse();
  await delay(1_700);
  assert.equal(p.sends(), 3, "the usual single quiet retry");
  p.refuse();
  await delay(300);
  p.returnToTab();
  p.announce();
  await delay(1_500);
  assert.equal(p.sends(), 3, "and nothing after it, however often the reader returns");
  p.close();
});

test("a 503 refusal isn't resent after connecting", async () => {
  const p = owedSaveHarness();
  await delay(50);
  p.refuse("http_503");
  await delay(300);
  p.answerAs("1.first");
  p.announce();
  await delay(2_500);
  assert.equal(p.sends(), 1);
  p.close();
});

test("a later 503 drops the refused save", async () => {
  const p = owedSaveHarness();
  await delay(50);
  p.refuse();
  await delay(1_700);
  assert.equal(p.sends(), 2, "the quiet retry is out");
  p.answerAs("1.first");
  p.announce();
  await delay(300);
  p.refuse("http_503");
  await delay(2_500);
  p.returnToTab();
  await delay(1_200);
  assert.equal(p.sends(), 2, "a save that may have landed is not asked for again");
  p.close();
});

test("a refused save survives a request that never arrived", async () => {
  const p = owedSaveHarness();
  await delay(50);
  p.refuse();
  p.nextSaveNeverLeaves();
  await delay(1_700);
  assert.equal(p.sends(), 2, "the quiet retry was tried and never left the page");
  p.answerAs("1.first");
  p.announce();
  await delay(600);
  assert.equal(p.sends(), 3, "the account that connected is asked");
  p.confirm();
  await delay(3_500);
  assert.equal(p.sends(), 3, "and the earlier attempt is not repeated as well");
  p.close();
});

const INHERITED_GRACE_MS = 4_000;
const RELOAD_ORDERINGS = [
  { name: "reloaded after the refusal, and the account connects later", sends: 1,
    async run(p) {
      p.refuse(); await delay(100);
      const q = p.reload(); await delay(300);
      assert.equal(q.sends(), 0, "nothing is asked while no account is connected");
      q.answerAs("1.first"); q.announce(); await delay(INHERITED_GRACE_MS + 800);
      return q;
    } },
  { name: "reloaded while the first request is unanswered (the reload that follows allowing one website), and the account connects later",
    sends: 1,
    async run(p) {
      const q = p.reload(); await delay(300);
      assert.equal(q.sends(), 0);
      assert.doesNotMatch(q.handle(), /Adding/, "nothing is being saved while no account is connected");
      q.answerAs("1.first"); q.announce(); await delay(1_000);
      assert.equal(q.sends(), 0, "the earlier request is given time to show up as saved");
      assert.match(q.handle(), /Adding/, "the page shows the save as under way during the wait");
      await delay(INHERITED_GRACE_MS);
      return q;
    } },
  { name: "reloaded twice before the account connects", sends: 1,
    async run(p) {
      let q = p.reload(); await delay(200);
      q = q.reload(); await delay(200);
      q.answerAs("1.first"); q.announce(); await delay(INHERITED_GRACE_MS + 800);
      return q;
    } },
  { name: "reloaded while unanswered, and the account connects in time to write the first request", sends: 0,
    async run(p) {
      const q = p.reload(); await delay(300);
      q.answerAs("1.first"); q.announce(); await delay(1_500);
      q.pageshow(); await delay(300);
      q.savedWithoutAnswer();
      await delay(INHERITED_GRACE_MS);
      return q;
    } },
  { name: "the account connected before the reloaded page heard anything, after the first request was refused", sends: 1,
    async run(p) {
      p.refuse(); await delay(100);
      p.answerAs("1.first");
      const q = p.reload(); await delay(1_000);
      assert.equal(q.sends(), 0);
      await delay(INHERITED_GRACE_MS);
      return q;
    } },
  { name: "the account connected before the reloaded page heard anything, and wrote the first request", sends: 0,
    async run(p) {
      p.answerAs("1.first"); p.savedWithoutAnswer();
      const q = p.reload(); await delay(INHERITED_GRACE_MS + 800);
      return q;
    } },
  { name: "the reloaded page learns of the account before it can read the story", sends: 1,
    async run(p) {
      p.refuse(); await delay(100);
      p.answerAs("1.first");
      const q = p.reload({ storyTextLater: true }); await delay(500);
      q.storyTextArrives(); await delay(INHERITED_GRACE_MS + 800);
      return q;
    } },
  { name: "the account connects while the reloaded page is hidden", sends: 1,
    async run(p) {
      const q = p.reload(); await delay(300);
      q.show(false);
      q.answerAs("1.first"); q.announce(); await delay(INHERITED_GRACE_MS + 800);
      assert.equal(q.sends(), 0, "nothing is sent from a hidden page");
      q.show(true); await delay(INHERITED_GRACE_MS + 800);
      return q;
    } },
];

test.describe("a reloaded page finishes the first page's open save", { concurrency: true }, () => {
for (const ordering of RELOAD_ORDERINGS) {
  test(`saved once after reload (${ordering.name})`, async () => {
    const p = owedSaveHarness();
    await delay(50);
    assert.equal(p.sends(), 1, "the first page asks once on load");
    assert.equal(p.marker().open, true, "and leaves its request marked as open");
    const q = await ordering.run(p);
    assert.equal(q.sends(), ordering.sends, "what the reloaded page sends for the connected account");
    if (ordering.sends > 0) q.confirm();
    else assert.match(q.handle(), /Saved/, "the first request's save shows on the page");
    await delay(1_800);
    q.announce();
    q.returnToTab();
    q.pageshow();
    await delay(INHERITED_GRACE_MS + 1_200);
    assert.equal(q.sends(), ordering.sends, "nothing more is asked");
    assert.match(q.handle(), /Saved/, "the page shows the story as saved");
    q.close();
  });
}
});

test("a reloaded page asks nothing without an account", async () => {
  const p = owedSaveHarness();
  await delay(50);
  p.refuse();
  await delay(100);
  const q = p.reload();
  for (let visit = 0; visit < 3; visit += 1) {
    await delay(400);
    q.returnToTab();
    q.pageshow();
    q.announce();
    await delay(1_600);
  }
  assert.equal(q.sends(), 0);
  q.close();
});

test("a carried-over save isn't sent for a replacing account", async () => {
  const p = owedSaveHarness();
  await delay(50);
  const q = p.reload();
  await delay(300);
  q.answerAs("1.first");
  q.announce();
  await delay(1_000);
  q.answerAs("2.second");
  q.announce();
  await delay(INHERITED_GRACE_MS + 1_500);
  q.returnToTab();
  await delay(INHERITED_GRACE_MS + 1_500);
  assert.equal(q.sends(), 0);
  assert.doesNotMatch(q.handle(), /Adding/, "and the page does not go on showing a save under way");
  q.close();
});

test("a carried-over save drops when the first account leaves", async () => {
  const p = owedSaveHarness();
  await delay(50);
  const q = p.reload();
  await delay(300);
  q.answerAs("1.first");
  q.announce();
  await delay(1_000);
  q.answerAs(null);
  q.announce();
  await delay(500);
  q.answerAs("2.second");
  q.announce();
  await delay(INHERITED_GRACE_MS + 1_500);
  q.returnToTab();
  await delay(INHERITED_GRACE_MS + 1_500);
  assert.equal(q.sends(), 0);
  q.close();
});

test("a save sent for a known account isn't carried over on reload", async () => {
  await Promise.all([[true, false], [false, false], [true, true]].map(async ([confirmed, viaNone]) => {
    const p = owedSaveHarness();
    await delay(50);
    p.refuse();
    await delay(100);
    p.answerAs("1.first");
    p.announce();
    await delay(500);
    assert.equal(p.sends(), 2, "the save that is owed goes out, and the page knows which account it is for");
    assert.equal(p.marker().open, undefined, "so it is not marked open");
    if (confirmed) p.confirm();
    await delay(100);
    p.answerAs(viaNone ? null : "2.second");
    const q = p.reload();
    await delay(500);
    q.answerAs("2.second");
    q.announce();
    await delay(INHERITED_GRACE_MS + 1_500);
    q.returnToTab();
    await delay(INHERITED_GRACE_MS + 1_500);
    const how = `${confirmed ? "confirmed" : "unanswered"}, ${viaNone ? "through no account" : "directly"}`;
    assert.equal(q.sends(), 0, how);
    assert.doesNotMatch(q.handle(), /Adding/, how);
    q.close();
  }));
});

test("a save sent before the account was known isn't carried over", async () => {
  for (const viaNone of [false, true]) {
    const p = owedSaveHarness({ binding: "1.first" });
    await delay(50);
    assert.equal(p.marker().open, undefined, "the first answer named the account, so the request is no longer open");
    p.refuse();
    await delay(100);
    p.answerAs(viaNone ? null : "2.second");
    const q = p.reload();
    await delay(500);
    q.answerAs("2.second");
    q.announce();
    await delay(INHERITED_GRACE_MS + 1_500);
    q.returnToTab();
    await delay(INHERITED_GRACE_MS + 1_500);
    assert.equal(q.sends(), 0, viaNone ? "through no account" : "directly");
    q.close();
  }
});

test("the carried-over save check runs once", async () => {
  const p = owedSaveHarness();
  await delay(50);
  const q = p.reload({ stateReplyMs: 300 });
  await delay(300);
  q.answerAs("1.first");
  q.announce();
  for (let visit = 0; visit < 5; visit += 1) {
    await delay(200);
    q.returnToTab();
    q.pageshow();
  }
  await delay(1_500);
  const readsBefore = q.stateReads();
  assert.equal(q.sends(), 0);
  await delay(INHERITED_GRACE_MS);
  assert.equal(q.stateReads() - readsBefore, 1, "the background is asked once whether the story is saved");
  assert.equal(q.sends(), 1, "and one save is sent");
  q.confirm();
  await delay(1_800);
  assert.equal(q.sends(), 1);
  assert.match(q.handle(), /Saved/);
  q.close();
});

test("a reshown page doesn't ask twice while a request is open", async () => {
  const p = owedSaveHarness();
  await delay(50);
  p.pageshow();
  await delay(300);
  assert.equal(p.sends(), 1, "unanswered");
  p.refuse();
  await delay(300);
  p.pageshow();
  await delay(300);
  assert.equal(p.sends(), 1, "refused, before the quiet retry");
  p.answerAs("1.first");
  p.announce();
  await delay(600);
  assert.equal(p.sends(), 2, "one save once the account connects, without the wait a reloaded page needs");
  p.confirm();
  await delay(INHERITED_GRACE_MS + 2_000);
  assert.equal(p.sends(), 2);
  p.close();
});

test("a refused save isn't sent once the page moves on", async () => {
  const p = owedSaveHarness();
  await delay(50);
  p.refuse();
  await delay(100);
  p.h.dom.window.history.pushState({}, "", "/s/99200022/2/The-Adventure-of-the-Repeated-Tuesday");
  p.answerAs("1.first");
  p.announce();
  await delay(2_500);
  assert.equal(p.sends(), 1);
  p.close();
});

test("account change drops what the page showed before", async () => {
  const firstEntry = { entryId: "00000000-0000-4000-8000-0000000a0001", status: "READING",
    readerStatus: "READING", canonicalReaderStatus: "READING", chapters: { current: 1, total: 12 } };
  const { h, account } = accountSwitchHarness({
    autoTrackResponse: { ok: true, binding: "1.first", snapshot: { state: "connected" },
      state: { workKey: "ffn:99200022", status: "saved", entryId: firstEntry.entryId, entry: firstEntry,
        syncVersion: "2026-10-09T12:00:00.000Z" } },
  });
  await delay(100);
  assert.equal(autoTrackSends(h), 1);
  const handle = () => h.dom.window.document.querySelector("[data-trace-story-handle]");
  assert.match(handle().textContent || "", /Reading/, "the first reader sees their saved story");

  account.binding = "2.second";
  h.dispatchStorageChange("traceAccountProjectionRevisionV1", 2);
  await delay(50);
  assert.doesNotMatch(handle().textContent || "", /Reading/,
    "the first reader's status is not shown to the second reader");
  h.dom.window.close();
});

test("FFN save without a summary sends the author", () => {
  const save = (item) => ({ type: "TRACE_AUTO_TRACK", payload: { s: "ffn", at: "2026-10-15T00:00:00.000Z", item } });
  const mobileItem = { src: "ffn", ctx: "story", u: "https://www.fanfiction.net/s/99200022/", sm: null };

  const mobile = createCollectorBindings(domFromFixture(
    "ffn_story_mobile.html",
    "https://m.fanfiction.net/s/99200022/1/The-Adventure-of-the-Repeated-Tuesday",
  ));
  const hinted = mobile.withFfnAuthorHint(save(mobileItem));
  assert.equal(hinted.ffnAuthorId, "99300002");
  assert.deepEqual(plainJson(hinted.payload), plainJson(save(mobileItem).payload));
  assert.equal("ffnAuthorId" in hinted.payload.item, false);

  const desktop = createCollectorBindings(domFromFixture(
    "ffn_story.html",
    "https://www.fanfiction.net/s/99200022/1/The-Adventure-of-the-Repeated-Tuesday",
  ));
  assert.equal(desktop.withFfnAuthorHint(save(mobileItem)).ffnAuthorId, "99300002");
  assert.equal(desktop.withFfnAuthorHint(save({ ...mobileItem, sm: "A summary." })).ffnAuthorId, undefined);
  assert.equal(desktop.withFfnAuthorHint(save({ ...mobileItem, ctx: "listing" })).ffnAuthorId, undefined);
  assert.equal(desktop.withFfnAuthorHint({ type: "TRACE_METADATA_BROADCAST", payload: save(mobileItem).payload }).ffnAuthorId, undefined);
});

test("one AO3 row reads the same as a full-page collect", () => {
  const pages = [
    ["ao3_listing.html", "https://archiveofourown.org/tags/Pride%20and%20Prejudice%20-%20Jane%20Austen/works"],
    ["ao3_history.html", "https://archiveofourown.org/users/Northanger_Reader/readings"],
    ["ao3_bookmarks.html", "https://archiveofourown.org/users/someone/bookmarks"],
  ];
  let withSeries = 0;
  let withVisit = 0;
  for (const [fixture, url] of pages) {
    const dom = domFromFixture(fixture, url);
    const { collect, readAO3ListingRow } = createCollectorBindings(dom);
    assert.equal(typeof readAO3ListingRow, "function");
    const items = plainJson(collect().items);
    assert.ok(items.length > 1, `${fixture} has several rows`);
    for (const item of items) {
      const id = item.u.match(/\/works\/(\d+)/)[1];
      const link = dom.window.document.querySelector(`h4.heading a[href$="/works/${id}"]`);
      const row = link.closest('li.bookmark.blurb, li.work.blurb, li.work[id^="work_"], .work.blurb');
      const single = plainJson(readAO3ListingRow(row, id));
      assert.deepEqual(single, item, `${fixture} row ${id}`);
      if (single.ser) withSeries += 1;
      if (single.lv || single.vc) withVisit += 1;
    }
  }
  assert.ok(withSeries > 0, "a row with a series keeps it");
  assert.ok(withVisit > 0, "a History row keeps its visit data");
});

test("one AO3 row read refuses a row for another story", () => {
  const dom = domFromFixture(
    "ao3_history.html",
    "https://archiveofourown.org/users/Northanger_Reader/readings",
  );
  const { readAO3ListingRow } = createCollectorBindings(dom);
  const row = dom.window.document.querySelector('li.work.blurb[id="work_99000001"]');
  assert.ok(row);
  assert.equal(readAO3ListingRow(row, "99000002"), null);
  assert.equal(readAO3ListingRow(null, "99000001"), null);
});

test("one AO3 bookmark row read refuses a story linked from its summary", () => {
  const html = `<!doctype html><html><body><ol class="bookmark index group">
    <li id="bookmark_5001" class="bookmark blurb group work-11110001 user-1" role="article">
      <div class="header module"><h4 class="heading"><a href="/works/11110001">Bookmarked Story</a> by <a rel="author" href="/users/a/pseuds/a">a</a></h4></div>
      <blockquote class="userstuff summary"><p>Sequel to <a href="/works/22220002">Earlier Story</a>.</p></blockquote>
    </li>
    <li id="bookmark_5002" class="bookmark blurb group user-1" role="article">
      <div class="header module"><h4 class="heading"><a href="/works/33330003">Untagged Row</a> by <a rel="author" href="/users/b/pseuds/b">b</a></h4></div>
      <blockquote class="userstuff summary"><p>See also <a href="/works/44440004">Another Story</a>.</p></blockquote>
    </li>
  </ol></body></html>`;
  const dom = new JSDOM(html, {
    url: "https://archiveofourown.org/users/someone/bookmarks",
    contentType: "text/html",
    runScripts: "outside-only",
  });
  const { readAO3ListingRow } = createCollectorBindings(dom);
  const doc = dom.window.document;
  const classRow = doc.querySelector('a[href="/works/22220002"]').closest("li.bookmark.blurb");
  assert.equal(readAO3ListingRow(classRow, "22220002"), null);
  const own = plainJson(readAO3ListingRow(classRow, "11110001"));
  assert.match(own.u, /\/works\/11110001$/);
  assert.equal(own.t, "Bookmarked Story");

  const headingRow = doc.querySelector('a[href="/works/44440004"]').closest("li.bookmark.blurb");
  assert.equal(readAO3ListingRow(headingRow, "44440004"), null);
  assert.match(plainJson(readAO3ListingRow(headingRow, "33330003")).u, /\/works\/33330003$/);
});

test("one FanFiction.net row read matches the whole-page read", () => {
  const pages = [
    ["ffn_listing.html", "https://www.fanfiction.net/book/Pride-and-Prejudice/"],
    ["ffn_listing_mobile.html", "https://m.fanfiction.net/book/Sherlock-Holmes/"],
    ["ffn-author/desktop_author_stories.html", "https://www.fanfiction.net/u/9900000042/Example-Author"],
    ["ffn-author/mobile_author_stories.html", "https://m.fanfiction.net/u/9900000042/Example-Author"],
  ];
  let single = 0;
  for (const [fixture, url] of pages) {
    const dom = domFromFixture(fixture, url);
    const { collect, readFFNListingRow } = createCollectorBindings(dom);
    const items = plainJson(collect().items);
    assert.ok(items.length > 1, `${fixture} has several rows`);
    for (const item of items) {
      const id = item.u.match(/\/s\/(\d+)/)[1];
      const row = dom.window.document
        .querySelector(`a[href*="/s/${id}/"]`)
        .closest(".z-list, div.bs.brb");
      // The one difference: an Add says that a row without "Chapters:" has one.
      if (!/chapters:/i.test(row.textContent)) {
        assert.equal(item.cht, null, `${fixture} row ${id}`);
        item.cht = 1;
        single += 1;
      }
      assert.deepEqual(plainJson(readFFNListingRow(row, id)), item, `${fixture} row ${id}`);
      assert.equal(readFFNListingRow(row, "1"), null, "refuses a row for another story");
    }
    assert.equal(readFFNListingRow(null, "99200049"), null);
  }
  assert.ok(single > 0, "some row has a single chapter");
});

test("a FanFiction.net row leaves out Trace's badge and reading time", () => {
  for (const [fixture, url, id, line] of [
    ["ffn_listing.html", "https://www.fanfiction.net/book/Pride-and-Prejudice/", "99200049", ".xgray"],
    ["ffn_listing_mobile.html", "https://m.fanfiction.net/book/Sherlock-Holmes/", "99200022", "div.gray"],
  ]) {
    const dom = domFromFixture(fixture, url);
    const { readFFNListingRow } = createCollectorBindings(dom);
    const row = dom.window.document
      .querySelector(`a[href*="/s/${id}/"]`)
      .closest(".z-list, div.bs.brb");
    const untouched = plainJson(readFFNListingRow(row, id));
    const facts = row.querySelector(line);
    facts.insertAdjacentHTML("beforeend", "<span data-trace-pace-estimate> - \u2248 9 h at your pace</span>");
    facts.insertAdjacentHTML(
      "afterend",
      "<span data-trace-library-overlay-wrap><span>In Library</span><button>Hide</button></span>",
    );
    assert.deepEqual(plainJson(readFFNListingRow(row, id)), untouched, fixture);
    assert.ok(row.querySelector("[data-trace-pace-estimate]"), "the page itself is left alone");
  }
});

test("a FanFiction.net row with a Complete Stranger in it isn't complete", () => {
  for (const [ending, complete] of [["Complete Stranger", null], ["Complete Stranger - Complete", "complete"]]) {
    const dom = new JSDOM(`<!doctype html><html><body><div class="z-list">
      <a class="stitle" href="/s/99754321/1/Story">Story</a> by <a href="/u/99800001/tester">tester</a>
      <div class="z-indent">A summary.<div class="z-padtop2 xgray">Rated: T - English - Mystery - Words: 900 - Published: 9/13/2020 - ${ending}</div></div>
    </div></body></html>`, {
      url: "https://www.fanfiction.net/book/Example/",
      contentType: "text/html",
      runScripts: "outside-only",
    });
    const { readFFNListingRow } = createCollectorBindings(dom);
    const item = readFFNListingRow(dom.window.document.querySelector(".z-list"), "99754321");
    assert.equal(item.cmp, complete, ending);
  }
});

test("a FanFiction.net row's own fandoms win over the page's", () => {
  const rowFor = (id, line) => `
    <div class="z-list zhover zpointer">
      <a class="stitle" href="/s/${id}/1/Story">Story ${id}</a> by <a href="/u/99800001/tester">tester</a>
      <div class="z-indent">A summary.<div class="z-padtop2 xgray">${line}</div></div>
    </div>`;
  const facts = "Rated: T - English - Romance - Chapters: 3 - Words: 9,000 - Published: 9/13/2020 - Emma W. - Complete";
  const dom = new JSDOM(`<!doctype html><html><head><title>Search | FanFiction</title></head><body>
    ${rowFor("99754301", `Pride and Prejudice - ${facts}`)}
    ${rowFor("99754302", `Crossover - Emma &amp; Persuasion - ${facts}`)}
    ${rowFor("99754303", `Crossover - Emma &amp; Pride &amp; Prejudice - ${facts}`)}
  </body></html>`, {
    url: "https://www.fanfiction.net/search/?keywords=story&type=story",
    contentType: "text/html",
    runScripts: "outside-only",
  });
  const { collectFFNListings } = createCollectorBindings(dom);
  const items = plainJson(collectFFNListings());
  assert.deepEqual(items.map(({ fms }) => fms), [["Pride and Prejudice"], ["Emma", "Persuasion"], []]);
  for (const item of items) {
    assert.equal(item.r, "T");
    assert.equal(item.l, "English");
    assert.equal(item.gen, "Romance");
    assert.equal(item.w, 9000);
    assert.equal(item.cht, 3);
    assert.equal(item.cmp, "complete");
    assert.deepEqual(item.chars, ["Emma W."]);
  }
});

// Story sheet rows P7 (chapter jump), P10 (a chapter that wasn't saved
// keeps the story's status) and P20 (Hide in lists, then Undo).
function storySheetRowsHarness(options = {}) {
  const dom = new JSDOM(
    options.html ||
      "<!doctype html><html><body><h2 class='title heading'>Sheet Rows Work</h2><h3 class='byline heading'><a rel='author' href='/users/demo/pseuds/demo'>demo</a></h3><dl class='work meta group'><dt class='chapters'>Chapters:</dt><dd class='chapters'>14/14</dd></dl><div id='chapter_index'><select id='selected_id' name='selected_id'>" +
        Array.from({ length: 14 }, (_, i) => `<option value="${i === 0 ? "998100001" : 998100100 + i + 1}"${i === 0 ? " selected" : ""}>${i + 1}. Chapter ${i + 1}</option>`).join("") +
        "</select></div><div id='chapters'><div class='chapter' id='chapter-1'><p>Test chapter.</p></div></div></body></html>",
    {
      url: options.url || "https://archiveofourown.org/works/99877891/chapters/998100001",
      contentType: "text/html",
      runScripts: "outside-only",
    },
  );
  const sent = [];
  const listeners = [];
  let cache = {
    entries: options.entries || {},
    workPreferences: options.workPreferences || {},
  };
  const chrome = {
    runtime: {
      onMessage: { addListener() {} },
      sendMessage(message, callback) {
        sent.push(message);
        if (typeof callback === "function") callback(options.reply?.(message) || { ok: true });
        // Like the background: a hidden preference lands in the Library
        // cache, and the page hears about it.
        if (message && message.type === "TRACE_SET_HIDDEN_WORK") {
          const oldValue = cache;
          cache = Object.assign({}, cache, {
            workPreferences: Object.assign({}, cache.workPreferences, {
              [message.payload.key]: { browsePreference: { hidden: message.payload.hidden } },
            }),
          });
          for (const listener of listeners) listener({ libraryOverlayCache: { oldValue, newValue: cache } }, "local");
        }
      },
      lastError: null,
    },
    storage: {
      local: {
        get(_keys, callback) {
          callback({
            authToken: "test-token",
            prefAutoTrackEnabled: false,
            libraryOverlayCache: cache,
          });
        },
        set(_value, callback) {
          if (typeof callback === "function") callback();
        },
      },
      onChanged: { addListener(listener) { listeners.push(listener); } },
    },
  };
  installCollectorChrome(dom, chrome);
  dom.window.eval(collectorTestSource(fs.readFileSync(path.join(__dirname, "..", "Shared (Extension)", "Resources", "collector.js"), "utf8")));
  dom.window.document.dispatchEvent(new dom.window.Event("DOMContentLoaded", { bubbles: true }));
  return {
    dom,
    sent,
    hooks: dom.window.__traceTestHooks,
    handle: () => dom.window.document.querySelector("[data-trace-story-handle]"),
    sheet: () => dom.window.document.querySelector("[data-trace-story-sheet]"),
  };
}

test("P7: the story sheet offers the reader's place or the first unread chapter", () => {
  const { dom, hooks } = storySheetRowsHarness();
  const jump = (entry, page, posted) => plainJson(hooks.storySheetChapterJump(entry, page, posted));
  const reading = { status: "READING", readerStatus: "READING", chapters: { current: 6, total: 14 } };
  assert.deepEqual(jump(reading, 1, 14), { kind: "continue", chapter: 6 });
  assert.equal(jump(reading, 6, 14), null, "already on the saved chapter");
  assert.equal(jump(reading, 9, 14), null, "a later page needs no jump back");
  assert.equal(jump(reading, null, 14), null, "no chapter on the page");
  assert.equal(jump(reading, 1, 4), null, "the saved chapter isn't on this page's menu");

  const behind = { status: "CAUGHT_UP", readerStatus: "CAUGHT_UP", chapters: { current: 12, total: 14 }, catchupState: "BEHIND", newChapterCount: 2 };
  assert.deepEqual(jump(behind, 1, 14), { kind: "read", chapter: 13 });
  assert.deepEqual(jump(behind, 12, 14), { kind: "read", chapter: 13 });
  assert.equal(jump(behind, 13, 14), null);
  assert.equal(hooks.storySheetChapterJumpLabel({ kind: "read", chapter: 13 }), "Read chapter 13");
  assert.equal(hooks.storySheetChapterJumpLabel({ kind: "continue", chapter: 6 }), "Continue at chapter 6");

  const finished = { status: "FINISHED", readerStatus: "FINISHED", chapters: { current: 12, total: 12 } };
  assert.equal(jump(finished, 1, 12), null, "a finished story isn't continued");
  assert.deepEqual(jump(Object.assign({}, finished, { catchupState: "BEHIND", newChapterCount: 1 }), 1, 13), { kind: "read", chapter: 13 });
  assert.equal(jump({ chapters: { current: 6, total: 14 } }, 1, 14), null, "not in the Library");
  assert.equal(jump({ status: "PLANNING", readerStatus: "PLANNING", chapters: { current: 0, total: 14 } }, 1, 14), null);
  const savedWithPlace = { status: "SAVED", readerStatus: "SAVED", chapters: { current: 3, total: 14 }, catchupState: "BEHIND", newChapterCount: 11 };
  assert.deepEqual(jump(savedWithPlace, 1, 14), { kind: "continue", chapter: 3 }, "a saved story has no unread chapters to skip to");

  assert.equal(hooks.storySheetChapterUrl(1), "https://archiveofourown.org/works/99877891/chapters/998100001");
  assert.equal(hooks.storySheetChapterUrl(6), "https://archiveofourown.org/works/99877891/chapters/998100106");
  assert.equal(hooks.storySheetChapterUrl(15), null, "no such chapter in the menu");
  dom.window.close();

  const ffn = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://m.fanfiction.net/s/99200022/1/The-Adventure-of-the-Repeated-Tuesday",
    contentType: "text/html",
    runScripts: "outside-only",
  });
  installCollectorChrome(ffn, createChromeMockForHooks());
  ffn.window.eval(collectorTestSource(fs.readFileSync(path.join(__dirname, "..", "Shared (Extension)", "Resources", "collector.js"), "utf8")));
  assert.equal(
    ffn.window.__traceTestHooks.storySheetChapterUrl(7),
    "https://m.fanfiction.net/s/99200022/7/The-Adventure-of-the-Repeated-Tuesday",
  );
  ffn.window.close();
});

test("P7: the sheet links to the saved chapter and says Mark read for the catch-up", async () => {
  const continueHarness = storySheetRowsHarness({
    entries: {
      "ao3:99877891": { entryId: "entry-p7", status: "READING", readerStatus: "READING", chapters: { current: 6, total: 14 } },
    },
  });
  continueHarness.handle().click();
  await delay(20);
  const link = continueHarness.sheet().querySelector("a[data-trace-chapter-jump]");
  assert.ok(link, "a Continue link on the sheet");
  assert.equal(link.getAttribute("data-trace-chapter-jump"), "continue");
  assert.equal(link.textContent, "Continue at chapter 6");
  assert.equal(link.href, "https://archiveofourown.org/works/99877891/chapters/998100106");
  assert.ok(continueHarness.sheet().querySelector("[data-trace-story-position]").contains(link));
  continueHarness.dom.window.close();

  const behindHarness = storySheetRowsHarness({
    entries: {
      "ao3:99877891": {
        entryId: "entry-p7-behind", status: "CAUGHT_UP", readerStatus: "CAUGHT_UP",
        chapters: { current: 12, total: 14 }, catchupState: "BEHIND", newChapterCount: 2,
      },
    },
  });
  behindHarness.handle().click();
  await delay(20);
  const sheet = behindHarness.sheet();
  const read = sheet.querySelector("a[data-trace-chapter-jump='read']");
  assert.ok(read);
  assert.equal(read.textContent, "Read chapter 13");
  assert.equal(read.href, "https://archiveofourown.org/works/99877891/chapters/998100113");
  const markRead = sheet.querySelector("[data-trace-catchup-action] button");
  assert.equal(markRead.textContent, "Mark read to 14");
  assert.equal(markRead.getAttribute("aria-label"), "Mark read to 14. Set progress to chapter 14.");
  assert.doesNotMatch(sheet.textContent || "", /Catch up to/);
  behindHarness.dom.window.close();
});

test("Mark read on the story page finishes a complete story and catches up on one still going", async () => {
  const page = (posted) => `<!doctype html><html><body><h2 class='title heading'>Mark Read Work</h2><h3 class='byline heading'><a rel='author' href='/users/demo/pseuds/demo'>demo</a></h3><dl class='work meta group'><dt class='chapters'>Chapters:</dt><dd class='chapters'>${posted}</dd></dl><div id='chapters'><div class='chapter' id='chapter-1'><p>Test chapter.</p></div></div></body></html>`;
  for (const [name, posted, workStatus, workStatusProvenance, status] of [
    ["Trace knows it's complete", "14/14", "complete", "source", "FINISHED"],
    ["the page says so before Trace does", "14/14", "wip", "source", "FINISHED"],
    ["the reader said it isn't complete", "14/14", "wip", "override", "CAUGHT_UP"],
    ["still going", "14/20", "wip", "source", "CAUGHT_UP"],
    ["the page has a chapter past the one marked", "15/15", "complete", "source", "CAUGHT_UP"],
  ]) {
    const h = storySheetRowsHarness({
      html: page(posted),
      entries: {
        "ao3:99877891": {
          entryId: "entry-mark-read", status: "READING", readerStatus: "READING",
          chapters: { current: 6, total: 14 }, catchupState: "BEHIND", newChapterCount: 8, workStatus, workStatusProvenance,
        },
      },
    });
    h.handle().click();
    await delay(20);
    h.sheet().querySelector("[data-trace-catchup-action] button").click();
    const sent = plainJson(h.sent.filter((message) => message.type === "TRACE_PATCH_LIBRARY_ENTRY").at(-1));
    assert.deepEqual(sent.payload.patch, { status, progress: { unit: "CHAPTER", value: 14, total: 14 } }, name);
    await delay(20);
    assert.equal(h.sheet().querySelector("[data-trace-status-choice][aria-checked='true']").getAttribute("data-trace-status-choice"), status, name);
    assert.equal(h.sheet().querySelector("[data-trace-catchup-action]"), null, name);
    h.dom.window.close();
  }
});

test("P10: a failed chapter save keeps a Library story's status", () => {
  const { dom, hooks } = storySheetRowsHarness();
  const inLibrary = { status: "READING", readerStatus: "READING", entryId: "e", chapters: { current: 9, total: 20 } };
  for (const error of ["network_error", "unavailable", "http_503", "reconnect_required"]) {
    const entry = Object.assign({}, inLibrary, { __traceAutoTrackError: error });
    assert.equal(hooks.storyChapterSaveFailed(entry), true, error);
    const presentation = hooks.storyHandlePresentation({ hasAuth: true, entry });
    assert.equal(presentation.kind, "status", error);
    assert.equal(presentation.label, "Reading", error);
    assert.equal(presentation.progress, "9/20", error);
    assert.equal(presentation.chapterNotSaved, true, error);
    assert.notEqual(hooks.handleDisplay({ hasAuth: true, entry }), "Not saved", error);
  }
  assert.equal(hooks.storyChapterNotSavedText(inLibrary, 10), "Chapter 10 not saved yet");
  assert.equal(hooks.storyChapterNotSavedText(inLibrary, 4), "This visit isn’t saved yet");
  assert.equal(hooks.storyChapterNotSavedText(inLibrary, null), "This visit isn’t saved yet");

  // Not in the Library: the save of the story itself failed.
  const notSaved = hooks.storyHandlePresentation({ hasAuth: true, entry: { __traceAutoTrackError: "network_error" } });
  assert.equal(notSaved.kind, "error");
  assert.equal(notSaved.label, "Not saved");
  // Sign-in and a full Library keep their own handling.
  assert.equal(hooks.storyHandlePresentation({ hasAuth: true, entry: Object.assign({}, inLibrary, { __traceAutoTrackError: "auth_expired" }) }).label, "Reconnect");
  assert.equal(hooks.storyHandlePresentation({ hasAuth: true, entry: Object.assign({}, inLibrary, { __traceAutoTrackError: "free_limit_reached" }) }).label, "Library full");
  dom.window.close();
});

test("P10: the sheet keeps This story wasn't saved for stories not in the Library", async () => {
  const h = storySheetRowsHarness({
    entries: { "ao3:99877891": { __traceAutoTrackError: "network_error" } },
  });
  h.handle().click();
  await delay(20);
  const sheet = h.sheet();
  assert.ok(sheet.querySelector("[data-trace-story-sheet-notice='auto-track-error']"));
  assert.match(sheet.textContent || "", /This story wasn’t saved/);
  assert.equal(sheet.querySelector("[data-trace-story-sheet-notice='chapter-not-saved']"), null);
  h.dom.window.close();
});

test("P20: Hide in lists, then Hidden from AO3 lists with Undo", async () => {
  const h = storySheetRowsHarness({
    entries: {
      "ao3:99877891": { entryId: "entry-p20", status: "READING", readerStatus: "READING", chapters: { current: 1, total: 14 } },
    },
  });
  h.handle().click();
  await delay(20);
  const hide = h.sheet().querySelector("button[data-trace-hidden-action='hide']");
  assert.equal(hide.textContent, "Hide in lists");
  assert.equal(hide.getAttribute("aria-label"), "Hide this story in AO3 lists");
  assert.equal(h.sheet().querySelector("[data-trace-hidden-confirmation]"), null);
  hide.click();
  await delay(30);
  assert.deepEqual(plainJson(h.sent.filter((m) => m.type === "TRACE_SET_HIDDEN_WORK").at(-1)), {
    type: "TRACE_SET_HIDDEN_WORK",
    payload: { key: "ao3:99877891", hidden: true },
  });
  const sheet = h.sheet();
  assert.equal(sheet.getAttribute("data-trace-open"), "1", "the sheet stays open to confirm");
  const confirmation = sheet.querySelector(".x-sheet-foot [data-trace-hidden-confirmation]");
  assert.ok(confirmation);
  assert.match(confirmation.textContent || "", /^Hidden from AO3 lists\s*·\s*Undo$/);
  const undo = confirmation.querySelector("button[data-trace-hidden-action='undo']");
  assert.equal(undo.getAttribute("aria-label"), "Undo: show this story in AO3 lists again");
  undo.click();
  await delay(30);
  assert.deepEqual(plainJson(h.sent.filter((m) => m.type === "TRACE_SET_HIDDEN_WORK").at(-1)), {
    type: "TRACE_SET_HIDDEN_WORK",
    payload: { key: "ao3:99877891", hidden: false },
  });
  assert.equal(h.sheet().querySelector("[data-trace-hidden-confirmation]"), null);
  assert.equal(h.sheet().querySelector("button[data-trace-hidden-action='hide']").textContent, "Hide in lists");
  h.dom.window.close();
});

test("P33: the story sheet opens on its title, without a focus ring", async () => {
  const h = storySheetRowsHarness({
    entries: {
      "ao3:99877891": { entryId: "entry-p33", status: "READING", readerStatus: "READING", chapters: { current: 1, total: 14 } },
    },
  });
  h.handle().click();
  await delay(20);
  const doc = h.dom.window.document;
  assert.equal(doc.activeElement.id, "trace-story-sheet-title");
  assert.notEqual(doc.activeElement.getAttribute("data-trace-status-choice"), "READING");
  // The header carries the Trace mark, above the title (P26).
  const mark = h.sheet().querySelector("[data-trace-management-header] [data-trace-mark]");
  assert.equal(mark?.textContent, "Trace");
  assert.equal(mark.nextElementSibling.id, "trace-story-sheet-title");
  assert.equal(mark.querySelector("svg").getAttribute("aria-hidden"), "true");
  const styles = Array.from(doc.querySelectorAll("style")).map((style) => style.textContent).join("");
  assert.match(styles, /\[tabindex='-1'\]:focus-visible\{outline:none!important\}/);
  assert.match(styles, /:focus-visible\{outline:3px solid var\(--trace-page-teal\)/, "keyboard rings stay");
  h.dom.window.close();
});

for (const answer of ["at once", "after a moment"]) {
  test(`P33: after a status is chosen from the keyboard, focus stays on the chosen chip (save answers ${answer})`, async () => {
    const h = storySheetRowsHarness({
      entries: {
        "ao3:99877891": { entryId: "entry-p33-choice", status: "READING", readerStatus: "READING", chapters: { current: 1, total: 14 } },
      },
    });
    if (answer !== "at once") {
      const runtime = h.dom.window.chrome.runtime;
      const send = runtime.sendMessage;
      runtime.sendMessage = function (message, callback) {
        if (message && message.type === "TRACE_SET_READER_STATUS") {
          setTimeout(() => send.call(runtime, message, callback), 30);
          return;
        }
        return send.call(runtime, message, callback);
      };
    }
    h.handle().click();
    await delay(20);
    const doc = h.dom.window.document;
    const chip = h.sheet().querySelector("[data-trace-status-choice='PAUSED']");
    chip.focus();
    chip.click();
    await delay(80);
    assert.ok(h.sent.some((message) => message.type === "TRACE_SET_READER_STATUS"));
    assert.ok(doc.activeElement.hasAttribute("data-trace-status-choice"), "focus is on a status chip, not the title");
    assert.equal(doc.activeElement.getAttribute("data-trace-status-selected"), "1");
    h.dom.window.close();
  });
}

