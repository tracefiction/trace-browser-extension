import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test, { mock } from "node:test";
import { fileURLToPath } from "node:url";
import { IDBFactory } from "fake-indexeddb";

import {
  classifyHistoryAnswer,
  historyDay,
  historyPageURL,
  readHistoryPage,
  retryAfterMs,
} from "../../.trace-build/extension-runtime/ao3-history-page.mjs";
import {
  AO3_HISTORY_IMPORT_MESSAGE,
  Ao3HistoryImport,
  HANDED_OFF_KEEP_MS,
  LOST_AFTER_MS,
  MAX_CONSECUTIVE_RETRIES,
  MAX_PAGE_GAP_MS,
  PAGE_GAP_JITTER_MS,
  PAGE_GAP_MS,
  RETRY_MAX_MS,
  SAVE_SETTLE_MS,
} from "../../.trace-build/extension-runtime/ao3-history-import.mjs";
import {
  IndexedDbHistoryStore,
  MemoryHistoryStore,
  mergeHistoryWork,
} from "../../.trace-build/extension-runtime/ao3-history-store.mjs";
import { installAo3HistoryImport } from "../../.trace-build/extension-runtime/ao3-history-import-runtime.mjs";

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures");
const USER = "Sample_Reader";
const ACCOUNT = "account-1";
const TAB = 42;

const escapeHTML = (s) => String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

function work(id, { title = `Invented work ${id}`, author = "Sample_Quill", later = false, visited = "08 Oct 2026", times = 3, summary = `Invented summary ${id}.`, tags = '<li class="freeforms"><a class="tag" href="/tags/found/works">Found Family</a></li>' } = {}) {
  const visit = `Last visited: ${visited} ${later ? "(Marked for Later.) " : ""}(Latest version.) Visited ${times === 1 ? "once" : `${times} times`}`;
  return `<li id="work_${id}" class="reading work blurb group" role="article"><div class="header module">` +
    `<h4 class="heading"><a href="/works/${id}">${escapeHTML(title)}</a> by <a rel="author" href="/users/${author}/pseuds/${author}">${escapeHTML(author)}</a></h4>` +
    `<h5 class="fandoms heading"><a class="tag" href="/tags/invented/works">Invented Lanterns</a></h5>` +
    `<ul class="required-tags"><li><span class="rating" title="General Audiences"><span class="text">General Audiences</span></span></li></ul></div>` +
    `<ul class="tags commas">${tags}</ul>` +
    `<blockquote class="userstuff summary"><p>${escapeHTML(summary)}</p></blockquote>` +
    `<dl class="stats"><dd class="words">12,345</dd><dd class="chapters">3/3</dd></dl>` +
    `<div class="user module group"><h4 class="viewed heading">${escapeHTML(visit)}</h4></div></li>`;
}

function page(rows, { next = null, user = USER, rel = false, pages = true, last = null } = {}) {
  const nextLink = next === null
    ? '<li class="next"><span class="disabled">Next →</span></li>'
    : `<li class="next"><a ${rel ? 'rel="next" ' : ""}href="/users/${user}/readings?page=${next}">Next →</a></li>`;
  const lastLink = last === null ? "" : `<li><a href="/users/${user}/readings?page=${last}">${last}</a></li>`;
  const links = pages
    ? `<h4 class="landmark heading">Navigation</h4><ol class="pagination actions pagy" role="navigation" aria-label="Pagination">` +
      `<li class="previous"><span class="disabled">← Previous</span></li><li><a role="link" aria-disabled="true" aria-current="page" class="current">1</a></li>${lastLink}${nextLink}</ol>`
    : "";
  const listing = rows.length ? `<ol class="reading work index group">${rows.join("\n")}</ol>` : "";
  return `<!doctype html><html><head><title>History | Sample</title></head><body class="logged-in">` +
    `<div id="header"><a href="/users/${user}/readings">My History</a></div>` +
    `<div id="main" class="readings-index dashboard region"><h2 class="heading">History</h2>${links}` +
    `<h3 class="landmark heading">List of History Items</h3>${listing}${links}</div><div id="footer"></div></body></html>`;
}

function answer(html, { url, status = 200, retryAfter = null, cfMitigated = null, contentType = "text/html; charset=utf-8" } = {}) {
  return { kind: "response", status, url, html, chars: html.length, retryAfter, cfMitigated, contentType };
}

const pageURL = (n) => historyPageURL(USER, n);
const ok = (rows, next = null, options = {}) => ({ url }) => answer(page(rows, { next, ...options }), { url });

const flush = async () => {
  for (let index = 0; index < 20; index += 1) await new Promise((resolve) => setImmediate(resolve));
};

function fakeClock(start = 1_700_000_000_000) {
  let now = start;
  return { now: () => now, advance: (ms) => { now += ms; } };
}

function harness({
  answers,
  store = new MemoryHistoryStore(),
  clock = fakeClock(),
  saves = { inFlight: 0, lastEndedAt: 0 },
  account = { id: ACCOUNT },
  instance = "1",
  turn,
} = {}) {
  const requests = [];
  const loops = [];
  let ids = 0;
  let inFlight = 0;
  let maxInFlight = 0;
  const respond = async (url) => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    requests.push({ url, at: clock.now() });
    try {
      const next = answers.shift();
      if (next === undefined) throw new Error(`unexpected request ${url}`);
      return await next({ url });
    } finally {
      inFlight -= 1;
    }
  };
  const history = new Ao3HistoryImport({
    store,
    clock,
    random: () => 0.5,
    newId: () => `id-${instance}-${++ids}`,
    account: async () => account.id,
    saveActivity: () => saves,
    async ensureLoop(tabId) { loops.push(tabId); return "started"; },
    alarm: { start() {}, stop() {} },
    ...(turn ? { turn } : {}),
  });
  async function drive({ tabId = TAB, limit = 300, until = () => false } = {}) {
    for (let index = 0; index < limit; index += 1) {
      let next = await history.tick(tabId);
      if (typeof next.fetch === "string") next = await history.answer(next.token, await respond(next.fetch));
      if (next.stop || until()) return next;
      clock.advance(Math.max(next.wait, 500));
    }
    return null;
  }
  return { history, requests, loops, store, clock, saves, account, drive, respond, maxInFlight: () => maxInFlight };
}

const runOf = (store) => store.run;

test("reads the fixture History page, dates and row counts", () => {
  const html = fs.readFileSync(path.join(FIXTURES, "ao3_history.html"), "utf8");
  const read = readHistoryPage(html, "Northanger_Reader", 1);
  assert.equal(read.kind, "page");
  assert.equal(read.nextPage, null);
  assert.equal(read.totalPages, 1);
  assert.equal(read.works.length, 10);
  assert.equal(read.deleted, 2);
  assert.equal(read.unreadable, 0);
  assert.equal(read.oldestDay, "2019-03-17", "how far back the page reaches");
  const gone = '<li class="deleted reading work blurb group" role="article"><div class="user module group">' +
    '<h4 class="viewed heading">(Deleted work, last visited 30 Dec 2025)</h4></div></li>';
  assert.equal(readHistoryPage(page([work(99800001, { visited: "03 Nov 2026" }), work(99800002, { visited: "02 Nov 2026", later: true }), gone]), USER, 1).oldestDay,
    "2025-12-30", "a deleted row sits in the listing by its day too");
  assert.equal(readHistoryPage(page([work(99800001, { visited: "03 Nov 2026" }), work(99800002, { visited: "01 Nov 2026", later: true })]), USER, 1).oldestDay,
    "2026-11-01", "and so does a row marked for later");
  assert.deepEqual(read.works.find((w) => w.id === "99000001"), {
    id: "99000001",
    title: "The Lamplighter's Ledger",
    authors: ["barton_cottage"],
    fandoms: ["Sherlock Holmes - Arthur Conan Doyle"],
    tags: ["No Archive Warnings Apply", "Slow Burn"],
    summary: "An invented summary for a test fixture.",
    words: 24310,
    chapters: "6/6",
    lastVisited: "2026-10-08",
    visits: 3,
    later: false,
    tagKinds: "wf",
    rating: "General Audiences",
    categories: ["Gen"],
    complete: true,
    language: "English",
    kudos: 412,
    hits: 5018,
    updated: "2026-09-01",
    sinceVisit: "latest",
  });
  assert.equal(read.works.find((w) => w.id === "99000002").visits, 1);
  assert.equal(read.works.find((w) => w.id === "99000004").visits, 1204);
  const later = read.works.find((w) => w.id === "99000003");
  assert.equal(later.later, true);
  assert.equal(later.lastVisited, null, "the day on a row marked for later is when it was marked");
  assert.equal(later.visits, 2);
  assert.deepEqual(read.works.filter((w) => w.later).map((w) => w.id), ["99000009", "99000003"]);
});

