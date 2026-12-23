// ISS-2118 criteria 1-2: a room receiver is one row for its channel, timed by its newest turn's own
// working time (never the session's ten-minute lifetime), its turns opening under the row.
// @direct-test-of packages/web-v2/src/features/sessions/components/session-rows.tsx
// @direct-test-of packages/web-v2/src/features/sessions/components/receiver-row.tsx
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/design";
import type { SessionRow } from "../types";
import { SessionList } from "./session-rows";

vi.mock("@/lib/navigation/router", async () => (await import("@/test/navigation")).navigationDouble({}));

const START = new Date("2026-12-24T10:00:00Z").getTime();
const log = [12_000, 8_000, 17_500, 4_000, 29_000].map((workingMs, i) => ({ at: new Date(START + i * 120_000).toISOString(), workingMs }));
const receiver = { conversationId: "c1", turns: 5, working: false, lastTurn: log[4] ?? null, turnLog: log };

const row = {
  id: "s1",
  kind: "chat",
  status: "idle",
  title: "Room receiver",
  metadata: {},
  pipelineRunId: null,
  startedAt: new Date(START).toISOString(),
  updatedAt: new Date(START + 10 * 60_000).toISOString(),
  usage: { turns: 99 },
  receiver,
} as unknown as SessionRow;

const noop = { mutate: () => {} };
const show = () =>
  render(
    <TooltipProvider>
      <SessionList treeRows={[{ row, depth: 0, hasChildren: false }]} slug="hop" deviceNameById={new Map()} now={START} stuck={new Set()} actions={{ cancel: noop, retry: noop, rerun: noop, interrupt: noop }} />
    </TooltipProvider>,
  );

describe("a room receiver's row", () => {
  it("shows the newest turn's working time, not the ten minutes the session has lived, and its turn count", () => {
    show();
    expect(screen.getByText("29s")).toBeInTheDocument();
    expect(screen.queryByText(/10m/)).toBeNull();
    expect(screen.getByTestId("receiver-turns-toggle")).toHaveTextContent("5");
  });

  it("is one row, its five turns listed only once opened, each by its own working time", () => {
    show();
    expect(screen.getAllByRole("row")).toHaveLength(2); // header and the channel's one row
    expect(screen.queryByTestId("receiver-turns")).toBeNull();
    fireEvent.click(screen.getByTestId("receiver-turns-toggle"));
    const turns = screen.getAllByRole("listitem").map((li) => li.textContent);
    expect(turns).toHaveLength(5);
    expect(turns[2]).toBe("Turn 3 · 17.5s");
  });
});
