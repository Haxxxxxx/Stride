import { describe, it, expect } from "vitest";
import {
  assignTemplate,
  planResync,
  planShift,
  sessionKey,
  assignmentProgress,
} from "../../src/domain/assignment";
import type { Session, Template } from "../../src/domain/model";
import type { StoredSession } from "../../src/domain/calendar";

const COACH = "coach-1";
const TPL = "tpl-1";

const block = (name: string) => ({
  type: "straight" as const,
  items: [
    {
      exerciseId: name,
      exerciseName: name,
      unilateral: false,
      timed: false,
      sets: [{ reps: 10, loadKg: 24 }],
    },
  ],
});

const template: Template = {
  name: "Base",
  durationDays: 14,
  published: true,
  createdAt: null,
  sessions: [
    { dayOffset: 0, name: "Day A", blocks: [block("swing")] },
    { dayOffset: 2, name: "Day B", blocks: [block("press")] },
    { dayOffset: 7, name: "Day C", blocks: [block("squat")] },
  ],
};

const opts = { coachId: COACH, templateId: TPL, startDate: "2026-12-01" };

function stored(over: Partial<Session> & { id: string; dayOffset?: number }): StoredSession {
  const { dayOffset, ...rest } = over;
  return {
    date: "2026-12-01",
    status: "planned",
    name: "Day A",
    blocks: [block("swing")],
    overridden: false,
    createdAt: null,
    templateRef: { coachId: COACH, templateId: TPL, dayOffset: dayOffset ?? 0 },
    ...rest,
  } as StoredSession;
}

describe("assignTemplate", () => {
  it("lays sessions onto the calendar at their relative offsets", () => {
    const planned = assignTemplate(template, opts);
    expect(planned.map((p) => p.date)).toEqual(["2026-12-01", "2026-12-03", "2026-12-08"]);
    expect(planned.map((p) => p.name)).toEqual(["Day A", "Day B", "Day C"]);
  });

  it("marks every session planned and un-overridden", () => {
    for (const p of assignTemplate(template, opts)) {
      expect(p.status).toBe("planned");
      expect(p.overridden).toBe(false);
    }
  });

  it("records where each session came from", () => {
    const [first] = assignTemplate(template, opts);
    expect(first!.templateRef).toEqual({ coachId: COACH, templateId: TPL, dayOffset: 0 });
  });

  it("is idempotent: the same inputs give the same keys", () => {
    const a = assignTemplate(template, opts).map((p) => p.key);
    const b = assignTemplate(template, opts).map((p) => p.key);
    expect(a).toEqual(b);
    expect(new Set(a).size).toBe(a.length);
  });

  it("distinguishes two sessions on the same day", () => {
    const twoADay: Template = {
      ...template,
      sessions: [
        { dayOffset: 0, name: "AM", blocks: [] },
        { dayOffset: 0, name: "PM", blocks: [] },
      ],
    };
    const planned = assignTemplate(twoADay, opts);
    expect(planned.map((p) => p.key)).toEqual([sessionKey(TPL, 0, 0), sessionKey(TPL, 0, 1)]);
    expect(planned.every((p) => p.date === "2026-12-01")).toBe(true);
  });

  it("orders sessions by day regardless of how the coach listed them", () => {
    const scrambled: Template = {
      ...template,
      sessions: [...template.sessions].reverse(),
    };
    expect(assignTemplate(scrambled, opts).map((p) => p.name)).toEqual(["Day A", "Day B", "Day C"]);
  });

  it("deep-copies blocks, so one member's edit cannot reach the template", () => {
    const planned = assignTemplate(template, opts);
    planned[0]!.blocks[0]!.items[0]!.exerciseName = "mutated";
    expect(template.sessions[0]!.blocks[0]!.items[0]!.exerciseName).toBe("swing");
  });

  it("deep-copies per member, so one member cannot reach another", () => {
    const a = assignTemplate(template, opts);
    const b = assignTemplate(template, opts);
    a[0]!.blocks[0]!.items[0]!.exerciseName = "mutated";
    expect(b[0]!.blocks[0]!.items[0]!.exerciseName).toBe("swing");
  });

  it("rejects a negative or fractional dayOffset rather than producing a wrong date", () => {
    for (const dayOffset of [-1, 1.5, NaN]) {
      const bad: Template = { ...template, sessions: [{ dayOffset, name: "X", blocks: [] }] };
      expect(() => assignTemplate(bad, opts)).toThrow(RangeError);
    }
  });

  it("handles an empty template", () => {
    expect(assignTemplate({ ...template, sessions: [] }, opts)).toEqual([]);
  });
});

