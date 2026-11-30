/**
 * Server-maintained counters.
 *
 * The rules forbid every client write to `memberCount`, `participantCount` and
 * `attendeeCount`. These triggers are what keeps them correct. The old app let any
 * user increment them directly, so the numbers were whatever the last client said.
 *
 * Each trigger recounts from the subcollection rather than applying a delta: a
 * delta drifts permanently if a single invocation is lost or replayed, and these
 * collections are small enough that an aggregate count is cheap.
 */

import { onDocumentWritten } from "firebase-functions/v2/firestore";
import * as admin from "firebase-admin";

const db = () => admin.firestore();

async function recount(parentPath: string, subcollection: string, field: string): Promise<void> {
  const parent = db().doc(parentPath);
  if (!(await parent.get()).exists) return; // parent deleted — nothing to update

  const agg = await parent.collection(subcollection).count().get();
  await parent.set(
    { [field]: agg.data().count, updatedAt: admin.firestore.FieldValue.serverTimestamp() },
    { merge: true },
  );
}

export const onSquadMemberWritten = onDocumentWritten(
  "squads/{squadId}/members/{uid}",
  async (event) => {
    await recount(`squads/${event.params.squadId}`, "members", "memberCount");
  },
);

export const onChallengeParticipantWritten = onDocumentWritten(
  "challenges/{challengeId}/participants/{uid}",
  async (event) => {
    await recount(`challenges/${event.params.challengeId}`, "participants", "participantCount");
  },
);

export const onEventAttendeeWritten = onDocumentWritten(
  "events/{eventId}/attendees/{uid}",
  async (event) => {
    await recount(`events/${event.params.eventId}`, "attendees", "attendeeCount");
  },
);
