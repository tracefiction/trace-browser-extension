import assert from "node:assert/strict";
import test from "node:test";
import { IDBFactory } from "fake-indexeddb";

import {
  BrowserPrivateRecordDatabase,
  PRIVATE_RECORD_KEYS,
} from "../../.trace-build/extension-runtime/private-database.mjs";
import {
  PENDING_PROGRESS_ALARM,
  PENDING_PROGRESS_MAX_AGE_MS,
  PENDING_PROGRESS_RETRY_MINUTES,
  PendingProgressAlarm,
  PendingProgressQueue,
  keepsProgressAfterFailure,
  retriesFailedProgress,
} from "../../.trace-build/extension-runtime/pending-progress.mjs";

const ENTRY_ID = "00000000-0000-4000-8000-000000000123";

function progressCommand(workKey, current, total = 12) {
  const [, id] = workKey.split(":");
  return {
    intent: "record_progress",
    hostKind: "ffn",
    workKey,
    payload: {
      s: "ffn",
      at: "2026-12-08T12:00:00.000Z",
      item: { src: "ffn", ctx: "story", u: `https://www.fanfiction.net/s/${id}/${current}/`, chn: current, cht: total },
    },
    progress: { current, total },
  };
}

function confirmation(workKey, current, total = 12) {
  return {
    workKey,
    entryId: ENTRY_ID,
    entry: { entryId: ENTRY_ID, status: "READING", chapters: { current, total } },
    syncVersion: "2026-12-08T12:00:01.000Z",
  };
}

function queue(clock = { now: () => Date.parse("2026-12-08T12:00:00.000Z") }) {
  const database = new BrowserPrivateRecordDatabase(new IDBFactory());
  return { database, pending: new PendingProgressQueue(database, clock), clock };
}

test("only failures that mean Trace couldn't be reached are kept for later", () => {
  assert.equal(retriesFailedProgress("unavailable"), true);
  assert.equal(retriesFailedProgress("rate_limited"), true);
  for (const reason of ["free_limit_reached", "invalid_request", "invalid_response", "confirmation_missing", "not_authenticated", "auth_expired", "stale"]) {
    assert.equal(retriesFailedProgress(reason), false, reason);
  }
  assert.equal(keepsProgressAfterFailure("auth_expired"), true, "the account decides what happens then");
  assert.equal(keepsProgressAfterFailure("invalid_request"), false);
});

test("one save waits per account and story, the one furthest through it", async () => {
  const { pending } = queue();
  assert.equal(await pending.queue("account-a", progressCommand("ffn:100", 3)), true);
  assert.equal(await pending.queue("account-a", progressCommand("ffn:100", 5)), true);
  assert.equal(await pending.queue("account-a", progressCommand("ffn:100", 4)), true,
    "an earlier chapter is still covered by the waiting save");
  assert.equal(await pending.queue("account-b", progressCommand("ffn:100", 2)), true);
  assert.equal(await pending.queue("account-a", progressCommand("ffn:200", 1)), true);

  const due = await pending.due("account-a");
  assert.deepEqual(due.map(({ command }) => [command.workKey, command.progress.current]), [
    ["ffn:100", 5],
    ["ffn:200", 1],
  ]);
  assert.equal(due[0].command.intent, "record_progress");
  assert.equal(due[0].command.payload.item.chn, 5);
  assert.equal(await pending.waiting("account-a", "ffn:100"), true);
  assert.equal(await pending.waiting("account-b", "ffn:200"), false);
});

test("a waiting save is past a chapter only when it's for a later one", async () => {
  const { pending } = queue();
  await pending.queue("account-a", progressCommand("ffn:99200022", 1));
  assert.equal(await pending.waitingPast("account-a", "ffn:99200022", 1), false);
  await pending.queue("account-a", progressCommand("ffn:99200022", 2));
  assert.equal(await pending.waitingPast("account-a", "ffn:99200022", 1), true);
  assert.equal(await pending.waitingPast("account-b", "ffn:99200022", 1), false);
});

test("manual saves and progress without a chapter aren't kept", async () => {
  const { pending } = queue();
  assert.equal(await pending.queue("account-a", { ...progressCommand("ffn:100", 3), intent: "ensure_saved" }), false);
  const { progress: _progress, ...noProgress } = progressCommand("ffn:100", 3);
  assert.equal(await pending.queue("account-a", noProgress), false);
  assert.equal(await pending.any(), false);
});

