import assert from "node:assert/strict";
import test from "node:test";

import { AO3_ORIGIN, COPY_FOLDER, KeepACopy, lockedFileURL, lockedVersion, ownName } from "../../.trace-build/extension-runtime/keep-a-copy.mjs";
import {
  KEEP_A_COPY_PAGE_SCRIPT_ID,
  KEEP_A_COPY_PREF_KEY,
  KEEP_A_COPY_WISH_KEY,
  LIBRARY_DEFAULTS,
  LIBRARY_WHOLE_BELOW,
  LIBRARY_SYNC_ALARM,
  TraceLibraryCopies,
  installTraceKeepACopy,
  keepACopyPermissions,
  libraryList,
  publishedChapters,
  readerStatus,
} from "../../.trace-build/extension-runtime/keep-a-copy-library.mjs";
import { copyAccountOverlay } from "../../.trace-build/extension-core/account-data.mjs";
import { ACCOUNT_PROJECTION_REVISION_KEY } from "../../.trace-build/extension-runtime/runtime-messages.mjs";
import { IndexedDbKeepStore, PACER_KEY } from "../../.trace-build/extension-runtime/keep-a-copy-store.mjs";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { WORK_PACE_MS } from "../../.trace-build/extension-runtime/keep-a-copy.mjs";
import { BackgroundTurns, HANDOVER_MS } from "../../.trace-build/extension-runtime/keep-a-copy-turns.mjs";

const NOW = Date.parse("2026-10-29T10:00:00Z");

function workPage(id, { updatedAt = "1761700000", restricted = false, signedIn = true } = {}) {
  const link = (ext) => `<li><a href="/downloads/${id}/Invented_work.${ext}?updated_at=${updatedAt}">${ext.toUpperCase()}</a></li>`;
  return `<html><body class="${signedIn ? "logged-in" : "logged-out"}">` +
    `<ul class="work navigation actions"><li class="download"><button>Download</button><ul class="expandable secondary">${["epub", "pdf"].map(link).join("")}</ul></li></ul>` +
    `<dl class="work meta group"><dd class="fandom tags"><ul><li><a class="tag" href="/tags/x/works">Invented Lanterns</a></li></ul></dd>` +
    `<dd class="chapters">3/10</dd></dl><div class="preface group"><h2 class="title heading">` +
    `${restricted ? '<img alt="(Restricted)" src="/images/lockblue.png" />' : ""}Invented work ${id}</h2>` +
    `<h3 class="byline heading"><a rel="author" href="/users/LucasLodge/pseuds/LucasLodge">Sample_Quill</a></h3></div></body></html>`;
}

function epub(size = 2_000) {
  const bytes = new Uint8Array(size);
  bytes.set([0x50, 0x4b, 0x03, 0x04]);
  bytes.set(new TextEncoder().encode("mimetypeapplication/epub+zip"), 30);
  return bytes;
}

const html = (url, text, status = 200) => ({ kind: "response", status, url, contentType: "text/html", retryAfter: null, cfMitigated: null, text });
const handles = new Map();
const handleOf = (url) => `blob:keep-a-copy/${handles.get(url) ?? handles.set(url, handles.size + 1).get(url)}`;
const file = (url, bytes) => ({
  kind: "response", status: 200, url, contentType: "application/epub+zip", retryAfter: null, cfMitigated: null,
  bytes: bytes.slice(0, 8_192), size: bytes.length, handle: handleOf(url),
});
const workURL = (id) => `${AO3_ORIGIN}/works/${id}?view_adult=true`;
const loginURL = `${AO3_ORIGIN}/users/login?restricted=true`;
const navigateURL = (id) => `${AO3_ORIGIN}/works/${id}/navigate`;

function chapterIndex(id, chapters) {
  return `<html><body class="logged-in"><h2 class="heading">Chapter Index for <a href="/works/${id}">Invented work ${id}</a></h2>` +
    `<ol class="chapter index group">${chapters.map(([cid, date]) => `<li><a href="/works/${id}/chapters/${cid}">Chapter</a> <span class="datetime">(${date})</span></li>`).join("")}</ol></body></html>`;
}

function signedOut(result) {
  if (result?.kind !== "response" || typeof result.text !== "string") return result;
  if (/<img alt="\(Restricted\)"/.test(result.text)) return html(loginURL, '<body class="logged-out"><form action="/users/login"></form></body>');
  return { ...result, text: result.text.replace('<body class="logged-in">', '<body class="logged-out">') };
}
const fileURL = (id, updatedAt = "1761700000") => `${AO3_ORIGIN}/downloads/${id}/Invented_work.epub?updated_at=${updatedAt}`;

function harness(answers = {}, { store = new IndexedDbKeepStore(new IDBFactory(), IDBKeyRange), scope = "account-1" } = {}) {
  const box = { now: NOW, saved: [], removed: [], requests: [], modes: [], writes: [], store };
  let nextId = 1;
  const answer = async (url) => {
    box.requests.push(url);
    const value = answers[url];
    return (typeof value === "function" ? value() : value) ?? html(url, "<h2>Error 404</h2>", 404);
  };
  box.engine = new KeepACopy({
    clock: { now: () => box.now },
    random: () => 0,
    read: (scope) => store.read(scope),
    write: async (state, changed, scope) => {
      box.writes.push({ scope, changed: [...changed].sort() });
      box.stored = structuredClone(state);
      await store.write(state, changed, scope);
    },
    fetchPage: async (url, credentials) => {
      box.modes.push([url, credentials]);
      return credentials === "omit" ? signedOut(await answer(url)) : answer(url);
    },
    fetchFile: async (url, credentials) => {
      box.modes.push([url, credentials]);
      return answer(url);
    },
    save: async (request) => { box.saved.push(request); return nextId++; },
    settle: async (id) => ({ state: "complete", filename: `/home/reader/Downloads/${box.saved[id - 1]?.filename}` }),
    remove: async (id) => { box.removed.push(id); },
  }, LIBRARY_DEFAULTS, scope);
  box.drain = async (max = 50) => {
    for (let i = 0; i < max; i += 1) {
      const wait = await box.engine.tick();
      if (wait === null) return;
      box.now += wait;
    }
  };
  return box;
}

const entry = (status, extra = {}) => ({ status, ...extra });

test("Trace's own build copies locked works in a Library", () => {
  assert.equal(LIBRARY_DEFAULTS.locked, true);
});

test("keeps AO3 stories unless Dropped, skips FFN and bad keys", () => {
  const list = libraryList({
    syncVersion: "2026-10-29T10:00:00.000Z",
    workPreferences: {},
    entries: {
      "ao3:99800011": entry("PLANNING", { canonicalReaderStatus: "SAVED" }),
      "ao3:99800012": entry("READING", { canonicalReaderStatus: "CAUGHT_UP" }),
      "ao3:99800013": entry("PAUSED"),
      "ao3:99800014": entry("COMPLETED"),
      "ao3:99800015": entry("DROPPED", { canonicalReaderStatus: "DROPPED" }),
      "ao3:99800016": entry("READING"),
      "ffn:99800017": entry("READING"),
    },
  }, 7);
  assert.deepEqual(list.keep.map((work) => work.workId), ["99800011", "99800012", "99800013", "99800014", "99800016"]);
  assert.deepEqual(list.drop, ["99800015"]);
  assert.equal(list.whole, true);
  assert.equal(readerStatus(entry("PLANNING")), "SAVED");
  assert.equal(readerStatus(entry("COMPLETED")), "FINISHED");
  assert.equal(readerStatus(entry("READING", { canonicalReaderStatus: "CAUGHT_UP" })), "CAUGHT_UP");
});

