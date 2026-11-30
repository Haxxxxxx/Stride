# Phase 1 migration plan

Phase 1 replaces the data model and the security rules. The old shape and the new
shape do not overlap, so something has to happen to any data that already exists.

**This is blocked on one unanswered question (§5.6 of the handover brief): reuse
`stride-a333e`, or start a clean project?** Both branches are written out below so
the answer can be given in a sentence and executed the same day. Nothing in this
plan has been run — no script here has touched a live project.

---

## What changes

| Old | New | Note |
| --- | --- | --- |
| `users/{uid}.betaValidated` | `entitlements/{uid}.plan` | The gate moves into the rules |
| *(role implied by email)* | custom claim `role` | Never in a document |
| `users/{uid}/programs/{id}` with `weeks[]` | `coaches/{c}/templates/{id}` + `users/{uid}/sessions/{id}` | Template + dated sessions |
| `users/{uid}/workoutLogs/{id}` | `users/{uid}/logs/{id}` | New set model |
| `users/{uid}/behaviorState/{doc}` | `users/{uid}/derived/scores` | Server-computed, read-only |
| `users/{uid}/rateLimits/{date}` | `aiUsage/{...}` | Server-only; client cap was advisory |
| `squads/{id}/members/{uid}` client-written | callable `joinSquad` | Code is verified server-side |
| `challenges/{id}/participants` self-reported progress | Functions-computed | Phase 5 computes it |
| `betaCodes` client-readable | server-only | Callable checks and burns |
| `walletIndex` | *removed* | Wallet auth deleted in Phase 0 |

Collections the new rules deny outright: `programs`, `workoutLogs`, `behaviorState`,
`rateLimits`, `walletIndex`. A client still running old code will start failing on
those paths the moment the rules deploy — see *Sequencing*.

---

## Branch A — clean project (recommended)

Fastest, and it removes every question about half-migrated documents. Appropriate
if the beta cohort is small enough to re-onboard, which is the likely case.

1. Create a new Firebase project. Keep `stride-a333e` running, untouched, read-only.
2. Deploy rules, indexes and Functions to the new project.
3. Seed `coaches/{coachId}` for the real coach, and set their `role`/`coachId`
   claims with `setUserRole`.
4. Seed the `exercises` library (kettlebell-first).
5. Invite beta users to sign up again. Each sign-in calls `bootstrapAccount`,
   which grants a `member` claim and a trial entitlement.
6. Export the old project's Firestore to GCS and keep it as an archive. Do not
   import it.
7. Decommission `stride-a333e` only once the owner confirms nobody is on it.

**Cost**: beta users lose their history. **Benefit**: no migration code to write,
test and trust; no dual-read period; no chance of a partially-migrated account.

### What to hand existing beta users
If their history matters, export per-user summaries (total sessions, streak at
cutover) from the old project and seed them as a single `derived/scores` document
in the new one. That is a one-way, read-only import of five numbers — far cheaper
than migrating the documents themselves.

---

## Branch B — reuse `stride-a333e`

Appropriate only if beta accounts must keep their history and identity.

**Prerequisite: a full export, verified restorable, before anything is written.**

```bash
gcloud firestore export gs://<bucket>/pre-phase1-$(date +%Y%m%d) --project stride-a333e
```

Then restore that export into a *scratch* project and run the whole migration there
first. A migration that has only ever run against the project it is migrating has
not been tested.

### Steps

1. **Backfill claims.** For every user, set `role: "member"`. Set `role: "coach"`
   plus `coachId` for the coach. Claims only reach a client on token refresh;
   `setUserRole` already revokes refresh tokens.

2. **Create entitlements.** For each existing user, write `entitlements/{uid}`:
   - `betaValidated === true` → `plan: "active"` with a grace `periodEndsAt`, so
     existing beta users are not locked out the moment the rules deploy.
   - otherwise → `plan: "trial"` with a fresh `trialEndsAt`.
   Run this **before** deploying the rules. The entitlement gate denies content to
   anyone without a live plan, so an un-backfilled user is locked out instantly.

3. **Seed the coach and the exercise library**, as in Branch A.

