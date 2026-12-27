import assert from "node:assert/strict";
import test from "node:test";

import {
  FinishQualificationService,
  LibraryMutationService,
} from "../../.trace-build/extension-core/library-command.mjs";

const scope = Object.freeze({ accountId: "account-a", epoch: 4 });
const entryId = "00000000-0000-4000-8000-000000000123";
const finishOperationId = "00000000-0000-4000-8000-000000000001";

function accountData(entry, hidden = false) {
  return Object.freeze({
    version: 1,
    scope,
    overlay: Object.freeze({
      entries: Object.freeze({ "ffn:99200022": Object.freeze(entry) }),
      workPreferences: Object.freeze(hidden
        ? {
            "ffn:99200022": Object.freeze({
              browsePreference: Object.freeze({ hidden: true }),
            }),
          }
        : {}),
      syncVersion: "2026-07-20T09:00:00.000Z",
    }),
  });
}

const savedEntry = Object.freeze({
  status: "PLANNING",
  readerStatus: "PLANNING",
  canonicalReaderStatus: "SAVED",
  entryId,
  chapters: Object.freeze({ current: 0, total: 12 }),
  rating: 0,
});
const readingEntry = Object.freeze({
  ...savedEntry,
  status: "READING",
  readerStatus: "READING",
  canonicalReaderStatus: "READING",
  chapters: Object.freeze({ current: 4, total: 12 }),
  rating: 5,
});
const finishedEntry = Object.freeze({
  ...readingEntry,
  status: "COMPLETED",
  readerStatus: "COMPLETED",
  canonicalReaderStatus: "FINISHED",
  chapters: Object.freeze({ current: 12, total: 12 }),
  workStatus: "complete",
  workStatusProvenance: "source",
});
const patchCommand = Object.freeze({
  kind: "entry_patch",
  hostKind: "ffn",
  workKey: "ffn:99200022",
  entryId,
  patch: Object.freeze({
    status: "READING",
    progress: Object.freeze({ unit: "CHAPTER", value: 4, total: 12 }),
    rating: 5,
  }),
});

function harness(options = {}) {
  const state = {
    scope,
    projections: [...(options.projections ?? [
      { kind: "value", value: accountData(savedEntry) },
      { kind: "value", value: accountData(readingEntry) },
    ])],
    mutations: [...(options.mutations ?? [{ kind: "accepted" }])],
    signals: [...(options.signals ?? [{
      kind: "acknowledged",
      state: "open",
      eventId: "00000000-0000-4000-8000-000000000999",
      workKey: "ffn:99200022",
      entry: savedEntry,
      syncVersion: "2026-07-20T09:00:00.000Z",
    }])],
  };
  const calls = {
    mutate: 0,
    signal: 0,
    projection: 0,
    publication: 0,
    publicationReservations: 0,
    operationIds: 0,
    finishOperations: [],
    commands: [],
  };
  const ports = {
    session: {
      publicationScope() {
        return state.scope;
      },
      async executeAuthenticated(effect) {
        if (state.scope === null) return { kind: "unavailable" };
        const starting = state.scope;
        const result = await effect("private-token");
        if (
          state.scope === null ||
          state.scope.accountId !== starting.accountId ||
          state.scope.epoch !== starting.epoch
        ) {
          return { kind: "stale" };
        }
        return result.kind === "auth_rejected"
          ? { kind: "auth_rejected", recovery: options.recovery ?? "reconnect_required" }
          : { kind: "published", value: result.value };
      },
    },
    projection: {
      reserveFinishPublication() {
        calls.publicationReservations += 1;
        return calls.publicationReservations;
      },
      async refreshAndRead() {
        calls.projection += 1;
        return state.projections.shift() ?? { kind: "unavailable" };
      },
      async publishFinishAcknowledgement(
        actualScope,
        _command,
        acknowledgement,
        reservation,
      ) {
        calls.publication += 1;
        assert.deepEqual(actualScope, scope);
        assert.equal(reservation, calls.publicationReservations);
        if (options.onPublishFinish) return options.onPublishFinish(state, acknowledgement);
        return { kind: "published" };
      },
    },
    finishOperationIds: {
      create() {
        calls.operationIds += 1;
        return `00000000-0000-4000-8000-${String(calls.operationIds).padStart(12, "0")}`;
      },
    },
    api: {
      async mutate(credential, command) {
        assert.equal(credential, "private-token");
        assert.deepStrictEqual(command, options.command ?? patchCommand);
        calls.mutate += 1;
        calls.commands.push(command);
        if (options.onMutate) options.onMutate(state);
        const value = state.mutations.shift() ?? { kind: "uncertain" };
        return value.kind === "auth_rejected"
          ? value
          : { kind: "success", value };
      },
      async qualifyFinish(credential, operation) {
        assert.equal(credential, "private-token");
        calls.signal += 1;
        calls.finishOperations.push(operation);
        if (options.onSignal) options.onSignal(state);
        const rawValue = state.signals.shift() ?? { kind: "uncertain" };
        const value = rawValue.kind === "acknowledged"
          ? {
              ...rawValue,
              operationId: rawValue.operationId ??
                (operation.state === "resolved" ? operation.operationId : null),
            }
          : rawValue;
        return value.kind === "auth_rejected"
          ? value
          : { kind: "success", value };
      },
    },
  };
  return { state, calls, ports };
}

