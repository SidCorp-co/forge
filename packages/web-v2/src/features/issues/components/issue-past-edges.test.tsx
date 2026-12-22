// REQ-43 BC-8: a retracted wait is a past item, listed under the issue's Activity and never in its rail.
//
// @direct-test-of packages/web-v2/src/features/issues/components/issue-past-edges.tsx

import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fakeCore, renderWithQuery } from "@/test/render";
import { IssuePastEdges } from "./issue-past-edges";

const edge = (id: string, expired: boolean) => ({ id, kind: "blocks", fromIssueId: "i1", toIssueId: "i2", fromDisplayId: "ISS-1", toDisplayId: "ISS-2", expired, holds: false, createdAt: "2026-12-01T00:00:00Z" });

describe("an issue's past waits", () => {
  it("lists only the retracted ones, folded", async () => {
    fakeCore((c) => (c.path.startsWith("/issues/i1/dependencies") ? { body: { outgoing: [edge("e1", true), edge("e2", false)], incoming: [] } } : undefined));
    renderWithQuery(<IssuePastEdges issueId="i1" projectId="p1" />);
    const fold = await screen.findByTestId("past-edges");
    expect(fold).toHaveTextContent("Expired (1)");
    expect(fold.querySelectorAll("li")).toHaveLength(1);
  });

  it("draws nothing where no wait was retracted", async () => {
    fakeCore((c) => (c.path.startsWith("/issues/i1/dependencies") ? { body: { outgoing: [edge("e2", false)], incoming: [] } } : undefined));
    renderWithQuery(<IssuePastEdges issueId="i1" projectId="p1" />);
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId("past-edges")).toBeNull();
  });
});
