// ISS-962: a gate issue its release's range could not place is named in the Technical view, never assumed absent.
// @direct-test-of packages/web-v2/src/features/releases/components/release-technical.tsx

import { screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ReleasePage } from "@forge/contracts/release-page";
import { releasePage, TECHNICAL } from "@/test/release-page";
import { renderWithQuery } from "@/test/render";
import { Technical } from "./release-technical";

vi.mock("@/lib/navigation/router", async () => (await import("@/test/navigation")).navigationDouble());

const read = (unchecked: Extract<ReleasePage["shipped"], { state: "read" }>["unchecked"]) => {
  const shipped = releasePage().shipped;
  if (shipped.state !== "read") throw new Error("the fixture reads its range");
  return { ...shipped, unchecked };
};

describe("the gate issues outside the roster the range could not place (ISS-962)", () => {
  it("names each with why", () => {
    const shipped = read([{ issueKey: "ISS-144", commit: null, why: "its merge names no commit" }]);
    renderWithQuery(<Technical page={releasePage({ view: "developer", technical: TECHNICAL, shipped })} slug="forge" />);
    const unchecked = screen.getByTestId("page-technical-unchecked");
    expect(unchecked).toHaveTextContent("Not checked");
    expect(unchecked).toHaveTextContent("ISS-144: its merge names no commit");
  });

  it("draws nothing where none went unplaced, or where the reading predates the check", () => {
    for (const unchecked of [[], null]) {
      const { unmount } = renderWithQuery(
        <Technical page={releasePage({ view: "developer", technical: TECHNICAL, shipped: read(unchecked) })} slug="forge" />,
      );
      expect(screen.queryByTestId("page-technical-unchecked")).toBeNull();
      unmount();
    }
  });
});

describe("the replay's reply shape, before and after (REQ-112 c5)", () => {
  const replay = { verdict: "pass" as const, reason: "ok", checkedAt: "2026-12-29T00:00:00.000Z", threads: 1, replies: 3, findings: [], reopened: 0 };
  const side = (n: number) => ({ replies: n, questions: n + 1, questionsInShape: n + 2, medianLines: n + 3, longestLines: n + 4 });

  it("shows each figure recorded, then regenerated", () => {
    const technical = { ...TECHNICAL, replay: { ...replay, shape: { before: side(10), after: side(20) } } };
    renderWithQuery(<Technical page={releasePage({ view: "developer", technical })} slug="forge" />);
    const row = screen.getByTestId("page-technical-replay-shape").querySelector('[data-figure="longestLines"]');
    expect(row).toHaveTextContent("Longest lines1424");
  });

  it("shows the pictures each side carried over what owed one", () => {
    const pictures = (n: number) => ({ screens: n, screensPictured: n - 1, flowsAndChoices: n + 1, flowsAndChoicesPictured: 0, unrecorded: 0 });
    const shape = { before: { ...side(10), pictures: pictures(4) }, after: { ...side(20), pictures: pictures(2) } };
    renderWithQuery(<Technical page={releasePage({ view: "developer", technical: { ...TECHNICAL, replay: { ...replay, shape } } })} slug="forge" />);
    const rows = screen.getByTestId("page-technical-replay-shape");
    expect(rows.querySelector('[data-figure="screensPictured"]')).toHaveTextContent("Screens pictured3/41/2");
    expect(rows.querySelector('[data-figure="flowsPictured"]')).toHaveTextContent("Flows pictured0/50/3");
  });

  it("draws nothing for a replay row that kept no shape", () => {
    renderWithQuery(<Technical page={releasePage({ view: "developer", technical: { ...TECHNICAL, replay: { ...replay, shape: null } } })} slug="forge" />);
    expect(screen.queryByTestId("page-technical-replay-shape")).toBeNull();
  });
});
