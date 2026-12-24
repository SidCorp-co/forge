import { describe, expect, it } from "vitest";
import { waitingLabel } from "./waiting-words";

describe("the Waiting on cell's label (REQ-147 criterion 7)", () => {
  it("keeps a short act beside who", () => {
    expect(waitingLabel({ who: "Release", act: "cut it" })).toEqual({ who: "Release", act: "cut it", full: "Release · cut it" });
  });
  it("leaves a long internal act to the hover, whole", () => {
    const w = waitingLabel({ who: "Release", act: "clear the refusal, then cut by hand", rule: "the cut was refused" });
    expect(w.act).toBeNull();
    expect(w.who).toBe("Release");
    expect(w.full).toBe("Release · clear the refusal, then cut by hand — the cut was refused");
  });
  it("reads a wait with no act as its who", () => {
    expect(waitingLabel({ who: "Anna", act: "" })).toEqual({ who: "Anna", act: null, full: "Anna" });
  });
});