test("published count is reader's chapter plus new, if both known", () => {
  assert.equal(publishedChapters(entry("READING", { chapters: { current: 4, total: 10 }, catchupState: "BEHIND", newChapterCount: 2 })), 6);
  assert.equal(publishedChapters(entry("READING", { chapters: { current: 6, total: 10 }, catchupState: "UP", newChapterCount: 0 })), 6);
  assert.equal(publishedChapters(entry("READING", { chapters: { current: 6, total: 10 }, catchupState: "UNKNOWN", newChapterCount: 0 })), null);
  assert.equal(publishedChapters(entry("READING", { catchupState: "UP" })), null);
  assert.equal(publishedChapters(entry("PAUSED", { catchupState: "UNKNOWN", newChapterCount: 0, chaptersPublished: 20 })), 20);
  assert.equal(publishedChapters(entry("PLANNING", { chapters: { current: 0, total: 20 }, catchupState: "UNKNOWN", chaptersPublished: 12 })), 12);
});

test("a Library near Trace's limit lets no missing work go", () => {
  const overlay = (count) => {
    const entries = {};
    for (let i = 1; i <= count; i += 1) entries[`ao3:${99800000 + i}`] = entry("READING");
    return { entries, workPreferences: {}, syncVersion: "2026-10-29T10:00:00.000Z" };
  };
  assert.equal(libraryList(overlay(3), 3).whole, true);
  assert.equal(libraryList(overlay(9_000), 10_200).whole, false);
  assert.equal(libraryList(overlay(3), LIBRARY_WHOLE_BELOW).whole, false);
  assert.equal(libraryList(overlay(LIBRARY_WHOLE_BELOW), 100).whole, false);
  assert.equal(libraryList(overlay(3), null).whole, false);
});

test("on copies every kept work, page then file, at reader's pace", async () => {
  const box = harness({
    [workURL("99800021")]: html(workURL("99800021"), workPage("99800021")),
    [fileURL("99800021")]: file(fileURL("99800021"), epub()),
    [workURL("99800022")]: html(workURL("99800022"), workPage("99800022")),
    [fileURL("99800022")]: file(fileURL("99800022"), epub()),
  });
  await box.engine.syncLibrary({ keep: [{ workId: "99800021", chapters: 3 }], drop: [], whole: true });
  assert.equal((await box.engine.view()).kept, 0);
  await box.engine.updateSettings({ enabled: true });
  const result = await box.engine.syncLibrary({ keep: [{ workId: "99800021", chapters: 3 }, { workId: "99800022", chapters: null }], drop: [], whole: true });
  assert.deepEqual(result, { added: 2, released: 0 });
  await box.drain();
  assert.deepEqual(box.requests, [workURL("99800021"), fileURL("99800021"), workURL("99800022"), fileURL("99800022")]);
  assert.deepEqual(box.saved.map((save) => save.filename), [
    `${COPY_FOLDER}/Invented Lanterns/Invented work 99800021 – Sample_Quill (99800021).epub`,
    `${COPY_FOLDER}/Invented Lanterns/Invented work 99800022 – Sample_Quill (99800022).epub`,
  ]);
  await box.engine.syncLibrary({ keep: [{ workId: "99800021", chapters: 3 }, { workId: "99800022", chapters: null }], drop: [], whole: true });
  await box.drain();
  assert.equal(box.requests.length, 4);
});

test("Dropped stops updates and keeps the file until re-added", async () => {
  let updatedAt = "1761700000";
  const box = harness({
    [workURL("99800031")]: () => html(workURL("99800031"), workPage("99800031", { updatedAt })),
    [fileURL("99800031")]: file(fileURL("99800031"), epub()),
    [fileURL("99800031", "1761800000")]: file(fileURL("99800031", "1761800000"), epub()),
  });
  await box.engine.updateSettings({ enabled: true });
  await box.engine.syncLibrary({ keep: [{ workId: "99800031", chapters: 3 }], drop: [], whole: true });
  await box.drain();
  assert.equal(box.saved.length, 1);

  assert.deepEqual(await box.engine.syncLibrary({ keep: [], drop: ["99800031"], whole: true }), { added: 0, released: 1 });
  updatedAt = "1761800000";
  const page = (await import("../../.trace-build/extension-runtime/keep-a-copy.mjs")).readWorkPage(workPage("99800031", { updatedAt }));
  await box.engine.notePage(page, "visit");
  await box.drain();
  assert.equal(box.requests.length, 2);
  assert.deepEqual(box.removed, []);
  const view = await box.engine.view();
  assert.equal(view.kept, 0);
  assert.equal(view.withCopy, 0);
  assert.equal(view.updatesOff, 1);

  await box.engine.syncLibrary({ keep: [{ workId: "99800031", chapters: 4 }], drop: [], whole: true });
  await box.drain();
  assert.deepEqual(box.requests.slice(2), [workURL("99800031"), fileURL("99800031", "1761800000")]);
  assert.equal(box.saved[1].filename, box.saved[0].filename);
  assert.equal(box.saved[1].conflict, "overwrite");
  assert.equal((await box.engine.view()).updatesOff, 0);
});

test("a new chapter rereads the page, and the file if it changed", async () => {
  let updatedAt = "1761700000";
  const box = harness({
    [workURL("99800041")]: () => html(workURL("99800041"), workPage("99800041", { updatedAt })),
    [fileURL("99800041")]: file(fileURL("99800041"), epub()),
    [fileURL("99800041", "1761900000")]: file(fileURL("99800041", "1761900000"), epub()),
  });
  await box.engine.updateSettings({ enabled: true });
  await box.engine.syncLibrary({ keep: [{ workId: "99800041", chapters: 5 }], drop: [], whole: true });
  await box.drain();
  await box.engine.syncLibrary({ keep: [{ workId: "99800041", chapters: 5 }], drop: [], whole: true });
  await box.drain();
  assert.equal(box.requests.length, 2);
  await box.engine.syncLibrary({ keep: [{ workId: "99800041", chapters: 6 }], drop: [], whole: true });
  await box.drain();
  assert.deepEqual(box.requests.slice(2), [workURL("99800041")]);
  assert.equal(box.saved.length, 1);
  updatedAt = "1761900000";
  const before = box.now;
  await box.engine.syncLibrary({ keep: [{ workId: "99800041", chapters: 7 }], drop: [], whole: true });
  await box.drain();
  assert.deepEqual(box.requests.slice(3), [workURL("99800041"), fileURL("99800041", "1761900000")]);
  assert.equal(box.saved.length, 2);
  assert.ok(box.now - before >= 30_000);
});

