/**
 * Roles and account bootstrap.
 *
 * Roles are Firebase Auth custom claims, set only here. They are never written to
 * `users/{uid}`, which the member can edit.
 */

import { onCall, HttpsError } from "firebase-functions/v2/https";
import * as admin from "firebase-admin";
import {
  ROLES,
  TRIAL_DAYS,
  DEFAULT_AI_BALANCE,
  DEFAULT_BALANCE_UNIT,
  INACTIVITY_LIMIT_MS,
  type Role,
  type StrideClaims,
} from "./model";
import { requireAuth, requireAdmin, requireRole, coachIdOf, isAdmin } from "./auth";

const db = () => admin.firestore();

/** Merge claims without clobbering anything Firebase itself puts on the token. */
async function mergeClaims(uid: string, patch: StrideClaims): Promise<void> {
  const user = await admin.auth().getUser(uid);
  const existing = (user.customClaims ?? {}) as Record<string, unknown>;
  await admin.auth().setCustomUserClaims(uid, { ...existing, ...patch });
  // Force the next ID token refresh to pick the new claims up promptly.
  await admin.auth().revokeRefreshTokens(uid);
}

/**
 * Idempotent, called by the client right after sign-in.
 *
 * Creates the things a new account needs but must not be able to create itself:
 * a default `member` role claim and a trial entitlement. Safe to call on every
 * sign-in — it only fills in what is missing, and it always refreshes
 * `lastActiveAt`, which is the server side of the inactivity re-login check.
 *
 * Auth blocking triggers would be tidier, but they require an Identity Platform
 * upgrade on the project; this works on plain Firebase Auth.
 */
export const bootstrapAccount = onCall(async (request) => {
  const uid = requireAuth(request);
  const user = await admin.auth().getUser(uid);
  const claims = (user.customClaims ?? {}) as StrideClaims;

  let claimsChanged = false;
  const patch: StrideClaims = {};

  if (!claims.role) {
    patch.role = "member";
    claimsChanged = true;
  }

  // Mirror the coachId from the user document into claims if it is missing there.
  // The document is member-writable for other fields, but `coachId` is in the
  // rules' protected list, so only the server can have put it there.
  if (!claims.coachId) {
    const snap = await db().doc(`users/${uid}`).get();
    const docCoachId = snap.get("coachId");
    if (typeof docCoachId === "string" && docCoachId.length > 0) {
      patch.coachId = docCoachId;
      claimsChanged = true;
    }
  }

  if (claimsChanged) await mergeClaims(uid, patch);

  // Trial entitlement, created once.
  const entRef = db().doc(`entitlements/${uid}`);
  const ent = await entRef.get();
  let createdEntitlement = false;
  if (!ent.exists) {
    const trialEndsAt = admin.firestore.Timestamp.fromMillis(
      Date.now() + TRIAL_DAYS * 24 * 60 * 60 * 1000,
    );
    await entRef.set({
      plan: "trial",
      trialEndsAt,
      aiBalance: DEFAULT_AI_BALANCE,
      aiBalanceUnit: DEFAULT_BALANCE_UNIT,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    createdEntitlement = true;
  }

  await db()
    .doc(`users/${uid}`)
    .set({ lastActiveAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });

  return {
    role: patch.role ?? claims.role ?? "member",
    coachId: patch.coachId ?? claims.coachId ?? null,
    createdEntitlement,
    claimsChanged,
  };
});

/**
 * Server-checked inactivity gate.
 *
 * The client calls this on load; a `false` result means sign the user out and make
 * them authenticate again. The decision is made from a server-written timestamp,
 * not from anything the browser holds.
 */
export const checkSessionFreshness = onCall(async (request) => {
  const uid = requireAuth(request);
  const snap = await db().doc(`users/${uid}`).get();
  const last = snap.get("lastActiveAt") as admin.firestore.Timestamp | undefined;

  if (!last) {
    await db()
      .doc(`users/${uid}`)
      .set({ lastActiveAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
    return { fresh: true, reason: "initialised" };
  }

  const idleMs = Date.now() - last.toMillis();
  if (idleMs > INACTIVITY_LIMIT_MS) {
    // Force every existing token to be re-minted behind a fresh sign-in.
    await admin.auth().revokeRefreshTokens(uid);
    return { fresh: false, reason: "inactive", idleMs };
  }

  await db()
    .doc(`users/${uid}`)
    .set({ lastActiveAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
  return { fresh: true, idleMs };
});

/** Admin-only: set a user's role claim. */
export const setUserRole = onCall(async (request) => {
  requireAdmin(request);

  const targetUid = String(request.data?.uid ?? "");
  const role = String(request.data?.role ?? "") as Role;
  const coachId = request.data?.coachId as string | undefined;

  if (!targetUid) throw new HttpsError("invalid-argument", "uid is required.");
  if (!ROLES.includes(role)) {
    throw new HttpsError("invalid-argument", `role must be one of ${ROLES.join(", ")}.`);
  }
  if (role === "coach" && !coachId) {
    throw new HttpsError("invalid-argument", "A coach needs a coachId.");
  }

  const patch: StrideClaims = { role };
  if (coachId) patch.coachId = coachId;
  await mergeClaims(targetUid, patch);

  // Keep the document copy in step for coach-scoped reads in the rules.
  if (coachId) {
    await db().doc(`users/${targetUid}`).set({ coachId }, { merge: true });
  }

  return { uid: targetUid, role, coachId: coachId ?? null };
});

/**
 * Assign a member to a coach. An admin may assign anyone; a coach may only
 * assign members to themselves.
 */
export const assignMemberToCoach = onCall(async (request) => {
  const callerUid = requireRole(request, "admin", "coach");
  const targetUid = String(request.data?.uid ?? "");
  const requestedCoachId = String(request.data?.coachId ?? "");

  if (!targetUid) throw new HttpsError("invalid-argument", "uid is required.");

  const callerCoachId = coachIdOf(request);
  const coachId = isAdmin(request) ? requestedCoachId : callerCoachId;

  if (!coachId) throw new HttpsError("invalid-argument", "coachId is required.");
  if (!isAdmin(request) && requestedCoachId && requestedCoachId !== callerCoachId) {
    throw new HttpsError("permission-denied", "A coach may only assign members to themselves.");
  }
  if (!(await db().doc(`coaches/${coachId}`).get()).exists) {
    throw new HttpsError("not-found", "No such coach.");
  }

  await mergeClaims(targetUid, { coachId });
  await db().doc(`users/${targetUid}`).set({ coachId }, { merge: true });

  return { uid: targetUid, coachId, assignedBy: callerUid };
});
