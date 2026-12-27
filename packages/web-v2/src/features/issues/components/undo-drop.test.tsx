// ISS-2314: a drop made by mistake is undone from the issue page; core alone says whether it still may be.
// @direct-test-of packages/web-v2/src/features/issues/components/undo-drop.tsx
// @direct-test-of packages/web-v2/src/features/issues/components/activity-feed.tsx

import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { fakeCore, renderWithQuery } from "@/test/render";
import type { ActivityItem } from "../types";
import { ActivityFeed } from "./activity-feed";
import { UndoDrop } from "./undo-drop";

describe("undoing a drop from the issue page", () => {
  it("offers nothing where core would refuse the undo", () => {
    renderWithQuery(<UndoDrop issueId="i1" offered={false} />);
    expect(screen.queryByRole("button", { name: "Undo drop" })).toBeNull();
  });

  it("the history entry of the undo and of the drop names the reason given (c7)", () => {
    const item = (id: string, from: string, to: string, reason: string) => ({
      id,
      action: "issue.statusChanged",
      actorType: "user",
      actorId: "u1",
      payload: { from, to, reason },
      createdAt: "2026-12-26T00:00:00Z",
    });
    const items = [item("a", "dropped", "open", "dropped the wrong issue"), item("b", "open", "dropped", "a duplicate")];
    renderWithQuery(<ActivityFeed items={items as unknown as ActivityItem[]} />);
    expect(screen.getByText("dropped the wrong issue")).toBeInTheDocument();
    expect(screen.getByText("a duplicate")).toBeInTheDocument();
  });

  it("a tap opens a long reason in full, for a reader with no pointer to hover with (c7)", async () => {
    const reason = "I dropped this by mistake while clearing duplicates: the weekly file is still needed";
    const item = { id: "a", action: "issue.statusChanged", actorType: "user", actorId: "u1", payload: { from: "dropped", to: "open", reason }, createdAt: "2026-12-26T00:00:00Z" };
    const user = userEvent.setup();
    renderWithQuery(<ActivityFeed items={[item as unknown as ActivityItem]} />);
    const line = screen.getByRole("button", { name: reason });
    expect(line).toHaveClass("line-clamp-2");
    await user.click(line);
    expect(line).toHaveAttribute("aria-expanded", "true");
    expect(line).not.toHaveClass("line-clamp-2");
  });

  it("sends nothing without a reason, then sends the drop act with the reason typed", async () => {
    const calls = fakeCore(() => ({ body: { id: "i1", status: "open" } }));
    const user = userEvent.setup();
    renderWithQuery(<UndoDrop issueId="i1" offered />);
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