test("a story with no place gets a fresh copy when its published count goes up", async () => {
  const id = "99800042";
  const answers = {
    [workURL(id)]: () => html(workURL(id), workPage(id)),
    [fileURL(id)]: () => file(fileURL(id), epub()),
  };
  const box = harness(answers);
  await box.engine.updateSettings({ enabled: true });
  const sync = async (chaptersPublished) => {
    const sent = { status: "PAUSED", canonicalReaderStatus: "PAUSED", catchupState: "UNKNOWN", newChapterCount: 0 };
    const overlay = copyAccountOverlay({
      entries: { [`ao3:${id}`]: { ...sent, ...(chaptersPublished === undefined ? {} : { chaptersPublished }) } },
      workPreferences: {},
      syncVersion: "2026-10-29T10:00:00.000Z",
    });
    await box.engine.syncLibrary(libraryList(overlay, 1));
    const before = box.requests.length;
    await box.drain();
    return box.requests.length - before;
  };
  assert.equal(await sync(), 2, "the page and the file, once");
  assert.equal(await sync(), 0, "nothing to compare without a count");
  assert.equal(await sync(5), 0, "the first count is only noted");
  assert.equal(await sync(5), 0, "the same answer again");
  answers[workURL(id)] = () => html(workURL(id), workPage(id, { updatedAt: "1761800000" }));
  answers[fileURL(id, "1761800000")] = () => file(fileURL(id, "1761800000"), epub(2_400));
  assert.equal(await sync(6), 2, "a new chapter");
  assert.equal(box.saved.length, 2);
  assert.equal(await sync(6), 0);
  assert.equal(await sync(), 0);
  assert.equal(box.saved.length, 2);
});

test("missing work stops only when the Library is whole", async () => {
  const box = harness({
    [workURL("99800051")]: html(workURL("99800051"), workPage("99800051")),
    [fileURL("99800051")]: file(fileURL("99800051"), epub()),
  });
  await box.engine.updateSettings({ enabled: true });
  await box.engine.syncLibrary({ keep: [{ workId: "99800051", chapters: null }], drop: [], whole: true });
  await box.drain();
  assert.equal((await box.engine.syncLibrary({ keep: [], drop: [], whole: false })).released, 0);
  assert.equal((await box.engine.syncLibrary({ keep: [], drop: [], whole: true })).released, 1);
});

test("works read signed out, locked ones from the Chapter Index", async () => {
  const day = (date) => String(Date.parse(`${date}T00:00:00Z`) / 1_000 + 0);
  const first = lockedFileURL("99800061", "Invented work 99800061", "epub", lockedVersion({ latestAt: Number(day("2026-10-20")), chapters: 1 }));
  const second = lockedFileURL("99800061", "Invented work 99800061", "epub", lockedVersion({ latestAt: Number(day("2026-10-28")), chapters: 2 }));
  const answers = {
    [workURL("99800061")]: html(workURL("99800061"), workPage("99800061", { restricted: true })),
    [navigateURL("99800061")]: html(navigateURL("99800061"), chapterIndex("99800061", [["998000611", "2026-10-20"]])),
    [first]: file(first, epub()),
    [second]: file(second, epub()),
    [workURL("99800062")]: html(workURL("99800062"), workPage("99800062")),
    [fileURL("99800062")]: file(fileURL("99800062"), epub()),
  };
  const box = harness(answers);
  await box.engine.updateSettings({ enabled: true });
  await box.engine.syncLibrary({ keep: [{ workId: "99800061", chapters: 1 }, { workId: "99800062", chapters: 3 }], drop: [], whole: true });
  await box.drain();
  assert.deepEqual(box.modes, [[workURL("99800061"), "omit"], [navigateURL("99800061"), "include"], [first, "omit"], [workURL("99800062"), "omit"], [fileURL("99800062"), "omit"]]);
  assert.equal((await box.engine.view()).withCopy, 2);
  answers[navigateURL("99800061")] = html(navigateURL("99800061"), chapterIndex("99800061", [["998000611", "2026-10-20"], ["998000612", "2026-10-28"]]));
  await box.engine.syncLibrary({ keep: [{ workId: "99800061", chapters: 2 }, { workId: "99800062", chapters: 3 }], drop: [], whole: true });
  await box.drain();
  assert.deepEqual(box.modes.slice(5), [[navigateURL("99800061"), "include"], [second, "omit"]]);
  assert.equal(JSON.stringify(box.stored).includes("/downloads/99800061/"), false);
});

test("routine look asks nothing while a file saves", async () => {
  const answers = { [workURL("99800071")]: html(workURL("99800071"), workPage("99800071")), [fileURL("99800071")]: file(fileURL("99800071"), epub()) };
  const box = harness(answers);
  const step = async () => { box.now += (await box.engine.tick()) ?? 0; };
  const sync = (chapters) => box.engine.syncLibrary({ keep: [{ workId: "99800071", chapters }], drop: [], whole: true });
  await box.engine.updateSettings({ enabled: true });
  await sync(1);
  await step();
  await step();
  assert.ok(box.stored.pending, "the file is saving");
  await sync(1);
  await box.drain();
  assert.deepEqual(box.requests, [workURL("99800071"), fileURL("99800071")]);
  answers[workURL("99800071")] = html(workURL("99800071"), workPage("99800071", { updatedAt: "1761900000" }));
  answers[fileURL("99800071", "1761900000")] = file(fileURL("99800071", "1761900000"), epub());
  await sync(2);
  await step();
  await step();
  assert.ok(box.stored.pending, "the new file is saving");
  await sync(3);
  await box.drain();
  assert.deepEqual(box.requests.slice(2), [workURL("99800071"), fileURL("99800071", "1761900000"), workURL("99800071")]);
});

test("steps write only changed works to IndexedDB", async () => {
  const answers = {};
  for (const id of ["99800081", "99800082", "99800083"]) {
    answers[workURL(id)] = html(workURL(id), workPage(id));
    answers[fileURL(id)] = file(fileURL(id), epub());
  }
  const box = harness(answers);
  await box.engine.updateSettings({ enabled: true });
  await box.engine.syncLibrary({ keep: ["99800081", "99800082", "99800083"].map((workId) => ({ workId, chapters: 1 })), drop: [], whole: true });
  await box.drain();
  box.writes.length = 0;
  answers[workURL("99800082")] = html(workURL("99800082"), workPage("99800082", { updatedAt: "1761900000" }));
  answers[fileURL("99800082", "1761900000")] = file(fileURL("99800082", "1761900000"), epub());
  await box.engine.syncLibrary({ keep: ["99800081", "99800082", "99800083"].map((workId) => ({ workId, chapters: workId === "99800082" ? 2 : 1 })), drop: [], whole: true });
  await box.drain();
  assert.ok(box.writes.length > 0);
  for (const { changed } of box.writes.slice(1)) assert.deepEqual(changed.filter((id) => id !== "99800082"), [], `wrote ${changed}`);
  const again = harness(answers, { store: box.store });
  const view = await again.engine.view();
  assert.equal(view.kept, 3);
  assert.equal(view.withCopy, 3);
});

test("switched off writes nothing, including the AO3 name", async () => {
  const box = harness();
  await box.engine.updateSettings({ enabled: false });
  await box.engine.noteUser("Sample_Reader");
  await box.engine.syncLibrary({ keep: [{ workId: "99800091", chapters: null }], drop: [], whole: true });
  assert.equal(await box.engine.tick(), null);
  assert.deepEqual(box.writes, []);
  assert.equal(await box.store.read("account-1"), undefined);
  assert.equal((await box.engine.view()).user, null);
  await box.engine.updateSettings({ enabled: true });
  await box.engine.updateSettings({ enabled: false });
  assert.equal((await box.store.read("account-1")).settings.enabled, false);
});

