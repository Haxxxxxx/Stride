import { describe, it, expect, vi } from "vitest";

// firestore.ts pulls in the Firebase SDK at import time; stub it so the pure
// helper can be tested without a live app or emulator.
vi.mock("../../src/services/firebase", () => ({
  db: {},
  auth: { currentUser: null, onAuthStateChanged: () => () => {} },
  appCheck: null,
}));

const { stripUndefined } = await import("../../src/services/firestore");

/**
 * Regression lock for the onboarding blocker.
 *
 * Onboarding failed at program generation for every goal except fat loss:
 * the personalization payload was built with `goalWeight: undefined`, and object
 * spread preserves an explicit `undefined` key, which the Firestore SDK rejects
 * (the app deliberately does not enable `ignoreUndefinedProperties`).
 */
describe("stripUndefined", () => {
  it("drops keys whose value is undefined", () => {
    const out = stripUndefined({ a: 1, goalWeight: undefined, b: "x" });
    expect(out).toEqual({ a: 1, b: "x" });
    expect("goalWeight" in out).toBe(false);
  });

  it("drops an undefined key introduced by object spread", () => {
    const partial = { goalWeight: undefined as { value: string } | undefined };
    const payload = { ...partial, selectedAgent: "atlas" };
    expect("goalWeight" in payload).toBe(true); // the trap: spread keeps the key
    expect("goalWeight" in stripUndefined(payload)).toBe(false);
  });

  it("keeps null, zero, empty string and false", () => {
    const out = stripUndefined({ a: null, b: 0, c: "", d: false });
    expect(out).toEqual({ a: null, b: 0, c: "", d: false });
  });

  it("recurses into nested objects and arrays", () => {
    const out = stripUndefined({
      profile: { height: { value: "180", unit: "cm" }, goalWeight: undefined },
      weeks: [{ n: 1, note: undefined }, { n: 2, note: "x" }],
    });
    expect(out).toEqual({
      profile: { height: { value: "180", unit: "cm" } },
      weeks: [{ n: 1 }, { n: 2, note: "x" }],
    });
  });

  it("leaves non-plain objects untouched so sentinels survive", () => {
    class FieldValueLike {
      constructor(public kind: string) {}
    }
    const sentinel = new FieldValueLike("serverTimestamp");
    const date = new Date("2026-01-01T00:00:00Z");
    const out = stripUndefined({ createdAt: sentinel, when: date });
    expect(out.createdAt).toBe(sentinel);
    expect(out.when).toBe(date);
  });

  it("passes primitives through unchanged", () => {
    expect(stripUndefined(5)).toBe(5);
    expect(stripUndefined("x")).toBe("x");
    expect(stripUndefined(null)).toBe(null);
  });
});