describe("planResync", () => {
  const resyncOpts = { ...opts, notBefore: "2026-12-01" };

  it("creates sessions that do not exist yet", () => {
    const plan = planResync(template, [], resyncOpts);
    expect(plan.summary.created).toBe(3);
    expect(plan.summary.updated).toBe(0);
  });

  it("leaves an unchanged session alone", () => {
    const existing = assignTemplate(template, opts).map((p, i) =>
      stored({ id: `s${i}`, date: p.date, name: p.name, blocks: p.blocks, dayOffset: p.templateRef!.dayOffset }),
    );
    const plan = planResync(template, existing, resyncOpts);
    expect(plan.summary).toMatchObject({ created: 0, updated: 0, deleted: 0, skipped: 3 });
  });

  it("updates a session whose prescription the coach changed", () => {
    const existing = [stored({ id: "s0", name: "Day A", blocks: [block("old-movement")] })];
    const plan = planResync(template, existing, resyncOpts);
    const update = plan.actions.find((a) => a.type === "update");
    expect(update).toBeDefined();
    expect(update!.type === "update" && update!.session.blocks[0]!.items[0]!.exerciseName).toBe("swing");
  });

  it("never overwrites a session the member edited", () => {
    const existing = [stored({ id: "s0", overridden: true, blocks: [block("my-own-choice")] })];
    const plan = planResync(template, existing, resyncOpts);
    const action = plan.actions.find((a) => a.key === sessionKey(TPL, 0, 0));
    expect(action!.type).toBe("skip");
    expect(action!.type === "skip" && action!.reason).toBe("overridden");
  });

  it("never rewrites a session that is already done, partial or skipped", () => {
    for (const status of ["done", "partial", "skipped"] as const) {
      const existing = [stored({ id: "s0", status, blocks: [block("whatever-happened")] })];
      const plan = planResync(template, existing, resyncOpts);
      const action = plan.actions.find((a) => a.key === sessionKey(TPL, 0, 0));
      expect(action!.type, status).toBe("skip");
      expect(action!.type === "skip" && action!.reason, status).toBe("completed");
    }
  });

  it("keeps a member's rescheduled date when applying a content change", () => {
    const existing = [stored({ id: "s0", date: "2026-12-05", blocks: [block("old")] })];
    const plan = planResync(template, existing, resyncOpts);
    const update = plan.actions.find((a) => a.type === "update");
    expect(update!.type === "update" && update!.session.date).toBe("2026-12-05");
  });

  it("does not create sessions in the past", () => {
    const plan = planResync(template, [], { ...opts, notBefore: "2026-12-05" });
    // Only Day C (2026-12-08) is still ahead.
    expect(plan.summary.created).toBe(1);
  });

  it("does not touch sessions dated before the cutoff", () => {
    const existing = [stored({ id: "s0", date: "2026-11-20", blocks: [block("old")] })];
    const plan = planResync(template, existing, resyncOpts);
    const action = plan.actions.find((a) => a.key === sessionKey(TPL, 0, 0));
    expect(action!.type === "skip" && action!.reason).toBe("in-the-past");
  });

  it("deletes a future untouched session the coach removed from the template", () => {
    const trimmed: Template = { ...template, sessions: [template.sessions[0]!] };
    const existing = [
      stored({ id: "s0", dayOffset: 0, date: "2026-12-01" }),
      stored({ id: "s1", dayOffset: 2, date: "2026-12-03", name: "Day B" }),
    ];
    const plan = planResync(trimmed, existing, resyncOpts);
    expect(plan.summary.deleted).toBe(1);
    const del = plan.actions.find((a) => a.type === "delete");
    expect(del!.type === "delete" && del!.existing.id).toBe("s1");
  });

  it("refuses to delete work the member already did", () => {
    const trimmed: Template = { ...template, sessions: [template.sessions[0]!] };
    const existing = [
      stored({ id: "s0", dayOffset: 0 }),
      stored({ id: "s1", dayOffset: 2, date: "2026-12-03", status: "done" }),
    ];
    const plan = planResync(trimmed, existing, resyncOpts);
    expect(plan.summary.deleted).toBe(0);
    const action = plan.actions.find((a) => a.key === sessionKey(TPL, 2, 0));
    expect(action!.type === "skip" && action!.reason).toBe("completed");
  });

  it("refuses to delete a session the member edited", () => {
    const trimmed: Template = { ...template, sessions: [template.sessions[0]!] };
    const existing = [
      stored({ id: "s0", dayOffset: 0 }),
      stored({ id: "s1", dayOffset: 2, date: "2026-12-03", overridden: true }),
    ];
    const plan = planResync(trimmed, existing, resyncOpts);
    expect(plan.summary.deleted).toBe(0);
  });

  it("ignores sessions belonging to a different template", () => {
    const existing = [
      stored({ id: "other", templateRef: { coachId: COACH, templateId: "another-tpl", dayOffset: 0 } }),
    ];
    const plan = planResync(template, existing, resyncOpts);
    expect(plan.summary.deleted).toBe(0);
    expect(plan.summary.created).toBe(3);
  });

  it("ignores ad-hoc sessions with no template at all", () => {
    const existing = [stored({ id: "adhoc", templateRef: undefined })];
    const plan = planResync(template, existing, resyncOpts);
    expect(plan.summary.deleted).toBe(0);
  });

  it("is idempotent: applying twice proposes nothing the second time", () => {
    const first = planResync(template, [], resyncOpts);
    const applied = first.actions
      .filter((a) => a.type === "create")
      .map((a, i) =>
        stored({
          id: `s${i}`,
          date: a.type === "create" ? a.session.date : "",
          name: a.type === "create" ? a.session.name : "",
          blocks: a.type === "create" ? a.session.blocks : [],
          dayOffset: a.type === "create" ? a.session.templateRef!.dayOffset : 0,
        }),
      );
    const second = planResync(template, applied, resyncOpts);
    expect(second.summary).toMatchObject({ created: 0, updated: 0, deleted: 0 });
  });
});

