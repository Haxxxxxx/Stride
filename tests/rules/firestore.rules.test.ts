import { describe, it, beforeAll, afterAll, beforeEach } from "vitest";
import { assertSucceeds, assertFails } from "@firebase/rules-unit-testing";
import {
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  collection,
} from "firebase/firestore";
import {
  setupEnv,
  env,
  seed,
  asMember,
  asOtherMember,
  asLapsed,
  asCoach,
  asOtherCoach,
  asOrganizer,
  asAdmin,
  asAnon,
  sessionDoc,
  logDoc,
  MEMBER,
  LAPSED,
  COACH,
  ORGANIZER,
  ADMIN,
  COACH_ID,
  OTHER_COACH_ID,
} from "./helpers";
import { USER_PROTECTED_FIELDS, SESSION_PROTECTED_FIELDS } from "../../src/domain/model";

/**
 * Phase 1 security-rules suite.
 *
 * The acceptance criterion for Phase 1 is that these tests prove a member cannot
 * write role, entitlement, balance, scores, counters, or another member's data.
 * Each of those has its own describe block below.
 *
 * Needs the Firestore emulator:
 *   npx firebase emulators:exec --only firestore --project stride-rules-test "npm run test:rules"
 */

beforeAll(async () => {
  await setupEnv();
});

afterAll(async () => {
  await env()?.cleanup();
});

beforeEach(async () => {
  await env().clearFirestore();
  await seed();
});

// ─────────────────────────────────────────────────────────────────────────────
// 1. A member cannot write a role
// ─────────────────────────────────────────────────────────────────────────────

