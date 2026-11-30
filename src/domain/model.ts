/**
 * STRIDE domain model — the canonical shape of everything in Firestore.
 *
 * This file is the contract that `firestore.rules` enforces and that
 * `tests/rules/` proves. It is pure types and constants: no imports, no runtime
 * dependencies, so Cloud Functions, the client and the tests can all agree on it.
 *
 * `functions/src/model.ts` mirrors the subset the server needs; the two are kept
 * in step by `tests/unit/modelDrift.test.ts`.
 *
 * Design notes
 * ------------
 * - **Multi-coach by construction.** Whether the platform ends up hosting one
 *   coach or many is still an open question, so members reference a coach by id
 *   rather than assuming a singleton. One coach is just the case where there is
 *   one document in `coaches/`.
 * - **Sessions are dated documents**, not positions in a week array. The previous
 *   model derived "today" from a weekday index, which is why rescheduling was
 *   impossible and scores disagreed with themselves.
 * - **A member's calendar is a template plus overrides**, never a private copy of
 *   the coach's whole program.
 * - **Nothing that grants anything lives on a document the member can write.**
 *   Roles are custom claims; entitlements are a separate Functions-only collection.
 */

// ─────────────────────────────────────────────────────────────────────────────
// Roles
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Roles are Firebase Auth custom claims, set only by Cloud Functions.
 * They are never stored on `users/{uid}` — that document is member-writable.
 */
export const ROLES = ["member", "coach", "organizer", "admin"] as const;
export type Role = (typeof ROLES)[number];

/** Shape of the custom claims block on an ID token. */
export interface StrideClaims {
  role?: Role;
  /** For a coach: the coach document they own. For a member: their coach. */
  coachId?: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// Units and loading
// ─────────────────────────────────────────────────────────────────────────────

/** Kettlebells are sized in kg. Pounds are a display concern, never a storage one. */
export const WEIGHT_UNITS = ["kg", "lb"] as const;
export type WeightUnit = (typeof WEIGHT_UNITS)[number];

/** How many bells are in hand for a set. */
export const LOAD_MODES = ["none", "single", "double"] as const;
export type LoadMode = (typeof LOAD_MODES)[number];

// ─────────────────────────────────────────────────────────────────────────────
// Coach
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Per-coach configuration. Voice, member nickname and UI labels live here once
 * and are referenced by id — no per-user copies, no CMS.
 */
export interface Coach {
  name: string;
  /** What this coach calls their members, e.g. "athlete", "lifter". */
  memberNickname: string;
  /** Short description of how the AI should speak. Injected into the system prompt. */
  aiPersona: string;
  /** Overrides for UI copy, keyed by label id. Missing keys fall back to defaults. */
  labels: Record<string, string>;
  defaults: {
    weightUnit: WeightUnit;
    /** Smallest load increment the coach programs in, in kg. */
    loadStepKg: number;
  };
  createdAt: unknown;
  updatedAt?: unknown;
}

// ─────────────────────────────────────────────────────────────────────────────
// Exercise library
// ─────────────────────────────────────────────────────────────────────────────

export const EQUIPMENT = [
  "kettlebell",
  "barbell",
  "dumbbell",
  "bodyweight",
  "band",
  "machine",
  "other",
] as const;
export type Equipment = (typeof EQUIPMENT)[number];

/** Global, coach-agnostic exercise library. Written by coaches and admins only. */
export interface Exercise {
  name: string;
  equipment: Equipment;
  /** True when the movement is loaded one side at a time (reps are per side). */
  unilateral: boolean;
  /** True when the movement is prescribed by time rather than reps. */
  timed: boolean;
  /** Default load increment in kg for this movement. */
  loadStepKg: number;
  aliases?: string[];
  createdAt: unknown;
}

// ─────────────────────────────────────────────────────────────────────────────
// Blocks and sets — the kettlebell-capable logging model
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Block types beyond straight sets. The old model was exercise → set → rest only
 * and could not express any of the rest.
 */
export const BLOCK_TYPES = ["straight", "superset", "circuit", "emom", "amrap", "complex"] as const;
export type BlockType = (typeof BLOCK_TYPES)[number];

/** One prescribed set. Either `reps` or `timeSec` carries the work. */
export interface PlannedSet {
  /** Reps for this set. When the movement is unilateral this is reps *per side*. */
  reps?: number;
  /** Work duration for a timed set, in seconds. Never conflated with reps. */
  timeSec?: number;
  /** Prescribed load in kg. Absent means "coach's choice" or bodyweight. */
  loadKg?: number;
  loadMode?: LoadMode;
  /** Prescribed rest after this set, in seconds. */
  restSec?: number;
  rpe?: number;
}

/** One actually-performed set, written as it happens. */
export interface LoggedSet {
  /** 0-based index of the set within its block item. */
  index: number;
  reps?: number;
  /** Seconds actually worked. Stored separately from reps — never in the reps field. */
  timeSec?: number;
  loadKg?: number;
  loadMode?: LoadMode;
  rpe?: number;
  /** 1–5, higher is better. */
  formQuality?: number;
  pain?: "none" | "mild" | "severe";
  /** Server timestamp written when the set was logged. */
  loggedAt: unknown;
}

/** One movement inside a block, with its prescription. */
export interface BlockItem {
  exerciseId: string;
  /** Denormalised for display so a session renders without N library reads. */
  exerciseName: string;
  unilateral: boolean;
  timed: boolean;
  sets: PlannedSet[];
  notes?: string;
}

export interface Block {
  type: BlockType;
  /** Display name, e.g. "A. Swing ladder". */
  name?: string;
  items: BlockItem[];
  /** Rounds for circuit/emom/amrap. */
  rounds?: number;
  /** Total cap in seconds for amrap, or interval length for emom. */
  durationSec?: number;
  restBetweenRoundsSec?: number;
}

// ─────────────────────────────────────────────────────────────────────────────
// Templates — authored once by a coach, assigned to many members
// ─────────────────────────────────────────────────────────────────────────────

/** A session within a template, positioned by a day offset rather than a date. */
export interface TemplateSession {
  /** Days from the start of the template. Day 0 is assignment day. */
  dayOffset: number;
  name: string;
  blocks: Block[];
  estimatedMinutes?: number;
}

export interface Template {
  name: string;
  description?: string;
  /** Total length in days; used to lay sessions onto a calendar on assignment. */
  durationDays: number;
  sessions: TemplateSession[];
  /** Drafts are invisible to members. */
  published: boolean;
  createdAt: unknown;
  updatedAt?: unknown;
}

// ─────────────────────────────────────────────────────────────────────────────
// Member profile
// ─────────────────────────────────────────────────────────────────────────────

/**
 * `users/{uid}` is member-writable, so it holds *profile only*. Anything that
 * grants access or spend lives in custom claims or `entitlements/{uid}`.
 */
export interface UserProfile {
  callsign?: string;
  email?: string;
  bio?: string;
  avatarUrl?: string;
  /** Which coach this member belongs to. Mirrored into claims; claims win. */
  coachId?: string;
  preferredWeightUnit?: WeightUnit;
  createdAt?: unknown;
  /**
   * Server-written. Used to force a re-login after inactivity — the check must be
   * server-side, because Safari clearing storage is not a security control.
   */
  lastActiveAt?: unknown;
  onboardingComplete?: boolean;
}

/** Fields on `users/{uid}` a member may never write. Enforced by rules and tested. */
export const USER_PROTECTED_FIELDS = [
  "role",
  "roles",
  "coachId",
  "plan",
  "entitlement",
  "entitlements",
  "aiBalance",
  "balance",
  "trialEndsAt",
  "betaValidated",
  "lastActiveAt",
  "streak",
  "streakDays",
  "alignmentScore",
  "consistency",
  "totalWorkoutsCompleted",
  "squadIds",
  "challengeIds",
] as const;

// ─────────────────────────────────────────────────────────────────────────────
// Sessions — a member's dated calendar
// ─────────────────────────────────────────────────────────────────────────────

export const SESSION_STATUSES = ["planned", "done", "partial", "skipped", "moved"] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];