test("keeps a row's tags, rating, categories and status", () => {
  const read = readHistoryPage(fs.readFileSync(path.join(FIXTURES, "ao3_history.html"), "utf8"), "Northanger_Reader", 1);
  const by = (id) => read.works.find((w) => w.id === id);
  const kinds = (id) => Object.fromEntries(by(id).tags.map((tag, index) => [tag, by(id).tagKinds[index]]));
  assert.deepEqual(kinds("99000005"), {
    "Creator Chose Not To Use Archive Warnings": "w",
    "Sherlock Holmes/John Watson": "r",
    "Sherlock Holmes": "c", "John Watson": "c", "Mrs. Hudson": "c",
    "Slow Burn": "f", "Hurt/Comfort": "f", "Friends to Lovers": "f",
  }, "a tag's kind is the list item AO3 puts it in, never guessed from a slash");
  assert.equal(by("99000006").tagKinds, "wrrcccff");
  assert.equal(by("99000006").tags[2], "Elizabeth Bennet & Jane Bennet");
  assert.equal(by("99000007").tagKinds, "wwrcccff", "every Archive Warning is a warning");
  assert.equal(by("99000008").tagKinds, "wc");
  assert.deepEqual(read.works.map((w) => [w.id, w.rating]), [
    ["99000005", "Explicit"], ["99000001", "General Audiences"], ["99000009", "Explicit"], ["99000006", "Mature"],
    ["99000007", "Teen And Up Audiences"], ["99000003", "Not Rated"], ["99000008", "Not Rated"],
    ["99000010", "General Audiences"], ["99000002", "Teen And Up Audiences"], ["99000004", "General Audiences"],
  ]);
  assert.deepEqual(read.works.map((w) => w.categories), [
    ["M/M"], ["Gen"], ["Multi"], ["F/F"], ["F/M", "Gen"], ["Gen"], ["Other"], [], ["F/M"], ["Gen"],
  ], "every category AO3 lists; none is an empty list, not a guess");
  assert.deepEqual(read.works.filter((w) => w.complete === false).map((w) => w.id), ["99000005", "99000009", "99000003", "99000002"]);
  assert.equal(read.works.every((w) => typeof w.complete === "boolean"), true);
  assert.deepEqual(read.works.filter((w) => w.sinceVisit !== "latest").map((w) => [w.id, w.sinceVisit]),
    [["99000005", "update"], ["99000006", "edits"], ["99000002", "update"]]);
  assert.deepEqual([by("99000005").kudos, by("99000005").hits, by("99000005").updated], [1932, 40112, "2026-11-02"]);
  assert.deepEqual([by("99000008").kudos, by("99000008").hits, by("99000008").language], [null, 96, "Français"],
    "AO3 shows no kudos line for a work with none");
  assert.equal(by("99000009").sinceVisit, "latest", "a row marked for later keeps AO3's note too");
});

test("leaves out fields a row lacks or Trace can't read", () => {
  const bare = readHistoryPage(page([work(99800001)]), USER, 1).works[0];
  assert.deepEqual([bare.rating, bare.categories, bare.complete, bare.language, bare.kudos, bare.hits, bare.updated],
    ["General Audiences", null, null, null, null, null, null]);
  assert.equal(bare.tagKinds, "f");
  const odd = readHistoryPage(page([work(99800001, { tags: '<li class="warnings"><a class="tag" href="/tags/w/works">No Archive Warnings Apply</a></li>' +
    '<li class="novelties"><a class="tag" href="/tags/n/works">A New Kind</a></li>' })]), USER, 1).works[0];
  assert.deepEqual(odd.tags, ["No Archive Warnings Apply", "A New Kind"], "the tags are still read");
  assert.equal(odd.tagKinds, null, "but with one kind unknown, no kind is given");
  const twice = readHistoryPage(page([work(99800001, { tags: '<li class="characters"><a class="tag" href="/tags/a/works">Avery</a></li>' +
    '<li class="freeforms"><a class="tag" href="/tags/a/works">Avery</a></li><li class="freeforms"><a class="tag" href="/tags/b/works">Brisk</a></li>' })]), USER, 1).works[0];
  assert.deepEqual([twice.tags, twice.tagKinds], [["Avery", "Brisk"], "cf"]);
  const hidden = readHistoryPage(page([work(99800001, { tags: '<li class="warnings" id="work_99800001_category_warnings"><strong><a href="/tags/show_hidden">Show warnings</a></strong></li>' +
    '<li class="characters"><a class="tag" href="/tags/a/works">Avery</a></li>' })]), USER, 1).works[0];
  assert.deepEqual([hidden.tags, hidden.tagKinds], [["Avery"], "c"], "tags the reader keeps hidden on AO3 are not read");
});

test("reads AO3 days as calendar days and drops bad ones", () => {
  assert.equal(historyDay("08 Oct 2026"), "2026-10-08");
  assert.equal(historyDay("1 Mar 2024"), "2024-03-01");
  assert.equal(historyDay("31 Feb 2024"), null);
  assert.equal(historyDay("08 Oct 1999"), null);
  assert.equal(historyDay("08 Foo 2026"), null);
  const read = readHistoryPage(page([work(99800001, { visited: "30 Feb 2026" })]), USER, 1);
  assert.equal(read.works[0].lastVisited, null);
});

test("follows only the next History page and reads the count", () => {
  const first = readHistoryPage(page([work(99800001)], { next: 2, last: 31 }), USER, 1);
  assert.equal(first.nextPage, 2);
  assert.equal(first.totalPages, 31);
  assert.equal(readHistoryPage(page([work(99800001)], { next: 2 }), USER, 1).totalPages, 2);
  assert.equal(readHistoryPage(page([work(99800001)]), USER, 3).nextPage, null);
  assert.equal(readHistoryPage(page([work(99800001)], { last: 9 }), USER, 3).totalPages, 3, "a last page is the last");
  assert.deepEqual(readHistoryPage(page([work(99800001)], { next: 5 }), USER, 1), { kind: "stop", code: "pagination_unexpected" });
  assert.deepEqual(readHistoryPage(page([work(99800001)], { next: 2, user: "Someone_Else" }), USER, 1), { kind: "stop", code: "pagination_unexpected" });
  assert.deepEqual(readHistoryPage("<html><body><form action=\"/users/login\"></form></body></html>", USER, 1), { kind: "stop", code: "signed_out" });
  assert.deepEqual(readHistoryPage("<html><body><div id=\"main\" class=\"works-show\"></div></body></html>", USER, 1), { kind: "stop", code: "unrecognized_page" });
});

test("reads rows below the page links and finds Next", () => {
  const read = readHistoryPage(page([work(99800001), work(99800002)], { next: 2 }), USER, 1);
  assert.deepEqual(read.works.map((w) => w.id), ["99800001", "99800002"]);
  assert.equal(read.nextPage, 2);
  assert.equal(readHistoryPage(page([work(99800001)], { next: 2, rel: true }), USER, 1).nextPage, 2);
  assert.equal(readHistoryPage(page([work(99800001)], { pages: false }), USER, 1).nextPage, null);
});

test("last page has no page links or a disabled Next", () => {
  const odd = page([work(99800001)]).replace('<li class="next"><span class="disabled">Next →</span></li>', '<li class="next">Next →</li>');
  assert.deepEqual(readHistoryPage(odd, USER, 1), { kind: "stop", code: "pagination_unexpected" });
  const none = page([work(99800001)]).replaceAll('<li class="next"><span class="disabled">Next →</span></li>', "");
  assert.deepEqual(readHistoryPage(none, USER, 1), { kind: "stop", code: "pagination_unexpected" });
  const both = page([work(99800001)], { next: 2 }).replace(
    `<li class="next"><a href="/users/${USER}/readings?page=2">Next →</a></li>`,
    '<li class="next"><span class="disabled">Next →</span></li>',
  );
  assert.deepEqual(readHistoryPage(both, USER, 1), { kind: "stop", code: "pagination_unexpected" });
});

test("empty, short or unreadable pages don't end the run", () => {
  const now = Date.parse("2026-10-21T12:00:00Z");
  assert.deepEqual(readHistoryPage(page([]), USER, 1), { kind: "empty" });
  assert.deepEqual(classifyHistoryAnswer(answer(page([]), { url: pageURL(1) }), USER, 1, now),
    { kind: "retry", code: "empty_page", retryAfterMs: null });
  const full = page([work(99800001), work(99800002)]);
  const cut = full.slice(0, full.indexOf('<div id="footer"'));
  assert.deepEqual(readHistoryPage(cut, USER, 1), { kind: "incomplete" });
  const strange = '<li class="reading work blurb group" role="article"><p>No id here</p></li>';
  assert.deepEqual(readHistoryPage(page([work(99800001), strange, strange]), USER, 1), { kind: "stop", code: "rows_unreadable" });
  const some = readHistoryPage(page([work(99800001), work(99800002), strange]), USER, 1);
  assert.equal(some.kind, "page");
  assert.equal(some.unreadable, 1);
});

