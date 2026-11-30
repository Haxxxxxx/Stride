import { describe, it, expect } from "vitest";
import {
  initLogger,
  loggerReducer,
  rehydrate,
  toPersisted,
  elapsedMs,
  restRemainingMs,
  currentItem,
  setsFor,
  sessionTotals,
  outcomeFor,
  isComplete,
  workingOrder,
  itemSequence,
  totalReps,
  effectiveLoadKg,
  setTonnageKg,
  toLoggedSets,
  type LoggerState,
  type LoggerAction,
} from "../../src/domain/logging";
import type { Block } from "../../src/domain/model";

// ── Fixtures ────────────────────────────────────────────────────────────────

const blocks: Block[] = [
  {
    type: "straight",
    name: "A. Swings",
    items: [
      {
        exerciseId: "swing",
        exerciseName: "Two-Hand Swing",
        unilateral: false,
        timed: false,
        sets: [
          { reps: 10, loadKg: 24, loadMode: "single", restSec: 60 },
          { reps: 10, loadKg: 24, loadMode: "single", restSec: 60 },
        ],
      },
      {
        exerciseId: "tgu",
        exerciseName: "Turkish Get-Up",
        unilateral: true,
        timed: false,
        sets: [{ reps: 3, loadKg: 16, loadMode: "single" }],
      },
    ],
  },
  {
    type: "circuit",
    name: "B. Finisher",
    rounds: 2,
    items: [
      {
        exerciseId: "plank",
        exerciseName: "Plank",
        unilateral: false,
        timed: true,
        sets: [{ timeSec: 45 }],
      },
    ],
  },
];

const T0 = 1_764_500_000_000;

function run(actions: LoggerAction[], state = initLogger("s1", blocks)): LoggerState {
  return actions.reduce(loggerReducer, state);
}

const logSwing = (at: number) => ({
  type: "logSet" as const,
  at,
  payload: { reps: 10, loadKg: 24, loadMode: "single" as const, rpe: 7 },
});

// ── Invariant 1: sets are append-only ───────────────────────────────────────

describe("invariant: logged sets survive everything except an explicit undo", () => {
  it("keeps sets when moving to the next item and back", () => {
    const s = run([
      { type: "start", at: T0 },
      logSwing(T0 + 1000),
      logSwing(T0 + 2000),
      { type: "nextItem" },
      { type: "previousItem" },
    ]);
    expect(s.sets).toHaveLength(2);
    expect(setsFor(s, { blockIndex: 0, itemIndex: 0 })).toHaveLength(2);
  });

  it("keeps sets when jumping directly to another item", () => {
    const s = run([
      { type: "start", at: T0 },
      logSwing(T0 + 1000),
      { type: "goTo", target: { blockIndex: 1, itemIndex: 0 } },
      { type: "goTo", target: { blockIndex: 0, itemIndex: 0 } },
    ]);
    expect(s.sets).toHaveLength(1);
  });

  it("keeps sets when deferring an item", () => {
    const s = run([
      { type: "start", at: T0 },
      logSwing(T0 + 1000),
      { type: "deferItem" },
    ]);
    expect(s.sets).toHaveLength(1);
  });

  it("keeps sets when removing a different item", () => {
    const s = run([
      { type: "start", at: T0 },
      logSwing(T0 + 1000),
      { type: "removeItem", target: { blockIndex: 1, itemIndex: 0 } },
    ]);
    expect(s.sets).toHaveLength(1);
  });

  it("keeps sets through pause and resume", () => {
    const s = run([
      { type: "start", at: T0 },
      logSwing(T0 + 1000),
      { type: "pause", at: T0 + 2000 },
      { type: "resume", at: T0 + 60_000 },
    ]);
    expect(s.sets).toHaveLength(1);
  });

  it("restores the cursor's set index when returning to a part-done item", () => {
    const s = run([
      { type: "start", at: T0 },
      logSwing(T0 + 1000),
      { type: "nextItem" },
      { type: "goTo", target: { blockIndex: 0, itemIndex: 0 } },
    ]);
    // One set already logged, so the next one is index 1 — not a reset to 0.
    expect(s.cursor.setIndex).toBe(1);
    expect(s.sets).toHaveLength(1);
  });

  it("removes exactly one set on an explicit undo", () => {
    const s = run([
      { type: "start", at: T0 },
      logSwing(T0 + 1000),
      logSwing(T0 + 2000),
      { type: "undoLastSet" },
    ]);
    expect(s.sets).toHaveLength(1);
    expect(s.cursor.setIndex).toBe(1);
  });

  it("is a no-op to undo with nothing logged", () => {
    const s = run([{ type: "start", at: T0 }, { type: "undoLastSet" }]);
    expect(s.sets).toHaveLength(0);
  });
});

