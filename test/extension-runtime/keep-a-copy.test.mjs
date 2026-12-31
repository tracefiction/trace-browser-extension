import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { JSDOM } from "jsdom";

import { PAGE_GAP_MS, RETRY_BASE_MS } from "../../.trace-build/extension-runtime/ao3-history-import.mjs";
import {
  AO3_ORIGIN,
  CHECK_EVERY_MS,
  CHECKED_KEEP_COUNT,
  CHECKED_KEEP_MS,
  COPY_FOLDER,
  DEFAULT_SETTINGS,
  FORMAT_OFF_MS,
  KEEP_A_COPY_MESSAGE,
  KeepACopy,
  MAX_HTML_BYTES,
  ao3HtmlDownload,
  adultNoticeChapter,
  classifyAnswer,
  copyFilename,
  formTriggerFor,
  greetedUser,
  isChapterIndex,
  isEpub,
  listPageURL,
  mayUseSession,
  readDownloadLink,
  readListPage,
  readWorkPage,
  MAX_ATTEMPTS,
  MAX_NAME_BYTES,
  PACE_GAP_MS,
  PACE_MIN_WORKS,
  RETRYABLE_SKIPS,
  WORK_PACE_MS,
  SETTLE_MAX_MS,
  SETTLE_RECHECK_MS,
  STOP_MAX_MS,
  LINK_MAX_AGE_MS,
  LOCKED_VERSION_BASE,
  lockedFileURL,
  lockedVersion,
  newState,
  readChapterIndex,
  STOP_MS,
  SWAP_AGAIN_MS,
  SWAP_LATER_MS,
  SWAP_MISSES_MAX,
  WINDOW_MAX_READS,
  PAUSE_MS,
  BUSY_FIRST_MS,
  BUSY_EVERY_MS,
  WIDE_GAP_MS,
  REFUSAL_MS,
  UNREADABLE_MS,
  MISSES_MAX,
  safeSegment,
} from "../../.trace-build/extension-runtime/keep-a-copy.mjs";
import { CLAIM_MS, fromOffscreenAnswer, offscreenFetcher, requestAO3, toOffscreenAnswer } from "../../.trace-build/extension-runtime/keep-a-copy-fetch.mjs";
import { JUST_LOADED_MS, cameFromLogin, justLoaded, reliableSender, signedInUser, tellsUser, watchForms } from "../../.trace-build/extension-runtime/keep-a-copy-page.mjs";
import { downloadPorts, installKeepACopy, isOurFile, offscreenKeeper, ownDownload, repeatedMessage } from "../../.trace-build/extension-runtime/keep-a-copy-runtime.mjs";
import { DESCRIPTION, FIREFOX_ID, HOMEPAGE_URL, ICON_SIZES, NAME, STORE_NAME, VERSION, keepACopyManifest, writeIcons } from "../../scripts/build-keep-a-copy.mjs";

const USER = "Sample_Reader";
const NOW = Date.parse("2026-10-29T10:00:00Z");

function workPage(id, { updatedAt = "1761700000", title = `Invented work ${id}`, chapters = "3/10", restricted = false, signedIn = true, formats = ["azw3", "epub", "mobi", "pdf", "html"] } = {}) {
  const link = (ext) => `\n          <li><a href="/downloads/${id}/Invented_work.${ext}?updated_at=${updatedAt}">${ext.toUpperCase()}</a></li>`;
  return `<html><body class="${signedIn ? "logged-in" : "logged-out"}"><ul id="greeting"><li class="dropdown"><a href="/users/${USER}">Hi, ${USER}!</a></li></ul>` +
    `<ul class="work navigation actions" role="menu"><li class="bookmark"><a class="bookmark_form_placement_open" href="#bookmark-form">Bookmark</a></li>` +
    `<li class="download"><noscript><h4 class="heading">Download</h4></noscript><button class="hidden">Download</button>\n      <ul class="expandable secondary">` +
    `${formats.map(link).join("")}\n      </ul>\n    </li>\n</ul>\n<!-- END navigation -->` +
    `<div class="wrapper"><dl class="work meta group"><dt class="fandom tags">Fandom:</dt><dd class="fandom tags"><ul class="commas"><li><a class="tag" href="/tags/x/works">Invented Lanterns</a></li></ul></dd>` +
    `<dt class="stats">Stats:</dt><dd class="stats"><dl class="stats"><dt class="chapters">Chapters:</dt><dd class="chapters">${chapters}</dd></dl></dd></dl></div>` +
    `<div class="preface group">\n  <h2 class="title heading">\n    ${restricted ? '<img alt="(Restricted)" title="Restricted" src="/images/lockblue.png" width="15" height="15" />\n    ' : ""}${title}\n  </h2>` +
    `\n  <h3 class="byline heading">\n    <a rel="author" href="/users/LucasLodge/pseuds/LucasLodge">Sample_Quill</a>\n  </h3></div></body></html>`;
}

function listRow(row) {
  const { id, updatedAt = "1761700000", chapters = "3/10", kind = "bookmark", restricted = false } = typeof row === "string" ? { id: row } : row;
  const [now, total] = chapters.split("/");
  const shown = Number(now) > 1 ? `<a href="/works/${id}/chapters/998000009">${now}</a>/${total}` : `${now}/${total}`;
  const open = kind === "bookmark"
    ? `<li id="bookmark_${id}00" class="bookmark blurb group work-${id} user-1" role="article">`
    : `<li id="work_${id}" class="reading work blurb group work-${id} user-2" role="article">`;
  return `${open}\n  <div class="header module">\n    <!-- updated_at=${updatedAt} -->\n    <h4 class="heading">\n      <a href="/works/${id}">Invented ${id}</a>\n      by\n      <!-- do not cache -->\n      <a rel="author" href="/users/LucasLodge/pseuds/LucasLodge">LucasLodge</a>\n      ${restricted ? '<img alt="(Restricted)" title="Restricted" src="/images/lockblue.png" width="15" height="15" />' : ""}\n    </h4>` +
    `\n    <h5 class="fandoms heading"><a class="tag" href="/tags/x/works">Invented Lanterns</a></h5>\n    <p class="datetime">3 days ago</p>\n  </div>` +
    `<dl class="stats"><dt class="words">Words:</dt><dd class="words">12,345</dd><dt class="chapters">Chapters:</dt><dd class="chapters">${shown}</dd></dl></li>`;
}

function listPage(rows, { next = false, kind = "bookmark" } = {}) {
  return `<ol class="bookmark index group">${rows.map((row) => listRow(typeof row === "string" ? { id: row, kind } : { kind, ...row })).join("")}</ol>` +
    `<h4 class="landmark heading">Pages Navigation</h4><ol class="pagination actions" role="navigation"><li class="previous"><span class="disabled">← Previous</span></li>` +
    `<li class="next">${next ? `<a href="/users/${USER}/bookmarks?page=2">Next →</a>` : `<span class="disabled">Next →</span>`}</li></ol>`;
}

function epub(size = 2_000) {
  const bytes = new Uint8Array(size);
  bytes.set([0x50, 0x4b, 0x03, 0x04]);
  bytes.set(new TextEncoder().encode("mimetypeapplication/epub+zip"), 30);
  return bytes;
}

const html = (url, text, status = 200, headers = {}) => ({
  kind: "response", status, url, contentType: "text/html; charset=utf-8", retryAfter: null, cfMitigated: null, text, ...headers,
});
const handles = new Map();
const handleOf = (url) => `blob:keep-a-copy/${handles.get(url) ?? handles.set(url, handles.size + 1).get(url)}`;
const file = (url, bytes, status = 200) => ({
  kind: "response", status, url, contentType: "application/epub+zip", retryAfter: null, cfMitigated: null,
  bytes: bytes.slice(0, 8_192), size: bytes.length, handle: handleOf(url),
});
const workURL = (id) => `${AO3_ORIGIN}/works/${id}?view_adult=true`;
const LOGIN_URL = `${AO3_ORIGIN}/users/login?restricted=true`;
const navigateURL = (id) => `${AO3_ORIGIN}/works/${id}/navigate`;

function chapterIndex(id, { chapters = [["998000101", "2026-10-01"]], title = `Invented work ${id}`, signedIn = true } = {}) {
  return `<html><body class="${signedIn ? "logged-in" : "logged-out"}"><div id="main" class="works-navigate region">` +
    `<h2 class="heading">Chapter Index for <a href="/works/${id}">${title}</a> by <a rel="author" href="/users/LucasLodge/pseuds/LucasLodge">Sample_Quill</a></h2>` +
    `<ol class="chapter index group" role="navigation">` +
    chapters.map(([cid, date], i) => `<li><a href="/works/${id}/chapters/${cid}">${i + 1}. Chapter ${i + 1}</a> <span class="datetime">(${date})</span></li>`).join("") +
    `</ol></div></body></html>`;
}
const dayOf = (date) => Date.parse(`${date}T00:00:00Z`) / 1_000;
const loginPage = () => html(LOGIN_URL, '<body class="logged-out"><form id="new_user" action="/users/login" method="post"></form></body>');

function signedOut(result) {
  if (result?.kind !== "response" || typeof result.text !== "string") return result;
  if (/<h2 class="title heading">\s*<img alt="\(Restricted\)"/.test(result.text)) return loginPage();
  return { ...result, text: result.text.replace('<body class="logged-in">', '<body class="logged-out">') };
}

