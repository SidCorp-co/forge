// @direct-test-of packages/web-v2/src/features/project-status/components/product-debt-part.tsx
// @direct-test-of packages/web-v2/src/lib/routes/status.ts
import { screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderWithQuery } from "@/test/render";
import { AT, STATUS } from "@/test/project-status";
import { StatusReport } from "./status-report";

vi.mock("@/lib/navigation/router", async () => (await import("@/test/navigation")).navigationDouble());

// ISS-2325 c1 (judged at 12fa1139bf): the product debt was served by the status read and drawn on no
// screen. The status report draws each group's figure, each opening the list of its items.

const clock = { lang: "en" as const, now: Date.parse(AT), timeZone: "UTC" };
const productDebt = {
  asOf: AT,
  total: 9,
  sharePercent: 40,
  feedbackOpen: 5,
  feedbackUnlinked: 4,
  issuesOpen: 6,
  issuesUnlinked: 2,
  requirementsDraft: 1,
  requirementsAgreed: 3,
  workflowsNotUpdated: 2,
  detail: "d",
};

describe("the status report's product debt", () => {
  it("draws each group's figure as core counts it, each opening its list", () => {
    renderWithQuery(<StatusReport s={{ ...STATUS, productDebt }} slug="hop" clock={clock} />);
    const part = screen.getByTestId("status-product-debt");
    const groups = [...part.querySelectorAll<HTMLElement>('[data-testid="status-debt-group"]')];
    const figures = Object.fromEntries(groups.map((g) => [g.dataset.group ?? "", g.querySelector("span")?.textContent ?? ""]));
    expect(figures).toEqual({ feedback: "4", issues: "2", requirements: "1", designs: "2" });
    for (const g of groups) {
      expect(g.querySelector("a")).toHaveAttribute("href", `/projects/hop/product-debt#${g.dataset.group ?? ""}`);
    }
    expect(part.querySelector('[data-testid="status-debt-open"]')).toHaveAttribute("href", "/projects/hop/product-debt");
  });

  it("is not drawn where the read holds no debt", () => {
    renderWithQuery(<StatusReport s={{ ...STATUS, productDebt: undefined }} slug="hop" clock={clock} />);
    expect(screen.queryByTestId("status-product-debt")).toBeNull();
  });
});
