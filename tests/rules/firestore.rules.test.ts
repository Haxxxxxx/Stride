import { describe, it, beforeAll, afterAll, beforeEach } from "vitest";
import {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc, updateDoc, collection, getDocs } from "firebase/firestore";
import { readFileSync } from "node:fs";

/**
 * Firestore security-rules suite.
 *
 * Nothing here had ever been exercised before: the pre-handover audit ran with
 * rules disabled. Several of these tests assert the CURRENT (weak) behaviour and
 * are marked `TODO(phase-1)` — they exist so the Phase 1 rewrite has to decide
 * deliberately rather than discover the hole in production.
 *
 * Requires the Firestore emulator: `npm run emulators` (or `firebase emulators:exec`).
 */

const PROJECT_ID = "stride-rules-test";
const ALICE = "alice";
const BOB = "bob";

let testEnv: RulesTestEnvironment;

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: readFileSync("firestore.rules", "utf8"),
      host: "127.0.0.1",
      port: 8080,
    },
  });
});

afterAll(async () => {
  await testEnv?.cleanup();
});

beforeEach(async () => {
  await testEnv.clearFirestore();
});

const asAlice = () => testEnv.authenticatedContext(ALICE).firestore();
const asBob = () => testEnv.authenticatedContext(BOB).firestore();
const asAnon = () => testEnv.unauthenticatedContext().firestore();

describe("users/{uid}", () => {
  it("lets the owner read their own document", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `users/${ALICE}`), { callsign: "ALPHA" });
    });
    await assertSucceeds(getDoc(doc(asAlice(), `users/${ALICE}`)));
  });

  it("denies reading another user's document", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `users/${ALICE}`), { callsign: "ALPHA" });
    });
    await assertFails(getDoc(doc(asBob(), `users/${ALICE}`)));
  });

  it("denies all access when signed out", async () => {
    await assertFails(getDoc(doc(asAnon(), `users/${ALICE}`)));
  });

  it("denies writing another user's document", async () => {
    await assertFails(setDoc(doc(asBob(), `users/${ALICE}`), { callsign: "PWNED" }));
  });

  it("denies setting betaValidated on create", async () => {
    await assertFails(setDoc(doc(asAlice(), `users/${ALICE}`), { betaValidated: true }));
  });

  it("denies setting betaValidated on update", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `users/${ALICE}`), { callsign: "ALPHA" });
    });
    await assertFails(updateDoc(doc(asAlice(), `users/${ALICE}`), { betaValidated: true }));
  });

  // TODO(phase-1): entitlements, plan and role must move off users/{uid} and become
  // Functions-only. Today any field other than betaValidated is self-writable, so a
  // paid entitlement stored here would be forgeable by its own owner.
  it("TODO(phase-1): currently allows a user to write arbitrary fields to their own doc", async () => {
    await assertSucceeds(
      setDoc(doc(asAlice(), `users/${ALICE}`), { callsign: "ALPHA", plan: "pro", role: "coach" }),
    );
  });
});

describe("users/{uid} subcollections", () => {
  it("lets the owner write their own workout log", async () => {
    await assertSucceeds(
      setDoc(doc(asAlice(), `users/${ALICE}/workoutLogs/log1`), {
        completionType: "full",
        exercises: [],
        completedAt: new Date().toISOString(),
      }),
    );
  });

  it("rejects a workout log with an invalid completionType", async () => {
    await assertFails(
      setDoc(doc(asAlice(), `users/${ALICE}/workoutLogs/log1`), {
        completionType: "bogus",
        exercises: [],
        completedAt: new Date().toISOString(),
      }),
    );
  });

  it("denies writing another user's workout log", async () => {
    await assertFails(
      setDoc(doc(asBob(), `users/${ALICE}/workoutLogs/log1`), {
        completionType: "full",
        exercises: [],
        completedAt: new Date().toISOString(),
      }),
    );
  });

  it("denies reading another user's behaviour state", async () => {
    await assertFails(getDoc(doc(asBob(), `users/${ALICE}/behaviorState/current`)));
  });
});

