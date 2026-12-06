import assert from "node:assert/strict";
import test from "node:test";

import { BackgroundTurns, HANDOVER_MS, OWED_MS, TURN_MAX_MS } from "../../.trace-build/extension-runtime/keep-a-copy-turns.mjs";

const NOW = Date.parse("2026-12-05T10:00:00Z");

function turns() {
  const clock = { at: NOW, now: () => clock.at };
  const all = new BackgroundTurns(clock);
  return { all, copies: all.of("copies"), history: all.of("history"), clock };
}

test("one asks AO3 at a time, then the other waits the gap", async () => {
  const { copies, history, clock } = turns();
  assert.equal(await copies.take(), null, "Keep a Copy goes");
  assert.equal(await history.take(), NOW + HANDOVER_MS, "History waits while a copy's request is out");
  copies.give(null);
  assert.equal(await history.take(), NOW + HANDOVER_MS, "then waits the gap after it");
  clock.at += HANDOVER_MS;
  assert.equal(await history.take(), null);
  assert.equal(await copies.take(), NOW + HANDOVER_MS * 2, "and Keep a Copy waits on History");
});

test("the one kept waiting goes before the one that had the turn", async () => {
  const { copies, history, clock } = turns();
  assert.equal(await copies.take(), null);
  assert.equal(typeof await history.take(), "number", "History waits");
  copies.give(null);
  clock.at += HANDOVER_MS;
  assert.equal(await copies.take(), NOW + 2 * HANDOVER_MS, "Keep a Copy lets it go first");
  assert.equal(await history.take(), null);
  history.give(null);
  clock.at += HANDOVER_MS;
  assert.equal(await copies.take(), null, "then it's Keep a Copy's turn again");
});

test("someone kept waiting who never comes back holds nobody for long", async () => {
  const { copies, history, clock } = turns();
  assert.equal(await copies.take(), null);
  await history.take();
  copies.give(null);
  clock.at += OWED_MS + 1;
  assert.equal(await copies.take(), null);
});

test("a stop AO3 gives one holds the other", async () => {
  const { copies, history, clock } = turns();
  assert.equal(await history.take(), null);
  const until = NOW + 60 * 60_000;
  history.give({ code: "challenge", until });
  clock.at += HANDOVER_MS;
  assert.equal(await copies.take(), until, "AO3's check page for History holds the copies too");
  assert.equal(await history.take(), until);
});

test("a stop that isn't about AO3's pace is not shared", async () => {
  const { copies, history } = turns();
  assert.equal(await copies.take(), null);
  copies.give({ code: "format_off", until: NOW + 60 * 60_000 });
  assert.equal(await history.take(), NOW + HANDOVER_MS);
});

test("a stop too far off is cut short", async () => {
  const { copies, history } = turns();
  assert.equal(await copies.take(), null);
  copies.give({ code: "slow_down", until: NOW + 365 * 24 * 60 * 60_000 });
  assert.equal(await history.take(), NOW + 24 * 60 * 60_000);
});

test("a turn never handed back runs out", async () => {
  const { copies, history, clock } = turns();
  assert.equal(await copies.take(), null);
  clock.at += TURN_MAX_MS;
  assert.equal(await history.take(), null);
});

test("only the one holding the turn can hand it back", async () => {
  const { all, copies, history } = turns();
  assert.equal(await copies.take(), null);
  history.give({ code: "slow_down", until: NOW + 60_000 });
  assert.equal(all.take("history"), NOW + HANDOVER_MS, "the copy's request is still out, and no stop was taken");
});