test("classifies AO3 responses", () => {
  const now = Date.parse("2026-10-21T12:00:00Z");
  const html = page([work(99800001)]);
  assert.deepEqual(classifyHistoryAnswer(answer(html, { url: pageURL(1), status: 429, retryAfter: "120" }), USER, 1, now),
    { kind: "retry", code: "rate_limited", retryAfterMs: 120_000 });
  assert.equal(retryAfterMs("Wed, 21 Oct 2026 12:01:00 GMT", now), 60_000);
  assert.equal(retryAfterMs("soon", now), null);
  assert.deepEqual(classifyHistoryAnswer(answer(html, { url: pageURL(1), status: 525 }), USER, 1, now),
    { kind: "retry", code: "server_error", retryAfterMs: null });
  assert.deepEqual(classifyHistoryAnswer(answer(html, { url: pageURL(1), cfMitigated: "challenge" }), USER, 1, now), { kind: "stop", code: "challenge" });
  const challenge = "<!DOCTYPE html><html><head><title>Just a moment...</title></head><body></body></html>";
  assert.deepEqual(classifyHistoryAnswer(answer(challenge, { url: pageURL(1), status: 403 }), USER, 1, now), { kind: "stop", code: "challenge" });
  assert.deepEqual(classifyHistoryAnswer(answer("<html></html>", { url: "https://archiveofourown.org/users/login?return_to=x" }), USER, 1, now), { kind: "stop", code: "signed_out" });
  assert.deepEqual(classifyHistoryAnswer(answer(html, { url: "https://example.org/users/x/readings" }), USER, 1, now), { kind: "stop", code: "wrong_host" });
  assert.deepEqual(classifyHistoryAnswer(answer(html, { url: `https://archiveofourown.org/users/${USER}` }), USER, 1, now), { kind: "stop", code: "redirected" });
  assert.deepEqual(classifyHistoryAnswer(answer("<html></html>", { url: `https://archiveofourown.org/users/${USER.toLowerCase()}/preferences` }), USER, 1, now), { kind: "stop", code: "history_off" });
  assert.deepEqual(classifyHistoryAnswer(answer("<html></html>", { url: "https://archiveofourown.org/users/Someone_Else/preferences" }), USER, 1, now), { kind: "stop", code: "redirected" });
  assert.deepEqual(classifyHistoryAnswer(answer("<html><form action=\"/users/login\"></form></html>", { url: `https://archiveofourown.org/users/${USER}/preferences` }), USER, 1, now), { kind: "stop", code: "signed_out" });
  assert.deepEqual(classifyHistoryAnswer({ kind: "failed", code: "timeout" }, USER, 1, now), { kind: "retry", code: "timeout", retryAfterMs: null });
  assert.equal(classifyHistoryAnswer(answer(html, { url: pageURL(1) }), USER, 1, now).kind, "page");
});

test("repeat work keeps first details, latest day, highest count", () => {
  const read = (rows) => readHistoryPage(page(rows), USER, 1).works[0];
  const newer = read([work(99800001, { visited: "08 Oct 2026", times: 5 })]);
  const older = { ...read([work(99800001, { visited: "01 Mar 2024", times: 7, title: "Old title" })]), summary: "" };
  const merged = mergeHistoryWork(newer, older);
  assert.equal(merged.title, newer.title);
  assert.equal(merged.lastVisited, "2026-10-08");
  assert.equal(merged.visits, 7);
  assert.equal(mergeHistoryWork({ ...newer, summary: "" }, older).summary, "", "a gap stays a gap when neither has it");
  assert.equal(mergeHistoryWork({ ...newer, later: true }, { ...older, later: true }).later, true);
  assert.equal(mergeHistoryWork({ ...newer, later: true }, older).later, false, "a visit outweighs a mark for later");
  const { tagKinds, rating, categories, complete, language, kudos, hits, updated, sinceVisit, ...plain } = newer;
  const filled = mergeHistoryWork({ ...plain, tags: [] }, { ...older, tags: ["Avery", "Brisk"], tagKinds: "cf", kudos: 9, sinceVisit: "update" });
  assert.deepEqual([filled.tags, filled.tagKinds, filled.rating, filled.kudos, filled.sinceVisit], [["Avery", "Brisk"], "cf", "General Audiences", 9, "update"]);
  assert.equal(mergeHistoryWork(plain, { ...older, tags: ["Avery"], tagKinds: "c" }).tagKinds, null, "kinds never join tags they were not read with");
});

test("IndexedDB keeps a page's works with the run", async () => {
  const factory = new IDBFactory();
  const store = new IndexedDbHistoryStore(factory);
  const works = readHistoryPage(page([work(99800001), work(99800002)]), USER, 1).works;
  const first = await store.admit(works, ({ fresh }) => ({ v: 1, fresh }));
  assert.deepEqual(first, { fresh: 2, repeats: 0 });
  const again = await store.admit(
    readHistoryPage(page([work(99800002, { visited: "01 Jan 2025", times: 9 }), work(99800003)]), USER, 2).works,
    ({ fresh, repeats }) => ({ v: 1, fresh, repeats }),
  );
  assert.deepEqual(again, { fresh: 1, repeats: 1 });

  const reopened = new IndexedDbHistoryStore(factory);
  assert.deepEqual(await reopened.readRun(), { v: 1, fresh: 1, repeats: 1 });
  const kept = (await reopened.readWorks()).sort((a, b) => a.id.localeCompare(b.id));
  assert.deepEqual(kept.map((w) => w.id), ["99800001", "99800002", "99800003"]);
  assert.equal(kept[1].visits, 9);
  assert.equal(kept[1].lastVisited, "2026-10-08");
  await reopened.clear();
  assert.equal(await reopened.readRun(), null);
  assert.deepEqual(await reopened.readWorks(), []);
});

test("start runs the loop in the AO3 tab, 6 to 7 seconds per page", async () => {
  const h = harness({ answers: [ok([work(99800001), work(99800002)], 2, { last: 3 }), ok([work(99800003)], 3), ok([work(99800004)])] });
  const started = await h.history.start(USER, TAB);
  assert.equal(started.status, "running");
  assert.deepEqual(h.loops, [TAB]);
  assert.equal(h.requests.length, 0, "nothing is read before the loop asks");
  await h.drive();
  assert.deepEqual(h.requests.map((r) => r.url), [pageURL(1), pageURL(2), pageURL(3)]);
  assert.equal(h.maxInFlight(), 1);
  for (let index = 1; index < h.requests.length; index += 1) {
    const gap = h.requests[index].at - h.requests[index - 1].at;
    assert.ok(gap >= PAGE_GAP_MS && gap <= PAGE_GAP_MS + PAGE_GAP_JITTER_MS, `gap ${gap}`);
  }
  const view = await h.history.view();
  assert.equal(view.status, "finished");
  assert.equal(view.reason, "reached_last_page");
  assert.equal(view.pagesRead, 3);
  assert.equal(view.totalPages, 3);
  assert.equal(view.works, 4);
  assert.equal(view.remainingMs, null);
  assert.deepEqual((await h.history.works()).map((w) => w.id).sort(), ["99800001", "99800002", "99800003", "99800004"]);
  assert.deepEqual(await h.history.tick(TAB), { stop: true }, "the loop is told to stop");
});

test("a run needs a connected account and AO3 name, once", async () => {
  const h = harness({ answers: [], account: { id: null } });
  assert.deepEqual(await h.history.start(USER, TAB), { error: "not_connected" });
  h.account.id = ACCOUNT;
  assert.deepEqual(await h.history.start("not a name!", TAB), { error: "username_unclear" });
  assert.equal((await h.history.start(USER, TAB)).status, "running");
  assert.deepEqual(await h.history.start(USER, TAB), { error: "already_started" });
});

test("the view shows progress and time left and no works", async () => {
  const h = harness({ answers: [ok([work(99800001, { title: "Secret title" })], 2, { last: 31 }), ok([work(99800002)], 3, { last: 31 }), ok([work(99800003)], 4, { last: 31 })] });
  await h.history.start(USER, TAB);
  await h.drive({ until: () => h.requests.length === 3 && h.store.run.counts.pages === 3 });
  const view = await h.history.view();
  assert.equal(view.pagesRead, 3);
  assert.equal(view.totalPages, 31);
  assert.equal(view.status, "running");
  assert.equal(view.remainingMs, 28 * (PAGE_GAP_MS + PAGE_GAP_JITTER_MS / 2));
  const text = JSON.stringify(view);
  assert.doesNotMatch(text, new RegExp(USER));
  assert.doesNotMatch(text, /Secret title/);
});

