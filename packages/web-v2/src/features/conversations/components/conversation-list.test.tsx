// The list's filter is a menu whose trigger is drawn by a component (the button and a dot showing a
// filter is on). The menu hands its trigger props to that component, and they must reach the button:
// a component that drops them leaves a button that opens nothing.

import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { Menu } from "@/design";
import { fakeCore, renderWithQuery } from "@/test/render";
import { ConversationList, FilterTrigger } from "./conversation-list";
import { RoomHeader, RoomLoading } from "./conversation-room-parts";

describe("the conversation list's filter", () => {
  it("opens its menu from the filter button, which is the menu's one trigger", async () => {
    const user = userEvent.setup();
    render(<Menu trigger={<FilterTrigger filtered={false} label="All" />} items={[{ label: "Open only" }]} />);
    const button = screen.getByRole("button", { name: "Filter conversations" });
    expect(button).toHaveAttribute("aria-haspopup", "menu");
    await user.click(button);
    expect(await screen.findByRole("menuitem", { name: "Open only" })).toBeInTheDocument();
  });
});

const room = (id: string, title: string, subjectKey: string | null) => ({
  id,
  adapter: "web",
  externalId: id,
  shape: "direct",
  mode: "assistant",
  title,
  updatedAt: subjectKey ? "2026-01-01T00:00:00Z" : "2026-12-01T00:00:00Z",
  archivedAt: null,
  ecosystemId: null,
  kind: null,
  threadStatus: "waiting_on_you",
  subjectKey,
});

describe("the page's own room in the conversation list (ISS-2291)", () => {
  it("lists it under This page with its status, though the newest rooms read does not reach it", async () => {
    fakeCore(({ path }) => {
      if (path.startsWith("/projects?") || path === "/projects") return { body: [{ id: "p1", name: "forge", slug: "forge" }] };
      if (path.startsWith("/conversations?")) {
        const rows = path.includes("subject=REQ-74") ? [room("old", "Talk about the page", "REQ-74")] : [room("new", "Something newer", null)];
        return { body: { items: rows, total: rows.length } };
      }
      return { body: path.includes("ecosystem") ? { memberships: [] } : [] };
    });
    renderWithQuery(<ConversationList projectId="p1" conversationId={null} pageKey="REQ-74" onSelect={() => {}} />);
    const page = await screen.findByRole("region", { name: "This page" });
    expect(within(page).getByText("Talk about the page")).toBeInTheDocument();
    expect(within(page).getByText("Waiting on you")).toBeInTheDocument();
  });
});

describe("a room that is still being read (ISS-2291)", () => {
  it("claims no title for it, so New conversation never sits over the loading line", () => {
    renderWithQuery(<RoomHeader room={undefined} firstSaid={undefined} projectId="p1" onMembers={() => {}} actions={null} stage={null} opening />);
    expect(screen.queryByRole("heading")).toBeNull();
  });

  it("says it is loading in sentence case", () => {
    render(<RoomLoading />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading conversation…");
  });
});
