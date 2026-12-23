// ISS-2094 criterion 16 (owner, 2026-12-23) as a person sees it: the project bar over the Runs list and
// the Sessions list, each run named by its work. Four runs of one evening: one over four issues under
// one parent, one over two issues of their own, one over a very long title, and a judge's over none.
// A name that reads as keys, a blank row, a title past its row and a page pushed sideways each fail by
// name; `hover` opens the first run's issues, each key a link.
//
//   pnpm --filter web-v2 witness witness/run-names.witness.tsx --out <dir>

import { type RunWorkIssue, runWorkName } from "@forge/contracts/run-work";
import { QueryClient, QueryClientProvider, type QueryKey } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { LiveBar } from "@/features/agents";
import { AgentsScreen } from "@/features/agents/components/agents-screen";
import type { RunStanding, RunStandingList } from "@/features/agents/types";
import { access, data, RUNS } from "@/test/vi-chrome-agents";
import { Seeded } from "@/test/vi-chrome-requirements";
import "./entry";
import { InRouter } from "./router";
import { Caught } from "./screens.fixture";

const replace = window.history.replaceState.bind(window.history);
window.history.replaceState = (state, unused, url) => {
  try {
    replace(state, unused, url);
  } catch {
    /* the page stays at its file:// address */
  }
};

const PARENT = { key: "ISS-2094", title: "Masters and runners keep working without stalls, lost leases or false alarms" };
const issue = (n: number, title: string, parent: RunWorkIssue["parent"] = null): RunWorkIssue => ({ key: `ISS-${n}`, title, parent });
const WORK: RunWorkIssue[][] = [
  [
    issue(1994, "Heavy work runs off the request path", PARENT),
    issue(1995, "One machine hold serves every project", PARENT),
    issue(2028, "A gate before the land tells a builder the answer"),
    issue(2030, "The docs say what the tree does"),
  ],
  [issue(1868, "Approvers can be scoped to a machine"), issue(2044, "The approval names its server")],
  [issue(2047, "A scheduled agent run starts only on a change a script read, ends in a four-line record, and stretches its interval after three runs with no action, which nobody reads whole on one line")],
  [],
];

const base = RUNS.find((r) => r.state === "running" && r.lane === "release") as RunStanding;
const runs = WORK.map((work, i): RunStanding => {
  const [first] = work;
  const title = { key: "standing.text", vars: { text: first?.title ?? "" } } as const;
  return {
    ...base,
    id: `run-name-${i}`,
    lane: "issue",
    release: null,
    deployLocks: [],
    work,
    issues: work.map((w) => w.key),
    issue: first ? { key: first.key, title: first.title, status: "in_progress" } : null,
    says: { ...base.says, title: first ? title : { key: "runs.title.judge" } },
  };
});

const P = access.projectId;
const at = new Date().toISOString();
const session = (id: string, kind: string, title: string, work: RunWorkIssue[] = []) => ({
  id, projectId: P, userId: null, deviceId: null, pipelineRunId: null, title, repoPath: null, status: "running", kind, usage: null, metadata: {}, work,
  failureReason: null, dispatchedAt: at, startedAt: at, lastHeartbeatAt: at, createdAt: at, updatedAt: at,
});
const SESSIONS = [
  session("5e550001-m", "master", "master: forge-master-forge"),
  ...WORK.map((work, i) => session(`5e55001${i}-r`, "run_session", work.length ? `run: ${work.map((w) => w.key).join("+")}` : "run: REQ-76", work)),
  session("5e550002-t", "pipeline", "steward-triage_draft"),
];