test("the view says how far back the read has got", async () => {
  const november = Date.parse("2026-11-10T12:00:00");
  const h = harness({ answers: [
    ok([work(99800001, { visited: "03 Nov 2026" }), work(99800002, { visited: "01 Jan 2026" })], 2, { last: 3 }),
    ok([work(99800003, { visited: "01 Jan 2026" }), work(99800004, { visited: "31 Dec 2025", later: true })], 3, { last: 3 }),
    ok([work(99800005, { visited: "02 Feb 2024" })]),
  ], clock: fakeClock(november) });
  await h.history.start(USER, TAB);
  await h.drive({ until: () => h.store.run.counts.pages === 1 });
  assert.equal((await h.history.view()).through, "2026-01-01");
  await h.drive({ until: () => h.store.run.counts.pages === 2 });
  assert.equal((await h.history.view()).through, "2025-12-31", "a row marked for later counts: it sits in the listing by its day too");
  assert.equal("yearFirst" in await h.history.view(), false, "no year is offered partway through");
  assert.equal((await h.drive()).stop, true);
  assert.deepEqual([(await h.history.view()).status, (await h.history.view()).through], ["finished", "2024-02-02"]);

  const { through: _through, ...older } = h.store.run;
  const upgraded = harness({ answers: [], clock: fakeClock(november) });
  upgraded.store.run = { ...older, status: "running", reason: null };
  assert.deepEqual([(await upgraded.history.view()).status, (await upgraded.history.view()).through], ["running", null]);
});

test("a work on two pages is kept once", async () => {
  const h = harness({ answers: [ok([work(99800001), work(99800002)], 2), ok([work(99800002, { visited: "01 Mar 2024", times: 9 }), work(99800003)])] });
  await h.history.start(USER, TAB);
  await h.drive();
  const run = runOf(h.store);
  assert.equal(run.counts.works, 3);
  assert.equal(run.counts.repeats, 1);
  const two = (await h.history.works()).find((w) => w.id === "99800002");
  assert.equal(two.lastVisited, "2026-10-08");
  assert.equal(two.visits, 9);
});

test("429 waits Retry-After, backs off, pauses after three", async () => {
  const slow = ({ url }) => answer(page([work(99800009)]), { url, status: 429, retryAfter: "120" });
  const h = harness({ answers: [ok([work(99800001)], 2), slow, ok([work(99800002)], 3), slow, slow, slow] });
  await h.history.start(USER, TAB);
  await h.drive({ until: () => h.store.run.retry.code === "rate_limited" });
  assert.equal((await h.history.view()).waitingFor, "slow_down");
  await h.drive();
  const [, first, after] = h.requests;
  assert.ok(after.at - first.at >= 120_000, "never before Retry-After");
  const run = runOf(h.store);
  assert.equal(run.status, "paused");
  assert.equal(run.reason, "rate_limited");
  assert.equal(run.timing.gapMs, Math.min(MAX_PAGE_GAP_MS, PAGE_GAP_MS * 2 ** MAX_CONSECUTIVE_RETRIES));
  assert.equal(run.counts.pages, 2);
});

test("a History page waits while Keep a Copy or the app has AO3", async () => {
  const clock = fakeClock();
  const held = { until: clock.now() + 40_000 };
  const given = [];
  const turn = {
    take: async () => (clock.now() < held.until ? held.until : null),
    give: (wait) => given.push(wait),
  };
  const slow = ({ url }) => answer(page([]), { url, status: 429, retryAfter: "120" });
  const h = harness({ clock, turn, answers: [ok([work(99800001)], 2), slow, ok([work(99800002)])] });
  await h.history.start(USER, TAB);
  const first = await h.history.tick(TAB);
  assert.deepEqual(first, { wait: 40_000 });
  assert.equal(runOf(h.store).inFlight, null);
  await h.drive();
  assert.equal(h.requests[0].at, held.until, "asked as soon as its turn came");
  assert.equal(h.requests.length, 3);
  assert.deepEqual(given.map((wait) => wait && wait.code), [null, "slow_down", null]);
  assert.equal(given[1].until, h.requests[2].at, "the app is told when the next page is asked for");
  assert.equal(runOf(h.store).status, "finished");
});

test("a History refusal is passed on as a 15-minute stop", async () => {
  const clock = fakeClock();
  const given = [];
  const challenge = ({ url }) => answer(page([work(99800001)]), { url, cfMitigated: "challenge" });
  const h = harness({ clock, turn: { take: async () => null, give: (wait) => given.push(wait) }, answers: [challenge] });
  await h.history.start(USER, TAB);
  await h.drive();
  assert.deepEqual(given, [{ code: "challenge", until: h.requests[0].at + 15 * 60_000 }]);
});

test("with no app, a 418 and a 445 stop History as they always have", async () => {
  const url = pageURL(1);
  for (const status of [418, 445]) {
    assert.deepEqual(classifyHistoryAnswer(answer("<h2>Not now</h2>", { url, status, retryAfter: "90" }), USER, 1, 0), { kind: "stop", code: "http_error" }, String(status));
    const h = harness({ answers: [({ url: at }) => answer("<h2>Not now</h2>", { url: at, status, retryAfter: "90" })] });
    await h.history.start(USER, TAB);
    assert.deepEqual(await h.drive(), { stop: true }, String(status));
    assert.equal(h.requests.length, 1, String(status));
    assert.equal(runOf(h.store).reason, "http_error", String(status));
  }
});

test("only AO3's busy answers and refusals are passed on from History", async () => {
  const cases = [
    ["a page with no rows", ({ url }) => answer(page([]), { url }), null],
    ["a 445", ({ url }) => answer("Heavy traffic", { url, status: 445 }), "slow_down", 20_000],
    ["a 503 asking for two minutes", ({ url }) => answer("Down", { url, status: 503, retryAfter: "120" }), "slow_down", 120_000],
    ["no answer in time", () => ({ kind: "failed", code: "timeout" }), "slow_down", 20_000],
    ["no connection", () => ({ kind: "failed", code: "network" }), null],
    ["a 418 asking for an hour", ({ url }) => answer("<h2>I'm a teapot</h2>", { url, status: 418, retryAfter: "3600" }), "forbidden", 3_600_000],
    ["a 403", ({ url }) => answer("<h2>Error 403</h2>", { url, status: 403 }), "forbidden", 15 * 60_000],
    ["a 403 sign-in page", ({ url }) => answer('<form action="/users/login"></form>', { url, status: 403 }), null],
    ["a check page", ({ url }) => answer(page([]), { url, cfMitigated: "challenge" }), "challenge", 15 * 60_000],
  ];
  for (const [what, reply, code, ms] of cases) {
    const clock = fakeClock();
    const given = [];
    const h = harness({ clock, turn: { take: async () => null, give: (wait) => given.push(wait) }, answers: [reply] });
    await h.history.start(USER, TAB);
    const next = await h.history.tick(TAB);
    await h.history.answer(next.token, await h.respond(next.fetch));
    assert.equal(given.length, 1, what);
    assert.equal(given[0]?.code ?? null, code, what);
    if (code !== null) assert.equal(given[0].until, clock.now() + ms, what);
  }
});

test("with no app to ask, a History import reads exactly as before", async () => {
  const run = async (turn) => {
    const slow = ({ url }) => answer(page([]), { url, status: 503, retryAfter: "90" });
    const h = harness({ ...(turn ? { turn } : {}), answers: [ok([work(99800001)], 2), slow, ok([work(99800002)], 3), ok([work(99800003)])] });
    await h.history.start(USER, TAB);
    await h.drive();
    return h.requests;
  };
  const before = await run(null);
  assert.equal(before.length, 4);
  assert.deepEqual(await run({ take: async () => null, give: () => undefined }), before);
});

test("Retry-After over 15 minutes pauses for the reader", async () => {
  const later = ({ url }) => answer(page([]), { url, status: 503, retryAfter: String(RETRY_MAX_MS / 1_000 + 60) });
  const h = harness({ answers: [later] });
  await h.history.start(USER, TAB);
  await h.drive();
  const run = runOf(h.store);
  assert.equal(run.status, "paused");
  assert.equal(run.reason, "retry_later");
});

test("a challenge stops the run at once", async () => {
  const challenge = ({ url }) => answer(page([work(99800001)]), { url, cfMitigated: "challenge" });
  const h = harness({ answers: [ok([work(99800001)], 2), challenge] });
  await h.history.start(USER, TAB);
  assert.deepEqual(await h.drive(), { stop: true });
  assert.equal(runOf(h.store).reason, "challenge");
  assert.equal(h.requests.length, 2);
  assert.deepEqual(await h.history.tick(TAB), { stop: true });
});