test("switched off drops the AO3 name across sign-ins", async () => {
  const box = harness();
  await box.engine.updateSettings({ enabled: true, weeklyCheck: true });
  await box.engine.noteUser("Sample_Reader");
  assert.equal((await box.engine.view()).user, "Sample_Reader");
  await box.engine.updateSettings({ enabled: false });
  await box.engine.noteUser("Other_Reader");
  await box.engine.updateSettings({ enabled: true });
  assert.equal((await box.engine.view()).user, null);
  assert.equal(await box.engine.startBackup(), "no_user");
  box.now += 8 * 24 * 60 * 60_000;
  await box.drain();
  assert.deepEqual(box.requests, []);
});

test("sign out and in carries on, other accounts stay separate", async () => {
  const answers = {
    [workURL("99800101")]: html(workURL("99800101"), workPage("99800101")),
    [fileURL("99800101")]: file(fileURL("99800101"), epub()),
  };
  const box = harness(answers);
  const library = { keep: [{ workId: "99800101", chapters: 4 }], drop: [], whole: true };
  await box.engine.updateSettings({ enabled: true });
  await box.engine.syncLibrary(library);
  await box.drain();
  assert.equal(box.requests.length, 2);
  await box.engine.useScope(null);
  assert.equal(await box.engine.tick(), null);
  await box.engine.useScope("account-1");
  await box.engine.syncLibrary(library);
  await box.drain();
  assert.equal(box.requests.length, 2);

  await box.engine.useScope("account-2");
  await box.engine.updateSettings({ enabled: true });
  await box.engine.syncLibrary(library);
  await box.drain();
  assert.equal(box.requests.length, 4);
  assert.equal(box.saved[1].conflict, "uniquify");
  assert.deepEqual(box.removed, []);
  assert.equal((await box.store.read("account-1")).works["99800101"].copy.downloadId, 1);
  assert.equal((await box.store.read("account-2")).works["99800101"].copy.downloadId, 2);
});

test("AO3 pacer is shared across accounts on the browser", async () => {
  const box = harness({
    [workURL("99800111")]: html(workURL("99800111"), "<h2>Error 403</h2>", 403),
    [workURL("99800112")]: html(workURL("99800112"), workPage("99800112")),
    [fileURL("99800112")]: file(fileURL("99800112"), epub()),
  });
  await box.engine.updateSettings({ enabled: true });
  await box.engine.syncLibrary({ keep: [{ workId: "99800111", chapters: 1 }], drop: [], whole: true });
  await box.engine.tick();
  const stopped = (await box.engine.view()).stopped;
  assert.equal(stopped.code, "forbidden");
  await box.engine.useScope("account-2");
  await box.engine.updateSettings({ enabled: true });
  await box.engine.syncLibrary({ keep: [{ workId: "99800112", chapters: 1 }], drop: [], whole: true });
  assert.equal(await box.engine.tick(), stopped.until - box.now);
  assert.deepEqual(box.requests, [workURL("99800111")]);
  assert.equal((await box.engine.view()).stopped.until, stopped.until);
  box.now = stopped.until;
  await box.drain();
  assert.deepEqual(box.requests, [workURL("99800111"), workURL("99800112"), fileURL("99800112")]);
  assert.equal((await box.store.read("account-2")).pacer.window.reads, 3);
  assert.equal((await box.store.read("account-1")).pacer.window.reads, 3);
});

test("an account's old pacer becomes the device's", async () => {
  const factory = new IDBFactory();
  const store = new IndexedDbKeepStore(factory, IDBKeyRange);
  const until = NOW + 30 * 60_000;
  const earlier = { v: 1, settings: { ...LIBRARY_DEFAULTS, enabled: true }, user: null, queue: [], run: null, pending: null,
    pacer: { dueAt: 0, window: { startedAt: NOW, reads: 4 }, retries: 0, misses: 0, stopped: { code: "challenge", until }, lastCheckAt: NOW } };
  assert.equal(await store.read("account-1"), undefined);
  const db = await new Promise((resolve) => { factory.open("traceKeepACopyV1", 1).onsuccess = (event) => resolve(event.target.result); });
  await new Promise((resolve) => {
    const tx = db.transaction("cores", "readwrite");
    tx.objectStore("cores").put(earlier, "account-1");
    tx.oncomplete = resolve;
  });
  const box = harness({}, { store });
  assert.equal((await box.engine.view()).stopped.until, until);
  await box.engine.noteUser("Sample_Reader");
  const moved = await new Promise((resolve) => { db.transaction("meta").objectStore("meta").get(PACER_KEY).onsuccess = (event) => resolve(event.target.result); });
  assert.equal(moved.stopped.until, until);
  await box.engine.useScope("account-2");
  assert.equal((await box.engine.view()).stopped.until, until);
});

test("an update overwrites the account's own file wherever it is", () => {
  assert.equal(ownName({ filename: "AO3/F/T – A (1).epub", path: "C:\\Users\\r\\Downloads\\AO3\\F\\T – A (1) (1).epub" }), "AO3/F/T – A (1) (1).epub");
  assert.equal(ownName({ filename: "AO3/F/T – A (1).epub", path: null }), "AO3/F/T – A (1).epub");
});

function copiesHarness({ pref = false, overlay = null } = {}) {
  const calls = { settings: [], syncs: [], alarms: [], wakes: 0, reads: [], scopes: [] };
  let library = overlay && { accountId: "account-1", overlay, libraryCount: 2, keepACopy: true };
  const copies = new TraceLibraryCopies({
    engine: {
      updateSettings: async (patch) => { calls.settings.push(patch); },
      syncLibrary: async (list) => { calls.syncs.push(list); return { added: 0, released: 0 }; },
      useScope: async (scope) => { calls.scopes.push(scope); },
      switchOff: async () => undefined,
      readSubscriptions: async () => "off",
      subscriptionsRead: async () => null,
      subscriptionsSent: async () => undefined,
      stopSubscriptions: async () => undefined,
    },
    scopes: async () => [],
    wake: () => { calls.wakes += 1; },
    library: async (refresh) => { calls.reads.push(refresh); return library; },
    readPref: async () => pref,
    alarm: (on) => calls.alarms.push(on),
  });
  return { copies, calls, setLibrary: (value) => { library = value && { accountId: "account-1", overlay: value, libraryCount: 2, keepACopy: true }; } };
}

const OVERLAY = { syncVersion: "2026-10-29T10:00:00.000Z", workPreferences: {}, entries: { "ao3:99800071": entry("READING"), "ao3:99800072": entry("DROPPED") } };

test("switch is off by default and Library isn't read when off", async () => {
  const { copies, calls } = copiesHarness({ overlay: OVERLAY });
  await copies.start();
  await copies.sync(true);
  assert.deepEqual(calls.settings, [{ enabled: false }]);
  assert.deepEqual(calls.alarms, [false]);
  assert.deepEqual(calls.reads, []);
  await copies.prefChanged(true);
  assert.deepEqual(calls.settings.at(-1), { enabled: true });
  assert.deepEqual(calls.alarms.at(-1), true);
  assert.deepEqual(calls.scopes, ["account-1"]);
  assert.deepEqual(calls.syncs, [{ keep: [{ workId: "99800071", chapters: null }], drop: ["99800072"], whole: true }]);
  assert.equal(calls.wakes, 1);
});