describe("planShift", () => {
  const sessions: StoredSession[] = [
    stored({ id: "s0", date: "2026-12-01" }),
    stored({ id: "s1", date: "2026-12-03", dayOffset: 2 }),
    stored({ id: "s2", date: "2026-12-08", dayOffset: 7, status: "done" }),
  ];

  it("slides planned sessions by whole days", () => {
    const moves = planShift(sessions, 7, { notBefore: "2026-12-01" });
    expect(moves).toEqual([
      { id: "s0", from: "2026-12-01", to: "2026-12-08" },
      { id: "s1", from: "2026-12-03", to: "2026-12-10" },
    ]);
  });

  it("leaves settled sessions where they are", () => {
    const moves = planShift(sessions, 7, { notBefore: "2026-12-01" });
    expect(moves.find((m) => m.id === "s2")).toBeUndefined();
  });

  it("leaves the past alone", () => {
    const moves = planShift(sessions, 7, { notBefore: "2026-12-02" });
    expect(moves.map((m) => m.id)).toEqual(["s1"]);
  });

  it("does nothing for a zero or fractional shift", () => {
    expect(planShift(sessions, 0, { notBefore: "2026-12-01" })).toEqual([]);
    expect(planShift(sessions, 1.5, { notBefore: "2026-12-01" })).toEqual([]);
  });

  it("can shift backwards", () => {
    const moves = planShift(sessions, -1, { notBefore: "2026-12-01" });
    expect(moves[0]).toEqual({ id: "s0", from: "2026-12-01", to: "2026-11-30" });
  });
});

describe("assignmentProgress", () => {
  it("reports the day number within the cycle", () => {
    expect(assignmentProgress(template, "2026-12-01", "2026-12-01")).toMatchObject({ dayNumber: 1, complete: false });
    expect(assignmentProgress(template, "2026-12-01", "2026-12-08")).toMatchObject({ dayNumber: 8, complete: false });
  });

  it("caps at the cycle length and reports completion", () => {
    const p = assignmentProgress(template, "2026-12-01", "2027-01-01");
    expect(p.dayNumber).toBe(14);
    expect(p.complete).toBe(true);
  });

  it("never reports a day before the first", () => {
    expect(assignmentProgress(template, "2026-12-01", "2026-11-01").dayNumber).toBe(1);
  });
});