4. **Convert programs to templates and sessions.** For each active
   `users/{uid}/programs/{id}`:
   - Build one `coaches/{coachId}/templates/{id}` from the week/day structure,
     mapping each `weeks[w].days[d]` to a `TemplateSession` with
     `dayOffset = w * 7 + d`.
   - Lay sessions onto the calendar from `program.createdAt`, writing
     `users/{uid}/sessions/{id}` with a real `date`.
   - Map each old `Exercise {name, sets, reps, rest}` to a single `straight` block
     with one `BlockItem`. **`reps` is a free-text string in the old model**, so:
     - `/^\d+$/` → `PlannedSet.reps`
     - `/^(\d+)\s*s(ec)?$/i` → `PlannedSet.timeSec`
     - a range like `8-10` → `reps` = the lower bound, original kept in `notes`
     - anything else → `notes`, with `reps` unset, flagged for coach review
   - Do **not** attempt to infer `loadKg`: the old model never recorded planned
     load. Leave it unset.

5. **Convert workout logs.** `workoutLogs/{id}` → `logs/{id}`. The known corruption
   from Phase 0's audit must be handled explicitly, not copied:
   - Old timed sets stored **seconds in `repsCompleted`**. Where the planned reps
     string matched a duration, move the value to `LoggedSet.timeSec` and leave
     `reps` unset. Where it is ambiguous, write both into `notes` and set neither —
     a wrong number is worse than a missing one, because scores are computed from it.
   - `completedAt` was a string; parse to a server-comparable timestamp.
   - Old logs have no per-set timestamps. Set `loggedAt` to the session's
     `completedAt` and accept the loss of intra-session timing.

6. **Drop behaviour state.** Do not migrate `behaviorState`. Its merge-by-max sync
   means the stored values are not trustworthy, and Phase 5 recomputes scores from
   logs anyway. Write an initial `derived/scores` by running the Phase 5 scorer over
   the migrated logs, once it exists. Until then, leave it absent and let the UI
   show "—" rather than a number nobody can defend.

7. **Squads and challenges.** Keep the documents. Recompute every counter from its
   subcollection (`memberCount`, `participantCount`) rather than trusting the stored
   value — any user could previously write those. Reset challenge `progress` to 0;
   Phase 5 recomputes it.

8. **Delete** `walletIndex`, and the deployed `walletSignIn` function. **This locks
   out any wallet-only account** — the owner must confirm first, and those accounts
   should be identified and contacted before it happens.

9. **Clean up legacy subcollections** (`programs`, `workoutLogs`, `behaviorState`,
   `rateLimits`) only after the new app has been live and verified for a full billing
   period. They are denied by the rules, so they are inert; deleting them early
   destroys the only rollback path.

### Sequencing — the part that matters

The rules and the client must not swap at the same moment.

1. Backfill claims and entitlements (old rules still deployed, old client still works).
2. Deploy the new Functions (additive — nothing calls them yet).
3. Run the data conversion, writing new collections **alongside** the old ones.
4. Verify in the scratch project, then spot-check in production with a test account.
5. Deploy the new client.
6. Deploy the new rules **last**.

Between steps 5 and 6 a new client runs against old rules, which are more permissive —
that works. The reverse order would break every old client still open in a tab.

### Rollback

Up to step 6, rollback is "deploy the previous client". After step 6, it is "deploy
the previous rules", which works because step 9 has not run and the old collections
are still intact. That is why step 9 waits.

---

## Risks

| Risk | Mitigation |
| --- | --- |
| A user is missed by the entitlement backfill and is locked out | Backfill before the rules deploy; add an alert on `permission-denied` rates; `bootstrapAccount` creates a trial for anyone who slips through |
| Free-text `reps` parsed wrong, corrupting volume | Parse conservatively, flag ambiguity for coach review, never guess |
| Claims not refreshed, so a coach looks like a member | `setUserRole` revokes refresh tokens; the client calls `readClaims(true)` after bootstrap |
| Counters still wrong after migration | Recount from subcollections rather than trusting stored values |
| Wallet-only accounts silently lose access | Identify and contact them before deleting `walletSignIn`; needs owner sign-off |
| Migration script run twice | Every write is keyed by document id and idempotent; record each step in `migrations/{step}` (server-only) |

---

## Still needed from the owner

1. **Reuse `stride-a333e` or start clean?** Everything above branches on this.
2. **Trial length** — currently `TRIAL_DAYS = 14` in `functions/src/model.ts`.
3. **AI balance denomination** — currently `credits`, carried by `aiBalanceUnit`.
4. **Does the beta-code gate survive?** Both coexist today; entitlement is the real
   gate, the beta code can be retired in one commit.
5. **Confirmation before deleting `walletSignIn`** and any wallet-only accounts.
