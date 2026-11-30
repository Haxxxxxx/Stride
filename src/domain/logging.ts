/**
 * The workout logger, as a pure reducer.
 *
 * The old logger was ~2000 lines of component with the rules tangled into React
 * effects. That is how it ended up losing logged sets on resume: an effect that
 * reset the set inputs when the exercise index changed also cleared the sets that
 * had just been restored from the saved snapshot.
 *
 * The rules live here instead, as `(state, action) => state`, with three
 * invariants that make that class of bug impossible rather than fixed:
 *
 *   1. **`sets` is append-only.** No action except an explicit `undoLastSet`
 *      removes an entry, and *no cursor movement ever touches it*. Navigating,
 *      skipping, resuming and rehydrating cannot lose work.
 *   2. **State is fully serializable.** Every field is a primitive, array or plain
 *      object, so the whole thing round-trips through JSON. Persist after every
 *      action and a hard kill costs nothing.
 *   3. **Time is measured from timestamps, never counted in ticks.** A backgrounded
 *      tab stops firing intervals; it does not stop time passing.
 *
 * Reps and seconds never share a field. The old model detected a timed set with
 * `/s\b/` against free text and then stored seconds in `repsCompleted`, which
 * corrupted every volume number computed from it.
 */

import type { Block, BlockItem, LoadMode, LoggedSet, SessionStatus } from "./model";

// ─────────────────────────────────────────────────────────────────────────────
// State
// ─────────────────────────────────────────────────────────────────────────────

export interface ItemRef {
  blockIndex: number;
  itemIndex: number;
}

export interface LoggedEntry extends ItemRef {
  /** Index of this set within its item, 0-based. */
  setIndex: number;
  reps?: number;
  /** Seconds actually worked. Never holds reps, and reps never holds seconds. */
  timeSec?: number;
  /** Weight of a single bell, in kg. */
  loadKg?: number;
  loadMode?: LoadMode;
  rpe?: number;
  formQuality?: number;
  pain?: "none" | "mild" | "severe";
  /** Client epoch ms. The server timestamp is applied on write. */
  loggedAt: number;
}

export type LoggerStatus = "idle" | "active" | "resting" | "paused" | "finished";

export interface LoggerState {
  readonly sessionId: string;
  readonly blocks: Block[];
  status: LoggerStatus;

  /** Where the member is. Moving this never changes `sets`. */
  cursor: ItemRef & { setIndex: number };

  /** Append-only record of work done. The source of truth. */
  sets: LoggedEntry[];

  /** Deferred to the end of the session; they come back around. */
  deferred: ItemRef[];
  /** Taken out of this session entirely. */
  removed: ItemRef[];
  /** Stopped on a severe-pain report. Safety, not preference. */
  stoppedForPain: ItemRef[];

  /** Timestamp-based clock. */
  startedAt: number | null;
  endedAt: number | null;
  accumulatedMs: number;
  lastResumedAt: number | null;

  /** Rest countdown target, epoch ms. */
  restUntil: number | null;

  reflection?: string;
  /** Bumped on every applied action, so a persistence layer can order writes. */
  revision: number;
}

export const LOGGER_STATE_VERSION = 1;

export interface PersistedLoggerState {
  version: number;
  state: LoggerState;
}

// ─────────────────────────────────────────────────────────────────────────────
// Actions
// ─────────────────────────────────────────────────────────────────────────────

export type LoggerAction =
  | { type: "start"; at: number }
  | { type: "pause"; at: number }
  | { type: "resume"; at: number }
  | { type: "logSet"; at: number; payload: Omit<LoggedEntry, keyof ItemRef | "setIndex" | "loggedAt"> }
  | { type: "undoLastSet" }
  | { type: "goTo"; target: ItemRef }
  | { type: "nextItem" }
  | { type: "previousItem" }
  | { type: "deferItem"; target?: ItemRef }
  | { type: "removeItem"; target?: ItemRef }
  | { type: "reportPain"; severity: "none" | "mild" | "severe"; target?: ItemRef }
  | { type: "startRest"; at: number; seconds: number }
  | { type: "endRest" }
  | { type: "reflect"; text: string }
  | { type: "finish"; at: number };

// ─────────────────────────────────────────────────────────────────────────────
// Construction and rehydration
// ─────────────────────────────────────────────────────────────────────────────

export function initLogger(sessionId: string, blocks: Block[]): LoggerState {
  return {
    sessionId,
    blocks: structuredClone(blocks),
    status: "idle",
    cursor: { blockIndex: 0, itemIndex: 0, setIndex: 0 },
    sets: [],
    deferred: [],
    removed: [],
    stoppedForPain: [],
    startedAt: null,
    endedAt: null,
    accumulatedMs: 0,
    lastResumedAt: null,
    restUntil: null,
    revision: 0,
  };
}

