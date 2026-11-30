/**
 * Squad membership.
 *
 * Joining is a callable because the invite code must be verified somewhere the
 * member cannot read it. The rules deny reading a squad you are not in, so codes
 * cannot be harvested by listing, and they deny creating a membership document, so
 * a member cannot join without passing through here or pick their own role.
 */

import { onCall, HttpsError } from "firebase-functions/v2/https";
import * as admin from "firebase-admin";
import { randomBytes } from "node:crypto";
import { requireAuth, isAdmin } from "./auth";

const db = () => admin.firestore();

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no look-alikes

function generateSquadCode(): string {
  const bytes = randomBytes(6);
  let code = "SQD-";
  for (let i = 0; i < 6; i++) {
    code += CODE_ALPHABET[bytes[i]! % CODE_ALPHABET.length];
  }
  return code;
}

/** Create a squad. The creator becomes its leader, atomically with the code. */
export const createSquad = onCall(async (request) => {
  const uid = requireAuth(request);

  const name = String(request.data?.name ?? "").trim();
  const type = String(request.data?.type ?? "general").trim();
  const shareProgress = request.data?.shareProgress !== false;

  if (name.length < 2 || name.length > 60) {
    throw new HttpsError("invalid-argument", "Squad name must be 2–60 characters.");
  }

  // Retry on the vanishingly unlikely code collision.
  let code = "";
  for (let attempt = 0; attempt < 5; attempt++) {
    const candidate = generateSquadCode();
    const clash = await db().collection("squads").where("code", "==", candidate).limit(1).get();
    if (clash.empty) {
      code = candidate;
      break;
    }
  }
  if (!code) throw new HttpsError("internal", "Could not allocate an invite code.");

  const squadRef = db().collection("squads").doc();
  const profile = await db().doc(`users/${uid}`).get();

  const batch = db().batch();
  batch.set(squadRef, {
    name,
    type,
    code,
    createdBy: uid,
    coachId: profile.get("coachId") ?? null,
    memberCount: 1,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  batch.set(squadRef.collection("members").doc(uid), {
    role: "leader",
    shareProgress,
    callsign: profile.get("callsign") ?? "",
    avatarUrl: profile.get("avatarUrl") ?? "",
    joinedAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  await batch.commit();

  return { squadId: squadRef.id, code };
});

/**
 * Join a squad with an invite code.
 *
 * The role is assigned here, never supplied by the caller — self-assigned
 * `role: "leader"` was one of the holes in the old rules.
 */
export const joinSquad = onCall(async (request) => {
  const uid = requireAuth(request);
  const code = String(request.data?.code ?? "").trim().toUpperCase();
  const shareProgress = request.data?.shareProgress !== false;

  if (!/^SQD-[A-Z0-9]{6}$/.test(code)) {
    throw new HttpsError("invalid-argument", "That is not a valid invite code.");
  }

  const found = await db().collection("squads").where("code", "==", code).limit(1).get();
  const squad = found.docs[0];
  if (!squad) throw new HttpsError("not-found", "No squad with that code.");

  const memberRef = squad.ref.collection("members").doc(uid);
  if ((await memberRef.get()).exists) {
    return { squadId: squad.id, alreadyMember: true };
  }

  const profile = await db().doc(`users/${uid}`).get();
  await memberRef.set({
    role: "member",
    shareProgress,
    callsign: profile.get("callsign") ?? "",
    avatarUrl: profile.get("avatarUrl") ?? "",
    joinedAt: admin.firestore.FieldValue.serverTimestamp(),
  });

  // memberCount is recomputed by onSquadMemberWritten.
  return { squadId: squad.id, alreadyMember: false };
});

/** Leave a squad. The last leader cannot leave without handing over first. */
export const leaveSquad = onCall(async (request) => {
  const uid = requireAuth(request);
  const squadId = String(request.data?.squadId ?? "");
  if (!squadId) throw new HttpsError("invalid-argument", "squadId is required.");

  const squadRef = db().doc(`squads/${squadId}`);
  const memberRef = squadRef.collection("members").doc(uid);
  const member = await memberRef.get();
  if (!member.exists) throw new HttpsError("not-found", "You are not in that squad.");

  if (member.get("role") === "leader") {
    const leaders = await squadRef.collection("members").where("role", "==", "leader").get();
    const others = await squadRef.collection("members").count().get();
    if (leaders.size === 1 && others.data().count > 1) {
      throw new HttpsError(
        "failed-precondition",
        "Promote another leader before leaving.",
      );
    }
  }

  await memberRef.delete();

  // Last one out deletes the squad, so empty squads do not accumulate.
  const remaining = await squadRef.collection("members").count().get();
  if (remaining.data().count === 0) await squadRef.delete();

  return { squadId, left: true };
});

/** A leader (or admin) promotes another member. Roles are never self-assigned. */
export const setSquadMemberRole = onCall(async (request) => {
  const uid = requireAuth(request);
  const squadId = String(request.data?.squadId ?? "");
  const targetUid = String(request.data?.uid ?? "");
  const role = String(request.data?.role ?? "");

  if (!squadId || !targetUid) {
    throw new HttpsError("invalid-argument", "squadId and uid are required.");
  }
  if (role !== "leader" && role !== "member") {
    throw new HttpsError("invalid-argument", "role must be leader or member.");
  }

  const squadRef = db().doc(`squads/${squadId}`);
  const caller = await squadRef.collection("members").doc(uid).get();
  if (!isAdmin(request) && caller.get("role") !== "leader") {
    throw new HttpsError("permission-denied", "Only a squad leader can change roles.");
  }

  const targetRef = squadRef.collection("members").doc(targetUid);
  if (!(await targetRef.get()).exists) throw new HttpsError("not-found", "No such member.");

  await targetRef.set({ role }, { merge: true });
  return { squadId, uid: targetUid, role };
});
