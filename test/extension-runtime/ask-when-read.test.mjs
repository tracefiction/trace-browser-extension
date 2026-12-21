import assert from "node:assert/strict";
import test from "node:test";
import { IDBFactory } from "fake-indexeddb";

import { AskWhenRead } from "../../.trace-build/extension-runtime/ask-when-read.mjs";
import {
  BrowserPrivateRecordDatabase,
  PRIVATE_RECORD_KEYS,
} from "../../.trace-build/extension-runtime/private-database.mjs";

const entryId = "00000000-0000-4000-8000-000000000123";
const otherEntryId = "00000000-0000-4000-8000-000000000999";
const story = "ao3:99800001";
const day = 24 * 60 * 60 * 1_000;

function harness() {
  const database = new BrowserPrivateRecordDatabase(new IDBFactory());
  const clock = { time: 1_000, now() { return this.time; } };
  return {
    database,
    clock,
    kept: new AskWhenRead(database, clock),
    restart: () => new AskWhenRead(database, clock),
    record: () => database.get(PRIVATE_RECORD_KEYS.askWhenRead),
  };
}

const until = async (kept, accountId = "account-a", entry = entryId) => (await kept.read(accountId))(story, entry);

test("asking lasts a day from the save, through a restart, for the same account and entry", async () => {
  const h = harness();
  await h.kept.note("account-a", story, entryId, true);
  h.clock.time = 1_000 + day;
  const restarted = h.restart();
  assert.equal(await until(restarted), 1_000 + day);
  assert.equal(await until(restarted, "account-b"), undefined);
  assert.equal(await until(restarted, "account-a", otherEntryId), undefined);
  assert.equal((await restarted.read("account-a"))(story, undefined), undefined);
  assert.equal(await until(restarted), 1_000 + day);
  h.clock.time += 1;
  assert.equal(await until(restarted), undefined);
  assert.equal(await h.record(), null);
});

test("a clock moved back a long way doesn't stretch the day", async () => {
  const h = harness();
  h.clock.time = 10 * day;
  await h.kept.note("account-a", story, entryId, true);
  h.clock.time = 8 * day;
  assert.equal(await until(h.kept), undefined);
});

test("a save that doesn't ask, a status change and sign-out leave nothing behind", async () => {
  for (const drop of [
    (kept) => kept.note("account-a", story, entryId, undefined),
    (kept) => kept.note("account-a", story, entryId, false),
    (kept) => kept.forget(story),
    (kept) => kept.clear(),
  ]) {
    const h = harness();
    await h.kept.note("account-a", story, entryId, true);
    await drop(h.restart());
    assert.equal(await h.record(), null);
  }
});

test("only the latest 50 stories are kept", async () => {
  const h = harness();
  await Promise.all(Array.from({ length: 52 }, (_, index) =>
    h.kept.note("account-a", `ao3:${99800100 + index}`, entryId, true)));
  assert.equal((await h.record()).stories.length, 50);
  const lookup = await h.kept.read("account-a");
  assert.equal(lookup("ao3:99800101", entryId), undefined);
  assert.equal(lookup("ao3:99800151", entryId), 1_000 + day);
});

test("a storage failure means it doesn't ask", async () => {
  const h = harness();
  let failing = true;
  const flaky = Object.fromEntries(["get", "put", "delete"].map((name) => [name, (...args) =>
    failing ? Promise.reject(new Error("disk")) : h.database[name](...args)]));
  const kept = new AskWhenRead(flaky, h.clock);
  await kept.note("account-a", story, entryId, true);
  assert.equal(await until(kept), undefined);

  for (const drop of [() => kept.forget(story), () => kept.clear()]) {
    failing = false;
    await kept.note("account-a", story, entryId, true);
    assert.equal(await until(kept), 1_000 + day);
    failing = true;
    await drop();
    failing = false;
    assert.equal(await until(kept), undefined);
  }
});

test("a note for an account that has left isn't written", async () => {
  const h = harness();
  await h.kept.note("account-a", story, entryId, true, () => false);
  assert.equal(await h.record(), null);
});

test("slow storage doesn't hold up replies, and a late write doesn't undo a clear", async () => {
  const h = harness();
  const stuck = Promise.withResolvers();
  const kept = new AskWhenRead({
    get: (key) => h.database.get(key),
    put: async (key, value) => { await stuck.promise; await h.database.put(key, value); },
    delete: (key) => h.database.delete(key),
  }, h.clock, 20);
  const replies = async () => {
    await kept.note("account-a", story, entryId, true);
    assert.equal(await until(kept), undefined);
    await kept.clear();
    return "replied";
  };
  const late = new Promise((resolve) => { setTimeout(resolve, 5_000, "too slow").unref(); });
  assert.equal(await Promise.race([replies(), late]), "replied");

  stuck.resolve();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(await h.record(), null);
  await kept.note("account-a", story, entryId, true);
  assert.equal(await until(kept), 1_000 + day);
});