function harness(answers = {}) {
  const box = { now: NOW, stored: undefined, saved: [], removed: [], released: [], requests: [], modes: [], fileModes: [], quiet: [], downloads: new Map() };
  let nextId = 1;
  const answer = async (url) => {
    box.requests.push(url);
    const value = answers[url];
    const result = typeof value === "function" ? value() : value;
    return result ?? html(url, "<h2>Error 404</h2>", 404);
  };
  box.ports = {
    clock: { now: () => box.now },
    random: () => 0,
    read: async () => structuredClone(box.stored),
    write: async (state) => { box.stored = structuredClone(state); },
    fetchPage: async (url, credentials) => {
      assert.ok(credentials === "omit" || !/\/works\/[0-9]+(?:[?#]|$|\/chapters\/)/.test(url), `${url} read signed in`);
      box.modes.push([url, credentials]);
      const result = await answer(url);
      return credentials === "omit" ? signedOut(result) : result;
    },
    fetchFile: async (url, credentials) => {
      box.fileModes.push([url, credentials]);
      return answer(url);
    },
    save: async (request) => {
      box.saved.push(request);
      const id = nextId++;
      box.downloads.set(id, "complete");
      return id;
    },
    settle: async (id) => ({ state: box.downloads.get(id) ?? "interrupted", filename: `/home/reader/Downloads/${box.saved[id - 1]?.filename}` }),
    release: (handle) => box.released.push(handle),
    remove: async (id) => { box.removed.push(id); },
    quiet: (on) => box.quiet.push(on),
  };
  box.engine = new KeepACopy(box.ports);
  box.drain = async (max = 50) => {
    for (let i = 0; i < max; i += 1) {
      const wait = await box.engine.tick();
      if (wait === null) return;
      box.now += wait;
    }
  };
  return box;
}

const epubLink = (id, updatedAt = "1761700000") => `${AO3_ORIGIN}/downloads/${id}/Invented_work.epub?updated_at=${updatedAt}`;

test("reads the Download menu on AO3's own hosts", () => {
  assert.deepEqual(readDownloadLink("/downloads/99800123/A_Title.epub?updated_at=1761700000"), {
    workId: "99800123", format: "epub", link: { url: epubLink("99800123").replace("Invented_work", "A_Title"), updatedAt: "1761700000" },
  });
  assert.equal(readDownloadLink("https://download.archiveofourown.org/downloads/99800009/T.pdf?updated_at=1&amp;x=1")?.format, "pdf");
  assert.equal(readDownloadLink("https://example.org/downloads/99800009/T.epub?updated_at=1"), null);
  assert.equal(readDownloadLink("http://archiveofourown.org/downloads/99800009/T.epub?updated_at=1"), null);
  assert.equal(readDownloadLink("/downloads/99800009/T.exe?updated_at=1"), null);
  assert.equal(readDownloadLink("/downloads/99800009/T.epub"), null);
});

test("reads a work page's metadata and every format", () => {
  const page = readWorkPage(workPage("99800123", { title: "Lanterns &amp; Tide" }));
  assert.equal(page.workId, "99800123");
  assert.equal(page.title, "Lanterns & Tide");
  assert.equal(page.author, "Sample_Quill");
  assert.equal(page.fandom, "Invented Lanterns");
  assert.equal(page.complete, false);
  assert.deepEqual(Object.keys(page.downloads).sort(), ["azw3", "epub", "html", "mobi", "pdf"]);
  assert.equal(readWorkPage(workPage("99800005", { chapters: "10/10" })).complete, true);
  assert.equal(readWorkPage(workPage("99800005", { chapters: "4/?" })).complete, false);
  const locked = readWorkPage(workPage("99800005", { title: "Locked", restricted: true }));
  assert.equal(locked.title, "Locked");
  assert.equal(locked.restricted, true);
  assert.equal(readWorkPage(workPage("99800005")).restricted, false);
  const older = '<li class="download" aria-haspopup="true">\n      <a href="#">Download</a>\n      <ul class="expandable secondary">\n' +
    '          <li><a href="/downloads/99804242/An%20Invented%20Tale.epub?updated_at=1515000000">EPUB</a></li>\n      </ul>\n    </li>';
  assert.deepEqual(readWorkPage(older).downloads.epub, { url: `${AO3_ORIGIN}/downloads/99804242/An%20Invented%20Tale.epub?updated_at=1515000000`, updatedAt: "1515000000" });
  assert.equal(readWorkPage("<html>no menu</html>"), null);
  const notes = '<div class="notes module"><a href="/downloads/99800999/Other.epub?updated_at=5">another work</a></div>';
  assert.equal(readWorkPage(notes + workPage("99800005")).workId, "99800005");
  assert.equal(readWorkPage(notes), null);
});

test("reads the reader's lists and their next page", () => {
  const read = readListPage(listPage(["99800011", { id: "99800012", updatedAt: "1761800000", chapters: "10/10" }, "99800011"], { next: true }), "bookmarks");
  assert.deepEqual(read.works, [
    { workId: "99800011", updatedAt: "1761700000", complete: false, restricted: false, fandom: "Invented Lanterns" },
    { workId: "99800012", updatedAt: "1761800000", complete: true, restricted: false, fandom: "Invented Lanterns" },
  ]);
  assert.equal(read.next, true);
  const later = readListPage(listPage([{ id: "99800021", chapters: "1/1" }], { kind: "reading" }), "later");
  assert.deepEqual(later, { works: [{ workId: "99800021", updatedAt: "1761700000", complete: true, restricted: false, fandom: "Invented Lanterns" }], next: false });
  assert.equal(readListPage(listPage([{ id: "99800022", restricted: true }]), "bookmarks").works[0].restricted, true);
  const bare = listRow("99800041").replace(/<h5[\s\S]*?<\/h5>/, "");
  assert.equal("fandom" in readListPage(bare, "bookmarks").works[0], false);
  const injected = listRow("99800042").replace("<dl class=\"stats\">", '<blockquote class="userstuff summary"><ul><li class="blurb"><h4 class="heading"><a href="/works/99800043">x</a></h4>' +
    '<h5 class="fandoms"><a class="tag">../../Evil</a></h5></li></ul></blockquote><dl class="stats">') + listRow("99800043").replace("Invented Lanterns", "Six real");
  assert.deepEqual(readListPage(injected, "bookmarks").works.map((work) => [work.workId, work.fandom]), [["99800042", "Invented Lanterns"], ["99800043", "Six real"]]);
  const handMade = '<li class="bookmark blurb group"><div class="header module"><h4 class="heading"><a href="/works/99800005">T</a></h4><h5 class="fandoms heading"><a class="tag">Real</a></h5></div>' +
    '<blockquote class="userstuff summary"><ul><li class="blurb"><h4 class="heading"><a href="/works/99800006">x</a></h4><h5 class="fandoms"><a class="tag">../../Evil</a></h5></li></ul></blockquote></li>' +
    '<li id="bookmark_9980000001" class="bookmark blurb group"><div class="header module"><h4 class="heading"><a href="/works/99800006">T</a></h4><h5 class="fandoms heading"><a class="tag">Six real</a></h5></div></li>';
  assert.deepEqual(readListPage(handMade, "bookmarks").works.map((work) => [work.workId, work.fandom]), [["99800005", "Real"], ["99800006", "Six real"]]);
  const summary = listRow({ id: "99800044", chapters: "3/10" }).replace("<dl class=\"stats\">", '<blockquote class="userstuff summary"><blockquote><p>q</p></blockquote>' +
    '<dl class="stats"><dd class="chapters">1/1</dd></dl></blockquote><dl class="stats">');
  assert.equal(readListPage(summary, "bookmarks").works[0].complete, false);
  assert.equal(readListPage(listRow({ id: "99800045", chapters: "10/10" }).replace("<dl class=\"stats\">", '<blockquote class="userstuff summary"><p>s</p></blockquote><dl class="stats">'), "bookmarks").works[0].complete, true);
  const own = listRow("99800031").replace('<h4 class="heading">', '<h4 class="heading"><span class="status">Anonymous:</span>');
  assert.equal(readListPage(own, "bookmarks").works[0].workId, "99800031");
  const subscriptions = readListPage('<dl class="subscription index group">\n    <dt>\n          <a href="/works/99800077">A</a>\n          (Work)\n          by <a rel="author" href="/users/B/pseuds/B">B</a>\n    </dt>' +
    '<dd><form action="/users/R/subscriptions/5" method="post"></form></dd><dt>\n Hidden (Work)\n</dt><dt>\n <a href="/series/9980003">S</a>\n</dt></dl>' +
    '<ol class="pagination actions"><li class="next" title="next"><a href="/users/R/subscriptions?page=2&amp;type=works">Next →</a></li></ol>', "subscriptions");
  assert.deepEqual(subscriptions.works.map((w) => w.workId), ["99800077"]);
  assert.equal(subscriptions.next, true);
  assert.equal(listPageURL(USER, "later", 2), `${AO3_ORIGIN}/users/${USER}/readings?show=to-read&page=2`);
});

test("knows the forms that keep a work, by where they post", () => {
  assert.equal(formTriggerFor("/works/99800123/bookmarks"), "bookmark");
  assert.equal(formTriggerFor("/collections/lanterns/works/99800123/bookmarks"), "bookmark");
  assert.equal(formTriggerFor("/works/99800123/mark_for_later"), "later");
  assert.equal(formTriggerFor("/works/99800123/mark_as_read"), null);
  assert.equal(formTriggerFor("/kudos"), "kudos");
  assert.equal(formTriggerFor(`/users/${USER}/subscriptions`), "subscribe");
  assert.equal(formTriggerFor(`/users/${USER}/subscriptions/55`), null);
  assert.equal(formTriggerFor("/bookmarks/9980000009"), null);
});

test("accepts only a real EPUB", () => {
  const url = epubLink("99800001");
  assert.equal(isEpub(epub()), true);
  assert.equal(isEpub(new TextEncoder().encode("<html>Just a moment</html>")), false);
  assert.deepEqual(classifyAnswer(file(url, epub()), "epub", NOW), { kind: "ok" });
  assert.deepEqual(classifyAnswer(file(url, new Uint8Array(100)), "epub", NOW), { kind: "skip", code: "not_a_file" });
  const challenge = { ...file(url, new TextEncoder().encode("<title>Just a moment...</title>")), contentType: "text/html" };
  assert.equal(classifyAnswer(challenge, "epub", NOW).code, "challenge");
  assert.equal(classifyAnswer({ ...file(url, epub()), cfMitigated: "challenge" }, "epub", NOW).code, "challenge");
  assert.equal(classifyAnswer(file(url, new Uint8Array(0), 418), "epub", NOW).code, "forbidden");
  assert.equal(classifyAnswer(html(url, "Forbidden", 403), "page", NOW).code, "forbidden");
  assert.equal(classifyAnswer(file("https://example.org/x.epub", epub()), "epub", NOW).kind, "retry");
  assert.deepEqual(classifyAnswer({ kind: "failed", code: "too_large" }, "epub", NOW), { kind: "skip", code: "too_large" });
  assert.deepEqual(classifyAnswer(file(url, epub(), 500), "epub", NOW), { kind: "skip", code: "http_error" });
});

test("retries 429, 445 and 5xx and skips gone or sign-in pages", () => {
  const url = workURL("99800001");
  assert.deepEqual(classifyAnswer(html(url, "", 429, { retryAfter: "120" }), "page", NOW), { kind: "retry", waitMs: 120_000 });
  assert.deepEqual(classifyAnswer(html(url, "", 503), "page", NOW), { kind: "retry", waitMs: null, server: true });
  assert.deepEqual(classifyAnswer({ ...html(url, "Retry later\n", 429, { retryAfter: "300" }), contentType: "text/plain" }, "page", NOW), { kind: "retry", waitMs: 300_000 });
  assert.equal(classifyAnswer(html(url, "Error 445", 445), "page", NOW).kind, "retry");
  assert.equal(classifyAnswer(html(url, "", 502), "page", NOW).kind, "retry");
  assert.deepEqual(classifyAnswer(html(url, "", 500), "page", NOW), { kind: "skip", code: "http_error" });
  assert.deepEqual(classifyAnswer(html(url, "<p>Retry later, she said.</p>"), "page", NOW), { kind: "ok" });
  assert.deepEqual(classifyAnswer(html(`${AO3_ORIGIN}/works/99800001`, "<html>work</html>"), "epub", NOW), { kind: "skip", code: "no_download" });
  assert.equal(classifyAnswer(html(url, "<h2>Error 403</h2>", 403), "page", NOW).code, "forbidden");
  assert.deepEqual(classifyAnswer({ kind: "failed", code: "network" }, "page", NOW).kind, "retry");
  assert.deepEqual(classifyAnswer(html(url, "", 404), "page", NOW), { kind: "skip", code: "gone" });
  assert.deepEqual(classifyAnswer(loginPage(), "page", NOW), { kind: "skip", code: "needs_sign_in" });
  assert.deepEqual(classifyAnswer(loginPage(), "epub", NOW), { kind: "skip", code: "needs_sign_in" });
  assert.deepEqual(classifyAnswer(html(`${AO3_ORIGIN}/users/login?return_to=%2Fworks%2F99800001`, "<form action=\"/users/login\"></form>"), "page", NOW), { kind: "skip", code: "no_download" });
  const loggedOut = '<body class="logged-out"><form action="/users/login" method="post"></form><h2 class="title heading">A work</h2></body>';
  assert.deepEqual(classifyAnswer(html(url, loggedOut), "page", NOW), { kind: "skip", code: "needs_sign_in" });
  assert.deepEqual(classifyAnswer(html(url, loggedOut, 403), "page", NOW), { kind: "skip", code: "needs_sign_in" });
  assert.equal(classifyAnswer(html(url, loggedOut, 403), "epub", NOW).code, "forbidden");
  const list = listPageURL(USER, "later", 1);
  assert.deepEqual(classifyAnswer(html(list, loggedOut), "session", NOW), { kind: "skip", code: "needs_sign_in" });
  assert.deepEqual(classifyAnswer(html(list, loggedOut, 403), "session", NOW), { kind: "skip", code: "needs_sign_in" });
  assert.deepEqual(classifyAnswer(html(list, listPage([])), "session", NOW), { kind: "ok" });
});

test("builds file names that are safe everywhere", () => {
  assert.equal(copyFilename({ workId: "99800123", title: "Lanterns: A/B?", author: "LucasLodge", fandom: "Invented <Lanterns>" }, "epub"),
    `${COPY_FOLDER}/Invented -Lanterns-/Lanterns- A-B- – LucasLodge (99800123).epub`);
  assert.equal(safeSegment("CON", 10, "x"), "_CON");
  assert.equal(safeSegment("con.txt", 10, "x"), "_con.txt");
  assert.equal(safeSegment("Clock$", 10, "x"), "_Clock$");
  assert.equal(safeSegment("Thumbs.db", 20, "x"), "_Thumbs.db");
  assert.equal(safeSegment("Hotel.local", 20, "x"), "Hotel-local");
  assert.equal(safeSegment("Fan.LNK", 20, "x"), "Fan-LNK");
  assert.equal(safeSegment("Odd.{clsid}", 20, "x"), "Odd-{clsid}");
  assert.equal(safeSegment("Tide\u200b\u202eRev\u0007", 20, "x"), "TideRev");
  assert.equal(safeSegment("...hidden. ", 20, "x"), "hidden");
  assert.equal(safeSegment("   ", 20, "Untitled"), "Untitled");
  assert.equal([...safeSegment("é".repeat(200), 80, "x")].length, 40);
  const long = copyFilename({ workId: "123456789", title: "長".repeat(300), author: "A".repeat(300), fandom: "F" }, "epub", "updated 2026-10-29 1000");
  const name = long.split("/").at(-1);
  assert.ok(new TextEncoder().encode(name).length <= MAX_NAME_BYTES);
  assert.match(name, / \(123456789\) \(updated 2026-10-29 1000\)\.epub$/);
  assert.equal(copyFilename({ workId: "99800001", title: "T", author: "A", fandom: "F" }, "pdf", "updated 2026-10-29 1000"), `${COPY_FOLDER}/F/T – A (99800001) (updated 2026-10-29 1000).pdf`);
});

test("a bookmark saves one file from the page's own link", async () => {
  const box = harness({ [epubLink("99800123")]: file(epubLink("99800123"), epub()) });
  await box.engine.notePage(readWorkPage(workPage("99800123")), "bookmark");
  await box.drain();
  assert.deepEqual(box.requests, [epubLink("99800123")]);
  assert.equal(box.saved.length, 1);
  assert.equal(box.saved[0].filename, `${COPY_FOLDER}/Invented Lanterns/Invented work 99800123 – Sample_Quill (99800123).epub`);
  await box.engine.notePage(readWorkPage(workPage("99800123")), "visit");
  await box.drain();
  assert.equal(box.requests.length, 1);
  const view = await box.engine.view();
  assert.equal(view.kept, 1);
  assert.equal(view.withCopy, 1);
});

test("a visit keeps nothing new unless Every work I open is on", async () => {
  const box = harness();
  await box.engine.notePage(readWorkPage(workPage("99800005")), "visit");
  assert.equal((await box.engine.view()).kept, 0);
  await box.engine.updateSettings({ triggers: { open: true } });
  await box.engine.notePage(readWorkPage(workPage("99800005")), "visit");
  assert.equal((await box.engine.view()).kept, 1);
  await box.engine.updateSettings({ triggers: { kudos: false } });
  await box.engine.notePage(readWorkPage(workPage("99800006")), "kudos");
  assert.equal((await box.engine.view()).kept, 1);
});

test("an update replaces the file even under a new title", async () => {
  const box = harness({
    [epubLink("99800123")]: file(epubLink("99800123"), epub(2_000)),
    [epubLink("99800123", "1761800000")]: file(epubLink("99800123", "1761800000"), epub(2_400)),
  });
  await box.engine.notePage(readWorkPage(workPage("99800123")), "bookmark");
  await box.drain();
  await box.engine.notePage(readWorkPage(workPage("99800123", { updatedAt: "1761800000", title: "Renamed" })), "visit");
  await box.drain();
  assert.equal(box.saved.length, 2);
  assert.match(box.saved[1].filename, /\/Renamed – /);
  assert.deepEqual(box.removed, [1]);
});

test("a much shorter version is saved dated beside the old file", async () => {
  const box = harness({
    [epubLink("99800123")]: file(epubLink("99800123"), epub(10_000)),
    [epubLink("99800123", "1761800000")]: file(epubLink("99800123", "1761800000"), epub(7_000)),
  });
  await box.engine.notePage(readWorkPage(workPage("99800123")), "bookmark");
  await box.drain();
  await box.engine.notePage(readWorkPage(workPage("99800123", { updatedAt: "1761800000" })), "visit");
  await box.drain();
  assert.deepEqual(box.removed, []);
  assert.match(box.saved[1].filename, /\(99800123\) \(updated 2026-10-29 1000\)\.epub$/);
  assert.equal(box.saved[1].conflict, "uniquify");
  assert.deepEqual(box.stored.works["99800123"].setAside, [box.saved[0].filename]);
});

test("a backup reads lists, then pages, then files, 6 to 7 s apart", async () => {
  const answers = {
    [listPageURL(USER, "bookmarks", 1)]: html(listPageURL(USER, "bookmarks", 1), listPage(["99800011"], { next: true })),
    [listPageURL(USER, "bookmarks", 2)]: html(listPageURL(USER, "bookmarks", 2), listPage(["99800012"])),
    [listPageURL(USER, "later", 1)]: html(listPageURL(USER, "later", 1), listPage([])),
    [listPageURL(USER, "subscriptions", 1)]: html(listPageURL(USER, "subscriptions", 1), ""),
  };
  for (const id of ["99800011", "99800012"]) {
    answers[workURL(id)] = html(workURL(id), workPage(id));
    answers[epubLink(id)] = file(epubLink(id), epub());
  }
  const box = harness(answers);
  assert.equal(await box.engine.startBackup(), "no_user");
  await box.engine.noteUser(USER);
  assert.equal(await box.engine.startBackup(), "started");
  const times = [];
  const fetchPage = box.ports.fetchPage;
  box.ports.fetchPage = box.ports.fetchFile = async (url, credentials) => { times.push(box.now); return fetchPage(url, credentials); };
  await box.drain();
  assert.equal(box.saved.length, 2);
  assert.equal(box.requests.length, 8);
  for (let i = 1; i < times.length; i += 1) assert.ok(times[i] - times[i - 1] >= PAGE_GAP_MS);
  const view = await box.engine.view();
  assert.equal(view.run.status, "finished");
  assert.equal(view.run.found, 2);
  assert.equal(box.quiet[0], true);
  assert.equal(box.quiet.at(-1), false);
});

test("the queue resumes in a new background from storage", async () => {
  const box = harness({ [epubLink("99800009")]: file(epubLink("99800009"), epub()) });
  box.ports.fetchFile = async () => ({ kind: "failed", code: "network" });
  await box.engine.notePage(readWorkPage(workPage("99800009")), "bookmark");
  await box.engine.tick();
  assert.equal(box.stored.queue.length, 1);
  box.ports.fetchFile = async (url) => file(url, epub());
  const again = new KeepACopy(box.ports);
  box.engine = again;
  box.now += 60_000;
  await box.drain();
  assert.equal(box.saved.length, 1);
  assert.equal(box.stored.queue.length, 0);
});

test("429s wait 20 s then a minute, never stop, a 403 stops at once", async () => {
  const box = harness({ [workURL("99800009")]: html(workURL("99800009"), "slow down", 429), [epubLink("99800009")]: file(epubLink("99800009"), new Uint8Array(0), 429) });
  await box.engine.notePage(readWorkPage(workPage("99800009")), "bookmark");
  const waits = [];
  for (let i = 0; i < 5; i += 1) {
    const wait = await box.engine.tick();
    waits.push(wait);
    box.now += wait;
  }
  assert.deepEqual(waits, [BUSY_FIRST_MS, BUSY_EVERY_MS, BUSY_EVERY_MS, BUSY_EVERY_MS, BUSY_EVERY_MS]);
  assert.equal(box.stored.pacer.stopped, null);
  assert.equal(box.stored.pacer.failures ?? 0, 0);
  assert.equal(box.saved.length, 0);

  const refused = harness({ [epubLink("99800009")]: { ...file(epubLink("99800009"), new Uint8Array(0), 403), retryAfter: String(48 * 3600) } });
  await refused.engine.notePage(readWorkPage(workPage("99800009")), "bookmark");
  assert.equal(await refused.engine.tick(), STOP_MAX_MS);
  assert.equal((await refused.engine.view()).stopped.code, "forbidden");
  assert.equal(refused.requests.length, 1);
});

test("after a 429 the gap widens to 12 s, for ten good answers", async () => {
  let busy = true;
  const box = harness({
    [workURL("99800001")]: () => (busy ? html(workURL("99800001"), "slow down", 429) : html(workURL("99800001"), workPage("99800001"))),
    [epubLink("99800001")]: file(epubLink("99800001"), epub()),
  });
  await box.engine.noteWork("99800001", "bookmark");
  box.now += await box.engine.tick();
  busy = false;
  assert.equal(await box.engine.tick(), WIDE_GAP_MS);
  assert.equal(box.stored.pacer.widenLeft, 9);
});

test("weekly check queues unfinished works whose updated_at moved", async () => {
  const box = harness({
    [epubLink("99800011")]: file(epubLink("99800011"), epub()),
    [epubLink("99800012")]: file(epubLink("99800012"), epub()),
  });
  await box.engine.noteUser(USER);
  await box.engine.notePage(readWorkPage(workPage("99800011")), "bookmark");
  await box.engine.notePage(readWorkPage(workPage("99800012", { chapters: "10/10" })), "bookmark");
  await box.drain();
  await box.engine.updateSettings({ weeklyCheck: true });
  box.now += CHECK_EVERY_MS;
  box.ports.fetchPage = async (url) => {
    box.requests.push(url);
    if (url === listPageURL(USER, "bookmarks", 1)) {
      return html(url, listPage([{ id: "99800011", updatedAt: "1761800000" }, { id: "99800012", updatedAt: "1761800000", chapters: "10/10" }, "99800013", { id: "99800014" }]));
    }
    if (url === workURL("99800011")) return html(url, workPage("99800011", { updatedAt: "1761800000" }));
    return html(url, listPage([]));
  };
  box.ports.fetchFile = async (url) => { box.requests.push(url); return file(url, epub(2_200)); };
  const started = box.now;
  await box.drain();
  assert.ok(box.now - started >= 3 * 30_000);
  assert.equal(box.saved.length, 3);
  assert.deepEqual(box.requests.slice(2), [listPageURL(USER, "bookmarks", 1), listPageURL(USER, "later", 1), workURL("99800011"), epubLink("99800011", "1761800000")]);
  assert.equal(box.stored.works["99800013"], undefined);
});

test("a throwing save is retried MAX_ATTEMPTS times, then skipped", async () => {
  const box = harness({ [epubLink("99800001")]: file(epubLink("99800001"), epub()) });
  const gets = [];
  box.ports.fetchFile = async (url) => {
    gets.push(box.stored.queue[0].attempts);
    return file(url, epub());
  };
  box.ports.save = async () => { throw new Error("Invalid filename"); };
  await box.engine.notePage(readWorkPage(workPage("99800001")), "bookmark");
  const waits = [];
  for (let i = 0; i < 6; i += 1) {
    const wait = await box.engine.tick();
    if (wait === null) break;
    waits.push(wait);
    box.now += wait;
  }
  assert.deepEqual(gets, [1, 2, 3]);
  assert.deepEqual(waits.slice(0, 3), [RETRY_BASE_MS, RETRY_BASE_MS * 2, STOP_MS]);
  assert.equal(box.stored.works["99800001"].skipped, "save_failed");
  assert.equal(box.stored.queue.length, 0);
  assert.deepEqual((await box.engine.view()).skipped, { save_failed: 1 });
  assert.equal(box.released.length, 3);
});

test("an interrupted request is not retried at once or forever", async () => {
  const box = harness();
  box.ports.fetchFile = async () => new Promise(() => {});
  await box.engine.notePage(readWorkPage(workPage("99800001")), "bookmark");
  for (let i = 0; i < MAX_ATTEMPTS; i += 1) {
    void box.engine.tick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const again = new KeepACopy(box.ports);
    box.engine = again;
    assert.ok(box.stored.pacer.dueAt > box.now);
    box.now = box.stored.pacer.dueAt;
  }
  await box.engine.tick();
  assert.equal(box.stored.works["99800001"].skipped, "failed");
});

test("a wrong file is skipped, a changed format re-reads the page", async () => {
  const box = harness({
    [epubLink("99800001")]: file(epubLink("99800001"), new Uint8Array(500)),
    [epubLink("99800002")]: file(epubLink("99800002"), epub()),
  });
  await box.engine.notePage(readWorkPage(workPage("99800001")), "bookmark");
  await box.engine.notePage(readWorkPage(workPage("99800002")), "bookmark");
  await box.drain();
  assert.equal(box.stored.works["99800001"].skipped, "not_a_file");
  assert.equal(box.saved.length, 1);
  assert.equal((await box.engine.view()).stopped, null);

  const pdf = `${AO3_ORIGIN}/downloads/99800003/Invented_work.pdf?updated_at=1761700000`;
  const switched = harness({ [workURL("99800003")]: html(workURL("99800003"), workPage("99800003")), [pdf]: { ...file(pdf, new TextEncoder().encode("%PDF-1.7 ...")), contentType: "application/pdf" } });
  await switched.engine.notePage(readWorkPage(workPage("99800003")), "bookmark");
  await switched.engine.updateSettings({ format: "pdf" });
  await switched.drain();
  assert.deepEqual(switched.requests, [workURL("99800003"), pdf]);
  assert.equal(switched.saved[0].format, "pdf");
});

test("a save is tracked by URL and keeps the browser's id", async () => {
  const box = harness({ [epubLink("99800001")]: file(epubLink("99800001"), epub()) });
  const asked = [];
  box.ports.settle = async (id, handle) => {
    asked.push([id, handle]);
    return { state: "complete", filename: "/home/reader/Downloads/x.epub", downloadId: 9 };
  };
  await box.engine.notePage(readWorkPage(workPage("99800001")), "bookmark");
  await box.drain();
  assert.deepEqual(asked, [[1, box.saved[0].handle]]);
  assert.equal(box.stored.works["99800001"].copy.downloadId, 9);
});

test("an out-of-range character reference reads as U+FFFD", () => {
  const page = workPage("99800001").replace("Invented work 99800001", "A&#x110000;B&#1114112;C");
  assert.match(readWorkPage(page).title, /^A\uFFFDB\uFFFDC/);
});

test("the old file goes only after the new one completes", async () => {
  const box = harness({
    [epubLink("99800001")]: file(epubLink("99800001"), epub()),
    [epubLink("99800001", "2")]: file(epubLink("99800001", "2"), epub()),
    [epubLink("99800001", "3")]: file(epubLink("99800001", "3"), epub()),
  });
  const cancelled = [];
  box.ports.cancel = async (id, handle) => { cancelled.push([id, handle]); };
  await box.engine.notePage(readWorkPage(workPage("99800001")), "bookmark");
  await box.drain();
  const first = box.stored.works["99800001"].copy;
  const save = box.ports.save;
  box.ports.save = async (request) => {
    const id = await save(request);
    box.downloads.set(id, "in_progress");
    return id;
  };
  await box.engine.notePage(readWorkPage(workPage("99800001", { updatedAt: "2", title: "Renamed" })), "visit");
  await box.engine.tick();
  assert.equal(box.stored.pending.downloadId, 2);
  box.engine = new KeepACopy(box.ports);
  assert.equal(await box.engine.tick(), 2_000);
  assert.deepEqual(box.removed, []);
  box.downloads.set(2, "complete");
  await box.engine.tick();
  assert.deepEqual(box.removed, [1]);
  assert.equal(box.stored.works["99800001"].copy.updatedAt, "2");
  assert.equal(box.stored.works["99800001"].copy.path, `/home/reader/Downloads/${box.saved[1].filename}`);

  await box.engine.notePage(readWorkPage(workPage("99800001", { updatedAt: "3", title: "Again" })), "visit");
  box.ports.save = async (request) => {
    const id = await save(request);
    box.downloads.set(id, "interrupted");
    return id;
  };
  await box.drain(4);
  assert.ok(cancelled.some(([id, handle]) => id === 3 && handle === box.saved[2].handle), `given up: ${JSON.stringify(cancelled)}`);
  assert.equal(cancelled.some(([id]) => id === 1 || id === 2), false, "a save that completed is never given up");
  assert.deepEqual(box.removed, [1]);
  assert.equal(box.stored.works["99800001"].copy.updatedAt, "2");
  assert.notEqual(first.downloadId, box.stored.works["99800001"].copy.downloadId);
});

test("two shorter versions in a day get different names", async () => {
  const answers = {};
  for (const [at, size] of [["1", 10_000], ["2", 7_000], ["3", 4_000]]) answers[epubLink("99800001", at)] = file(epubLink("99800001", at), epub(size));
  const box = harness(answers);
  for (const at of ["1", "2", "3"]) {
    await box.engine.notePage(readWorkPage(workPage("99800001", { updatedAt: at })), at === "1" ? "bookmark" : "visit");
    await box.drain();
  }
  const names = box.saved.map((saved) => saved.filename);
  assert.equal(new Set(names).size, 3);
  assert.deepEqual(box.saved.map((saved) => saved.conflict), ["overwrite", "uniquify", "uniquify"]);
  assert.deepEqual(box.stored.works["99800001"].setAside, names.slice(0, 2));
  assert.deepEqual(box.removed, []);
});

test("download bubble is hidden while a file saves and while a backup runs", async () => {
  const box = harness({ [epubLink("99800001")]: file(epubLink("99800001"), epub()), [epubLink("99800002")]: file(epubLink("99800002"), epub()) });
  const hiddenWhenSaved = [];
  const save = box.ports.save;
  box.ports.save = async (request) => { hiddenWhenSaved.push(box.quiet.at(-1)); return save(request); };
  await box.engine.notePage(readWorkPage(workPage("99800001")), "bookmark");
  await box.engine.notePage(readWorkPage(workPage("99800002")), "bookmark");
  await box.drain();
  assert.deepEqual(hiddenWhenSaved, [true, true]);
  assert.deepEqual(box.quiet, [true, false, true, false]);
  box.quiet.length = 0;
  await box.engine.noteUser(USER);
  box.ports.fetchPage = async (url) => html(url, listPage(["99800007"], { next: true }));
  await box.engine.startBackup();
  await box.engine.tick();
  assert.deepEqual(box.quiet, [true]);
  await box.engine.updateSettings({ enabled: false });
  assert.deepEqual(box.quiet, [true, false]);
  await box.engine.updateSettings({ enabled: true });
  box.now += 60_000;
  box.ports.fetchPage = async (url) => html(url, "Forbidden", 403);
  await box.engine.tick();
  assert.deepEqual(box.quiet, [true, false, true, false]);
});

test("download bubble comes back seconds after a file is saved, not when the next story is due", async () => {
  const box = harness({ [epubLink("99800001")]: file(epubLink("99800001"), epub()) });
  await box.engine.notePage(readWorkPage(workPage("99800001")), "bookmark");
  let wait = await box.engine.tick();
  while (box.saved.length === 0) {
    box.now += wait;
    wait = await box.engine.tick();
  }
  assert.equal(box.quiet.at(-1), true);
  assert.ok(wait <= SETTLE_RECHECK_MS, `next look at the saved file in ${wait} ms`);
  box.now += wait;
  await box.engine.tick();
  assert.equal(box.stored.pending, null);
  assert.equal(box.quiet.at(-1), false);
});

test("download bubble comes back when a file can't be saved or the extension is turned off mid-save", async () => {
  const box = harness({ [epubLink("99800001")]: file(epubLink("99800001"), epub()), [epubLink("99800002")]: file(epubLink("99800002"), epub()) });
  const save = box.ports.save;
  box.ports.save = async () => { throw new Error("disk"); };
  await box.engine.notePage(readWorkPage(workPage("99800001")), "bookmark");
  await box.engine.tick();
  assert.deepEqual(box.quiet, [true, false]);
  box.ports.save = save;
  box.now += 60_000;
  await box.engine.notePage(readWorkPage(workPage("99800002")), "bookmark");
  while (box.stored.pending == null) {
    box.now += 60_000;
    await box.engine.tick();
  }
  assert.equal(box.quiet.at(-1), true);
  await box.engine.updateSettings({ enabled: false });
  assert.equal(box.quiet.at(-1), false);
});

test("the popup view answers mid-request and writes nothing", async () => {
  const box = harness();
  let answer;
  box.ports.fetchFile = () => new Promise((resolve) => { answer = resolve; });
  await box.engine.notePage(readWorkPage(workPage("99800001")), "bookmark");
  const ticking = box.engine.tick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  let writes = 0;
  const write = box.ports.write;
  box.ports.write = async (state) => { writes += 1; return write(state); };
  assert.equal((await box.engine.view()).waiting, 1);
  assert.equal(writes, 0);
  answer(file(epubLink("99800001"), epub()));
  await ticking;
});

test("an old file is removed only if still ours at its stored name", () => {
  const item = { id: 4, filename: "C:\\Users\\r\\Downloads\\AO3\\F\\T – A (99800001).epub", state: "complete", byExtensionId: "ext" };
  assert.equal(isOurFile(item, "ext", "AO3/F/T – A (99800001).epub"), true);
  assert.equal(isOurFile({ ...item, byExtensionId: "other" }, "ext", "AO3/F/T – A (99800001).epub"), false);
  assert.equal(isOurFile(item, "ext", "AO3/F/Other (99800002).epub"), false);
  assert.equal(isOurFile(undefined, "ext", "AO3/F/T – A (99800001).epub"), false);
  const { byExtensionId, ...firefox } = item;
  assert.equal(isOurFile(firefox, "ext", "AO3/F/T – A (99800001).epub"), true);
});

test("file bytes cross to and from the offscreen document intact", () => {
  const fetched = file(epubLink("99800001"), epub());
  const back = fromOffscreenAnswer(JSON.parse(JSON.stringify(toOffscreenAnswer(fetched))));
  assert.deepEqual(back, fetched);
  assert.equal(isEpub(back.bytes), true);
});

test("offscreen fetches one file at a time and joins repeats", async () => {
  const timers = [];
  const revoked = [];
  let alive = 0;
  let finish;
  const fetcher = offscreenFetcher({
    fetchFile: () => new Promise((resolve) => { finish = resolve; }),
    revoke: (handle) => revoked.push(handle),
    keepAlive: () => { alive += 1; return () => { alive -= 1; }; },
    setTimer: (run, ms) => { timers.push({ run, ms, cleared: false }); return timers.length - 1; },
    clearTimer: (at) => { timers[at].cleared = true; },
  });
  const first = fetcher.fetch(epubLink("99800001"));
  const again = fetcher.fetch(epubLink("99800001"));
  assert.deepEqual(await fetcher.fetch(epubLink("99800002")), { kind: "failed", code: "busy" });
  assert.equal(alive, 1);
  finish(file(epubLink("99800001"), epub()));
  const [a, b] = await Promise.all([first, again]);
  assert.equal(a.handle, b.handle);
  assert.equal(alive, 0);
  assert.equal(timers[0].ms, CLAIM_MS);
  timers[0].run();
  assert.deepEqual(revoked, [a.handle]);

  const claimed = fetcher.fetch(epubLink("99800003"));
  finish(file(epubLink("99800003"), epub()));
  fetcher.claim((await claimed).handle);
  assert.equal(timers[1].cleared, true);
  assert.equal(classifyAnswer({ kind: "failed", code: "busy" }, "epub", NOW).network, undefined);
});

test("offscreen document reopens when Chrome closes it", async () => {
  let open = false;
  const calls = [];
  const keeper = offscreenKeeper({
    hasDocument: async () => open,
    createDocument: async () => { calls.push("create"); open = true; },
    closeDocument: async () => { calls.push("close"); open = false; },
  });
  await keeper.ensure();
  await keeper.ensure();
  open = false;
  await keeper.ensure();
  await keeper.close();
  await keeper.close();
  assert.deepEqual(calls, ["create", "create", "close"]);
});

test("three failed saves stop the queue as save_failed", async () => {
  const answers = {};
  for (const id of ["99800001", "99800002", "99800003", "99800004"]) answers[epubLink(id)] = file(epubLink(id), epub());
  const box = harness(answers);
  box.ports.save = async () => { throw new Error("Disk full"); };
  for (const id of ["99800001", "99800002", "99800003", "99800004"]) await box.engine.notePage(readWorkPage(workPage(id)), "bookmark");
  for (let i = 0; i < 3; i += 1) box.now += await box.engine.tick();
  assert.equal(box.stored.pacer.stopped.code, "save_failed");
  assert.equal(box.requests.length, 3);
});

test("ten unreadable files in a row pause the queue, ten more pause it again", async () => {
  const ids = Array.from({ length: 20 }, (_, i) => String(99800001 + i));
  const answers = {};
  for (const id of ids) {
    answers[workURL(id)] = html(workURL(id), workPage(id));
    answers[epubLink(id)] = file(epubLink(id), new Uint8Array(400));
  }
  const box = harness(answers);
  for (const id of ids) await box.engine.noteWork(id, "bookmark");
  let wait = 0;
  for (let i = 0; i < 40 && !box.stored?.pacer.stopped; i += 1) box.now += wait = await box.engine.tick();
  assert.equal(MISSES_MAX, 10);
  assert.equal(box.stored.pacer.stopped.code, "unreadable");
  assert.equal(wait, UNREADABLE_MS);
  assert.equal(box.requests.length, 20);
  for (let i = 0; i < 40 && box.requests.length < 40; i += 1) box.now += wait = await box.engine.tick();
  assert.equal(wait, UNREADABLE_MS);
});

test("a copied work resets the unreadable count", async () => {
  const ids = ["99800001", "99800002", "99800003"];
  const answers = {};
  for (const id of ids) {
    answers[workURL(id)] = html(workURL(id), workPage(id));
    answers[epubLink(id)] = file(epubLink(id), id === "99800001" ? epub() : new Uint8Array(400));
  }
  const box = harness(answers);
  await box.engine.syncLibrary({ keep: [{ workId: "99800001", chapters: 1 }], drop: [], whole: false });
  await box.drain();
  for (const id of ids.slice(1)) await box.engine.noteWork(id, "bookmark");
  await box.drain();
  assert.equal(box.stored.pacer.misses, 2);
  const asked = box.requests.length;
  await box.engine.syncLibrary({ keep: [{ workId: "99800001", chapters: 2 }], drop: [], whole: false });
  await box.drain();
  assert.deepEqual(box.requests.slice(asked), [workURL("99800001")]);
  assert.equal(box.saved.length, 1);
  assert.equal(box.stored.pacer.misses, 0);
});

test("unreadable works and failed saves are counted apart", async () => {
  const answers = {};
  for (const id of ["99800001", "99800002", "99800003"]) answers[epubLink(id)] = file(epubLink(id), id === "99800003" ? epub() : new Uint8Array(400));
  const box = harness(answers);
  const save = box.ports.save;
  let throws = 1;
  box.ports.save = async (request) => {
    if (throws-- > 0) throw new Error("Disk full");
    return save(request);
  };
  for (const id of ["99800001", "99800002", "99800003"]) await box.engine.notePage(readWorkPage(workPage(id)), "bookmark");
  for (let i = 0; i < 3; i += 1) box.now += await box.engine.tick();
  assert.equal(box.stored.pacer.stopped, null);
  assert.equal(box.stored.pacer.misses, 2);
  assert.equal(box.stored.pacer.failedSaves, 1);
  await box.drain();
  assert.equal(box.stored.works["99800003"].copy.updatedAt, "1761700000");
  assert.equal(box.stored.pacer.stopped, null);
  assert.equal(box.stored.pacer.misses + box.stored.pacer.failedSaves, 0);
});

test("an unfinished save is cancelled before its file is released", async () => {
  const box = harness({ [epubLink("99800001")]: file(epubLink("99800001"), epub()) });
  const cancelled = [];
  box.ports.cancel = async (id) => { cancelled.push(id); box.downloads.set(id, "interrupted"); };
  const save = box.ports.save;
  box.ports.save = async (request) => {
    const id = await save(request);
    box.downloads.set(id, "in_progress");
    return id;
  };
  await box.engine.notePage(readWorkPage(workPage("99800001")), "bookmark");
  await box.engine.tick();
  box.now += SETTLE_MAX_MS;
  await box.engine.tick();
  assert.deepEqual(cancelled, [1]);
  assert.deepEqual(box.released, [handleOf(epubLink("99800001"))]);
  assert.equal(box.stored.pending, null);
  assert.equal(box.stored.works["99800001"].copy, null);
});

test("Windows paths match with either slash and any case", () => {
  const item = { id: 4, filename: "C:\\Users\\Reader\\Downloads\\AO3\\F\\T – A (99800001).epub", state: "complete" };
  assert.equal(isOurFile(item, "ext", "C:\\Users\\Reader\\Downloads\\AO3\\F\\T – A (99800001).epub"), true);
  assert.equal(isOurFile(item, "ext", "c:\\users\\reader\\downloads\\ao3\\f\\t – a (99800001).epub"), true);
  assert.equal(isOurFile(item, "ext", "AO3/F/T – A (99800001).epub"), true);
  assert.equal(isOurFile(item, "ext", "C:\\Users\\Reader\\Downloads\\AO3\\F\\Other (99800002).epub"), false);
  assert.equal(isOurFile({ ...item, filename: "/home/r/Downloads/AO3/F/T – A (99800001).epub" }, "ext", "ao3/f/t – a (99800001).epub"), false);
});

test("work pages are read signed out, lists with the session", async () => {
  const box = harness({
    [listPageURL(USER, "bookmarks", 1)]: html(listPageURL(USER, "bookmarks", 1), listPage(["99800007"])),
    [listPageURL(USER, "later", 1)]: html(listPageURL(USER, "later", 1), listPage([])),
    [listPageURL(USER, "subscriptions", 1)]: html(listPageURL(USER, "subscriptions", 1), ""),
    [workURL("99800007")]: html(workURL("99800007"), workPage("99800007")),
    [epubLink("99800007")]: file(epubLink("99800007"), epub()),
  });
  await box.engine.noteUser(USER);
  await box.engine.startBackup();
  await box.drain();
  assert.deepEqual(box.modes, [
    ...["bookmarks", "later", "subscriptions"].map((list) => [listPageURL(USER, list, 1), "include"]),
    [workURL("99800007"), "omit"],
  ]);
  assert.equal(box.saved.length, 1);
});

test("Chapter Index gives work details and a per-chapter version", () => {
  const index = readChapterIndex(chapterIndex("99800008", { chapters: [["998000081", "2026-10-01"], ["998000082", "2026-10-20"]], title: "Lanterns &amp; Tide" }));
  assert.deepEqual(index, { workId: "99800008", title: "Lanterns & Tide", author: "Sample_Quill", chapters: 2, latestAt: dayOf("2026-10-20"), signedIn: true });
  const sameDay = readChapterIndex(chapterIndex("99800008", { chapters: [["998000081", "2026-10-01"], ["998000082", "2026-10-20"], ["998000083", "2026-10-20"]] }));
  const later = readChapterIndex(chapterIndex("99800008", { chapters: [["998000081", "2026-10-01"], ["998000082", "2026-10-21"]] }));
  assert.equal(new Set([index, sameDay, later].map(lockedVersion)).size, 3);
  assert.equal(readChapterIndex(chapterIndex("99800008", { signedIn: false })).signedIn, false);
  assert.equal(lockedVersion(index).length, 12);
  assert.ok(Number(lockedVersion({ chapters: 1, latestAt: 0 })) > 99_999_999_999);
  assert.equal(readChapterIndex(chapterIndex("99800008").replace("/works/99800008/chapters/998000101", "/works/99800009/chapters/998000101").replace("</ol>", '<li><a href="/works/99800008/chapters/998000102">2.</a> <span class="datetime">(2026-10-02)</span></li></ol>')), null);
  assert.equal(readChapterIndex(chapterIndex("99800008").replace(/<span class="datetime">[^<]*<\/span>/, "")), null);
  assert.equal(readChapterIndex(workPage("99800008")), null);
  assert.equal(lockedFileURL("99800008", "Lanterns: Tide / Über", "epub", "1792540802"), `${AO3_ORIGIN}/downloads/99800008/Lanterns_Tide_Uber.epub?updated_at=1792540802`);
  assert.equal(lockedFileURL("99800008", "", "epub", "1"), `${AO3_ORIGIN}/downloads/99800008/99800008.epub?updated_at=1`);
});

test("a locked work is copied via a signed-in Chapter Index", async () => {
  const chapters = [["998000081", "2026-10-01"], ["998000082", "2026-10-20"]];
  const version = String(LOCKED_VERSION_BASE + dayOf("2026-10-20") + 2);
  const lockedFile = lockedFileURL("99800008", "Lanterns Locked", "epub", version);
  const answers = {
    [workURL("99800008")]: html(workURL("99800008"), workPage("99800008", { restricted: true })),
    [navigateURL("99800008")]: html(navigateURL("99800008"), chapterIndex("99800008", { chapters, title: "Lanterns Locked" })),
    [lockedFile]: file(lockedFile, epub()),
  };
  const box = harness(answers);
  await box.engine.updateSettings({ locked: true });
  await box.engine.noteUser(USER);
  await box.engine.noteWork("99800008", "bookmark");
  await box.drain();
  assert.deepEqual(box.modes, [[workURL("99800008"), "omit"], [navigateURL("99800008"), "include"]]);
  assert.deepEqual(box.fileModes, [[lockedFile, "omit"]]);
  assert.equal(box.saved.length, 1);
  assert.equal(box.stored.works["99800008"].copy.updatedAt, version);
  assert.equal(box.stored.works["99800008"].restricted, true);
  assert.equal(JSON.stringify(box.stored).includes("/downloads/99800008/"), false, "the URL is never kept");
  const indexReads = () => box.modes.filter(([url]) => url === navigateURL("99800008")).length;
  for (let i = 0; i < 2; i += 1) {
    await box.engine.notePage(readWorkPage(workPage("99800008", { restricted: true })), "visit");
    await box.drain();
  }
  assert.equal(box.fileModes.length, 1);
  assert.equal(indexReads(), 2);
  chapters.push(["998000083", "2026-10-20"]);
  const newer = lockedFileURL("99800008", "Lanterns Locked", "epub", String(LOCKED_VERSION_BASE + dayOf("2026-10-20") + 3));
  answers[navigateURL("99800008")] = html(navigateURL("99800008"), chapterIndex("99800008", { chapters, title: "Lanterns Locked" }));
  answers[newer] = file(newer, epub(3_000));
  await box.engine.notePage(readWorkPage(workPage("99800008", { restricted: true, updatedAt: "1761800000" })), "visit");
  await box.drain();
  assert.equal(indexReads(), 3);
  assert.equal(JSON.stringify(box.stored).includes("/downloads/99800008/"), false, "no link of it is kept");
  assert.deepEqual(box.fileModes.map(([url]) => url), [lockedFile, newer]);
  assert.equal(box.stored.works["99800008"].copy.updatedAt, String(LOCKED_VERSION_BASE + dayOf("2026-10-20") + 3));
  assert.equal(box.modes.filter(([url]) => url === workURL("99800008")).length, 1);
});

const DOWNLOAD_ORIGIN = "https://download.archiveofourown.org";
const signInBounce = (url) => html(`${AO3_ORIGIN}/users/login?restricted=true&return_to=${encodeURIComponent(new URL(url).pathname)}`,
  '<html><body class="logged-out"><form id="new_user" action="/users/login" method="post"></form></body></html>');

function lockedAO3(box, ready) {
  box.ports.fetchFile = async (url, credentials) => {
    box.fileModes.push([url, credentials]);
    box.requests.push(url);
    const at = new URL(url);
    if (!/^\/downloads\//.test(at.pathname)) return html(url, "<h2>Error 404</h2>", 404);
    if (credentials === "include") return { kind: "redirect", url };
    return ready(at.pathname) ? file(`${DOWNLOAD_ORIGIN}${at.pathname}${at.search}`, epub()) : signInBounce(url);
  };
}

async function lockedBox(ready, ids = ["99800008"]) {
  const box = harness(Object.fromEntries(ids.map((id) => [navigateURL(id), html(navigateURL(id), chapterIndex(id))])));
  lockedAO3(box, ready);
  await box.engine.updateSettings({ locked: true });
  for (const id of ids) await box.engine.notePage(readWorkPage(workPage(id, { restricted: true })), "bookmark");
  await box.drain(200);
  return box;
}

const lockedFileOf = (id) => lockedFileURL(id, `Invented work ${id}`, "epub", lockedVersion({ chapters: 1, latestAt: dayOf("2026-10-01") }));

test("a locked file AO3 has made is copied signed out", async () => {
  const box = await lockedBox(() => true);
  assert.deepEqual(box.fileModes, [[lockedFileOf("99800008"), "omit"]]);
  assert.equal(box.saved.length, 1);
  assert.equal(box.stored.works["99800008"].restricted, true);
});

test("a locked file AO3 sends to sign-in is skipped for now", async () => {
  const box = await lockedBox(() => false);
  assert.deepEqual(box.fileModes, [[lockedFileOf("99800008"), "omit"]]);
  assert.equal(box.saved.length, 0);
  assert.equal(box.stored.works["99800008"].skipped, "no_download");
  assert.equal(box.stored.works["99800008"].restricted, true);
  assert.equal(box.stored.pacer.misses, 1);
  assert.deepEqual(box.stored.queue, []);
});

test("locked Chapter Index on the sign-in page is needs_sign_in", async () => {
  const answers = {
    [navigateURL("99800008")]: loginPage(),
    [navigateURL("99800009")]: html(navigateURL("99800009"), chapterIndex("99800009", { signedIn: false })),
  };
  const box = harness(answers);
  await box.engine.updateSettings({ locked: true });
  await box.engine.noteUser(USER);
  for (const id of ["99800008", "99800009"]) await box.engine.notePage(readWorkPage(workPage(id, { restricted: true })), "bookmark");
  await box.drain();
  assert.deepEqual(box.modes, [[navigateURL("99800008"), "include"], [navigateURL("99800009"), "include"]]);
  assert.deepEqual(box.fileModes, []);
  assert.deepEqual((await box.engine.view()).skipped, { needs_sign_in: 2 });
  assert.equal(box.stored.pacer.misses, 0);
  assert.equal(box.stored.pacer.stopped, null);
  const lockedFile = lockedFileURL("99800008", "Invented work 99800008", "epub", String(LOCKED_VERSION_BASE + dayOf("2026-10-01") + 1));
  answers[navigateURL("99800008")] = html(navigateURL("99800008"), chapterIndex("99800008"));
  answers[lockedFile] = file(lockedFile, epub());
  await box.engine.noteUser(null);
  await box.engine.noteUser(USER);
  answers[navigateURL("99800009")] = loginPage();
  await box.drain();
  assert.deepEqual(box.fileModes, [[lockedFile, "omit"]]);
  assert.deepEqual((await box.engine.view()).skipped, { needs_sign_in: 1 });
});

test("a mismatched Chapter Index fetches no file", async () => {
  const box = harness({
    [navigateURL("99800008")]: html(navigateURL("99800008"), chapterIndex("99800009")),
    [navigateURL("99800007")]: html(navigateURL("99800007"), workPage("99800007")),
    [listPageURL(USER, "bookmarks", 1)]: html(listPageURL(USER, "bookmarks", 1), listPage([{ id: "99800007", restricted: true }])),
    [listPageURL(USER, "later", 1)]: html(listPageURL(USER, "later", 1), listPage([])),
    [listPageURL(USER, "subscriptions", 1)]: html(listPageURL(USER, "subscriptions", 1), ""),
  });
  await box.engine.updateSettings({ locked: true });
  await box.engine.notePage(readWorkPage(workPage("99800008", { restricted: true })), "bookmark");
  assert.equal(box.stored.queue[0].link, undefined, "the reader's page's link is not taken");
  box.stored.queue[0].link = { url: epubLink("99800008"), updatedAt: "1761700000" };
  box.engine = new KeepACopy(box.ports);
  await box.engine.noteUser(USER);
  await box.engine.startBackup();
  await box.drain();
  assert.deepEqual(box.fileModes, []);
  assert.deepEqual((await box.engine.view()).skipped, { no_download: 2 });
  assert.deepEqual(box.modes.filter(([url]) => url.includes("/works/")), [[navigateURL("99800008"), "include"], [navigateURL("99800007"), "include"]]);
});

test("a refused Chapter Index on a computer is followed to AO3's refusal and waits for sign-in", async (t) => {
  const realFetch = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url, init) => {
    asked.push([String(url), init?.credentials, init?.redirect]);
    // AO3 refusing a story it hides: its home page, where its refusal is shown.
    const home = new Response('<body class="logged-in"><div class="flash error">Sorry, you don&#39;t have permission</div></body>', { headers: { "content-type": "text/html" } });
    Object.defineProperty(home, "url", { value: `${AO3_ORIGIN}/` });
    return home;
  };
  t.after(() => { globalThis.fetch = realFetch; });
  const answer = await requestAO3(navigateURL("99800006"), "text", 5_000, 1_000_000, "include");
  assert.equal(answer.kind, "response");
  assert.equal(answer.url, `${AO3_ORIGIN}/`);
  assert.deepEqual(asked, [[navigateURL("99800006"), "include", "follow"]]);
  assert.deepEqual(classifyAnswer(answer, "session", NOW), { kind: "ok" }, "AO3's home page answers; the locked step reads where it landed");
});

test("session requests follow no redirects but a Chapter Index's", async (t) => {
  const realFetch = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url, init) => {
    asked.push([String(url), init?.credentials, init?.redirect]);
    if (init?.redirect === "manual") return { type: "opaqueredirect", status: 0, url: String(url), headers: new Headers(), body: null };
    return new Response(workPage("99800005"), { headers: { "content-type": "text/html" } });
  };
  t.after(() => { globalThis.fetch = realFetch; });
  // A Chapter Index is followed, so AO3's refusal of a story it hides is shown to it, never to the reader's next page.
  assert.equal((await requestAO3(navigateURL("99800005"), "text", 5_000, 1_000_000, "include")).kind, "response");
  assert.deepEqual(await requestAO3(epubLink("99800005"), "file", 5_000, 1_000_000, "include"), { kind: "redirect", url: epubLink("99800005") });
  assert.equal((await requestAO3(workURL("99800005"), "text", 5_000, 1_000_000)).kind, "response");
  assert.deepEqual(asked, [[navigateURL("99800005"), "include", "follow"], [epubLink("99800005"), "include", "manual"], [workURL("99800005"), "omit", "follow"]]);
  assert.equal(isChapterIndex(navigateURL("99800005")), true);
  for (const other of [workURL("99800005"), `${navigateURL("99800005")}?x=1`, "https://archiveofourown.org/users/x/bookmarks", "https://download.archiveofourown.org/works/1/navigate"]) {
    assert.equal(isChapterIndex(other), false, other);
  }
  assert.deepEqual(classifyAnswer({ kind: "redirect", url: navigateURL("99800005") }, "session", NOW), { kind: "skip", code: "needs_sign_in" });
  assert.deepEqual(classifyAnswer({ kind: "redirect", url: epubLink("99800005") }, "epub", NOW), { kind: "skip", code: "no_download" });
});

test("locked Chapter Index is re-read only when updated_at moves", async () => {
  const lockedFile = lockedFileURL("99800008", "Invented work 99800008", "epub", lockedVersion({ chapters: 1, latestAt: dayOf("2026-10-01") }));
  const answers = {
    [listPageURL(USER, "later", 1)]: html(listPageURL(USER, "later", 1), listPage([])),
    [listPageURL(USER, "subscriptions", 1)]: html(listPageURL(USER, "subscriptions", 1), ""),
    [navigateURL("99800008")]: html(navigateURL("99800008"), chapterIndex("99800008")),
    [lockedFile]: file(lockedFile, epub()),
  };
  const listing = (updatedAt) => {
    answers[listPageURL(USER, "bookmarks", 1)] = html(listPageURL(USER, "bookmarks", 1), listPage([{ id: "99800008", restricted: true, updatedAt }]));
  };
  const box = harness(answers);
  await box.engine.updateSettings({ locked: true });
  await box.engine.noteUser(USER);
  const indexReads = async (updatedAt) => {
    listing(updatedAt);
    assert.equal(await box.engine.startBackup(), "started");
    await box.drain();
    return box.modes.filter(([url]) => url === navigateURL("99800008")).length;
  };
  assert.equal(await indexReads("1761700000"), 1);
  assert.equal(await indexReads("1761700000"), 1, "unchanged on the list: not read again");
  assert.equal(await indexReads("1761900000"), 2);
  assert.equal(box.saved.length, 1);
  assert.ok(box.saved[0].filename.startsWith(`${COPY_FOLDER}/Invented Lanterns/`), box.saved[0].filename);
});

test("list fandom only fills in an unknown fandom", async () => {
  const answers = {
    [listPageURL(USER, "later", 1)]: html(listPageURL(USER, "later", 1), listPage([])),
    [listPageURL(USER, "subscriptions", 1)]: html(listPageURL(USER, "subscriptions", 1), ""),
    [listPageURL(USER, "bookmarks", 1)]: html(listPageURL(USER, "bookmarks", 1), listPage([{ id: "99800008", restricted: true }])),
  };
  const box = harness(answers);
  await box.engine.noteUser(USER);
  await box.engine.startBackup();
  for (let i = 0; i < 4; i += 1) box.now += (await box.engine.tick()) ?? 0;
  assert.equal(box.stored.works["99800008"].fandom, "Invented Lanterns", "unknown before: the list's");
  box.stored.works["99800008"].fandom = "From Its Page";
  box.stored.run = null;
  box.stored.queue = [];
  box.engine = new KeepACopy(box.ports);
  await box.engine.startBackup();
  for (let i = 0; i < 4; i += 1) box.now += (await box.engine.tick()) ?? 0;
  assert.equal(box.stored.works["99800008"].fandom, "From Its Page");
});

const loggedOutList = (list) => html(listPageURL(USER, list, 1), '<body class="logged-out"><form action="/users/login" method="post"></form></body>');

const greeting = (user) => `<ul id="greeting"><li class="dropdown"><a href="/users/${user}">Hi, ${user}!</a></li></ul>`;
const signedInList = (list, rows = [], user = USER) => html(listPageURL(user, list, 1), `<body class="logged-in">${greeting(user)}${listPage(rows)}</body>`);

test("redirected list ends alone when Bookmarks shows signed in", async () => {
  const answers = {
    [listPageURL(USER, "bookmarks", 1)]: signedInList("bookmarks", ["99800007"]),
    [listPageURL(USER, "later", 1)]: { kind: "redirect", url: listPageURL(USER, "later", 1) },
    [listPageURL(USER, "subscriptions", 1)]: html(listPageURL(USER, "subscriptions", 1), ""),
    [workURL("99800007")]: html(workURL("99800007"), workPage("99800007")),
    [epubLink("99800007")]: file(epubLink("99800007"), epub()),
  };
  const box = harness(answers);
  await box.engine.noteUser(USER);
  await box.engine.startBackup();
  await box.drain();
  assert.equal(box.stored.pacer.stopped, null);
  assert.equal(box.stored.run.status, "finished");
  assert.deepEqual(box.requests.filter((url) => url.includes("/users/")), ["bookmarks", "later", "bookmarks", "subscriptions"].map((list) => listPageURL(USER, list, 1)));
  assert.equal(box.saved.length, 1);
});

test("a redirected list while signed out stops the run", async () => {
  const answers = {
    [listPageURL(USER, "bookmarks", 1)]: html(listPageURL(USER, "bookmarks", 1), listPage([])),
    [listPageURL(USER, "later", 1)]: { kind: "redirect", url: listPageURL(USER, "later", 1) },
  };
  const box = harness(answers);
  await box.engine.noteUser(USER);
  await box.engine.startBackup();
  box.now += await box.engine.tick();
  answers[listPageURL(USER, "bookmarks", 1)] = loggedOutList("bookmarks");
  for (let i = 0; i < 3 && !box.stored.pacer.stopped; i += 1) box.now += await box.engine.tick();
  assert.equal(box.stored.pacer.stopped.code, "signed_out");
  assert.deepEqual(box.requests, ["bookmarks", "later", "bookmarks"].map((list) => listPageURL(USER, list, 1)));
  answers[listPageURL(USER, "bookmarks", 1)] = html(listPageURL(USER, "bookmarks", 1), listPage([]));
  await box.engine.noteUser(USER);
  await box.engine.noteUser(null);
  box.now += 1;
  for (let i = 0; i < 3 && !box.stored.pacer.stopped; i += 1) box.now += await box.engine.tick();
  assert.equal(box.stored.pacer.stopped.code, "signed_out");
  assert.equal(box.requests.at(-1), listPageURL(USER, "later", 1));
  const shown = harness({ [listPageURL(USER, "bookmarks", 1)]: loggedOutList("bookmarks") });
  await shown.engine.noteUser(USER);
  await shown.engine.startBackup();
  await shown.engine.tick();
  assert.equal(shown.stored.pacer.stopped.code, "signed_out");
});

test("an inconclusive Bookmarks read is retried three times", async () => {
  for (const [kind, bookmarks] of [
    ["500", html(listPageURL(USER, "bookmarks", 1), "<h2>Error 500</h2>", 500)],
    ["404", html(listPageURL(USER, "bookmarks", 1), "", 404)],
    ["too large", { kind: "failed", code: "too_large" }],
    ["sent elsewhere", { kind: "redirect", url: listPageURL(USER, "bookmarks", 1) }],
    ["no word on signing in", html(listPageURL(USER, "bookmarks", 1), listPage([]))],
  ]) {
    const answers = {
      [listPageURL(USER, "bookmarks", 1)]: signedInList("bookmarks"),
      [listPageURL(USER, "later", 1)]: { kind: "redirect", url: listPageURL(USER, "later", 1) },
      [listPageURL(USER, "subscriptions", 1)]: signedInList("subscriptions"),
    };
    const box = harness(answers);
    await box.engine.noteUser(USER);
    await box.engine.startBackup();
    box.now += await box.engine.tick();
    answers[listPageURL(USER, "bookmarks", 1)] = bookmarks;
    for (let i = 0; i < 3; i += 1) box.now += await box.engine.tick();
    assert.equal(box.stored.run.list, 1, kind);
    assert.equal(box.stored.run.confirm, true, kind);
    box.now += await box.engine.tick();
    assert.equal(box.stored.run.list, 2, kind);
    assert.equal(box.stored.pacer.stopped, null, kind);
    assert.equal(box.requests.filter((url) => url === listPageURL(USER, "bookmarks", 1)).length, 4, kind);
  }
});

const OTHER = "Other_Reader";

test("another reader signing in ends the run", async () => {
  const answers = {
    [listPageURL(USER, "bookmarks", 1)]: signedInList("bookmarks"),
    [listPageURL(USER, "later", 1)]: { kind: "redirect", url: listPageURL(USER, "later", 1) },
    [listPageURL(USER, "subscriptions", 1)]: signedInList("subscriptions"),
  };
  const box = harness(answers);
  await box.engine.noteUser(USER);
  await box.engine.startBackup();
  box.now += await box.engine.tick();
  await box.engine.noteUser(OTHER);
  assert.equal(box.stored.run.status, "finished");
  for (let i = 0; i < 5; i += 1) {
    await box.engine.noteUser(OTHER);
    box.now += 60_000;
    await box.drain();
  }
  assert.deepEqual(box.requests, [listPageURL(USER, "bookmarks", 1)]);
  assert.equal(box.stored.pacer.stopped, null);
});

test("another reader signing in clears a sign-out stop", async () => {
  const answers = {
    [listPageURL(USER, "bookmarks", 1)]: loggedOutList("bookmarks"),
    [epubLink("99800005")]: file(epubLink("99800005"), epub()),
  };
  const box = harness(answers);
  await box.engine.noteUser(USER);
  await box.engine.startBackup();
  await box.engine.tick();
  assert.equal(box.stored.pacer.stopped.code, "signed_out");
  await box.engine.noteUser(OTHER);
  assert.equal(box.stored.pacer.stopped, null);
  assert.equal(box.stored.run.status, "finished");
  await box.engine.notePage(readWorkPage(workPage("99800005")), "bookmark");
  await box.drain();
  assert.equal(box.saved.length, 1);
});

test("a stale reader's run sends nothing with another's session", async () => {
  const box = harness({ [listPageURL(USER, "bookmarks", 1)]: signedInList("bookmarks") });
  await box.engine.noteUser(USER);
  await box.engine.startBackup();
  box.stored.user = OTHER;
  box.stored.run.confirm = true;
  box.engine = new KeepACopy(box.ports);
  await box.drain();
  assert.deepEqual(box.requests, []);
  assert.equal(box.stored.run.status, "finished");
});

test("weekly check dates are kept per reader", async () => {
  const answers = {};
  for (const user of [USER, OTHER]) for (const list of ["bookmarks", "later"]) answers[listPageURL(user, list, 1)] = signedInList(list, [], user);
  const box = harness(answers);
  await box.engine.noteUser(USER);
  await box.engine.updateSettings({ weeklyCheck: true });
  const first = box.stored.checkedAt[USER];
  assert.equal(first, box.now, "seen for the first time: a week on");
  box.now += CHECK_EVERY_MS;
  box.now += await box.engine.tick();
  await box.engine.noteUser(OTHER);
  assert.equal(box.stored.run, null);
  await box.drain();
  assert.equal(box.requests.some((url) => url.includes(OTHER)), false);
  box.now += CHECK_EVERY_MS;
  await box.drain();
  assert.ok(box.requests.includes(listPageURL(OTHER, "later", 1)));
  assert.ok(box.stored.checkedAt[OTHER] > first);
  assert.equal(box.stored.checkedAt[USER], first);
  await box.engine.noteUser(USER);
  await box.drain();
  assert.ok(box.requests.includes(listPageURL(USER, "later", 1)));
  assert.ok(box.stored.checkedAt[USER] > first);
});

test("an away reader's check date is kept 90 days, twenty at most", async () => {
  const box = harness({});
  const DAY = 24 * 60 * 60_000;
  await box.engine.noteUser(USER);
  box.now += 30 * DAY;
  await box.engine.noteUser(OTHER);
  assert.deepEqual(Object.keys(box.stored.checkedAt).sort(), [OTHER, USER]);
  box.now += CHECKED_KEEP_MS - 30 * DAY;
  await box.engine.noteUser("Third_Reader");
  assert.deepEqual(Object.keys(box.stored.checkedAt).sort(), [OTHER, "Third_Reader"]);
  for (let i = 0; i < CHECKED_KEEP_COUNT; i += 1) {
    box.now += 60_000;
    await box.engine.noteUser(`Reader_${i}`);
  }
  const kept = Object.keys(box.stored.checkedAt);
  assert.equal(kept.length, CHECKED_KEEP_COUNT);
  assert.equal(kept.includes(OTHER) || kept.includes("Third_Reader"), false, "the oldest went first");
  assert.ok(kept.includes(`Reader_${CHECKED_KEEP_COUNT - 1}`), "never the reader signed in");
  await box.engine.updateSettings({ enabled: false });
  assert.equal(box.stored.checkedAt, undefined);
  assert.equal(box.stored.user, null);
});

test("two readers sharing a browser both get weekly checks", async () => {
  const answers = {};
  for (const user of [USER, OTHER]) for (const list of ["bookmarks", "later"]) answers[listPageURL(user, list, 1)] = signedInList(list, [], user);
  const box = harness(answers);
  await box.engine.updateSettings({ weeklyCheck: true });
  const start = box.now;
  for (let hour = 0; hour < 24 * 90; hour += 6) {
    box.now = Math.max(box.now, start + hour * 3_600_000);
    await box.engine.noteUser(Math.floor(hour / 24) % 9 < 2 ? USER : OTHER);
    await box.drain();
  }
  const checks = (user) => box.requests.filter((url) => url === listPageURL(user, "later", 1)).length;
  assert.ok(checks(USER) >= 9, `the first reader's checks: ${checks(USER)}`);
  assert.ok(checks(OTHER) >= 9, `the other reader's checks: ${checks(OTHER)}`);
});

test("AO3's greeting decides who is signed in", async () => {
  const answers = {
    [listPageURL(USER, "bookmarks", 1)]: signedInList("bookmarks", [], OTHER),
    [listPageURL(USER, "later", 1)]: signedInList("later"),
  };
  const box = harness(answers);
  await box.engine.noteUser(USER);
  await box.engine.updateSettings({ weeklyCheck: true });
  const checkedAt = box.stored.checkedAt[USER];
  box.now += CHECK_EVERY_MS;
  await box.drain();
  assert.deepEqual(box.requests, [listPageURL(USER, "bookmarks", 1)]);
  assert.equal(box.stored.run, null);
  assert.equal(box.stored.checkedAt[USER], checkedAt, "nothing counted as checked");
  assert.equal(box.stored.user, OTHER);
  assert.ok(box.stored.checkedAt[OTHER] >= checkedAt + CHECK_EVERY_MS);
  await box.engine.notePage(readWorkPage(workPage("99800005")), "visit");
  assert.equal(box.stored.user, OTHER);
  box.now += 60_000;
  await box.drain();
  assert.equal(box.requests.length, 1, "nothing more is asked");
});

test("a stale page from the previous reader is ignored", async () => {
  const answers = { [listPageURL(USER, "bookmarks", 1)]: signedInList("bookmarks", [], OTHER) };
  for (const list of ["bookmarks", "later", "subscriptions"]) answers[listPageURL(OTHER, list, 1)] = signedInList(list, [], OTHER);
  const box = harness(answers);
  await box.engine.noteUser(USER);
  await box.engine.updateSettings({ weeklyCheck: true });
  const checkedAt = box.stored.checkedAt[USER];
  box.now += CHECK_EVERY_MS;
  await box.engine.noteUser(OTHER);
  await box.engine.startBackup();
  box.now += await box.engine.tick();
  await box.engine.notePage(readWorkPage(workPage("99800005")), "visit");
  await box.drain();
  assert.equal(box.stored.user, OTHER);
  assert.equal(box.stored.run.status, "finished");
  assert.deepEqual(box.requests, ["bookmarks", "later", "subscriptions"].map((list) => listPageURL(OTHER, list, 1)));
  await box.engine.noteUser(USER);
  box.now += 60_000;
  await box.drain();
  assert.deepEqual(box.requests.filter((url) => url.includes(`/users/${USER}/`)), [listPageURL(USER, "bookmarks", 1)]);
  assert.equal(box.stored.user, OTHER);
  assert.equal(box.stored.run, null);
  assert.equal(box.stored.checkedAt[USER], checkedAt, "nothing counted as checked");
});

test("a mismatched page session reads at most once a week", async () => {
  const answers = { [listPageURL(USER, "bookmarks", 1)]: signedInList("bookmarks", [], OTHER), [listPageURL(USER, "later", 1)]: { kind: "redirect", url: listPageURL(USER, "later", 1) } };
  for (const list of ["bookmarks", "later"]) answers[listPageURL(OTHER, list, 1)] = signedInList(list, [], OTHER);
  const box = harness(answers);
  await box.engine.updateSettings({ weeklyCheck: true });
  const start = box.now;
  const reads = [];
  for (let hour = 0; hour < 24 * 30; hour += 1) {
    box.now = Math.max(box.now, start + hour * 3_600_000);
    await box.engine.noteUser(USER);
    const [before, at] = [box.requests.length, box.now];
    await box.drain();
    for (const url of box.requests.slice(before)) if (url.includes(`/users/${USER}/`)) reads.push(at);
  }
  assert.ok(reads.length >= 3 && reads.length <= 4, `reads of the first reader's lists: ${reads.length}`);
  for (let i = 1; i < reads.length; i += 1) assert.ok(reads[i] - reads[i - 1] >= CHECK_EVERY_MS, "a week apart");
});

test("a greeting from a list read lifts the weekly hold", async () => {
  const answers = { [listPageURL(USER, "bookmarks", 1)]: signedInList("bookmarks", [], OTHER), [listPageURL(USER, "later", 1)]: signedInList("later") };
  const box = harness(answers);
  await box.engine.noteUser(USER);
  await box.engine.updateSettings({ weeklyCheck: true });
  box.now += CHECK_EVERY_MS;
  await box.drain();
  assert.equal(box.stored.user, OTHER);
  assert.ok(box.stored.contradicted[USER]);
  answers[listPageURL(USER, "bookmarks", 1)] = signedInList("bookmarks");
  await box.engine.noteUser(USER);
  await box.drain();
  assert.equal(box.requests.length, 1, "held: nothing is read");
  assert.equal(await box.engine.startBackup(), "started");
  await box.drain();
  assert.equal(box.stored.contradicted[USER], undefined);
  assert.ok(box.requests.filter((url) => url === listPageURL(USER, "later", 1)).length >= 2, "the backup, then the check");
});

test("the greeting names the reader from their own link only", () => {
  const fixture = fs.readFileSync("test/fixtures/ao3_bookmarks.html", "utf8");
  const userContent = '<blockquote class="userstuff summary"><p id="greeting"><a href="/users/MrsJennings">x</a></p></blockquote>';
  assert.equal(greetedUser(fixture), "norland_park");
  for (const [kind, page, user] of [
    ["sign-out link first", '<nav id="greeting"><ul><li><a rel="nofollow" href="/users/logout?return_to=%2F">Log Out</a></li></ul></nav>', undefined],
    ["sign-in link", '<nav id="greeting"><ul><li><a href="/users/login">Log In</a></li></ul></nav>', undefined],
    ["a pseud link", `<nav id="greeting"><ul><li><a href="/users/${USER}/pseuds/Other">Hi</a></li></ul></nav>`, USER],
    ["a data-id before the greeting", `<div data-id="greeting"><ul><li><a href="/users/MrsJennings">x</a></li></ul></div><nav id="greeting"><ul><li><a href="/users/${USER}">Hi</a></li></ul></nav>`, USER],
    ["no list in the greeting, then the site menu", '<nav id="greeting"><a href="/works/new">Post</a></nav><nav><ul><li><a href="/users/ColonelBrandon/works">x</a></li></ul></nav>', undefined],
    ["a name too long", `<nav id="greeting"><ul><li><a href="/users/${"a".repeat(41)}">Hi</a></li></ul></nav>`, undefined],
    ["no greeting", "<h1>The Archive is down for maintenance</h1>", undefined],
    ["the header's greeting, then one in content before the main content", fixture.replace('<div id="main"', `${userContent}<div id="main"`), "norland_park"],
    ["no greeting in the header, one in the main content", fixture.replace('<nav id="greeting"', '<nav id="greeting-x"').replace(/<div id="main"[^>]*>/, `$&${userContent}`), undefined],
    ["a greeting in a comment", fixture.replace("</head>", '<!-- <nav id="greeting"><ul><li><a href="/users/MrsJennings">x</a></li></ul></nav> --></head>'), "norland_park"],
    ["the id inside another attribute's value", `<span title='a id="greeting"'><a href="/users/MrsJennings">x</a></ul>${greeting(USER)}`, USER],
    ["a greeting left open", '<nav id="greeting"><a href="/works/new">Post</a><p>x</p></div><div id="main"><a href="/users/MrsJennings">x</a></ul>', undefined],
    ["a greeting left open, no main content", '<nav id="greeting"><a href="/works/new">Post</a></div><p><a href="/users/MrsJennings">x</a></p></ul>', undefined],
  ]) assert.equal(greetedUser(page), user, kind);
});

test("a check hold ends after a week or if set in the future", async () => {
  const DAY = 24 * 60 * 60_000;
  const box = harness({ [listPageURL(USER, "bookmarks", 1)]: signedInList("bookmarks", [], OTHER), [listPageURL(OTHER, "bookmarks", 1)]: signedInList("bookmarks", [], OTHER) });
  await box.engine.noteUser(USER);
  await box.engine.updateSettings({ weeklyCheck: true });
  const start = box.now;
  box.now += 30 * DAY;
  await box.drain();
  assert.equal(box.stored.contradicted[USER], start + 30 * DAY);
  box.now = start + 8 * DAY;
  await box.engine.noteUser(USER);
  assert.equal(box.stored.contradicted[USER], undefined, "set ahead of the clock: over");
  await box.engine.tick();
  assert.equal(box.stored.run?.purpose, "check", "the check runs");
  await box.drain();
  box.stored.contradicted = { [OTHER]: box.now };
  box.stored.run = null;
  box.stored.checkedAt[USER] = box.now - CHECK_EVERY_MS;
  box.stored.user = USER;
  box.engine = new KeepACopy(box.ports);
  await box.drain();
  assert.equal(box.stored.user, OTHER);
  assert.equal(box.stored.contradicted[OTHER], undefined);
  assert.ok(box.stored.contradicted[USER]);
});

test("extra Bookmarks read ends the list only for the run's reader", async () => {
  for (const [kind, bookmarks, after] of [
    ["the run's reader", signedInList("bookmarks"), { list: 2 }],
    ["another reader", signedInList("bookmarks", [], OTHER), { run: "finished" }],
    ["signed in, no greeting", html(listPageURL(USER, "bookmarks", 1), `<body class="logged-in">${listPage([])}</body>`), { list: 1 }],
  ]) {
    const answers = {
      [listPageURL(USER, "bookmarks", 1)]: signedInList("bookmarks"),
      [listPageURL(USER, "later", 1)]: { kind: "redirect", url: listPageURL(USER, "later", 1) },
      [listPageURL(USER, "subscriptions", 1)]: signedInList("subscriptions"),
    };
    const box = harness(answers);
    await box.engine.noteUser(USER);
    await box.engine.startBackup();
    box.now += await box.engine.tick();
    answers[listPageURL(USER, "bookmarks", 1)] = bookmarks;
    for (let i = 0; i < 2; i += 1) box.now += await box.engine.tick();
    if (after.list !== undefined) assert.equal(box.stored.run.list, after.list, kind);
    if (after.run) assert.equal(box.stored.run.status, after.run, kind);
  }
});

test("a sign-out stop leaves no list error count", async () => {
  const answers = {
    [listPageURL(USER, "bookmarks", 1)]: html(listPageURL(USER, "bookmarks", 1), "<h2>Error 500</h2>", 500),
  };
  const box = harness(answers);
  await box.engine.noteUser(USER);
  await box.engine.startBackup();
  box.now += await box.engine.tick();
  assert.equal(box.stored.run.errors, 1);
  answers[listPageURL(USER, "bookmarks", 1)] = loggedOutList("bookmarks");
  await box.engine.tick();
  assert.equal(box.stored.pacer.stopped.code, "signed_out");
  assert.equal(box.stored.run.errors, undefined);
});

test("turning off clears the AO3 name and ends the run", async () => {
  const answers = { [listPageURL(USER, "bookmarks", 1)]: signedInList("bookmarks"), [listPageURL(USER, "later", 1)]: signedInList("later") };
  const box = harness(answers);
  await box.engine.noteUser(USER);
  await box.engine.startBackup();
  box.now += await box.engine.tick();
  await box.engine.updateSettings({ enabled: false });
  assert.equal(box.stored.user, null);
  assert.equal(box.stored.run.status, "finished");
  assert.equal(box.stored.run.user, "");
  assert.equal(JSON.stringify(box.stored).includes(USER), false);
  await box.engine.noteUser(OTHER);
  assert.equal(box.stored.user, null);
  await box.engine.updateSettings({ enabled: true });
  await box.drain();
  assert.deepEqual(box.requests, [listPageURL(USER, "bookmarks", 1)]);
  assert.equal(await box.engine.startBackup(), "no_user");
});

test("only a fresh page load reports who is signed in", () => {
  assert.equal(tellsUser("visit", "navigate"), true);
  assert.equal(tellsUser("visit", "reload"), true);
  assert.equal(tellsUser("visit", undefined), true);
  assert.equal(tellsUser("visit", "back_forward"), false);
  for (const trigger of ["bookmark", "later", "subscribe", "kudos"]) assert.equal(tellsUser(trigger, "navigate"), false);
});

test("arriving from the log-in page marks a sign-out", async (t) => {
  assert.equal(cameFromLogin("https://archiveofourown.org/users/login", "navigate"), true);
  assert.equal(cameFromLogin("https://archiveofourown.org/users/login?restricted=true&return_to=%2Fworks%2F99800008", undefined), true);
  assert.equal(cameFromLogin("https://archiveofourown.org/users/login", "reload"), false);
  for (const from of ["", "https://archiveofourown.org/users/login_at_longbourn", "https://archiveofourown.org/works/99800008", "https://example.org/users/login", "not a url"]) {
    assert.equal(cameFromLogin(from, "navigate"), false, from);
  }

  t.mock.timers.enable({ apis: ["setTimeout"] });
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("offline"); };
  t.after(() => { globalThis.fetch = realFetch; });
  const state = newState(NOW);
  state.user = USER;
  state.settings.locked = true;
  state.works["99800008"] = { workId: "99800008", title: "T", author: "A", fandom: "F", complete: true, restricted: true, copy: null, setAside: [], skipped: "needs_sign_in" };
  let stored = state;
  let hear;
  const listener = () => ({ addListener() {} });
  const { engine } = installKeepACopy({
    runtime: { id: "keep", sendMessage: async () => null, onConnect: listener(), onMessage: { addListener: (heard) => { hear = heard; } } },
    storage: { local: { get: async () => ({}), set: async () => undefined } },
    alarms: { create() {}, get: async () => ({ name: "keep-a-copy" }), onAlarm: listener() },
    downloads: { download: async () => 1, search: async () => [], removeFile: async () => undefined, cancel: async () => undefined, erase: async () => [], onChanged: { addListener() {}, removeListener() {} } },
  }, { store: { read: async () => structuredClone(stored), write: async (next) => { stored = structuredClone(next); } } });
  const visit = (extra) => new Promise((resolve) => {
    hear({ type: KEEP_A_COPY_MESSAGE.page, trigger: "visit", html: "", user: USER, ...extra }, { id: "keep", url: "https://archiveofourown.org/works/99800001" }, resolve);
  });
  await visit({});
  assert.deepEqual((await engine.view()).skipped, { needs_sign_in: 1 });
  await visit({ fromLogin: true });
  const view = await engine.view();
  assert.deepEqual(view.skipped, {});
  assert.equal(view.waiting, 1);
  const parts = (page) => ["h2.title", "dl.work.meta", "li.download"].map((selector) => new JSDOM(page).window.document.querySelector(selector).outerHTML).join("\n");
  await visit({ html: parts(neither("99800007")), workId: "99800007" });
  const beforeLoad = stored.pacer.formatOff;
  await visit({ html: parts(neither("99800007")), workId: "99800007", loaded: true });
  assert.equal(beforeLoad, undefined);
  assert.equal(stored.pacer.formatOff, "epub");
});

test("extra Bookmarks read counts its own errors", async () => {
  const answers = {
    [listPageURL(USER, "bookmarks", 1)]: signedInList("bookmarks"),
    [listPageURL(USER, "later", 1)]: html(listPageURL(USER, "later", 1), "<h2>Error 500</h2>", 500),
    [listPageURL(USER, "subscriptions", 1)]: signedInList("subscriptions"),
  };
  const box = harness(answers);
  await box.engine.noteUser(USER);
  await box.engine.startBackup();
  box.now += await box.engine.tick();
  box.now += await box.engine.tick();
  assert.equal(box.stored.run.errors, 1);
  answers[listPageURL(USER, "later", 1)] = { kind: "redirect", url: listPageURL(USER, "later", 1) };
  box.now += await box.engine.tick();
  assert.equal(box.stored.run.errors, undefined);
  answers[listPageURL(USER, "bookmarks", 1)] = html(listPageURL(USER, "bookmarks", 1), "<h2>Error 500</h2>", 500);
  for (let i = 0; i < 2; i += 1) box.now += await box.engine.tick();
  assert.equal(box.stored.run.list, 1);
  box.now += await box.engine.tick();
  assert.equal(box.stored.run.list, 2);
});

test("a gone list page ends the list and errors retry three times", async () => {
  const answers = {
    [listPageURL(USER, "bookmarks", 1)]: html(listPageURL(USER, "bookmarks", 1), "", 404),
    [listPageURL(USER, "later", 1)]: html(listPageURL(USER, "later", 1), "<h2>Error 500</h2>", 500),
    [listPageURL(USER, "subscriptions", 1)]: html(listPageURL(USER, "subscriptions", 1), ""),
  };
  const box = harness(answers);
  await box.engine.noteUser(USER);
  await box.engine.startBackup();
  await box.drain();
  assert.equal(box.stored.pacer.stopped, null);
  assert.equal(box.stored.run.status, "finished");
  assert.deepEqual(box.requests, [
    listPageURL(USER, "bookmarks", 1), ...Array(3).fill(listPageURL(USER, "later", 1)), listPageURL(USER, "subscriptions", 1),
  ]);
});

test("locked list value is saved only after a Chapter Index read", async () => {
  const lockedFile = lockedFileURL("99800008", "Invented work 99800008", "epub", lockedVersion({ chapters: 1, latestAt: dayOf("2026-10-01") }));
  const answers = {
    [listPageURL(USER, "later", 1)]: html(listPageURL(USER, "later", 1), listPage([])),
    [listPageURL(USER, "subscriptions", 1)]: html(listPageURL(USER, "subscriptions", 1), ""),
    [navigateURL("99800008")]: html(navigateURL("99800008"), chapterIndex("99800008")),
    [lockedFile]: file(lockedFile, epub()),
  };
  const box = harness(answers);
  await box.engine.updateSettings({ locked: true });
  await box.engine.noteUser(USER);
  const index = (ok) => { answers[navigateURL("99800008")] = ok ? html(navigateURL("99800008"), chapterIndex("99800008")) : html(navigateURL("99800008"), "", 500); };
  const listing = (updatedAt) => {
    answers[listPageURL(USER, "bookmarks", 1)] = html(listPageURL(USER, "bookmarks", 1), listPage([{ id: "99800008", restricted: true, updatedAt }]));
  };
  const indexReads = () => box.modes.filter(([url]) => url === navigateURL("99800008")).length;
  const backup = async (updatedAt) => {
    listing(updatedAt);
    await box.engine.startBackup();
    await box.drain();
  };
  await backup("1761700000");
  assert.equal(box.stored.works["99800008"].listed, "1761700000");
  index(false);
  await backup("1761800000");
  assert.equal(box.stored.works["99800008"].listed, "1761700000", "not read: the old value stays");
  index(true);
  await backup("1761800000");
  assert.equal(indexReads(), 3);
  assert.equal(box.stored.works["99800008"].listed, "1761800000");
  await box.engine.updateSettings({ weeklyCheck: true });
  const check = async (updatedAt) => {
    listing(updatedAt);
    box.now += CHECK_EVERY_MS;
    await box.drain();
  };
  index(false);
  await check("1761900000");
  assert.equal(box.stored.works["99800008"].listed, "1761800000");
  index(true);
  await check("1761900000");
  assert.equal(indexReads(), 5);
  assert.equal(box.stored.works["99800008"].listed, "1761900000");
});

test("a failed locked file keeps the old list value", async () => {
  const one = lockedFileURL("99800008", "Invented work 99800008", "epub", lockedVersion({ chapters: 1, latestAt: dayOf("2026-10-01") }));
  const two = lockedFileURL("99800008", "Invented work 99800008", "epub", lockedVersion({ chapters: 2, latestAt: dayOf("2026-10-20") }));
  const answers = {
    [listPageURL(USER, "later", 1)]: html(listPageURL(USER, "later", 1), listPage([])),
    [listPageURL(USER, "subscriptions", 1)]: html(listPageURL(USER, "subscriptions", 1), ""),
    [navigateURL("99800008")]: html(navigateURL("99800008"), chapterIndex("99800008")),
    [one]: file(one, epub()),
  };
  const backup = async (updatedAt) => {
    answers[listPageURL(USER, "bookmarks", 1)] = html(listPageURL(USER, "bookmarks", 1), listPage([{ id: "99800008", restricted: true, updatedAt }]));
    await box.engine.updateSettings({ locked: true });
    await box.engine.startBackup();
    await box.drain();
  };
  const box = harness(answers);
  await box.engine.noteUser(USER);
  await backup("1761700000");
  assert.equal(box.stored.works["99800008"].listed, "1761700000");
  answers[navigateURL("99800008")] = html(navigateURL("99800008"), chapterIndex("99800008", { chapters: [["998000081", "2026-10-01"], ["998000082", "2026-10-20"]] }));
  answers[two] = file(two, epub(), 500);
  await backup("1761800000");
  assert.equal(box.stored.works["99800008"].listed, "1761700000");
  assert.equal(box.stored.works["99800008"].copy.updatedAt, lockedVersion({ chapters: 1, latestAt: dayOf("2026-10-01") }));
  answers[two] = file(two, epub());
  await backup("1761800000");
  assert.equal(box.stored.works["99800008"].copy.updatedAt, lockedVersion({ chapters: 2, latestAt: dayOf("2026-10-20") }));
  assert.equal(box.stored.works["99800008"].listed, "1761800000");
});

test("a locked copy is redone after a format change", async () => {
  const epubFile = lockedFileURL("99800008", "Invented work 99800008", "epub", lockedVersion({ chapters: 1, latestAt: dayOf("2026-10-01") }));
  const pdfFile = lockedFileURL("99800008", "Invented work 99800008", "pdf", lockedVersion({ chapters: 1, latestAt: dayOf("2026-10-01") }));
  const pdf = new Uint8Array(2_000);
  pdf.set(new TextEncoder().encode("%PDF-1.7"));
  const box = harness({ [navigateURL("99800008")]: html(navigateURL("99800008"), chapterIndex("99800008")), [epubFile]: file(epubFile, epub()), [pdfFile]: { ...file(pdfFile, pdf), contentType: "application/pdf" } });
  await box.engine.updateSettings({ locked: true });
  await box.engine.notePage(readWorkPage(workPage("99800008", { restricted: true })), "bookmark");
  await box.drain();
  await box.engine.updateSettings({ format: "pdf" });
  await box.engine.notePage(readWorkPage(workPage("99800008", { restricted: true })), "visit");
  await box.drain();
  assert.deepEqual(box.fileModes.map(([url]) => url), [epubFile, pdfFile]);
  assert.equal(box.stored.works["99800008"].copy.format, "pdf");
});

test("a signed-out 403 or login page for a work is locked, not a stop", async () => {
  const login = '<html><body class="logged-out"><form id="new_user" action="/users/login" method="post"></form></body></html>';
  assert.deepEqual(classifyAnswer(html(workURL("99800001"), login, 403), "page", NOW), { kind: "skip", code: "needs_sign_in" });
  assert.deepEqual(classifyAnswer(html(workURL("99800001"), login, 418), "page", NOW), { kind: "skip", code: "needs_sign_in" });
  assert.deepEqual(classifyAnswer(html(workURL("99800001"), login), "page", NOW), { kind: "skip", code: "needs_sign_in" });
  assert.deepEqual(classifyAnswer(html(workURL("99800001"), "<h2>Error 403</h2>", 403), "page", NOW), { kind: "stop", code: "forbidden", waitMs: null });
  assert.deepEqual(classifyAnswer(html(workURL("99800001"), workPage("99800001", { signedIn: false })), "page", NOW), { kind: "ok" });
  for (const status of [403, 200]) {
    const box = harness({ [workURL("99800001")]: html(workURL("99800001"), login, status) });
    await box.engine.noteWork("99800001", "bookmark");
    await box.drain();
    assert.equal(box.stored.pacer.stopped, null, String(status));
    assert.equal(box.stored.works["99800001"].restricted, true, String(status));
    assert.equal(box.stored.works["99800001"].skipped, "locked", String(status));
  }
});

test("a busy file fetcher is not a stop", async () => {
  const box = harness({ [navigateURL("99800008")]: html(navigateURL("99800008"), chapterIndex("99800008")) });
  box.ports.fetchFile = async (url, credentials) => {
    box.fileModes.push([url, credentials]);
    return { kind: "failed", code: "busy" };
  };
  await box.engine.updateSettings({ locked: true });
  await box.engine.notePage(readWorkPage(workPage("99800001")), "bookmark");
  for (let i = 0; i < 5; i += 1) box.now += await box.engine.tick();
  assert.equal(box.stored.pacer.stopped, null);
  assert.equal(box.stored.pacer.window.reads, 0);
  assert.equal(box.stored.queue[0].attempts, 0);
  box.engine = new KeepACopy(box.ports);
  box.stored.queue = [];
  await box.engine.notePage(readWorkPage(workPage("99800008", { restricted: true })), "bookmark");
  for (let i = 0; i < 6; i += 1) box.now += await box.engine.tick();
  assert.equal(box.stored.works["99800008"].skipped, null);
  assert.equal(box.stored.pacer.stopped, null);
  assert.equal(box.stored.pacer.window.reads, 1);
  assert.equal(box.stored.queue[0].attempts, 0);
  assert.equal(box.modes.filter(([url]) => url === navigateURL("99800008")).length, 1, "its Chapter Index is read once");
});

test("a locked work's file has its own turn", async () => {
  const lockedFile = lockedFileURL("99800008", "Invented work 99800008", "epub", lockedVersion({ chapters: 1, latestAt: dayOf("2026-10-01") }));
  const box = harness({ [navigateURL("99800008")]: html(navigateURL("99800008"), chapterIndex("99800008")), [lockedFile]: file(lockedFile, epub()) });
  await box.engine.updateSettings({ locked: true });
  await box.engine.notePage(readWorkPage(workPage("99800008", { restricted: true })), "bookmark");
  const wait = await box.engine.tick();
  assert.deepEqual(box.requests, [navigateURL("99800008")]);
  assert.ok(wait >= PAGE_GAP_MS, `${wait} ms`);
  box.now += wait;
  await box.engine.tick();
  assert.deepEqual(box.requests, [navigateURL("99800008"), lockedFile]);
  assert.deepEqual(box.fileModes, [[lockedFile, "omit"]]);
  assert.equal(box.stored.pacer.window.reads, 2);
});

test("a redirected locked file is not followed", async () => {
  const lockedFile = lockedFileURL("99800008", "Invented work 99800008", "epub", lockedVersion({ chapters: 1, latestAt: dayOf("2026-10-01") }));
  const box = harness({ [navigateURL("99800008")]: html(navigateURL("99800008"), chapterIndex("99800008")), [lockedFile]: { kind: "redirect", url: lockedFile } });
  await box.engine.updateSettings({ locked: true });
  await box.engine.notePage(readWorkPage(workPage("99800008", { restricted: true })), "bookmark");
  await box.drain();
  assert.deepEqual(box.requests, [navigateURL("99800008"), lockedFile]);
  assert.deepEqual((await box.engine.view()).skipped, { no_download: 1 });
});

test("a busy answer keeps its Retry-After whatever its body", async (t) => {
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  const failing = () => new ReadableStream({ pull(controller) { controller.error(new TypeError("reset")); } });
  for (const [what, status, body, headers] of [
    ["declared over the limit", 429, () => "x".repeat(2_000), { "content-length": "2000" }],
    ["over the limit", 503, () => "x".repeat(2_000), {}],
    ["a body that fails", 429, failing, {}],
  ]) {
    for (const as of ["text", "file"]) {
      globalThis.fetch = async () => new Response(body(), { status, headers: { "content-type": "text/html", "retry-after": "3600", ...headers } });
      const answer = await requestAO3(workURL("99800005"), as, 5_000, 1_000);
      assert.equal(answer.kind, "response", `${what}, ${as}`);
      assert.deepEqual(classifyAnswer(answer, as === "text" ? "page" : "epub", NOW), { kind: "retry", waitMs: 3_600_000, ...(status === 503 ? { server: true } : {}) }, `${what}, ${as}`);
    }
  }
  globalThis.fetch = async () => new Response("x".repeat(2_000), { status: 200, headers: { "content-type": "text/html", "retry-after": "3600" } });
  assert.deepEqual(await requestAO3(workURL("99800005"), "text", 5_000, 1_000), { kind: "failed", code: "too_large" });
  globalThis.fetch = async () => new Response(failing(), { status: 200 });
  assert.deepEqual(await requestAO3(workURL("99800005"), "text", 5_000, 1_000), { kind: "failed", code: "network" });
});

test("a signed-out request sent off AO3 is a busy answer, its page unread", async (t) => {
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  globalThis.fetch = async () => {
    const outside = new Response("down", { status: 200, headers: { "content-type": "text/html" } });
    Object.defineProperty(outside, "url", { value: "https://status.example.invalid/maintenance" });
    return outside;
  };
  for (const as of ["text", "file"]) {
    const answer = await requestAO3(workURL("99800005"), as, 5_000, 1_000_000);
    assert.deepEqual(answer, { kind: "redirect", url: "https://status.example.invalid/maintenance" }, as);
    assert.deepEqual(classifyAnswer(answer, as === "text" ? "page" : "epub", NOW), { kind: "retry", waitMs: null }, as);
  }
  const elsewhere = { ...html("https://status.example.invalid/x", "<h2>Error 404</h2>", 404) };
  assert.deepEqual(classifyAnswer(elsewhere, "page", NOW), { kind: "retry", waitMs: null }, "whatever the outside site answers");
  assert.deepEqual(classifyAnswer({ kind: "redirect", url: navigateURL("99800005") }, "session", NOW), { kind: "skip", code: "needs_sign_in" });
});

test("a work sent off AO3 waits 20 seconds, then every minute", async () => {
  const outside = { kind: "redirect", url: "https://status.example.invalid/maintenance" };
  const box = harness({ [workURL("99800001")]: outside, [workURL("99800002")]: html(workURL("99800002"), workPage("99800002")) });
  await box.engine.noteWork("99800001", "bookmark");
  await box.engine.noteWork("99800002", "bookmark");
  const waits = [];
  for (let i = 0; i < 3; i += 1) {
    const wait = await box.engine.tick();
    waits.push(wait);
    box.now += wait;
  }
  assert.deepEqual(waits, [BUSY_FIRST_MS, BUSY_EVERY_MS, BUSY_EVERY_MS]);
  assert.deepEqual(box.requests, Array(3).fill(workURL("99800001")));
  assert.equal(box.stored.works["99800001"].skipped, null);
});

test("background reads works signed out and lists signed in", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const realFetch = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url, init) => {
    asked.push([String(url), init?.credentials]);
    if (String(url).includes("/downloads/")) return new Response(epub(), { headers: { "content-type": "application/epub+zip" } });
    const text = String(url).includes("/users/") ? listPage([]) : workPage("99800005");
    return new Response(text, { headers: { "content-type": "text/html; charset=utf-8" } });
  };
  t.after(() => { globalThis.fetch = realFetch; });
  const fetched = await requestAO3(epubLink("99800005"), "file", 5_000, 1_000_000);
  URL.revokeObjectURL(fetched.handle);
  const locked = await requestAO3(epubLink("99800006"), "file", 5_000, 1_000_000, "include");
  URL.revokeObjectURL(locked.handle);
  assert.deepEqual(asked.splice(0), [[epubLink("99800005"), "omit"], [epubLink("99800006"), "include"]]);

  const listener = () => ({ addListener() {} });
  const install = () => {
    const stored = {};
    return installKeepACopy({
      runtime: { id: "keep", sendMessage: async () => null, onConnect: listener(), onMessage: listener() },
      storage: { local: { get: async (key) => structuredClone({ [key]: stored[key] }), set: async (items) => { Object.assign(stored, structuredClone(items)); } } },
      alarms: { create() {}, get: async () => ({ name: "keep-a-copy" }), onAlarm: listener() },
      downloads: { download: async () => 1, search: async () => [], removeFile: async () => undefined, cancel: async () => undefined, erase: async () => [], onChanged: { addListener() {}, removeListener() {} } },
    }).engine;
  };
  const work = install();
  await work.noteWork("99800005", "bookmark");
  await work.tick();
  const lists = install();
  await lists.noteUser(USER);
  await lists.startBackup();
  await lists.tick();
  assert.deepEqual(asked, [[workURL("99800005"), "omit"], [listPageURL(USER, "bookmarks", 1), "include"]]);
});

