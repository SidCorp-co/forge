// ISS-1538 criterion 2 (REQ-117 BC-2): a cut that held issues names them on the release page. The API
// carried the list; the page read none of it, so dev.913 (all three held) read only "Failed".

// @direct-test-of packages/web-v2/witness/release-held.witness.tsx (the witness measures the same list at 1440, 1366 and 390 px)
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ReleaseDetail } from "../types";
import { heldBadgeOf, ReleaseHeld, ReleaseHeldRefusals } from "./release-held";

const REASON = "an issue closes only when every live criterion has a `pass` (criterion 3: its newest verdict is `short`; criterion 4: its newest verdict is `short`)";
const held = (key: string, reason = REASON) => ({ key, title: `Title of ${key}`, code: "CLOSE_LIVE_CRITERION_UNMET", reason });
const served = [{ name: "dev", state: "shipped", serves: "d379149", url: null }] as ReleaseDetail["sites"];

describe("the issues a release cut held", () => {
  it("names each by key and title, the criteria it waits on short, the reason on demand", () => {
    render(<ReleaseHeld r={{ held: [held("ISS-1535"), held("ISS-1538", "criterion 1: skipped")] }} />);
    const rows = screen.getAllByTestId("release-held-row");
    expect(rows.map((r) => r.getAttribute("data-key"))).toEqual(["ISS-1535", "ISS-1538"]);
    expect(within(rows[0]).getByText("Title of ISS-1535")).toBeTruthy();
    expect(within(rows[0]).getByText("Criteria 3, 4")).toBeTruthy();
    expect(within(rows[1]).getByText("Criterion 1")).toBeTruthy();
    expect(screen.queryByTestId("release-held-reason")).toBeNull();
    fireEvent.click(within(rows[0]).getByRole("button"));
    expect(screen.getByTestId("release-held-reason")).toHaveTextContent("Needs a live pass");
  });

  it("shows no route, id, body or code of the refusal as visible text, only in the Technical drawer's block", () => {
    const raw = "POST /api/issues/5fa57727-e665-4253-90a3-1c2d3e4f5a6b/verdicts with {\"verdict\":\"pass\"} (criterion 2: its newest verdict is `short`)";
    const r = { held: [held("ISS-1539", raw)] };
    const { container } = render(<ReleaseHeld r={r} />);
    fireEvent.click(screen.getByRole("button"));
    expect(container.textContent).not.toMatch(/POST|\/api\/|5fa57727|verdict|`|CLOSE_LIVE/);
    expect(container.textContent).toContain("Criterion 2");
    const drawer = render(<ReleaseHeldRefusals r={r} />);
    expect(within(drawer.container).getByText(/5fa57727/)).toBeTruthy();
  });

  it("says nothing where the cut held none", () => {
    const { container } = render(<ReleaseHeld r={{ held: [] }} />);
    expect(container).toBeEmptyDOMElement();
    const none = render(<ReleaseHeld r={{}} />);
    expect(none.container).toBeEmptyDOMElement();
  });

  it("reads a failed cut that held everything as held where its build is served, and failed where it is not", () => {
    expect(heldBadgeOf({ state: "failed", held: [held("ISS-1")], sites: served })).toBe(true);
    expect(heldBadgeOf({ state: "failed", held: [held("ISS-1")], sites: [{ ...served[0], state: "not_reached", serves: null }] as ReleaseDetail["sites"] })).toBe(false);
    expect(heldBadgeOf({ state: "failed", held: [], sites: served })).toBe(false);
    expect(heldBadgeOf({ state: "shipped", held: [held("ISS-1")], sites: served })).toBe(false);
  });
});