// ── Invariant 2: a hard kill costs nothing (the Phase 3 acceptance test) ────

describe("acceptance: killing the page mid-session loses no logged set", () => {
  it("round-trips every set through JSON and resumes exactly where it was", () => {
    const before = run([
      { type: "start", at: T0 },
      logSwing(T0 + 1_000),
      logSwing(T0 + 2_000),
      { type: "nextItem" },
      {
        type: "logSet",
        at: T0 + 3_000,
        payload: { reps: 3, loadKg: 16, loadMode: "single", rpe: 8 },
      },
    ]);

    // Simulate the kill: serialize, drop everything, parse back.
    const wire = JSON.parse(JSON.stringify(toPersisted(before)));
    const after = rehydrate(wire, { sessionId: "s1" });

    expect(after).not.toBeNull();
    expect(after!.sets).toHaveLength(3);
    expect(after!.sets).toEqual(before.sets);
    expect(after!.cursor).toEqual(before.cursor);
    expect(after!.accumulatedMs).toBe(before.accumulatedMs);
    expect(sessionTotals(after!)).toEqual(sessionTotals(before));
  });

  it("resumes paused, so time with the app closed is not counted as training", () => {
    const before = run([{ type: "start", at: T0 }, logSwing(T0 + 1_000)]);
    const after = rehydrate(JSON.parse(JSON.stringify(toPersisted(before))), { sessionId: "s1" })!;

    expect(after.status).toBe("paused");
    expect(after.lastResumedAt).toBeNull();

    // A week later, the clock has not moved on by a week.
    expect(elapsedMs(after, T0 + 7 * 86_400_000)).toBe(after.accumulatedMs);
  });

  it("keeps logging correctly after a resume", () => {
    const before = run([{ type: "start", at: T0 }, logSwing(T0 + 1_000)]);
    const restored = rehydrate(JSON.parse(JSON.stringify(toPersisted(before))), { sessionId: "s1" })!;
    const after = run([{ type: "resume", at: T0 + 100_000 }, logSwing(T0 + 101_000)], restored);

    expect(after.sets).toHaveLength(2);
    expect(after.sets[1]!.setIndex).toBe(1);
  });

  it("refuses a snapshot from a different session", () => {
    const s = run([{ type: "start", at: T0 }, logSwing(T0 + 1000)]);
    expect(rehydrate(toPersisted(s), { sessionId: "a-different-session" })).toBeNull();
  });

  it("refuses a snapshot from an older schema", () => {
    const s = run([{ type: "start", at: T0 }]);
    expect(rehydrate({ ...toPersisted(s), version: 0 }, { sessionId: "s1" })).toBeNull();
  });

  it("refuses junk rather than resuming into a broken state", () => {
    for (const junk of [null, undefined, 42, "{}", {}, { version: 1 }, { version: 1, state: {} }]) {
      expect(rehydrate(junk, { sessionId: "s1" })).toBeNull();
    }
  });

  it("has no state that JSON cannot carry", () => {
    const s = run([
      { type: "start", at: T0 },
      logSwing(T0 + 1000),
      { type: "deferItem" },
      { type: "reflect", text: "felt strong" },
    ]);
    expect(JSON.parse(JSON.stringify(s))).toEqual(s);
  });
});

// ── Invariant 3: time comes from timestamps ─────────────────────────────────

