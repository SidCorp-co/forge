// The rules of the taught-texts views no reader of the page can check: which texts an edit changed out
// of the whole set it carries, when a waiting edit can no longer be put in force, and what a comparison
// keeps, folds and marks inside a reworded line.

import { describe, expect, it } from "vitest";
import { EDITS, editRead } from "@/test/teaching.fixture";
import { diffText } from "./text-diff";
import type { TeachingEdit } from "./types";
import { activeIdOf, asJsonText, changedInList, changedSlugs, changesOf, standingOf } from "./view";

const v = (slug: string, version: number) => ({ slug, version });
const [waiting, active] = EDITS as [TeachingEdit, TeachingEdit, TeachingEdit];

describe("what an edit changed", () => {
  it("names the texts at another version than its base, new to it, or dropped by it, never the ones it carries over", () => {
    expect(changedSlugs([v("a", 1), v("b", 2), v("c", 1)], [v("a", 1), v("b", 1), v("d", 1)])).toEqual(["b", "c", "d"]);
    expect(changedSlugs([v("a", 3)], null)).toEqual(["a"]);
    expect(changedInList(waiting, EDITS)).toEqual(["tier-policy"]);
  });

  it("says it does not know where the base is older than the list", () => {
    expect(changedInList(waiting, [waiting])).toBeNull();
  });

  it("sets each changed text against its base's, a new one against nothing", () => {
    const changes = changesOf(editRead("s2").entries, editRead("s1").entries);
    expect(changes.map((c) => [c.title, c.before === null])).toEqual([["Room reply", false], ["Tier policy", true]]);
    expect(changes[1]?.after).toContain('  "declared": {');
  });
});

describe("where an edit stands", () => {
  it("waits only while the set it was built on is the active one", () => {
    expect(standingOf(waiting, activeIdOf(EDITS))).toBe("waiting");
    expect(standingOf(waiting, "s9")).toBe("outdated");
    expect(standingOf({ state: "candidate", baseId: null }, null)).toBe("waiting");
    expect(standingOf(active, active.id)).toBe("active");
  });
});

describe("a comparison", () => {
  it("marks the words changed inside a reworded line and folds what stands", () => {
    const before = "one\n\ntwo\n\nthree\n\nthe quick brown fox runs\n\nlast";
    const lines = diffText(before, before.replace("brown", "red"));
    expect(lines.map((l) => l.kind)).toEqual(["gap", "same", "reworded", "same"]);
    const reworded = lines[2];
    expect(reworded?.kind === "reworded" && reworded.parts).toEqual([
      { mark: "same", text: "the quick " },
      { mark: "removed", text: "brown" },
      { mark: "added", text: "red" },
      { mark: "same", text: " fox runs" },
    ]);
  });

  it("shows a line of other words as one removed and one added", () => {
    expect(diffText("alpha beta gamma", "nothing alike here").map((l) => l.kind)).toEqual(["removed", "added"]);
  });

  it("lays out a policy as JSON and leaves prose alone", () => {
    expect(asJsonText('{"a":1}')).toBe('{\n  "a": 1\n}');
    expect(asJsonText("{not json}")).toBeNull();
    expect(asJsonText("## Prose")).toBeNull();
  });
});