describe("invariant: a member cannot grant themselves a role", () => {
  it("rejects writing `role` to their own user document", async () => {
    await assertFails(updateDoc(doc(asMember(), `users/${MEMBER}`), { role: "admin" }));
  });

  it("rejects writing `roles` to their own user document", async () => {
    await assertFails(updateDoc(doc(asMember(), `users/${MEMBER}`), { roles: ["admin"] }));
  });

  it("rejects smuggling a role in on create", async () => {
    await env().clearFirestore();
    await assertFails(setDoc(doc(asMember(), `users/${MEMBER}`), { callsign: "X", role: "coach" }));
  });

  it("rejects reassigning themselves to another coach", async () => {
    await assertFails(updateDoc(doc(asMember(), `users/${MEMBER}`), { coachId: OTHER_COACH_ID }));
  });

  it("rejects every protected field individually", async () => {
    // Drives the list straight off the domain model, so a new protected field
    // cannot be added without a rule to match.
    for (const field of USER_PROTECTED_FIELDS) {
      await assertFails(updateDoc(doc(asMember(), `users/${MEMBER}`), { [field]: "x" }));
    }
  });

  it("still allows an ordinary profile edit", async () => {
    await assertSucceeds(
      updateDoc(doc(asMember(), `users/${MEMBER}`), { callsign: "ALICE", bio: "hello" }),
    );
  });

  it("treats a missing role claim as member, not as staff", async () => {
    // A member has no `role` claim at all; they must not inherit coach powers.
    await assertFails(setDoc(doc(asMember(), "exercises/ex-new"), { name: "Swing" }));
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. A member cannot write an entitlement or a balance
// ─────────────────────────────────────────────────────────────────────────────

describe("invariant: entitlements and AI balance are Functions-only", () => {
  it("lets a member read their own entitlement", async () => {
    await assertSucceeds(getDoc(doc(asMember(), `entitlements/${MEMBER}`)));
  });

  it("denies reading another member's entitlement", async () => {
    await assertFails(getDoc(doc(asOtherMember(), `entitlements/${MEMBER}`)));
  });

  it("denies creating an entitlement", async () => {
    await env().clearFirestore();
    await assertFails(
      setDoc(doc(asMember(), `entitlements/${MEMBER}`), {
        plan: "active",
        aiBalance: 99999,
        aiBalanceUnit: "credits",
      }),
    );
  });

  it("denies topping up their own AI balance", async () => {
    await assertFails(updateDoc(doc(asMember(), `entitlements/${MEMBER}`), { aiBalance: 99999 }));
  });

  it("denies upgrading their own plan", async () => {
    await assertFails(updateDoc(doc(asLapsed(), `entitlements/${LAPSED}`), { plan: "active" }));
  });

  it("denies extending their own trial", async () => {
    await assertFails(
      updateDoc(doc(asMember(), `entitlements/${MEMBER}`), { trialEndsAt: "2099-01-01" }),
    );
  });

  it("denies deleting an entitlement to escape past_due", async () => {
    await assertFails(deleteDoc(doc(asMember(), `entitlements/${MEMBER}`)));
  });

  it("denies even an admin client-side write (Functions use the Admin SDK)", async () => {
    await assertFails(updateDoc(doc(asAdmin(), `entitlements/${MEMBER}`), { aiBalance: 1 }));
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. A member cannot write scores
// ─────────────────────────────────────────────────────────────────────────────

describe("invariant: derived scores are read-only", () => {
  it("lets a member read their own scores", async () => {
    await assertSucceeds(getDoc(doc(asMember(), `users/${MEMBER}/derived/scores`)));
  });

  it("denies writing their own scores", async () => {
    await assertFails(
      setDoc(doc(asMember(), `users/${MEMBER}/derived/scores`), { alignmentScore: 100 }),
    );
  });

  it("denies updating a single score field", async () => {
    await assertFails(
      updateDoc(doc(asMember(), `users/${MEMBER}/derived/scores`), { streakDays: 999 }),
    );
  });

  it("denies writing score-like fields onto the user document", async () => {
    for (const field of ["streakDays", "alignmentScore", "consistency", "totalWorkoutsCompleted"]) {
      await assertFails(updateDoc(doc(asMember(), `users/${MEMBER}`), { [field]: 999 }));
    }
  });

  it("denies writing derived fields onto a session", async () => {
    for (const field of SESSION_PROTECTED_FIELDS) {
      await assertFails(
        setDoc(doc(asMember(), `users/${MEMBER}/sessions/s-new`), sessionDoc({ [field]: 1 })),
      );
    }
  });

  it("denies another member reading these scores", async () => {
    await assertFails(getDoc(doc(asOtherMember(), `users/${MEMBER}/derived/scores`)));
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. A member cannot write counters
// ─────────────────────────────────────────────────────────────────────────────

describe("invariant: counters are server-maintained", () => {
  it("denies bumping a squad memberCount", async () => {
    await assertFails(updateDoc(doc(asMember(), "squads/squad-1"), { memberCount: 99 }));
  });

  it("denies bumping a challenge participantCount", async () => {
    await assertFails(updateDoc(doc(asMember(), "challenges/ch-1"), { participantCount: 99 }));
  });

  it("denies bumping an event attendeeCount", async () => {
    await assertFails(updateDoc(doc(asMember(), "events/ev-1"), { attendeeCount: 99 }));
  });

  it("denies a coach editing the counter on their own challenge", async () => {
    await assertFails(updateDoc(doc(asCoach(), "challenges/ch-1"), { participantCount: 0 }));
  });

  it("denies an organizer editing the counter on their own event", async () => {
    await assertFails(updateDoc(doc(asOrganizer(), "events/ev-1"), { attendeeCount: 0 }));
  });

  it("denies creating a challenge that starts with a non-zero count", async () => {
    await assertFails(
      setDoc(doc(asCoach(), "challenges/ch-new"), {
        title: "Fake",
        targetType: "consistency",
        target: 1,
        startDate: "2026-12-01",
        endDate: "2026-12-31",
        createdBy: COACH,
        participantCount: 500,
      }),
    );
  });

  it("still lets a coach edit the rest of their challenge", async () => {
    await assertSucceeds(updateDoc(doc(asCoach(), "challenges/ch-1"), { title: "30 Days v2" }));
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. A member cannot touch another member's data
// ─────────────────────────────────────────────────────────────────────────────

describe("invariant: a member is sealed inside their own data", () => {
  it("denies reading another member's profile", async () => {
    await assertFails(getDoc(doc(asOtherMember(), `users/${MEMBER}`)));
  });

  it("denies writing another member's profile", async () => {
    await assertFails(updateDoc(doc(asOtherMember(), `users/${MEMBER}`), { bio: "pwned" }));
  });

  it("denies reading another member's sessions", async () => {
    await assertFails(getDoc(doc(asOtherMember(), `users/${MEMBER}/sessions/s1`)));
  });

  it("denies writing another member's session", async () => {
    await assertFails(
      setDoc(doc(asOtherMember(), `users/${MEMBER}/sessions/s-new`), sessionDoc()),
    );
  });

  it("denies reading another member's logs", async () => {
    await assertFails(getDoc(doc(asOtherMember(), `users/${MEMBER}/logs/l1`)));
  });

  it("denies writing another member's log", async () => {
    await assertFails(setDoc(doc(asOtherMember(), `users/${MEMBER}/logs/l-new`), logDoc()));
  });

  it("denies reading another member's AI proposals", async () => {
    await assertFails(getDoc(doc(asOtherMember(), `users/${MEMBER}/aiProposals/p1`)));
  });

  it("denies resolving another member's AI proposal", async () => {
    await assertFails(
      updateDoc(doc(asOtherMember(), `users/${MEMBER}/aiProposals/p1`), { status: "applied" }),
    );
  });

  it("denies reading another member's notifications and settings", async () => {
    await assertFails(getDoc(doc(asOtherMember(), `users/${MEMBER}/notifications/n1`)));
    await assertFails(getDoc(doc(asOtherMember(), `users/${MEMBER}/settings/main`)));
  });

  it("denies listing all users", async () => {
    await assertFails(getDocs(collection(asMember(), "users")));
  });

  it("denies every read and write when signed out", async () => {
    await assertFails(getDoc(doc(asAnon(), `users/${MEMBER}`)));
    await assertFails(getDoc(doc(asAnon(), `entitlements/${MEMBER}`)));
    await assertFails(getDoc(doc(asAnon(), "challenges/ch-1")));
    await assertFails(setDoc(doc(asAnon(), `users/${MEMBER}`), { bio: "x" }));
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Entitlement gate — the hole the old rules had
// ─────────────────────────────────────────────────────────────────────────────

describe("entitlement gate on training content", () => {
  it("lets an entitled member read and write their own sessions", async () => {
    await assertSucceeds(
      setDoc(doc(asMember(), `users/${MEMBER}/sessions/s-new`), sessionDoc()),
    );
    await assertSucceeds(getDoc(doc(asMember(), `users/${MEMBER}/sessions/s-new`)));
  });

  it("denies a lapsed member reading their sessions", async () => {
    await assertFails(getDoc(doc(asLapsed(), `users/${LAPSED}/sessions/s1`)));
  });

  it("denies a lapsed member writing a session", async () => {
    await assertFails(setDoc(doc(asLapsed(), `users/${LAPSED}/sessions/s-new`), sessionDoc()));
  });

  it("denies a lapsed member logging a workout", async () => {
    await assertFails(setDoc(doc(asLapsed(), `users/${LAPSED}/logs/l-new`), logDoc()));
  });

  it("denies a member with no entitlement document at all", async () => {
    await env().clearFirestore();
    await assertFails(setDoc(doc(asMember(), `users/${MEMBER}/sessions/s-new`), sessionDoc()));
  });

  it("still lets a lapsed member read their own profile and plan, so they can renew", async () => {
    await assertSucceeds(getDoc(doc(asLapsed(), `users/${LAPSED}`)));
    await assertSucceeds(getDoc(doc(asLapsed(), `entitlements/${LAPSED}`)));
  });

  it("still lets a lapsed member edit their profile", async () => {
    await assertSucceeds(updateDoc(doc(asLapsed(), `users/${LAPSED}`), { bio: "still here" }));
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Sessions and logs
// ─────────────────────────────────────────────────────────────────────────────

describe("sessions", () => {
  it("rejects an unknown status", async () => {
    await assertFails(
      setDoc(doc(asMember(), `users/${MEMBER}/sessions/s-new`), sessionDoc({ status: "invented" })),
    );
  });

  it("accepts every documented status", async () => {
    for (const status of ["planned", "done", "partial", "skipped", "moved"]) {
      await assertSucceeds(
        setDoc(doc(asMember(), `users/${MEMBER}/sessions/s-${status}`), sessionDoc({ status })),
      );
    }
  });

  it("requires a date, because the calendar hangs off it", async () => {
    await assertFails(
      setDoc(doc(asMember(), `users/${MEMBER}/sessions/s-new`), { status: "planned", name: "x", blocks: [] }),
    );
  });

  it("rejects a non-string date", async () => {
    await assertFails(
      setDoc(doc(asMember(), `users/${MEMBER}/sessions/s-new`), sessionDoc({ date: 20261201 })),
    );
  });

  it("lets a member reschedule their own session", async () => {
    await setDoc(doc(asMember(), `users/${MEMBER}/sessions/s-new`), sessionDoc());
    await assertSucceeds(
      updateDoc(doc(asMember(), `users/${MEMBER}/sessions/s-new`), { date: "2026-12-09" }),
    );
  });
});

describe("logs are append-only", () => {
  it("lets a member create and update their own log", async () => {
    await assertSucceeds(setDoc(doc(asMember(), `users/${MEMBER}/logs/l-new`), logDoc()));
    await assertSucceeds(
      updateDoc(doc(asMember(), `users/${MEMBER}/logs/l-new`), { endedAt: new Date() }),
    );
  });

  it("denies deleting a log, so scores stay reproducible", async () => {
    await setDoc(doc(asMember(), `users/${MEMBER}/logs/l-new`), logDoc());
    await assertFails(deleteDoc(doc(asMember(), `users/${MEMBER}/logs/l-new`)));
  });

  it("denies repointing a log at a different session", async () => {
    await setDoc(doc(asMember(), `users/${MEMBER}/logs/l-new`), logDoc({ sessionId: "s1" }));
    await assertFails(
      updateDoc(doc(asMember(), `users/${MEMBER}/logs/l-new`), { sessionId: "s2" }),
    );
  });

  it("requires a sets list", async () => {
    await assertFails(
      setDoc(doc(asMember(), `users/${MEMBER}/logs/l-new`), { sessionId: "s1", startedAt: new Date() }),
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// AI proposals — propose then confirm
// ─────────────────────────────────────────────────────────────────────────────

describe("AI proposals", () => {
  it("denies a member authoring a proposal", async () => {
    await assertFails(
      setDoc(doc(asMember(), `users/${MEMBER}/aiProposals/forged`), {
        tool: "grantEverything",
        args: {},
        summary: "x",
        before: {},
        after: {},
        status: "pending",
      }),
    );
  });

  it("lets a member accept a pending proposal", async () => {
    await assertSucceeds(
      updateDoc(doc(asMember(), `users/${MEMBER}/aiProposals/p1`), {
        status: "applied",
        resolvedAt: new Date(),
      }),
    );
  });

  it("lets a member reject a pending proposal", async () => {
    await assertSucceeds(
      updateDoc(doc(asMember(), `users/${MEMBER}/aiProposals/p1`), { status: "rejected" }),
    );
  });

  it("denies setting a status outside the member's two choices", async () => {
    await assertFails(
      updateDoc(doc(asMember(), `users/${MEMBER}/aiProposals/p1`), { status: "pending" }),
    );
    await assertFails(
      updateDoc(doc(asMember(), `users/${MEMBER}/aiProposals/p1`), { status: "expired" }),
    );
  });

  it("denies editing the proposal's content while resolving it", async () => {
    await assertFails(
      updateDoc(doc(asMember(), `users/${MEMBER}/aiProposals/p1`), {
        status: "applied",
        after: { everything: "mine" },
      }),
    );
  });

  it("denies re-resolving an already resolved proposal", async () => {
    await updateDoc(doc(asMember(), `users/${MEMBER}/aiProposals/p1`), { status: "applied" });
    await assertFails(
      updateDoc(doc(asMember(), `users/${MEMBER}/aiProposals/p1`), { status: "rejected" }),
    );
  });

  it("denies deleting a proposal, so the audit trail survives", async () => {
    await assertFails(deleteDoc(doc(asMember(), `users/${MEMBER}/aiProposals/p1`)));
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Coaches and templates
// ─────────────────────────────────────────────────────────────────────────────

describe("coaches and templates", () => {
  it("lets any signed-in user read a coach document (voice and labels)", async () => {
    await assertSucceeds(getDoc(doc(asMember(), `coaches/${COACH_ID}`)));
  });

  it("lets a coach edit their own coach document", async () => {
    await assertSucceeds(
      updateDoc(doc(asCoach(), `coaches/${COACH_ID}`), { memberNickname: "operator" }),
    );
  });

  it("denies a coach editing another coach's document", async () => {
    await assertFails(
      updateDoc(doc(asOtherCoach(), `coaches/${COACH_ID}`), { memberNickname: "hijacked" }),
    );
  });

  it("denies a member editing a coach document", async () => {
    await assertFails(
      updateDoc(doc(asMember(), `coaches/${COACH_ID}`), { memberNickname: "hijacked" }),
    );
  });

  it("lets a member read a published template from their own coach", async () => {
    await assertSucceeds(getDoc(doc(asMember(), `coaches/${COACH_ID}/templates/published-tpl`)));
  });

  it("denies a member reading a draft template", async () => {
    await assertFails(getDoc(doc(asMember(), `coaches/${COACH_ID}/templates/draft-tpl`)));
  });

  it("denies a member reading another coach's templates", async () => {
    await env().withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `coaches/${OTHER_COACH_ID}/templates/t1`), {
        name: "Theirs",
        durationDays: 7,
        sessions: [],
        published: true,
        createdAt: new Date(),
      });
    });
    await assertFails(getDoc(doc(asMember(), `coaches/${OTHER_COACH_ID}/templates/t1`)));
  });

  it("denies a member writing a template", async () => {
    await assertFails(
      setDoc(doc(asMember(), `coaches/${COACH_ID}/templates/forged`), {
        name: "Mine now",
        durationDays: 1,
        sessions: [],
        published: true,
      }),
    );
  });

  it("lets a coach author and publish their own template", async () => {
    await assertSucceeds(
      setDoc(doc(asCoach(), `coaches/${COACH_ID}/templates/new-tpl`), {
        name: "Cycle 2",
        durationDays: 28,
        sessions: [],
        published: false,
        createdAt: new Date(),
      }),
    );
  });

  it("denies a coach writing into another coach's template collection", async () => {
    await assertFails(
      setDoc(doc(asOtherCoach(), `coaches/${COACH_ID}/templates/intruder`), {
        name: "x",
        durationDays: 1,
        sessions: [],
        published: true,
      }),
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Coach access to their own members
// ─────────────────────────────────────────────────────────────────────────────

describe("coach access is scoped to their own members", () => {
  it("lets a coach read a member assigned to them", async () => {
    await assertSucceeds(getDoc(doc(asCoach(), `users/${MEMBER}`)));
  });

  it("denies another coach reading that member", async () => {
    await assertFails(getDoc(doc(asOtherCoach(), `users/${MEMBER}`)));
  });

  it("lets a coach read their member's sessions and scores", async () => {
    await env().withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `users/${MEMBER}/sessions/s1`), sessionDoc());
    });
    await assertSucceeds(getDoc(doc(asCoach(), `users/${MEMBER}/sessions/s1`)));
    await assertSucceeds(getDoc(doc(asCoach(), `users/${MEMBER}/derived/scores`)));
  });

  it("denies a coach writing a member's session", async () => {
    // Coaches change programming through templates, never by reaching into a
    // member's calendar directly.
    await assertFails(
      setDoc(doc(asCoach(), `users/${MEMBER}/sessions/s-coach`), sessionDoc()),
    );
  });

  it("denies a coach writing a member's profile", async () => {
    await assertFails(updateDoc(doc(asCoach(), `users/${MEMBER}`), { bio: "coach wrote this" }));
  });

  it("denies a coach reading another coach's member's scores", async () => {
    await assertFails(getDoc(doc(asOtherCoach(), `users/${MEMBER}/derived/scores`)));
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Exercise library
// ─────────────────────────────────────────────────────────────────────────────

describe("exercise library", () => {
  it("is readable by any signed-in user", async () => {
    await assertSucceeds(getDoc(doc(asMember(), "exercises/ex-1")));
  });

  it("is not readable when signed out", async () => {
    await assertFails(getDoc(doc(asAnon(), "exercises/ex-1")));
  });

  it("denies a member writing to it", async () => {
    await assertFails(setDoc(doc(asMember(), "exercises/ex-1"), { name: "Fake" }));
  });

  it("lets a coach write to it", async () => {
    await assertSucceeds(
      setDoc(doc(asCoach(), "exercises/ex-1"), {
        name: "Kettlebell Swing",
        equipment: "kettlebell",
        unilateral: false,
        timed: false,
        loadStepKg: 4,
        createdAt: new Date(),
      }),
    );
  });

  it("lets an admin write to it", async () => {
    await assertSucceeds(setDoc(doc(asAdmin(), "exercises/ex-2"), { name: "Turkish Get-Up" }));
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Squads
// ─────────────────────────────────────────────────────────────────────────────

describe("squads", () => {
  it("lets a member read a squad they belong to", async () => {
    await assertSucceeds(getDoc(doc(asMember(), "squads/squad-1")));
  });

  it("denies reading a squad they do not belong to, so codes cannot be harvested", async () => {
    await assertFails(getDoc(doc(asMember(), "squads/squad-2")));
  });

  it("denies listing all squads", async () => {
    await assertFails(getDocs(collection(asMember(), "squads")));
  });

  it("denies self-joining a squad without the invite code callable", async () => {
    await assertFails(
      setDoc(doc(asMember(), `squads/squad-2/members/${MEMBER}`), {
        role: "member",
        shareProgress: true,
        joinedAt: new Date(),
      }),
    );
  });

  it("denies a member promoting themselves to leader", async () => {
    await assertFails(
      updateDoc(doc(asMember(), `squads/squad-1/members/${MEMBER}`), { role: "leader" }),
    );
  });

  it("lets a member toggle only their own shareProgress", async () => {
    await assertSucceeds(
      updateDoc(doc(asMember(), `squads/squad-1/members/${MEMBER}`), { shareProgress: false }),
    );
  });

  it("denies editing another member's squad membership", async () => {
    await assertFails(
      updateDoc(doc(asOtherMember(), `squads/squad-1/members/${MEMBER}`), { shareProgress: false }),
    );
  });

  it("denies a member renaming the squad", async () => {
    await assertFails(updateDoc(doc(asMember(), "squads/squad-1"), { name: "Mine" }));
  });

  it("denies a leader rewriting the invite code or the counter", async () => {
    await assertFails(updateDoc(doc(asCoach(), "squads/squad-1"), { code: "SQD-NEW" }));
    await assertFails(updateDoc(doc(asCoach(), "squads/squad-1"), { memberCount: 0 }));
  });

  it("lets a leader rename their squad", async () => {
    await assertSucceeds(updateDoc(doc(asCoach(), "squads/squad-1"), { name: "Dawn Crew" }));
  });

  it("denies a member deleting a squad", async () => {
    await assertFails(deleteDoc(doc(asMember(), "squads/squad-1")));
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Challenges
// ─────────────────────────────────────────────────────────────────────────────

describe("challenges", () => {
  it("denies a member creating a challenge", async () => {
    await assertFails(
      setDoc(doc(asMember(), "challenges/ch-new"), {
        title: "Mine",
        targetType: "consistency",
        target: 1,
        startDate: "2026-12-01",
        endDate: "2026-12-31",
        createdBy: MEMBER,
        participantCount: 0,
      }),
    );
  });

  it("denies a member featuring a challenge", async () => {
    await assertFails(updateDoc(doc(asMember(), "challenges/ch-1"), { featured: true }));
  });

  it("lets a coach create a challenge", async () => {
    await assertSucceeds(
      setDoc(doc(asCoach(), "challenges/ch-new"), {
        title: "December Grind",
        targetType: "consistency",
        target: 20,
        startDate: "2026-12-01",
        endDate: "2026-12-31",
        createdBy: COACH,
        participantCount: 0,
        createdAt: new Date(),
      }),
    );
  });

  it("denies creating a challenge attributed to someone else", async () => {
    await assertFails(
      setDoc(doc(asCoach(), "challenges/ch-new"), {
        title: "x",
        targetType: "consistency",
        target: 1,
        startDate: "2026-12-01",
        endDate: "2026-12-31",
        createdBy: ADMIN,
        participantCount: 0,
      }),
    );
  });

  it("denies a coach editing a challenge they did not create", async () => {
    await assertFails(updateDoc(doc(asOtherCoach(), "challenges/ch-1"), { title: "Hijacked" }));
  });

  it("lets a member join with zero progress", async () => {
    await assertSucceeds(
      setDoc(doc(asMember(), `challenges/ch-1/participants/${MEMBER}`), {
        progress: 0,
        shareProgress: true,
        joinedAt: new Date(),
      }),
    );
  });

  it("denies joining with progress already on the clock", async () => {
    await assertFails(
      setDoc(doc(asMember(), `challenges/ch-1/participants/${MEMBER}`), {
        progress: 100,
        shareProgress: true,
      }),
    );
  });

  it("denies self-reporting progress after joining", async () => {
    await setDoc(doc(asMember(), `challenges/ch-1/participants/${MEMBER}`), {
      progress: 0,
      shareProgress: true,
      joinedAt: new Date(),
    });
    await assertFails(
      updateDoc(doc(asMember(), `challenges/ch-1/participants/${MEMBER}`), { progress: 100 }),
    );
  });

  it("denies writing another member's participation", async () => {
    await assertFails(
      setDoc(doc(asOtherMember(), `challenges/ch-1/participants/${MEMBER}`), { progress: 0 }),
    );
  });

  it("lets a member leave", async () => {
    await setDoc(doc(asMember(), `challenges/ch-1/participants/${MEMBER}`), {
      progress: 0,
      shareProgress: true,
      joinedAt: new Date(),
    });
    await assertSucceeds(deleteDoc(doc(asMember(), `challenges/ch-1/participants/${MEMBER}`)));
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Events
// ─────────────────────────────────────────────────────────────────────────────

describe("events", () => {
  it("lets any signed-in user see events", async () => {
    await assertSucceeds(getDoc(doc(asMember(), "events/ev-1")));
  });

  it("denies a member creating an event", async () => {
    await assertFails(
      setDoc(doc(asMember(), "events/ev-new"), {
        title: "Mine",
        startsAt: "2026-12-20T10:00:00Z",
        location: "Somewhere",
        createdBy: MEMBER,
        attendeeCount: 0,
      }),
    );
  });

  it("lets an organizer create an event", async () => {
    await assertSucceeds(
      setDoc(doc(asOrganizer(), "events/ev-new"), {
        title: "Winter Meet",
        startsAt: "2026-12-20T10:00:00Z",
        location: "The Park",
        createdBy: ORGANIZER,
        attendeeCount: 0,
        createdAt: new Date(),
      }),
    );
  });

  it("lets a coach create an event, since a coach is also an organizer", async () => {
    await assertSucceeds(
      setDoc(doc(asCoach(), "events/ev-coach"), {
        title: "Coach Session",
        startsAt: "2026-12-21T10:00:00Z",
        location: "Gym",
        createdBy: COACH,
        attendeeCount: 0,
        createdAt: new Date(),
      }),
    );
  });

  it("denies an organizer editing an event they did not create", async () => {
    await env().withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "events/ev-other"), {
        title: "Theirs",
        startsAt: "2026-12-22T10:00:00Z",
        location: "x",
        createdBy: ADMIN,
        attendeeCount: 0,
      });
    });
    await assertFails(updateDoc(doc(asOrganizer(), "events/ev-other"), { title: "Mine" }));
  });

  it("lets a member RSVP for themselves", async () => {
    for (const rsvp of ["going", "maybe", "declined"]) {
      await assertSucceeds(
        setDoc(doc(asMember(), `events/ev-1/attendees/${MEMBER}`), {
          rsvp,
          respondedAt: new Date(),
        }),
      );
    }
  });

  it("rejects an invented RSVP value", async () => {
    await assertFails(
      setDoc(doc(asMember(), `events/ev-1/attendees/${MEMBER}`), { rsvp: "definitely" }),
    );
  });

  it("denies RSVPing on another member's behalf", async () => {
    await assertFails(
      setDoc(doc(asOtherMember(), `events/ev-1/attendees/${MEMBER}`), { rsvp: "going" }),
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Server-only collections and the catch-all
// ─────────────────────────────────────────────────────────────────────────────

describe("server-only collections", () => {
  it("denies all client access to beta codes, including reads", async () => {
    await assertFails(getDoc(doc(asMember(), "betaCodes/CODE01")));
    await assertFails(getDocs(collection(asMember(), "betaCodes")));
    await assertFails(updateDoc(doc(asMember(), "betaCodes/CODE01"), { used: true }));
    await assertFails(getDoc(doc(asAdmin(), "betaCodes/CODE01")));
  });

  it("denies all client access to rate limits, AI usage and migrations", async () => {
    for (const path of ["_rateLimit/x", "aiUsage/x", "migrations/x"]) {
      await assertFails(getDoc(doc(asMember(), path)));
      await assertFails(setDoc(doc(asMember(), path), { n: 1 }));
      await assertFails(setDoc(doc(asAdmin(), path), { n: 1 }));
    }
  });

  it("lets anyone read platform stats but nobody write them", async () => {
    await assertSucceeds(getDoc(doc(asAnon(), "platformStats/global")));
    await assertFails(updateDoc(doc(asMember(), "platformStats/global"), { members: 999999 }));
    await assertFails(updateDoc(doc(asAdmin(), "platformStats/global"), { members: 999999 }));
  });

  it("denies the legacy wallet index, which no longer exists", async () => {
    await assertFails(getDoc(doc(asMember(), "walletIndex/abc")));
    await assertFails(setDoc(doc(asMember(), "walletIndex/abc"), { uid: MEMBER }));
  });
});

describe("default deny", () => {
  it("refuses a collection nobody wrote a rule for", async () => {
    for (const ctx of [asMember(), asCoach(), asAdmin(), asAnon()]) {
      await assertFails(getDoc(doc(ctx, "somethingNobodyPlanned/x")));
      await assertFails(setDoc(doc(ctx, "somethingNobodyPlanned/x"), { a: 1 }));
    }
  });

  it("refuses an unplanned subcollection under a user", async () => {
    await assertFails(getDoc(doc(asMember(), `users/${MEMBER}/secretStuff/x`)));
    await assertFails(setDoc(doc(asMember(), `users/${MEMBER}/secretStuff/x`), { a: 1 }));
  });

  it("refuses the legacy collections the old model used", async () => {
    for (const path of [
      `users/${MEMBER}/programs/p1`,
      `users/${MEMBER}/workoutLogs/w1`,
      `users/${MEMBER}/behaviorState/b1`,
      `users/${MEMBER}/rateLimits/2026-11-30`,
    ]) {
      await assertFails(setDoc(doc(asMember(), path), { a: 1 }));
    }
  });
});
