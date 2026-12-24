import assert from "node:assert/strict";
import test from "node:test";

import {
  createEmptyAccountData,
  parseAccountData,
} from "../../.trace-build/extension-core/index.mjs";

const scope = Object.freeze({ accountId: "account-a", epoch: 4 });

function validRoot(overrides = {}) {
  return {
    version: 1,
    scope,
    summary: {
      pro: true,
      libraryCount: 12,
      firstStoryCompleted: true,
    },
    overlay: {
      entries: {
        "ao3:99800123": {
          status: "READING",
          readerStatus: "READING",
          canonicalReaderStatus: "READING",
          entryId: "00000000-0000-4000-8000-000000000000",
          chapters: { current: 4, total: 10 },
          rating: 4,
          privateContext: {
            hasNotes: true,
            tagCount: 2,
            notePreview: "reader-safe note",
            tags: ["favorite", "reread"],
          },
          ignoredFutureField: "not persisted",
        },
      },
      workPreferences: {
        "ffn:99800456": { browsePreference: { hidden: true } },
      },
      syncVersion: "2026-07-15T12:00:00.000Z",
    },
    ...overrides,
  };
}

test("account parser returns a frozen copy without unknown fields", () => {
  const parsed = parseAccountData(validRoot());
  assert.equal(parsed.kind, "valid");
  assert.equal(Object.isFrozen(parsed.value), true);
  assert.equal(Object.isFrozen(parsed.value.overlay.entries["ao3:99800123"]), true);
  assert.equal(Object.hasOwn(parsed.value.overlay.entries["ao3:99800123"], "ignoredFutureField"), false);
  assert.deepEqual(parsed.value.scope, scope);
  assert.notEqual(parsed.value.scope, scope);
  assert.equal(parsed.value.capacityRecovery, null);
});

test("a bad last-read date drops only that field", () => {
  const entryWith = (lastReadAt) => validRoot({
    overlay: {
      ...validRoot().overlay,
      entries: { "ao3:99800123": { status: "READING", lastReadAt } },
    },
  });

  const dated = parseAccountData(entryWith("2026-10-28T09:12:00.000Z"));
  assert.equal(dated.kind, "valid");
  assert.equal(dated.value.overlay.entries["ao3:99800123"].lastReadAt, "2026-10-28T09:12:00.000Z");

  for (const unreadable of [null, "", "yesterday", "2026-10-28", 1761642720000]) {
    const parsed = parseAccountData(entryWith(unreadable));
    assert.equal(parsed.kind, "valid");
    assert.equal(parsed.value.overlay.entries["ao3:99800123"].status, "READING");
    assert.equal(Object.hasOwn(parsed.value.overlay.entries["ao3:99800123"], "lastReadAt"), false);
  }
});

test("a story with no status yet keeps its mark, and an unknown mark drops only that field", () => {
  for (const [sent, kept] of [["unset", "unset"], ["unknown", "unknown"], ["later", undefined], [null, undefined], [undefined, undefined]]) {
    const parsed = parseAccountData(validRoot({
      overlay: { ...validRoot().overlay, entries: { "ao3:99800123": { status: "PLANNING", statusMark: sent } } },
    }));
    assert.equal(parsed.kind, "valid");
    assert.equal(parsed.value.overlay.entries["ao3:99800123"].statusMark, kept);
  }
});

test("a published count is kept, and a bad one drops only that field", () => {
  for (const [sent, kept] of [[1, 1], [20, 20], [0, undefined], [-1, undefined], [2.5, undefined], ["20", undefined], [null, undefined]]) {
    const parsed = parseAccountData(validRoot({
      overlay: { ...validRoot().overlay, entries: { "ao3:99800123": { status: "READING", chaptersPublished: sent } } },
    }));
    assert.equal(parsed.kind, "valid");
    assert.deepEqual(parsed.value.overlay.entries["ao3:99800123"], {
      status: "READING", ...(kept === undefined ? {} : { chaptersPublished: kept }),
    });
  }
});