test("already-satisfied patch is confirmed without a write", async () => {
  const h = harness({
    projections: [{ kind: "value", value: accountData(readingEntry) }],
  });
  const result = await new LibraryMutationService(h.ports).execute(patchCommand);
  assert.equal(result.kind, "confirmed");
  assert.equal(result.source, "preflight");
  assert.equal(h.calls.mutate, 0);
});

test("Saved is sent for a story with no status yet", async () => {
  const command = { ...patchCommand, patch: { status: "SAVED" } };
  const h = harness({ projections: [
    { kind: "value", value: accountData({ ...savedEntry, statusMark: "unset" }) },
    { kind: "value", value: accountData(savedEntry) },
  ] });
  const sent = [];
  h.ports.api.mutate = async (_credential, mutation) => {
    sent.push(mutation.patch);
    return { kind: "success", value: { kind: "accepted" } };
  };
  const result = await new LibraryMutationService(h.ports).execute(command);
  assert.equal(result.kind, "confirmed");
  assert.equal(result.source, "mutation");
  assert.deepEqual(sent, [{ status: "SAVED" }]);

  const saved = harness({ projections: [{ kind: "value", value: accountData(savedEntry) }] });
  assert.equal((await new LibraryMutationService(saved.ports).execute(command)).source, "preflight");
  assert.equal(saved.calls.mutate, 0);
});

test("chapter 1's end is dropped once the story has moved on", async () => {
  const command = {
    ...patchCommand,
    onlyFromStart: true,
    patch: { status: "READING", progress: { unit: "CHAPTER", value: 1, total: 12 } },
  };
  const at = (status, chapters) => ({ ...savedEntry, status, readerStatus: status, canonicalReaderStatus: status, chapters });
  const library = (...entries) => entries.map((entry) => ({ kind: "value", value: accountData(entry) }));
  const start = ({ mutations = [{ kind: "accepted" }], ...options }) => {
    const h = harness(options);
    h.ports.api.mutate = async () => {
      h.calls.mutate += 1;
      const value = mutations.shift();
      return value.kind === "auth_rejected" ? value : { kind: "success", value };
    };
    return h;
  };
  const first = at("READING", { current: 1, total: 12 });
  for (const entry of [
    at("READING", { current: 5, total: 12 }), at("READING", { current: 1, total: 13 }),
    at("DROPPED", undefined), at("FINISHED", { current: 12, total: 12 }),
  ]) {
    const h = start({ projections: library(entry) });
    assert.deepEqual(await new LibraryMutationService(h.ports).execute(command), { kind: "failed", reason: "stale" });
    assert.equal(h.calls.mutate, 0);
  }
  for (const entry of [savedEntry, at("READING", { current: 0, total: 12 }), at("READING", undefined)]) {
    const h = start({ projections: library(entry, first) });
    assert.equal((await new LibraryMutationService(h.ports).execute(command)).kind, "confirmed");
    assert.equal(h.calls.mutate, 1);
  }
  const again = start({
    recovery: "connected", mutations: [{ kind: "auth_rejected" }],
    projections: library(savedEntry, at("READING", { current: 5, total: 12 })),
  });
  assert.equal((await new LibraryMutationService(again.ports).execute(command)).reason, "stale");
  assert.equal(again.calls.mutate, 1);
});

