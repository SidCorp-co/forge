// ISS-2094 criterion 16 (owner, 2026-12-23): the Sessions tab titled a run `run: ISS-1994+ISS-1995+...`,
// the name its box gave it. Its row says its work in words, or what it is where it carries no issue.
// @direct-test-of packages/web-v2/src/features/sessions/types.ts
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/design";
import type { SessionRow } from "../types";
import { SessionIdentity } from "./session-cells";

vi.mock("@/lib/navigation/router", async () => (await import("@/test/navigation")).navigationDouble({}));

const issue = (n: number, title = `Work ${n}`) => ({ key: `ISS-${n}`, title, parent: null });
const show = (over: Partial<SessionRow>) => {
  const row = { id: "s1", kind: "run_session", title: null, metadata: {}, pipelineRunId: null, ...over } as SessionRow;
  return render(
    <TooltipProvider>
      <SessionIdentity row={row} slug="hop" onOpen={() => {}} />
    </TooltipProvider>,
  );
};

describe("a session's row", () => {
  it("titles a run by its work and links its issues, never `run: ISS-1994+ISS-1995`", () => {
    show({ title: "run: ISS-1994+ISS-1995", work: [issue(1994, "Heavy work"), issue(1995)] });
    expect(screen.getByRole("button", { name: "Heavy work" })).toBeInTheDocument();
    expect(screen.getByText("+1 more")).toBeInTheDocument();
    expect(screen.queryByText(/^run:/)).toBeNull();
    expect(screen.getAllByRole("link").map((a) => a.textContent)).toEqual(["ISS-1994", "ISS-1995"]);
  });

  // ISS-2094 criterion 17
  it("titles a run by the name its master gave it, its issues still linked", () => {
    show({ title: "run: ISS-1994+ISS-1995", runName: "Room chat goes through the receiver", work: [issue(1994, "Heavy work"), issue(1995)] });
    expect(screen.getByRole("button", { name: "Room chat goes through the receiver" })).toBeInTheDocument();
    expect(screen.queryByText("Heavy work")).toBeNull();
    expect(screen.getAllByRole("link").map((a) => a.textContent)).toEqual(["ISS-1994", "ISS-1995"]);
  });

  it("says what a session over no issue is, and is never blank", () => {
    const drawn = (over: Partial<SessionRow>) => {
      const { container, unmount } = show(over);
      const title = container.querySelector("button")?.textContent;
      unmount();
      return title;
    };
    expect(drawn({ kind: "master", title: "master: forge-master-forge" })).toBe("Master pass");
    expect(drawn({ title: "run: REQ-76", work: [] })).toBe("Judge");
    expect(drawn({ kind: "pipeline", title: "steward-triage_draft" })).toBe("Triage");
    expect(drawn({ kind: "chat", title: "Weekly look" })).toBe("Weekly look");
    expect(drawn({ kind: "chat", title: "  " })).toBe("Untitled session");
  });
});
