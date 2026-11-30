import {
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing";
import { doc, setDoc } from "firebase/firestore";
import { readFileSync } from "node:fs";

export const PROJECT_ID = "stride-rules-test";

/** Fixture identities. */
export const MEMBER = "member-alice";
export const OTHER_MEMBER = "member-bob";
export const LAPSED = "member-carol";
export const COACH = "coach-dave";
export const OTHER_COACH = "coach-erin";
export const ORGANIZER = "organizer-frank";
export const ADMIN = "admin-grace";

export const COACH_ID = "coach-dave-coachdoc";
export const OTHER_COACH_ID = "coach-erin-coachdoc";

let testEnv: RulesTestEnvironment;

export async function setupEnv(): Promise<RulesTestEnvironment> {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: readFileSync("firestore.rules", "utf8"),
      host: "127.0.0.1",
      port: 8080,
    },
  });
  return testEnv;
}

export function env(): RulesTestEnvironment {
  return testEnv;
}

// ── Authenticated contexts, with the custom claims the rules read ───────────

/** An ordinary member: no role claim at all, which must default to "member". */
export const asMember = (uid = MEMBER) =>
  testEnv.authenticatedContext(uid, { coachId: COACH_ID }).firestore();

/** A member who carries a forged role claim is impossible — claims are server-set.
 *  This models what a member legitimately has. */
export const asOtherMember = () => asMember(OTHER_MEMBER);

/** A member whose entitlement has lapsed. */
export const asLapsed = () => asMember(LAPSED);

export const asCoach = (uid = COACH, coachId = COACH_ID) =>
  testEnv.authenticatedContext(uid, { role: "coach", coachId }).firestore();

export const asOtherCoach = () => asCoach(OTHER_COACH, OTHER_COACH_ID);

export const asOrganizer = () =>
  testEnv.authenticatedContext(ORGANIZER, { role: "organizer", coachId: COACH_ID }).firestore();

export const asAdmin = () =>
  testEnv.authenticatedContext(ADMIN, { role: "admin" }).firestore();

export const asAnon = () => testEnv.unauthenticatedContext().firestore();

// ── Seeding (rules disabled — this is the Admin SDK's job in production) ────

/**
 * Seed the world every test starts from: two coaches, an entitled member, a second
 * entitled member, a lapsed member, one published and one draft template.
 */
export async function seed(): Promise<void> {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();

    await setDoc(doc(db, `coaches/${COACH_ID}`), {
      name: "Dave",
      memberNickname: "athlete",
      aiPersona: "direct, warm",
      labels: {},
      defaults: { weightUnit: "kg", loadStepKg: 4 },
      createdAt: new Date(),
    });
    await setDoc(doc(db, `coaches/${OTHER_COACH_ID}`), {
      name: "Erin",
      memberNickname: "lifter",
      aiPersona: "analytical",
      labels: {},
      defaults: { weightUnit: "kg", loadStepKg: 4 },
      createdAt: new Date(),
    });

    await setDoc(doc(db, `coaches/${COACH_ID}/templates/published-tpl`), {
      name: "Base Protocol",
      durationDays: 28,
      sessions: [],
      published: true,
      createdAt: new Date(),
    });
    await setDoc(doc(db, `coaches/${COACH_ID}/templates/draft-tpl`), {
      name: "Work in progress",
      durationDays: 28,
      sessions: [],
      published: false,
      createdAt: new Date(),
    });

    for (const uid of [MEMBER, OTHER_MEMBER, LAPSED]) {
      await setDoc(doc(db, `users/${uid}`), {
        callsign: uid.toUpperCase(),
        coachId: COACH_ID,
        createdAt: new Date(),
      });
    }
    await setDoc(doc(db, `users/${COACH}`), { callsign: "DAVE", coachId: COACH_ID });

    // Entitlements: two live, one lapsed.
    for (const uid of [MEMBER, OTHER_MEMBER]) {
      await setDoc(doc(db, `entitlements/${uid}`), {
        plan: "active",
        aiBalance: 1000,
        aiBalanceUnit: "credits",
        updatedAt: new Date(),
      });
    }
    await setDoc(doc(db, `entitlements/${LAPSED}`), {
      plan: "cancelled",
      aiBalance: 0,
      aiBalanceUnit: "credits",
      updatedAt: new Date(),
    });

    // A pending AI proposal to resolve.
    await setDoc(doc(db, `users/${MEMBER}/aiProposals/p1`), {
      tool: "swapExercise",
      args: {},
      summary: "Swap goblet squat for front squat",
      before: {},
      after: {},
      status: "pending",
      createdAt: new Date(),
    });

    // Derived scores, written by the server.
    await setDoc(doc(db, `users/${MEMBER}/derived/scores`), {
      streakDays: 5,
      consistencyPct: 80,
      alignmentScore: 72,
      sessionsCompleted: 12,
      sessionsSkipped: 3,
      computedAt: new Date(),
    });

    // A squad the member already belongs to, and one they do not.
    await setDoc(doc(db, "squads/squad-1"), {
      name: "Morning Crew",
      type: "general",
      code: "SQD-SECRET",
      createdBy: COACH,
      memberCount: 2,
      createdAt: new Date(),
    });
    await setDoc(doc(db, `squads/squad-1/members/${MEMBER}`), {
      role: "member",
      shareProgress: true,
      joinedAt: new Date(),
    });
    await setDoc(doc(db, `squads/squad-1/members/${COACH}`), {
      role: "leader",
      shareProgress: true,
      joinedAt: new Date(),
    });
    await setDoc(doc(db, "squads/squad-2"), {
      name: "Not Yours",
      type: "general",
      code: "SQD-OTHER",
      createdBy: OTHER_COACH,
      memberCount: 1,
      createdAt: new Date(),
    });

    await setDoc(doc(db, "challenges/ch-1"), {
      title: "30 Days",
      targetType: "consistency",
      target: 30,
      startDate: "2026-11-01",
      endDate: "2026-11-30",
      createdBy: COACH,
      participantCount: 4,
      featured: false,
      createdAt: new Date(),
    });

    await setDoc(doc(db, "events/ev-1"), {
      title: "Saturday Meet-up",
      startsAt: "2026-12-05T10:00:00Z",
      location: "The Park",
      createdBy: ORGANIZER,
      attendeeCount: 3,
      createdAt: new Date(),
    });

    await setDoc(doc(db, "betaCodes/CODE01"), { used: false });
    await setDoc(doc(db, "platformStats/global"), { members: 42 });
  });
}

/** A minimal valid session document. */
export const sessionDoc = (over: Record<string, unknown> = {}) => ({
  date: "2026-12-01",
  status: "planned",
  name: "Session A",
  blocks: [],
  createdAt: new Date(),
  ...over,
});

/** A minimal valid log document. */
export const logDoc = (over: Record<string, unknown> = {}) => ({
  sessionId: "s1",
  startedAt: new Date(),
  sets: [],
  ...over,
});