test("accepted patch waits for a fresh library read", async () => {
  const h = harness();
  const result = await new LibraryMutationService(h.ports).execute(patchCommand);
  assert.equal(result.kind, "confirmed");
  assert.equal(result.source, "mutation");
  assert.equal(result.entry, readingEntry);
  assert.equal(h.calls.mutate, 1);
  assert.equal(h.calls.projection, 2);
});

test("uncertain patch reconciles without repeating", async () => {
  const h = harness({ mutations: [{ kind: "uncertain" }] });
  const result = await new LibraryMutationService(h.ports).execute(patchCommand);
  assert.equal(result.kind, "confirmed");
  assert.equal(result.source, "reconciliation");
  assert.equal(h.calls.mutate, 1);
});

const yearAnswer = Object.freeze({
  ...patchCommand,
  patch: Object.freeze({ status: "FINISHED", readEarlier: Object.freeze({ year: 2025 }) }),
});

const droppedEntry = Object.freeze({
  ...readingEntry, status: "DROPPED", readerStatus: "DROPPED", canonicalReaderStatus: "DROPPED",
});
const reads = (...entries) => entries.map((entry) =>
  entry === null ? { kind: "unavailable" } : { kind: "value", value: accountData(entry) });

test("a year answer isn't confirmed when the story was already Finished", async () => {
  const h = harness({ command: yearAnswer, projections: reads(finishedEntry) });
  assert.deepEqual(await new LibraryMutationService(h.ports).execute(yearAnswer), {
    kind: "failed", reason: "already_finished",
  });
  assert.equal(h.calls.mutate, 0);
});

test("a year answer sent again repeats the first command and goes by Trace's reply", async () => {
  for (const [reply, expected] of [
    [{ kind: "accepted" }, "confirmed"],
    [{ kind: "rejected", reason: "already_set" }, "already_finished"],
    [{ kind: "uncertain" }, "unavailable"],
  ]) {
    const h = harness({
      command: yearAnswer,
      mutations: [{ kind: "uncertain" }, reply],
      projections: reads(readingEntry, null, finishedEntry, finishedEntry),
    });
    const service = new LibraryMutationService(h.ports);
    assert.deepEqual(await service.execute(yearAnswer), { kind: "failed", reason: "unavailable" });
    const again = await service.execute(yearAnswer);
    assert.equal(again.reason ?? again.kind, expected);
    assert.equal(h.calls.mutate, 2);
    assert.equal(h.calls.commands[1], h.calls.commands[0]);
  }
});

test("a year answer refused with 401 is sent again before it counts as saved", async () => {
  const h = harness({
    command: yearAnswer,
    recovery: "connected",
    mutations: [{ kind: "auth_rejected" }, { kind: "rejected", reason: "already_set" }],
    projections: reads(readingEntry, finishedEntry, finishedEntry),
  });
  assert.deepEqual(await new LibraryMutationService(h.ports).execute(yearAnswer), {
    kind: "failed", reason: "already_finished",
  });
  assert.equal(h.calls.mutate, 2);
});

test("a refused year answer goes by the status the story has", async () => {
  for (const [entry, reason] of [
    [finishedEntry, "already_finished"],
    [droppedEntry, "already_dropped"],
    [readingEntry, "confirmation_missing"],
    [null, "unavailable"],
  ]) {
    for (const status of ["FINISHED", "DROPPED"]) {
      const command = { ...yearAnswer, patch: { ...yearAnswer.patch, status } };
      const h = harness({
        command,
        mutations: [{ kind: "rejected", reason: "already_set" }],
        projections: reads(readingEntry, entry),
      });
      assert.deepEqual(await new LibraryMutationService(h.ports).execute(command), { kind: "failed", reason });
    }
  }
});

