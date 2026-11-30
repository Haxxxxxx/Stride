/**
 * Account bootstrap, roles and session freshness.
 *
 * Everything that grants something is read from the ID token's custom claims or
 * from a Functions-written document — never from `users/{uid}`, which the member
 * can edit. The client's job is to *read* authority, never to assert it.
 */

import { httpsCallable } from "firebase/functions";
import { auth, functions } from "./firebase";
import { getDocument } from "./firestore";
import {
  paths,
  type Role,
  type Entitlement,
  type StrideClaims,
} from "../domain/model";

export interface AccountState {
  uid: string;
  role: Role;
  coachId: string | null;
  entitlement: Entitlement | null;
  /** True when the plan currently grants access to training content. */
  hasContentAccess: boolean;
}

/** Plans that grant content access. Mirrors `hasActivePlan` in firestore.rules. */
const ACTIVE_PLANS = ["trial", "active", "past_due"] as const;

/**
 * Read the caller's role and coach from their ID token.
 *
 * `forceRefresh` matters after a role change: claims only reach the client on a
 * token refresh, and Cloud Functions revoke refresh tokens when they change a
 * role precisely so this picks the new one up.
 */
export async function readClaims(forceRefresh = false): Promise<StrideClaims> {
  const user = auth.currentUser;
  if (!user) return {};
  const token = await user.getIdTokenResult(forceRefresh);
  const role = token.claims["role"];
  const coachId = token.claims["coachId"];
  return {
    role: typeof role === "string" ? (role as Role) : "member",
    coachId: typeof coachId === "string" ? coachId : undefined,
  };
}

/**
 * Idempotent post-sign-in setup: ensures a default role claim, a trial
 * entitlement and a fresh `lastActiveAt`. Safe to call on every sign-in.
 */
export async function bootstrapAccount(): Promise<{ claimsChanged: boolean }> {
  const call = httpsCallable<
    Record<string, never>,
    { role: Role; coachId: string | null; createdEntitlement: boolean; claimsChanged: boolean }
  >(functions, "bootstrapAccount");
  const { data } = await call({});
  // A new claim only reaches this client after a token refresh.
  if (data.claimsChanged) await readClaims(true);
  return { claimsChanged: data.claimsChanged };
}

/**
 * Server-checked inactivity gate.
 *
 * Returns false when the member has been idle past the limit and must sign in
 * again. The decision is the server's — do not substitute a localStorage
 * timestamp, which is both forgeable and cleared unpredictably by Safari.
 */
export async function isSessionFresh(): Promise<boolean> {
  try {
    const call = httpsCallable<Record<string, never>, { fresh: boolean; reason?: string }>(
      functions,
      "checkSessionFreshness",
    );
    const { data } = await call({});
    return data.fresh;
  } catch {
    // Fail open on a transport error rather than locking a paying member out of
    // the app because a callable timed out. A revoked refresh token still stops
    // them at the Auth layer.
    return true;
  }
}

/** Load role, coach and entitlement together — what every guard needs. */
export async function loadAccountState(): Promise<AccountState | null> {
  const user = auth.currentUser;
  if (!user) return null;

  const [claims, entitlement] = await Promise.all([
    readClaims(),
    getDocument<Entitlement>(paths.entitlement(user.uid)),
  ]);

  const role = claims.role ?? "member";
  const plan = entitlement?.plan ?? "none";
  const isStaff = role === "coach" || role === "admin";

  return {
    uid: user.uid,
    role,
    coachId: claims.coachId ?? null,
    entitlement,
    hasContentAccess: isStaff || (ACTIVE_PLANS as readonly string[]).includes(plan),
  };
}

export const isStaffRole = (role: Role): boolean => role === "coach" || role === "admin";
export const canAuthorTemplates = (role: Role): boolean => isStaffRole(role);
export const canCreateEvents = (role: Role): boolean =>
  role === "organizer" || role === "coach" || role === "admin";
