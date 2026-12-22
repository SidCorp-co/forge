import { describe, expect, it } from "vitest";
import { personRecord, personText, refusedShape } from "./person-text";

describe("personText (REQ-43 BC-7)", () => {
  const planted: Record<string, string> = {
    code: "IDEA_OFFER_ITEM_UNKNOWN",
    "code (2)": "PREVIEW_RUNNER_UNSUPPORTED",
    path: "Code: packages/core/src/feedback/service.ts:verifyFeedback",
    "absolute path": "Saved to /home/dev/forge-local-docs/page.html",
    sha: "A person with database access reads job 8f9b7d09 rows",
    uuid: "Run 3155135e-4df1-4e23-a18f-eab9ca0fdd72 failed",
    "field name": "Updated mergedAt mergedCommitSha",
    "dotted field": "sessionContext.lease.renewedAt moved",
    lease: "Held by forge-master-sid-xeon-1",
    "snake field": "Ended (run_session_ended) after tokens revoked_at",
    "two-part permission": "May project.write",
    "code span": "Call `forge_needs_you()` first",
  };
  for (const [shape, text] of Object.entries(planted))
    it(`refuses a ${shape}`, () => {
      expect(refusedShape(text)).not.toBeNull();
      expect(personText(text)).toBeNull();
    });

  it("keeps readable sentences and drops only the coded one", () => {
    expect(personText("The reviewer is away. IDEA_OFFER_FORBIDDEN stopped it.")).toBe("The reviewer is away.");
  });

  it("keeps plain words, names and dates", () => {
    expect(personText("Lan answered on 12 Dec at 10:30, so it moves on.")).toBe("Lan answered on 12 Dec at 10:30, so it moves on.");
    expect(personText("Fixed on GitHub for iPhone users")).toBe("Fixed on GitHub for iPhone users");
  });

  it("returns null for nothing, never an empty stub", () => {
    expect(personText("")).toBeNull();
    expect(personText(null)).toBeNull();
  });
});

describe("personRecord (REQ-43 BC-7)", () => {
  it("drops the commit, the evidence files and who judged, and cuts a value to its readable sentences", () => {
    const shown = personRecord({
      lead: null,
      fields: [
        { key: "criterion", value: "A verdict shows as a mark.", over: 0 },
        { key: "commit", value: "4e00e0bd5bff5ff873032eb581e71c7468ce310a", over: 0 },
        { key: "evidence", value: "j859-bc10-account.txt", over: 0 },
        { key: "why", value: "Counts moved. It reads CLASSIFICATION_BELOW_MEASURED.", over: 3 },
        { key: "note", value: "PREVIEW_RUNNER_UNSUPPORTED", over: 0 },
      ],
    });
    expect(shown.fields.map((f) => [f.key, f.value, f.over])).toEqual([
      ["criterion", "A verdict shows as a mark.", 0],
      ["why", "Counts moved.", 0],
    ]);
  });
});