test("summary keeps the Free Library size once reported", () => {
  const without = parseAccountData(validRoot());
  assert.equal(without.kind, "valid");
  assert.equal(Object.hasOwn(without.value.summary, "libraryLimit"), false);

  const withLimit = parseAccountData(validRoot({
    summary: { pro: false, libraryCount: 12, firstStoryCompleted: true, libraryLimit: 50 },
  }));
  assert.equal(withLimit.kind, "valid");
  assert.deepEqual(withLimit.value.summary,
    { pro: false, libraryCount: 12, firstStoryCompleted: true, libraryLimit: 50 });
});

test("parser accepts legacy records and checks capacity recovery", () => {
  const legacy = parseAccountData(validRoot());
  assert.equal(legacy.kind, "valid");
  assert.equal(legacy.value.capacityRecovery, null);

  const blocked = parseAccountData(validRoot({
    capacityRecovery: {
      blockedAt: 100,
      blockedLibraryCount: 100,
      nextPromptAt: 200,
    },
  }));
  assert.equal(blocked.kind, "valid");
  assert.deepEqual(blocked.value.capacityRecovery, {
    blockedAt: 100,
    blockedLibraryCount: 100,
    nextPromptAt: 200,
  });
  assert.deepEqual(parseAccountData(validRoot({
    capacityRecovery: {
      blockedAt: -1,
      blockedLibraryCount: 100,
      nextPromptAt: 200,
    },
  })), { kind: "invalid" });
});

test("parser rejects wrong roots, scopes and out-of-range values", () => {
  const cases = [
    null,
    { ...validRoot(), version: 2 },
    { ...validRoot(), scope: { accountId: "", epoch: 4 } },
    { ...validRoot(), scope: { accountId: "account-a", epoch: -1 } },
    { ...validRoot(), summary: { pro: true, libraryCount: -1, firstStoryCompleted: true } },
    { ...validRoot(), summary: { pro: false, libraryCount: 1, firstStoryCompleted: true, libraryLimit: 0 } },
    { ...validRoot(), summary: { pro: false, libraryCount: 1, firstStoryCompleted: true, libraryLimit: "100" } },
    {
      ...validRoot(),
      overlay: {
        ...validRoot().overlay,
        entries: { "unknown:123": { status: "READING" } },
      },
    },
    {
      ...validRoot(),
      overlay: {
        ...validRoot().overlay,
        entries: { "ao3:99800123": { status: "READING", readerStatus: "PAUSED" } },
      },
    },
    {
      ...validRoot(),
      overlay: {
        ...validRoot().overlay,
        entries: {
          "ao3:99800123": {
            status: "READING",
            privateContext: {
              hasNotes: true,
              tagCount: 1,
              notePreview: "x".repeat(181),
            },
          },
        },
      },
    },
    {
      ...validRoot(),
      overlay: {
        ...validRoot().overlay,
        syncVersion: "July 15, 2026",
      },
    },
  ];

  assert.deepEqual(parseAccountData(cases[0]), { kind: "missing" });
  for (const value of cases.slice(1)) {
    assert.deepEqual(parseAccountData(value), { kind: "invalid" });
  }
});

test("overlay timestamps may go backward in full snapshots", () => {
  const newer = parseAccountData(validRoot());
  const lower = parseAccountData(validRoot({
    overlay: {
      entries: {},
      workPreferences: {},
      syncVersion: "2026-07-14T12:00:00.000Z",
    },
  }));
  assert.equal(newer.kind, "valid");
  assert.equal(lower.kind, "valid");
  assert.equal(lower.value.overlay.syncVersion < newer.value.overlay.syncVersion, true);
  assert.deepEqual(lower.value.overlay.entries, {});
});

test("empty account data keeps its scope and leaves the rest null", () => {
  assert.deepEqual(createEmptyAccountData(scope), {
    version: 1,
    scope,
    summary: null,
    overlay: null,
    capacityRecovery: null,
  });
  assert.throws(
    () => createEmptyAccountData({ accountId: "account-a", epoch: Number.NaN }),
    /invalid account scope/,
  );
});
