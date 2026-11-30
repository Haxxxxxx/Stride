import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import * as client from "../../src/domain/model";
import * as server from "../../functions/src/model";

/**
 * The domain model exists twice: once for the client and once for Cloud Functions,
 * which compile to CommonJS against their own tsconfig and cannot import across the
 * boundary without reshaping the build. Duplication is the lesser evil, but only if
 * drift is impossible — that is this file's job.
 *
 * It also pins the two places the model has to agree with something that is not
 * TypeScript at all: `firestore.rules`.
 */

describe("client and server domain models agree", () => {
  it("has the same roles", () => {
    expect([...server.ROLES]).toEqual([...client.ROLES]);
  });

  it("has the same plans", () => {
    expect([...server.PLANS]).toEqual([...client.PLANS]);
  });

  it("has the same balance units", () => {
    expect([...server.BALANCE_UNITS]).toEqual([...client.BALANCE_UNITS]);
  });

  it("has the same session statuses", () => {
    expect([...server.SESSION_STATUSES]).toEqual([...client.SESSION_STATUSES]);
  });

  it("has the same squad roles", () => {
    expect([...server.SQUAD_ROLES]).toEqual([...client.SQUAD_ROLES]);
  });

  it("has the same proposal statuses", () => {
    expect([...server.PROPOSAL_STATUSES]).toEqual([...client.PROPOSAL_STATUSES]);
  });

  it("only treats plans that exist as active", () => {
    for (const plan of server.ACTIVE_PLANS) {
      expect(client.PLANS).toContain(plan);
    }
  });
});

describe("firestore.rules agrees with the domain model", () => {
  const rules = readFileSync("firestore.rules", "utf8");

  it("gates content on exactly the plans the server calls active", () => {
    // e.g. in ['trial', 'active', 'past_due']
    const match = rules.match(/get\('plan', 'none'\) in \[([^\]]+)\]/);
    expect(match, "hasActivePlan() not found in firestore.rules").toBeTruthy();
    const inRules = match![1]!
      .split(",")
      .map((s) => s.trim().replace(/^'|'$/g, ""))
      .sort();
    expect(inRules).toEqual([...server.ACTIVE_PLANS].sort());
  });

  it("validates sessions against exactly the documented statuses", () => {
    const match = rules.match(/request\.resource\.data\.get\('status', 'planned'\) in\s*\n?\s*\[([^\]]+)\]/);
    expect(match, "session status allowlist not found in firestore.rules").toBeTruthy();
    const inRules = match![1]!
      .split(",")
      .map((s) => s.trim().replace(/^'|'$/g, ""))
      .sort();
    expect(inRules).toEqual([...client.SESSION_STATUSES].sort());
  });

  it("protects every field the model marks protected on the user document", () => {
    // The rules list is the enforcement; the model list is the documentation.
    // They must not diverge, or a field is documented as safe while being writable.
    for (const field of client.USER_PROTECTED_FIELDS) {
      expect(rules, `userProtectedFields() in firestore.rules is missing '${field}'`)
        .toContain(`'${field}'`);
    }
  });

  it("protects every derived session field the model marks protected", () => {
    for (const field of client.SESSION_PROTECTED_FIELDS) {
      expect(rules, `sessionProtectedFields() is missing '${field}'`).toContain(`'${field}'`);
    }
  });

  it("restricts a member's proposal decisions to the documented two", () => {
    for (const decision of client.PROPOSAL_MEMBER_DECISIONS) {
      expect(rules).toContain(`'${decision}'`);
    }
    // "pending" must not be reachable as a member-set status.
    expect(rules).toMatch(/status in \['applied', 'rejected'\]/);
  });

  it("ends with a default-deny catch-all", () => {
    const tail = rules.slice(rules.lastIndexOf("match /{document=**}"));
    expect(tail).toContain("allow read, write: if false;");
  });
});

describe("path helpers", () => {
  it("build the paths the rules match", () => {
    expect(client.paths.user("u1")).toBe("users/u1");
    expect(client.paths.session("u1", "s1")).toBe("users/u1/sessions/s1");
    expect(client.paths.log("u1", "l1")).toBe("users/u1/logs/l1");
    expect(client.paths.aiProposal("u1", "p1")).toBe("users/u1/aiProposals/p1");
    expect(client.paths.scores("u1")).toBe("users/u1/derived/scores");
    expect(client.paths.entitlement("u1")).toBe("entitlements/u1");
    expect(client.paths.template("c1", "t1")).toBe("coaches/c1/templates/t1");
    expect(client.paths.squadMember("s1", "u1")).toBe("squads/s1/members/u1");
    expect(client.paths.challengeParticipant("c1", "u1")).toBe("challenges/c1/participants/u1");
    expect(client.paths.eventAttendee("e1", "u1")).toBe("events/e1/attendees/u1");
  });
});