test("empty page 1 three times pauses as an empty History", async () => {
  const empty = ({ url }) => answer(page([]), { url });
  const first = harness({ answers: [empty, empty, empty] });
  await first.history.start(USER, TAB);
  await first.drive();
  assert.equal(runOf(first.store).reason, "history_empty");
  assert.equal((await first.history.view()).status, "paused");

  const later = harness({ answers: [ok([work(99800001)], 2), empty, empty, empty] });
  await later.history.start(USER, TAB);
  await later.drive();
  assert.equal(runOf(later.store).reason, "empty_page");
  assert.equal(runOf(later.store).counts.pages, 1);
});

test("no requests during or just after a save", async () => {
  const h = harness({ answers: [ok([work(99800001)])], saves: { inFlight: 1, lastEndedAt: 0 } });
  await h.history.start(USER, TAB);
  const waiting = await h.history.tick(TAB);
  assert.ok("wait" in waiting);
  assert.equal((await h.history.view()).waitingFor, "save");
  h.saves.inFlight = 0;
  h.saves.lastEndedAt = h.clock.now();
  h.clock.advance(SAVE_SETTLE_MS - 1);
  assert.ok("wait" in await h.history.tick(TAB));
  assert.equal(h.requests.length, 0);
  h.clock.advance(1);
  await h.drive();
  assert.equal(h.requests.length, 1);
});

test("a run resumes in a restarted background", async () => {
  const store = new MemoryHistoryStore();
  const clock = fakeClock();
  const before = harness({ answers: [ok([work(99800001)], 2)], store, clock });
  await before.history.start(USER, TAB);
  await before.drive({ until: () => store.run.counts.pages === 1 });
  const after = harness({ answers: [ok([work(99800002)])], store, clock, instance: "2" });
  clock.advance(PAGE_GAP_MS + PAGE_GAP_JITTER_MS);
  await after.drive();
  assert.deepEqual(after.requests.map((r) => r.url), [pageURL(2)]);
  assert.equal(runOf(store).status, "finished");
  assert.equal(runOf(store).counts.works, 2);
});

test("saved progress that can't be read yet is kept", async () => {
  const store = new MemoryHistoryStore();
  const clock = fakeClock();
  const before = harness({ answers: [ok([work(99800001)], 2)], store, clock });
  await before.history.start(USER, TAB);
  await before.drive({ until: () => store.run.counts.pages === 1 });
  const after = harness({ answers: [], store, clock, instance: "2" });
  store.readRun = async () => { throw new Error("history database transaction timed out"); };
  await assert.rejects(after.history.start(USER, TAB));
  await assert.rejects(after.history.tick(TAB));
  await after.history.wake(TAB);
  assert.equal(store.works.size, 1);
  delete store.readRun;
  assert.equal((await after.history.view()).pagesRead, 1);
  assert.deepEqual(await after.history.start(USER, TAB), { error: "already_started" });
});

test("a request with no answer times out and late ones are dropped", async () => {
  const h = harness({ answers: [ok([work(99800001)])] });
  await h.history.start(USER, TAB);
  const asked = await h.history.tick(TAB);
  assert.equal(typeof asked.fetch, "string");
  h.clock.advance(LOST_AFTER_MS - 1);
  assert.ok("wait" in await h.history.tick(TAB), "still waiting for it");
  h.clock.advance(2);
  const again = await h.history.tick(TAB);
  assert.equal(typeof again.fetch, "string", "asked again");
  assert.notEqual(again.token, asked.token);
  await h.history.answer(asked.token, answer(page([work(99800005)]), { url: pageURL(1) }));
  assert.equal(runOf(h.store).counts.pages, 0, "the late answer is not kept");
  await h.history.answer(again.token, answer(page([work(99800001)]), { url: pageURL(1) }));
  assert.equal(runOf(h.store).status, "finished");
});

test("pause and resume, with the pause left out of the estimate", async () => {
  const h = harness({
    answers: [ok([work(99800001)], 2, { last: 5 }), ok([work(99800002)], 3), ok([work(99800003)], 4), ok([work(99800004)], 5), ok([work(99800005)])],
  });
  await h.history.start(USER, TAB);
  await h.drive({ until: () => h.store.run.counts.pages === 3 });
  await h.history.pause();
  assert.deepEqual(await h.history.tick(TAB), { stop: true });
  h.clock.advance(3_600_000);
  await h.history.resume(TAB);
  await h.drive({ until: () => h.store.run.counts.pages === 4 });
  const view = await h.history.view();
  assert.equal(view.remainingMs, PAGE_GAP_MS + PAGE_GAP_JITTER_MS / 2, "an hour's pause does not count");
  await h.drive();
  assert.equal(runOf(h.store).status, "finished");
});

test("Stop and delete mid-request keeps nothing", async () => {
  const h = harness({ answers: [] });
  await h.history.start(USER, TAB);
  const asked = await h.history.tick(TAB);
  await h.history.delete();
  assert.deepEqual(await h.history.answer(asked.token, answer(page([work(99800001)]), { url: pageURL(1) })), { stop: true });
  assert.equal(h.store.run, null);
  assert.equal(h.store.works.size, 0);
  assert.equal((await h.history.view()).status, "idle");
});

test("a page the device won't store pauses the run", async () => {
  const store = new MemoryHistoryStore();
  const h = harness({ answers: [ok([work(99800001)], 2), ok([work(99800002)], 3)], store });
  await h.history.start(USER, TAB);
  await h.drive({ until: () => store.run.counts.pages === 1 });
  store.failWrites = "full";
  await h.drive();
  assert.equal((await h.history.view()).reason, "storage_full");
  store.failWrites = null;
  const run = runOf(store);
  assert.equal(run.counts.pages, 1);
  assert.equal(run.nextPage, 2, "page 2 is read again on Resume");
  assert.equal(store.works.size, 1);
});

test("another account's run is deleted on sight", async () => {
  const h = harness({ answers: [ok([work(99800001)], 2)] });
  await h.history.start(USER, TAB);
  await h.drive({ until: () => h.store.run.counts.pages === 1 });
  h.account.id = "account-2";
  assert.equal((await h.history.view()).status, "idle");
  assert.equal(h.store.run, null);
  assert.equal(h.store.works.size, 0);

  const left = harness({ answers: [ok([work(99800001)], 2)] });
  await left.history.start(USER, TAB);
  await left.drive({ until: () => left.store.run.counts.pages === 1 });
  await left.history.accountLeft();
  assert.equal(left.store.run, null);
  assert.equal(left.store.works.size, 0);
});

test("a History handed to Trace is cleared after 7 days", async () => {
  const h = harness({ answers: [ok([work(99800001), work(99800002)])] });
  await h.history.start(USER, TAB);
  await h.drive();
  assert.equal((await h.history.view()).handedOffAt, null, "not until Trace has it");
  h.clock.advance(30 * 24 * 60 * 60_000);
  assert.equal((await h.history.view()).status, "finished", "a History never handed over stays until the reader clears it");
  const handed = await h.history.handedOff();
  assert.equal(handed.handedOffAt, h.clock.now());
  assert.equal(h.store.run.handedOffAt, h.clock.now(), "kept with the run, for a restarted background");
  h.clock.advance(HANDED_OFF_KEEP_MS - 1);
  assert.equal((await h.history.view()).status, "finished");
  assert.equal((await h.history.handedOff()).handedOffAt, h.clock.now(), "Review again starts the 7 days over");
  h.clock.advance(HANDED_OFF_KEEP_MS);
  const view = await h.history.view();
  assert.equal(view.status, "idle", "then it clears itself");
  assert.equal(h.store.run, null);
  assert.deepEqual(await h.history.works(), []);

  const reading = harness({ answers: [ok([work(99800003)], 2)] });
  await reading.history.start(USER, TAB);
  await reading.drive({ limit: 1 });
  assert.equal((await reading.history.handedOff()).handedOffAt, null, "a year or part review leaves a run that is still reading alone");
  reading.clock.advance(HANDED_OFF_KEEP_MS * 2);
  assert.equal((await reading.history.view()).status, "running");
});

test("an unknown account keeps the run", async () => {
  const h = harness({ answers: [ok([work(99800001)], 2)] });
  await h.history.start(USER, TAB);
  h.account.id = null;
  assert.equal((await h.history.view()).status, "running");
});

