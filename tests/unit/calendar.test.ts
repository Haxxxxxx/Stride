import { describe, it, expect } from "vitest";
import {
  standingOf,
  sessionsOn,
  sessionsToday,
  nextUp,
  missedSessions,
  isRestDay,
  buildWeek,
  buildWeeks,
  buildRange,
  reschedule,
  skip,
  restore,
  complete,
  editBlocks,
  makeUpToday,
  CalendarError,
  type StoredSession,
} from "../../src/domain/calendar";
import type { Session } from "../../src/domain/model";

const TODAY = "2026-12-03"; // a Thursday

function s(over: Partial<Session> & { id: string }): StoredSession {
  return {
    date: TODAY,
    status: "planned",
    name: "Session",
    blocks: [],
    createdAt: null,
    ...over,
  } as StoredSession;
}

describe("standingOf", () => {
  it("labels a planned session by its date relative to today", () => {
    expect(standingOf(s({ id: "a", date: "2026-12-05" }), TODAY)).toBe("upcoming");
    expect(standingOf(s({ id: "b", date: TODAY }), TODAY)).toBe("today");
    expect(standingOf(s({ id: "c", date: "2026-12-01" }), TODAY)).toBe("missed");
  });

  it("passes settled statuses straight through, whatever the date", () => {
    expect(standingOf(s({ id: "d", status: "done", date: "2020-01-01" }), TODAY)).toBe("done");
    expect(standingOf(s({ id: "e", status: "partial" }), TODAY)).toBe("partial");
    expect(standingOf(s({ id: "f", status: "skipped", date: "2026-12-01" }), TODAY)).toBe("skipped");
    expect(standingOf(s({ id: "g", status: "moved" }), TODAY)).toBe("moved");
  });

  it("does not call a completed past session missed", () => {
    expect(standingOf(s({ id: "h", status: "done", date: "2026-11-01" }), TODAY)).toBe("done");
  });
});

describe("sessionsOn / sessionsToday", () => {
  const all = [
    s({ id: "a", date: "2026-12-03", name: "Day A", templateRef: { coachId: "c", templateId: "t", dayOffset: 0 } }),
    s({ id: "b", date: "2026-12-03", name: "Day B", templateRef: { coachId: "c", templateId: "t", dayOffset: 1 } }),
    s({ id: "c", date: "2026-12-04" }),
  ];

  it("returns only that day's sessions", () => {
    expect(sessionsOn(all, "2026-12-03").map((x) => x.id)).toEqual(["a", "b"]);
    expect(sessionsOn(all, "2026-12-04").map((x) => x.id)).toEqual(["c"]);
    expect(sessionsOn(all, "2026-12-05")).toEqual([]);
  });

  it("resolves today from a date, not from a weekday index", () => {
    // The old model derived today from getDay(), so a rescheduled session could
    // never be "today". This one simply looks at the date.
    expect(sessionsToday(all, "2026-12-04").map((x) => x.id)).toEqual(["c"]);
  });
});

describe("nextUp", () => {
  it("returns today's session when there is one", () => {
    const all = [s({ id: "today", date: TODAY }), s({ id: "later", date: "2026-12-10" })];
    expect(nextUp(all, TODAY)).toMatchObject({ session: { id: "today" }, standing: "today" });
  });

  it("prefers a missed session over a future one — that is the make-up prompt", () => {
    const all = [s({ id: "missed", date: "2026-12-01" }), s({ id: "later", date: "2026-12-10" })];
    expect(nextUp(all, TODAY)).toMatchObject({ session: { id: "missed" }, standing: "missed" });
  });

  it("picks the most recent miss, not the oldest", () => {
    const all = [
      s({ id: "ancient", date: "2026-11-01" }),
      s({ id: "recent", date: "2026-12-02" }),
    ];
    expect(nextUp(all, TODAY)!.session.id).toBe("recent");
  });

  it("ignores settled sessions", () => {
    const all = [
      s({ id: "done", date: "2026-12-01", status: "done" }),
      s({ id: "skipped", date: "2026-12-02", status: "skipped" }),
      s({ id: "next", date: "2026-12-10" }),
    ];
    expect(nextUp(all, TODAY)!.session.id).toBe("next");
  });

  it("returns null when there is nothing left", () => {
    expect(nextUp([], TODAY)).toBeNull();
    expect(nextUp([s({ id: "d", status: "done" })], TODAY)).toBeNull();
  });
});

describe("missedSessions", () => {
  const all = [
    s({ id: "old", date: "2026-11-01" }),
    s({ id: "recent", date: "2026-12-01" }),
    s({ id: "today", date: TODAY }),
    s({ id: "future", date: "2026-12-10" }),
    s({ id: "done", date: "2026-12-02", status: "done" }),
  ];

  it("returns only unresolved past sessions", () => {
    expect(missedSessions(all, TODAY).map((x) => x.id)).toEqual(["recent"]);
  });

  it("does not count today as missed", () => {
    expect(missedSessions(all, TODAY).map((x) => x.id)).not.toContain("today");
  });

  it("bounds how far back it looks, so stale misses are not re-opened", () => {
    expect(missedSessions(all, TODAY, 60).map((x) => x.id)).toEqual(["old", "recent"]);
  });
});