const TAB = new URLSearchParams(window.location.search).get("tab");
const DATA = data().map(([k, v]): [QueryKey, unknown] => {
  const key = JSON.stringify(k);
  if (key === JSON.stringify(["runs-standing", P, "list", "live"])) {
    const live = v as RunStandingList;
    return [k, { ...live, items: runs, leased: [], master: { ...live.master, pass: live.master.pass && { ...live.master.pass, issueKey: "ISS-1994" } } }];
  }
  if (k[0] === "agent-sessions") return [k, { items: SESSIONS, totalCount: SESSIONS.length }];
  return [k, v];
});
DATA.push([["runs-standing", P, "recent"], { items: [], leased: [] }], [["support-turns", P], { generatedAt: at, projectId: P, rooms: [] }]);

const q = (sel: string) => document.querySelector<HTMLElement>(sel);
const all = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)];
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What a run's name may not do on any of the three faces. */
function named(faces: HTMLElement[], where: string): string[] {
  const out: string[] = [];
  if (faces.length === 0) out.push(`${where}: no run is drawn`);
  for (const face of faces) {
    const words = face.innerText.trim();
    if (!words) out.push(`${where}: a row is blank`);
    if (/ISS-\d+\+|^run:/.test(words)) out.push(`${where}: a run reads as keys (${words.slice(0, 60)})`);
    if (face.getBoundingClientRect().right > window.innerWidth + 1 && !face.closest("table")) out.push(`${where}: "${words.slice(0, 30)}" runs past the screen`);
  }
  if (document.documentElement.scrollWidth > window.innerWidth + 1) out.push(`${where}: the page is pushed sideways`);
  const lead = runWorkName(WORK[0])?.title ?? "";
  if (!faces.some((f) => f.innerText.includes(lead) && f.innerText.includes("+3 more"))) out.push(`${where}: no row names the parent and "+3 more"`);
  return out;
}

const shown = async (tab: string) => {
  [...document.querySelectorAll<HTMLElement>("[data-testid=agents-tabs] button, [data-testid=agents-tabs] a")].find((b) => b.innerText.trim() === tab)?.click();
  await pause(600);
};

window.__witness = {
  cases: [
    { name: "wide-1440", width: 1440 },
    { name: "phone-390", width: 390, height: 844 },
  ],
  ready: () => Boolean(q("[data-testid=live-bar-item]") && q("[data-testid=run-row]")),
  stages: [
    { name: "runs", run: async () => { await pause(600); return [...named(all("[data-testid=live-bar-item]"), "the bar"), ...named(all("[data-testid=run-row]"), "Runs")]; } },
    {
      name: "hover",
      run: async () => {
        const row = all("[data-testid=run-row] [data-testid=run-work]")[0];
        if (!row) return ["Runs: no row holds its issues"];
        for (const type of ["pointerover", "pointerenter", "mouseover", "mouseenter", "pointermove", "mousemove"]) {
          const Kind = type.startsWith("pointer") ? PointerEvent : MouseEvent;
          row.dispatchEvent(new Kind(type, { bubbles: !type.endsWith("enter"), clientX: 200, clientY: 200, ...(Kind === PointerEvent ? { pointerType: "mouse" } : {}) }));
        }
        await pause(900);
        const keys = all("[data-testid=run-work-issues] a").map((a) => a.innerText);
        return keys.join() === "ISS-2094,ISS-1994,ISS-1995,ISS-2028,ISS-2030" ? [] : [`the hover links ${keys.join() || "nothing"}`];
      },
    },
    { name: "sessions", run: async () => { await shown("Sessions"); return named(all("table tbody tr td:nth-child(2)"), "Sessions"); } },
  ],
};

const root = document.getElementById("root");
if (!root) throw new Error("the witness page has no #root to mount into");
createRoot(root).render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <InRouter at={`/projects/hop/agents${TAB ? `?tab=${TAB}` : ""}`} pattern="/projects/$slug/$">
      <main className="min-h-dvh bg-app" data-witness="page">
        <Caught>
          <Seeded data={DATA}>
            <LiveBar projectId={P} slug="hop" />
            <AgentsScreen access={access} />
          </Seeded>
        </Caught>
      </main>
    </InRouter>
  </QueryClientProvider>,
);
