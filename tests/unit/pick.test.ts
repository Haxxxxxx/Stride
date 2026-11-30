import { describe, it, expect } from "vitest";
import { pickRandom, pickRandomOr, pickRandomAvoiding } from "../../src/app/utils/pick";

describe("pickRandom", () => {
  it("returns undefined for an empty array", () => {
    expect(pickRandom([])).toBeUndefined();
  });

  it("always returns a member of the array", () => {
    const items = ["a", "b", "c"];
    for (let i = 0; i < 200; i++) expect(items).toContain(pickRandom(items));
  });
});

describe("pickRandomOr", () => {
  it("falls back when the array is empty", () => {
    expect(pickRandomOr([], "fallback")).toBe("fallback");
  });

  it("never returns the fallback for a non-empty array", () => {
    for (let i = 0; i < 100; i++) expect(pickRandomOr(["only"], "fallback")).toBe("only");
  });
});

describe("pickRandomAvoiding", () => {
  it("returns undefined for an empty array", () => {
    expect(pickRandomAvoiding([], 0)).toBeUndefined();
  });

  it("returns the single element even when it is the avoided index", () => {
    expect(pickRandomAvoiding(["only"], 0)).toEqual({ value: "only", index: 0 });
  });

  it("never repeats the avoided index", () => {
    const items = ["a", "b", "c", "d"];
    for (let i = 0; i < 400; i++) {
      const picked = pickRandomAvoiding(items, 2);
      expect(picked?.index).not.toBe(2);
      expect(picked?.value).toBe(items[picked!.index]);
    }
  });

  it("treats an out-of-range avoid index as no constraint", () => {
    const items = ["a", "b"];
    const seen = new Set<number>();
    for (let i = 0; i < 200; i++) seen.add(pickRandomAvoiding(items, -1)!.index);
    expect(seen).toEqual(new Set([0, 1]));
  });
});