test("a save that reaches the chapter drops the waiting one; an earlier one doesn't", async () => {
  const { pending, database } = queue();
  await pending.queue("account-a", progressCommand("ffn:100", 5));
  await pending.settled("account-a", confirmation("ffn:100", 4));
  assert.equal(await pending.waiting("account-a", "ffn:100"), true, "progress can't go backwards");
  await pending.settled("account-b", confirmation("ffn:100", 9));
  assert.equal(await pending.waiting("account-a", "ffn:100"), true, "another account's save doesn't count");
  await pending.settled("account-a", confirmation("ffn:100", 6));
  assert.equal(await pending.waiting("account-a", "ffn:100"), false);
  assert.equal(await database.get(PRIVATE_RECORD_KEYS.pendingProgress), null, "nothing is left behind");
});

test("another account's saves and everything on sign-out are thrown away", async () => {
  const { pending } = queue();
  await pending.queue("account-a", progressCommand("ffn:100", 5));
  await pending.queue("account-b", progressCommand("ffn:200", 2));
  await pending.keepOnly("account-b");
  assert.equal(await pending.waiting("account-a", "ffn:100"), false);
  assert.equal(await pending.waiting("account-b", "ffn:200"), true);
  await pending.clear();
  assert.equal(await pending.any(), false);
});

test("retries back off and a new failed save starts again from the first step", async () => {
  const { pending } = queue();
  assert.equal(await pending.nextRetryMinutes(), null);
  assert.equal(await pending.failedAttempt(), null, "nothing waiting, nothing to schedule");
  await pending.queue("account-a", progressCommand("ffn:100", 5));
  assert.equal(await pending.nextRetryMinutes(), PENDING_PROGRESS_RETRY_MINUTES[0]);
  const steps = [];
  for (let attempt = 0; attempt < PENDING_PROGRESS_RETRY_MINUTES.length + 2; attempt += 1) {
    steps.push(await pending.failedAttempt());
  }
  assert.deepEqual(steps, [
    ...PENDING_PROGRESS_RETRY_MINUTES.slice(1),
    PENDING_PROGRESS_RETRY_MINUTES.at(-1),
    PENDING_PROGRESS_RETRY_MINUTES.at(-1),
    PENDING_PROGRESS_RETRY_MINUTES.at(-1),
  ]);
  await pending.queue("account-a", progressCommand("ffn:200", 1));
  assert.equal(await pending.nextRetryMinutes(), PENDING_PROGRESS_RETRY_MINUTES[0]);
});

test("a kept save has the time and zone it was made in", async () => {
  const at = Date.parse("2026-12-11T12:00:00.000Z");
  let now = at;
  const { pending } = queue({ now: () => now });
  await pending.queue("account-a", progressCommand("ffn:99200022", 5));
  now += 60 * 60 * 1_000;
  const [{ command: due }] = await pending.due("account-a");
  assert.deepEqual(due.kept, { at, utcOffset: 0 - new Date(at).getTimezoneOffset() });
  assert.equal(due.payload.kept, undefined);
});

test("saves older than a week are dropped", async () => {
  let now = Date.parse("2026-12-01T12:00:00.000Z");
  const { pending } = queue({ now: () => now });
  await pending.queue("account-a", progressCommand("ffn:100", 5));
  now += PENDING_PROGRESS_MAX_AGE_MS + 1;
  assert.equal(await pending.any(), false);
});

test("the retry alarm is set once with a delay and cleared by name", async () => {
  const created = [];
  const cleared = [];
  const listeners = [];
  const alarm = new PendingProgressAlarm({
    async create(name, info) { created.push([name, info]); },
    async clear(name) { cleared.push(name); return true; },
    onAlarm: { addListener(listener) { listeners.push(listener); } },
  }, { lastError: undefined }, "promise");
  let fired = 0;
  alarm.listen(() => { fired += 1; });
  await alarm.schedule(5);
  await alarm.clear();
  assert.deepEqual(created, [[PENDING_PROGRESS_ALARM, { delayInMinutes: 5 }]]);
  assert.deepEqual(cleared, [PENDING_PROGRESS_ALARM]);
  listeners[0]({ name: "something-else" });
  listeners[0]({ name: PENDING_PROGRESS_ALARM });
  assert.equal(fired, 1);
});