const htmlOnly = (id, options = {}) => workPage(id, { ...options, formats: ["html"] })
  .replace('<button class="hidden">Download</button>\n      <ul class="expandable secondary">', '<button class="collapsed">Download</button>\n      <ul class="expandable secondary hidden">');
const htmlOnlyPage = (id) => html(workURL(id), htmlOnly(id));
const neither = (id, options = {}) => workPage(id, { ...options, formats: ["pdf"] });
const neitherPage = (id) => html(workURL(id), neither(id));

test("reads a Download menu with only HTML", () => {
  const page = readWorkPage(htmlOnly("99800123"));
  assert.equal(page.workId, "99800123");
  assert.equal(page.title, "Invented work 99800123");
  assert.deepEqual(Object.keys(page.downloads), ["html"]);
  assert.equal(page.downloads.html.url, `${AO3_ORIGIN}/downloads/99800123/Invented_work.html?updated_at=1761700000`);
});

test("a missing format stops the queue without skipping", async () => {
  const box = harness({ [workURL("99800001")]: neitherPage("99800001"), [workURL("99800002")]: neitherPage("99800002"), [workURL("99800003")]: neitherPage("99800003") });
  for (const id of ["99800001", "99800002", "99800003"]) await box.engine.noteWork(id, "bookmark");
  const wait = await box.engine.tick();
  assert.deepEqual(box.requests, [workURL("99800001")]);
  assert.equal(wait, FORMAT_OFF_MS);
  assert.equal(box.stored.pacer.stopped.code, "format_off");
  assert.equal(box.stored.pacer.stopped.until, box.now + FORMAT_OFF_MS);
  assert.deepEqual(box.stored.queue.map((queued) => queued.workId), ["99800001", "99800002", "99800003"]);
  assert.equal(box.stored.works["99800001"].skipped, null);
  assert.equal(box.stored.pacer.misses, 0);
  const view = await box.engine.view();
  assert.deepEqual(view.skipped, {});
  assert.equal(view.waiting, 3);
  assert.equal(view.stopped.code, "format_off");
  assert.equal(view.stopped.unavailable, undefined);
  box.now += FORMAT_OFF_MS - 1;
  assert.equal(await box.engine.tick(), 1);
  assert.equal(box.requests.length, 1);
});