export interface Session {
  /** Local calendar date, `YYYY-MM-DD`. The whole calendar hangs off this. */
  date: string;
  status: SessionStatus;
  name: string;
  /** Where this session came from, so a template edit can be traced. */
  templateRef?: { coachId: string; templateId: string; dayOffset: number };
  /** The prescription as the member will perform it (template + overrides applied). */
  blocks: Block[];
  /** True once the member has changed anything, so template re-sync can skip it. */
  overridden?: boolean;
  /** Set when status is "moved": the date it went to. */
  movedToDate?: string;
  createdAt: unknown;
  updatedAt?: unknown;
}

/** Fields on a session a member may never write — all derived or server-owned. */
export const SESSION_PROTECTED_FIELDS = ["alignmentScore", "streakContribution", "verified"] as const;

// ─────────────────────────────────────────────────────────────────────────────
// Logs — what actually happened
// ─────────────────────────────────────────────────────────────────────────────

export interface WorkoutLog {
  sessionId: string;
  /** Server timestamp. Client clocks are not trusted for durations. */
  startedAt: unknown;
  endedAt?: unknown;
  /** Flat list; each entry points at its block and item by index. */
  sets: (LoggedSet & { blockIndex: number; itemIndex: number })[];
  completionType?: SessionStatus;
  reflection?: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// AI proposals — propose, then confirm
// ─────────────────────────────────────────────────────────────────────────────

export const PROPOSAL_STATUSES = ["pending", "applied", "rejected", "expired"] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

/**
 * An AI-proposed change, written server-side with a before/after audit trail.
 * The member confirms; the member never authors the proposal.
 */
export interface AiProposal {
  tool: string;
  args: Record<string, unknown>;
  summary: string;
  before: unknown;
  after: unknown;
  status: ProposalStatus;
  createdAt: unknown;
  resolvedAt?: unknown;
}

/** The only field a member may change on a proposal, and only to these values. */
export const PROPOSAL_MEMBER_DECISIONS = ["applied", "rejected"] as const;

// ─────────────────────────────────────────────────────────────────────────────
// Entitlements — Functions-only, never on the user document
// ─────────────────────────────────────────────────────────────────────────────

export const PLANS = ["trial", "active", "past_due", "cancelled", "none"] as const;
export type Plan = (typeof PLANS)[number];

/**
 * How the AI balance is denominated is still an open question (tokens, credits or
 * money), so the unit travels with the number. Changing the answer is a config
 * change and a migration, not a rewrite.
 */
export const BALANCE_UNITS = ["credits", "tokens", "usd_cents"] as const;
export type BalanceUnit = (typeof BALANCE_UNITS)[number];

export interface Entitlement {
  plan: Plan;
  trialEndsAt?: unknown;
  periodEndsAt?: unknown;
  aiBalance: number;
  aiBalanceUnit: BalanceUnit;
  /** Opaque provider reference; the provider itself is still undecided. */
  billingRef?: string;
  updatedAt: unknown;
}

// ─────────────────────────────────────────────────────────────────────────────
// Community
// ─────────────────────────────────────────────────────────────────────────────

export interface Squad {
  name: string;
  type: string;
  /** Invite code. Readable only via a callable, never by listing squads. */
  code: string;
  createdBy: string;
  coachId?: string;
  /** Server-maintained. Members may not write it. */
  memberCount: number;
  createdAt: unknown;
}

export const SQUAD_ROLES = ["leader", "member"] as const;
export type SquadRole = (typeof SQUAD_ROLES)[number];

export interface SquadMember {
  /** Server-assigned on join. A member may not pick their own role. */
  role: SquadRole;
  shareProgress: boolean;
  callsign?: string;
  avatarUrl?: string;
  joinedAt: unknown;
}

export interface Challenge {
  title: string;
  description?: string;
  targetType: string;
  target: number;
  startDate: string;
  endDate: string;
  createdBy: string;
  coachId?: string;
  /** Server-maintained. */
  participantCount: number;
  /** Only a coach or admin may feature a challenge. */
  featured?: boolean;
  createdAt: unknown;
}

export interface ChallengeParticipant {
  /** Server-computed from logs. Self-reporting is what made the old one worthless. */
  progress: number;
  shareProgress: boolean;
  joinedAt: unknown;
}

/** Physical meet-ups, created by organizers. */
export interface Event {
  title: string;
  description?: string;
  /** ISO 8601 instant. */
  startsAt: string;
  endsAt?: string;
  location: string;
  capacity?: number;
  createdBy: string;
  coachId?: string;
  /** Server-maintained. */
  attendeeCount: number;
  createdAt: unknown;
}

export const RSVP_STATUSES = ["going", "maybe", "declined"] as const;
export type RsvpStatus = (typeof RSVP_STATUSES)[number];

export interface EventAttendee {
  rsvp: RsvpStatus;
  callsign?: string;
  respondedAt: unknown;
}

// ─────────────────────────────────────────────────────────────────────────────
// Scores — computed in Functions from logs, displayed by the client
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Read-only to every client. The old app let three screens each compute these
 * differently from local state, which is why the same day showed consistency
 * 33% and 100% depending on which screen you opened last.
 */
export interface Scores {
  streakDays: number;
  consistencyPct: number;
  alignmentScore: number;
  sessionsCompleted: number;
  sessionsSkipped: number;
  computedAt: unknown;
}

// ─────────────────────────────────────────────────────────────────────────────
// Paths
// ─────────────────────────────────────────────────────────────────────────────

/** Canonical document paths, so no caller hand-builds a string. */
export const paths = {
  coach: (coachId: string) => `coaches/${coachId}`,
  template: (coachId: string, templateId: string) => `coaches/${coachId}/templates/${templateId}`,
  exercise: (exerciseId: string) => `exercises/${exerciseId}`,
  user: (uid: string) => `users/${uid}`,
  session: (uid: string, sessionId: string) => `users/${uid}/sessions/${sessionId}`,
  log: (uid: string, logId: string) => `users/${uid}/logs/${logId}`,
  aiProposal: (uid: string, proposalId: string) => `users/${uid}/aiProposals/${proposalId}`,
  scores: (uid: string) => `users/${uid}/derived/scores`,
  entitlement: (uid: string) => `entitlements/${uid}`,
  squad: (squadId: string) => `squads/${squadId}`,
  squadMember: (squadId: string, uid: string) => `squads/${squadId}/members/${uid}`,
  challenge: (challengeId: string) => `challenges/${challengeId}`,
  challengeParticipant: (challengeId: string, uid: string) =>
    `challenges/${challengeId}/participants/${uid}`,
  event: (eventId: string) => `events/${eventId}`,
  eventAttendee: (eventId: string, uid: string) => `events/${eventId}/attendees/${uid}`,
} as const;
