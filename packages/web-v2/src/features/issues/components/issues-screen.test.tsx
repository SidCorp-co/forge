// The Issues page is one table with filters (REQ-147 BC-3, ISS-2291 c26): none of the strips, groups,
// view tabs or raw tokens it replaced is drawn.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IssuesScreen } from "./issues-screen";

vi.mock("@/lib/navigation/router", async () => (await import("@/test/navigation")).navigationDouble());

const row = {
  id: "i1",
  projectId: "p1",
  issSeq: 7,
  displayId: "ISS-7",
  title: "One table",
  status: "in_progress",
  priority: "high",
  assigneeId: null,
  updatedAt: "2026-12-27T00:00:00.000Z",
  createdAt: "2026-12-27T00:00:00.000Z",
  moves: [],
};

const answer = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

afterEach(() => vi.unstubAllGlobals());

describe("the Issues page", () => {
  it("draws the table and filters, and none of what they replaced", async () => {
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) =>
      (input instanceof Request ? input.url : input.toString()).includes("/issues/search")
        ? answer({ items: [row], total: 1, buckets: { byStatus: { in_progress: 1 }, waitingOnPersonByStatus: {} } })
        : new Promise<Response>(() => {}),
    );
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <IssuesScreen scope={{ projectId: "p1", slug: "forge" }} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.getByText("One table")).toBeTruthy());
    const page = document.body.textContent ?? "";
    for (const gone of ["Moving", "Closed in 14 days", "Group by", "agents running", "Open / Closed", "is:", "Owner and age"]) expect(page).not.toContain(gone);
    expect(screen.queryAllByRole("tab")).toEqual([]);
    expect([...document.querySelectorAll("thead th")].map((th) => th.textContent?.trim())).not.toContain("Owner");
  });
});
