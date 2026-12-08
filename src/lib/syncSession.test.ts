import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyLoggedAction,
  createOutbox,
  dropPending,
  enqueue,
  findEntrySeq,
  nextAttempt,
  noteAccepted,
  notePoll,
  SEEN_KEEP,
} from "./syncSession.ts";

test("a snapshot does not drop an action the server has not accepted", () => {
  let box = enqueue(createOutbox<string>(), 1, "assign-unit");
  box = notePoll(box, "hq-1", { seq: 40, snapshot: true, actions: [] });
  assert.deepEqual(box.pending.map((p) => p.action), ["assign-unit"]);
});

test("a snapshot drops an action once the saved state includes its seq", () => {
  let box = enqueue(createOutbox<string>(), 1, "assign-unit");
  box = noteAccepted(box, 1, 12, 4);
  assert.equal(box.pending.length, 1);
  box = notePoll(box, "hq-1", { seq: 12, snapshot: true });
  assert.equal(box.pending.length, 0);
});

test("an incremental poll drops only this client's echoed action", () => {
  let box = enqueue(createOutbox<string>(), 1, "assign-unit");
  box = enqueue(box, 2, "still-local");
  box = notePoll(box, "hq-1", {
    seq: 9,
    snapshot: false,
    actions: [
      { client: "other", cid: 1 },
      { client: "hq-1", cid: 1 },
    ],
  });
  assert.deepEqual(box.pending.map((p) => p.cid), [2]);
});

test("a rejected or abandoned post removes the overlay", () => {
  const box = dropPending(enqueue(createOutbox<string>(), 4, "assign-unit"), 4);
  assert.equal(box.pending.length, 0);
});

test("noteAccepted before the poll has caught up keeps the overlay", () => {
  const box = noteAccepted(enqueue(createOutbox<string>(), 3, "assign-unit"), 3, 8, 7);
  assert.equal(box.pending.length, 1);
  const caughtUp = noteAccepted(enqueue(createOutbox<string>(), 3, "assign-unit"), 3, 8, 8);
  assert.equal(caughtUp.pending.length, 0);
});

test("retries continue while offline and stop after the limit when the server is up", () => {
  assert.equal(nextAttempt(false, 20), "again");
  assert.equal(nextAttempt(true, 0), "again");
  assert.equal(nextAttempt(true, 7), "drop");
});

test("findEntrySeq returns the first log row for a retried client action", () => {
  const log = [
    { seq: 4, client: "hq-1", cid: 2 },
    { seq: 5, client: "hq-1", cid: 2 },
    { seq: 6, client: "unit", cid: 2 },
  ];
  assert.equal(findEntrySeq(log, "hq-1", 2), 4);
  assert.equal(findEntrySeq(log, "hq-1", 9), null);
});

test("a repeated client action number is applied once", () => {
  const calls: string[] = [];
  const reduce = (state: { syncSeen?: string[]; n: number }, action: string) => {
    calls.push(action);
    return { ...state, n: state.n + 1 };
  };
  const entry = { client: "hq-1", cid: 2, action: "assign-unit" };
  const once = applyLoggedAction({ n: 0 }, entry, reduce);
  const twice = applyLoggedAction(once, entry, reduce);
  assert.deepEqual(calls, ["assign-unit"]);
  assert.equal(twice.n, 1);
  assert.ok(twice.syncSeen?.includes("hq-1:2"));
});

test("seen keys stay capped", () => {
  let state: { syncSeen?: string[]; n: number } = { n: 0 };
  for (let cid = 1; cid <= SEEN_KEEP + 10; cid++) {
    state = applyLoggedAction(state, { client: "hq-1", cid, action: "x" }, (s) => s);
  }
  assert.equal(state.syncSeen?.length, SEEN_KEEP);
  assert.equal(state.syncSeen?.[0], `hq-1:${11}`);
  const replay = applyLoggedAction(state, { client: "hq-1", cid: 1, action: "x" }, (s) => ({ ...s, n: s.n + 1 }));
  assert.equal(replay.n, 1);
});
