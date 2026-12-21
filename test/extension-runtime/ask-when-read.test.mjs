import assert from "node:assert/strict";
import test from "node:test";

import { AskWhenRead } from "../../.trace-build/extension-runtime/ask-when-read.mjs";

const entryId = "00000000-0000-4000-8000-000000000123";
const day = 24 * 60 * 60 * 1_000;

test("the answer to ask lasts a day from the save for the same account and entry", () => {
  const kept = new AskWhenRead();
  kept.note("account-a", "ao3:99800001", entryId, true, 1_000);
  assert.deepEqual(kept.read("account-a", "ao3:99800001", entryId, 1_000 + day), { ask: true, until: 1_000 + day });
  assert.equal(kept.read("account-b", "ao3:99800001", entryId, 2_000), undefined);
  kept.note("account-a", "ao3:99800001", entryId, true, 1_000);
  assert.equal(kept.read("account-a", "ao3:99800001", "00000000-0000-4000-8000-000000000999", 2_000), undefined);
  kept.note("account-a", "ao3:99800001", entryId, true, 1_000);
  assert.equal(kept.read("account-a", "ao3:99800001", entryId, 1_001 + day), undefined);
});

test("a read that doesn't know the entry yet keeps the answer", () => {
  const kept = new AskWhenRead();
  kept.note("account-a", "ao3:99800001", entryId, true, 1_000);
  assert.equal(kept.read("account-a", "ao3:99800001", undefined, 2_000), undefined);
  assert.deepEqual(kept.read("account-a", "ao3:99800001", entryId, 2_000), { ask: true, until: 1_000 + day });
});

test("a save without the answer or a status change forgets it", () => {
  const kept = new AskWhenRead();
  kept.note("account-a", "ao3:99800001", entryId, true);
  kept.note("account-a", "ao3:99800001", entryId, undefined);
  assert.equal(kept.read("account-a", "ao3:99800001", entryId), undefined);
  kept.note("account-a", "ao3:99800001", entryId, false, 1_000);
  assert.equal(kept.read("account-a", "ao3:99800001", entryId, 2_000).ask, false);
  kept.forget("ao3:99800001");
  assert.equal(kept.read("account-a", "ao3:99800001", entryId, 2_000), undefined);
});