/**
 * Restore a session from its persisted snapshot.
 *
 * Returns `null` when the snapshot is for a different session or an older schema,
 * so the caller starts fresh rather than resuming into a mismatched prescription.
 * A resumed session comes back **paused**: the member decides when the clock
 * restarts, and time spent with the app closed is not counted as training.
 */
export function rehydrate(
  persisted: unknown,
  expect: { sessionId: string },
): LoggerState | null {
  if (!persisted || typeof persisted !== "object") return null;
  const p = persisted as Partial<PersistedLoggerState>;
  if (p.version !== LOGGER_STATE_VERSION) return null;

  const s = p.state;
  if (!s || typeof s !== "object") return null;
  if (s.sessionId !== expect.sessionId) return null;
  if (!Array.isArray(s.sets) || !Array.isArray(s.blocks)) return null;

  return {
    ...s,
    // Never resume into a running clock: the gap since the last write is not work.
    status: s.status === "finished" ? "finished" : "paused",
    lastResumedAt: null,
    restUntil: null,
  };
}

export function toPersisted(state: LoggerState): PersistedLoggerState {
  return { version: LOGGER_STATE_VERSION, state };
}

// ─────────────────────────────────────────────────────────────────────────────
// Reducer
// ─────────────────────────────────────────────────────────────────────────────

const sameRef = (a: ItemRef, b: ItemRef) =>
  a.blockIndex === b.blockIndex && a.itemIndex === b.itemIndex;

const hasRef = (list: ItemRef[], ref: ItemRef) => list.some((r) => sameRef(r, ref));

/** Every (block, item) pair in prescription order. */
export function itemSequence(blocks: Block[]): ItemRef[] {
  const out: ItemRef[] = [];
  blocks.forEach((block, blockIndex) =>
    block.items.forEach((_, itemIndex) => out.push({ blockIndex, itemIndex })),
  );
  return out;
}

/**
 * The order the member actually works through: prescription order, with deferred
 * items pushed to the end and removed items dropped.
 */
export function workingOrder(state: LoggerState): ItemRef[] {
  const all = itemSequence(state.blocks).filter(
    (r) => !hasRef(state.removed, r) && !hasRef(state.stoppedForPain, r),
  );
  const main = all.filter((r) => !hasRef(state.deferred, r));
  const tail = all.filter((r) => hasRef(state.deferred, r));
  return [...main, ...tail];
}

export function getItem(state: LoggerState, ref: ItemRef): BlockItem | null {
  return state.blocks[ref.blockIndex]?.items[ref.itemIndex] ?? null;
}

function clampCursor(state: LoggerState, ref: ItemRef): ItemRef & { setIndex: number } {
  const setsDone = state.sets.filter((s) => sameRef(s, ref)).length;
  return { ...ref, setIndex: setsDone };
}

function advance(state: LoggerState, delta: 1 | -1): LoggerState {
  const order = workingOrder(state);
  if (order.length === 0) return state;
  const at = order.findIndex((r) => sameRef(r, state.cursor));
  const next = order[Math.min(Math.max((at === -1 ? 0 : at) + delta, 0), order.length - 1)];
  if (!next) return state;
  // Cursor movement deliberately touches nothing but the cursor.
  return { ...state, cursor: clampCursor(state, next), restUntil: null };
}

