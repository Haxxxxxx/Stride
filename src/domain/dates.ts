/**
 * Calendar dates for the training calendar.
 *
 * Every date in the new model is a **local** `YYYY-MM-DD` string. That choice is
 * deliberate: a training day is a thing that happens in the member's own day, not
 * at an instant in UTC. Storing instants is what produces "yesterday's workout"
 * for anyone west of Greenwich after 00:00 UTC.
 *
 * All arithmetic here goes through local date components, never through epoch
 * milliseconds, so a day step across a DST boundary is still one day — adding
 * 24h in milliseconds is 23 or 25 hours wrong twice a year.
 *
 * Pure: no `Date.now()` reads except where a `today` argument is defaulted, and
 * every such function takes `today` so tests never depend on the wall clock.
 */

/** A local calendar date, `YYYY-MM-DD`. */
export type DateStr = string;

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isDateStr(value: unknown): value is DateStr {
  if (typeof value !== "string") return false;
  const m = DATE_RE.exec(value);
  if (!m) return false;
  const [, y, mo, d] = m;
  const year = Number(y), month = Number(mo), day = Number(d);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  // Reject impossible dates like 2026-02-30 by round-tripping.
  const probe = new Date(year, month - 1, day);
  return probe.getFullYear() === year && probe.getMonth() === month - 1 && probe.getDate() === day;
}

function assertDateStr(value: string, label = "date"): void {
  if (!isDateStr(value)) throw new RangeError(`Invalid ${label}: ${JSON.stringify(value)}`);
}

/** Local `YYYY-MM-DD` for a Date. */
export function toDateStr(d: Date): DateStr {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Local midnight Date for a `YYYY-MM-DD`. */
export function toDate(date: DateStr): Date {
  assertDateStr(date);
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, d);
}

/** Today as a `YYYY-MM-DD` in the caller's timezone. */
export function today(now: Date = new Date()): DateStr {
  return toDateStr(now);
}

/** Add days (may be negative). DST-safe: steps calendar days, not 24h blocks. */
export function addDays(date: DateStr, days: number): DateStr {
  const d = toDate(date);
  d.setDate(d.getDate() + days);
  return toDateStr(d);
}

/** Whole calendar days from `from` to `to`; negative when `to` is earlier. */
export function daysBetween(from: DateStr, to: DateStr): number {
  const a = toDate(from);
  const b = toDate(to);
  // Compare at local noon so a DST shift cannot round the division the wrong way.
  a.setHours(12, 0, 0, 0);
  b.setHours(12, 0, 0, 0);
  return Math.round((b.getTime() - a.getTime()) / 86_400_000);
}

export const isBefore = (a: DateStr, b: DateStr): boolean => daysBetween(a, b) > 0;
export const isAfter = (a: DateStr, b: DateStr): boolean => daysBetween(a, b) < 0;
export const isSameOrBefore = (a: DateStr, b: DateStr): boolean => daysBetween(a, b) >= 0;

/** 0 = Monday … 6 = Sunday. Weeks start on Monday throughout the app. */
export function weekdayIndex(date: DateStr): number {
  const dow = toDate(date).getDay(); // 0 = Sunday
  return dow === 0 ? 6 : dow - 1;
}

/** The Monday of the week containing `date`. */
export function startOfWeek(date: DateStr): DateStr {
  return addDays(date, -weekdayIndex(date));
}

/** The seven dates of the week containing `date`, Monday first. */
export function weekOf(date: DateStr): DateStr[] {
  const monday = startOfWeek(date);
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
}

/** Every date in `[from, to]` inclusive. Empty when `to` precedes `from`. */
export function dateRange(from: DateStr, to: DateStr): DateStr[] {
  const span = daysBetween(from, to);
  if (span < 0) return [];
  return Array.from({ length: span + 1 }, (_, i) => addDays(from, i));
}

/**
 * Safely parse anything that might be a timestamp — a Firestore Timestamp, an ISO
 * string, epoch millis, or a Date — into epoch millis.
 *
 * Returns `null` on failure rather than silently substituting `Date.now()`. The
 * old helper returned "now" for unparseable input, which turned a data problem
 * into a plausible-looking wrong answer in every downstream calculation.
 */
export function parseTimestamp(value: unknown): number | null {
  if (value == null) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.getTime();
  if (typeof value === "object") {
    const maybe = value as { toDate?: () => Date; seconds?: number };
    if (typeof maybe.toDate === "function") {
      const d = maybe.toDate();
      return Number.isNaN(d.getTime()) ? null : d.getTime();
    }
    // Raw Firestore Timestamp shape, e.g. after a JSON round-trip.
    if (typeof maybe.seconds === "number") return maybe.seconds * 1000;
  }
  if (typeof value === "string") {
    const ms = new Date(value).getTime();
    return Number.isNaN(ms) ? null : ms;
  }
  return null;
}

/** The local calendar date a timestamp falls on, or null if it cannot be parsed. */
export function timestampToDateStr(value: unknown): DateStr | null {
  const ms = parseTimestamp(value);
  return ms === null ? null : toDateStr(new Date(ms));
}
