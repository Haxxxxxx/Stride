/**
 * The member's calendar: what is on a given day, and what moving things around does.
 *
 * Pure functions over dated sessions. Every function that needs "now" takes it as
 * an argument — the old code read the wall clock inside display logic, which is
 * why the same day could render differently depending on which screen opened last.
 */

import {
  addDays,
  dateRange,
  daysBetween,
  isSameOrBefore,
  startOfWeek,
  today as todayStr,
  weekOf,
  type DateStr,
} from "./dates";
import type { Session, SessionStatus } from "./model";

/** A session as stored, with its document id. */
export type StoredSession = Session & { id: string };

/** A session's standing relative to today — what the UI needs to label a day. */
export type SessionStanding =
  | "upcoming"
  | "today"
  | "missed"       // planned, dated in the past, never resolved
  | "done"
  | "partial"
  | "skipped"
  | "moved";

export function standingOf(session: Session, asOf: DateStr): SessionStanding {
  switch (session.status) {
    case "done":
      return "done";
    case "partial":
      return "partial";
    case "skipped":
      return "skipped";
    case "moved":
      return "moved";
    case "planned": {
      const delta = daysBetween(asOf, session.date);
      if (delta > 0) return "upcoming";
      if (delta === 0) return "today";
      return "missed";
    }
  }
}

/** Sessions on one date, in stable order. */
export function sessionsOn(sessions: StoredSession[], date: DateStr): StoredSession[] {
  return sessions.filter((s) => s.date === date).sort(byDateThenName);
}

function byDateThenName(a: StoredSession, b: StoredSession): number {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  const an = a.templateRef?.dayOffset ?? 0;
  const bn = b.templateRef?.dayOffset ?? 0;
  if (an !== bn) return an - bn;
  return a.name.localeCompare(b.name);
}

/**
 * Today's sessions.
 *
 * This replaces `getTodayDayIndex()`, which derived "today" from the weekday and
 * so could not represent a rescheduled session at all.
 */
export function sessionsToday(sessions: StoredSession[], asOf: DateStr = todayStr()): StoredSession[] {
  return sessionsOn(sessions, asOf);
}

/**
 * The next session the member should actually do.
 *
 * A missed session that is still planned outranks a future one — that is the
 * make-up prompt, and it is the honest answer to "what's next".
 */
export function nextUp(
  sessions: StoredSession[],
  asOf: DateStr = todayStr(),
): { session: StoredSession; standing: SessionStanding } | null {
  const planned = sessions
    .filter((s) => s.status === "planned")
    .sort(byDateThenName);

  const missed = planned.filter((s) => daysBetween(asOf, s.date) < 0);
  if (missed.length > 0) {
    // The most recent miss, not the oldest — stale ones are not worth re-opening.
    const last = missed[missed.length - 1]!;
    return { session: last, standing: "missed" };
  }

  const upcoming = planned.find((s) => isSameOrBefore(asOf, s.date));
  return upcoming ? { session: upcoming, standing: standingOf(upcoming, asOf) } : null;
}

/** Sessions the member let slip, oldest first, bounded by `withinDays`. */
export function missedSessions(
  sessions: StoredSession[],
  asOf: DateStr = todayStr(),
  withinDays = 14,
): StoredSession[] {
  return sessions
    .filter((s) => {
      if (s.status !== "planned") return false;
      const age = -daysBetween(asOf, s.date);
      return age > 0 && age <= withinDays;
    })
    .sort(byDateThenName);
}

/** A rest day is simply a day with nothing planned on it. */
export function isRestDay(sessions: StoredSession[], date: DateStr): boolean {
  return sessionsOn(sessions, date).length === 0;
}

// ─────────────────────────────────────────────────────────────────────────────
// Grouping for display
// ─────────────────────────────────────────────────────────────────────────────

export interface CalendarDay {
  date: DateStr;
  sessions: StoredSession[];
  isToday: boolean;
  isRest: boolean;
}

