// Bookkeeping for /api/sync so a failed POST cannot become a dispatch only this screen believes.
//
// Every action stays in `pending` (and is drawn on top of server state) until the server has it.
// A dropped response is retried with the same client action number. The log and the applier both
// ignore a second copy of that number, so the retry cannot assign the unit twice or open two cases.

export interface Tracked<A> {
  cid: number;
  action: A;
}

export interface Outbox<A> {
  pending: Tracked<A>[];
  /** cid -> log seq, once POST has returned 200. */
  accepted: Map<number, number>;
}

export interface PollNote {
  seq: number;
  snapshot: boolean;
  actions?: { client: string; cid: number }[];
}

/** How many times to POST one action while the server is reachable before giving up and reverting. */
export const RETRY_LIMIT = 8;

/** Recent (client, cid) keys kept on the shared state so a replayed duplicate is a no-op. */
export const SEEN_KEEP = 500;

export function createOutbox<A>(): Outbox<A> {
  return { pending: [], accepted: new Map() };
}

export function enqueue<A>(box: Outbox<A>, cid: number, action: A): Outbox<A> {
  return { pending: [...box.pending, { cid, action }], accepted: box.accepted };
}

/** Drop an action the server refused, or that we stopped retrying. The overlay goes away. */
export function dropPending<A>(box: Outbox<A>, cid: number): Outbox<A> {
  if (!box.pending.some((p) => p.cid === cid) && !box.accepted.has(cid)) return box;
  const accepted = new Map(box.accepted);
  accepted.delete(cid);
  return { pending: box.pending.filter((p) => p.cid !== cid), accepted };
}

/** POST returned 200. Keep the overlay until server state at `confirmedSeq` includes this seq. */
export function noteAccepted<A>(box: Outbox<A>, cid: number, seq: number, confirmedSeq: number): Outbox<A> {
  if (!box.pending.some((p) => p.cid === cid)) return box;
  const accepted = new Map(box.accepted);
  accepted.set(cid, seq);
  return settle(box.pending, accepted, confirmedSeq);
}

/**
 * Fold a poll into the outbox.
 * A snapshot already contains every accepted action with seq <= poll.seq, so those leave `pending`.
 * Actions the server has not accepted stay pending and keep showing on this screen.
 * An incremental poll drops only the cids echoed in this page (this client wrote them).
 */
export function notePoll<A>(box: Outbox<A>, clientId: string, poll: PollNote): Outbox<A> {
  if (poll.snapshot) return settle(box.pending, box.accepted, poll.seq);
  const echoed = new Set<number>();
  for (const a of poll.actions ?? []) {
    if (a.client === clientId) echoed.add(a.cid);
  }
  if (echoed.size === 0) return box;
  const accepted = new Map(box.accepted);
  for (const cid of echoed) accepted.delete(cid);
  return { pending: box.pending.filter((p) => !echoed.has(p.cid)), accepted };
}

/** While polls are failing, keep retrying so a solo screen does not lose the click. Give up only once the server is up and still refusing. */
export function nextAttempt(online: boolean, attempt: number): "again" | "drop" {
  if (online && attempt + 1 >= RETRY_LIMIT) return "drop";
  return "again";
}

export function retryDelayMs(attempt: number): number {
  return Math.min(5000, 250 * 2 ** attempt);
}

export function findEntrySeq(
  log: { seq: number; client: string; cid: number }[],
  client: string,
  cid: number,
): number | null {
  for (const e of log) {
    if (e.client === client && e.cid === cid) return e.seq;
  }
  return null;
}

/**
 * Apply one logged action. A repeated (client, cid) — a retry whose first POST actually landed —
 * is skipped, and the key is stored on the state so a later snapshot replay skips it too.
 */
export function applyLoggedAction<S extends { syncSeen?: string[] }, A>(
  state: S,
  entry: { client: string; cid: number; action: A },
  reduceFn: (state: S, action: A) => S,
): S {
  const key = `${entry.client}:${entry.cid}`;
  const seen = state.syncSeen ?? [];
  if (seen.includes(key)) return state;
  const next = reduceFn(state, entry.action);
  const syncSeen = seen.length >= SEEN_KEEP ? [...seen.slice(seen.length - SEEN_KEEP + 1), key] : [...seen, key];
  return { ...next, syncSeen };
}

function settle<A>(pending: Tracked<A>[], accepted: Map<number, number>, coveredThrough: number): Outbox<A> {
  const nextAccepted = new Map(accepted);
  const nextPending = pending.filter((p) => {
    const seq = nextAccepted.get(p.cid);
    if (seq != null && seq <= coveredThrough) {
      nextAccepted.delete(p.cid);
      return false;
    }
    return true;
  });
  return { pending: nextPending, accepted: nextAccepted };
}
