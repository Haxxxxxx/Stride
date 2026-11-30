/**
 * Coach-side template authoring and assignment.
 *
 * Templates are authored once and assigned to many members. Nothing here copies a
 * template into a member's documents wholesale — assignment produces dated
 * sessions that remember their origin, so a later template edit can be re-applied
 * to the sessions the member has not touched.
 */

import {
  getDocument,
  setDocument,
  updateDocument,
  deleteDocument,
  queryCollection,
  where,
} from "./firestore";
import { paths, type Template, type Exercise } from "../domain/model";
import { assignTemplate, planResync, type ResyncPlan } from "../domain/assignment";
import type { DateStr } from "../domain/dates";
import { today } from "../domain/dates";
import { listSessions, writeAssignment, applyResync } from "./sessions";

export type StoredTemplate = Template & { id: string };

// ─────────────────────────────────────────────────────────────────────────────
// Authoring
// ─────────────────────────────────────────────────────────────────────────────

export async function listTemplates(coachId: string): Promise<StoredTemplate[]> {
  return queryCollection<StoredTemplate>(`coaches/${coachId}/templates`, []);
}

/** Published templates only — what a member is allowed to see. */
export async function listPublishedTemplates(coachId: string): Promise<StoredTemplate[]> {
  return queryCollection<StoredTemplate>(`coaches/${coachId}/templates`, [
    where("published", "==", true),
  ]);
}

export async function getTemplate(coachId: string, templateId: string) {
  return getDocument<StoredTemplate>(paths.template(coachId, templateId));
}

export async function saveTemplate(
  coachId: string,
  templateId: string,
  template: Omit<Template, "createdAt"> & { createdAt?: unknown },
): Promise<void> {
  await setDocument(paths.template(coachId, templateId), {
    ...template,
    createdAt: template.createdAt ?? new Date().toISOString(),
  });
}

/**
 * Publishing is a separate act from saving.
 *
 * Drafts are invisible to members (enforced in the rules), so a coach can work on
 * next cycle without anyone's calendar twitching.
 */
export async function setPublished(
  coachId: string,
  templateId: string,
  published: boolean,
): Promise<void> {
  await updateDocument(paths.template(coachId, templateId), { published });
}

export async function deleteTemplate(coachId: string, templateId: string): Promise<void> {
  await deleteDocument(paths.template(coachId, templateId));
}

// ─────────────────────────────────────────────────────────────────────────────
// Assignment
// ─────────────────────────────────────────────────────────────────────────────

export interface AssignResult {
  memberUid: string;
  written: number;
  startDate: DateStr;
}

/**
 * Assign a published template to one member, laying it onto their calendar from
 * `startDate`.
 *
 * Idempotent: session ids come from the template and day offset, so re-assigning
 * updates in place instead of duplicating the member's calendar.
 */
export async function assignToMember(
  coachId: string,
  templateId: string,
  memberUid: string,
  startDate: DateStr = today(),
): Promise<AssignResult> {
  const template = await getTemplate(coachId, templateId);
  if (!template) throw new Error(`No template ${templateId} for coach ${coachId}.`);
  if (!template.published) throw new Error("A draft template cannot be assigned.");

  const planned = assignTemplate(template, { coachId, templateId, startDate });
  const { written } = await writeAssignment(memberUid, planned);
  return { memberUid, written, startDate };
}

/** Assign to several members. Failures are reported per member, not thrown. */
export async function assignToMembers(
  coachId: string,
  templateId: string,
  memberUids: string[],
  startDate: DateStr = today(),
): Promise<{ succeeded: AssignResult[]; failed: { memberUid: string; error: string }[] }> {
  const succeeded: AssignResult[] = [];
  const failed: { memberUid: string; error: string }[] = [];

  for (const memberUid of memberUids) {
    try {
      succeeded.push(await assignToMember(coachId, templateId, memberUid, startDate));
    } catch (err) {
      failed.push({ memberUid, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return { succeeded, failed };
}

// ─────────────────────────────────────────────────────────────────────────────
// Re-sync after a template edit
// ─────────────────────────────────────────────────────────────────────────────

/**
 * What re-applying this template would do to one member's calendar — **without
 * doing it**.
 *
 * Separating the plan from the write is what makes "show the coach what this will
 * change" possible, and it is why a member's own edits can be reported as skipped
 * rather than quietly overwritten.
 */
export async function previewResync(
  coachId: string,
  templateId: string,
  memberUid: string,
  startDate: DateStr,
  asOf: DateStr = today(),
): Promise<ResyncPlan> {
  const template = await getTemplate(coachId, templateId);
  if (!template) throw new Error(`No template ${templateId} for coach ${coachId}.`);

  // Look from the start of the assignment to well past its end, so sessions the
  // coach removed are seen and can be proposed for deletion.
  const sessions = await listSessions(memberUid, startDate, addYears(startDate, 1));
  return planResync(template, sessions, {
    coachId,
    templateId,
    startDate,
    notBefore: asOf,
  });
}

export async function applyResyncToMember(
  memberUid: string,
  plan: ResyncPlan,
): Promise<ResyncPlan["summary"]> {
  return applyResync(memberUid, plan);
}

function addYears(date: DateStr, years: number): DateStr {
  const [y, m, d] = date.split("-");
  return `${String(Number(y) + years).padStart(4, "0")}-${m}-${d}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// Exercise library
// ─────────────────────────────────────────────────────────────────────────────

export type StoredExercise = Exercise & { id: string };

export async function listExercises(): Promise<StoredExercise[]> {
  return queryCollection<StoredExercise>("exercises", []);
}

export async function saveExercise(
  exerciseId: string,
  exercise: Omit<Exercise, "createdAt"> & { createdAt?: unknown },
): Promise<void> {
  await setDocument(paths.exercise(exerciseId), {
    ...exercise,
    createdAt: exercise.createdAt ?? new Date().toISOString(),
  });
}

/**
 * Find an exercise by name or alias.
 *
 * Case- and punctuation-insensitive, because the AI layer and the coach both refer
 * to movements in prose ("single arm swing", "one-arm swing").
 */
export function findExercise(
  library: StoredExercise[],
  query: string,
): StoredExercise | null {
  const normalise = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const q = normalise(query);
  if (!q) return null;

  const exact = library.find((e) => normalise(e.name) === q);
  if (exact) return exact;

  const byAlias = library.find((e) => (e.aliases ?? []).some((a) => normalise(a) === q));
  if (byAlias) return byAlias;

  const contains = library.filter((e) => normalise(e.name).includes(q));
  return contains.length === 1 ? contains[0]! : null;
}