function wiring({ os = null, store = new MemoryHistoryStore(), tabUrl = "https://archiveofourown.org/works/99800001", scriptResult = () => "started", permitted = true, handOff, webHistory, reviewOnWeb, update } = {}) {
  const listeners = [];
  const opened = [];
  const scripts = [];
  const cleanups = [];
  const history = installAo3HistoryImport({
    runtime: { id: "trace-test", onMessage: { addListener: (listener) => listeners.push(listener) }, getURL: (p) => `safari-web-extension://trace-test/${p}`,
      ...(os ? { getPlatformInfo: async () => ({ os }) } : {}) },
    tabs: {
      async get(tabId) { return { id: tabId, url: tabUrl }; }, async query() { return []; }, async sendMessage() {},
      async create(details) { opened.push(["create", details.url]); },
      async update(tabId, details) { if (update) await update(); opened.push(["update", tabId, details.url]); },
    },
    scripting: { async executeScript(details) { scripts.push(details); return [{ result: scriptResult(details) }]; } },
    permissions: { async contains() { return typeof permitted === "function" ? permitted() : permitted; } },
    alarms: { async clear() {}, async create() {}, onAlarm: { addListener() {} } },
    storageMode: "promise",
    databaseFactory: null,
    store,
    account: async () => ACCOUNT,
    whenAccountLeaves: (cleanup) => cleanups.push(cleanup),
    saveActivity: () => ({ inFlight: 0, lastEndedAt: 0 }),
    ...(handOff ? { handOffHistory: handOff } : {}),
    ...(webHistory ? { webHistory } : {}),
    ...(reviewOnWeb ? { reviewOnWeb } : {}),
  });
  const send = (message, sender) => new Promise((resolve) => {
    for (const listener of listeners) {
      if (listener(message, sender, resolve) === true) return;
    }
    resolve(undefined);
  });
  return { history, send, scripts, cleanups, store, opened };
}

const POPUP = { id: "trace-test", url: "safari-web-extension://trace-test/popup.html" };
const AO3_TAB = { id: "trace-test", url: "https://archiveofourown.org/works/99800001", tab: { id: TAB, url: "https://archiveofourown.org/works/99800001" } };

test("sheet starts a run for the tab's AO3 name or says why not", async () => {
  const signedIn = wiring({ scriptResult: (details) => (details.args?.length ? "started" : [USER]) });
  const reply = await signedIn.send({ type: AO3_HISTORY_IMPORT_MESSAGE, action: "start", tabId: TAB }, POPUP);
  assert.equal(reply.ok, true);
  assert.equal(reply.view.status, "running");
  assert.equal(signedIn.store.run.user, USER);
  assert.equal(signedIn.cleanups.length, 1, "it leaves with the account");

  const signedOut = wiring({ scriptResult: (details) => (details.args?.length ? "started" : []) });
  assert.equal((await signedOut.send({ type: AO3_HISTORY_IMPORT_MESSAGE, action: "start", tabId: TAB }, POPUP)).error, "signed_out");
  const twoNames = wiring({ scriptResult: () => [USER, "Someone_Else"] });
  assert.equal((await twoNames.send({ type: AO3_HISTORY_IMPORT_MESSAGE, action: "start", tabId: TAB }, POPUP)).error, "username_unclear");
  const elsewhere = wiring({ tabUrl: "https://example.org/" });
  assert.equal((await elsewhere.send({ type: AO3_HISTORY_IMPORT_MESSAGE, action: "start", tabId: TAB }, POPUP)).error, "open_ao3_first");
  const noAccess = wiring({ permitted: false });
  assert.equal((await noAccess.send({ type: AO3_HISTORY_IMPORT_MESSAGE, action: "start", tabId: TAB }, POPUP)).error, "no_site_access");
  assert.equal(await signedOut.send({ type: AO3_HISTORY_IMPORT_MESSAGE, action: "start", tabId: TAB }, AO3_TAB), undefined);
});

test("loop ticks answered only on AO3 pages", async () => {
  const w = wiring();
  const reply = await w.send({ type: AO3_HISTORY_IMPORT_MESSAGE, action: "tab_tick" }, AO3_TAB);
  assert.equal(reply.stop, true);
  assert.equal(reply.view.status, "idle", "each reply carries the run's view, for the reading bar");
  assert.equal(reply.web, false);
  const computer = wiring({ reviewOnWeb: async () => true });
  assert.equal((await computer.send({ type: AO3_HISTORY_IMPORT_MESSAGE, action: "tab_tick" }, AO3_TAB)).web, true,
    "and whether it's for Trace's website");
  const elsewhere = { ...AO3_TAB, url: "https://example.org/", tab: { id: 9, url: "https://example.org/" } };
  assert.equal(await w.send({ type: AO3_HISTORY_IMPORT_MESSAGE, action: "tab_tick" }, elsewhere), undefined);
});

test("page loop ticks only while visible and obeys read and stop", async () => {
  const w = wiring({ scriptResult: (details) => (details.args?.length ? "started" : [USER]) });
  await w.send({ type: AO3_HISTORY_IMPORT_MESSAGE, action: "start", tabId: TAB }, POPUP);
  const loop = w.scripts.find((details) => details.args?.[0] === AO3_HISTORY_IMPORT_MESSAGE);
  assert.ok(loop, "start puts the loop into the AO3 tab");
  assert.deepEqual(loop.target, { tabId: TAB, frameIds: [0] });

  const saved = { document: globalThis.document, browser: globalThis.browser, fetch: globalThis.fetch };
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const visibility = { state: "hidden" };
    const shown = [];
    globalThis.document = {
      get visibilityState() { return visibility.state; },
      addEventListener: (type, listener) => { if (type === "visibilitychange") shown.push(listener); },
      removeEventListener: () => {},
    };
    const sent = [];
    const replies = [{ fetch: pageURL(1), token: "t1" }, { wait: 9_000 }, { stop: true }];
    globalThis.browser = { runtime: { sendMessage: async (message) => { sent.push(message); return replies.shift() ?? { stop: true }; } } };
    const fetched = [];
    globalThis.fetch = async (url, init) => {
      fetched.push({ url, init });
      const response = new Response(page([work(99800001)]), { status: 200, headers: { "content-type": "text/html", "retry-after": "5" } });
      Object.defineProperty(response, "url", { value: url });
      return response;
    };

    assert.equal(loop.func(...loop.args), "started");
    assert.equal(loop.func(...loop.args), "running", "one loop per page");
    mock.timers.tick(1);
    await flush();
    assert.equal(sent.length, 0, "hidden: it does not tick");

    visibility.state = "visible";
    for (const listener of shown) listener();
    mock.timers.tick(500);
    await flush();
    assert.deepEqual(sent.map(({ action }) => action), ["tab_tick", "tab_answer"]);
    assert.equal(sent[0].type, AO3_HISTORY_IMPORT_MESSAGE);
    assert.equal(fetched[0].url, pageURL(1));
    assert.equal(fetched[0].init.credentials, "same-origin");
    assert.equal(fetched[0].init.headers, undefined, "no headers of its own");
    const handed = sent[1].answer;
    assert.equal(sent[1].token, "t1");
    assert.equal(handed.kind, "response");
    assert.equal(handed.status, 200);
    assert.equal(handed.retryAfter, "5");

    mock.timers.tick(9_000);
    await flush();
    assert.deepEqual(sent.map(({ action }) => action), ["tab_tick", "tab_answer", "tab_tick"]);
    mock.timers.tick(60_000);
    await flush();
    assert.equal(sent.length, 3, "told to stop: no more ticks");
  } finally {
    mock.timers.reset();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  }
});

test("a 10,000-work History fits in IndexedDB", async () => {
  const store = new IndexedDbHistoryStore(new IDBFactory());
  const pages = 500;
  const answers = Array.from({ length: pages }, (_, index) => {
    const number = index + 1;
    const rows = Array.from({ length: 20 }, (_, row) => work(number * 100 + row, {
      title: `Invented work ${number}-${row}`,
      summary: "An invented summary of an invented story. ".repeat(14),
    }));
    return ok(rows, number === pages ? null : number + 1, { last: pages });
  });
  const h = harness({ answers, store });
  await h.history.start(USER, TAB);
  await h.drive({ limit: 5_000 });
  const view = await h.history.view();
  assert.equal(view.status, "finished");
  assert.equal(view.pagesRead, pages);
  assert.equal(view.works, 10_000);
  const kept = await store.readWorks();
  assert.equal(kept.length, 10_000);
  assert.ok(new TextEncoder().encode(JSON.stringify(kept)).byteLength > 5 * 1_024 * 1_024);
});