describe("the clock is timestamp-based", () => {
  it("accrues only while active", () => {
    const s = run([
      { type: "start", at: T0 },
      { type: "pause", at: T0 + 10_000 },
      { type: "resume", at: T0 + 70_000 },
    ]);
    // 10s ran, 60s paused, then 5s more.
    expect(elapsedMs(s, T0 + 75_000)).toBe(15_000);
  });

  it("counts time that passed while the tab was backgrounded", () => {
    // No ticks fire in a background tab; the elapsed value must not depend on them.
    const s = run([{ type: "start", at: T0 }]);
    expect(elapsedMs(s, T0 + 600_000)).toBe(600_000);
  });

  it("freezes on finish", () => {
    const s = run([{ type: "start", at: T0 }, { type: "finish", at: T0 + 30_000 }]);
    expect(elapsedMs(s, T0 + 999_999)).toBe(30_000);
  });

  it("never reports negative time from a clock that stepped backwards", () => {
    const s = run([{ type: "start", at: T0 }, { type: "pause", at: T0 - 5_000 }]);
    expect(s.accumulatedMs).toBe(0);
  });

  it("counts rest down from a target, not a tick count", () => {
    const s = run([{ type: "start", at: T0 }, { type: "startRest", at: T0, seconds: 60 }]);
    expect(restRemainingMs(s, T0 + 20_000)).toBe(40_000);
    expect(restRemainingMs(s, T0 + 90_000)).toBe(0);
  });

  it("clears rest when the cursor moves", () => {
    const s = run([
      { type: "start", at: T0 },
      { type: "startRest", at: T0, seconds: 60 },
      { type: "nextItem" },
    ]);
    expect(s.restUntil).toBeNull();
  });
});

// ── Reps and seconds never share a field ────────────────────────────────────

describe("timed sets are stored as time, not as reps", () => {
  it("keeps seconds out of the reps field", () => {
    const s = run([
      { type: "start", at: T0 },
      { type: "goTo", target: { blockIndex: 1, itemIndex: 0 } },
      { type: "logSet", at: T0 + 1000, payload: { timeSec: 45 } },
    ]);
    const entry = s.sets[0]!;
    expect(entry.timeSec).toBe(45);
    expect(entry.reps).toBeUndefined();
  });

  it("contributes work seconds but no tonnage", () => {
    const s = run([
      { type: "start", at: T0 },
      { type: "goTo", target: { blockIndex: 1, itemIndex: 0 } },
      { type: "logSet", at: T0 + 1000, payload: { timeSec: 45 } },
    ]);
    const totals = sessionTotals(s);
    expect(totals.workSeconds).toBe(45);
    expect(totals.tonnageKg).toBe(0);
    expect(totals.totalReps).toBe(0);
  });

  it("omits absent fields entirely when written out, so Firestore sees no undefined", () => {
    const s = run([
      { type: "start", at: T0 },
      { type: "goTo", target: { blockIndex: 1, itemIndex: 0 } },
      { type: "logSet", at: T0 + 1000, payload: { timeSec: 45 } },
    ]);
    const [out] = toLoggedSets(s);
    expect("reps" in out!).toBe(false);
    expect("loadKg" in out!).toBe(false);
    expect(out!.timeSec).toBe(45);
  });
});

// ── Kettlebell arithmetic ───────────────────────────────────────────────────

describe("kettlebell volume arithmetic", () => {
  const swing = blocks[0]!.items[0]!;
  const tgu = blocks[0]!.items[1]!;

  it("counts unilateral reps per side, so the body gets credit for both", () => {
    const entry = { blockIndex: 0, itemIndex: 1, setIndex: 0, reps: 3, loggedAt: T0 };
    expect(totalReps(entry, tgu)).toBe(6);
    expect(totalReps({ ...entry, blockIndex: 0, itemIndex: 0 }, swing)).toBe(3);
  });

  it("doubles the load when two bells are in the air", () => {
    expect(effectiveLoadKg({ blockIndex: 0, itemIndex: 0, setIndex: 0, loadKg: 24, loadMode: "single", loggedAt: T0 })).toBe(24);
    expect(effectiveLoadKg({ blockIndex: 0, itemIndex: 0, setIndex: 0, loadKg: 24, loadMode: "double", loggedAt: T0 })).toBe(48);
  });

  it("treats a bodyweight set as zero load, not as a missing number", () => {
    expect(effectiveLoadKg({ blockIndex: 0, itemIndex: 0, setIndex: 0, reps: 10, loggedAt: T0 })).toBe(0);
  });

  it("computes tonnage for a double-bell unilateral set correctly", () => {
    // 3 reps per side × 2 sides × (16kg × 2 bells) = 192kg
    const entry = { blockIndex: 0, itemIndex: 1, setIndex: 0, reps: 3, loadKg: 16, loadMode: "double" as const, loggedAt: T0 };
    expect(setTonnageKg(entry, tgu)).toBe(192);
  });

  it("totals a whole session", () => {
    const s = run([
      { type: "start", at: T0 },
      logSwing(T0 + 1000),            // 10 × 24 = 240
      logSwing(T0 + 2000),            // 10 × 24 = 240
      { type: "nextItem" },
      { type: "logSet", at: T0 + 3000, payload: { reps: 3, loadKg: 16, loadMode: "single" } }, // 6 × 16 = 96
    ]);
    const totals = sessionTotals(s);
    expect(totals.tonnageKg).toBe(576);
    expect(totals.totalReps).toBe(26); // 10 + 10 + 6
    expect(totals.setsLogged).toBe(3);
    expect(totals.averageRpe).toBe(7); // two sets at 7, one unrated
  });
});

