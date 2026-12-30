// @direct-test-of packages/web-v2/src/features/project-status/product-debt-hooks.ts
// @direct-test-of packages/web-v2/src/features/project-status/api.ts
// @direct-test-of packages/web-v2/src/routes/_workspace/projects/$slug/product-debt/index.tsx
import type { ProductDebtList } from "@forge/contracts/product-debt";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderWithQuery } from "@/test/render";
import { ProductDebtScreen } from "./product-debt-list";

vi.mock("@/lib/navigation/router", async () => (await import("@/test/navigation")).navigationDouble());

// ISS-2336: the list a person opens from the status page. A long group shows its first page and reads
// the next one from where core's `more` says it starts, never by counting what the page drew.

const item = (n: number) => ({
  id: `f${n}`,
  key: `FB-${n}`,
  title: `Feedback ${n}`,
  at: `2026-12-0${n}T00:00:00.000Z`,
  clear: { by: "issue" as const, issues: [`ISS-${n}`], door: "" },
});
const empty = { count: 0, items: [], more: null };
const first: ProductDebtList = {
  asOf: "2026-12-27T00:00:00.000Z",
  total: 3,
  groups: {
    feedback: { count: 3, items: [item(1)], more: { remaining: 2, next: "/api/projects/p/product-debt?group=feedback&offset=1&limit=1" } },
    issues: empty,
    requirements: empty,
    designs: { ...empty, clearedBy: [] },
  },
};
const calls: unknown[] = [];

vi.mock("../api", () => ({
  projectStatusApi: {
    productDebt: (_: string, page?: { group: string; offset: number }) => {
      calls.push(page ?? null);
      return Promise.resolve(page ? { ...first, groups: { feedback: { count: 3, items: [item(2), item(3)], more: null } } } : first);
    },
  },
}));

describe("the product debt list", () => {
  it("reads a long group's next page at the offset core named, and adds it under the first", async () => {
    renderWithQuery(<ProductDebtScreen projectId="p" slug="hop" />);
    fireEvent.click(await screen.findByText("Feedback", { selector: "button *" }));
    expect(screen.getByText("Feedback 1")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("debt-more"));
    await waitFor(() => expect(screen.getByText("Feedback 3")).toBeInTheDocument());
    expect(calls).toEqual([null, { group: "feedback", offset: 1 }]);
    expect(screen.queryByTestId("debt-more")).toBeNull();
  });
});