test("Review in Trace hands over what the run found", async () => {
  const handed = [];
  const handoff = { ok: true, state: "ready_to_open", handoffID: "00000000-0000-4000-8000-000000000002", expiresAtMs: Date.now() + 60_000 };
  const coverage = [];
  const w = wiring({ handOff: async (build, about) => { handed.push(await build(about), await build(null)); coverage.push(about); return handoff; } });
  const review = () => w.send({ type: AO3_HISTORY_IMPORT_MESSAGE, action: "review", tabId: TAB }, POPUP);
  const empty = wiring({ handOff: async () => handoff });
  assert.equal((await empty.send({ type: AO3_HISTORY_IMPORT_MESSAGE, action: "review", tabId: TAB }, POPUP)).error, "review_not_ready", "no run yet");
  w.store.run = {
    v: 1, runId: "r", account: ACCOUNT, user: USER, status: "running", reason: null, tabId: TAB, nextPage: 2, totalPages: 2,
    lastPageDigest: null, inFlight: null, counts: { pages: 1, works: 2, later: 0, deleted: 0, unreadable: 0, repeats: 0 },
    timing: { startedAt: 0, finishedAt: null, pausedAt: null, pausedMs: 0, dueAt: 0, gapMs: 6_000, lastKeptAt: null, keptGapMsTotal: 0, keptGapCount: 0 },
    retry: { consecutive: 0, code: null },
  };
  for (const kept of readHistoryPage(page([work(99800001), work(99800002)]), USER, 1).works) w.store.works.set(kept.id, kept);
  assert.equal((await review()).error, "review_not_ready", "not while it reads");
  await w.history.pause();
  const reply = await review();
  assert.equal(reply.ok, true, JSON.stringify(reply));
  assert.deepEqual(reply.handoff, { handoffID: handoff.handoffID, expiresAtMs: handoff.expiresAtMs });
  assert.equal(handed[0].itemCount, 2, "the works it found so far");
  const [said, plain] = handed.map((history) => JSON.parse(new TextDecoder().decode(history.parts[0])).items[0]);
  assert.deepEqual([said.rc, said.rs], [false, "1970-01-01T00:00:00.000Z"], "with when the read began, and that it was paused");
  assert.equal("rc" in plain || "rs" in plain, false);
  assert.deepEqual(coverage[0], { complete: false, since: null, through: null, deleted: 0, unreadable: 0, started: "1970-01-01T00:00:00.000Z" },
    "and that it is not the whole History; a run begun by an earlier version does not know how far back it reached");
  w.store.run = { ...w.store.run, status: "finished", reason: "reached_last_page", through: "2026-10-08",
    counts: { ...w.store.run.counts, deleted: 3, unreadable: 1 } };
  const whole = wiring({ handOff: async (build, about) => { await build(); coverage.push(about); return handoff; } });
  whole.store.run = w.store.run;
  whole.store.works.set("99800001", w.store.works.get("99800001"));
  await whole.send({ type: AO3_HISTORY_IMPORT_MESSAGE, action: "review", tabId: TAB }, POPUP);
  assert.deepEqual(coverage[1], { complete: true, since: null, through: "2026-10-08", deleted: 3, unreadable: 1, started: "1970-01-01T00:00:00.000Z" });
  const refused = wiring({ handOff: async () => ({ ok: false, error: "not_authenticated" }) });
  refused.store.run = { ...w.store.run, status: "finished", reason: "reached_last_page" };
  refused.store.works.set("99800001", w.store.works.get("99800001"));
  assert.equal((await refused.send({ type: AO3_HISTORY_IMPORT_MESSAGE, action: "review", tabId: TAB }, POPUP)).error, "not_authenticated");
  const none = wiring();
  none.store.run = { ...w.store.run, status: "finished", reason: "reached_last_page" };
  none.store.works.set("99800001", w.store.works.get("99800001"));
  assert.equal((await none.send({ type: AO3_HISTORY_IMPORT_MESSAGE, action: "review", tabId: TAB }, POPUP)).error, "history_handoff_unavailable",
    "a package without the app's inbox cannot review");
});

test("Review in Trace opens the review page on a computer", async () => {
  const handoffID = "00000000-0000-4000-8000-0000000000aa";
  const url = `https://www.tracefiction.test/import/history#handoff=${handoffID}`;
  const asked = [];
  let discarded = 0;
  const w = wiring({
    handOff: async (build) => { await build(); return { ok: true, state: "opened_on_web", handoffID, expiresAtMs: Date.now() + 60_000, url }; },
    webHistory: { origin: "https://www.tracefiction.test", answer: async (message) => { asked.push(message); return { ok: true, kind: "received" }; },
      discard: async () => { discarded += 1; } },
  });
  w.store.run = {
    v: 1, runId: "r", account: ACCOUNT, user: USER, status: "finished", reason: "reached_last_page", tabId: TAB, nextPage: 2, totalPages: 1,
    lastPageDigest: null, inFlight: null, counts: { pages: 1, works: 1, later: 0, deleted: 0, unreadable: 0, repeats: 0 },
    timing: { startedAt: 0, finishedAt: 1, pausedAt: null, pausedMs: 0, dueAt: 0, gapMs: 6_000, lastKeptAt: null, keptGapMsTotal: 0, keptGapCount: 0 },
    retry: { consecutive: 0, code: null },
  };
  for (const kept of readHistoryPage(page([work(99800001)]), USER, 1).works) w.store.works.set(kept.id, kept);
  const reply = await w.send({ type: AO3_HISTORY_IMPORT_MESSAGE, action: "review", tabId: TAB }, POPUP);
  assert.equal(reply.ok, true, JSON.stringify(reply));
  assert.equal(reply.handoff.url, url, "the sheet opens Trace's review page");

  const request = { type: "TRACE_WEB_HISTORY_REQUEST", handoffID, part: "declaration" };
  const traceTab = { id: "trace-test", url: "https://www.tracefiction.test/import/history", tab: { id: 9, url: "https://www.tracefiction.test/import/history" } };
  assert.deepEqual(await w.send(request, traceTab), { ok: true, kind: "received" });
  assert.equal(asked.length, 1);
  for (const sender of [AO3_TAB, { ...traceTab, url: "https://evil.example/import/history", tab: { id: 9, url: "https://evil.example/" } },
    { ...traceTab, id: "another-extension" }, { id: "trace-test", url: "https://www.tracefiction.test/" }]) {
    assert.equal(await w.send(request, sender), undefined);
  }
  assert.equal(asked.length, 1, "only Trace's own page was answered");
  await w.send({ type: AO3_HISTORY_IMPORT_MESSAGE, action: "delete", tabId: TAB }, POPUP);
  assert.equal(discarded, 1, "a deleted History is no longer offered");
});

test("computer hands over the whole History, once it's read", async () => {
  const handoffID = "00000000-0000-4000-8000-0000000000ab";
  const url = `https://www.tracefiction.test/import/history#handoff=${handoffID}`;
  const handed = [];
  const run = (status) => ({
    v: 1, runId: "r", account: ACCOUNT, user: USER, status, reason: status === "finished" ? "reached_last_page" : null, tabId: TAB, nextPage: 3, totalPages: 9,
    lastPageDigest: null, through: "2025-12-31", inFlight: null, counts: { pages: 2, works: 4, later: 1, deleted: 2, unreadable: 0, repeats: 0 },
    timing: { startedAt: 0, finishedAt: null, pausedAt: null, pausedMs: 0, dueAt: Date.now() + 60_000, gapMs: 6_000, lastKeptAt: null, keptGapMsTotal: 0, keptGapCount: 0 },
    retry: { consecutive: 0, code: null },
  });
  const rows = [work(99800001, { visited: "03 Nov 2026" }), work(99800002, { visited: "01 Jan 2026" }),
    work(99800003, { visited: "31 Dec 2025" }), work(99800004, { visited: "05 Jun 2026", later: true })];
  const computer = (status, result) => {
    const w = wiring({ reviewOnWeb: async () => true,
      handOff: async (build, about) => { handed.push({ history: await build(), about }); return result ?? { ok: true, state: "opened_on_web", handoffID, expiresAtMs: Date.now() + 60_000, url }; } });
    w.store.run = run(status);
    for (const kept of readHistoryPage(page(rows), USER, 1).works) w.store.works.set(kept.id, kept);
    return w;
  };
  const review = (w, action = "review") => w.send({ type: AO3_HISTORY_IMPORT_MESSAGE, action, tabId: TAB }, POPUP);

  const reading = computer("running");
  const status = await reading.send({ type: AO3_HISTORY_IMPORT_MESSAGE, action: "status", tabId: TAB }, POPUP);
  assert.deepEqual([status.web, status.pageMs], [true, 8_000], "the popup is told it's the website's import, and the pace");
  assert.equal((await review(reading)).error, "review_not_ready", "nothing goes to Trace while it reads");
  assert.equal((await review(reading, "review_year")).error, "unknown_action");
  assert.equal(handed.length, 0);

  const done = computer("finished");
  const reply = await review(done);
  assert.equal(reply.ok, true, JSON.stringify(reply));
  assert.equal(reply.handoff.url, url);
  const { history, about } = handed.at(-1);
  const items = history.parts.flatMap((part) => JSON.parse(new TextDecoder().decode(part)).items);
  assert.equal(items.length, 4, "every story it found, marked for later too");
  assert.deepEqual(about, { complete: true, since: null, through: "2025-12-31", deleted: 2, unreadable: 0,
    started: "1970-01-01T00:00:00.000Z" });
  assert.equal(typeof reply.view.handedOffAt, "number");
  assert.equal(typeof reply.view.sentToWebAt, "number", "the popup knows Trace's import page has a copy");

  const stopped = computer("paused");
  stopped.store.run.reason = "server_error";
  const partway = await review(stopped);
  assert.equal(partway.ok, true, JSON.stringify(partway));
  assert.deepEqual([partway.view.status, partway.view.handedOffAt, typeof partway.view.sentToWebAt], ["paused", null, "number"]);

  const phone = wiring({ handOff: async () => { throw new Error("never asked"); } });
  phone.store.run = run("running");
  assert.equal((await phone.send({ type: AO3_HISTORY_IMPORT_MESSAGE, action: "status", tabId: TAB }, POPUP)).web, false);

  const failed = await review(computer("finished", { ok: false, error: "history_handoff_unavailable" }));
  assert.deepEqual([failed.error, failed.web], ["history_handoff_unavailable", true], "the sheet is told it was for Trace's page, not the app");
});

