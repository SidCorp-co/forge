import { describe, expect, it } from "vitest";
import { attentionFromParam, paramOfList, toggledIn, waitingFromParam, ATTENTION, WAITING_ON } from "./attention-filter";

describe("the Waiting on and Needs attention URL values", () => {
  it("reads a saved link's values in the list's order and keeps the unknown ones apart", () => {
    expect(attentionFromParam("quiet,blocked")).toEqual({ values: ["blocked", "quiet"], unknown: [] });
    expect(attentionFromParam("blocked,late")).toEqual({ values: ["blocked"], unknown: ["late"] });
    expect(waitingFromParam(null)).toEqual({ values: [], unknown: [] });
  });

  it("writes what it reads, so a reloaded URL gives the same filter", () => {
    const chosen = attentionFromParam("overdue,stuck").values;
    expect(paramOfList(chosen, ATTENTION)).toBe("stuck,overdue");
    expect(attentionFromParam(paramOfList(chosen, ATTENTION)).values).toEqual(chosen);
  });

  it("toggles one value without touching the rest", () => {
    expect(toggledIn(["agent"], "me", WAITING_ON)).toEqual(["me", "agent"]);
    expect(toggledIn(["me", "agent"], "me", WAITING_ON)).toEqual(["agent"]);
  });
});
