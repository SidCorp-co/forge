// FB-122: ISSUE_SCOPE_HELD names the holding run by the id its box declared it under, so the Runs
// list's search finds a run by that id as well as by core's.

import type { RunStanding } from "@forge/contracts/run-standing";
import { describe, expect, it } from "vitest";
import { runSearchText } from "./runs-list";

const run = (over: Partial<RunStanding>) => ({ id: "0f6c1e2a-0000-4000-8000-000000000001", boxRunId: null, title: "Build", issue: null, device: null, release: null, issues: [], requirements: [], work: [], ...over }) as RunStanding;

describe("the Runs search", () => {
  it("finds a run by the box run id a refusal names", () => {
    expect(runSearchText(run({ boxRunId: "iss-12-r2-a7f3" }))).toContain("iss-12-r2-a7f3");
  });

  it("finds a run by core's id too", () => {
    expect(runSearchText(run({}))).toContain("0f6c1e2a");
  });

  // ISS-2094 criterion 16: the row reads its work in words, so the search finds it by those words
  it("finds a run by the title its row shows, an issue's own or its parent's", () => {
    const work = [{ key: "ISS-7", title: "Upload holds the lease", parent: { key: "ISS-2", title: "Masters keep working" } }];
    expect(runSearchText(run({ issues: ["ISS-7"], work }))).toContain("Upload holds the lease ISS-2 Masters keep working");
  });

  it("finds nothing for an id no run carries", () => {
    expect(runSearchText(run({ boxRunId: "iss-12-r2-a7f3" }))).not.toContain("iss-99-r1");
  });
});
