import assert from "node:assert/strict";
import { reduce, seedState } from "./reducer";
import type { TranscriptSegment } from "./types";

const incidentId = "desk-call-1";
const at = 1_700_000_000_000;

const line = (
  text: string,
  extra: Partial<TranscriptSegment> = {},
): TranscriptSegment => ({
  id: extra.id ?? "desk-call-1-0",
  t: extra.t ?? 0,
  speaker: extra.speaker ?? "caller",
  text,
  ...(extra.original ? { original: extra.original, language: extra.language } : {}),
});

const transcriptOf = (s: ReturnType<typeof seedState>) =>
  s.incidents.find((i) => i.id === incidentId)!.transcript;

let s = seedState();
s = reduce(s, {
  type: "START_LIVE_CALL",
  at,
  incidentId,
  number: "INC-00001",
  deskCallId: "call-1",
  callerLanguage: null,
});
assert.equal(transcriptOf(s).length, 0, "live desk call starts with an empty transcript");

s = reduce(s, {
  type: "SET_DESK_TRANSCRIPT",
  at: at + 1,
  incidentId,
  transcript: [line("hello")],
});
s = reduce(s, {
  type: "SET_DESK_TRANSCRIPT",
  at: at + 2,
  incidentId,
  transcript: [line("hello there")],
});
assert.equal(transcriptOf(s)[0].text, "hello there");

s = reduce(s, {
  type: "SET_DESK_TRANSCRIPT",
  at: at + 3,
  incidentId,
  transcript: [line("hello")],
});
assert.equal(transcriptOf(s)[0].text, "hello there", "shorter stale last line must not drop words");

s = reduce(s, {
  type: "SET_DESK_TRANSCRIPT",
  at: at + 4,
  incidentId,
  transcript: [
    line("hello there"),
    line("where are you", { id: "desk-call-1-1", t: 2, speaker: "dispatcher" }),
  ],
});
assert.equal(transcriptOf(s).length, 2);

s = reduce(s, {
  type: "SET_DESK_TRANSCRIPT",
  at: at + 5,
  incidentId,
  transcript: [line("hello there")],
});
assert.equal(transcriptOf(s).length, 2, "one-line stale snapshot must keep both lines");
assert.equal(transcriptOf(s)[1].text, "where are you");

s = reduce(s, {
  type: "SET_DESK_TRANSCRIPT",
  at: at + 6,
  incidentId,
  transcript: [
    line("hello there"),
    line("where are you now", { id: "desk-call-1-1", t: 2, speaker: "dispatcher" }),
  ],
});
assert.equal(transcriptOf(s)[1].text, "where are you now", "longer continuation must update");

s = reduce(s, {
  type: "SET_DESK_TRANSCRIPT",
  at: at + 7,
  incidentId,
  transcript: [
    line("hello there", { original: "hola amigo", language: "es" }),
    line("where are you now", { id: "desk-call-1-1", t: 2, speaker: "dispatcher" }),
  ],
});
assert.equal(transcriptOf(s)[0].original, "hola amigo");
assert.equal(transcriptOf(s)[0].language, "es");

s = reduce(s, {
  type: "SET_DESK_TRANSCRIPT",
  at: at + 8,
  incidentId,
  transcript: [
    line("hello there"),
    line("where are you now", { id: "desk-call-1-1", t: 2, speaker: "dispatcher" }),
  ],
});
assert.equal(transcriptOf(s)[0].original, "hola amigo", "snapshot without original must keep the original");
assert.equal(transcriptOf(s)[0].language, "es");

s = reduce(s, {
  type: "SET_DESK_TRANSCRIPT",
  at: at + 9,
  incidentId,
  transcript: [
    line("hello their", { original: "hola amigo", language: "es" }),
    line("where are you now", { id: "desk-call-1-1", t: 2, speaker: "dispatcher" }),
  ],
});
assert.equal(transcriptOf(s)[0].text, "hello their", "in-place correction that is not a lost suffix must apply");

console.log("reducer.desk-transcript.test.ts: all assertions passed");