export function loggerReducer(state: LoggerState, action: LoggerAction): LoggerState {
  const bump = (next: LoggerState): LoggerState => ({ ...next, revision: state.revision + 1 });

  switch (action.type) {
    case "start": {
      if (state.status !== "idle") return state;
      return bump({
        ...state,
        status: "active",
        startedAt: action.at,
        lastResumedAt: action.at,
      });
    }

    case "pause": {
      if (state.status !== "active" && state.status !== "resting") return state;
      const ran = state.lastResumedAt ? Math.max(0, action.at - state.lastResumedAt) : 0;
      return bump({
        ...state,
        status: "paused",
        accumulatedMs: state.accumulatedMs + ran,
        lastResumedAt: null,
        restUntil: null,
      });
    }

    case "resume": {
      if (state.status !== "paused") return state;
      return bump({ ...state, status: "active", lastResumedAt: action.at });
    }

    case "logSet": {
      if (state.status === "finished") return state;
      const ref: ItemRef = { blockIndex: state.cursor.blockIndex, itemIndex: state.cursor.itemIndex };
      if (!getItem(state, ref)) return state;

      const setIndex = state.sets.filter((s) => sameRef(s, ref)).length;
      const entry: LoggedEntry = {
        ...ref,
        setIndex,
        ...action.payload,
        loggedAt: action.at,
      };

      // A severe-pain report stops the movement immediately — the set is still
      // recorded, because it happened, but nothing more is prescribed for it.
      const severe = action.payload.pain === "severe";

      return bump({
        ...state,
        sets: [...state.sets, entry],
        cursor: { ...state.cursor, setIndex: setIndex + 1 },
        stoppedForPain: severe ? [...state.stoppedForPain, ref] : state.stoppedForPain,
      });
    }

    case "undoLastSet": {
      if (state.sets.length === 0) return state;
      const sets = state.sets.slice(0, -1);
      const ref: ItemRef = { blockIndex: state.cursor.blockIndex, itemIndex: state.cursor.itemIndex };
      const setIndex = sets.filter((s) => sameRef(s, ref)).length;
      return bump({ ...state, sets, cursor: { ...state.cursor, setIndex } });
    }

    case "goTo": {
      if (!getItem(state, action.target)) return state;
      return bump({ ...state, cursor: clampCursor(state, action.target), restUntil: null });
    }

    case "nextItem":
      return bump(advance(state, 1));

    case "previousItem":
      return bump(advance(state, -1));

    case "deferItem": {
      const ref = action.target ?? {
        blockIndex: state.cursor.blockIndex,
        itemIndex: state.cursor.itemIndex,
      };
      if (!getItem(state, ref) || hasRef(state.deferred, ref)) return state;
      const deferred = [...state.deferred, ref];
      const next = { ...state, deferred };
      // Step to whatever now occupies this position, without losing any sets.
      const order = workingOrder(next);
      const stillHere = order.find((r) => !sameRef(r, ref)) ?? ref;
      return bump({ ...next, cursor: clampCursor(next, stillHere), restUntil: null });
    }

    case "removeItem": {
      const ref = action.target ?? {
        blockIndex: state.cursor.blockIndex,
        itemIndex: state.cursor.itemIndex,
      };
      if (!getItem(state, ref) || hasRef(state.removed, ref)) return state;
      const removed = [...state.removed, ref];
      const deferred = state.deferred.filter((r) => !sameRef(r, ref));
      const next = { ...state, removed, deferred };
      const order = workingOrder(next);
      const target = order[0] ? (order.find((r) => !sameRef(r, ref)) ?? order[0]) : ref;
      return bump({ ...next, cursor: clampCursor(next, target), restUntil: null });
    }

    case "reportPain": {
      if (action.severity !== "severe") return state;
      const ref = action.target ?? {
        blockIndex: state.cursor.blockIndex,
        itemIndex: state.cursor.itemIndex,
      };
      if (!getItem(state, ref) || hasRef(state.stoppedForPain, ref)) return state;
      const next = { ...state, stoppedForPain: [...state.stoppedForPain, ref] };
      const order = workingOrder(next);
      const target = order[0] ?? ref;
      return bump({ ...next, cursor: clampCursor(next, target), restUntil: null });
    }

    case "startRest": {
      if (state.status !== "active") return state;
      return bump({ ...state, status: "resting", restUntil: action.at + action.seconds * 1000 });
    }

    case "endRest": {
      if (state.status !== "resting") return state;
      return bump({ ...state, status: "active", restUntil: null });
    }

    case "reflect":
      return bump({ ...state, reflection: action.text });

    case "finish": {
      if (state.status === "finished") return state;
      const ran = state.lastResumedAt ? Math.max(0, action.at - state.lastResumedAt) : 0;
      return bump({
        ...state,
        status: "finished",
        endedAt: action.at,
        accumulatedMs: state.accumulatedMs + ran,
        lastResumedAt: null,
        restUntil: null,
      });
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Selectors — derived, never stored
// ─────────────────────────────────────────────────────────────────────────────

/** Elapsed working time. Excludes paused time; survives a backgrounded tab. */
export function elapsedMs(state: LoggerState, now: number): number {
  const live = state.lastResumedAt ? Math.max(0, now - state.lastResumedAt) : 0;
  return state.accumulatedMs + live;
}

export function restRemainingMs(state: LoggerState, now: number): number {
  if (state.status !== "resting" || state.restUntil === null) return 0;
  return Math.max(0, state.restUntil - now);
}

export function currentItem(state: LoggerState): BlockItem | null {
  return getItem(state, state.cursor);
}

export function setsFor(state: LoggerState, ref: ItemRef): LoggedEntry[] {
  return state.sets.filter((s) => sameRef(s, ref)).sort((a, b) => a.setIndex - b.setIndex);
}

/**
 * Total reps performed in a set, accounting for unilateral work.
 *
 * `reps` on a unilateral movement is reps **per side**, so the body did twice
 * that. Conflating the two under-reports volume by half on every single-arm lift,
 * which for kettlebell programming is most of the session.
 */
export function totalReps(entry: LoggedEntry, item: BlockItem | null): number {
  if (entry.reps === undefined) return 0;
  return item?.unilateral ? entry.reps * 2 : entry.reps;
}

/**
 * Load moved per rep, in kg.
 *
 * `loadKg` is the weight of **one** bell; `loadMode: "double"` means two of them
 * are in the air at once.
 */
export function effectiveLoadKg(entry: LoggedEntry): number {
  if (entry.loadKg === undefined) return 0;
  return entry.loadMode === "double" ? entry.loadKg * 2 : entry.loadKg;
}

/** Tonnage in kg. Timed sets contribute no tonnage — they contribute time. */
export function setTonnageKg(entry: LoggedEntry, item: BlockItem | null): number {
  return effectiveLoadKg(entry) * totalReps(entry, item);
}

export interface SessionTotals {
  setsLogged: number;
  totalReps: number;
  tonnageKg: number;
  workSeconds: number;
  itemsStarted: number;
  itemsPrescribed: number;
  itemsRemoved: number;
  itemsStoppedForPain: number;
  averageRpe: number | null;
}

export function sessionTotals(state: LoggerState): SessionTotals {
  let reps = 0;
  let tonnage = 0;
  let workSeconds = 0;
  let rpeSum = 0;
  let rpeCount = 0;
  const started = new Set<string>();

  for (const entry of state.sets) {
    const item = getItem(state, entry);
    reps += totalReps(entry, item);
    tonnage += setTonnageKg(entry, item);
    workSeconds += entry.timeSec ?? 0;
    if (entry.rpe !== undefined) {
      rpeSum += entry.rpe;
      rpeCount += 1;
    }
    started.add(`${entry.blockIndex}:${entry.itemIndex}`);
  }

  return {
    setsLogged: state.sets.length,
    totalReps: reps,
    tonnageKg: Math.round(tonnage * 10) / 10,
    workSeconds,
    itemsStarted: started.size,
    itemsPrescribed: itemSequence(state.blocks).length,
    itemsRemoved: state.removed.length,
    itemsStoppedForPain: state.stoppedForPain.length,
    averageRpe: rpeCount > 0 ? Math.round((rpeSum / rpeCount) * 10) / 10 : null,
  };
}

/**
 * How the session should be recorded.
 *
 * `partial` is a real outcome: someone who did two of five movements did not skip,
 * and recording it as a skip is both wrong and demoralising.
 */
export function outcomeFor(state: LoggerState): SessionStatus {
  const totals = sessionTotals(state);
  if (totals.setsLogged === 0) return "skipped";

  const expected = totals.itemsPrescribed - totals.itemsRemoved - totals.itemsStoppedForPain;
  if (expected <= 0) return "partial";
  return totals.itemsStarted >= expected ? "done" : "partial";
}

/** True once every item in the working order has had all its sets logged. */
export function isComplete(state: LoggerState): boolean {
  const order = workingOrder(state);
  if (order.length === 0) return state.sets.length > 0;
  return order.every((ref) => {
    const item = getItem(state, ref);
    if (!item) return true;
    return setsFor(state, ref).length >= item.sets.length;
  });
}

/** The sets in the shape `users/{uid}/logs/{id}` stores. */
export function toLoggedSets(
  state: LoggerState,
): (LoggedSet & { blockIndex: number; itemIndex: number })[] {
  return state.sets.map((e) => ({
    blockIndex: e.blockIndex,
    itemIndex: e.itemIndex,
    index: e.setIndex,
    ...(e.reps !== undefined ? { reps: e.reps } : {}),
    ...(e.timeSec !== undefined ? { timeSec: e.timeSec } : {}),
    ...(e.loadKg !== undefined ? { loadKg: e.loadKg } : {}),
    ...(e.loadMode !== undefined ? { loadMode: e.loadMode } : {}),
    ...(e.rpe !== undefined ? { rpe: e.rpe } : {}),
    ...(e.formQuality !== undefined ? { formQuality: e.formQuality } : {}),
    ...(e.pain !== undefined ? { pain: e.pain } : {}),
    loggedAt: e.loggedAt,
  }));
}