test("entry id must match the server's entry for the work", async () => {
  const wrong = Object.freeze({ ...patchCommand, entryId: "00000000-0000-4000-8000-000000000456" });
  const h = harness({
    projections: [{ kind: "value", value: accountData(savedEntry) }],
  });
  const result = await new LibraryMutationService(h.ports).execute(wrong);
  assert.deepEqual(result, { kind: "failed", reason: "invalid_request" });
  assert.equal(h.calls.mutate, 0);
});

test("work preference reconciles a hidden write", async () => {
  const command = Object.freeze({
    kind: "work_preference",
    hostKind: "ffn",
    workKey: "ffn:99200022",
    hidden: true,
  });
  const h = harness({
    projections: [
      { kind: "value", value: accountData(savedEntry) },
      { kind: "value", value: accountData(savedEntry, true) },
    ],
  });
  h.ports.api.mutate = async () => {
    h.calls.mutate += 1;
    return { kind: "success", value: { kind: "uncertain" } };
  };
  const result = await new LibraryMutationService(h.ports).execute(command);
  assert.equal(result.kind, "confirmed");
  assert.equal(result.source, "reconciliation");
  assert.equal(h.calls.mutate, 1);
});

test("account change mid-write fails the patch as stale", async () => {
  const h = harness({
    onMutate(state) {
      state.scope = { accountId: "account-b", epoch: 5 };
    },
  });
  assert.deepEqual(
    await new LibraryMutationService(h.ports).execute(patchCommand),
    { kind: "failed", reason: "stale" },
  );
});

test("finish uses the API entry without reading the library first", async () => {
  const h = harness({
    projections: [{ kind: "unavailable" }],
  });
  const command = Object.freeze({
    kind: "finish_qualification",
    hostKind: "ffn",
    workKey: "ffn:99200022",
    entryId,
    source: "ffn",
    chapter: 12,
    total: 12,
    state: "open",
  });
  const result = await new FinishQualificationService(h.ports).execute(command);
  assert.deepEqual(result, {
    kind: "acknowledged",
    state: "open",
    eventId: "00000000-0000-4000-8000-000000000999",
    operationId: null,
    workKey: "ffn:99200022",
    entry: savedEntry,
    syncVersion: "2026-07-20T09:00:00.000Z",
  });
  assert.equal(h.calls.signal, 1);
  assert.equal(h.calls.publication, 1);
  assert.equal(h.calls.projection, 0);
});

test("ignored finish qualification publishes its entry", async () => {
  const h = harness({
    signals: [{
      kind: "acknowledged",
      state: "ignored",
      eventId: null,
      workKey: "ffn:99200022",
      entry: finishedEntry,
    }],
  });
  const command = Object.freeze({
    kind: "finish_qualification",
    hostKind: "ffn",
    workKey: "ffn:99200022",
    entryId,
    source: "ffn",
    chapter: 12,
    total: 12,
    state: "resolved",
    workStatus: "wip",
    resolutionSource: "source",
  });

  assert.deepEqual(await new FinishQualificationService(h.ports).execute(command), {
    kind: "acknowledged",
    state: "ignored",
    eventId: null,
    operationId: finishOperationId,
    workKey: "ffn:99200022",
    entry: finishedEntry,
  });
  assert.equal(h.calls.signal, 1);
  assert.equal(h.calls.publication, 1);
  assert.equal(h.calls.projection, 0);
  assert.equal(h.calls.operationIds, 1);
});

test("ignored deletion receipt is published once", async () => {
  const h = harness({
    signals: [{
      kind: "acknowledged",
      state: "ignored",
      eventId: null,
      workKey: null,
      entry: null,
      syncVersion: null,
    }],
  });
  const command = Object.freeze({
    kind: "finish_qualification",
    hostKind: "ffn",
    workKey: "ffn:99200022",
    entryId,
    source: "ffn",
    chapter: 12,
    total: 12,
    state: "resolved",
    workStatus: "wip",
    resolutionSource: "source",
  });

  assert.deepEqual(await new FinishQualificationService(h.ports).execute(command), {
    kind: "acknowledged",
    state: "ignored",
    eventId: null,
    operationId: finishOperationId,
    workKey: null,
    entry: null,
    syncVersion: null,
  });
  assert.equal(h.calls.signal, 1);
  assert.equal(h.calls.publication, 1);
});