test("unreadable Library drops nothing, leaving stops the works", async () => {
  const { copies, calls, setLibrary } = copiesHarness({ pref: true, overlay: OVERLAY });
  await copies.start();
  assert.deepEqual(calls.reads, [false]);
  setLibrary(null);
  await copies.sync(true);
  assert.equal(calls.syncs.length, 1);
  await copies.accountLeft();
  assert.equal(calls.syncs.length, 1, "leaving released works");
  assert.deepEqual(calls.scopes.at(-1), null);
});

function traceBackground(stored, { pref = true } = {}) {
  const engine = new KeepACopy({
    clock: { now: () => NOW }, random: () => 0,
    read: async (scope) => structuredClone(stored.get(scope)),
    write: async (state, _changed, scope) => { stored.set(scope, structuredClone(state)); },
    fetchPage: async () => ({ kind: "failed", code: "network" }), fetchFile: async () => ({ kind: "failed", code: "network" }),
    save: async () => 1, settle: async () => ({ state: "complete", filename: "x" }), remove: async () => undefined,
  }, LIBRARY_DEFAULTS, null);
  const ctl = { account: "account-1", pref, gate: null, reached: null, prefGate: null };
  ctl.hold = () => {
    let release;
    ctl.gate = new Promise((resolve) => { release = resolve; });
    ctl.reached = new Promise((resolve) => { ctl.reach = resolve; });
    return () => { ctl.gate = null; release(); };
  };
  const copies = new TraceLibraryCopies({
    engine, wake() {}, alarm() {},
    scopes: async () => [...stored.keys()],
    readPref: async () => { const value = ctl.pref; await ctl.prefGate; return value; },
    library: async () => {
      const account = ctl.account;
      ctl.reach?.();
      await ctl.gate;
      return account === null ? null : { accountId: account, overlay: { entries: {} }, libraryCount: 0, keepACopy: true };
    },
  });
  return { engine, copies, ctl };
}

const keptIn = (stored, scope) => ({ enabled: stored.get(scope)?.settings.enabled, user: stored.get(scope)?.user });
const OFF = { enabled: false, user: null };

test("switching off turns off every account's works here", async () => {
  const stored = new Map();
  const { engine, copies, ctl } = traceBackground(stored);
  await copies.start();
  await engine.noteUser("Sample_Reader");
  ctl.account = "account-2";
  await copies.sync(true);
  await engine.noteUser("Other_Reader");
  assert.deepEqual(keptIn(stored, "account-1"), { enabled: true, user: "Sample_Reader" });
  await copies.prefChanged(false);
  assert.deepEqual(keptIn(stored, "account-1"), OFF);
  assert.deepEqual(keptIn(stored, "account-2"), OFF);

  await copies.prefChanged(true);
  await engine.noteUser("Other_Reader");
  ctl.account = "account-1";
  await copies.sync(true);
  await engine.noteUser("Sample_Reader");
  const fresh = traceBackground(stored);
  fresh.ctl.account = "account-2";
  const release = fresh.ctl.hold();
  const starting = fresh.copies.start();
  await fresh.ctl.reached;
  const off = fresh.copies.prefChanged(false);
  release();
  await Promise.all([starting, off]);
  assert.deepEqual(keptIn(stored, "account-1"), OFF);
  assert.deepEqual(keptIn(stored, "account-2"), OFF);

  await fresh.copies.prefChanged(true);
  await fresh.engine.noteUser("Other_Reader");
  await fresh.copies.accountLeft();
  const restarted = traceBackground(stored, { pref: false });
  await restarted.copies.start();
  assert.deepEqual(keptIn(stored, "account-2"), OFF);
  assert.equal(await restarted.engine.enabled(), false);
});

test("switching off an idle account touches only its record", async () => {
  const store = new IndexedDbKeepStore(new IDBFactory(), IDBKeyRange);
  const other = harness({ [workURL("99800091")]: html(workURL("99800091"), workPage("99800091")), [fileURL("99800091")]: file(fileURL("99800091"), epub()) }, { store, scope: "account-2" });
  await other.engine.updateSettings({ enabled: true });
  await other.engine.noteUser("Other_Reader");
  await other.engine.syncLibrary({ keep: [{ workId: "99800091", chapters: null }], drop: [], whole: true });
  await other.drain();
  const before = (await store.read("account-2")).works;
  assert.ok(before["99800091"]);
  const reads = [];
  const engine = new KeepACopy({
    clock: { now: () => NOW }, random: () => 0,
    read: async (scope) => { reads.push(`whole ${scope}`); return store.read(scope); },
    readCore: async (scope) => { reads.push(`small ${scope}`); return store.readCore(scope); },
    write: (state, changed, scope) => store.write(state, changed, scope),
    fetchPage: async () => ({ kind: "failed", code: "network" }), fetchFile: async () => ({ kind: "failed", code: "network" }),
    save: async () => 1, settle: async () => ({ state: "complete", filename: "x" }), remove: async () => undefined,
  }, LIBRARY_DEFAULTS, "account-1");
  await engine.switchOff("account-2");
  await engine.switchOff("account-2");
  assert.deepEqual(reads, ["small account-2", "small account-2"], "no work read");
  const after = await store.read("account-2");
  assert.deepEqual({ enabled: after.settings.enabled, user: after.user }, OFF);
  assert.deepEqual(after.works, before, "the works stay as stored");
});

test("unreadable switch leaves everything as is and runs nothing", async () => {
  const stored = new Map();
  const first = traceBackground(stored);
  await first.copies.start();
  await first.engine.noteUser("Sample_Reader");
  const { engine, copies, ctl } = traceBackground(stored);
  ctl.prefGate = Promise.reject(new Error("storage unreadable"));
  ctl.prefGate.catch(() => undefined);
  await copies.start();
  assert.deepEqual(keptIn(stored, "account-1"), { enabled: true, user: "Sample_Reader" });
  assert.equal(await engine.enabled(), false);
});

test("one account failing to switch off doesn't keep others on", async () => {
  const stored = new Map();
  const { engine, copies, ctl } = traceBackground(stored);
  await copies.start();
  await engine.noteUser("Sample_Reader");
  ctl.account = "account-2";
  await copies.sync(true);
  await engine.noteUser("Other_Reader");
  ctl.account = "account-3";
  await copies.sync(true);
  const switchOff = engine.switchOff.bind(engine);
  engine.switchOff = (scope) => (scope === "account-1" ? Promise.reject(new Error("unreadable")) : switchOff(scope));
  await copies.prefChanged(false);
  assert.deepEqual(keptIn(stored, "account-2"), OFF);
  assert.deepEqual(keptIn(stored, "account-1"), { enabled: true, user: "Sample_Reader" });
});

test("off reverts to on if works in use can't be written", async () => {
  const stored = new Map();
  let failFor = null;
  const engine = new KeepACopy({
    clock: { now: () => NOW }, random: () => 0,
    read: async (scope) => structuredClone(stored.get(scope)),
    write: async (state, _changed, scope) => {
      if (scope === failFor) throw new Error("write failed");
      stored.set(scope, structuredClone(state));
    },
    fetchPage: async () => ({ kind: "failed", code: "network" }), fetchFile: async () => ({ kind: "failed", code: "network" }),
    save: async () => 1, settle: async () => ({ state: "complete", filename: "x" }), remove: async () => undefined,
  }, LIBRARY_DEFAULTS, null);
  let account = "account-1";
  const alarms = [];
  const copies = new TraceLibraryCopies({
    engine, wake() {}, alarm: (on) => alarms.push(on),
    scopes: async () => [...stored.keys()],
    readPref: async () => true,
    library: async () => ({ accountId: account, overlay: { entries: {} }, libraryCount: 0, keepACopy: true }),
  });
  await copies.start();
  await engine.noteUser("Sample_Reader");
  account = "account-2";
  await copies.sync(true);
  await engine.noteUser("Other_Reader");
  failFor = "account-2";
  await copies.prefChanged(false);
  assert.deepEqual(keptIn(stored, "account-1"), OFF);
  assert.equal(alarms.at(-1), false, "the alarm stops");
  assert.equal(await engine.enabled(), false);
});

