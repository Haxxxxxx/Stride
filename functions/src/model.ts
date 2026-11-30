/**
 * Server-side mirror of the domain model.
 *
 * Cloud Functions compile to CommonJS against their own tsconfig, so they cannot
 * import `src/domain/model.ts` directly without reshaping the build. The subset the
 * server needs is duplicated here instead, and `tests/unit/modelDrift.test.ts`
 * fails the build if the two ever disagree.
 */

export const ROLES = ["member", "coach", "organizer", "admin"] as const;
export type Role = (typeof ROLES)[number];

export const PLANS = ["trial", "active", "past_due", "cancelled", "none"] as const;
export type Plan = (typeof PLANS)[number];

export const BALANCE_UNITS = ["credits", "tokens", "usd_cents"] as const;
export type BalanceUnit = (typeof BALANCE_UNITS)[number];

export const SESSION_STATUSES = ["planned", "done", "partial", "skipped", "moved"] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];

export const SQUAD_ROLES = ["leader", "member"] as const;
export type SquadRole = (typeof SQUAD_ROLES)[number];

export const PROPOSAL_STATUSES = ["pending", "applied", "rejected", "expired"] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

/** Plans that grant access to training content. Must match `hasActivePlan` in firestore.rules. */
export const ACTIVE_PLANS: readonly Plan[] = ["trial", "active", "past_due"];

/**
 * Trial length. The real number is an open question for the owner (§5.4), so it
 * lives here as one named constant rather than scattered through the code.
 */
export const TRIAL_DAYS = 14;

/**
 * Starting AI balance for a new account, in `DEFAULT_BALANCE_UNIT`.
 * Denomination is also an open question; the unit travels with the number so the
 * answer can change without a schema rewrite.
 */
export const DEFAULT_AI_BALANCE = 1000;
export const DEFAULT_BALANCE_UNIT: BalanceUnit = "credits";

/**
 * How long a session may sit idle before the member must sign in again.
 * Checked server-side against `users/{uid}.lastActiveAt` — never against anything
 * the browser keeps, because Safari clearing storage is not a security control.
 */
export const INACTIVITY_LIMIT_MS = 1000 * 60 * 60 * 24 * 14;

export interface StrideClaims {
  role?: Role;
  coachId?: string;
}
