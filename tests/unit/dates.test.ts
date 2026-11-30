import { describe, it, expect } from "vitest";
import {
  addDays,
  dateRange,
  daysBetween,
  isAfter,
  isBefore,
  isDateStr,
  isSameOrBefore,
  parseTimestamp,
  startOfWeek,
  timestampToDateStr,
  toDate,
  toDateStr,
  weekOf,
  weekdayIndex,
} from "../../src/domain/dates";

describe("isDateStr", () => {
  it("accepts a well-formed local date", () => {
    expect(isDateStr("2026-11-30")).toBe(true);
    expect(isDateStr("2024-02-29")).toBe(true); // leap year
  });

  it("rejects malformed and impossible dates", () => {
    for (const bad of [
      "2026-2-01", "26-02-01", "2026/02/01", "", "today",
      "2026-13-01", "2026-00-10", "2026-02-30", "2025-02-29",
    ]) {
      expect(isDateStr(bad), bad).toBe(false);
    }
  });

  it("rejects non-strings", () => {
    expect(isDateStr(20261130)).toBe(false);
    expect(isDateStr(null)).toBe(false);
    expect(isDateStr(new Date())).toBe(false);
  });
});

describe("addDays", () => {
  it("steps forward and back", () => {
    expect(addDays("2026-11-30", 1)).toBe("2026-12-01");
    expect(addDays("2026-12-01", -1)).toBe("2026-11-30");
    expect(addDays("2026-11-30", 0)).toBe("2026-11-30");
  });

  it("crosses month and year boundaries", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2027-01-01", -1)).toBe("2026-12-31");
    expect(addDays("2026-01-31", 1)).toBe("2026-02-01");
  });

  it("handles leap days", () => {
    expect(addDays("2024-02-28", 1)).toBe("2024-02-29");
    expect(addDays("2025-02-28", 1)).toBe("2025-03-01");
  });

  it("is DST-safe: a day step is always one calendar day", () => {
    // Spring forward and fall back in both hemispheres' common transition weeks.
    for (const d of ["2026-03-28", "2026-03-29", "2026-10-24", "2026-10-25", "2026-11-01"]) {
      const next = addDays(d, 1);
      expect(daysBetween(d, next), `${d} -> ${next}`).toBe(1);
    }
  });

  it("round-trips over a long span", () => {
    expect(addDays(addDays("2026-01-01", 365), -365)).toBe("2026-01-01");
  });

  it("rejects an invalid input rather than producing a wrong date", () => {
    expect(() => addDays("not-a-date", 1)).toThrow(RangeError);
  });
});

describe("daysBetween", () => {
  it("counts calendar days in both directions", () => {
    expect(daysBetween("2026-11-30", "2026-12-01")).toBe(1);
    expect(daysBetween("2026-12-01", "2026-11-30")).toBe(-1);
    expect(daysBetween("2026-11-30", "2026-11-30")).toBe(0);
    expect(daysBetween("2026-01-01", "2026-12-31")).toBe(364);
  });

  it("is unaffected by DST transitions", () => {
    // A naive (ms difference / 86_400_000) would give 6.958… here and floor to 6.
    expect(daysBetween("2026-03-25", "2026-04-01")).toBe(7);
    expect(daysBetween("2026-10-21", "2026-10-28")).toBe(7);
  });
});

describe("comparisons", () => {
  it("order correctly", () => {
    expect(isBefore("2026-11-29", "2026-11-30")).toBe(true);
    expect(isBefore("2026-11-30", "2026-11-29")).toBe(false);
    expect(isAfter("2026-11-30", "2026-11-29")).toBe(true);
    expect(isSameOrBefore("2026-11-30", "2026-11-30")).toBe(true);
    expect(isSameOrBefore("2026-12-01", "2026-11-30")).toBe(false);
  });
});

describe("weeks start on Monday", () => {
  it("indexes weekdays from Monday", () => {
    expect(weekdayIndex("2026-11-30")).toBe(0); // Monday
    expect(weekdayIndex("2026-12-06")).toBe(6); // Sunday
  });

  it("finds the Monday of a week, including from a Sunday", () => {
    expect(startOfWeek("2026-12-02")).toBe("2026-11-30");
    expect(startOfWeek("2026-11-30")).toBe("2026-11-30");
    expect(startOfWeek("2026-12-06")).toBe("2026-11-30"); // Sunday belongs to the week before
  });

  it("builds seven consecutive days from Monday", () => {
    const week = weekOf("2026-12-03");
    expect(week).toHaveLength(7);
    expect(week[0]).toBe("2026-11-30");
    expect(week[6]).toBe("2026-12-06");
  });
});

describe("dateRange", () => {
  it("is inclusive at both ends", () => {
    expect(dateRange("2026-11-30", "2026-12-02")).toEqual([
      "2026-11-30", "2026-12-01", "2026-12-02",
    ]);
  });

  it("returns a single day for an identical range", () => {
    expect(dateRange("2026-11-30", "2026-11-30")).toEqual(["2026-11-30"]);
  });

  it("returns empty for a reversed range rather than looping forever", () => {
    expect(dateRange("2026-12-02", "2026-11-30")).toEqual([]);
  });
});

describe("toDateStr / toDate", () => {
  it("round-trips through a local Date", () => {
    expect(toDateStr(toDate("2026-11-30"))).toBe("2026-11-30");
  });

  it("uses local components, not UTC", () => {
    // 23:30 local on the 30th is the 30th, whatever UTC thinks.
    expect(toDateStr(new Date(2026, 10, 30, 23, 30))).toBe("2026-11-30");
    expect(toDateStr(new Date(2026, 10, 30, 0, 30))).toBe("2026-11-30");
  });
});

describe("parseTimestamp", () => {
  it("reads epoch millis, Dates, ISO strings and Firestore Timestamps", () => {
    expect(parseTimestamp(1764460800000)).toBe(1764460800000);
    const d = new Date(2026, 10, 30);
    expect(parseTimestamp(d)).toBe(d.getTime());
    expect(parseTimestamp("2026-11-30T00:00:00.000Z")).toBe(Date.UTC(2026, 10, 30));
    expect(parseTimestamp({ toDate: () => d })).toBe(d.getTime());
    expect(parseTimestamp({ seconds: 1764460800, nanoseconds: 0 })).toBe(1764460800000);
  });

  it("returns null rather than silently substituting now", () => {
    // The old helper returned Date.now() here, turning a data problem into a
    // plausible wrong answer in every downstream calculation.
    for (const bad of [null, undefined, "", "not a date", NaN, {}, []]) {
      expect(parseTimestamp(bad), String(bad)).toBeNull();
    }
    expect(parseTimestamp(new Date("nope"))).toBeNull();
  });

  it("maps a timestamp to its local calendar date", () => {
    expect(timestampToDateStr(new Date(2026, 10, 30, 22, 0))).toBe("2026-11-30");
    expect(timestampToDateStr("garbage")).toBeNull();
  });
});