test("off then on with the Trace account gone keeps no AO3 name", async () => {
  const stored = new Map();
  const { engine, copies, ctl } = traceBackground(stored);
  await copies.start();
  await engine.noteUser("Sample_Reader");
  await copies.accountLeft();
  ctl.account = null;
  await Promise.all([copies.prefChanged(false), copies.prefChanged(true)]);
  assert.deepEqual(keptIn(stored, "account-1"), OFF);
  assert.equal(await engine.enabled(), false, "no account's works in use");
  ctl.account = "account-1";
  await copies.sync(true);
  assert.deepEqual(keptIn(stored, "account-1"), { enabled: true, user: null });
  assert.equal(await engine.enabled(), true);
});

test("a stale first read of the switch is ignored", async () => {
  const stored = new Map();
  const first = traceBackground(stored);
  await first.copies.start();
  await first.engine.noteUser("Sample_Reader");
  const { engine, copies, ctl } = traceBackground(stored);
  let release;
  ctl.prefGate = new Promise((resolve) => { release = resolve; });
  const starting = copies.start();
  await copies.prefChanged(false);
  release();
  await starting;
  assert.equal(await engine.enabled(), false);
  assert.deepEqual(keptIn(stored, "account-1"), OFF);
});

function fakeExtension() {
  const listeners = { message: [], alarm: [], changed: [], connect: [] };
  const store = {};
  const alarmSet = new Map();
  return {
    listeners, store, alarmSet,
    runtime: {
      id: "trace-test",
      sendMessage: async () => undefined,
      onConnect: { addListener: (listener) => listeners.connect.push(listener) },
      onMessage: { addListener: (listener) => listeners.message.push(listener) },
    },
    storage: {
      local: {
        get: async (key) => ({ [key]: structuredClone(store[key]) }),
        set: async (items) => { Object.assign(store, structuredClone(items)); },
      },
      onChanged: { addListener: (listener) => listeners.changed.push(listener) },
    },
    alarms: {
      create: (name, info) => alarmSet.set(name, info),
      get: async (name) => alarmSet.get(name),
      clear: async (name) => alarmSet.delete(name),
      onAlarm: { addListener: (listener) => listeners.alarm.push(listener) },
    },
    downloads: {
      download: async () => 1,
      search: async () => [],
      removeFile: async () => undefined,
      cancel: async () => undefined,
      erase: async () => undefined,
      onChanged: { addListener: () => undefined, removeListener: () => undefined },
    },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
async function until(ready, what) {
  for (const started = Date.now(); !ready(); await settle()) {
    if (Date.now() - started > 10_000) assert.fail(`still waiting: ${what}`);
  }
}

test("Trace background with no account copies nothing", async (t) => {
  const extension = fakeExtension();
  extension.store[KEEP_A_COPY_PREF_KEY] = true;
  const realFetch = globalThis.fetch;
  const fetched = [];
  globalThis.fetch = async (url) => {
    fetched.push(String(url));
    return new Response("<h2>Error 404</h2>", { status: 404, headers: { "content-type": "text/html" } });
  };
  globalThis.indexedDB = new IDBFactory();
  globalThis.IDBKeyRange = IDBKeyRange;
  t.after(() => {
    globalThis.fetch = realFetch;
    delete globalThis.indexedDB;
    delete globalThis.IDBKeyRange;
  });
  const copies = installTraceKeepACopy(extension, { librarySnapshot: async () => null, whenAccountLeaves: () => undefined });
  await settle();
  const [listener] = extension.listeners.message;
  const send = (message) => new Promise((respond) => listener(message, { id: "trace-test", url: `${AO3_ORIGIN}/works/99800001` }, respond));
  await send({ type: "KEEP_A_COPY_PAGE", trigger: "visit", user: "Sample_Reader" });
  await send({ type: "KEEP_A_COPY_PAGE", trigger: "bookmark", html: "", workId: "99800001", id: "6f1c1d1e-0d7a-4a8e-9f31-2b6a1c0e5d42" });
  await copies.sync(true);
  await settle();
  assert.deepEqual(fetched, [], "no account's works in use: nothing is copied");
  const store = new IndexedDbKeepStore(globalThis.indexedDB, IDBKeyRange);
  assert.equal(await store.read(""), undefined, "nothing written");
});

test("Trace background handles only its messages, idle when off", async (t) => {
  const extension = fakeExtension();
  const reads = [];
  const realFetch = globalThis.fetch;
  const fetched = [];
  globalThis.fetch = async (url) => {
    fetched.push(String(url));
    return new Response("<h2>Error 404</h2>", { status: 404, headers: { "content-type": "text/html" } });
  };
  globalThis.indexedDB = new IDBFactory();
  globalThis.IDBKeyRange = IDBKeyRange;
  t.after(async () => {
    extension.store[KEEP_A_COPY_PREF_KEY] = false;
    for (const changed of extension.listeners.changed) changed({ [KEEP_A_COPY_PREF_KEY]: { newValue: false } }, "local");
    await until(() => !extension.alarmSet.has(LIBRARY_SYNC_ALARM), "the alarm to stop");
    await settle();
    globalThis.fetch = realFetch;
    delete globalThis.indexedDB;
    delete globalThis.IDBKeyRange;
  });
  installTraceKeepACopy(extension, {
    librarySnapshot: async (refresh) => { reads.push(refresh); return { accountId: "account-1", overlay: OVERLAY, libraryCount: 2, keepACopy: true }; },
    whenAccountLeaves: () => undefined,
  });
  await settle();
  const [listener] = extension.listeners.message;
  assert.equal(listener({ type: "TRACE_POPUP_GET_STATE" }, { id: "trace-test" }, () => assert.fail("answered")), undefined);
  assert.equal(listener({ type: "KEEP_A_COPY_BACKUP" }, { id: "trace-test" }, () => assert.fail("answered")), undefined);
  let view = null;
  assert.equal(listener({ type: "KEEP_A_COPY_VIEW" }, { id: "trace-test" }, (value) => { view = value; }), true);
  await until(() => view !== null, "the view");
  assert.equal(view.settings.enabled, false);
  assert.equal(view.settings.triggers.bookmark, false);
  assert.deepEqual(reads, []);
  assert.equal(extension.alarmSet.size, 0, "an alarm runs for a switch that is off");

  extension.store[KEEP_A_COPY_PREF_KEY] = true;
  for (const changed of extension.listeners.changed) changed({ [KEEP_A_COPY_PREF_KEY]: { newValue: true } }, "local");
  await until(() => fetched.length > 0, "the work's page");
  assert.deepEqual(reads, [true]);
  assert.equal(extension.alarmSet.has(LIBRARY_SYNC_ALARM), true);
  assert.deepEqual(fetched, [`${AO3_ORIGIN}/works/99800071?view_adult=true`]);
  for (const changed of extension.listeners.changed) changed({ [ACCOUNT_PROJECTION_REVISION_KEY]: { newValue: 2 } }, "local");
  await until(() => reads.length === 2, "the Library read again");
  assert.deepEqual(reads, [true, true]);
  assert.deepEqual(Object.keys(extension.store).filter((key) => key !== KEEP_A_COPY_PREF_KEY), [], "Keep a Copy wrote to storage.local");
  extension.store[KEEP_A_COPY_PREF_KEY] = false;
  for (const changed of extension.listeners.changed) changed({ [KEEP_A_COPY_PREF_KEY]: { newValue: false } }, "local");
  await until(() => !extension.alarmSet.has(LIBRARY_SYNC_ALARM), "the alarm to stop");
  assert.equal(extension.alarmSet.has(LIBRARY_SYNC_ALARM), false);
});

// A store build: downloads, downloads.ui and offscreen are optional, and the
// downloads API is there only while the reader has allowed it.
function storeExtension({ optional = ["downloads", "downloads.ui", "offscreen"], granted = [], os = "mac" } = {}) {
  const extension = fakeExtension();
  const downloadsApi = extension.downloads;
  const held = new Set(granted);
  const calls = { contains: [], removed: [], ui: [], registered: [], unregistered: [], order: [] };
  const scripts = new Map();
  downloadsApi.setUiOptions = async (options) => { calls.ui.push(options.enabled); calls.order.push(`ui:${options.enabled}`); };
  delete extension.downloads;
  Object.defineProperty(extension, "downloads", { get: () => (held.has("downloads") ? downloadsApi : undefined), configurable: true });
  extension.listeners.added = [];
  extension.listeners.removed = [];
  extension.runtime.getManifest = () => ({ optional_permissions: optional });
  extension.runtime.getPlatformInfo = async () => ({ os });
  extension.storage.local.remove = async (key) => { delete extension.store[key]; };
  extension.permissions = {
    contains: async ({ permissions }) => { calls.contains.push(permissions); return permissions.every((permission) => held.has(permission)); },
    remove: async ({ permissions }) => {
      calls.removed.push(permissions);
      calls.order.push("remove");
      for (const permission of permissions) held.delete(permission);
      return true;
    },
    onAdded: { addListener: (listener) => extension.listeners.added.push(listener) },
    onRemoved: { addListener: (listener) => extension.listeners.removed.push(listener) },
  };
  extension.scripting = {
    getRegisteredContentScripts: async ({ ids } = {}) => [...scripts.values()].filter((script) => !ids || ids.includes(script.id)),
    registerContentScripts: async (list) => { for (const script of list) { scripts.set(script.id, script); calls.registered.push(script.id); } },
    unregisterContentScripts: async ({ ids }) => { for (const id of ids) { scripts.delete(id); calls.unregistered.push(id); } },
  };
  const changed = (key, newValue) => {
    if (newValue === undefined) delete extension.store[key];
    else extension.store[key] = newValue;
    for (const listener of extension.listeners.changed) listener({ [key]: { newValue } }, "local");
  };
  return {
    extension, calls, scripts, held, changed,
    grant(...permissions) {
      for (const permission of permissions) held.add(permission);
      for (const listener of extension.listeners.added) listener({ permissions });
    },
    revoke(...permissions) {
      for (const permission of permissions) held.delete(permission);
      for (const listener of extension.listeners.removed) listener({ permissions });
    },
  };
}

const PAGE_SCRIPT = {
  id: KEEP_A_COPY_PAGE_SCRIPT_ID,
  matches: ["https://archiveofourown.org/*"],
  excludeMatches: [],
  js: ["keep-a-copy-page.js"],
  runAt: "document_idle",
  persistAcrossSessions: false,
};

function storeBackground(t, store, { serverOn = true, turn = null } = {}) {
  const realFetch = globalThis.fetch;
  const fetched = [];
  globalThis.fetch = async (url) => {
    fetched.push(String(url));
    return new Response("<h2>Error 404</h2>", { status: 404, headers: { "content-type": "text/html" } });
  };
  globalThis.indexedDB = new IDBFactory();
  globalThis.IDBKeyRange = IDBKeyRange;
  const server = { on: serverOn };
  const reads = [];
  t.after(async () => {
    if (store.extension.store[KEEP_A_COPY_PREF_KEY] === true) store.changed(KEEP_A_COPY_PREF_KEY, false);
    await until(() => !store.extension.alarmSet.has(LIBRARY_SYNC_ALARM), "the alarm to stop");
    await settle();
    globalThis.fetch = realFetch;
    delete globalThis.indexedDB;
    delete globalThis.IDBKeyRange;
  });
  const copies = installTraceKeepACopy(store.extension, {
    librarySnapshot: async (refresh) => {
      reads.push(refresh);
      return { accountId: "account-1", overlay: OVERLAY, libraryCount: 2, keepACopy: server.on };
    },
    whenAccountLeaves: () => undefined,
  }, { pageScript: PAGE_SCRIPT, turn });
  return { copies, fetched, server, reads };
}

test("asks for nothing the store build doesn't list as optional", () => {
  assert.deepEqual(keepACopyPermissions({ optional_permissions: ["downloads", "downloads.ui", "offscreen", "tabs"] }), ["downloads", "downloads.ui", "offscreen"]);
  assert.deepEqual(keepACopyPermissions({ optional_permissions: ["downloads"] }), ["downloads"]);
  assert.deepEqual(keepACopyPermissions({}), []);
  assert.deepEqual(keepACopyPermissions(undefined), []);
});

test("a switch left on without the permission is turned off, and nothing runs", async (t) => {
  const store = storeExtension();
  store.extension.store[KEEP_A_COPY_PREF_KEY] = true;
  const { fetched, reads } = storeBackground(t, store);
  await until(() => store.extension.store[KEEP_A_COPY_PREF_KEY] === false, "the switch to be turned off");
  await settle();
  assert.deepEqual(fetched, []);
  assert.deepEqual(reads, []);
  assert.equal(store.scripts.size, 0, "the AO3 page script is not registered");
  assert.equal(store.extension.alarmSet.size, 0);
  assert.deepEqual(store.calls.ui, [], "the downloads API is not touched without the permission");
});

test("the permission arriving while the popup is closed turns Keep a Copy on", async (t) => {
  const store = storeExtension();
  const { fetched } = storeBackground(t, store);
  await settle();
  store.extension.store[KEEP_A_COPY_WISH_KEY] = Date.now();
  store.grant("downloads", "downloads.ui", "offscreen");
  await until(() => store.extension.store[KEEP_A_COPY_PREF_KEY] === true, "the switch to come on");
  assert.equal(store.extension.store[KEEP_A_COPY_WISH_KEY], null, "the wish is cleared in the same write");
  for (const listener of store.extension.listeners.changed) listener({ [KEEP_A_COPY_PREF_KEY]: { newValue: true } }, "local");
  await until(() => fetched.length > 0, "the first work's page");
  assert.deepEqual([...store.scripts.keys()], [KEEP_A_COPY_PAGE_SCRIPT_ID]);
});

test("a permission given for something else, or long after asking, turns nothing on", async (t) => {
  const store = storeExtension();
  storeBackground(t, store);
  await settle();
  store.extension.store[KEEP_A_COPY_WISH_KEY] = Date.now() - 10 * 60_000;
  store.grant("downloads", "downloads.ui", "offscreen");
  await settle();
  assert.notEqual(store.extension.store[KEEP_A_COPY_PREF_KEY], true, "a stale wish");
  store.extension.store[KEEP_A_COPY_WISH_KEY] = Date.now();
  store.held.clear();
  store.grant("downloads");
  await settle();
  assert.notEqual(store.extension.store[KEEP_A_COPY_PREF_KEY], true, "downloads.ui and offscreen still missing");
});

test("taking the permission away mid-copy switches Keep a Copy off", async (t) => {
  const store = storeExtension({ granted: ["downloads", "downloads.ui", "offscreen"] });
  store.extension.store[KEEP_A_COPY_PREF_KEY] = true;
  const { fetched } = storeBackground(t, store);
  await until(() => fetched.length > 0, "the first work's page");
  assert.equal(store.scripts.has(KEEP_A_COPY_PAGE_SCRIPT_ID), true);
  store.revoke("downloads");
  await until(() => store.extension.store[KEEP_A_COPY_PREF_KEY] === false, "the switch to go off");
  for (const listener of store.extension.listeners.changed) listener({ [KEEP_A_COPY_PREF_KEY]: { newValue: false } }, "local");
  await until(() => !store.extension.alarmSet.has(LIBRARY_SYNC_ALARM), "the alarm to stop");
  await until(() => !store.scripts.has(KEEP_A_COPY_PAGE_SCRIPT_ID), "the page script to go");
  const count = fetched.length;
  await settle();
  assert.equal(fetched.length, count, "nothing more is asked of AO3");
});

test("turning Keep a Copy off gives the permission back, bubble first", async (t) => {
  const store = storeExtension({ granted: ["downloads", "downloads.ui", "offscreen"] });
  store.extension.store[KEEP_A_COPY_PREF_KEY] = true;
  const { fetched } = storeBackground(t, store);
  await until(() => fetched.length > 0, "the first work's page");
  store.changed(KEEP_A_COPY_PREF_KEY, false);
  await until(() => store.calls.removed.length > 0, "the permission to be given back");
  assert.deepEqual(store.calls.removed, [["downloads", "downloads.ui", "offscreen"]]);
  const order = store.calls.order.slice(store.calls.order.lastIndexOf("ui:true"));
  assert.deepEqual(order, ["ui:true", "remove"], "the download bubble is back before the permission goes");
  assert.equal(store.scripts.has(KEEP_A_COPY_PAGE_SCRIPT_ID), false);
});

test("off while the browser is still asking keeps the permission", async (t) => {
  const store = storeExtension({ granted: ["downloads", "downloads.ui", "offscreen"] });
  store.extension.store[KEEP_A_COPY_WISH_KEY] = Date.now();
  storeBackground(t, store);
  await settle();
  store.changed(KEEP_A_COPY_PREF_KEY, false);
  await settle();
  assert.deepEqual(store.calls.removed, []);
});

test("a permission left over from an earlier run is given back at start", async (t) => {
  const store = storeExtension({ granted: ["downloads", "downloads.ui", "offscreen"] });
  storeBackground(t, store);
  await until(() => store.calls.removed.length > 0, "the permission to be given back");
  assert.deepEqual(store.calls.removed, [["downloads", "downloads.ui", "offscreen"]]);
});

test("server switch off holds the queue, on carries on", async (t) => {
  const store = storeExtension({ granted: ["downloads", "downloads.ui", "offscreen"] });
  store.extension.store[KEEP_A_COPY_PREF_KEY] = true;
  const { fetched, server, copies } = storeBackground(t, store, { serverOn: false });
  await settle();
  await copies.sync(true);
  await settle();
  assert.deepEqual(fetched, []);
  assert.equal(store.scripts.has(KEEP_A_COPY_PAGE_SCRIPT_ID), false);
  assert.equal(store.extension.store[KEEP_A_COPY_PREF_KEY], true, "the reader's switch is left as it is");
  assert.deepEqual(store.calls.removed, [], "and so is the permission");
  server.on = true;
  await copies.sync(true);
  await until(() => fetched.length > 0, "the first work's page");
  assert.equal(store.scripts.has(KEEP_A_COPY_PAGE_SCRIPT_ID), true);
  server.on = false;
  await copies.sync(true);
  await until(() => !store.scripts.has(KEEP_A_COPY_PAGE_SCRIPT_ID), "the page script to go");
});

test("signing out of Trace takes the AO3 page script away", async (t) => {
  const store = storeExtension({ granted: ["downloads", "downloads.ui", "offscreen"] });
  store.extension.store[KEEP_A_COPY_PREF_KEY] = true;
  const { fetched, copies } = storeBackground(t, store);
  await until(() => fetched.length > 0, "the first work's page");
  assert.equal(store.scripts.has(KEEP_A_COPY_PAGE_SCRIPT_ID), true);
  await copies.accountLeft();
  await until(() => !store.scripts.has(KEEP_A_COPY_PAGE_SCRIPT_ID), "the page script to go");
});

test("Keep a Copy asks AO3 nothing while the History import has the turn", async (t) => {
  const store = storeExtension({ granted: ["downloads", "downloads.ui", "offscreen"] });
  store.extension.store[KEEP_A_COPY_PREF_KEY] = true;
  // The turns' clock runs just behind, so each "come back later" is short.
  const turns = new BackgroundTurns({ now: () => Date.now() - HANDOVER_MS + 100 });
  assert.equal(turns.take("history"), null, "History has the turn");
  const { fetched } = storeBackground(t, store, { turn: turns.of("copies") });
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  assert.deepEqual(fetched, [], "no request while History's is out");
  turns.release("history", null);
  await until(() => fetched.length > 0, "the first work's page once History hands the turn back");
  assert.notEqual(turns.take("history"), null, "then History waits on Keep a Copy");
});

test("Firefox for Android turns Keep a Copy off", async (t) => {
  const store = storeExtension({ optional: ["downloads"], granted: ["downloads"], os: "android" });
  store.extension.store[KEEP_A_COPY_PREF_KEY] = true;
  const { fetched } = storeBackground(t, store);
  await until(() => store.extension.store[KEEP_A_COPY_PREF_KEY] === false, "the switch to be turned off");
  await settle();
  assert.deepEqual(fetched, []);
});

test("Firefox needs only downloads", async (t) => {
  const store = storeExtension({ optional: ["downloads"], granted: ["downloads"] });
  store.extension.store[KEEP_A_COPY_PREF_KEY] = true;
  const { fetched } = storeBackground(t, store);
  await until(() => fetched.length > 0, "the first work's page");
  store.changed(KEEP_A_COPY_PREF_KEY, false);
  await until(() => store.calls.removed.length > 0, "the permission to be given back");
  assert.deepEqual(store.calls.removed, [["downloads"]]);
});

test("the popup is told how many stories and how long the first copy takes", async (t) => {
  const store = storeExtension();
  storeBackground(t, store);
  await settle();
  const listener = store.extension.listeners.message.at(-1);
  assert.equal(listener({ type: "KEEP_A_COPY_PREVIEW" }, { id: "someone-else" }, () => assert.fail("answered")), undefined);
  let preview = null;
  assert.equal(listener({ type: "KEEP_A_COPY_PREVIEW" }, { id: "trace-test" }, (value) => { preview = value; }), true);
  await until(() => preview !== null, "the preview");
  assert.deepEqual(preview, { stories: 1, estimateMs: WORK_PACE_MS });
});