test("a format stop rechecks a single work", async () => {
  const box = harness({ [workURL("99800001")]: neitherPage("99800001"), [workURL("99800002")]: neitherPage("99800002"), [workURL("99800003")]: neitherPage("99800003") });
  for (const id of ["99800001", "99800002", "99800003"]) await box.engine.noteWork(id, "bookmark");
  await box.engine.tick();
  for (let looks = 2; looks <= 6; looks += 1) {
    box.now += FORMAT_OFF_MS;
    assert.equal(await box.engine.tick(), FORMAT_OFF_MS);
    assert.equal(box.requests.length, looks);
    assert.equal(box.requests.at(-1), workURL("99800001"));
  }
  const view = await box.engine.view();
  assert.equal(view.stopped.code, "format_off");
  assert.equal(view.stopped.unavailable, undefined);
  assert.deepEqual(view.skipped, {});
  assert.equal(view.waiting, 3);
  assert.equal(box.stored.queue[0].attempts ?? 0, 0);
  assert.equal(box.stored.pacer.failures ?? 0, 0);
  assert.equal(box.stored.pacer.retries, 0);
  assert.equal(box.stored.pacer.stopped.fromAO3, true);
  box.now += FORMAT_OFF_MS;
  assert.equal((await box.engine.view()).stopped.code, "format_off");
});

test("the format coming back resumes every waiting work", async () => {
  const answers = { [workURL("99800001")]: neitherPage("99800001"), [workURL("99800002")]: neitherPage("99800002") };
  const box = harness(answers);
  await box.engine.noteWork("99800001", "bookmark");
  await box.engine.noteWork("99800002", "bookmark");
  await box.engine.tick();
  for (const id of ["99800001", "99800002"]) {
    answers[workURL(id)] = html(workURL(id), workPage(id));
    answers[epubLink(id)] = file(epubLink(id), epub());
  }
  box.now += FORMAT_OFF_MS;
  await box.drain();
  assert.deepEqual(box.requests, [workURL("99800001"), workURL("99800001"), epubLink("99800001"), workURL("99800002"), epubLink("99800002")]);
  assert.equal(box.saved.length, 2);
  assert.equal(box.stored.pacer.stopped, null);
  assert.equal(box.stored.pacer.formatOff, undefined);
  assert.deepEqual((await box.engine.view()).skipped, {});
});

test("a page with no download links skips only that work", async () => {
  const none = workPage("99800001", { formats: [] });
  const box = harness({ [workURL("99800001")]: html(workURL("99800001"), none), [workURL("99800002")]: html(workURL("99800002"), workPage("99800002")), [epubLink("99800002")]: file(epubLink("99800002"), epub()) });
  await box.engine.noteWork("99800001", "bookmark");
  await box.engine.noteWork("99800002", "bookmark");
  await box.drain();
  assert.equal(box.stored.works["99800001"].skipped, "no_download");
  assert.equal(box.stored.pacer.stopped, null);
  assert.equal(box.saved.length, 1);
});

const chapterURL = (id, chapter) => `${AO3_ORIGIN}/works/${id}/chapters/${chapter}`;
const adultURL = (id, chapter) => `${chapterURL(id, chapter)}?view_adult=true`;
const adultNotice = (id, chapter) => html(chapterURL(id, chapter), `<html><body class="logged-out"><ul class="user navigation actions"><li>` +
  `<form id="new_user_session_small" action="/users/login?return_to=%2Fworks%2F${id}" method="post"></form></li></ul><div id="main" class="chapters-show region">` +
  `<h2 class="landmark heading">Adult Content Warning</h2><p class="caution notice">This work could have adult content. If you continue, you have agreed that you are willing to see such content.</p>` +
  `<ul class="actions"><li><a href="/works/${id}/chapters/${chapter}?view_adult=true">Yes, Continue</a></li><li><a href="/">No, Go Back</a></li></ul>` +
  `<li id="work_${id}" class="work blurb group"><h4 class="heading"><a href="/works/${id}">Invented ${id}</a></h4></li></div></body></html>`);

test("an adult notice is not a sign-in page", () => {
  assert.deepEqual(classifyAnswer(adultNotice("99800001", "998000201"), "page", NOW), { kind: "ok" });
  assert.equal(adultNoticeChapter(adultNotice("99800001", "998000201"), "99800001"), "998000201");
  assert.equal(adultNoticeChapter(adultNotice("99800001", "998000201"), "99800002"), null);
  assert.equal(adultNoticeChapter({ ...adultNotice("99800001", "998000201"), url: workURL("99800001") }, "99800001"), null);
  assert.equal(adultNoticeChapter({ ...adultNotice("99800001", "998000201"), url: adultURL("99800001", "998000201") }, "99800001"), null);
  assert.equal(adultNoticeChapter(html(chapterURL("99800001", "998000201"), workPage("99800001")), "99800001"), null);
});

