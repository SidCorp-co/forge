import { describe, expect, it } from "vitest";
import { paramOf, presetCount, selectionOf, statusCounts, STATUS_CHIPS, toggled, visibleChips } from "./status-filter";

const buckets = { byStatus: { closed: 1419, dropped: 396, open: 39, draft: 42, reopen: 167, on_hold: 56, in_progress: 19, awaiting_release: 5 } };
const counts = () => {
  const c = statusCounts(buckets);
  if (!c) throw new Error("no counts");
  return c;
};

describe("the status chips (REQ-147 BC-1, BC-2)", () => {
  it("counts closed and dropped apart, and the whole as their sum", () => {
    expect(counts().by.closed).toBe(1419);
    expect(counts().by.dropped).toBe(396);
    expect(counts().all).toBe(2143);
  });

  it("names exactly the stored statuses, none of them a grouping", () => {
    expect([...STATUS_CHIPS].sort()).toEqual(["approved", "awaiting_release", "closed", "draft", "dropped", "in_progress", "needs_info", "on_hold", "open", "reopen"]);
  });

  it("holds the presets as the sums of their statuses: 286 default, 328 unfinished, 2143 all", () => {
    expect(presetCount(counts(), "default")).toBe(286);
    expect(presetCount(counts(), "unfinished")).toBe(328);
    expect(presetCount(counts(), "all")).toBe(2143);
  });

  it("leaves out an empty status unless it is the chosen one", () => {
    expect(visibleChips(counts(), [])).not.toContain("approved");
    expect(visibleChips(counts(), ["approved"])).toContain("approved");
  });

  it("has no counts until the search has answered", () => {
    expect(statusCounts(undefined)).toBeNull();
  });
});

describe("the selection in the URL (REQ-147 BC-5, criterion 8)", () => {
  it("opens on unfinished work without drafts, and a draft is shown only by choosing it", () => {
    const s = selectionOf(null);
    expect(s.preset).toBe("default");
    expect(s.statuses).not.toContain("draft");
    expect(s.statuses).not.toContain("closed");
    expect(s.statuses).not.toContain("dropped");
    expect(selectionOf("unfinished").statuses).toContain("draft");
    expect(selectionOf("all").statuses).toBeNull();
  });

  it("reads a status word that is not stored as the default, not as a guess", () => {
    expect(selectionOf("moving").preset).toBe("default");
  });

  it("round-trips: a list written to the URL reads back as the same rows", () => {
    for (const list of [["closed"], ["dropped", "closed"], ["draft", "open"]] as const) {
      const param = paramOf(list);
      expect([...(selectionOf(param).statuses ?? [])].sort()).toEqual([...list].sort());
    }
    expect(paramOf(selectionOf("unfinished").statuses ?? [])).toBe("unfinished");
    expect(paramOf(selectionOf(null).statuses ?? [])).toBe("");
  });

  it("replaces a preset by the one chip chosen, then adds and drops chips", () => {
    expect(toggled(selectionOf(null), "closed")).toEqual(["closed"]);
    expect(toggled(selectionOf("closed"), "dropped")).toEqual(["closed", "dropped"]);
    expect(toggled(selectionOf("closed,dropped"), "closed")).toEqual(["dropped"]);
  });
});
