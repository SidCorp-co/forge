// The Issues table at 390×844 and 1440 (ISS-2291 c32, c33): a phone's titles on their own lines, every status label whole.
//
//   pnpm --filter web-v2 witness witness/issues-table.witness.tsx --out <dir>

import { say } from "@forge/contracts/said";
import { waitingOn } from "@forge/contracts/standing";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { NavRail, TopBarSlotProvider } from "@/design";
import { IssuesScreen } from "@/features/issues/components/issues-screen";
import type { IssueRow } from "@/features/issues/types";
import { ShellTopBar } from "@/features/shell/components/shell-top-bar";
import { buildActiveKey, projectMenu, workspaceNavItems } from "@/features/shell/nav-model";
import "./entry";
import { InRouter } from "./router";

const PHONE = 600;
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const AT = "2026-12-27T01:00:00.000Z";
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

const row = (seq: number, status: IssueRow["status"], priority: IssueRow["priority"], title: string, step: string | null = null): IssueRow =>
  ({
    id: `id-${seq}`,
    projectId: PROJECT_ID,
    issSeq: seq,
    displayId: `ISS-${seq}`,
    title,
    status,
    priority,
    category: null,
    complexity: null,
    assigneeId: null,
    createdById: "u1",
    creatorEmail: null,
    creatorIsAgent: true,
    creatorLabel: "Master",
    reopenCount: 0,
    mergedAt: null,
    createdAt: AT,
    updatedAt: AT,
    workState: step ? { step, stepStartedAt: AT, leaseHolder: null, branch: null, headSha: null, leftStatus: null } : null,
    moves: [],
  }) as unknown as IssueRow;

const ROWS = [
  row(2298, "in_progress", "critical", "Give each title its own line on phones so the status, number and priority cannot push it away", "test"),
  row(2157, "awaiting_release", "high", "Keep issue-table cells within their allotted widths and clip a long Waiting on text"),
  row(2096, "needs_info", "medium", "A person's feedback and request becomes agreed work they can follow"),
  row(2045, "on_hold", "low", "One page of issues in one table"),
];

const LONG = waitingOn("release", {
  who: say("issues.standing.who.release"),
  act: say("issues.standing.act.designApproval"),
  rule: say("issues.rule.admitted"),
});

window.fetch = async (input: RequestInfo | URL) => {
  const path = new URL(String(input), "http://forge.invalid").pathname.replace(/^.*?\/api/, "");
  if (path === `/projects/${PROJECT_ID}/issues/search`)
    return json({ items: ROWS, total: ROWS.length, buckets: { byStatus: { in_progress: 1, awaiting_release: 1, needs_info: 1, on_hold: 1 }, waitingOnPersonByStatus: {} } });
  if (path === `/projects/${PROJECT_ID}/standings`)
    return json({ standings: ROWS.map((r) => ({ subject: { kind: "issue", key: r.displayId }, title: r.title, group: "queued", waitingOn: LONG, note: null, stuck: null })) });
  if (path === "/projects") return json([{ id: PROJECT_ID, slug: "forge", name: "Forge", role: "admin", orgRole: "owner" }]);
  return new Promise<Response>(() => {});
};

const noop = () => {};
const phone = window.innerWidth < PHONE;
const at = "/projects/forge/issues";

createRoot(document.getElementById("root") as HTMLElement).render(
  <InRouter at={at} pattern="/projects/$slug/issues">
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TopBarSlotProvider>
        <div style={{ display: "flex", minHeight: "100vh" }} className="bg-app">
          {phone ? null : (
            <div style={{ height: "100vh", flex: "none", position: "sticky", top: 0 }}>
              <NavRail compact={false} workspaceItems={workspaceNavItems(0, undefined)} projectItems={projectMenu({})} activeKey={buildActiveKey(at, "forge")} onNavigate={noop} groupOpen={{ delivery: true }} onChooseGroups={noop} />
            </div>
          )}
          <div className="flex min-w-0 flex-1 flex-col">
            <ShellTopBar chatOpen={false} onToggleChat={noop} />
            <main style={{ flex: 1, minWidth: 0 }}>
              <IssuesScreen scope={{ projectId: PROJECT_ID, slug: "forge" }} />
            </main>
          </div>
        </div>
      </TopBarSlotProvider>
    </QueryClientProvider>
  </InRouter>,
);