test("the loop is told whether it runs for Trace's website", async () => {
  for (const web of [true, false]) {
    const w = wiring({ scriptResult: (details) => (details.args?.length ? "started" : [USER]), ...(web ? { reviewOnWeb: async () => true } : {}) });
    await w.send({ type: AO3_HISTORY_IMPORT_MESSAGE, action: "start", tabId: TAB }, POPUP);
    const loop = w.scripts.find((details) => details.args?.[0] === AO3_HISTORY_IMPORT_MESSAGE);
    assert.equal(loop.args[3], web);
  }
});

test("a saved History that can't be read stops nothing for good", async () => {
  const w = wiring({ scriptResult: (details) => (details.args?.length ? "started" : [USER]) });
  const send = (action, sender) => w.send({ type: AO3_HISTORY_IMPORT_MESSAGE, action, tabId: TAB }, sender);
  assert.equal((await send("start", POPUP)).reading, true);
  const again = wiring({ store: w.store });
  const ask = (action, sender) => again.send({ type: AO3_HISTORY_IMPORT_MESSAGE, action, tabId: TAB }, sender);
  w.store.readRun = async () => { throw new Error("history database transaction timed out"); };
  assert.deepEqual(await ask("tab_tick", AO3_TAB), { wait: 10_000, reading: false });
  assert.deepEqual(await again.send({ type: AO3_HISTORY_IMPORT_MESSAGE, action: "tab_answer", token: "t", answer: null }, AO3_TAB),
    { wait: 10_000, reading: false });
  assert.deepEqual(await ask("tab_pause", AO3_TAB), { ok: false });
  assert.deepEqual(await ask("status", POPUP), { ok: false, error: "storage_read_failed", startable: true, web: false });
  delete w.store.readRun;
  assert.equal((await ask("status", POPUP)).view.status, "running");
});

test("the popup hears whether the AO3 page took up reading", async () => {
  let permitted = true;
  let answers = "started";
  const w = wiring({ scriptResult: (details) => (details.args?.length ? answers : [USER]), permitted: () => permitted });
  const send = (action) => w.send({ type: AO3_HISTORY_IMPORT_MESSAGE, action, tabId: TAB }, POPUP);
  assert.equal((await send("start")).reading, true);
  await send("pause");
  permitted = false;
  const refused = await send("resume");
  assert.deepEqual([refused.ok, refused.error, refused.view.status], [false, "no_site_access", "paused"]);
  permitted = true;
  w.store.failWrites = "full";
  const unsaved = await send("resume");
  assert.deepEqual([unsaved.view.status, unsaved.reading], ["paused", false]);
  w.store.failWrites = null;
  answers = null;
  assert.equal((await send("resume")).reading, false);
});

test("Pause works when the device can't save it", async () => {
  const w = wiring({ scriptResult: (details) => (details.args?.length ? "started" : [USER]) });
  await w.send({ type: AO3_HISTORY_IMPORT_MESSAGE, action: "start", tabId: TAB }, POPUP);
  w.store.failWrites = "full";
  const reply = await w.send({ type: AO3_HISTORY_IMPORT_MESSAGE, action: "tab_pause" }, AO3_TAB);
  assert.deepEqual([reply.stop, reply.view.status, reply.view.reason], [true, "paused", "paused_by_you"]);
  assert.equal((await w.history.tick(TAB)).stop, true);
});

test("the page is told when it's on Android", async () => {
  for (const os of ["android", "mac"]) {
    const w = wiring({ os, scriptResult: (details) => (details.args?.length ? "started" : [USER]) });
    await w.send({ type: AO3_HISTORY_IMPORT_MESSAGE, action: "start", tabId: TAB }, POPUP);
    assert.equal(w.scripts.find((details) => details.args?.[0] === AO3_HISTORY_IMPORT_MESSAGE).args[4], os === "android");
  }
});

const finishedRun = () => ({
  v: 1, runId: "r", account: ACCOUNT, user: USER, status: "finished", reason: "reached_last_page", tabId: TAB, nextPage: 2, totalPages: 1,
  lastPageDigest: null, inFlight: null, counts: { pages: 1, works: 1, later: 0, deleted: 0, unreadable: 0, repeats: 0 },
  timing: { startedAt: 0, finishedAt: 1, pausedAt: null, pausedMs: 0, dueAt: 0, gapMs: 6_000, lastKeptAt: null, keptGapMsTotal: 0, keptGapCount: 0 },
  retry: { consecutive: 0, code: null },
});

test("the bar's Review hands over and opens Trace from the AO3 tab", async () => {
  const handoffID = "00000000-0000-4000-8000-0000000000b1";
  const ready = { ok: true, state: "ready_to_open", handoffID, expiresAtMs: Date.now() + 60_000 };
  const w = wiring({ handOff: async (build) => { await build(); return ready; } });
  w.store.run = finishedRun();
  for (const kept of readHistoryPage(page([work(99800001)]), USER, 1).works) w.store.works.set(kept.id, kept);
  const reply = await w.send({ type: AO3_HISTORY_IMPORT_MESSAGE, action: "tab_review" }, AO3_TAB);
  assert.equal(reply.ok, true, JSON.stringify(reply));
  assert.deepEqual(w.opened, [["update", TAB, `traceauth://open?destination=history-import&handoff=${handoffID}`]],
    "the same hand-over as the popup's, opened from the AO3 tab");
  assert.equal(typeof reply.view.handedOffAt, "number");
  const status = await w.send({ type: AO3_HISTORY_IMPORT_MESSAGE, action: "status", tabId: TAB }, POPUP);
  assert.equal(status.view.handedOffAt, reply.view.handedOffAt, "the popup sees it was sent");
  const elsewhere = { ...AO3_TAB, url: "https://example.org/", tab: { id: 9, url: "https://example.org/" } };
  assert.equal(await w.send({ type: AO3_HISTORY_IMPORT_MESSAGE, action: "tab_review" }, elsewhere), undefined, "only from AO3");

  const popup = wiring({ handOff: async () => ready });
  popup.store.run = finishedRun();
  const fromPopup = await popup.send({ type: AO3_HISTORY_IMPORT_MESSAGE, action: "review", tabId: TAB }, POPUP);
  assert.equal(typeof fromPopup.view.handedOffAt, "number", "Review in Trace in the popup counts too");
  assert.deepEqual(popup.opened, [], "the popup opens Trace itself");

  const refused = wiring({ handOff: async () => ({ ok: false, error: "not_authenticated" }) });
  refused.store.run = finishedRun();
  const no = await refused.send({ type: AO3_HISTORY_IMPORT_MESSAGE, action: "tab_review" }, AO3_TAB);
  assert.deepEqual([no.ok, no.error, no.view.handedOffAt], [false, "not_authenticated", null]);
  assert.deepEqual(refused.opened, []);

  const stuck = wiring({ handOff: async () => ready, update: async () => { throw new Error("no"); } });
  stuck.store.run = finishedRun();
  const blocked = await stuck.send({ type: AO3_HISTORY_IMPORT_MESSAGE, action: "tab_review" }, AO3_TAB);
  assert.deepEqual([blocked.ok, blocked.error], [false, "history_handoff_unavailable"], "so the bar points at the toolbar button");

  const url = `https://www.tracefiction.test/import/history#handoff=${handoffID}`;
  const computer = wiring({ handOff: async () => ({ ok: true, state: "opened_on_web", handoffID, expiresAtMs: Date.now() + 60_000, url }) });
  computer.store.run = finishedRun();
  assert.equal((await computer.send({ type: AO3_HISTORY_IMPORT_MESSAGE, action: "tab_review" }, AO3_TAB)).ok, true);
  assert.deepEqual(computer.opened, [["create", url]], "on a computer, Trace's review page opens in a new tab");
});
