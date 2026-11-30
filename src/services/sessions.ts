/**
 * Reads and writes for a member's calendar and workout logs.
 *
 * Thin by design: every decision lives in `src/domain/`, which is pure and tested.
 * This module only moves data, and it never computes anything the server owns —
 * scores and counters have no client write path at all (see firestore.rules).
 */

import {
  getDocument,
  setDocument,
  updateDocument,
  deleteDocument,
  queryCollection,
  subscribeToCollection,
  where,
  orderBy,
} from "./firestore";
import { paths, type Session, type WorkoutLog, type Scores } from "../domain/model";
import type { StoredSession, CalendarPatch } from "../domain/calendar";
import type { PlannedSession, ResyncPlan } from "../domain/assignment";
import type { DateStr } from "../domain/dates";
import type { LoggerState, PersistedLoggerState } from "../domain/logging";
import { toLoggedSets, outcomeFor, sessionTotals } from "../domain/logging";
import type { RemoteStore } from "../domain/persistence";

// ─────────────────────────────────────────────────────────────────────────────
// Sessions
// ─────────────────────────────────────────────────────────────────────────────

/** Sessions in a date window, oldest first. */
export async function listSessions(
  uid: string,
  from: DateStr,
  to: DateStr,
): Promise<StoredSession[]> {
  return queryCollection<StoredSession>(`users/${uid}/sessions`, [
    where("date", ">=", from),
    where("date", "<=", to),
    orderBy("date", "asc"),
  ]);
}

/** Live view of a date window. Returns the unsubscribe function. */
export function watchSessions(
  uid: string,
  from: DateStr,
  to: DateStr,
  onChange: (sessions: StoredSession[]) => void,
): () => void {
  return subscribeToCollection<StoredSession>(
    `users/${uid}/sessions`,
    [where("date", ">=", from), where("date", "<=", to), orderBy("date", "asc")],
    onChange,
  );
}

export async function getSession(uid: string, sessionId: string): Promise<StoredSession | null> {
  return getDocument<StoredSession>(paths.session(uid, sessionId));
}

/**
 * Apply a calendar patch produced by `src/domain/calendar`.
 *
 * Takes a patch rather than a whole document on purpose: the old code rewrote the
 * entire `weeks` array on every edit, which meant two concurrent changes silently
 * discarded one of them.
 */
export async function patchSession(
  uid: string,
  sessionId: string,
  patch: CalendarPatch,
): Promise<void> {
  await updateDocument(paths.session(uid, sessionId), patch);
}

export async function deleteSession(uid: string, sessionId: string): Promise<void> {
  await deleteDocument(paths.session(uid, sessionId));
}

/**
 * Write the sessions an assignment produced.
 *
 * The document id is the planned session's stable key, so re-running an
 * assignment upserts rather than duplicating the member's calendar.
 */
export async function writeAssignment(
  uid: string,
  planned: PlannedSession[],
): Promise<{ written: number }> {
  let written = 0;
  for (const p of planned) {
    const { key, ...session } = p;
    await setDocument(paths.session(uid, key), { ...session, createdAt: new Date().toISOString() });
    written += 1;
  }
  return { written };
}

/**
 * Apply a re-sync plan.
 *
 * Skips are not written — that is the point of them. The caller is expected to
 * have shown the coach the plan's summary first.
 */
export async function applyResync(uid: string, plan: ResyncPlan): Promise<ResyncPlan["summary"]> {
  for (const action of plan.actions) {
    switch (action.type) {
      case "create": {
        const { key, ...session } = action.session;
        await setDocument(paths.session(uid, key), {
          ...session,
          createdAt: new Date().toISOString(),
        });
        break;
      }
      case "update": {
        const { key, ...session } = action.session;
        const id = action.existing.id ?? key;
        await updateDocument(paths.session(uid, id), {
          name: session.name,
          blocks: session.blocks,
          date: session.date,
        });
        break;
      }
      case "delete":
        await deleteDocument(paths.session(uid, action.existing.id));
        break;
      case "skip":
        break;
    }
  }
  return plan.summary;
}

/** Move several sessions at once, from `planShift`. */
export async function applyShift(
  uid: string,
  moves: { id: string; to: DateStr }[],
): Promise<void> {
  for (const move of moves) {
    await updateDocument(paths.session(uid, move.id), { date: move.to, overridden: true });
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Workout logs
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Finalise a workout.
 *
 * Writes the log and sets the session's outcome. Rules make logs append-only and
 * deny deletes, so scores computed from them stay reproducible.
 */
export async function finaliseWorkout(
  uid: string,
  state: LoggerState,
): Promise<{ logId: string; outcome: Session["status"] }> {
  const outcome = outcomeFor(state);
  const logId = `${state.sessionId}__${state.startedAt ?? Date.now()}`;

  const log: WorkoutLog = {
    sessionId: state.sessionId,
    startedAt: state.startedAt ? new Date(state.startedAt).toISOString() : new Date().toISOString(),
    endedAt: state.endedAt ? new Date(state.endedAt).toISOString() : new Date().toISOString(),
    sets: toLoggedSets(state),
    completionType: outcome,
    ...(state.reflection ? { reflection: state.reflection } : {}),
  };

  await setDocument(paths.log(uid, logId), log);
  await updateDocument(paths.session(uid, state.sessionId), { status: outcome });

  return { logId, outcome };
}

export async function listLogs(uid: string, limitTo?: number): Promise<(WorkoutLog & { id: string })[]> {
  const constraints = [orderBy("startedAt", "desc")];
  const all = await queryCollection<WorkoutLog & { id: string }>(`users/${uid}/logs`, constraints);
  return limitTo ? all.slice(0, limitTo) : all;
}

export async function logsForSession(uid: string, sessionId: string) {
  return queryCollection<WorkoutLog & { id: string }>(`users/${uid}/logs`, [
    where("sessionId", "==", sessionId),
  ]);
}

// ─────────────────────────────────────────────────────────────────────────────
// Work-in-progress remote store
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Firestore-backed `RemoteStore` for the live-workout snapshot.
 *
 * Stored under the session itself, so it is covered by the same rules and is
 * cleaned up with it. The local store remains the primary: this is the copy that
 * survives losing the device, not the one that guarantees no set is lost.
 */
export function firestoreWipStore(uid: string): RemoteStore {
  const path = (sessionId: string) => `users/${uid}/sessions/${sessionId}`;
  return {
    async save(sessionId, snapshot) {
      await updateDocument(path(sessionId), { wip: snapshot });
    },
    async load(sessionId) {
      const doc = await getDocument<{ wip?: PersistedLoggerState }>(path(sessionId));
      return doc?.wip ?? null;
    },
    async clear(sessionId) {
      await updateDocument(path(sessionId), { wip: null });
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Derived scores — read-only
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The member's scores, as computed by Cloud Functions.
 *
 * There is deliberately no setter. Three screens each computing these from local
 * state is why the same day could show consistency 33% and 100% depending on which
 * one you opened last.
 */
export async function getScores(uid: string): Promise<Scores | null> {
  return getDocument<Scores>(paths.scores(uid));
}

/** Local, provisional totals for the session in progress. Never persisted. */
export const provisionalTotals = sessionTotals;