// ── Ordering, deferral, removal ─────────────────────────────────────────────

describe("working order", () => {
  it("follows prescription order by default", () => {
    expect(workingOrder(initLogger("s1", blocks))).toEqual(itemSequence(blocks));
  });

  it("pushes a deferred item to the end, so it comes back around", () => {
    const s = run([{ type: "start", at: T0 }, { type: "deferItem" }]);
    const order = workingOrder(s);
    expect(order[order.length - 1]).toEqual({ blockIndex: 0, itemIndex: 0 });
    expect(order).toHaveLength(3);
  });

  it("drops a removed item entirely", () => {
    const s = run([
      { type: "start", at: T0 },
      { type: "removeItem", target: { blockIndex: 1, itemIndex: 0 } },
    ]);
    expect(workingOrder(s)).toHaveLength(2);
  });

  it("does not defer the same item twice", () => {
    const s = run([{ type: "start", at: T0 }, { type: "deferItem" }, { type: "deferItem", target: { blockIndex: 0, itemIndex: 0 } }]);
    expect(s.deferred).toHaveLength(1);
  });

  it("clears a deferral when the item is removed outright", () => {
    const s = run([
      { type: "start", at: T0 },
      { type: "deferItem" },
      { type: "removeItem", target: { blockIndex: 0, itemIndex: 0 } },
    ]);
    expect(s.deferred).toHaveLength(0);
    expect(s.removed).toHaveLength(1);
  });

  it("does not walk off either end", () => {
    const back = run([{ type: "start", at: T0 }, { type: "previousItem" }]);
    expect(back.cursor).toMatchObject({ blockIndex: 0, itemIndex: 0 });

    const fwd = run([
      { type: "start", at: T0 },
      { type: "nextItem" }, { type: "nextItem" }, { type: "nextItem" }, { type: "nextItem" },
    ]);
    expect(currentItem(fwd)).not.toBeNull();
  });

  it("ignores a cursor move to an item that does not exist", () => {
    const s = run([{ type: "start", at: T0 }, { type: "goTo", target: { blockIndex: 9, itemIndex: 9 } }]);
    expect(s.cursor).toMatchObject({ blockIndex: 0, itemIndex: 0 });
  });
});

// ── Safety ──────────────────────────────────────────────────────────────────

describe("severe pain stops the movement", () => {
  it("records the set that hurt, then stops prescribing that movement", () => {
    const s = run([
      { type: "start", at: T0 },
      { type: "logSet", at: T0 + 1000, payload: { reps: 4, loadKg: 24, pain: "severe" } },
    ]);
    // The set happened, so it is recorded.
    expect(s.sets).toHaveLength(1);
    // But the movement is out of the working order.
    expect(s.stoppedForPain).toEqual([{ blockIndex: 0, itemIndex: 0 }]);
    expect(workingOrder(s)).not.toContainEqual({ blockIndex: 0, itemIndex: 0 });
  });

  it("does not stop anything for mild discomfort", () => {
    const s = run([
      { type: "start", at: T0 },
      { type: "logSet", at: T0 + 1000, payload: { reps: 10, pain: "mild" } },
    ]);
    expect(s.stoppedForPain).toHaveLength(0);
  });

  it("can be reported without logging a set", () => {
    const s = run([{ type: "start", at: T0 }, { type: "reportPain", severity: "severe" }]);
    expect(s.stoppedForPain).toHaveLength(1);
    expect(s.sets).toHaveLength(0);
  });
});

// ── Outcome ─────────────────────────────────────────────────────────────────