test("an adult notice reads its chapter", async () => {
  const box = harness({
    [workURL("99800001")]: adultNotice("99800001", "998000201"),
    [adultURL("99800001", "998000201")]: html(adultURL("99800001", "998000201"), workPage("99800001")),
    [epubLink("99800001")]: file(epubLink("99800001"), epub()),
  });
  const at = [];
  const fetchPage = box.ports.fetchPage;
  box.ports.fetchPage = async (url, credentials) => (at.push(box.now), fetchPage(url, credentials));
  await box.engine.noteWork("99800001", "bookmark");
  await box.drain();
  assert.deepEqual(box.requests, [workURL("99800001"), adultURL("99800001", "998000201"), epubLink("99800001")]);
  assert.deepEqual(box.modes.map(([, credentials]) => credentials), ["omit", "omit"]);
  assert.ok(at[1] - at[0] >= PAGE_GAP_MS);
  assert.equal(box.saved.length, 1);
  assert.equal(box.stored.works["99800001"].restricted, false);
  assert.equal(box.stored.works["99800001"].skipped, null);
  assert.equal(box.stored.pacer.stopped, null);
});

test("a busy chapter read is tried again at the chapter", async () => {
  let busy = true;
  const box = harness({
    [workURL("99800001")]: adultNotice("99800001", "998000201"),
    [adultURL("99800001", "998000201")]: () => (busy ? (busy = false, html(adultURL("99800001", "998000201"), "", 503)) : html(adultURL("99800001", "998000201"), workPage("99800001"))),
    [epubLink("99800001")]: file(epubLink("99800001"), epub()),
  });
  await box.engine.noteWork("99800001", "bookmark");
  await box.drain();
  assert.deepEqual(box.requests, [workURL("99800001"), adultURL("99800001", "998000201"), adultURL("99800001", "998000201"), epubLink("99800001")]);
  assert.equal(box.saved.length, 1);
});

test("a stored chapter is read after a restart", async () => {
  const box = harness({
    [workURL("99800001")]: adultNotice("99800001", "998000201"),
    [adultURL("99800001", "998000201")]: html(adultURL("99800001", "998000201"), workPage("99800001")),
    [epubLink("99800001")]: file(epubLink("99800001"), epub()),
  });
  await box.engine.noteWork("99800001", "bookmark");
  for (let i = 0; i < 5 && box.requests.length === 0; i += 1) box.now += (await box.engine.tick()) ?? 0;
  assert.equal(box.stored.queue[0].chapter, "998000201");
  box.engine = new KeepACopy(box.ports);
  await box.drain();
  assert.deepEqual(box.requests, [workURL("99800001"), adultURL("99800001", "998000201"), epubLink("99800001")]);
  assert.equal(box.saved.length, 1);
});

test("a locked work behind an adult notice is locked", async () => {
  const box = harness({ [workURL("99800001")]: adultNotice("99800001", "998000201"), [adultURL("99800001", "998000201")]: loginPage() });
  await box.engine.noteWork("99800001", "bookmark");
  await box.drain();
  assert.deepEqual(box.requests, [workURL("99800001"), adultURL("99800001", "998000201")]);
  assert.equal(box.stored.works["99800001"].restricted, true);
  assert.equal(box.stored.pacer.stopped, null);
});

test("a chapter gone since its notice is no download", async () => {
  const box = harness({ [workURL("99800001")]: adultNotice("99800001", "998000201") });
  await box.engine.noteWork("99800001", "bookmark");
  await box.drain();
  assert.deepEqual(box.requests, [workURL("99800001"), adultURL("99800001", "998000201")]);
  assert.equal(box.stored.works["99800001"].skipped, "no_download");
});

test("a second adult notice is no download", async () => {
  const box = harness({
    [workURL("99800001")]: adultNotice("99800001", "998000201"),
    [adultURL("99800001", "998000201")]: { ...adultNotice("99800001", "998000201"), url: adultURL("99800001", "998000201") },
  });
  await box.engine.noteWork("99800001", "bookmark");
  await box.drain();
  assert.deepEqual(box.requests, [workURL("99800001"), adultURL("99800001", "998000201")]);
  assert.equal(box.stored.works["99800001"].skipped, "no_download");
  assert.equal(box.stored.works["99800001"].restricted, false);
  assert.deepEqual(box.stored.queue, []);
});

test("adult notices don't stop the queue", async () => {
  const ids = Array.from({ length: MISSES_MAX + 1 }, (_, i) => String(99800001 + i));
  const box = harness(Object.fromEntries(ids.flatMap((id) => [
    [workURL(id), adultNotice(id, `9980${id}`)],
    [adultURL(id, `9980${id}`), html(adultURL(id, `9980${id}`), workPage(id))],
    [epubLink(id), file(epubLink(id), epub())],
  ])));
  for (const id of ids) await box.engine.noteWork(id, "bookmark");
  await box.drain(200);
  assert.equal(box.saved.length, ids.length);
  assert.equal(box.stored.pacer.stopped, null);
  assert.equal(box.requests.length, ids.length * 3);
});

test("an unreadable EPUB link skips only that work", async () => {
  const odd = workPage("99800001").replace("/downloads/99800001/Invented_work.epub?updated_at=1761700000", "/downloads/99800001/Invented_work.epub");
  assert.deepEqual(readWorkPage(odd).unread, ["epub"]);
  assert.equal(readWorkPage(workPage("99800001")).unread, undefined);
  assert.equal(readWorkPage(neither("99800001")).unread, undefined);
  const box = harness({ [workURL("99800001")]: html(workURL("99800001"), odd) });
  await box.engine.noteWork("99800001", "bookmark");
  await box.drain();
  assert.equal(box.stored.works["99800001"].skipped, "no_download");
  assert.equal(box.stored.pacer.stopped, null);
  assert.equal(box.stored.pacer.formatOff, undefined);
  await box.engine.notePage(readWorkPage(odd.replaceAll("/downloads/99800001/", "/downloads/99800002/")), "visit");
  assert.equal(box.stored.pacer.stopped, null);
});

test("another stop in force is left alone on a format-off page", async () => {
  const forbidden = { ...html(workURL("99800001"), "<h2>Error 403</h2>", 403), retryAfter: String(12 * 60 * 60) };
  const answers = { [workURL("99800001")]: forbidden };
  const box = harness(answers);
  await box.engine.noteWork("99800001", "bookmark");
  await box.engine.tick();
  const until = box.stored.pacer.stopped.until;
  assert.equal(box.stored.pacer.stopped.code, "forbidden");
  assert.equal(until, box.now + 12 * 60 * 60_000);
  await box.engine.notePage(readWorkPage(neither("99800007")), "visit");
  assert.equal(box.stored.pacer.stopped.code, "forbidden");
  assert.equal(box.stored.pacer.stopped.until, until);
  assert.equal(box.stored.pacer.formatOff, "epub");
  answers[workURL("99800001")] = neitherPage("99800001");
  box.now = until;
  assert.equal(await box.engine.tick(), FORMAT_OFF_MS);
  assert.equal(box.requests.length, 2);
  assert.equal(box.stored.pacer.stopped.code, "format_off");
});

test("an open page reports the format off without a request", async () => {
  const box = harness({ [workURL("99800001")]: html(workURL("99800001"), workPage("99800001")), [epubLink("99800001")]: file(epubLink("99800001"), epub()) });
  await box.engine.notePage(readWorkPage(neither("99800007")), "visit");
  assert.equal(box.stored.pacer.stopped.code, "format_off");
  assert.deepEqual(box.stored.works, {});
  await box.engine.notePage(readWorkPage(neither("99800001")), "bookmark");
  assert.equal(await box.engine.tick(), FORMAT_OFF_MS);
  assert.deepEqual(box.requests, []);
  assert.deepEqual(box.stored.queue.map((queued) => queued.workId), ["99800001"]);
  assert.equal(box.stored.works["99800001"].skipped, null);
  await box.engine.notePage(readWorkPage(workPage("99800009")), "visit");
  assert.equal(box.stored.pacer.stopped, null);
  await box.drain();
  assert.deepEqual(box.requests, [workURL("99800001"), epubLink("99800001")]);
  assert.equal(box.saved.length, 1);
  assert.equal(box.stored.works["99800009"], undefined);
});

test("locked works are not requested while the format is off", async () => {
  const lockedFile = lockedFileURL("99800008", "Invented work 99800008", "epub", lockedVersion({ chapters: 1, latestAt: dayOf("2026-10-01") }));
  const answers = { [navigateURL("99800008")]: html(navigateURL("99800008"), chapterIndex("99800008")), [lockedFile]: file(lockedFile, epub()) };
  const box = harness(answers);
  await box.engine.updateSettings({ locked: true });
  await box.engine.noteUser(USER);
  await box.engine.notePage(readWorkPage(neither("99800008", { restricted: true })), "visit");
  await box.engine.notePage(readWorkPage(neither("99800008", { restricted: true })), "bookmark");
  assert.equal(box.stored.pacer.stopped.code, "format_off");
  assert.deepEqual(box.stored.queue.map((queued) => queued.workId), ["99800008"]);
  for (let i = 0; i < 3; i += 1) {
    box.now += FORMAT_OFF_MS;
    assert.equal(await box.engine.tick(), FORMAT_OFF_MS);
  }
  assert.deepEqual(box.requests, []);
  assert.equal(box.stored.works["99800008"].skipped, null);
  box.stored.works["99800002"] = { workId: "99800002", title: "T", author: "A", fandom: "F", complete: true, restricted: false, setAside: [], skipped: null,
    copy: { downloadId: 1, filename: "x/F/T – A (99800002).epub", path: null, bytes: 2_000, format: "epub", updatedAt: "1761700000", savedAt: NOW } };
  box.engine = new KeepACopy(box.ports);
  answers[workURL("99800002")] = neitherPage("99800002");
  box.now += FORMAT_OFF_MS;
  assert.equal(await box.engine.tick(), FORMAT_OFF_MS);
  assert.deepEqual(box.requests, [workURL("99800002")]);
  assert.notEqual(box.stored.works["99800002"].copy, null);
  assert.equal(box.stored.works["99800002"].skipped, null);
  answers[workURL("99800002")] = html(workURL("99800002"), workPage("99800002"));
  box.now += FORMAT_OFF_MS;
  await box.drain();
  assert.deepEqual(box.requests, [workURL("99800002"), workURL("99800002"), navigateURL("99800008"), lockedFile]);
  assert.equal(box.saved.length, 1);
  assert.equal(box.stored.pacer.formatOff, undefined);
});

test("a backup with the format off reads lists and checks one work", async () => {
  const box = backupBox({ bookmarks: ["99800001", "99800002", "99800003"], extra: { [workURL("99800001")]: neitherPage("99800001"), [workURL("99800002")]: neitherPage("99800002"), [workURL("99800003")]: neitherPage("99800003") } });
  await box.engine.noteUser(USER);
  await box.engine.startBackup();
  await step(box, 3);
  assert.equal(await box.engine.tick(), FORMAT_OFF_MS);
  assert.deepEqual(box.requests.slice(3), [workURL("99800001")]);
  assert.equal(box.stored.pacer.stopped.code, "format_off");
  let view = await box.engine.view();
  assert.deepEqual(view.skipped, {});
  assert.equal(view.backup.total, 3);
  assert.equal(view.backup.done, 0);
  assert.equal(view.backup.estimateMs, null);
  assert.equal(box.quiet.at(-1), false);
  box.now += FORMAT_OFF_MS;
  assert.equal(await box.engine.tick(), FORMAT_OFF_MS);
  assert.equal(box.requests.length, 5);
  const later = backupBox({ bookmarks: ["99800001"], extra: { [workURL("99800001")]: neitherPage("99800001") } });
  await later.engine.noteUser(USER);
  await later.engine.notePage(readWorkPage(neither("99800007")), "visit");
  await later.engine.startBackup();
  assert.equal(await later.engine.tick(), FORMAT_OFF_MS);
  assert.deepEqual(later.requests, []);
  later.now += FORMAT_OFF_MS;
  await step(later, 4);
  assert.deepEqual(later.requests.slice(3), [workURL("99800001")]);
  assert.equal(later.stored.pacer.stopped.code, "format_off");
  view = await later.engine.view();
  assert.equal(view.backup.total, 1);
});

test("a changed copy waits while the format is off", async () => {
  const answers = { [workURL("99800001")]: html(workURL("99800001"), workPage("99800001")), [epubLink("99800001")]: file(epubLink("99800001"), epub()) };
  const box = harness(answers);
  await box.engine.noteWork("99800001", "bookmark");
  await box.drain();
  assert.equal(box.saved.length, 1);
  await box.engine.notePage(readWorkPage(neither("99800001", { updatedAt: "1761800000" })), "visit");
  assert.equal(box.stored.pacer.stopped.code, "format_off");
  assert.equal(box.stored.works["99800001"].copy.updatedAt, "1761700000");
  assert.equal(box.stored.works["99800001"].skipped, null);
  assert.deepEqual(box.removed, []);
  assert.equal((await box.engine.view()).withCopy, 1);
  assert.deepEqual(box.stored.queue.map((queued) => queued.workId), ["99800001"]);
});

test("a format AO3 offers is unaffected by the stop", async () => {
  const pdfLink = (id) => `${AO3_ORIGIN}/downloads/${id}/Invented_work.pdf?updated_at=1761700000`;
  const pdfFile = (url) => ({ ...file(url, new TextEncoder().encode(`%PDF-1.7\n${"x".repeat(400)}`)), contentType: "application/pdf" });
  const box = harness({ [workURL("99800001")]: neitherPage("99800001"), [pdfLink("99800001")]: pdfFile(pdfLink("99800001")) });
  await box.engine.noteWork("99800001", "bookmark");
  await box.engine.tick();
  assert.equal(box.stored.pacer.stopped.code, "format_off");
  assert.equal(box.stored.settings.format, "epub");
  await box.engine.updateSettings({ format: "pdf" });
  assert.equal(box.stored.pacer.stopped, null);
  assert.equal(box.stored.pacer.formatOff, undefined);
  await box.drain();
  assert.equal(box.saved.length, 1);
  assert.equal(box.saved[0].format, "pdf");
  const chosen = harness({ [workURL("99800002")]: neitherPage("99800002"), [pdfLink("99800002")]: pdfFile(pdfLink("99800002")) });
  await chosen.engine.updateSettings({ format: "pdf" });
  await chosen.engine.noteWork("99800002", "bookmark");
  await chosen.drain();
  assert.equal(chosen.saved.length, 1);
  assert.equal(chosen.stored.pacer.stopped, null);
  const html5 = harness({ [workURL("99800003")]: neitherPage("99800003") });
  await html5.engine.updateSettings({ format: "html" });
  await html5.engine.noteWork("99800003", "bookmark");
  assert.equal(await html5.engine.tick(), FORMAT_OFF_MS);
  assert.equal(html5.stored.pacer.stopped.code, "format_off");
});

test("a format stop from elsewhere holds this queue too", async () => {
  const answers = { [workURL("99800001")]: neitherPage("99800001") };
  const box = harness(answers);
  await box.engine.noteWork("99800001", "bookmark");
  await box.engine.holdUntil(box.now + 60 * 60_000, "format_off");
  assert.equal(await box.engine.tick(), 60 * 60_000);
  assert.deepEqual(box.requests, []);
  assert.equal(box.stored.pacer.formatOff, "epub");
  box.now += 60 * 60_000;
  assert.equal(await box.engine.tick(), FORMAT_OFF_MS);
  assert.deepEqual(box.requests, [workURL("99800001")]);
  assert.equal(box.stored.works["99800001"].skipped, null);
});

test("switched off, a page reports nothing about the format", async () => {
  const off = harness();
  await off.engine.updateSettings({ enabled: false });
  await off.engine.notePage(readWorkPage(neither("99800007")), "visit");
  await off.engine.updateSettings({ enabled: true });
  assert.equal(off.stored.pacer.stopped, null);
  assert.equal(off.stored.pacer.formatOff, undefined);
  const none = harness();
  none.engine = new KeepACopy(none.ports, undefined, null);
  await none.engine.notePage(readWorkPage(neither("99800007")), "visit");
  assert.equal((await none.engine.view()).stopped, null);
  assert.equal(none.stored, undefined);
});

test("a late script injection is not a fresh page", () => {
  assert.equal(justLoaded(0), true);
  assert.equal(justLoaded(1_500), true);
  assert.equal(justLoaded(JUST_LOADED_MS), true);
  assert.equal(justLoaded(JUST_LOADED_MS + 1), false);
  assert.equal(justLoaded(6 * 60 * 60_000), false);
  assert.equal(justLoaded(Number.NaN), false);
});

test("an unreadable format link ends the wait as that work's issue", async () => {
  const odd = workPage("99800001").replace("/downloads/99800001/Invented_work.epub?updated_at=1761700000", "/downloads/99800001/Invented_work.epub");
  const answers = { [workURL("99800001")]: neitherPage("99800001"), [workURL("99800002")]: html(workURL("99800002"), workPage("99800002")), [epubLink("99800002")]: file(epubLink("99800002"), epub()) };
  const box = harness(answers);
  await box.engine.noteWork("99800001", "bookmark");
  await box.engine.noteWork("99800002", "bookmark");
  await box.engine.tick();
  answers[workURL("99800001")] = html(workURL("99800001"), odd);
  box.now += FORMAT_OFF_MS;
  await box.drain();
  assert.equal(box.stored.works["99800001"].skipped, "no_download");
  assert.equal(box.stored.pacer.formatOff, undefined);
  assert.equal(box.saved.length, 1);
});

test("only a fresh page reports what AO3 offers", async () => {
  const box = harness({ [workURL("99800001")]: neitherPage("99800001") });
  await box.engine.notePage(readWorkPage(neither("99800007")), "visit");
  const until = box.stored.pacer.stopped.until;
  await box.engine.notePage(readWorkPage(workPage("99800001")), "kudos");
  assert.equal(box.stored.pacer.stopped.code, "format_off");
  assert.equal(box.stored.pacer.stopped.until, until);
  assert.deepEqual(box.stored.queue, [{ workId: "99800001", pace: "reader" }]);
  await box.engine.notePage(readWorkPage(workPage("99800009")), "visit", false);
  assert.equal(box.stored.pacer.stopped.code, "format_off");
  assert.equal(await box.engine.tick(), FORMAT_OFF_MS);
  assert.deepEqual(box.requests, []);
  const back = harness();
  await back.engine.notePage(readWorkPage(neither("99800001")), "kudos");
  assert.equal(back.stored.pacer.stopped, null);
  assert.deepEqual(back.stored.queue, [{ workId: "99800001", pace: "reader" }]);
});

test("format stop from a page sets no timer until a work is queued", async () => {
  const box = harness({ [workURL("99800001")]: neitherPage("99800001") });
  await box.engine.notePage(readWorkPage(neither("99800007")), "visit");
  assert.equal(box.stored.pacer.stopped.code, "format_off");
  assert.equal(await box.engine.tick(), null);
  assert.equal((await box.engine.view()).stopped.code, "format_off");
  await box.engine.noteWork("99800001", "bookmark");
  assert.equal(await box.engine.tick(), FORMAT_OFF_MS);
  assert.deepEqual(box.requests, []);
});

test("Pause also holds the format recheck", async () => {
  const box = backupBox({ bookmarks: ["99800001", "99800002"], extra: { [workURL("99800001")]: neitherPage("99800001"), [workURL("99800002")]: neitherPage("99800002") } });
  await box.engine.noteUser(USER);
  await box.engine.startBackup();
  await step(box, 3);
  assert.equal(await box.engine.tick(), FORMAT_OFF_MS);
  const before = box.requests.length;
  await box.engine.stopBackup();
  box.now += 2 * FORMAT_OFF_MS;
  assert.equal(await box.engine.tick(), null);
  assert.equal(box.requests.length, before);
  await box.engine.resumeBackup();
  assert.equal(await box.engine.tick(), FORMAT_OFF_MS);
  assert.equal(box.requests.length, before + 1);
  assert.deepEqual((await box.engine.view()).skipped, {});
});

test("Library works wait for the format the same way", async () => {
  const box = harness({ [workURL("99800001")]: neitherPage("99800001"), [workURL("99800002")]: neitherPage("99800002") });
  box.engine = new KeepACopy(box.ports, { enabled: true, triggers: { bookmark: false, later: false, subscribe: false, kudos: false, open: false }, weeklyCheck: false, format: "epub" }, "account");
  await box.engine.syncLibrary({ keep: [{ workId: "99800001", chapters: null }, { workId: "99800002", chapters: null }], drop: [], whole: true });
  assert.equal(await box.engine.tick(), FORMAT_OFF_MS);
  assert.deepEqual(box.requests, [workURL("99800001")]);
  const view = await box.engine.view();
  assert.deepEqual(view.skipped, {});
  assert.equal(view.waiting, 2);
  assert.equal(view.stopped.code, "format_off");
  box.now += FORMAT_OFF_MS;
  assert.equal(await box.engine.tick(), FORMAT_OFF_MS);
  assert.equal(box.requests.length, 2);
});

test("when the app keeps the list, only queued works are rechecked", async () => {
  const SAFARI = { ...DEFAULT_SETTINGS, locked: true };
  const asked = harness({ [workURL("99800001")]: neitherPage("99800001") });
  asked.ports.ownerLists = true;
  asked.engine = new KeepACopy(asked.ports, SAFARI);
  await asked.engine.want([{ workId: "99800001", have: null, pace: "check" }]);
  assert.equal(await asked.engine.tick(), FORMAT_OFF_MS);
  assert.deepEqual(asked.requests, [workURL("99800001")]);
  assert.equal((await asked.engine.view()).stopped.fromAO3, true);
  assert.equal(asked.stored.works["99800001"].skipped, null);

  const box = harness({ [workURL("99800002")]: neitherPage("99800002") });
  box.ports.ownerLists = true;
  box.engine = new KeepACopy(box.ports, SAFARI);
  await box.engine.want([{ workId: "99800008", have: null, pace: "check" }]);
  await box.engine.holdUntil(box.now + 60 * 60_000, "format_off");
  box.stored.works["99800008"].restricted = true;
  box.stored.works["99800002"] = { workId: "99800002", title: "T", author: "A", fandom: "F", complete: true, restricted: false, setAside: [], skipped: null,
    copy: { downloadId: 1, filename: "x/F/T – A (99800002).epub", path: null, bytes: 2_000, format: "epub", updatedAt: "1761700000", savedAt: NOW } };
  box.engine = new KeepACopy(box.ports, SAFARI);
  box.now += 60 * 60_000;
  assert.equal(await box.engine.tick(), FORMAT_OFF_MS);
  assert.deepEqual(box.requests, []);
  assert.deepEqual(box.stored.queue.map((queued) => queued.workId), ["99800008"]);
  const stopped = (await box.engine.view()).stopped;
  assert.equal(stopped.code, "format_off");
  assert.equal(stopped.fromAO3, undefined);
});

function htmlDownload(id, { chapters = 2, title = `Invented work ${id}` } = {}) {
  const chapter = (n) => chapters === 1
    ? `    <h2 class="toc-heading">${title}</h2>\n    <div class="userstuff"><p>Invented text.</p></div>\n`
    : `<div class="meta group">\n  <h2 class="heading">\n      Chapter ${n}: Invented\n  </h2>\n</div>\n<!--chapter content-->\n<div class="userstuff"><p>Invented text ${n}.</p></div>\n<!--/chapter content-->\n`;
  return `<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Strict//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-strict.dtd">
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="en" lang="en">
<head>
  <meta charset="utf-8" />
  <title>${title} - Sample_Quill - Invented Lanterns</title>
  <style type="text/css">
    p.message { text-align: center; }
    .meta h2 { page-break-before: always; }
    .toc-heading { display: none; }
  </style>
</head>
<body>
<div id="preface">
  <h2 class="toc-heading">Preface</h2>
  <p class="message">
    <b>${title}</b><br />
    Posted originally on the <a href="https://archiveofourown.org/">Archive of Our Own</a> at <a href="https://archiveofourown.org/works/${id}">https://archiveofourown.org/works/${id}</a>.
  </p>
  <div class="meta">
    <dl class="tags">
      <dt>Rating:</dt>
      <dd><a href="https://archiveofourown.org/tags/General%20Audiences">General Audiences</a></dd>
      <dt>Fandom:</dt>
      <dd><a href="https://archiveofourown.org/tags/Invented%20Lanterns">Invented Lanterns</a></dd>
      <dt>Language:</dt>
      <dd>English</dd>
      <dt>Stats:</dt>
      <dd>
        Published: 2026-10-01
        Words: 1,200
        Chapters: ${chapters}/${chapters}
      </dd>
    </dl>
    <h1>${title}</h1>
    <div class="byline">by <a rel="author" href="https://archiveofourown.org/users/LucasLodge/pseuds/LucasLodge">Sample_Quill</a></div>
    <p>Summary</p>
    <blockquote class="userstuff"><p>An invented summary.</p></blockquote>
    <ul>
      <li>Inspired by <a href="https://archiveofourown.org/works/999000999">another invented work</a></li>
    </ul>
  </div>
</div>
<div id="chapters" class="userstuff">
${Array.from({ length: chapters }, (_, i) => chapter(i + 1)).join("")}</div>
<div id="afterword">
  <h2 class="toc-heading">Afterword</h2>
  <p class="message">Please <a href="https://archiveofourown.org/works/${id}/comments/new">drop by the Archive and comment</a> to let the creator know if you enjoyed their work!</p>
</div>
</body>
</html>
`;
}
const htmlLink = (id, updatedAt = "1761700000") => `${AO3_ORIGIN}/downloads/${id}/Invented_work.html?updated_at=${updatedAt}`;
const htmlAnswer = (url, text, extra = {}) => {
  const bytes = new TextEncoder().encode(text);
  return { kind: "response", status: 200, url, contentType: "text/html; charset=utf-8", retryAfter: null, cfMitigated: null,
    bytes: bytes.slice(0, 8_192), size: bytes.length, handle: handleOf(url), htmlWork: ao3HtmlDownload(text), ...extra };
};
const htmlFile = (id, updatedAt) => htmlAnswer(htmlLink(id, updatedAt), htmlDownload(id));
const sitePage = (body, bodyClass = "logged-out") => `<!DOCTYPE html><html lang="en"><head><title>Archive of Our Own</title></head><body class="${bodyClass}"><div id="outer" class="wrapper"><div id="inner" class="wrapper"><div id="main" class="region">${body}</div></div><div id="footer"></div></div></body></html>`;

test("an HTML file is checked whole where it is fetched", async (t) => {
  const realFetch = globalThis.fetch;
  const bodies = {
    [htmlLink("99800005")]: [htmlDownload("99800005"), "text/html; charset=utf-8"],
    [htmlLink("99800006")]: ["<html><head><title>Archive of Our Own</title></head><body><h1>You are in a queue</h1></body></html>", "text/html; charset=utf-8"],
    [htmlLink("99800007")]: [htmlDownload("99800007"), "application/octet-stream"],
    [epubLink("99800008")]: [epub(), "application/epub+zip"],
  };
  globalThis.fetch = async (url) => new Response(bodies[String(url)][0], { headers: { "content-type": bodies[String(url)][1] } });
  t.after(() => { globalThis.fetch = realFetch; });
  const ask = async (url) => {
    const fetched = await requestAO3(url, "file", 5_000, 1_000_000);
    URL.revokeObjectURL(fetched.handle);
    return fetched;
  };
  const five = await ask(htmlLink("99800005"));
  assert.equal(five.htmlWork, "99800005");
  assert.equal(five.size, new TextEncoder().encode(htmlDownload("99800005")).length);
  assert.deepEqual(classifyAnswer(five, "html", NOW), { kind: "ok" });
  const queue = await ask(htmlLink("99800006"));
  assert.equal(queue.htmlWork, null);
  assert.deepEqual(classifyAnswer(queue, "html", NOW), { kind: "skip", code: "not_a_file" });
  assert.equal((await ask(htmlLink("99800007"))).htmlWork, "99800007");
  assert.equal("htmlWork" in (await ask(epubLink("99800008"))), false);
  assert.equal(fromOffscreenAnswer(toOffscreenAnswer(five)).htmlWork, "99800005");
});

test("recognises AO3's HTML download by preface and chapters", () => {
  assert.equal(ao3HtmlDownload(htmlDownload("99800123")), "99800123");
  assert.equal(ao3HtmlDownload(htmlDownload("99800124", { chapters: 1 })), "99800124");
  assert.equal(ao3HtmlDownload(htmlDownload("99800005").replaceAll("https://archiveofourown.org/works/99800005", "http://www.archiveofourown.org/works/99800005")), "99800005");
  assert.equal(ao3HtmlDownload(htmlDownload("99800123", { title: "After https://archiveofourown.org/works/99800456" })), "99800123", "a work named in its title");
  const refused = {
    "a waiting page": "<!DOCTYPE html><html><head><title>Archive of Our Own</title><meta http-equiv=\"refresh\" content=\"20\"></head><body><h1>You are in a queue</h1><p>The Archive is very busy. This page will reload.</p></body></html>",
    "the sign-in page": sitePage('<div id="loginform"><form id="new_user" action="/users/login" method="post"><input type="password" name="user[password]"></form></div>'),
    "a check page": "<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><div id=\"challenge-form\"></div><script src=\"/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1\"></script></body></html>",
    "an error page": sitePage('<div class="error-503 system errors"><h2 class="heading">Error 503</h2><h3 class="heading">The page was responding too slowly.</h3></div>'),
    "a work page": workPage("99800123"),
    "a work page that quotes a download whole": sitePage(htmlDownload("99800123").replace(/^[\s\S]*<body>|<\/body>[\s\S]*$/g, "")),
    "a saved web page": "<html><body><div id=\"preface\"><p class=\"message\">Hello</p></div><div id=\"chapters\"><p>Text</p></div></body></html>",
    "a download with no chapters": htmlDownload("99800123").replace('id="chapters"', 'id="sections"'),
    "a preface that names no work": htmlDownload("99800123").replace(/ at <a href="https:\/\/archiveofourown\.org\/works\/99800123">[^<]*<\/a>/, ""),
    "a preface that names two works": htmlDownload("99800123").replace("</a>.\n  </p>", '</a> and <a href="https://archiveofourown.org/works/99800456">https://archiveofourown.org/works/99800456</a>.\n  </p>'),
    "a work named on another site": htmlDownload("99800123").replaceAll("https://archiveofourown.org/works/99800123\"", "https://archiveofourown.org.example.net/works/99800123\"").replaceAll(">https://archiveofourown.org/works/99800123<", ">elsewhere<"),
    "a message outside the preface": htmlDownload("99800123").replace('<div id="preface">', '<div id="front">').replace('<div id="afterword">', '<div id="preface">'),
    "nothing": "",
    "a download cut short": htmlDownload("99800123").slice(0, -30),
    "a download with no chapter's text": htmlDownload("99800123", { chapters: 1 }).replace('<div class="userstuff"><p>Invented text.</p></div>', ""),
  };
  for (const [what, text] of Object.entries(refused)) assert.equal(ao3HtmlDownload(text), null, what);
  assert.equal(ao3HtmlDownload(htmlDownload("99800456")), "99800456");
});

