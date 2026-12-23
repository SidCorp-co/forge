// REQ-41 BC-5 on the Issues list: whom an issue waits on is read from its standing in the grouped
// views, set by the chat's ui.issues.filter or by the person's pills, and a filter sent while the
// paged Table is open moves to the grouped view, which is the one that reads it.

import type { IssueStandingRow } from "@forge/contracts/issue-standing";
import type { WaitingKind } from "@forge/contracts/standing";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assistantFilters } from "@/features/chat-dock";
import { notifyLocationChange } from "@/lib/utils/use-location-search";
import { fakeCore, renderWithQuery } from "@/test/render";
import { RULE, say, waitingOn } from "@/test/said";
import type { ConversationProgressEntry } from "../types";

const go = (href: string) => {
  window.history.pushState(null, "", href);
  notifyLocationChange();
};
vi.mock("@/lib/navigation/router", async () => (await import("@/test/navigation")).navigationDouble({
  useRouter: () => ({ push: go, replace: go }),
  usePathname: () => window.location.pathname,
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
vi.mock("@/providers/auth-provider", () => ({ useAuth: () => ({ user: { id: "u-me" } }) }));
vi.mock("@/lib/i18n/eta-clock", () => ({ useEtaClock: () => ({ lang: "en", now: Date.parse("2026-10-09T12:00:00Z") }) }));
vi.mock("@/features/forecast/hooks", () => ({
  useEtaSort: () => [false, () => {}],
  useProjectForecast: () => ({ data: undefined }),
}));

const { useUiActions, useUiSnapshot } = await import("./use-ui-actions");
const { IssuesBoard } = await import("@/features/issues");

const AT = "2026-10-08T10:00:00.000Z";
const issue = (n: number, kind: WaitingKind, attentionGroup: string): IssueStandingRow =>
  ({
    id: `i${n}`,
    key: `ISS-${n}`,
    title: `Issue ${n}`,
    writtenLang: null,
    status: "open",
    priority: "medium",
    category: "bug",
    complexity: "s",
    assigneeId: null,
    createdById: "u1",
    createdAt: AT,
    updatedAt: AT,
    standing: {
      state: "open",
      step: null,
      stepStartedAt: null,
      moves: [],
      tone: "ready",
      attentionGroup,
      waitingOn: waitingOn(kind, { who: say("standing.who.nobody"), act: say("standing.act.none"), rule: RULE }),
      criteria: { total: 0, met: 0, failing: 0, skipped: 0 },
      requirement: null,
      module: null,
      feedback: [],
      blockedBy: [],
      blocks: [],
      lease: null,
      inFlight: false,
      branch: null,
      headSha: null,
      owner: null,
      wave: null,
      touchedAt: AT,
      withheld: null,
    },
  }) as unknown as IssueStandingRow;

// ISS-1 and ISS-4 wait on other people by name: no issue waits on its reader (REQ-68 BC-6, ISS-687), so
// they answer to none of the three, and ISS-4's Paused group starts folded
const ROWS = [issue(1, "person", "queued"), issue(2, "master", "queued"), issue(3, "run", "moving"), issue(4, "person", "paused")];

function Dock({ progress }: { progress: ConversationProgressEntry | null }) {
  const ui = useUiActions({ slug: "demo", ready: true, messages: [], progress });
  const page = useUiSnapshot("demo");
  return (
    <aside>
      <pre data-testid="snapshot">{JSON.stringify(page.snapshot)}</pre>
      {ui.cardsFor("e1")}
    </aside>
  );
}

let n = 0;
const turn = (name?: string, args?: Record<string, unknown>): ConversationProgressEntry => ({
  conversationId: "c1",
  rev: ++n,
  view: "asker",
  entry: {
    id: "e1",
    type: "assistant",
    timestamp: 0,
    content: "",
    blocks: name ? [{ type: "tool", toolCall: { id: `call-${n}`, name, input: args, output: JSON.stringify({ deferred: "browser", action: { name, params: args } }) } }] : [],
  },
});

const shownRows = () => screen.queryAllByTestId("list-row").map((r) => r.getAttribute("data-key"));

function page(path: string) {
  window.history.replaceState(null, "", path);
  fakeCore((c) =>
    c.path.startsWith("/projects/p1/issues/standing")
      ? { body: { issues: ROWS, counts: { open: 4, closed: 0, all: 4, blocked: 0, blocking: 0 }, returned: 4, limit: 500, releaseApproval: false } }
      : { body: c.path === "/projects/p1/issues/stale" ? { items: [] } : {} },
  );
  const board = <IssuesBoard scope={{ projectId: "p1", slug: "demo" }} mode="attention" />;
  const view = renderWithQuery(
    <>
      {board}
      <Dock progress={null} />
    </>,
  );
  const send = (progress: ConversationProgressEntry) =>
    view.rerender(
      <QueryClientProvider client={view.client}>
        {board}
        <Dock progress={progress} />
      </QueryClientProvider>,
    );
  send(turn());
  return send;
}

beforeEach(() => assistantFilters.mark({}, true));
afterEach(() => vi.unstubAllGlobals());

describe("the Issues list filters by whom an issue waits on (BC-5)", () => {
  it("keeps only the issues waiting on an agent once the chat asks, marked as the assistant's", async () => {
    const send = page("/projects/demo/issues");
    await waitFor(() => expect(shownRows()).toEqual(["ISS-3", "ISS-1", "ISS-2"]));
    send(turn("ui_issues_filter", { mode: "merge", set: [{ field: "waitingOn", value: "agent" }] }));
    await waitFor(() => expect(shownRows()).toEqual(["ISS-2"]));
    const agent = within(screen.getByTestId("waiting-filter")).getByRole("button", { name: "An agent" });
    expect(agent).toHaveAttribute("data-assistant", "true");
    expect(JSON.parse(screen.getByTestId("snapshot").textContent ?? "{}")).toMatchObject({ route: "issues", filter: { waitingOn: "agent" }, shown: ["ISS-2"] });
  });

  it("narrows by running from the person's own pills, and offers no You pill, since no issue waits on its reader (ISS-687)", async () => {
    page("/projects/demo/issues");
    await waitFor(() => expect(shownRows()).toEqual(["ISS-3", "ISS-1", "ISS-2"]));
    const pills = within(screen.getByTestId("waiting-filter"));
    expect(pills.queryByRole("button", { name: "You" })).toBeNull();
    expect(pills.getByRole("button", { name: "An agent" })).toBeInTheDocument();
    fireEvent.click(pills.getByRole("button", { name: "Running" }));
    await waitFor(() => expect(shownRows()).toEqual(["ISS-3"]));
    fireEvent.click(within(screen.getByTestId("waiting-filter")).getByRole("button", { name: "All" }));
    await waitFor(() => expect(shownRows()).toEqual(["ISS-3", "ISS-1", "ISS-2"]));
  });

  it("moves a waiting filter sent to the Table onto the grouped view that reads it", () => {
    const send = page("/projects/demo/issues?group=table");
    send(turn("ui_issues_filter", { mode: "merge", set: [{ field: "waitingOn", value: "you" }] }));
    expect(window.location.search).toBe("?waiting=you");
  });
});