describe("session outcome", () => {
  it("is skipped when nothing was logged", () => {
    expect(outcomeFor(run([{ type: "start", at: T0 }]))).toBe("skipped");
  });

  it("is partial when some movements were never started", () => {
    const s = run([{ type: "start", at: T0 }, logSwing(T0 + 1000)]);
    expect(outcomeFor(s)).toBe("partial");
  });

  it("is done when every prescribed movement was started", () => {
    const s = run([
      { type: "start", at: T0 },
      logSwing(T0 + 1000),
      { type: "nextItem" },
      { type: "logSet", at: T0 + 2000, payload: { reps: 3, loadKg: 16 } },
      { type: "nextItem" },
      { type: "logSet", at: T0 + 3000, payload: { timeSec: 45 } },
    ]);
    expect(outcomeFor(s)).toBe("done");
  });

  it("does not punish a member for a movement they removed", () => {
    const s = run([
      { type: "start", at: T0 },
      logSwing(T0 + 1000),
      { type: "nextItem" },
      { type: "logSet", at: T0 + 2000, payload: { reps: 3, loadKg: 16 } },
      { type: "removeItem", target: { blockIndex: 1, itemIndex: 0 } },
    ]);
    expect(outcomeFor(s)).toBe("done");
  });

  it("does not punish a member for stopping on severe pain", () => {
    const s = run([
      { type: "start", at: T0 },
      logSwing(T0 + 1000),
      { type: "nextItem" },
      { type: "logSet", at: T0 + 2000, payload: { reps: 3, loadKg: 16 } },
      { type: "reportPain", severity: "severe", target: { blockIndex: 1, itemIndex: 0 } },
    ]);
    expect(outcomeFor(s)).toBe("done");
  });

  it("knows when every set of every item is in", () => {
    const partial = run([{ type: "start", at: T0 }, logSwing(T0 + 1000)]);
    expect(isComplete(partial)).toBe(false);

    const full = run([
      { type: "start", at: T0 },
      logSwing(T0 + 1000),
      logSwing(T0 + 2000),
      { type: "nextItem" },
      { type: "logSet", at: T0 + 3000, payload: { reps: 3, loadKg: 16 } },
      { type: "nextItem" },
      { type: "logSet", at: T0 + 4000, payload: { timeSec: 45 } },
    ]);
    expect(isComplete(full)).toBe(true);
  });
});

// ── Guards ──────────────────────────────────────────────────────────────────

describe("the reducer refuses impossible transitions", () => {
  it("ignores actions before the session starts", () => {
    const s = loggerReducer(initLogger("s1", blocks), { type: "pause", at: T0 });
    expect(s.status).toBe("idle");
  });

  it("cannot start twice", () => {
    const s = run([{ type: "start", at: T0 }, { type: "start", at: T0 + 5000 }]);
    expect(s.startedAt).toBe(T0);
  });

  it("cannot resume what is not paused", () => {
    const s = run([{ type: "start", at: T0 }, { type: "resume", at: T0 + 1000 }]);
    expect(s.lastResumedAt).toBe(T0);
  });

  it("refuses to log after finishing", () => {
    const s = run([
      { type: "start", at: T0 },
      { type: "finish", at: T0 + 1000 },
      logSwing(T0 + 2000),
    ]);
    expect(s.sets).toHaveLength(0);
  });

  it("cannot finish twice", () => {
    const s = run([
      { type: "start", at: T0 },
      { type: "finish", at: T0 + 1000 },
      { type: "finish", at: T0 + 9000 },
    ]);
    expect(s.endedAt).toBe(T0 + 1000);
  });

  it("bumps the revision on every applied action and not on a rejected one", () => {
    const started = run([{ type: "start", at: T0 }]);
    expect(started.revision).toBe(1);
    const rejected = loggerReducer(started, { type: "start", at: T0 + 1 });
    expect(rejected.revision).toBe(1);
  });

  it("never mutates the state it was given", () => {
    const before = run([{ type: "start", at: T0 }, logSwing(T0 + 1000)]);
    const snapshot = JSON.parse(JSON.stringify(before));
    loggerReducer(before, logSwing(T0 + 2000));
    expect(JSON.parse(JSON.stringify(before))).toEqual(snapshot);
  });

  it("does not share block data with the prescription it was built from", () => {
    const s = initLogger("s1", blocks);
    s.blocks[0]!.items[0]!.exerciseName = "mutated";
    expect(blocks[0]!.items[0]!.exerciseName).toBe("Two-Hand Swing");
  });
});