test("an HTML-only menu copies as HTML with no stop", async () => {
  const box = harness({ [workURL("99800001")]: htmlOnlyPage("99800001"), [htmlLink("99800001")]: htmlFile("99800001") });
  await box.engine.noteWork("99800001", "bookmark");
  await box.drain();
  assert.deepEqual(box.requests, [workURL("99800001"), htmlLink("99800001")]);
  assert.deepEqual(box.fileModes, [[htmlLink("99800001"), "omit"]]);
  assert.equal(box.saved.length, 1);
  assert.equal(box.saved[0].format, "html");
  assert.equal(box.saved[0].filename, `${COPY_FOLDER}/Invented Lanterns/Invented work 99800001 – Sample_Quill (99800001).html`);
  const copy = box.stored.works["99800001"].copy;
  assert.equal(copy.format, "html");
  assert.equal(copy.inPlaceOf, "epub");
  assert.equal(copy.updatedAt, "1761700000");
  assert.equal(box.stored.pacer.stopped, null);
  assert.equal(box.stored.pacer.formatOff, undefined);
  assert.equal(box.stored.pacer.htmlFor, "epub");
  assert.equal(box.stored.settings.format, "epub");
  const view = await box.engine.view();
  assert.equal(view.htmlInstead, true);
  assert.equal(view.stopped, null);
  assert.deepEqual(view.skipped, {});
  assert.equal(view.withCopy, 1);
});

test("refuses HTML that isn't AO3's download of the work", async () => {
  const at = htmlLink("99800001");
  const cases = [
    ["a waiting page", htmlAnswer(at, "<html><head><title>Archive of Our Own</title></head><body><h1>You are in a queue</h1></body></html>"), { skipped: "not_a_file" }],
    ["another work's download", htmlAnswer(at, htmlDownload("99800456")), { skipped: "not_a_file" }],
    ["a download with no chapters", htmlAnswer(at, htmlDownload("99800001").replace('id="chapters"', 'id="sections"')), { skipped: "not_a_file" }],
    ["the work's own page, sent back", htmlAnswer(`${AO3_ORIGIN}/works/99800001`, workPage("99800001")), { skipped: "no_download" }],
    ["the sign-in page", htmlAnswer(`${AO3_ORIGIN}/users/login`, sitePage('<form id="new_user" action="/users/login" method="post"></form>')), { skipped: "no_download" }],
    ["a check page", htmlAnswer(at, '<html><head><title>Just a moment...</title></head><body><div id="challenge-form"></div></body></html>'), { stopped: "challenge" }],
    ["a check page by its header", htmlAnswer(at, htmlDownload("99800001"), { cfMitigated: "challenge" }), { stopped: "challenge" }],
    ["a refusal", htmlAnswer(at, sitePage("<h2>Error 403</h2>"), { status: 403 }), { stopped: "forbidden" }],
    ["an error page", htmlAnswer(at, sitePage('<h2 class="heading">Error 500</h2>'), { status: 500 }), { skipped: "http_error" }],
    ["a file over what Reader opens", htmlAnswer(at, htmlDownload("99800001"), { size: MAX_HTML_BYTES + 1 }), { skipped: "too_large" }],
  ];
  for (const [what, answer, expected] of cases) {
    const box = harness({ [workURL("99800001")]: htmlOnlyPage("99800001"), [at]: answer });
    await box.engine.noteWork("99800001", "bookmark");
    await step(box, 2);
    assert.deepEqual(box.requests, [workURL("99800001"), at], what);
    assert.equal(box.saved.length, 0, what);
    assert.equal(box.stored.works["99800001"].copy, null, what);
    assert.equal(box.stored.works["99800001"].skipped, expected.skipped ?? null, what);
    assert.equal(box.stored.pacer.stopped?.code ?? null, expected.stopped ?? null, what);
    assert.equal(box.released.length, 1, `${what}: the file is let go`);
  }
  const busy = harness({ [workURL("99800001")]: htmlOnlyPage("99800001"), [at]: htmlAnswer(at, sitePage("<h2>Error 503</h2>"), { status: 503 }) });
  await busy.engine.noteWork("99800001", "bookmark");
  await step(busy, 2);
  assert.equal(busy.saved.length, 0);
  assert.equal(busy.stored.works["99800001"].skipped, null);
  assert.equal(busy.stored.pacer.retries, 1);
});

async function standIns(ids, answers = {}) {
  for (const id of ids) {
    answers[workURL(id)] = htmlOnlyPage(id);
    answers[htmlLink(id)] = htmlFile(id);
  }
  const box = harness(answers);
  for (const id of ids) await box.engine.noteWork(id, "bookmark");
  await box.drain();
  for (const id of ids) {
    answers[workURL(id)] = html(workURL(id), workPage(id));
    answers[epubLink(id)] = file(epubLink(id), epub());
  }
  return box;
}
const elsewhere = () => readWorkPage(workPage("99800900"));

test("an HTML stand-in copy is swapped when the format returns", async () => {
  const box = await standIns(["99800001"]);
  const first = box.stored.works["99800001"].copy;
  const made = box.requests.length;
  await box.engine.notePage(elsewhere(), "visit");
  assert.equal(box.stored.pacer.htmlFor, undefined);
  assert.deepEqual(box.stored.queue, [{ workId: "99800001", pace: "reader", swap: true }]);
  assert.equal(box.stored.works["99800900"], undefined);
  const before = await box.engine.view();
  assert.deepEqual(before.swap, { left: 1, estimateMs: WORK_PACE_MS });
  assert.equal(before.htmlInstead, false);
  await box.drain();
  assert.deepEqual(box.requests.slice(made), [workURL("99800001"), epubLink("99800001")]);
  const copy = box.stored.works["99800001"].copy;
  assert.equal(copy.format, "epub");
  assert.equal(copy.inPlaceOf, undefined);
  assert.equal(copy.swap, undefined);
  assert.equal(copy.filename.endsWith("(99800001).epub"), true);
  assert.deepEqual(box.removed, [first.downloadId]);
  assert.deepEqual(box.stored.works["99800001"].setAside, []);
  const after = await box.engine.view();
  assert.equal(after.swap, null);
  assert.equal(after.withCopy, 1);
  assert.deepEqual(after.skipped, {});
  assert.equal(box.quiet.at(-1), false);
  await box.engine.notePage(elsewhere(), "visit");
  assert.deepEqual(box.stored.queue, []);
});

test("swaps run after everything else, quietly", async () => {
  const answers = { [workURL("99800009")]: html(workURL("99800009"), workPage("99800009")), [epubLink("99800009")]: file(epubLink("99800009"), epub()) };
  const box = await standIns(["99800001", "99800002"], answers);
  const made = box.requests.length;
  await box.engine.notePage(elsewhere(), "visit");
  await box.engine.noteWork("99800009", "bookmark");
  assert.equal((await box.engine.view()).swap.left, 2);
  await step(box, 1);
  assert.equal(box.quiet.at(-1), true);
  await box.drain();
  assert.deepEqual(box.requests.slice(made), [
    workURL("99800009"), epubLink("99800009"), workURL("99800001"), epubLink("99800001"), workURL("99800002"), epubLink("99800002"),
  ]);
  assert.deepEqual(box.saved.slice(2).map((saved) => saved.format), ["epub", "epub", "epub"]);
  assert.equal(box.removed.length, 2);
});

test("a backup's own works come before swaps", async () => {
  const lists = backupBox({ bookmarks: ["99800001", "99800002"] });
  const held = await standIns(["99800001"]);
  lists.stored = structuredClone(held.stored);
  lists.engine = new KeepACopy(lists.ports);
  await lists.engine.noteUser(USER);
  await lists.engine.startBackup();
  await lists.drain();
  const files = lists.requests.filter((url) => url.includes("/downloads/"));
  assert.deepEqual(files, [epubLink("99800002"), epubLink("99800001")]);
  assert.equal(lists.stored.works["99800001"].copy.format, "epub");
});

test("a swap AO3 won't make keeps the HTML copy and waits", async () => {
  const box = await standIns(["99800001"]);
  const refused = () => htmlAnswer(`${AO3_ORIGIN}/works/99800001`, workPage("99800001"));
  box.ports.fetchFile = async (url) => { box.requests.push(url); return refused(); };
  const first = box.stored.works["99800001"].copy;
  await box.engine.notePage(elsewhere(), "visit");
  await box.drain();
  const kept = box.stored.works["99800001"];
  assert.deepEqual(kept.copy, { ...first, swap: { tries: 1, at: kept.copy.swap.at } });
  assert.equal(kept.skipped, null);
  assert.deepEqual(box.removed, []);
  assert.deepEqual(box.stored.queue, []);
  assert.deepEqual((await box.engine.view()).skipped, {});
  const tried = kept.copy.swap.at;
  box.now = tried + SWAP_AGAIN_MS - 1;
  await box.engine.notePage(elsewhere(), "visit");
  assert.deepEqual(box.stored.queue, []);
  box.now = tried + SWAP_AGAIN_MS;
  await box.engine.notePage(elsewhere(), "visit");
  assert.equal(box.stored.queue.length, 1);
  await box.drain();
  const again = box.stored.works["99800001"].copy.swap;
  assert.equal(again.tries, 2);
  box.now = again.at + SWAP_LATER_MS - 1;
  await box.engine.notePage(elsewhere(), "visit");
  assert.deepEqual(box.stored.queue, []);
  box.now = again.at + SWAP_LATER_MS;
  await box.engine.notePage(elsewhere(), "visit");
  assert.equal(box.stored.queue.length, 1);
});

test("a swap that keeps failing to save is not a skipped story", async () => {
  const box = await standIns(["99800001"]);
  box.ports.settle = async () => ({ state: "interrupted", filename: null });
  await box.engine.notePage(elsewhere(), "visit");
  await box.drain(200);
  const kept = box.stored.works["99800001"];
  assert.equal(kept.copy.format, "html");
  assert.equal(kept.copy.swap.tries, 1);
  assert.equal(kept.skipped, null);
  assert.deepEqual(box.stored.queue, []);
});

test("a story that changed since is copied as usual, not swapped", async () => {
  const box = await standIns(["99800001"]);
  const later = "1761800000";
  await box.engine.notePage(elsewhere(), "visit");
  box.ports.fetchPage = async (url) => { box.requests.push(url); return html(url, workPage("99800001", { updatedAt: later })); };
  box.ports.fetchFile = async (url) => { box.requests.push(url); return htmlAnswer(`${AO3_ORIGIN}/works/99800001`, workPage("99800001")); };
  await box.drain();
  assert.equal(box.requests.at(-1), epubLink("99800001", later));
  const kept = box.stored.works["99800001"];
  assert.equal(kept.copy.format, "html");
  assert.equal(kept.copy.swap, undefined);
  assert.equal(kept.skipped, "no_download");
});

test("HTML only again ends the swaps", async () => {
  const box = await standIns(["99800001", "99800002"]);
  await box.engine.notePage(elsewhere(), "visit");
  assert.equal(box.stored.queue.length, 2);
  await box.engine.notePage(readWorkPage(htmlOnly("99800900")), "visit");
  assert.deepEqual(box.stored.queue, []);
  assert.equal((await box.engine.view()).swap, null);
  assert.equal((await box.engine.view()).htmlInstead, true);
  await box.engine.notePage(elsewhere(), "visit");
  const made = box.requests.length;
  box.ports.fetchPage = async (url) => { box.requests.push(url); return htmlOnlyPage(url.match(/works\/([0-9]+)/)[1]); };
  await box.drain();
  assert.deepEqual(box.requests.slice(made), [workURL("99800001")]);
  assert.deepEqual(box.stored.queue, []);
  assert.equal(box.stored.pacer.htmlFor, "epub");
  assert.equal(box.stored.works["99800001"].copy.swap.tries, 1);
  assert.equal(box.stored.works["99800002"].copy.swap, undefined);
});

test("a newer version found HTML only is still copied", async () => {
  const box = await standIns(["99800001"]);
  const later = "1761800000";
  await box.engine.notePage(elsewhere(), "visit");
  box.ports.fetchPage = async (url) => { box.requests.push(url); return html(url, htmlOnly("99800001", { updatedAt: later })); };
  box.ports.fetchFile = async (url) => { box.requests.push(url); return htmlFile("99800001", later); };
  await box.drain();
  assert.equal(box.requests.at(-1), htmlLink("99800001", later));
  const copy = box.stored.works["99800001"].copy;
  assert.equal(copy.updatedAt, later);
  assert.equal(copy.inPlaceOf, "epub");
  assert.equal(copy.swap, undefined);
  assert.equal(box.stored.pacer.htmlFor, "epub");
});

test("an update seen on the page is no longer a swap", async () => {
  const box = await standIns(["99800001"]);
  const later = "1761800000";
  await box.engine.notePage(elsewhere(), "visit");
  await box.engine.notePage(readWorkPage(workPage("99800001", { updatedAt: later })), "visit");
  assert.equal(box.stored.queue.length, 1);
  assert.equal(box.stored.queue[0].swap, undefined);
  assert.equal(box.stored.queue[0].link.updatedAt, later);
  assert.equal((await box.engine.view()).swap, null);
});

test("neither format on offer ends the swaps", async () => {
  const box = await standIns(["99800001", "99800002"]);
  await box.engine.notePage(elsewhere(), "visit");
  await box.engine.notePage(readWorkPage(neither("99800900")), "visit");
  assert.deepEqual(box.stored.queue, []);
  assert.equal(box.stored.pacer.stopped.code, "format_off");
  assert.equal(await box.engine.swapping(), null);
  assert.equal(box.stored.works["99800001"].copy.swap, undefined);
});

test("five swaps in a row that AO3 won't make end them for a day", async () => {
  const ids = Array.from({ length: SWAP_MISSES_MAX + 2 }, (_, i) => String(99800001 + i));
  const box = await standIns(ids);
  box.ports.fetchFile = async (url) => { box.requests.push(url); return htmlAnswer(`${AO3_ORIGIN}/works/${readDownloadLink(url).workId}`, workPage("99800001")); };
  const made = box.requests.length;
  await box.engine.notePage(elsewhere(), "visit");
  await box.drain();
  assert.equal(box.requests.length - made, SWAP_MISSES_MAX * 2);
  assert.deepEqual(box.stored.queue, []);
  assert.equal(box.stored.pacer.stopped, null);
  assert.deepEqual((await box.engine.view()).skipped, {});
  assert.equal(ids.filter((id) => box.stored.works[id].copy.swap).length, SWAP_MISSES_MAX);
  box.now = box.stored.swapAfter - 1;
  await box.engine.notePage(elsewhere(), "visit");
  assert.deepEqual(box.stored.queue, []);
  box.now += 1;
  await box.engine.notePage(elsewhere(), "visit");
  assert.equal(box.stored.queue.length, ids.length);
});

test("a swap that works starts the count of misses again", async () => {
  const ids = Array.from({ length: SWAP_MISSES_MAX + 1 }, (_, i) => String(99800001 + i));
  const box = await standIns(ids);
  const good = epubLink(ids[2]);
  box.ports.fetchFile = async (url) => { box.requests.push(url); return url === good ? file(url, epub()) : htmlAnswer(`${AO3_ORIGIN}/works/${readDownloadLink(url).workId}`, workPage("99800001")); };
  await box.engine.notePage(elsewhere(), "visit");
  await box.drain();
  assert.equal(box.stored.swapAfter, undefined);
  assert.equal(box.stored.swapMisses, SWAP_MISSES_MAX - 2);
  assert.equal(box.stored.works[ids[2]].copy.format, "epub");
});

test("swaps carry on while slower checks wait their turn", async () => {
  const answers = { [workURL("99800009")]: html(workURL("99800009"), workPage("99800009")), [epubLink("99800009")]: file(epubLink("99800009"), epub()) };
  const box = await standIns(["99800001"], answers);
  await box.engine.notePage(elsewhere(), "visit");
  box.stored.queue.push({ workId: "99800009", pace: "check" });
  box.engine = new KeepACopy(box.ports);
  const made = box.requests.length;
  await step(box, 1);
  assert.deepEqual(box.requests.slice(made), [workURL("99800009")], "a check goes first while it may");
  box.stored.queue = box.stored.queue.filter((queued) => queued.swap);
  box.stored.queue.unshift({ workId: "99800009", pace: "check" });
  box.stored.pacer.window = { startedAt: box.now, reads: WINDOW_MAX_READS };
  box.engine = new KeepACopy(box.ports);
  await step(box, 2);
  assert.deepEqual(box.requests.slice(made + 1), [workURL("99800001"), epubLink("99800001")]);
});

test("a format change ends the swaps", async () => {
  const box = await standIns(["99800001"]);
  await box.engine.notePage(elsewhere(), "visit");
  await box.engine.updateSettings({ format: "pdf" });
  assert.deepEqual(box.stored.queue, []);
  await box.engine.notePage(elsewhere(), "visit");
  assert.deepEqual(box.stored.queue, []);
});

test("Pause holds the swaps", async () => {
  const box = await standIns(["99800001"]);
  const made = box.requests.length;
  await box.engine.notePage(elsewhere(), "visit");
  await box.engine.pause();
  assert.equal(await box.engine.tick(), null);
  assert.deepEqual(box.requests.slice(made), []);
  const view = await box.engine.view();
  assert.equal(view.held, true);
  assert.deepEqual(view.swap, { left: 1, estimateMs: null });
  await box.engine.resume();
  await box.drain();
  assert.equal(box.stored.works["99800001"].copy.format, "epub");
});

test("locked stand-ins are swapped only while locked stories are on", async () => {
  const version = lockedVersion({ chapters: 1, latestAt: dayOf("2026-10-01") });
  const lockedHtml = lockedFileURL("99800008", "Invented work 99800008", "html", version);
  const lockedEpub = lockedFileURL("99800008", "Invented work 99800008", "epub", version);
  const box = harness({
    [navigateURL("99800008")]: html(navigateURL("99800008"), chapterIndex("99800008")),
    [lockedHtml]: htmlAnswer(lockedHtml, htmlDownload("99800008")), [lockedEpub]: file(lockedEpub, epub()),
  });
  await lockedOn(box);
  await box.engine.noteUser(USER);
  await box.engine.notePage(readWorkPage(htmlOnly("99800008", { restricted: true })), "visit");
  await box.engine.notePage(readWorkPage(htmlOnly("99800008", { restricted: true })), "bookmark");
  await box.drain();
  assert.equal(box.stored.works["99800008"].copy.inPlaceOf, "epub");
  await box.engine.updateSettings({ locked: false });
  await box.engine.notePage(elsewhere(), "visit");
  assert.deepEqual(box.stored.queue, []);
  await lockedOn(box);
  await box.engine.noteUser(null);
  await box.engine.notePage(elsewhere(), "visit");
  assert.deepEqual(box.stored.queue, [], "signed out");
  await box.engine.noteUser(USER);
  await box.engine.notePage(elsewhere(), "visit");
  await box.drain();
  assert.deepEqual(box.requests.slice(-2), [navigateURL("99800008"), lockedEpub]);
  assert.equal(box.stored.works["99800008"].copy.format, "epub");
  assert.equal(box.stored.works["99800008"].copy.inPlaceOf, undefined);
});

test("the app's own list is left to decide swaps", async () => {
  const box = await standIns(["99800001"]);
  box.ports.ownerLists = true;
  box.engine = new KeepACopy(box.ports);
  await box.engine.notePage(elsewhere(), "visit");
  await box.engine.noteOffered(["epub", "html"]);
  assert.deepEqual(box.stored.queue, []);
  box.stored.queue.push({ workId: "99800001", pace: "check" });
  box.engine = new KeepACopy(box.ports);
  const made = box.requests.length;
  await box.drain();
  assert.deepEqual(box.requests.slice(made), [workURL("99800001")]);
  assert.equal(box.stored.works["99800001"].copy.format, "html");
});

test("a story update switches back to the reader's format", async () => {
  const answers = { [workURL("99800001")]: htmlOnlyPage("99800001"), [htmlLink("99800001")]: htmlFile("99800001") };
  const box = harness(answers);
  await box.engine.noteWork("99800001", "bookmark");
  await box.drain();
  const first = box.stored.works["99800001"].copy;
  const later = "1761800000";
  answers[epubLink("99800001", later)] = file(epubLink("99800001", later), epub());
  await box.engine.notePage(readWorkPage(workPage("99800001", { updatedAt: later })), "visit");
  await box.drain();
  assert.equal(box.requests.at(-1), epubLink("99800001", later));
  assert.equal(box.saved.length, 2);
  assert.equal(box.saved[1].format, "epub");
  const copy = box.stored.works["99800001"].copy;
  assert.equal(copy.format, "epub");
  assert.equal(copy.inPlaceOf, undefined);
  assert.equal(copy.updatedAt, later);
  assert.deepEqual(box.removed, [first.downloadId]);
  assert.deepEqual(box.stored.works["99800001"].setAside, []);
});

test("a story update with only HTML offered replaces with HTML", async () => {
  const answers = { [workURL("99800001")]: html(workURL("99800001"), workPage("99800001")), [epubLink("99800001")]: file(epubLink("99800001"), epub(200_000)) };
  const box = harness(answers);
  await box.engine.noteWork("99800001", "bookmark");
  await box.drain();
  const first = box.stored.works["99800001"].copy;
  assert.equal(first.format, "epub");
  const later = "1761800000";
  answers[htmlLink("99800001", later)] = htmlFile("99800001", later);
  await box.engine.notePage(readWorkPage(htmlOnly("99800001", { updatedAt: later })), "visit");
  await box.drain();
  assert.equal(box.requests.at(-1), htmlLink("99800001", later));
  const copy = box.stored.works["99800001"].copy;
  assert.equal(copy.format, "html");
  assert.equal(copy.inPlaceOf, "epub");
  assert.deepEqual(box.removed, [first.downloadId]);
  assert.deepEqual(box.stored.works["99800001"].setAside, []);
});

test("a reader's own format change still applies", async () => {
  const pdfLink = `${AO3_ORIGIN}/downloads/99800001/Invented_work.pdf?updated_at=1761700000`;
  const pdf = { ...file(pdfLink, new TextEncoder().encode(`%PDF-1.7\n${"x".repeat(400)}`)), contentType: "application/pdf" };
  const own = harness({ [workURL("99800001")]: html(workURL("99800001"), workPage("99800001")), [epubLink("99800001")]: file(epubLink("99800001"), epub()), [pdfLink]: pdf });
  await own.engine.noteWork("99800001", "bookmark");
  await own.drain();
  await own.engine.updateSettings({ format: "pdf" });
  await own.engine.notePage(readWorkPage(workPage("99800001")), "visit");
  await own.drain();
  assert.equal(own.stored.works["99800001"].copy.format, "pdf");
  assert.equal(own.stored.works["99800001"].copy.inPlaceOf, undefined);
  const answers = { [workURL("99800002")]: htmlOnlyPage("99800002"), [htmlLink("99800002")]: htmlFile("99800002") };
  const box = harness(answers);
  await box.engine.noteWork("99800002", "bookmark");
  await box.drain();
  const made = box.requests.length;
  await box.engine.updateSettings({ format: "html" });
  await box.engine.notePage(readWorkPage(htmlOnly("99800002")), "visit");
  await box.drain();
  assert.equal(box.requests.length, made);
  await box.engine.updateSettings({ format: "pdf" });
  await box.engine.notePage(readWorkPage(htmlOnly("99800002")), "visit");
  await box.drain();
  assert.deepEqual(box.requests.slice(made), []);
  assert.equal(box.stored.works["99800002"].copy.inPlaceOf, "pdf");
  assert.equal(box.saved.length, 1);
  answers[epubLink("99800002")] = file(epubLink("99800002"), epub());
  await box.engine.updateSettings({ format: "epub" });
  await box.engine.notePage(readWorkPage(workPage("99800002")), "visit");
  await box.drain();
  assert.equal(box.requests.at(-1), epubLink("99800002"));
  assert.equal(box.stored.works["99800002"].copy.format, "epub");
});

test("an old tab's HTML-only menu reports nothing", async () => {
  const box = harness({ [workURL("99800001")]: html(workURL("99800001"), workPage("99800001")), [epubLink("99800001")]: file(epubLink("99800001"), epub()) });
  await box.engine.notePage(readWorkPage(htmlOnly("99800001")), "kudos");
  assert.equal(box.stored.pacer.htmlFor, undefined);
  assert.equal(box.stored.pacer.formatOff, undefined);
  await box.drain();
  assert.deepEqual(box.requests, [workURL("99800001"), epubLink("99800001")]);
  assert.equal(box.stored.works["99800001"].copy.format, "epub");
  const off = harness();
  await off.engine.notePage(readWorkPage(neither("99800007")), "visit");
  await off.engine.notePage(readWorkPage(htmlOnly("99800007")), "visit", false);
  assert.equal(off.stored.pacer.stopped.code, "format_off");
  assert.equal(off.stored.pacer.htmlFor, undefined);
});

test("picking the stand-in's format makes the copy theirs", async () => {
  const answers = { [workURL("99800001")]: htmlOnlyPage("99800001"), [htmlLink("99800001")]: htmlFile("99800001") };
  const box = harness(answers);
  await box.engine.noteWork("99800001", "bookmark");
  await box.drain();
  assert.equal(box.stored.works["99800001"].copy.inPlaceOf, "epub");
  await box.engine.updateSettings({ format: "html" });
  assert.equal(box.stored.works["99800001"].copy.inPlaceOf, undefined);
  answers[workURL("99800001")] = html(workURL("99800001"), workPage("99800001"));
  answers[epubLink("99800001")] = file(epubLink("99800001"), epub());
  await box.engine.updateSettings({ format: "epub" });
  await box.engine.notePage(readWorkPage(workPage("99800001")), "visit");
  await box.drain();
  assert.equal(box.requests.at(-1), epubLink("99800001"));
  assert.equal(box.stored.works["99800001"].copy.format, "epub");
});

test("a stop for both formats ends the HTML fallback", async () => {
  const box = harness({ [workURL("99800001")]: htmlOnlyPage("99800001"), [htmlLink("99800001")]: htmlFile("99800001") });
  await box.engine.noteWork("99800001", "bookmark");
  await box.drain();
  assert.equal(box.stored.pacer.htmlFor, "epub");
  await box.engine.holdUntil(box.now + 60 * 60_000, "format_off");
  assert.equal(box.stored.pacer.formatOff, "epub");
  assert.equal(box.stored.pacer.htmlFor, undefined);
});

test("large files are scanned quickly", () => {
  const download = htmlDownload("99800001");
  for (const [what, text] of [
    ["tags left open", `<html><body>${"<a ".repeat(400_000)}`],
    ["an id written over and over in a chapter's text", download.replace("Invented text 1.", ` id="outer"`.repeat(400_000))],
    ["no tags at all", "x".repeat(8_000_000)],
    ["a preface of unclosed paragraphs", `<div id="preface">${"<p ".repeat(400_000)}<div id="chapters">`],
    ["a message of nothing but <", `<div id="preface"><p class="message">${"<".repeat(1_000_000)}</p><div id="chapters">`],
    ["messages that never close", `<div id="preface">${'<p class="message">'.repeat(200_000)}<div id="chapters">`],
  ]) {
    const started = performance.now();
    ao3HtmlDownload(text);
    assert.ok(performance.now() - started < 1_500, `${what}: ${Math.round(performance.now() - started)} ms`);
  }
  assert.equal(ao3HtmlDownload(download.replace("<b>Invented work 99800001</b>", "<b>Sequel to https://archiveofourown.org/works/99800456</b>")), "99800001");
  assert.equal(ao3HtmlDownload(download.replace("https://archiveofourown.org/works/99800001\">", "https://archiveofourown.org/works/99800456\">")), null);
  assert.equal(ao3HtmlDownload(download.replace("Invented text 1.", 'Not <i>a</i> page: id="outer" id="preface".')), "99800001");
});

test("locked works also fall back to HTML", async () => {
  const version = lockedVersion({ chapters: 1, latestAt: dayOf("2026-10-01") });
  const lockedHtml = lockedFileURL("99800008", "Invented work 99800008", "html", version);
  const box = harness({
    [workURL("99800001")]: htmlOnlyPage("99800001"), [htmlLink("99800001")]: htmlFile("99800001"),
    [navigateURL("99800008")]: html(navigateURL("99800008"), chapterIndex("99800008")), [lockedHtml]: htmlAnswer(lockedHtml, htmlDownload("99800008")),
  });
  await box.engine.updateSettings({ locked: true });
  await box.engine.noteUser(USER);
  await box.engine.noteWork("99800001", "bookmark");
  await box.drain();
  assert.equal(box.stored.pacer.htmlFor, "epub");
  await box.engine.notePage(readWorkPage(htmlOnly("99800008", { restricted: true })), "visit");
  await box.engine.notePage(readWorkPage(htmlOnly("99800008", { restricted: true })), "bookmark");
  await box.drain();
  assert.deepEqual(box.requests.slice(2), [navigateURL("99800008"), lockedHtml]);
  assert.deepEqual(box.fileModes.at(-1), [lockedHtml, "omit"]);
  assert.equal(box.stored.works["99800008"].copy.format, "html");
  assert.equal(box.stored.works["99800008"].copy.inPlaceOf, "epub");
  assert.equal(box.saved[1].filename.endsWith("(99800008).html"), true);
});