export function buildWeek(
  sessions: StoredSession[],
  anchor: DateStr,
  asOf: DateStr = todayStr(),
): CalendarDay[] {
  return weekOf(anchor).map((date) => ({
    date,
    sessions: sessionsOn(sessions, date),
    isToday: date === asOf,
    isRest: isRestDay(sessions, date),
  }));
}

export function buildRange(
  sessions: StoredSession[],
  from: DateStr,
  to: DateStr,
  asOf: DateStr = todayStr(),
): CalendarDay[] {
  return dateRange(from, to).map((date) => ({
    date,
    sessions: sessionsOn(sessions, date),
    isToday: date === asOf,
    isRest: isRestDay(sessions, date),
  }));
}

/** `weeks` consecutive weeks starting from the Monday on or before `anchor`. */
export function buildWeeks(
  sessions: StoredSession[],
  anchor: DateStr,
  weeks: number,
  asOf: DateStr = todayStr(),
): CalendarDay[][] {
  const firstMonday = startOfWeek(anchor);
  return Array.from({ length: Math.max(0, weeks) }, (_, w) =>
    buildWeek(sessions, addDays(firstMonday, w * 7), asOf),
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Mutations — each returns the patch to persist, never a whole document
// ─────────────────────────────────────────────────────────────────────────────

export type CalendarPatch = Partial<Session> & { overridden?: boolean };

export class CalendarError extends Error {
  constructor(
    message: string,
    readonly code: "settled" | "invalid-date" | "no-change",
  ) {
    super(message);
    this.name = "CalendarError";
  }
}

/** Statuses whose session is finished and must not be re-planned. */
const SETTLED: ReadonlySet<SessionStatus> = new Set(["done", "partial", "skipped"]);

/**
 * Move a session to another date.
 *
 * Marks the session overridden, so a later template re-sync leaves it alone —
 * that is the whole point of "template plus overrides".
 */
export function reschedule(session: Session, to: DateStr): CalendarPatch {
  if (SETTLED.has(session.status)) {
    throw new CalendarError(`A ${session.status} session cannot be rescheduled.`, "settled");
  }
  if (to === session.date) {
    throw new CalendarError("That is already the session's date.", "no-change");
  }
  // Throws on a malformed date rather than writing it.
  daysBetween(session.date, to);
  return { date: to, status: "planned", overridden: true };
}

/** Mark a session deliberately skipped. Distinct from simply missing it. */
export function skip(session: Session): CalendarPatch {
  if (SETTLED.has(session.status)) {
    throw new CalendarError(`A ${session.status} session cannot be skipped.`, "settled");
  }
  return { status: "skipped", overridden: true };
}

/** Put a skipped or missed session back on the calendar. */
export function restore(session: Session, to?: DateStr): CalendarPatch {
  if (session.status === "done" || session.status === "partial") {
    throw new CalendarError("A completed session cannot be restored.", "settled");
  }
  return { status: "planned", overridden: true, ...(to ? { date: to } : {}) };
}

/**
 * Record how a session finished.
 *
 * `partial` is a first-class outcome, not a failure — a member who did half the
 * work did not skip, and the scores should not pretend otherwise.
 */
export function complete(session: Session, outcome: "done" | "partial"): CalendarPatch {
  if (SETTLED.has(session.status)) {
    throw new CalendarError(`This session is already ${session.status}.`, "settled");
  }
  return { status: outcome };
}

/** Edit a session's content. Always marks it overridden. */
export function editBlocks(session: Session, blocks: Session["blocks"]): CalendarPatch {
  if (SETTLED.has(session.status)) {
    throw new CalendarError(`A ${session.status} session cannot be edited.`, "settled");
  }
  return { blocks, overridden: true };
}

/** Move a missed session to today — the make-up prompt's action. */
export function makeUpToday(session: Session, asOf: DateStr = todayStr()): CalendarPatch {
  return reschedule(session, asOf);
}
