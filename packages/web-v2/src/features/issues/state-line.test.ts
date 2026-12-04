import { describe, expect, it } from "vitest";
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
