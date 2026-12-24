import { beforeEach, describe, expect, it } from "vitest";
import { assistantFilters } from "./assistant-filters";

describe("the assistant's filter marks (REQ-41 BC-7)", () => {
  beforeEach(() => assistantFilters.mark({}, true));

  it("keeps a mark while the URL holds the assistant's value and forgets it once the person changes it", () => {
    assistantFilters.mark({ priority: "high" }, true);
    assistantFilters.forgetChanged(new URLSearchParams("priority=high"));
    expect(assistantFilters.get().get("priority")).toBe("high");
    assistantFilters.forgetChanged(new URLSearchParams("priority=low"));
    expect(assistantFilters.get().size).toBe(0);
  });

  it("holds a per-chip mark while its class is in the comma list, and forgets it when the person drops that chip", () => {
    // planted: `waiting:agent` was compared to a param of that literal name, so it was forgotten at once and no chip read orange
    assistantFilters.mark({ "waiting:agent": "agent", "waiting:issue": "issue" }, true);
    assistantFilters.forgetChanged(new URLSearchParams("waiting=agent,issue"));
    expect([...assistantFilters.get().keys()].sort()).toEqual(["waiting:agent", "waiting:issue"]);
    assistantFilters.forgetChanged(new URLSearchParams("waiting=agent"));
    expect([...assistantFilters.get().keys()]).toEqual(["waiting:agent"]);
  });
});