test("an HTML-only backup copies every work as HTML", async () => {
  const extra = {};
  for (const id of ["99800001", "99800002", "99800003"]) {
    extra[workURL(id)] = htmlOnlyPage(id);
    extra[htmlLink(id)] = htmlFile(id);
  }
  const box = backupBox({ bookmarks: ["99800001", "99800002", "99800003"], extra });
  await box.engine.noteUser(USER);
  await box.engine.startBackup();
  await box.drain();
  assert.equal(box.requests.length, 3 + 2 * 3);
  assert.equal(box.requests.some((url) => url.includes(".epub")), false);
  assert.deepEqual(box.saved.map((saved) => saved.format), ["html", "html", "html"]);
  assert.equal(box.stored.pacer.stopped, null);
  const view = await box.engine.view();
  assert.deepEqual(view.skipped, {});
  assert.equal(view.withCopy, 3);
  assert.equal(view.htmlInstead, true);
});

const lockedOn = (box) => box.engine.updateSettings({ locked: true });

test("locked works are skipped unless the reader turns that on", () => {
  assert.equal(DEFAULT_SETTINGS.locked, false);
});

test("with locked off, a bookmarked locked work is skipped", async () => {
  const box = harness();
  await box.engine.noteUser(USER);
  await box.engine.notePage(readWorkPage(workPage("99800008", { restricted: true })), "visit");
  await box.engine.notePage(readWorkPage(workPage("99800008", { restricted: true })), "bookmark");
  assert.equal(await box.engine.tick(), null);
  assert.deepEqual(box.requests, []);
  assert.deepEqual(box.stored.queue, []);
  assert.equal(box.stored.works["99800008"].skipped, "locked");
  assert.equal(box.stored.pacer.misses, 0);
  assert.deepEqual((await box.engine.view()).skipped, { locked: 1 });
});

test("with locked off, a listed locked work costs one page", async () => {
  const box = harness({ [workURL("99800008")]: html(workURL("99800008"), workPage("99800008", { restricted: true })), [workURL("99800002")]: html(workURL("99800002"), workPage("99800002")), [epubLink("99800002")]: file(epubLink("99800002"), epub()) });
  await box.engine.noteUser(USER);
  await box.engine.noteWork("99800008", "bookmark");
  await box.engine.noteWork("99800002", "bookmark");
  await box.drain();
  assert.deepEqual(box.requests, [workURL("99800008"), workURL("99800002"), epubLink("99800002")]);
  assert.equal(box.stored.works["99800008"].skipped, "locked");
  assert.equal(box.stored.works["99800008"].restricted, true);
  assert.equal(box.stored.pacer.stopped, null);
  assert.equal(box.stored.pacer.misses, 0);
  assert.equal(box.saved.length, 1);
});

test("with locked off, a backup copies only public works", async () => {
  const box = backupBox({ bookmarks: [{ id: "99800008", restricted: true }, "99800002"] });
  await box.engine.noteUser(USER);
  await box.engine.startBackup();
  await box.drain();
  assert.equal(box.requests.some((url) => url.includes("/works/99800008")), false);
  assert.equal(box.stored.works["99800008"].skipped, "locked");
  assert.equal(box.saved.length, 1);
  const view = await box.engine.view();
  assert.equal(view.backup, null);
  assert.deepEqual(view.skipped, { locked: 1 });
});

test("turning locked on copies the kept ones at queue pace", async () => {
  const lockedFile = lockedFileURL("99800008", "Invented work 99800008", "epub", lockedVersion({ chapters: 1, latestAt: dayOf("2026-10-01") }));
  const box = harness({ [navigateURL("99800008")]: html(navigateURL("99800008"), chapterIndex("99800008")), [lockedFile]: file(lockedFile, epub()) });
  await box.engine.noteUser(USER);
  await box.engine.notePage(readWorkPage(workPage("99800008", { restricted: true })), "bookmark");
  assert.equal(box.stored.works["99800008"].skipped, "locked");
  await lockedOn(box);
  assert.equal(box.stored.settings.locked, true);
  assert.equal(box.stored.works["99800008"].skipped, null);
  await box.drain();
  assert.deepEqual(box.requests, [navigateURL("99800008"), lockedFile]);
  assert.equal(box.saved.length, 1);
  const later = harness({ [navigateURL("99800009")]: html(navigateURL("99800009"), chapterIndex("99800009")) });
  await later.engine.noteUser(USER);
  await lockedOn(later);
  await later.engine.notePage(readWorkPage(workPage("99800009", { restricted: true })), "bookmark");
  await later.engine.updateSettings({ locked: false });
  await later.drain();
  assert.deepEqual(later.requests, []);
  assert.equal(later.stored.works["99800009"].skipped, "locked");
});

test("with locked off, a queued locked work sends nothing", async () => {
  const failing = { kind: "failed", code: "network" };
  const answers = { [workURL("99800001")]: failing, [workURL("99800002")]: failing, [workURL("99800003")]: failing };
  const box = harness(answers);
  await box.engine.noteUser(USER);
  await lockedOn(box);
  for (const id of ["99800011", "99800012", "99800013", "99800014", "99800015", "99800016"]) await box.engine.notePage(readWorkPage(workPage(id, { restricted: true })), "bookmark");
  await box.engine.updateSettings({ locked: false });
  for (const id of ["99800001", "99800002", "99800003"]) await box.engine.noteWork(id, "bookmark");
  box.stored.queue = [box.stored.queue[6], box.stored.queue[0], box.stored.queue[7], box.stored.queue[1], box.stored.queue[8], ...box.stored.queue.slice(2, 6)];
  box.engine = new KeepACopy(box.ports);
  for (let i = 0; i < 40 && box.requests.length < 3; i += 1) box.now += (await box.engine.tick()) ?? 0;
  assert.equal(box.requests.length, 3);
  assert.equal(box.requests.every((url) => /\/works\/9980000[123]/.test(url)), true);
  assert.equal(box.requests.some((url) => url.includes("/navigate")), false);
});

test("with locked off, existing locked copies are kept", async () => {
  const box = backupBox({ bookmarks: [{ id: "99800008", restricted: true, updatedAt: "1761800000" }] });
  await box.engine.noteUser(USER);
  box.stored.works["99800009"] = { workId: "99800009", title: "T", author: "A", fandom: "F", complete: true, restricted: true, setAside: [], skipped: null, copy: null };
  box.engine = new KeepACopy(box.ports);
  await box.engine.noteWork("99800009", "bookmark");
  assert.deepEqual(box.stored.queue, []);
  assert.equal(box.stored.works["99800009"].skipped, "locked");
  box.stored.works["99800008"] = { workId: "99800008", title: "T", author: "A", fandom: "F", complete: true, restricted: true, listed: "1761700000", setAside: [], skipped: null,
    copy: { downloadId: 1, filename: "x/F/T – A (99800008).epub", path: null, bytes: 2_000, format: "epub", updatedAt: "100001761700001", savedAt: NOW } };
  box.engine = new KeepACopy(box.ports);
  await box.engine.startBackup();
  await box.drain();
  assert.deepEqual(box.requests, [listPageURL(USER, "bookmarks", 1), listPageURL(USER, "later", 1), listPageURL(USER, "subscriptions", 1)]);
  assert.equal(box.stored.works["99800008"].skipped, null);
  assert.notEqual(box.stored.works["99800008"].copy, null);
  assert.deepEqual((await box.engine.view()).skipped, { locked: 1 });
});

test("an old store takes the setting from build defaults", async () => {
  const box = harness();
  const old = newState(NOW);
  delete old.settings.locked;
  box.stored = old;
  box.engine = new KeepACopy(box.ports, { ...DEFAULT_SETTINGS, locked: true });
  assert.equal((await box.engine.view()).settings.locked, true);
  box.engine = new KeepACopy(box.ports);
  assert.equal((await box.engine.view()).settings.locked, false);
});

test("an old store's slow-down stop drops to 15 minutes, refusals are kept", async () => {
  const load = async (pacer, rules) => {
    const box = harness();
    const old = newState(NOW);
    if (rules === undefined) delete old.pacer.rules;
    else old.pacer.rules = rules;
    Object.assign(old.pacer, pacer);
    box.stored = old;
    box.engine = new KeepACopy(box.ports);
    return box;
  };
  const box = await load({ retries: 2, misses: 2, failures: 3, failedSaves: 1, stopsInARow: 1, dueAt: NOW + 600_000, stopped: { code: "slow_down", until: NOW + STOP_MS, unavailable: true } });
  const view = await box.engine.view();
  assert.equal(view.stopped.until, NOW + PAUSE_MS);
  await box.engine.noteUser(USER);
  const { pacer } = box.stored;
  assert.deepEqual([pacer.retries, pacer.misses, pacer.failures, pacer.failedSaves, pacer.stopsInARow], [0, 0, undefined, undefined, undefined]);
  assert.equal(pacer.stopped.until, NOW + PAUSE_MS);
  assert.equal(pacer.rules, 3);
  for (const rules of [undefined, 2]) {
    for (const [what, stopped, until] of [
      ["the old hour", { code: "wrong_host", until: NOW + 40 * 60_000 }, NOW + PAUSE_MS],
      ["AO3's two hours", { code: "slow_down", until: NOW + 2 * STOP_MS, fromAO3: true }, NOW + 2 * STOP_MS],
      ["ten minutes", { code: "slow_down", until: NOW + 10 * 60_000 }, NOW + 10 * 60_000],
      ["a refusal", { code: "challenge", until: NOW + STOP_MS }, NOW + STOP_MS],
      ["a refusal", { code: "forbidden", until: NOW + STOP_MS }, NOW + STOP_MS],
    ]) {
      const kept = await load({ stopped }, rules);
      assert.equal((await kept.engine.view()).stopped.until, until, `${what}, rules ${rules}`);
    }
  }
  const asked = await load({ dueAt: NOW + 3_600_000, slowedUntil: NOW + 3_600_000 }, 2);
  await asked.engine.noteUser(USER);
  assert.equal(asked.stored.pacer.slowedUntil, NOW + 3_600_000, "AO3's own Retry-After");
  assert.equal(asked.stored.pacer.dueAt, NOW + 3_600_000);
  const recheck = await load({ dueAt: NOW + 30_000 }, 2);
  await recheck.engine.noteUser(USER);
  assert.equal(recheck.stored.pacer.dueAt, NOW + 30_000, "a recheck's 30 seconds");
  const backedOff = await load({ dueAt: NOW + 600_000 }, 2);
  await backedOff.engine.noteUser(USER);
  assert.equal(backedOff.stored.pacer.dueAt, NOW + 30_000);
  const today = await load({ dueAt: NOW + 600_000, stopped: { code: "slow_down", until: NOW + STOP_MS } }, 3);
  assert.equal((await today.engine.view()).stopped.until, NOW + STOP_MS, "brought in once");
});

test("a busy recheck waits at least its 30 seconds", async () => {
  const box = harness({ [workURL("99800001")]: html(workURL("99800001"), "Retry later", 429) });
  await box.engine.want([{ workId: "99800001", have: null, pace: "check" }]);
  const waits = [];
  for (let i = 0; i < 3; i += 1) {
    const wait = await box.engine.tick();
    waits.push(wait);
    box.now += wait;
  }
  assert.deepEqual(waits, [30_000, BUSY_EVERY_MS, BUSY_EVERY_MS]);
});

test("works titled \"Just a Moment\" or \"Please Wait\" are copied", async () => {
  for (const title of ["Just a Moment", "Please Wait", "Attention Required"]) {
    const page = workPage("99800001").replace("<html>", `<html><head><title>${title} - Chapter 1 - Sample_Quill - Invented Lanterns [Archive of Our Own]</title></head>`)
      .replace("Invented work 99800001\n", `${title}\n`);
    const box = harness({ [workURL("99800001")]: html(workURL("99800001"), page), [epubLink("99800001")]: file(epubLink("99800001"), epub()) });
    await box.engine.noteWork("99800001", "bookmark");
    await box.drain();
    assert.equal(box.stored.pacer.stopped, null, title);
    assert.equal(box.saved.length, 1, title);
    assert.equal(box.stored.works["99800001"].title, title);
    const download = htmlDownload("99800001", { title }).replace(/<title>[^<]*<\/title>/, `<title>${title} - Sample_Quill - Invented Lanterns</title>`);
    assert.equal(ao3HtmlDownload(download), "99800001", title);
    const fallback = harness({ [workURL("99800001")]: htmlOnlyPage("99800001"), [htmlLink("99800001")]: htmlAnswer(htmlLink("99800001"), download) });
    await fallback.engine.noteWork("99800001", "bookmark");
    await fallback.drain();
    assert.equal(fallback.stored.pacer.stopped, null, title);
    assert.equal(fallback.saved.length, 1, title);
  }
  const check = harness({ [workURL("99800001")]: html(workURL("99800001"), "<!DOCTYPE html><html><head><title>Just a moment...</title></head><body></body></html>", 403) });
  await check.engine.noteWork("99800001", "bookmark");
  await check.engine.tick();
  assert.equal(check.stored.pacer.stopped.code, "challenge");
});

test("standalone manifests ask only for downloads and AO3", () => {
  const chrome = keepACopyManifest("chrome");
  const firefox = keepACopyManifest("firefox");
  assert.deepEqual(chrome.permissions, ["downloads", "storage", "alarms", "downloads.ui", "offscreen"]);
  assert.deepEqual(firefox.permissions, ["downloads", "storage", "alarms"]);
  for (const manifest of [chrome, firefox]) {
    assert.deepEqual(manifest.host_permissions, ["https://archiveofourown.org/*", "https://*.archiveofourown.org/*"]);
    assert.deepEqual(manifest.content_scripts.flatMap((script) => script.matches), ["https://archiveofourown.org/*"]);
    const excluded = manifest.content_scripts.flatMap((script) => script.exclude_matches);
    assert.equal(excluded.length, 31);
    const skips = (url) => excluded.some((pattern) => new RegExp(`^${pattern.replace(/[.?+^$(){}|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`).test(url));
    for (const page of [
      "users/login", "users/login?return_to=%2Fworks%2F99800001", "users/logout", "users/sign_up", "signup", "signup/abc123", "users", "users/password/new",
      "users/password/edit?reset_password_token=x", "users/Reader/change_password", "users/Reader/change_email", "users/Reader/change_username",
    ]) {
      assert.equal(skips(`https://archiveofourown.org/${page}`), true, page);
    }
    for (const page of ["users/login_at_longbourn", "users/login_at_longbourn/bookmarks", "users/password_at_pemberley/readings?show=to-read", "users/auth/bookmarks", "users/Reader/bookmarks", "users/Reader/subscriptions?type=works", "users/Reader", "works/99800001", "signups"]) {
      assert.equal(skips(`https://archiveofourown.org/${page}`), false, page);
    }
    assert.equal(manifest.optional_permissions, undefined);
    assert.equal(manifest.externally_connectable, undefined);
  }
  assert.deepEqual(firefox.browser_specific_settings.gecko.data_collection_permissions, { required: ["none"] });
  assert.equal(firefox.browser_specific_settings.gecko_android, undefined);
});

test("the standalone is unofficial with its own version and id", () => {
  const firefox = keepACopyManifest("firefox");
  assert.match(VERSION, /^[0-9]+\.[0-9]+\.[0-9]+$/);
  assert.equal(firefox.version, VERSION);
  assert.equal(keepACopyManifest("chrome").version, VERSION);
  assert.equal(FIREFOX_ID, "keep-a-copy@tracefiction.com");
  assert.equal(firefox.browser_specific_settings.gecko.id, FIREFOX_ID);
  assert.equal(keepACopyManifest("chrome").browser_specific_settings, undefined);
  assert.equal(STORE_NAME, "Keep a Copy for AO3 (unofficial)");
  assert.equal(firefox.name, STORE_NAME);
  assert.equal(keepACopyManifest("chrome").name, STORE_NAME);
  assert.equal(firefox.action.default_title, NAME);
  assert.match(DESCRIPTION, /^Unofficial\./);
  assert.ok(DESCRIPTION.length <= 132, String(DESCRIPTION.length));
  assert.doesNotMatch(DESCRIPTION, /\bworks?\b|\bsaves?\b/i);
  assert.equal(firefox.homepage_url, HOMEPAGE_URL);
  assert.equal(fs.existsSync(new URL(`../../${HOMEPAGE_URL.split("/blob/main/")[1]}`, import.meta.url)), true);
});

function fakeDownloads(items) {
  const touched = [];
  return {
    touched,
    items,
    search: async (query) => items.filter((item) => ("id" in query ? item.id === query.id : item.url === query.url)),
    cancel: async (id) => { touched.push(["cancel", id]); },
    erase: async ({ id }) => { touched.push(["erase", id]); return [id]; },
    removeFile: async (id) => { touched.push(["removeFile", id]); },
    onChanged: { addListener() {}, removeListener() {} },
  };
}

test("a save is matched by URL after a restart", async () => {
  const handle = "blob:keep-a-copy/1";
  const theirs = { id: 1, url: "https://example.org/big.iso", filename: "/home/reader/Downloads/big.iso", state: "interrupted" };
  const restarted = fakeDownloads([theirs]);
  const ports = downloadPorts(restarted, "ext");
  assert.deepEqual(await ports.settle(1, handle), { state: "interrupted", filename: null });
  await ports.cancel(1, handle);
  assert.deepEqual(restarted.touched, [], "the reader's download is not touched");
  const found = fakeDownloads([theirs, { id: 7, url: handle, filename: "/home/reader/Downloads/AO3/F/T – A (99800001).epub", state: "complete" }]);
  assert.deepEqual(await downloadPorts(found, "ext").settle(1, handle), { state: "complete", filename: "/home/reader/Downloads/AO3/F/T – A (99800001).epub", downloadId: 7 });
  const cut = fakeDownloads([theirs, { id: 7, url: handle, filename: "/x.epub", state: "interrupted" }]);
  await downloadPorts(cut, "ext").cancel(1, handle);
  assert.deepEqual(cut.touched, [["cancel", 7], ["erase", 7]]);
  assert.equal(await ownDownload(fakeDownloads([{ id: 1, url: handle, filename: "/x", state: "complete", byExtensionId: "other" }]), "ext", 1, handle), undefined);
});

test("a save whose id was reused is retried after a restart", async () => {
  const box = harness({ [epubLink("99800001")]: file(epubLink("99800001"), epub()) });
  const downloads = fakeDownloads([]);
  const ports = downloadPorts(downloads, "ext");
  Object.assign(box.ports, { settle: ports.settle, cancel: ports.cancel });
  box.ports.save = async (request) => {
    box.saved.push(request);
    if (box.saved.length === 2) downloads.items.push({ id: 2, url: request.handle, filename: `/home/reader/Downloads/${request.filename}`, state: "complete" });
    return box.saved.length;
  };
  await box.engine.notePage(readWorkPage(workPage("99800001")), "bookmark");
  await box.engine.tick();
  assert.equal(box.stored.pending.downloadId, 1);
  downloads.items.push({ id: 1, url: "https://example.org/big.iso", filename: "/home/reader/Downloads/big.iso", state: "interrupted" });
  box.engine = new KeepACopy(box.ports);
  await box.drain();
  assert.equal(downloads.touched.some(([, id]) => id === 1), false, "the reader's download is left alone");
  assert.equal(box.saved.length, 2, "the save is tried again");
  assert.equal(box.stored.works["99800001"].copy.downloadId, 2);
});

test("an old file is deleted only if its download is the copy's", async () => {
  const path = "/home/reader/Downloads/AO3/F/T – A (99800001).epub";
  const url = "blob:keep-a-copy/1";
  const byHand = fakeDownloads([{ id: 1, url: "https://example.org/T.epub", filename: path, state: "complete" }]);
  await downloadPorts(byHand, "ext").remove(1, path, url);
  assert.deepEqual(byHand.touched, [], "the reader's file is left");
  const own = fakeDownloads([{ id: 1, url: "https://example.org/T.epub", filename: path, state: "complete" }, { id: 4, url, filename: path, state: "complete" }]);
  await downloadPorts(own, "ext").remove(1, path, url);
  assert.deepEqual(own.touched, [["removeFile", 4], ["erase", 4]]);
  const old = fakeDownloads([{ id: 1, url, filename: path, state: "complete" }]);
  await downloadPorts(old, "ext").remove(1, path);
  assert.deepEqual(old.touched, []);
});

test("a copy keeps its source URL for removing the old file", async () => {
  const box = harness({ [epubLink("99800001")]: file(epubLink("99800001"), epub()), [epubLink("99800001", "2")]: file(epubLink("99800001", "2"), epub()) });
  const removed = [];
  box.ports.remove = async (id, filename, url) => { removed.push([id, url]); };
  await box.engine.notePage(readWorkPage(workPage("99800001")), "bookmark");
  await box.drain();
  assert.equal(box.stored.works["99800001"].copy.url, box.saved[0].handle);
  await box.engine.notePage(readWorkPage(workPage("99800001", { updatedAt: "2", title: "Renamed" })), "visit");
  await box.drain();
  assert.deepEqual(removed, [[1, box.saved[0].handle]]);
});

test("standalone icons cover every size", async () => {
  const chrome = keepACopyManifest("chrome");
  assert.deepEqual(Object.keys(chrome.icons), ["16", "32", "48", "128"]);
  assert.deepEqual(Object.keys(chrome.action.default_icon), ["16", "32"]);
  assert.deepEqual(keepACopyManifest("firefox").icons, chrome.icons);
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "keep-a-copy-icons-"));
  try {
    await writeIcons(out);
    for (const size of ICON_SIZES) {
      const png = fs.readFileSync(path.join(out, chrome.icons[size]));
      assert.equal(png.readUInt32BE(16), size);
      assert.equal(png.readUInt32BE(20), size);
    }
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
  const svg = (name) => fs.readFileSync(new URL(`../../src/keep-a-copy/${name}`, import.meta.url), "utf8");
  assert.match(svg("icon-small.svg"), /viewBox="0 0 16 16"/);
  assert.match(svg("icon-large.svg"), /viewBox="0 0 128 128"/);
});

test("copies go in the one folder this build names", () => {
  assert.equal(NAME, COPY_FOLDER);
  const name = copyFilename({ workId: "99800001", title: "T", author: "A", fandom: "F" }, "epub");
  assert.equal(name, `${COPY_FOLDER}/F/T – A (99800001).epub`);
  assert.equal(name.startsWith("AO3/"), false);
});

function backupBox({ bookmarks = ["99800001", "99800002"], later = [], subscriptions = [], extra = {} } = {}) {
  const answers = {
    [listPageURL(USER, "bookmarks", 1)]: html(listPageURL(USER, "bookmarks", 1), listPage(bookmarks)),
    [listPageURL(USER, "later", 1)]: html(listPageURL(USER, "later", 1), listPage(later, { kind: "reading" })),
    [listPageURL(USER, "subscriptions", 1)]: html(listPageURL(USER, "subscriptions", 1), subscriptions.map((id) => `<dl><dt><a href="/works/${id}">x</a></dt></dl>`).join("")),
  };
  for (const id of new Set([...bookmarks, ...later, ...subscriptions])) {
    answers[workURL(id)] = html(workURL(id), workPage(id));
    answers[epubLink(id)] = file(epubLink(id), epub());
  }
  const box = harness({ ...answers, ...extra });
  return box;
}

const step = async (box, count = 1) => {
  for (let i = 0; i < count; i += 1) {
    const wait = await box.engine.tick();
    if (wait === null) return;
    box.now += wait;
  }
};

test("a backup lists first and counts shared works once", async () => {
  const box = backupBox({ bookmarks: ["99800001", "99800002"], later: ["99800002", "99800003"], subscriptions: ["99800003"] });
  await box.engine.noteUser(USER);
  await box.engine.startBackup();
  await step(box, 2);
  let { backup } = await box.engine.view();
  assert.equal(backup.readingLists, true);
  assert.equal(backup.estimateMs, null);
  await step(box, 1);
  assert.deepEqual(box.requests, [listPageURL(USER, "bookmarks", 1), listPageURL(USER, "later", 1), listPageURL(USER, "subscriptions", 1)]);
  ({ backup } = await box.engine.view());
  assert.deepEqual({ state: backup.state, done: backup.done, total: backup.total, readingLists: backup.readingLists }, { state: "running", done: 0, total: 3, readingLists: false });
  assert.equal(backup.estimateMs, 3 * WORK_PACE_MS);
  await box.drain();
  assert.equal((await box.engine.view()).backup, null);
  assert.equal(box.saved.length, 3);
});

test("the estimate uses the real pace and resets after a gap", async () => {
  const ids = Array.from({ length: 8 }, (_, i) => String(i + 1));
  const box = backupBox({ bookmarks: ids });
  await box.engine.noteUser(USER);
  await box.engine.startBackup();
  await step(box, 3);
  const finishWork = async () => {
    const before = box.stored.queue.length;
    for (let i = 0; i < 12 && box.stored.queue.length === before; i += 1) await step(box);
  };
  for (let i = 0; i < PACE_MIN_WORKS; i += 1) {
    await finishWork();
    box.now += 60_000;
  }
  const { backup } = await box.engine.view();
  assert.equal(backup.done, PACE_MIN_WORKS);
  assert.ok(backup.estimateMs > (ids.length - PACE_MIN_WORKS) * 60_000, "measured, not assumed");
  box.now += PACE_GAP_MS * 100;
  await finishWork();
  const after = await box.engine.view();
  assert.equal(after.backup.estimateMs, after.backup.total === after.backup.done ? 0 : (ids.length - after.backup.done) * WORK_PACE_MS);
});

test("Pause holds every queued work and Resume continues", async () => {
  const box = backupBox({ bookmarks: ["99800001", "99800002", "99800003"], extra: {
    [workURL("99800009")]: html(workURL("99800009"), workPage("99800009")),
    [epubLink("99800009")]: file(epubLink("99800009"), epub()),
  } });
  await box.engine.noteUser(USER);
  await box.engine.startBackup();
  await step(box, 3);
  const before = box.requests.length;
  await box.engine.stopBackup();
  let view = await box.engine.view();
  assert.equal(view.backup.state, "stopped");
  assert.equal(view.backup.estimateMs, null);
  box.now += 3_600_000;
  assert.equal(await box.engine.tick(), null);
  assert.equal(box.requests.length, before);
  assert.equal(box.quiet.at(-1), false);

  await box.engine.noteWork("99800009", "bookmark");
  assert.equal(await box.engine.tick(), null);
  assert.equal(box.requests.length, before);
  assert.equal((await box.engine.view()).backup.state, "stopped");

  await box.engine.resumeBackup();
  view = await box.engine.view();
  assert.equal(view.backup.state, "running");
  assert.equal(view.backup.done, 0);
  await box.drain();
  assert.equal(box.saved.length, 4);
  assert.equal((await box.engine.view()).backup, null);
});

test("a paused backup stays paused across off and on", async () => {
  const box = backupBox({ bookmarks: ["99800001", "99800002", "99800003"] });
  await box.engine.noteUser(USER);
  await box.engine.startBackup();
  await step(box, 3);
  await box.engine.stopBackup();
  const before = box.requests.length;
  await box.engine.updateSettings({ enabled: false });
  assert.equal(JSON.stringify(box.stored).includes(USER), false);
  await box.engine.updateSettings({ enabled: true });
  box.now += 3_600_000;
  assert.equal(await box.engine.tick(), null);
  assert.equal(box.requests.length, before);
  const view = await box.engine.view();
  assert.equal(view.backup.state, "stopped");
  assert.equal(view.backup.total, 3);
  assert.equal(box.quiet.at(-1), false);
  await box.engine.resumeBackup();
  await box.drain();
  assert.equal(box.saved.length, 3);
});

test("Pause holds a work queued at the weekly check's pace", async () => {
  const box = backupBox({ bookmarks: ["99800001"], extra: { [workURL("99800007")]: html(workURL("99800007"), workPage("99800007", { updatedAt: "2" })) } });
  await box.engine.noteUser(USER);
  await box.engine.startBackup();
  await step(box, 3);
  box.stored.queue.push({ workId: "99800007", pace: "check" });
  box.engine = new KeepACopy(box.ports);
  const before = box.requests.length;
  await box.engine.stopBackup();
  box.now += 3_600_000;
  assert.equal(await box.engine.tick(), null);
  assert.equal(box.requests.length, before);
});

test("a backup counts and holds an already queued work", async () => {
  const box = backupBox({ bookmarks: ["99800001", "99800002"] });
  await box.engine.noteUser(USER);
  await box.engine.startBackup();
  box.stored.queue.push({ workId: "99800002", pace: "check" });
  box.engine = new KeepACopy(box.ports);
  await step(box, 1);
  assert.equal(box.stored.queue.find((queued) => queued.workId === "99800002").batch, true);
  await step(box, 2);
  const { backup } = await box.engine.view();
  assert.deepEqual([backup.done, backup.total], [0, 2]);
  assert.deepEqual(box.requests.slice(0, 3), [listPageURL(USER, "bookmarks", 1), listPageURL(USER, "later", 1), listPageURL(USER, "subscriptions", 1)]);
});

