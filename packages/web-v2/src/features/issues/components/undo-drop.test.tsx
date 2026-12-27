// ISS-2314: a drop made by mistake is undone from the issue page; core alone says whether it still may be.
// @direct-test-of packages/web-v2/src/features/issues/components/undo-drop.tsx

import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { fakeCore, renderWithQuery } from "@/test/render";
import { UndoDrop } from "./undo-drop";

describe("undoing a drop from the issue page", () => {
  it("sends nothing without a reason, then sends the drop act with the reason typed", async () => {
    const calls = fakeCore(() => ({ body: { id: "i1", status: "open" } }));
    const user = userEvent.setup();
    renderWithQuery(<UndoDrop issueId="i1" />);
    await user.click(screen.getByRole("button", { name: "Undo drop" }));
    const confirm = screen.getAllByRole("button", { name: "Undo drop" }).at(-1) as HTMLElement;
    expect(confirm).toBeDisabled();
    await user.type(screen.getByRole("textbox"), "dropped the wrong issue");
    await user.click(confirm);
    await waitFor(() =>
      expect(calls.filter((c) => c.method === "POST")).toEqual([
        expect.objectContaining({ path: "/issues/i1/undo", body: { act: "drop", reason: "dropped the wrong issue" } }),
      ]),
    );
  });
});