describe("rest days", () => {
  it("a day with nothing planned is a rest day", () => {
    const all = [s({ id: "a", date: TODAY })];
    expect(isRestDay(all, TODAY)).toBe(false);
    expect(isRestDay(all, "2026-12-04")).toBe(true);
  });
});

describe("calendar building", () => {
  const all = [s({ id: "a", date: "2026-12-03" }), s({ id: "b", date: "2026-12-06" })];

  it("builds a Monday-first week with every day present", () => {
    const week = buildWeek(all, TODAY, TODAY);
    expect(week).toHaveLength(7);
    expect(week[0]!.date).toBe("2026-11-30");
    expect(week[6]!.date).toBe("2026-12-06");
    expect(week.find((d) => d.isToday)!.date).toBe(TODAY);
    expect(week.filter((d) => d.isRest)).toHaveLength(5);
  });

  it("builds consecutive weeks from the Monday on or before the anchor", () => {
    const weeks = buildWeeks(all, TODAY, 4, TODAY);
    expect(weeks).toHaveLength(4);
    expect(weeks[0]![0]!.date).toBe("2026-11-30");
    expect(weeks[3]![6]!.date).toBe("2026-12-27");
  });

  it("builds an arbitrary inclusive range", () => {
    const days = buildRange(all, "2026-12-01", "2026-12-03", TODAY);
    expect(days.map((d) => d.date)).toEqual(["2026-12-01", "2026-12-02", "2026-12-03"]);
  });

  it("returns no weeks for a non-positive count", () => {
    expect(buildWeeks(all, TODAY, 0, TODAY)).toEqual([]);
  });
});

// ── Mutations ───────────────────────────────────────────────────────────────

describe("reschedule", () => {
  it("moves the session and marks it overridden", () => {
    const patch = reschedule(s({ id: "a", date: TODAY }), "2026-12-10");
    expect(patch).toEqual({ date: "2026-12-10", status: "planned", overridden: true });
  });

  it("marks it overridden so a template re-sync leaves it alone", () => {
    expect(reschedule(s({ id: "a" }), "2026-12-10").overridden).toBe(true);
  });

  it("can move a missed session forward", () => {
    expect(reschedule(s({ id: "a", date: "2026-11-01" }), TODAY).date).toBe(TODAY);
  });

  it("refuses to reschedule finished work", () => {
    for (const status of ["done", "partial", "skipped"] as const) {
      expect(() => reschedule(s({ id: "a", status }), "2026-12-10")).toThrow(CalendarError);
    }
  });

  it("refuses a no-op", () => {
    expect(() => reschedule(s({ id: "a", date: TODAY }), TODAY)).toThrow(/already/);
  });

  it("refuses a malformed date rather than writing it", () => {
    expect(() => reschedule(s({ id: "a" }), "next tuesday")).toThrow(RangeError);
  });
});

describe("skip and restore", () => {
  it("skipping marks the session skipped and overridden", () => {
    expect(skip(s({ id: "a" }))).toEqual({ status: "skipped", overridden: true });
  });

  it("a skipped session can be put back on the calendar", () => {
    expect(restore(s({ id: "a", status: "skipped" }))).toEqual({ status: "planned", overridden: true });
  });

  it("restoring can also move it", () => {
    expect(restore(s({ id: "a", status: "skipped" }), "2026-12-10")).toMatchObject({
      status: "planned",
      date: "2026-12-10",
    });
  });

  it("refuses to skip or restore completed work", () => {
    expect(() => skip(s({ id: "a", status: "done" }))).toThrow(CalendarError);
    expect(() => restore(s({ id: "a", status: "done" }))).toThrow(CalendarError);
    expect(() => restore(s({ id: "a", status: "partial" }))).toThrow(CalendarError);
  });
});

describe("complete", () => {
  it("records done and partial as distinct outcomes", () => {
    expect(complete(s({ id: "a" }), "done")).toEqual({ status: "done" });
    expect(complete(s({ id: "a" }), "partial")).toEqual({ status: "partial" });
  });

  it("does not mark the session overridden — the coach's plan was followed", () => {
    expect(complete(s({ id: "a" }), "done").overridden).toBeUndefined();
  });

  it("refuses to re-complete a settled session", () => {
    expect(() => complete(s({ id: "a", status: "done" }), "partial")).toThrow(CalendarError);
  });
});

describe("editBlocks", () => {
  it("replaces the prescription and marks it overridden", () => {
    const patch = editBlocks(s({ id: "a" }), []);
    expect(patch.overridden).toBe(true);
    expect(patch.blocks).toEqual([]);
  });

  it("refuses to edit finished work", () => {
    expect(() => editBlocks(s({ id: "a", status: "done" }), [])).toThrow(CalendarError);
  });
});

describe("makeUpToday", () => {
  it("moves a missed session to today", () => {
    expect(makeUpToday(s({ id: "a", date: "2026-12-01" }), TODAY)).toMatchObject({
      date: TODAY,
      status: "planned",
    });
  });

  it("refuses when the session is already today", () => {
    expect(() => makeUpToday(s({ id: "a", date: TODAY }), TODAY)).toThrow(/already/);
  });
});

describe("CalendarError carries a code the UI can branch on", () => {
  it("codes a settled-session refusal", () => {
    try {
      skip(s({ id: "a", status: "done" }));
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(CalendarError);
      expect((e as CalendarError).code).toBe("settled");
    }
  });
});