const all = (sel: string, under: ParentNode = document) => [...under.querySelectorAll<HTMLElement>(sel)];
const settle = () => new Promise((r) => setTimeout(r, 500));
const shown = (el: Element) => el.getClientRects().length > 0;
const inWindow = (r: DOMRect) => r.left >= -0.5 && r.right <= window.innerWidth + 0.5;
const whole = (el: HTMLElement) => {
  const range = document.createRange();
  range.selectNodeContents(el);
  const tops = new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round((r.top + r.height / 2) / 8)));
  return tops.size <= 1 && el.scrollWidth <= el.clientWidth + 1;
};

function sideways(): string[] {
  const wrong: string[] = [];
  if (document.documentElement.scrollWidth > window.innerWidth) wrong.push(`the page scrolls sideways: ${document.documentElement.scrollWidth} px in ${window.innerWidth}`);
  for (let el = document.querySelector("table")?.parentElement; el; el = el.parentElement)
    if (getComputedStyle(el).overflowX !== "visible" && el.scrollWidth > el.clientWidth + 1) wrong.push(`the table scrolls sideways: ${el.scrollWidth} px in ${el.clientWidth}`);
  return wrong;
}

function phoneRows(): string[] {
  const wrong = sideways();
  const heads = all("thead th").filter(shown).map((th) => th.textContent?.trim());
  for (const h of ["Issue", "Status"]) if (!heads.includes(h)) wrong.push(`no ${h} column on a phone: ${heads.join(", ")}`);
  for (const tr of all("tbody tr")) {
    const key = tr.dataset.rowKey ?? "";
    const title = tr.querySelector<HTMLElement>("[data-testid=issue-title]");
    const number = tr.querySelector<HTMLElement>(`button[aria-label="Open ${key}"]`);
    const priority = tr.querySelector<HTMLElement>("[data-testid=issue-priority]");
    const status = all("[data-testid=issue-status]", tr).find(shown);
    if (!title || !shown(title)) {
      wrong.push(`${key}: no title drawn`);
      continue;
    }
    const t = title.getBoundingClientRect();
    if (t.width < 100 || !inWindow(t)) wrong.push(`${key}: the title is ${Math.round(t.width)} px wide from ${Math.round(t.left)}`);
    for (const [what, el] of [["number", number], ["status", status], ["priority", priority]] as const) {
      if (!el || !shown(el)) {
        wrong.push(`${key}: no ${what} drawn`);
        continue;
      }
      const r = el.getBoundingClientRect();
      if (!inWindow(r)) wrong.push(`${key}: the ${what} runs out of the window (${Math.round(r.right)} in ${window.innerWidth})`);
      const sameCell = el.closest("td") === title.closest("td");
      if (sameCell && r.top < t.bottom - 2 && r.bottom > t.top + 2) wrong.push(`${key}: the title shares its line with the ${what}`);
    }
  }
  return wrong;
}

function labels(): string[] {
  const wrong = sideways();
  const marks = [...all("[data-testid=issue-status] *").filter((el) => el.childElementCount === 0 && el.textContent?.trim()), ...all("[data-testid=issues-status-chips] button")].filter(shown);
  if (marks.length === 0) wrong.push("no status label drawn");
  for (const el of marks) {
    const name = el.textContent?.trim();
    if (!whole(el)) wrong.push(`the status label "${name}" wraps or is clipped`);
    const cell = el.closest("td")?.getBoundingClientRect();
    if (cell && el.getBoundingClientRect().right > cell.right + 0.5) wrong.push(`the status label "${name}" runs out of its cell`);
  }
  return wrong;
}

window.__witness = {
  cases: [
    { name: "desktop", width: 1440 },
    { name: "phone", width: 390, height: 844 },
  ],
  ready: () => all("tbody tr").length === ROWS.length && all("[data-testid=waiting-on]").length > 0 && all("tbody [role=checkbox], tbody input[type=checkbox]").length > 0,
  stages: [
    { name: "table", run: async () => (await settle(), phone ? phoneRows() : labels()) },
    {
      name: "filters",
      run: async () => {
        all("button").find((b) => b.textContent?.trim().startsWith("Filter"))?.click();
        await settle();
        const wrong: string[] = [];
        if (phone && !document.querySelector("[data-testid=issues-filter-sheet]")) wrong.push("the filters did not open in a sheet");
        if (!all("button").some((b) => b.textContent?.trim() === "Running")) wrong.push("no Running choice under Waiting on");
        return wrong;
      },
    },
  ],
};
