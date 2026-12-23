// ISS-2122: an unmark owes a reason, so the control asks for one and sends nothing without it.

import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithQuery } from "@/test/render";
import { issuesApi } from "../api";
import { MergeMarkerControl } from "./merge-marker-control";

vi.mock("../api", () => ({
  issuesApi: { unmarkMerged: vi.fn(() => Promise.resolve({ id: "i1", action: "unmarked" })) },
}));

describe("the unmark of a merged mark", () => {
  beforeEach(() => vi.mocked(issuesApi.unmarkMerged).mockClear());

  it("sends nothing until a reason is typed, then sends it as the body's `reason`", async () => {
    const user = userEvent.setup();
    renderWithQuery(<MergeMarkerControl issueId="i1" mergedAt="2026-12-01T00:00:00Z" suggestedTarget="ISS-1" />);
    await user.click(screen.getByRole("button", { name: "Unmark" }));
    const confirm = screen.getAllByRole("button", { name: "Unmark" }).at(-1) as HTMLElement;
    expect(confirm).toBeDisabled();
    expect(issuesApi.unmarkMerged).not.toHaveBeenCalled();
    await user.type(screen.getByRole("textbox"), "wrong commit");
    await user.click(confirm);
    expect(issuesApi.unmarkMerged).toHaveBeenCalledWith("i1", { reason: "wrong commit" });
  });
});