test("Pause during list reading holds the next page", async () => {
  const box = backupBox();
  await box.engine.noteUser(USER);
  await box.engine.startBackup();
  await step(box);
  await box.engine.stopBackup();
  box.now += 3_600_000;
  assert.equal(await box.engine.tick(), null);
  assert.equal(box.requests.length, 1);
  await box.engine.resumeBackup();
  await box.drain();
  assert.equal(box.saved.length, 2);
});

test("Try again keeps the pace, stops and Pause", async () => {
  let fixed = false;
  const box = backupBox({ bookmarks: ["99800001", "99800002"], extra: {
    [epubLink("99800001")]: () => (fixed ? file(epubLink("99800001"), epub()) : html(epubLink("99800001"), "<html>nope</html>")),
    [epubLink("99800002")]: () => (fixed ? file(epubLink("99800002"), epub()) : html(epubLink("99800002"), "<html>nope</html>")),
  } });
  await box.engine.noteUser(USER);
  await box.engine.startBackup();
  await box.drain();
  assert.deepEqual((await box.engine.view()).skipped, { not_a_file: 2 });
  fixed = true;

  box.stored.pacer.dueAt = box.now + 5_000;
  const engine = new KeepACopy(box.ports);
  box.engine = engine;
  await engine.retrySkipped();
  assert.deepEqual((await engine.view()).skipped, {});
  const asked = box.requests.length;
  assert.equal(await engine.tick(), 5_000);
  assert.equal(box.requests.length, asked);

  box.now += 5_000;
  const stopped = box.stored;
  stopped.pacer.stopped = { code: "challenge", until: box.now + 1_000 };
  box.engine = new KeepACopy(box.ports);
  assert.equal(await box.engine.tick(), 1_000);
  assert.equal(box.requests.length, asked);
  box.now += 1_000;

  await box.drain();
  assert.equal(box.saved.length, 2);
  assert.deepEqual((await box.engine.view()).skipped, {});
});

test("Try again waits behind Pause and counts failures", async () => {
  const box = backupBox({ bookmarks: ["99800001", "99800002", "99800003"], extra: Object.fromEntries(["99800001", "99800002", "99800003"].map((id) => [epubLink(id), html(epubLink(id), "<html>nope</html>")])) });
  await box.engine.noteUser(USER);
  await box.engine.startBackup();
  await step(box, 7);
  assert.deepEqual((await box.engine.view()).skipped, { not_a_file: 2 });
  await box.engine.stopBackup();
  await box.engine.retrySkipped();
  const asked = box.requests.length;
  box.now += 3_600_000;
  assert.equal(await box.engine.tick(), null);
  assert.equal(box.requests.length, asked);
  await box.engine.resumeBackup();
  for (let i = 0; i < 6 && !box.stored.pacer.stopped; i += 1) box.now += await box.engine.tick();
  assert.equal(box.stored.pacer.stopped, null);
  assert.ok(box.stored.pacer.misses > 2);
  assert.ok(RETRYABLE_SKIPS.includes("not_a_file") && !RETRYABLE_SKIPS.includes("gone") && !RETRYABLE_SKIPS.includes("needs_sign_in"));
});

test("AO3 giving a time is a pause, whatever failed", async () => {
  const box = harness({ [workURL("99800001")]: html(workURL("99800001"), "Retry later", 429, { retryAfter: "3600" }) });
  await box.engine.noteWork("99800001", "bookmark");
  for (let i = 0; i < 3; i += 1) {
    box.now = box.stored.pacer.dueAt;
    await box.engine.tick();
  }
  const { stopped } = await box.engine.view();
  assert.equal(stopped.code, "slow_down");
  assert.equal(stopped.unavailable, undefined);
  assert.equal(stopped.until, box.now + 3_600_000);
});

test("a 429 with a time pauses until that time", async () => {
  const box = harness({ [workURL("99800001")]: html(workURL("99800001"), "Retry later", 429, { retryAfter: "300" }) });
  await box.engine.noteWork("99800001", "bookmark");
  await box.engine.tick();
  const { stopped } = await box.engine.view();
  assert.equal(stopped.code, "slow_down");
  assert.equal(stopped.unavailable, undefined);
  assert.equal(stopped.until, NOW + 300_000);
  assert.equal(box.stored.pacer.dueAt, NOW + 300_000);
  box.now = NOW + 180_001;
  assert.equal((await box.engine.view()).stopped, null, "two minutes or less left is part of copying");
});

test("a wait of two minutes or less from AO3 isn't shown as a pause", async () => {
  const box = harness({ [workURL("99800001")]: html(workURL("99800001"), "Retry later", 429, { retryAfter: "90" }) });
  await box.engine.noteWork("99800001", "bookmark");
  assert.equal(await box.engine.tick(), 90_000);
  assert.equal((await box.engine.view()).stopped, null);
  assert.equal(box.stored.pacer.slowedUntil, NOW + 90_000);
});

test("no connection is not AO3 being busy", async () => {
  const box = harness({ [workURL("99800001")]: { kind: "failed", code: "network" } });
  await box.engine.noteWork("99800001", "bookmark");
  for (let i = 0; i < 20; i += 1) box.now += await box.engine.tick();
  assert.equal(box.stored.pacer.busySince, undefined);
  assert.equal((await box.engine.view()).stopped, null);
});

test("a backup reading its lists shows AO3 busy too", async () => {
  const box = harness({ [listPageURL(USER, "bookmarks", 1)]: html(listPageURL(USER, "bookmarks", 1), "Service unavailable", 503) });
  await box.engine.noteUser(USER);
  await box.engine.startBackup();
  for (let i = 0; i < 8; i += 1) box.now += await box.engine.tick();
  assert.equal(box.stored.queue.length, 0);
  const { stopped } = await box.engine.view();
  assert.equal(stopped?.unavailable, true);
});

test("AO3 busy isn't shown while the six-hour limit holds the queue", async () => {
  const box = harness({ [workURL("99800001")]: html(workURL("99800001"), "Retry later", 429) });
  await box.engine.want([{ workId: "99800001", have: null, pace: "check" }]);
  for (let i = 0; i < 8; i += 1) box.now += await box.engine.tick();
  assert.equal((await box.engine.view()).stopped?.unavailable, true);
  box.stored.pacer.window = { startedAt: box.now - 60 * 60_000, reads: 30 };
  box.engine = new KeepACopy(box.ports);
  assert.equal((await box.engine.view()).stopped, null);
});

test("an emptied queue starts again with no busy count or wider gap", async () => {
  let busy = true;
  const box = harness({
    [workURL("99800001")]: () => (busy ? html(workURL("99800001"), "Retry later", 429) : html(workURL("99800001"), "<h2>Error 404</h2>", 404)),
    [workURL("99800002")]: html(workURL("99800002"), "Retry later", 429),
  });
  await box.engine.noteWork("99800001", "bookmark");
  for (let i = 0; i < 7; i += 1) box.now += await box.engine.tick();
  assert.ok(box.stored.pacer.busySince !== undefined && box.stored.pacer.retries > 0 && box.stored.pacer.wideGap !== undefined);
  busy = false;
  await box.drain();
  assert.equal(box.stored.queue.length, 0);
  assert.equal(box.stored.pacer.busySince, undefined);
  assert.equal(box.stored.pacer.retries, 0);
  assert.equal(box.stored.pacer.wideGap, undefined);
  assert.equal(box.stored.pacer.widenLeft, undefined);
  await box.engine.noteWork("99800002", "bookmark");
  assert.equal((await box.engine.view()).stopped, null);
  assert.equal(await box.engine.tick(), BUSY_FIRST_MS);
});

test("one untimed failure does not show unavailable", async () => {
  const box = harness({ [workURL("99800001")]: html(workURL("99800001"), "refused", 403) });
  await box.engine.noteWork("99800001", "bookmark");
  await box.engine.tick();
  const { stopped } = await box.engine.view();
  assert.equal(stopped.code, "forbidden");
  assert.equal(stopped.unavailable, undefined);
  assert.equal(stopped.until, NOW + REFUSAL_MS);
});

test("repeated untimed failures show unavailable until an answer", async () => {
  let down = true;
  const box = harness({
    [workURL("99800001")]: () => (down ? { kind: "failed", code: "network" } : html(workURL("99800001"), workPage("99800001"))),
    [workURL("99800002")]: () => (down ? html(workURL("99800002"), "Bad gateway", 502) : html(workURL("99800002"), workPage("99800002"))),
    [epubLink("99800002")]: file(epubLink("99800002"), epub()),
  });
  await box.engine.noteWork("99800002", "bookmark");
  await step(box);
  assert.equal((await box.engine.view()).stopped, null, "never on one");
  await step(box, 4);
  assert.equal((await box.engine.view()).stopped, null, "nor under five minutes");
  await step(box);
  let view = await box.engine.view();
  assert.equal(view.stopped.unavailable, true);
  assert.equal(view.backup, null);
  assert.equal(box.stored.pacer.stopped, null);
  await box.engine.tick();
  view = await box.engine.view();
  assert.equal(view.stopped.unavailable, true);
  down = false;
  await box.drain();
  view = await box.engine.view();
  assert.equal(view.stopped, null);
  assert.equal(box.saved.length, 1);
  assert.equal(box.stored.pacer.failures, 0);
});

test("an outage skips no work and copies resume after", async () => {
  let down = true;
  const ids = ["99800001", "99800002", "99800003", "99800004"];
  const answers = {};
  for (const id of ids) {
    answers[workURL(id)] = () => (down ? { kind: "failed", code: "network" } : html(workURL(id), workPage(id)));
    answers[epubLink(id)] = () => file(epubLink(id), epub());
  }
  const box = harness(answers);
  for (const id of ids) await box.engine.noteWork(id, "bookmark");
  for (let i = 0; i < 60; i += 1) box.now += await box.engine.tick();
  const view = await box.engine.view();
  assert.deepEqual(view.skipped, {});
  assert.equal(box.stored.queue.length, 4);
  assert.ok(box.stored.queue.every((queued) => (queued.attempts ?? 0) === 0));
  down = false;
  await box.drain();
  assert.equal(box.saved.length, 4);
  assert.deepEqual((await box.engine.view()).skipped, {});
});

test("a work that never answers holds up no other", async () => {
  const box = harness({
    [workURL("99800001")]: () => ({ kind: "failed", code: "timeout" }),
    [workURL("99800002")]: html(workURL("99800002"), workPage("99800002")),
    [epubLink("99800002")]: file(epubLink("99800002"), epub()),
  });
  await box.engine.noteWork("99800001", "bookmark");
  await box.engine.noteWork("99800002", "bookmark");
  await step(box, 4);
  assert.deepEqual(box.saved.map((saved) => saved.filename.includes("(99800002)")), [true]);
  assert.equal(box.stored.works["99800001"].skipped, null);
});

test("signing out mid-backup is reported and cleared on sign-in", async () => {
  const lists = html(listPageURL(USER, "bookmarks", 1), listPage(["99800001"]));
  let signedIn = false;
  const box = backupBox({ bookmarks: ["99800001"], extra: {
    [listPageURL(USER, "bookmarks", 1)]: () => (signedIn ? lists : html(`${AO3_ORIGIN}/users/login?restricted=true`, '<body class="logged-out"><form action="/users/login"></form></body>')),
  } });
  await box.engine.noteUser(USER);
  await box.engine.startBackup();
  await box.engine.tick();
  let view = await box.engine.view();
  assert.equal(view.stopped.code, "signed_out");
  assert.equal(view.stopped.unavailable, undefined);
  assert.equal(box.stored.pacer.failures, 0);
  assert.equal(view.backup.estimateMs, null);
  const asked = box.requests.length;
  box.now += STOP_MS * 5;
  await box.engine.tick();
  assert.equal(box.requests.length, asked);
  assert.equal((await box.engine.view()).stopped.code, "signed_out");
  signedIn = true;
  await box.engine.noteUser(null);
  assert.equal((await box.engine.view()).stopped.code, "signed_out");
  await box.engine.noteUser(USER);
  view = await box.engine.view();
  assert.equal(view.stopped, null);
  await box.drain();
  assert.equal(box.saved.length, 1);
  assert.equal((await box.engine.view()).stopped, null);
});

test("unreadable works or failed saves are not an AO3 outage", async () => {
  const ids = Array.from({ length: MISSES_MAX }, (_, i) => String(99800001 + i));
  const unreadable = harness(Object.fromEntries(ids.map((id) => [workURL(id), html(workURL(id), "<html></html>")])));
  for (const id of ids) await unreadable.engine.noteWork(id, "bookmark");
  for (let i = 0; i < 2 * MISSES_MAX && !unreadable.stored?.pacer.stopped; i += 1) {
    unreadable.now = unreadable.stored.pacer.dueAt;
    await unreadable.engine.tick();
  }
  const stoppedRead = await unreadable.engine.view();
  assert.equal(stoppedRead.stopped.code, "unreadable");
  assert.equal(stoppedRead.stopped.unavailable, undefined);
  assert.equal(unreadable.stored.pacer.failures, 0);

  const full = harness(Object.fromEntries(["99800001", "99800002", "99800003"].map((id) => [epubLink(id), file(epubLink(id), epub())])));
  full.ports.save = async () => { throw new Error("disk full"); };
  for (const id of ["99800001", "99800002", "99800003"]) await full.engine.notePage(readWorkPage(workPage(id)), "bookmark");
  for (let i = 0; i < 12 && !full.stored?.pacer.stopped; i += 1) {
    full.now = full.stored.pacer.dueAt;
    await full.engine.tick();
  }
  const { stopped } = await full.engine.view();
  assert.equal(stopped.code, "save_failed");
  assert.equal(stopped.unavailable, undefined);
});

test("signed out is read only from AO3's login link", () => {
  const page = (body) => new JSDOM(`<!doctype html><body>${body}</body>`).window.document;
  assert.equal(signedInUser(page(`<div id="header"><ul id="greeting"><li><a href="/users/${USER}">Hi</a></li></ul></div>`)), USER);
  assert.equal(signedInUser(page('<div id="header"><div id="login"><p><a id="login-dropdown" href="/users/login">Log In</a></p></div></div>')), null);
  assert.equal(signedInUser(page('<div id="header"><a href="/users/login">Log In</a></div>')), null);
  assert.equal(signedInUser(page('<div id="header"><ul id="greeting"><li><a href="/users/login">Log In</a></li></ul></div>')), null);
  assert.equal(signedInUser(page("Retry later")), undefined);
  assert.equal(signedInUser(page('<div id="challenge-form">Just a moment...</div>')), undefined);
  assert.equal(signedInUser(page('<div class="userstuff"><a href="/users/login">a link in a story</a></div>')), undefined);
});

test("the view says when the last copy was saved", async () => {
  const box = harness({ [workURL("99800001")]: html(workURL("99800001"), workPage("99800001")), [epubLink("99800001")]: file(epubLink("99800001"), epub()) });
  assert.equal((await box.engine.view()).lastCopyAt, null);
  await box.engine.noteWork("99800001", "bookmark");
  await box.drain();
  assert.equal((await box.engine.view()).lastCopyAt, box.stored.works["99800001"].copy.savedAt);
});

test("a form sent from a cancelled click counts once", () => {
  const { document } = new JSDOM(`<form id="kudos" action="/kudos"><input type="submit" id="send"></form>
    <form id="later" action="/works/99800001/mark_for_later"><button type="submit" id="mark">Mark for Later</button></form>
    <form id="plain" action="/works/99800001/bookmarks"><input type="text" id="note"><input type="submit" id="create"></form>
    <button id="other">Not in a form</button>`).window;
  const sent = [];
  watchForms(document, (form) => sent.push(form.id));
  document.addEventListener("submit", (event) => event.preventDefault());

  document.getElementById("send").addEventListener("click", (event) => event.preventDefault());
  document.getElementById("send").click();
  assert.deepEqual(sent, ["kudos"], "the click is all there is");

  document.getElementById("mark").click();
  assert.deepEqual(sent, ["kudos", "later"], "a click and its submit count once");

  document.getElementById("plain").requestSubmit();
  assert.deepEqual(sent, ["kudos", "later", "plain"], "a submit with no click");

  document.getElementById("note").click();
  document.getElementById("other").click();
  assert.equal(sent.length, 3, "other clicks are nothing");
});

test("an update that comes while a copy is saving is still fetched", async () => {
  const box = harness({ [epubLink("99800001", "1")]: file(epubLink("99800001", "1"), epub()), [epubLink("99800001", "2")]: file(epubLink("99800001", "2"), epub()) });
  await box.engine.notePage(readWorkPage(workPage("99800001", { updatedAt: "1" })), "bookmark");
  await box.engine.tick();
  assert.equal(box.stored.pending.updatedAt, "1", "the save is under way");
  await box.engine.notePage(readWorkPage(workPage("99800001", { updatedAt: "2" })), "visit");
  await box.drain();
  assert.equal(box.stored.works["99800001"].copy.updatedAt, "2");
  assert.deepEqual(box.requests, [epubLink("99800001", "1"), epubLink("99800001", "2")]);
  assert.equal(box.stored.queue.length, 0);
});

test("the same page during a save asks for nothing more", async () => {
  const box = harness({ [epubLink("99800001", "1")]: file(epubLink("99800001", "1"), epub()) });
  await box.engine.notePage(readWorkPage(workPage("99800001", { updatedAt: "1" })), "bookmark");
  await box.engine.tick();
  await box.engine.notePage(readWorkPage(workPage("99800001", { updatedAt: "1" })), "visit");
  await box.drain();
  assert.deepEqual(box.requests, [epubLink("99800001", "1")]);
  assert.equal(box.stored.queue.length, 0);
});

test("a repeated page message is handled once", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const realFetch = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url) => {
    asked.push(String(url));
    return new Response(workPage("99800005").replace(/<li class="download">[\s\S]*?<\/ul>\n    <\/li>/, ""), { headers: { "content-type": "text/html" } });
  };
  t.after(() => { globalThis.fetch = realFetch; });
  let onMessage;
  const listener = () => ({ addListener() {} });
  const stored = {};
  const { engine } = installKeepACopy({
    runtime: { id: "keep", sendMessage: async () => null, onConnect: listener(), onMessage: { addListener: (heard) => { onMessage = heard; } } },
    storage: { local: { get: async (key) => structuredClone({ [key]: stored[key] }), set: async (items) => { Object.assign(stored, structuredClone(items)); } } },
    alarms: { create() {}, get: async () => ({ name: "keep-a-copy" }), onAlarm: listener() },
    downloads: { download: async () => 1, search: async () => [], removeFile: async () => undefined, cancel: async () => undefined, erase: async () => [], onChanged: { addListener() {}, removeListener() {} } },
  });
  const send = (message) => new Promise((respond) => onMessage(message, { id: "keep", url: `${AO3_ORIGIN}/works/99800005/bookmarks` }, respond));
  const bookmark = { type: "KEEP_A_COPY_PAGE", trigger: "bookmark", html: "", workId: "99800005", id: "0b9f1c52-5a1e-4f37-9d55-41c4b0a7e8d2" };
  await send(bookmark);
  await engine.tick();
  assert.deepEqual(asked, [workURL("99800005")]);
  assert.equal(stored["keepACopyV1:"].works["99800005"].skipped, "no_download");
  await send(bookmark);
  await engine.tick();
  assert.deepEqual(asked, [workURL("99800005")]);
  assert.equal((await engine.view()).waiting, 0);
  assert.equal(stored["keepACopyV1.pacerV1"].misses, 1);

  const repeated = repeatedMessage(2);
  assert.deepEqual(["a", "a", "b", "c", "a", undefined, undefined].map(repeated), [false, true, false, false, false, false, false]);
});

test("a link older than a few minutes means re-reading the page", async () => {
  const box = harness({ [workURL("99800001")]: html(workURL("99800001"), workPage("99800001")), [epubLink("99800001")]: file(epubLink("99800001"), epub()) });
  await box.engine.notePage(readWorkPage(workPage("99800001")), "bookmark");
  box.now += LINK_MAX_AGE_MS + 1;
  await box.drain();
  assert.deepEqual(box.requests, [workURL("99800001"), epubLink("99800001")]);
  assert.equal(box.saved.length, 1);
});

test("a re-request without a link during a save is checked again", async () => {
  const box = harness({
    [epubLink("99800001", "1")]: file(epubLink("99800001", "1"), epub()),
    [workURL("99800001")]: html(workURL("99800001"), workPage("99800001", { updatedAt: "2" })),
    [epubLink("99800001", "2")]: file(epubLink("99800001", "2"), epub()),
  });
  await box.engine.notePage(readWorkPage(workPage("99800001", { updatedAt: "1" })), "bookmark");
  await box.engine.tick();
  assert.equal(box.stored.pending.updatedAt, "1", "the save is under way");
  await box.engine.noteWork("99800001", "kudos");
  await box.drain();
  assert.deepEqual(box.requests, [epubLink("99800001", "1"), workURL("99800001"), epubLink("99800001", "2")]);
  assert.equal(box.stored.works["99800001"].copy.updatedAt, "2");
  assert.equal(box.stored.queue.length, 0);
});

test("reader actions stay in the tab until answered", async () => {
  const stored = new Map();
  const storage = { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value), removeItem: (key) => stored.delete(key) };
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  const later = { type: "PAGE", trigger: "later", html: "<li>", workId: "99800001" };
  const kudos = { type: "PAGE", trigger: "kudos", html: "<li>", workId: "99800002" };

  const lost = [];
  reliableSender(storage, (message) => { lost.push(message); return new Promise(() => undefined); }).send(later, { user: "Reader" });
  assert.deepEqual(lost, [{ ...later, user: "Reader" }]);
  await flush();
  assert.equal(stored.size, 1, "kept");

  const again = [];
  const next = reliableSender(storage, async (message) => { again.push(message); return null; });
  next.resend();
  await flush();
  assert.deepEqual(again, [later]);
  assert.equal(stored.size, 0, "answered");
  next.resend();
  await flush();
  assert.equal(again.length, 1, "only once");

  const refused = reliableSender(storage, async () => { throw new Error("no receiver"); });
  refused.send(later, {});
  await flush();
  refused.send(kudos, {});
  await flush();
  assert.equal(JSON.parse(stored.get("keepACopyUnanswered")).length, 2);
  const answers = [];
  reliableSender(storage, (message) => new Promise((resolve) => answers.push({ message, resolve }))).resend();
  answers[0].resolve(null);
  await flush();
  assert.deepEqual(JSON.parse(stored.get("keepACopyUnanswered")), [kudos]);

  stored.set("keepACopyUnanswered", "not json");
  const none = [];
  reliableSender(storage, async (message) => { none.push(message); }).resend();
  assert.equal(none.length, 0);
});

test("the background wakes on browser startup", () => {
  const listener = () => ({ addListener() {} });
  const startups = [];
  installKeepACopy({
    runtime: { id: "keep", sendMessage: async () => null, onConnect: listener(), onMessage: listener(), onStartup: { addListener: (run) => startups.push(run) } },
    storage: { local: { get: async () => ({}), set: async () => undefined } },
    alarms: { create() {}, onAlarm: listener() },
    downloads: { download: async () => 1, search: async () => [], removeFile: async () => undefined, cancel: async () => undefined, erase: async () => [], onChanged: { addListener() {}, removeListener() {} } },
  });
  assert.equal(startups.length, 1);
});

test("the session goes only to Chapter Index and lists", () => {
  for (const url of [
    `${AO3_ORIGIN}/works/99800051/navigate`,
    listPageURL("LucasLodge", "bookmarks", 2),
    listPageURL("LucasLodge", "later", 1),
    listPageURL("LucasLodge", "subscriptions", 3),
  ]) assert.equal(mayUseSession(url), true, url);
  for (const url of [
    `${AO3_ORIGIN}/works/99800051`,
    `${AO3_ORIGIN}/works/99800051?view_adult=true`,
    `${AO3_ORIGIN}/works/99800051/`,
    `${AO3_ORIGIN}/works/99800051/chapters/998000511`,
    `${AO3_ORIGIN}/works/99800051/navigate/extra`,
    `${AO3_ORIGIN}/collections/c/works/99800051/navigate`,
    `${AO3_ORIGIN}/users/LucasLodge/works`,
    `${AO3_ORIGIN}/users/LucasLodge/readings`.replace("readings", "pseuds"),
    lockedFileURL("99800051", "Invented work 99800051", "html", "100001761000002"),
    "https://download.archiveofourown.org/downloads/99800051/Invented.epub",
    "https://archiveofourown.org.example/works/99800051/navigate",
    "http://archiveofourown.org/works/99800051/navigate",
    "not a url",
  ]) assert.equal(mayUseSession(url), false, url);
});

const LIBRARY_ON = { enabled: true, triggers: { bookmark: false, later: false, subscribe: false, kudos: false, open: false }, weeklyCheck: false, format: "epub" };
const threeWorks = { keep: ["99800001", "99800002", "99800003"].map((workId) => ({ workId, chapters: null })), drop: [], whole: true };

test("a Library's first copy says how long is left, and can be paused", async () => {
  const box = harness();
  box.engine = new KeepACopy(box.ports, LIBRARY_ON, "account");
  await box.engine.syncLibrary(threeWorks);
  let view = await box.engine.view();
  assert.equal(view.held, false);
  assert.deepEqual(view.first, { left: 3, estimateMs: 3 * WORK_PACE_MS });

  await box.engine.pause();
  view = await box.engine.view();
  assert.equal(view.held, true);
  assert.deepEqual(view.first, { left: 3, estimateMs: null });
  assert.equal(await box.engine.tick(), null, "nothing is due while paused");
  assert.deepEqual(box.requests, []);

  await box.engine.resume();
  assert.equal((await box.engine.view()).held, false);
  await box.engine.tick();
  assert.deepEqual(box.requests, [workURL("99800001")]);
});

test("pausing when off does nothing, and off forgets a pause", async () => {
  const box = harness();
  box.engine = new KeepACopy(box.ports, { ...LIBRARY_ON, enabled: false }, "account");
  await box.engine.pause();
  assert.equal((await box.engine.view()).held, false);

  await box.engine.updateSettings({ enabled: true });
  await box.engine.syncLibrary(threeWorks);
  await box.engine.pause();
  await box.engine.updateSettings({ enabled: false });
  await box.engine.updateSettings({ enabled: true });
  assert.equal((await box.engine.view()).held, false);
});

test("a Library with nothing left to copy shows no first copy", async () => {
  const box = harness();
  box.engine = new KeepACopy(box.ports, LIBRARY_ON, "account");
  await box.engine.syncLibrary({ keep: [], drop: [], whole: true });
  assert.equal((await box.engine.view()).first, null);
});

test("AO3 waits while the History import has its turn", async () => {
  const box = harness();
  const turns = [];
  let theirsUntil = NOW + 4_000;
  box.ports.turn = async () => { turns.push(box.now); return theirsUntil > box.now ? theirsUntil : null; };
  box.ports.answered = (wait) => turns.push(["answered", wait]);
  box.engine = new KeepACopy(box.ports, LIBRARY_ON, "account");
  await box.engine.syncLibrary(threeWorks);
  assert.equal(await box.engine.tick(), 4_000);
  assert.deepEqual(box.requests, [], "no request in History's turn");
  box.now += 4_000;
  theirsUntil = 0;
  await box.engine.tick();
  assert.deepEqual(box.requests, [workURL("99800001")]);
  assert.deepEqual(turns.at(-1)[0], "answered", "the turn is handed back once AO3 has answered");
});

test("the toolbar icon is marked while copies are swapped", async () => {
  const box = await standIns(["99800001"]);
  await box.engine.notePage(elsewhere(), "visit");
  const { pacer, ...state } = box.stored;
  const stored = { "keepACopyV1:": state, "keepACopyV1.pacerV1": { ...pacer, dueAt: Date.now() + 60_000 } };
  const badges = [];
  let onMessage;
  const listener = () => ({ addListener() {} });
  const extension = {
    runtime: { id: "keep", sendMessage: async () => null, onConnect: listener(), onMessage: { addListener: (heard) => { onMessage = heard; } } },
    storage: { local: { get: async (key) => structuredClone({ [key]: stored[key] }), set: async (items) => { Object.assign(stored, structuredClone(items)); } } },
    alarms: { create() {}, get: async () => ({ name: "keep-a-copy" }), onAlarm: listener() },
    downloads: { download: async () => 1, search: async () => [], removeFile: async () => undefined, cancel: async () => undefined, erase: async () => [], onChanged: { addListener() {}, removeListener() {} } },
    action: { setBadgeText: async ({ text }) => { badges.push(text); }, setBadgeBackgroundColor: async () => undefined },
  };
  const install = (options) => installKeepACopy(extension, options);
  install();
  const unmarked = onMessage;
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(badges, [], "only where it is asked for");
  install({ badge: true });
  const send = async (type) => {
    await new Promise((respond) => onMessage({ type }, { id: "keep" }, respond));
    await new Promise((resolve) => setTimeout(resolve, 10));
  };
  await send(KEEP_A_COPY_MESSAGE.view);
  assert.deepEqual(badges, ["EPUB"]);
  await send(KEEP_A_COPY_MESSAGE.pause);
  assert.deepEqual(badges, ["EPUB", ""]);
  await send(KEEP_A_COPY_MESSAGE.resume);
  assert.deepEqual(badges, ["EPUB", "", "EPUB"]);
  await send(KEEP_A_COPY_MESSAGE.pause);
  // the first one keeps a timer going until it is paused too
  await new Promise((respond) => unmarked({ type: KEEP_A_COPY_MESSAGE.pause }, { id: "keep" }, respond));
});

test("the background installs before downloads are allowed", () => {
  const listener = () => ({ addListener() {} });
  const extension = {
    runtime: { id: "trace", sendMessage: async () => null, onConnect: listener(), onMessage: listener() },
    storage: { local: { get: async () => ({}), set: async () => undefined } },
    alarms: { create() {}, onAlarm: listener() },
  };
  const { engine } = installKeepACopy(extension);
  assert.ok(engine, "installs with no downloads API");
});