test("receipt replay after deletion is published once", async () => {
  const eventId = "00000000-0000-4000-8000-000000000999";
  const h = harness({
    signals: [{
      kind: "acknowledged",
      state: "resolved",
      eventId,
      workKey: null,
      entry: null,
      syncVersion: null,
    }],
  });
  const command = Object.freeze({
    kind: "finish_qualification",
    hostKind: "ffn",
    workKey: "ffn:99200022",
    entryId,
    source: "ffn",
    chapter: 12,
    total: 12,
    state: "resolved",
    workStatus: "wip",
    resolutionSource: "source",
  });

  assert.deepEqual(await new FinishQualificationService(h.ports).execute(command), {
    kind: "acknowledged",
    state: "resolved",
    eventId,
    operationId: finishOperationId,
    workKey: null,
    entry: null,
    syncVersion: null,
  });
  assert.equal(h.calls.signal, 1);
  assert.equal(h.calls.publication, 1);
});

test("disabled finish qualification is not retried", async () => {
  const h = harness({
    signals: [{
      kind: "rejected",
      reason: "finish_qualification_disabled",
    }],
  });
  const command = Object.freeze({
    kind: "finish_qualification",
    hostKind: "ffn",
    workKey: "ffn:99200022",
    entryId,
    source: "ffn",
    chapter: 12,
    total: 12,
    state: "resolved",
    workStatus: "wip",
    resolutionSource: "source",
  });

  assert.deepEqual(await new FinishQualificationService(h.ports).execute(command), {
    kind: "failed",
    reason: "finish_qualification_disabled",
  });
  assert.equal(h.calls.signal, 1);
  assert.equal(h.calls.publication, 0);
});

test("finish fails as stale on account change during the request", async () => {
  const h = harness({
    onSignal(state) {
      state.scope = { accountId: "account-b", epoch: 5 };
    },
  });
  const command = Object.freeze({
    kind: "finish_qualification",
    hostKind: "ffn",
    workKey: "ffn:99200022",
    entryId,
    source: "ffn",
    chapter: 12,
    total: 12,
    state: "open",
  });
  assert.deepEqual(
    await new FinishQualificationService(h.ports).execute(command),
    { kind: "failed", reason: "stale" },
  );
  assert.equal(h.calls.signal, 1);
  assert.equal(h.calls.publication, 0);
});

test("finish fails as stale on account change during publish", async () => {
  const h = harness({
    onPublishFinish(state) {
      state.scope = { accountId: "account-b", epoch: 5 };
      return { kind: "rejected_scope" };
    },
  });
  const command = Object.freeze({
    kind: "finish_qualification",
    hostKind: "ffn",
    workKey: "ffn:99200022",
    entryId,
    source: "ffn",
    chapter: 12,
    total: 12,
    state: "open",
  });

  assert.deepEqual(
    await new FinishQualificationService(h.ports).execute(command),
    { kind: "failed", reason: "stale" },
  );
  assert.equal(h.calls.publication, 1);
});

test("lost response retries the finish request once", async () => {
  const command = Object.freeze({
    kind: "finish_qualification",
    hostKind: "ffn",
    workKey: "ffn:99200022",
    entryId,
    source: "ffn",
    chapter: 12,
    total: 12,
    state: "resolved",
    workStatus: "complete",
    resolutionSource: "source",
  });
  const h = harness({
    projections: [{ kind: "unavailable" }],
    signals: [
      { kind: "uncertain" },
      {
        kind: "acknowledged",
        state: "resolved",
        eventId: "00000000-0000-4000-8000-000000000999",
        workKey: "ffn:99200022",
        entry: finishedEntry,
        syncVersion: "2026-07-20T09:00:01.000Z",
      },
    ],
  });

  assert.deepEqual(await new FinishQualificationService(h.ports).execute(command), {
    kind: "acknowledged",
    state: "resolved",
    eventId: "00000000-0000-4000-8000-000000000999",
    operationId: finishOperationId,
    workKey: "ffn:99200022",
    entry: finishedEntry,
    syncVersion: "2026-07-20T09:00:01.000Z",
  });
  assert.equal(h.calls.signal, 2);
  assert.equal(h.calls.publication, 1);
  assert.equal(h.calls.projection, 0);
  assert.equal(h.calls.operationIds, 1);
  assert.equal(h.calls.finishOperations[0], h.calls.finishOperations[1]);
  assert.equal(h.calls.finishOperations[0].operationId, finishOperationId);
});