describe("rateLimits", () => {
  it("allows a first write of count 1", async () => {
    await assertSucceeds(setDoc(doc(asAlice(), `users/${ALICE}/rateLimits/2026-11-30`), { count: 1 }));
  });

  it("rejects a first write that starts above 1", async () => {
    await assertFails(setDoc(doc(asAlice(), `users/${ALICE}/rateLimits/2026-11-30`), { count: 50 }));
  });

  it("rejects an increment larger than 1", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `users/${ALICE}/rateLimits/2026-11-30`), { count: 5 });
    });
    await assertFails(updateDoc(doc(asAlice(), `users/${ALICE}/rateLimits/2026-11-30`), { count: 20 }));
  });

  it("rejects going over the daily cap", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `users/${ALICE}/rateLimits/2026-11-30`), { count: 100 });
    });
    await assertFails(updateDoc(doc(asAlice(), `users/${ALICE}/rateLimits/2026-11-30`), { count: 101 }));
  });
});

describe("betaCodes", () => {
  it("denies listing beta codes", async () => {
    await assertFails(getDocs(collection(asAlice(), "betaCodes")));
  });

  it("denies re-burning a code that is already used", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "betaCodes/CODE01"), { used: true, usedBy: BOB });
    });
    await assertFails(updateDoc(doc(asAlice(), "betaCodes/CODE01"), { used: true, usedBy: ALICE }));
  });

  // TODO(phase-1): the audit recommends replacing the beta gate with a server-set
  // entitlement. Until then any signed-in user who knows a code id can burn it.
  it("TODO(phase-1): currently lets any signed-in user burn a known unused code", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "betaCodes/CODE01"), { used: false });
    });
    await assertSucceeds(updateDoc(doc(asAlice(), "betaCodes/CODE01"), { used: true, usedBy: ALICE }));
  });
});

describe("challenges", () => {
  it("denies creating a challenge attributed to someone else", async () => {
    await assertFails(setDoc(doc(asAlice(), "challenges/c1"), { createdBy: BOB, title: "x" }));
  });

  it("denies editing a challenge you did not create", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "challenges/c1"), { createdBy: BOB, participantCount: 0 });
    });
    await assertFails(updateDoc(doc(asAlice(), "challenges/c1"), { title: "hijacked" }));
  });

  it("denies writing another user's participant record", async () => {
    await assertFails(
      setDoc(doc(asBob(), "challenges/c1/participants/" + ALICE), { progress: 100 }),
    );
  });

  it("rejects out-of-range progress", async () => {
    await assertFails(
      setDoc(doc(asAlice(), `challenges/c1/participants/${ALICE}`), { progress: 500 }),
    );
  });

  // TODO(phase-1): challenge progress is self-reported and counters are client-written.
  // Both must become Functions-only, computed from workout logs.
  it("TODO(phase-1): currently lets a participant self-report 100% progress", async () => {
    await assertSucceeds(
      setDoc(doc(asAlice(), `challenges/c1/participants/${ALICE}`), { progress: 100 }),
    );
  });

  it("TODO(phase-1): currently lets any user bump another user's challenge counter", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "challenges/c1"), { createdBy: BOB, participantCount: 0 });
    });
    await assertSucceeds(updateDoc(doc(asAlice(), "challenges/c1"), { participantCount: 1 }));
  });
});

describe("squads", () => {
  it("denies creating a squad attributed to someone else", async () => {
    await assertFails(setDoc(doc(asAlice(), "squads/s1"), { createdBy: BOB, name: "x" }));
  });

  it("denies deleting a squad you did not create", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "squads/s1"), { createdBy: BOB, memberCount: 1 });
    });
    await assertFails(updateDoc(doc(asAlice(), "squads/s1"), { name: "hijacked" }));
  });

  it("denies writing another user's membership record", async () => {
    await assertFails(setDoc(doc(asBob(), `squads/s1/members/${ALICE}`), { role: "member" }));
  });

  // TODO(phase-1): joining must verify the invite code server-side and the role must
  // not be self-assignable.
  it("TODO(phase-1): currently lets a user join any squad as leader without a code", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "squads/s1"), { createdBy: BOB, code: "SQD-SECRET" });
    });
    await assertSucceeds(
      setDoc(doc(asAlice(), `squads/s1/members/${ALICE}`), { role: "leader", shareProgress: true }),
    );
  });
});

describe("admin-only collections", () => {
  it("denies all client access to walletIndex (removed) and _rateLimit", async () => {
    await assertFails(getDoc(doc(asAlice(), "_rateLimit/x")));
    await assertFails(setDoc(doc(asAlice(), "_rateLimit/x"), { n: 1 }));
  });

  it("denies client writes to platformStats", async () => {
    await assertFails(setDoc(doc(asAlice(), "platformStats/global"), { users: 999999 }));
  });
});
