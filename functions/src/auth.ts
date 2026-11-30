/**
 * Shared authorization helpers for callables.
 *
 * Every privileged callable goes through these. The previous admin check trusted
 * `request.auth.token.email` without checking `email_verified`, which means an
 * unverified account claiming an admin address was treated as an admin.
 */

import { HttpsError, type CallableRequest } from "firebase-functions/v2/https";
import type { Role } from "./model";

/** The caller's uid, or a thrown `unauthenticated`. */
export function requireAuth(request: CallableRequest): string {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "Must be signed in.");
  return uid;
}

/** The caller's role claim; absent means an ordinary member. */
export function roleOf(request: CallableRequest): Role {
  const claimed = request.auth?.token?.["role"];
  return typeof claimed === "string" ? (claimed as Role) : "member";
}

export function coachIdOf(request: CallableRequest): string | undefined {
  const claimed = request.auth?.token?.["coachId"];
  return typeof claimed === "string" && claimed.length > 0 ? claimed : undefined;
}

export function isAdmin(request: CallableRequest): boolean {
  return roleOf(request) === "admin";
}

export function isCoach(request: CallableRequest): boolean {
  return roleOf(request) === "coach";
}

/** Throws unless the caller holds one of the given roles. */
export function requireRole(request: CallableRequest, ...roles: Role[]): string {
  const uid = requireAuth(request);
  if (!roles.includes(roleOf(request))) {
    throw new HttpsError("permission-denied", "Insufficient role.");
  }
  return uid;
}

/**
 * Bootstrap guard for admin callables.
 *
 * Role is read from custom claims, never from an email address. `ADMIN_EMAILS`
 * remains only so the very first admin can be promoted on a fresh project, and it
 * additionally requires a verified email — the old check did not, so an unverified
 * account claiming the address was accepted.
 *
 * Set `STRIDE_BOOTSTRAP_ADMINS` (comma-separated) in the Functions environment.
 * Leave it unset in production once a real admin claim exists.
 */
export function requireAdmin(request: CallableRequest): string {
  const uid = requireAuth(request);
  if (isAdmin(request)) return uid;

  const bootstrap = (process.env["STRIDE_BOOTSTRAP_ADMINS"] ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);

  const email = String(request.auth?.token?.["email"] ?? "").toLowerCase();
  const emailVerified = request.auth?.token?.["email_verified"] === true;

  if (bootstrap.length > 0 && emailVerified && email && bootstrap.includes(email)) {
    return uid;
  }
  throw new HttpsError("permission-denied", "Admin only.");
}
