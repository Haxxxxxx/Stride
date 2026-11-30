/**
 * Assigning a coach template to a member's calendar.
 *
 * The rule that shapes everything here: **a member's calendar is a template plus
 * that member's own overrides, not a private copy of the coach's programming.**
 *
 * So assignment produces dated sessions that remember where they came from
 * (`templateRef`), and a later template edit can be re-applied to the sessions
 * the member has not touched — while never silently discarding the ones they have.
 *
 * Pure functions returning plans of changes. Nothing here writes to Firestore;
 * the caller decides whether to commit. That makes every decision testable and
 * makes "show the coach what this will change" possible before it happens.
 */

import { addDays, daysBetween, isSameOrBefore, type DateStr } from "./dates";
import type { Session, Template, TemplateSession } from "./model";

/** A session as produced by assignment, before it gets a Firestore id. */
export type PlannedSession = Omit<Session, "createdAt" | "updatedAt"> & {
  /** Stable id derived from the template and offset, so re-assignment is idempotent. */
  key: string;
};

export interface AssignOptions {
  coachId: string;
  templateId: string;
  /** Calendar date that `dayOffset: 0` lands on. */
  startDate: DateStr;
}

/**
 * Stable key for a template-derived session.
 *
 * Deriving it from (template, offset) rather than from a random id is what makes
 * assignment idempotent: running it twice produces the same keys, so the caller
 * can upsert instead of duplicating a member's whole calendar.
 */
export function sessionKey(templateId: string, dayOffset: number, indexWithinDay: number): string {
  return `${templateId}__d${dayOffset}__${indexWithinDay}`;
}

/** Sort template sessions into a stable order: by day, then by declared order. */
function orderedSessions(template: Template): TemplateSession[] {
  return template.sessions
    .map((s, i) => ({ s, i }))
    .sort((a, b) => a.s.dayOffset - b.s.dayOffset || a.i - b.i)
    .map(({ s }) => s);
}

/**
 * Lay a template onto the calendar from `startDate`.
 *
 * Sessions keep their relative spacing; nothing is written, nothing is scheduled
 * in the past relative to `startDate`.
 */
