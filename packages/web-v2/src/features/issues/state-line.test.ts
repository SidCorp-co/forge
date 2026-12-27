import { describe, expect, it } from "vitest";
import { stateLineOf } from "./held-line";
import { isDesignItem, readsReadyToReview, stateLineKey } from "./state-line";

const standing = (state: string, group: string, kind = "master") => ({ state, attentionGroup: group, waitingOn: { kind } }) as never;

describe("what a person reads of where an item stands", () => {
  it("never says awaiting release of a design item, and points at its files", () => {
    expect(stateLineKey(standing("awaiting_release", "moving"), true, true)).toBe("issues.stateLine.reviewFiles");
    expect(stateLineKey(standing("awaiting_release", "moving"), true, false)).toBe("issues.stateLine.review");
    expect(stateLineKey(standing("awaiting_release", "moving"), false, true)).toBe("issues.stateLine.built");
    expect(readsReadyToReview("awaiting_release", true)).toBe(true);
    expect(readsReadyToReview("in_progress", true)).toBe(false);
  });

  it("puts a person's answer, stuck and done ahead of the status", () => {
    expect(stateLineKey(standing("needs_info", "paused", "answer"), false, false)).toBe("issues.stateLine.answer");
    expect(stateLineKey(standing("in_progress", "stuck"), false, false)).toBe("issues.stateLine.stuck");
    expect(stateLineKey(standing("closed", "done"), true, true)).toBe("issues.stateLine.done");
    expect(stateLineKey(standing("in_progress", "moving"), false, false)).toBe("issues.stateLine.moving");
  });

  it("reads a design item from its workflow revisions, a design label or a title that opens with Design", () => {
    expect(isDesignItem({ title: "Design the app", labels: [], proposesWorkflows: [] })).toBe(true);
    expect(isDesignItem({ title: "Fix a bug", labels: [{ name: "Design" }] as never, proposesWorkflows: [] })).toBe(true);
    expect(isDesignItem({ title: "Fix a bug", labels: [], proposesWorkflows: [{}] as never })).toBe(true);
    expect(isDesignItem({ title: "Redesign the footer", labels: [], proposesWorkflows: [] })).toBe(false);
  });
});

describe("a hold's line names what is needed and from whom (ISS-2096 c18, c19)", () => {
  const held = (kind: string, who: object, rule: object) =>
    ({ state: "needs_info", attentionGroup: "queued", waitingOn: { kind, says: { who, rule } } }) as never;
  const supply = { key: "issues.standing.who.supply" };
  const answered = {
    key: "issues.rule.answered",
    vars: { reason: { key: "issues.blocker.stillWaits", vars: { why: "a payment gateway key" } }, who: supply },
  };
  const owner = { key: "standing.who.named", vars: { name: "the owner" } };
  const open = { key: "issues.rule.parked" };

  it("an answered resource hold says what is needed and who supplies it", () => {
    expect(stateLineOf(held("answer", supply, answered), false, false, false, "en")).toEqual({
      key: "issues.stateLine.needs",
      vars: { need: "a payment gateway key", who: "a person" },
    });
    expect(stateLineOf(held("person", owner, answered), false, false, false, "en").vars?.who).toBe("the owner");
  });

  it("an unanswered question still says it waits for an answer, from whom core names", () => {
    expect(stateLineOf(held("person", owner, open), false, false, false, "en")).toEqual({
      key: "issues.stateLine.answerFrom",
      vars: { who: "the owner" },
    });
    expect(stateLineOf(held("answer", supply, open), false, false, false, "en")).toEqual({ key: "issues.stateLine.answer" });
  });
});
