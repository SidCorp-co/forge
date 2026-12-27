import { describe, expect, it } from "vitest";
import { productCopy } from "@/lib/i18n/product-copy";
import { releaseStandingOf } from "./release-standing";

// REQ-71 BC-6: where the owner deploys, a release ends at its last merge and asks for no production;
// otherwise it names where it runs, and one with nowhere to run says so.

const t = productCopy("en");
const date = (iso: string) => iso.slice(0, 10);
const base = {
  releasedAt: null,
  approval: null,
  approvalRequired: true,
  landedOn: null,
  deployed: true,
  verified: { level: "none", proven: 0, total: 0, check: null, provider: null, judgedOn: null },
  waitingOn: { says: { rule: { key: "releases.rule.acceptedMerges" } } },
} as unknown as Omit<Parameters<typeof releaseStandingOf>[0], "state" | "production" | "ownerDeploys">;

type Facts = Parameters<typeof releaseStandingOf>[0];

const standing = (r: Partial<Facts>) => {
  const facts: Facts = { ...base, state: "awaiting_approval", production: null, ownerDeploys: false, ...r };
  return releaseStandingOf(facts, t, date);
};

describe("a release whose owner deploys", () => {
  it("ends at merge and asks for the approval, never for a production environment", () => {
    const s = standing({ ownerDeploys: true });
    expect(s.goesTo).toBe("Ends at merge, the owner deploys");
    expect(s.next).toBe("Approve the release");
  });

  it("says the agent merges it once accepted, and reads merged once out", () => {
    const merging = standing({ ownerDeploys: true, state: "in_progress" });
    expect(merging.status).toBe("Accepted, merging");
    expect(merging.next).toBe("Wait while the agent merges it");
    const out = standing({ ownerDeploys: true, state: "shipped", releasedAt: "2026-10-25T09:00:00Z" });
    expect(out.status).toBe("Merged 2026-10-25");
    expect(out.next).toBeNull();
  });
});

// ISS-2176 (FB-1285): catalog's page said the agent merges a promotion only its owner merges
describe("a release whose requests a person merges", () => {
  it("never says the agent merges it", () => {
    const waitingOn = { says: { rule: { key: "releases.rule.personMerges" } } } as unknown as Facts["waitingOn"];
    expect(standing({ ownerDeploys: true, state: "in_progress", waitingOn }).next).toBe("A person merges it on the host");
  });
});

describe("any other release", () => {
  it("names the approver by the grant that approves it, not by a role (ISS-2105)", () => {
    expect(standing({}).approver).toBe("A release approver");
  });

  it("names where it runs", () => {
    const s = standing({ production: { name: "production", url: "https://app.example.com" } });
    expect(s.goesTo).toBe("production");
    expect(s.next).toBe("Approve the release");
  });

  it("asks for a production environment where it has none", () => {
    const s = standing({});
    expect(s.goesTo).toBe("No production");
    expect(s.next).toBe("Add a production environment, then approve");
  });
});

// catalog-api 0.2.0 (owner, 2026-10-26): a landing on `dev` read "Released" with nothing next, when
// production review and promotion was still the owner's.
describe("a release that landed on a branch production does not deploy from", () => {
  it("says where it landed and that production does not serve it, and asks the approver to promote it", () => {
    const s = standing({ state: "landed", landedOn: "dev", releasedAt: "2026-10-26T04:34:06Z" });
    expect(s.status).toBe("Landed on dev, not in production");
    expect(s.next).toBe("Review it and promote it to production");
  });

  it("asks nothing where no release approval is required: the landing is its delivery", () => {
    const s = standing({ state: "landed", landedOn: "dev", approvalRequired: false });
    expect(s.status).toBe("Landed on dev, not in production");
    expect(s.next).toBeNull();
  });
});

// REQ-36 BC-18, BC-19 (catalog-api 0.2.0, 2026-10-27): 26/26 proven on commits judged locally while
// dev served older code. On a project naming its testing environment the count is of passes there.
describe("a release of a project that names its testing environment", () => {
  const onDev = (proven: number, total: number) =>
    ({ level: proven === total ? "criteria" : "some_criteria", proven, total, check: "landed", provider: null, judgedOn: "dev" }) as const;

  it("asks for it to be judged on dev before the owner's review", () => {
    const s = standing({ state: "landed", landedOn: "release/stg", verified: onDev(0, 26) });
    expect(s.next).toBe("Have it judged on dev first");
  });

  it("asks the owner once every one has passed on dev", () => {
    expect(standing({ state: "landed", landedOn: "release/stg", verified: onDev(3, 26) }).next).toBe("Have it judged on dev first");
    expect(standing({ state: "landed", landedOn: "release/stg", verified: onDev(26, 26) }).next).not.toBe("Have it judged on dev first");
  });
});

describe("a shipped release of a project with no production environment (ISS-2188)", () => {
  it("reads released, not deployed, never a dated release", () => {
    const s = standing({ state: "shipped", releasedAt: "2026-12-24T08:15:29Z", deployed: false });
    expect(s.status).toBe("Released, not deployed");
    expect(standing({ state: "shipped", releasedAt: "2026-12-24T08:15:29Z" }).status).toBe("Released 2026-12-24");
  });
});
