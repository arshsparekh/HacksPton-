"use client";
// Client side of the demo store. Every change is an action. Actions are applied locally at once
// (optimistic) and posted to /api/sync, which puts every laptop's actions in one order. Each client
// polls that log and rebuilds its state as: server-confirmed state + its own not-yet-confirmed actions.
// Works across laptops on the same network (open http://<host-ip>:3000 on the second one).
import { useSyncExternalStore } from "react";
import { emptyFields } from "./fields";
import { reduce, seedState, type Action } from "./reducer";
import {
  applyLoggedAction,
  createOutbox,
  dropPending,
  enqueue,
  nextAttempt,
  noteAccepted,
  notePoll,
  retryDelayMs,
  type Outbox,
} from "./syncSession";
import type { AppState } from "./types";

export { reduce, seedState, type Action } from "./reducer";

export interface SyncResponse {
  seq: number;
  snapshot?: AppState;
  actions?: { seq: number; client: string; cid: number; action: Action }[];
  /** Unit id -> last time a patrol terminal signed in as that unit polled (server clock, ms). */
  terminals: Record<string, number>;
  /** The HQ screen allowed to animate officers; every other screen only displays. */
  leader?: string | null;
  /** This device asked for a patrol officer that another device already holds. */
  unitTaken?: boolean;
  now: number;
}

const POLL_MS = 250;
const SERVER_SNAPSHOT = seedState();
const clientId = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : String(Math.random());

let confirmed: AppState = SERVER_SNAPSHOT;
let confirmedSeq = -1;
let box: Outbox<Action> = createOutbox();
let nextCid = 1;
let state: AppState = SERVER_SNAPSHOT;
let started = false;
let terminalUnit: string | null = null;
let hqScreen = false;
let isLeader = false;
let unitTaken = false;
let terminals: Record<string, number> = {};
let serverSkew = 0; // server clock - local clock
let online = false;
const listeners = new Set<() => void>();

function rebuild() {
  const next = box.pending.reduce((s, p) => reduce(s, p.action), confirmed);
  if (next !== state) state = next;
  listeners.forEach((l) => l());
}

async function poll() {
  try {
    const q = new URLSearchParams({ since: String(confirmedSeq), client: clientId });
    if (terminalUnit) q.set("unit", terminalUnit);
    if (hqScreen) q.set("hq", "1");
    const res = await fetch(`/api/sync?${q}`, { cache: "no-store" });
    if (!res.ok) throw new Error(`sync ${res.status}`);
    const j = (await res.json()) as SyncResponse;
    if (j.snapshot) {
      confirmed = {
        ...j.snapshot,
        backups: j.snapshot.backups ?? [],
        messages: j.snapshot.messages ?? [],
        cleryLog: j.snapshot.cleryLog ?? [],
        officerUpdates: j.snapshot.officerUpdates ?? [],
        syncSeen: j.snapshot.syncSeen ?? [],
        incidents: j.snapshot.incidents.map((i) => ({
          ...i,
          fields: { ...emptyFields(), ...i.fields },
          clerySignOff: i.clerySignOff ?? null,
          mentionedPlaces: i.mentionedPlaces ?? [],
        })),
      };
    }
    for (const a of j.actions ?? []) {
      confirmed = applyLoggedAction(confirmed, a, reduce);
    }
    // Drop only actions this poll proved the server has. A POST that failed stays in the overlay
    // so HQ cannot show a unit as sent while every other screen still has the old state.
    box = notePoll(box, clientId, { seq: j.seq, snapshot: !!j.snapshot, actions: j.actions });
    confirmedSeq = j.seq;
    serverSkew = j.now - Date.now();
    if (JSON.stringify(j.terminals) !== JSON.stringify(terminals)) terminals = j.terminals;
    isLeader = hqScreen && j.leader === clientId;
    unitTaken = !!terminalUnit && !!j.unitTaken;
    online = true;
    rebuild();
  } catch {
    if (online) { online = false; listeners.forEach((l) => l()); }
  }
  setTimeout(poll, POLL_MS);
}

function ensureStarted() {
  if (started || typeof window === "undefined") return;
  started = true;
  void poll();
}

export function act(action: Action) {
  ensureStarted();
  const cid = nextCid++;
  box = enqueue(box, cid, action);
  rebuild();
  void sendAction(cid, action, 0);
}

/** POST one action. The same cid is reused on retry so the server can ignore a duplicate delivery. */
async function sendAction(cid: number, action: Action, attempt: number) {
  let status: number | null = null;
  let seq: number | null = null;
  try {
    const res = await fetch("/api/sync", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client: clientId, cid, action }),
    });
    status = res.status;
    if (res.ok) {
      const body = (await res.json()) as { seq?: unknown };
      const n = typeof body.seq === "number" ? body.seq : Number(body.seq);
      seq = Number.isFinite(n) && n >= 1 ? n : null;
      if (seq == null) status = null;
    }
  } catch {
    status = null;
  }
  if (!box.pending.some((p) => p.cid === cid)) return;
  if (status === 400) {
    box = dropPending(box, cid);
    rebuild();
    return;
  }
  if (status != null && status >= 200 && status < 300 && seq != null) {
    box = noteAccepted(box, cid, seq, confirmedSeq);
    rebuild();
    return;
  }
  // Do not copy the action into confirmed. That used to make this screen keep a dispatch the
  // server never stored, so the officer terminal never received it and a later snapshot erased it.
  if (nextAttempt(online, attempt) === "drop") {
    box = dropPending(box, cid);
    rebuild();
    return;
  }
  setTimeout(() => { void sendAction(cid, action, attempt + 1); }, retryDelayMs(attempt));
}

/** Call from a patrol terminal page so dispatch knows that unit is signed in (and notices if it drops). */
export function signInTerminal(unitId: string | null) {
  terminalUnit = unitId;
  unitTaken = false;
}

/** Call from an HQ console page: HQ screens share one view, and only the leader animates officers. */
export function registerHq(on: boolean) {
  hqScreen = on;
  if (!on) isLeader = false;
}

/** True on exactly one open HQ screen (the one open longest): it alone moves officers on the map. */
export function useIsLeader(): boolean {
  return useSyncExternalStore(subscribe, () => isLeader, () => false);
}

/** True when this patrol device's officer is already signed in on another device. */
export function useUnitTaken(): boolean {
  return useSyncExternalStore(subscribe, () => unitTaken, () => false);
}

/** This browser tab's id (also how the server tells devices apart). */
export const myClientId = () => clientId;

function subscribe(l: () => void) {
  ensureStarted();
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useAppState(): AppState {
  return useSyncExternalStore(subscribe, () => state, () => SERVER_SNAPSHOT);
}

const NO_TERMINALS: Record<string, number> = {};
/** Last poll time (local clock) of each signed-in patrol terminal. */
export function useTerminals(): Record<string, number> {
  return useSyncExternalStore(subscribe, () => terminals, () => NO_TERMINALS);
}
export const serverToLocal = (t: number) => t - serverSkew;

export function useOnline(): boolean {
  return useSyncExternalStore(subscribe, () => online, () => false);
}

/** Current time for action timestamps (call only from event handlers). */
export const stamp = () => Date.now();

export const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