test("a library read never stands in for a finish ack", async () => {
  const command = Object.freeze({
    kind: "finish_qualification",
    hostKind: "ffn",
    workKey: "ffn:99200022",
    entryId,
    source: "ffn",
    chapter: 12,
    total: 12,
    state: "resolved",
    workStatus: "complete",
    resolutionSource: "source",
  });
  const h = harness({
    projections: [{ kind: "value", value: accountData(finishedEntry) }],
    signals: [{ kind: "uncertain" }, { kind: "uncertain" }],
  });

  assert.deepEqual(
    await new FinishQualificationService(h.ports).execute(command),
    { kind: "failed", reason: "unavailable" },
  );
  assert.equal(h.calls.signal, 2);
  assert.equal(h.calls.projection, 0);
});

test("uncertain open observation is not retried", async () => {
  const command = Object.freeze({
    kind: "finish_qualification",
    hostKind: "ffn",
    workKey: "ffn:99200022",
    entryId,
    source: "ffn",
    chapter: 12,
    total: 12,
    state: "open",
  });
  const h = harness({
    signals: [{ kind: "uncertain" }],
  });

  assert.deepEqual(
    await new FinishQualificationService(h.ports).execute(command),
    { kind: "failed", reason: "unavailable" },
  );
  assert.equal(h.calls.signal, 1);
  assert.equal(h.calls.projection, 0);
});

test("incompatible finish acks are never published", async () => {
  const h = harness({
    signals: [{
      kind: "acknowledged",
      state: "resolved",
      eventId: null,
      workKey: "ffn:99200022",
      entry: finishedEntry,
    }],
  });
  const command = Object.freeze({
    kind: "finish_qualification",
    hostKind: "ffn",
    workKey: "ffn:99200022",
    entryId,
    source: "ffn",
    chapter: 12,
    total: 12,
    state: "open",
  });

  assert.deepEqual(
    await new FinishQualificationService(h.ports).execute(command),
    { kind: "failed", reason: "invalid_response" },
  );
  assert.equal(h.calls.publication, 0);
});

test("finish ack waits for account-scoped publish", async () => {
  const command = Object.freeze({
    kind: "finish_qualification",
    hostKind: "ffn",
    workKey: "ffn:99200022",
    entryId,
    source: "ffn",
    chapter: 12,
    total: 12,
    state: "resolved",
    workStatus: "complete",
    resolutionSource: "source",
  });
  const h = harness({
    signals: [{
      kind: "acknowledged",
      state: "resolved",
      eventId: null,
      workKey: "ffn:99200022",
      entry: finishedEntry,
    }],
  });
  h.ports.projection.publishFinishAcknowledgement = () => new Promise(() => {});

  const result = await Promise.race([
    new FinishQualificationService(h.ports).execute(command),
    new Promise((resolve) => setTimeout(() => resolve("timed_out"), 25)),
  ]);

  assert.equal(result, "timed_out");
});

test("failed publish never passes as a successful ack", async () => {
  const command = Object.freeze({
    kind: "finish_qualification",
    hostKind: "ffn",
    workKey: "ffn:99200022",
    entryId,
    source: "ffn",
    chapter: 12,
    total: 12,
    state: "resolved",
    workStatus: "complete",
    resolutionSource: "source",
  });
  const h = harness({
    signals: [{
      kind: "acknowledged",
      state: "resolved",
      eventId: null,
      workKey: "ffn:99200022",
      entry: finishedEntry,
    }],
  });
  h.ports.projection.publishFinishAcknowledgement = () => {
    throw new Error("projection unavailable");
  };

  assert.deepEqual(await new FinishQualificationService(h.ports).execute(command), {
    kind: "failed",
    reason: "unavailable",
  });
});