export function assignTemplate(template: Template, opts: AssignOptions): PlannedSession[] {
  const byOffset = new Map<number, number>();
  const out: PlannedSession[] = [];

  for (const ts of orderedSessions(template)) {
    if (!Number.isInteger(ts.dayOffset) || ts.dayOffset < 0) {
      throw new RangeError(`Template session "${ts.name}" has an invalid dayOffset: ${ts.dayOffset}`);
    }
    const indexWithinDay = byOffset.get(ts.dayOffset) ?? 0;
    byOffset.set(ts.dayOffset, indexWithinDay + 1);

    out.push({
      key: sessionKey(opts.templateId, ts.dayOffset, indexWithinDay),
      date: addDays(opts.startDate, ts.dayOffset),
      status: "planned",
      name: ts.name,
      templateRef: {
        coachId: opts.coachId,
        templateId: opts.templateId,
        dayOffset: ts.dayOffset,
      },
      // Deep-copied so a later edit to one member's session cannot reach back into
      // the coach's template or into another member's calendar.
      blocks: structuredClone(ts.blocks),
      overridden: false,
    });
  }

  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// Re-sync — applying a template edit to calendars already handed out
// ─────────────────────────────────────────────────────────────────────────────

/** A session as it came back from storage, i.e. with its document id. */
export type ExistingSession = Session & { id: string };

export type ResyncAction =
  | { type: "create"; key: string; session: PlannedSession }
  | { type: "update"; key: string; session: PlannedSession; existing: ExistingSession }
  | { type: "delete"; key: string; existing: ExistingSession }
  | { type: "skip"; key: string; existing: ExistingSession; reason: ResyncSkipReason };

export type ResyncSkipReason =
  | "overridden"      // the member edited it; theirs wins
  | "completed"       // already done or partially done; history is not rewritten
  | "in-the-past"     // before the cutoff; the past is not re-planned
  | "unchanged";      // nothing to do

export interface ResyncPlan {
  actions: ResyncAction[];
  summary: { created: number; updated: number; deleted: number; skipped: number };
}

export interface ResyncOptions extends AssignOptions {
  /**
   * Sessions dated before this are left alone. Defaults to the start date.
   * Callers normally pass today, so a template edit never rewrites history.
   */
  notBefore?: DateStr;
}

/** Sessions whose content is settled and must not be rewritten by a template edit. */
const SETTLED: ReadonlySet<Session["status"]> = new Set(["done", "partial", "skipped"]);

function blocksEqual(a: Session["blocks"], b: Session["blocks"]): boolean {
  // Structural comparison. Blocks are plain data by construction (see model.ts),
  // so JSON is a sound equality here and keeps the diff cheap.
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Work out what applying the current template would do to an existing calendar.
 *
 * Never silently overwrites member intent:
 *  - a session the member edited is skipped as `overridden`
 *  - a session already done, partial or skipped is skipped as `completed`
 *  - anything before `notBefore` is skipped as `in-the-past`
 *
 * Sessions that came from this template but no longer exist in it are proposed for
 * deletion **only** when they are untouched and still in the future; otherwise they
 * are skipped, because deleting a member's completed work to match a template edit
 * would destroy the record the scores are computed from.
 */
export function planResync(
  template: Template,
  existing: ExistingSession[],
  opts: ResyncOptions,
): ResyncPlan {
  const cutoff = opts.notBefore ?? opts.startDate;
  const desired = assignTemplate(template, opts);
  const desiredByKey = new Map(desired.map((s) => [s.key, s]));

  // Index the member's existing sessions by the key this template would give them.
  const existingByKey = new Map<string, ExistingSession>();
  const countsByOffset = new Map<number, number>();
  for (const s of existing) {
    if (s.templateRef?.templateId !== opts.templateId) continue;
    const offset = s.templateRef.dayOffset;
    const i = countsByOffset.get(offset) ?? 0;
    countsByOffset.set(offset, i + 1);
    existingByKey.set(sessionKey(opts.templateId, offset, i), s);
  }

  const actions: ResyncAction[] = [];

  for (const [key, want] of desiredByKey) {
    const have = existingByKey.get(key);

    if (!have) {
      // Do not create sessions in the past — they would appear as instantly missed.
      if (isSameOrBefore(cutoff, want.date)) {
        actions.push({ type: "create", key, session: want });
      }
      continue;
    }

    if (have.overridden) {
      actions.push({ type: "skip", key, existing: have, reason: "overridden" });
    } else if (SETTLED.has(have.status)) {
      actions.push({ type: "skip", key, existing: have, reason: "completed" });
    } else if (!isSameOrBefore(cutoff, have.date)) {
      actions.push({ type: "skip", key, existing: have, reason: "in-the-past" });
    } else if (have.name === want.name && blocksEqual(have.blocks, want.blocks)) {
      actions.push({ type: "skip", key, existing: have, reason: "unchanged" });
    } else {
      // Keep the member's date — they may have rescheduled without otherwise editing.
      actions.push({
        type: "update",
        key,
        existing: have,
        session: { ...want, date: have.date },
      });
    }
  }

  for (const [key, have] of existingByKey) {
    if (desiredByKey.has(key)) continue;
    if (have.overridden) {
      actions.push({ type: "skip", key, existing: have, reason: "overridden" });
    } else if (SETTLED.has(have.status)) {
      actions.push({ type: "skip", key, existing: have, reason: "completed" });
    } else if (!isSameOrBefore(cutoff, have.date)) {
      actions.push({ type: "skip", key, existing: have, reason: "in-the-past" });
    } else {
      actions.push({ type: "delete", key, existing: have });
    }
  }

  return {
    actions,
    summary: {
      created: actions.filter((a) => a.type === "create").length,
      updated: actions.filter((a) => a.type === "update").length,
      deleted: actions.filter((a) => a.type === "delete").length,
      skipped: actions.filter((a) => a.type === "skip").length,
    },
  };
}

/**
 * Shift every remaining planned session of an assignment by `days`.
 *
 * For "I'm away next week" — the whole block slides, settled sessions stay put.
 */
export function planShift(
  sessions: ExistingSession[],
  days: number,
  opts: { templateId?: string; notBefore: DateStr },
): { id: string; from: DateStr; to: DateStr }[] {
  if (!Number.isInteger(days) || days === 0) return [];
  const moves: { id: string; from: DateStr; to: DateStr }[] = [];

  for (const s of sessions) {
    if (opts.templateId && s.templateRef?.templateId !== opts.templateId) continue;
    if (SETTLED.has(s.status)) continue;
    if (!isSameOrBefore(opts.notBefore, s.date)) continue;
    if (!s.id) continue;
    moves.push({ id: s.id, from: s.date, to: addDays(s.date, days) });
  }
  return moves;
}

/** How far through an assignment the member is, by calendar position. */
export function assignmentProgress(
  template: Template,
  startDate: DateStr,
  asOf: DateStr,
): { dayNumber: number; totalDays: number; complete: boolean } {
  const elapsed = daysBetween(startDate, asOf);
  const totalDays = Math.max(1, template.durationDays);
  return {
    dayNumber: Math.min(Math.max(elapsed + 1, 1), totalDays),
    totalDays,
    complete: elapsed >= totalDays,
  };
}
