import { describe, expect, it } from "vitest";
import { etaDate, etaWords } from "./eta-words";

const NOW = Date.parse("2026-12-24T10:00:00Z");

describe("the ETA cell (REQ-147 criteria 4 and 10)", () => {
  it("reads a coming estimate as one date and time", () => {
    expect(etaWords("open", "2026-12-24T23:50:00Z", NOW, "UTC").text).toBe("24 Dec, 23:50");
  });

  it("adds the year only when it is not this one", () => {
    expect(etaDate("2027-01-30T09:00:00Z", NOW, "UTC")).toBe("30 Jan 2027, 09:00");
  });

  it("reads a past estimate on awaiting_release as overdue by whole days, the estimate kept for the tooltip", () => {
    const w = etaWords("awaiting_release", "2026-12-22T09:00:00Z", NOW, "UTC");
    expect(w).toEqual({ text: "Overdue by 2 days", overdue: true, was: "22 Dec, 09:00" });
  });

  it("reads one day as day, not days, and under a day as today", () => {
    expect(etaWords("open", "2026-12-23T09:00:00Z", NOW, "UTC").text).toBe("Overdue by 1 day");
    expect(etaWords("open", "2026-12-24T08:00:00Z", NOW, "UTC").text).toBe("Overdue today");
  });

  it("says no estimate where none stands, and never overdue for finished work", () => {
    expect(etaWords("on_hold", null, NOW, "UTC").text).toBe("No estimate");
    expect(etaWords("closed", "2026-12-01T09:00:00Z", NOW, "UTC")).toEqual({ text: "", overdue: false, was: null });
    expect(etaWords("dropped", null, NOW, "UTC").text).toBe("");
  });
});
