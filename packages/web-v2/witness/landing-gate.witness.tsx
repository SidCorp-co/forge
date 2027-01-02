// ISS-2415: what a landing held and whose a verdict is, shown to a person at phone and desktop width in
// both themes. The rail's Landing gate reads Passed, Exit 1 or No log with the unjudged claims beside
// it, and a counted pass its builder recorded reads "Builder's own" on the Criteria tab.
//
//   pnpm --filter web-v2 witness witness/landing-gate.witness.tsx --out <dir>

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { IssueCriteria } from "@/features/issues/components/issue-criteria";
import { LandingGate } from "@/features/issues/components/landing-gate";
import type { IssueDetail, LandingEvidence } from "@/features/issues/types";
import "./entry";
import { InRouter } from "./router";

const HEAD = "8e0e7dae6".padEnd(40, "0");
const latest = (byBuilder: boolean) => ({
  verdict: "pass",
  reason: "ran it",
  identityKind: "commit",
  commitSha: HEAD,
  authorAgency: "agent",
  createdAt: "2027-01-02T04:00:00.000Z",
  countedUnderCutover: false,
  notCounted: null,
  byBuilder,
});
const criteria = [
  { id: "k1", n: 1, statement: "The route answers", position: 0, requirementCriterionId: null, latest: latest(true) },
  { id: "k2", n: 2, statement: "The route holds no rule", position: 1, requirementCriterionId: null, latest: latest(false) },
];
const GATES: { id: string; evidence: LandingEvidence }[] = [
  { id: "passed", evidence: { gate: { head: HEAD, exitCode: 0 }, heads: [HEAD], unjudged: [] } },
  { id: "failed", evidence: { gate: { head: HEAD, exitCode: 1 }, heads: [HEAD], unjudged: [3] } },
  { id: "none", evidence: { gate: null, heads: [HEAD], unjudged: [2, 3] } },
];

window.fetch = async (input: RequestInfo | URL) =>
  String(input).includes("/issues/witness/criteria")
    ? new Response(JSON.stringify({ criteria }), { status: 200, headers: { "content-type": "application/json" } })
    : new Response("{}", { status: 404, headers: { "content-type": "application/json" } });

const theme = (t: "light" | "dark") => {
  document.documentElement.dataset.theme = t;
  document.documentElement.classList.toggle("dark", t === "dark");
};

createRoot(document.getElementById("root") as HTMLElement).render(
  <InRouter>
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <div className="min-h-screen bg-app p-4">
        <div className="mx-auto grid max-w-3xl grid-cols-[minmax(0,1fr)] gap-8">
          <div className="max-w-xs divide-y divide-line-divider">
            {GATES.map((g) => (
              <div key={g.id} data-case={g.id}>
                <LandingGate evidence={g.evidence} />
              </div>
            ))}
          </div>
          <IssueCriteria issue={{ id: "witness", status: "awaiting_release" } as IssueDetail} checklist={[]} canWrite={false} />
        </div>
      </div>
    </QueryClientProvider>
  </InRouter>,
);

const settle = () => new Promise((r) => setTimeout(r, 100));
const text = (sel: string) => document.querySelector(sel)?.textContent ?? "";

function reads(): string[] {
  const wrong: string[] = [];
  const want = { passed: "Passed", failed: "Exit 1 · 1 unjudged", none: "No log · 2 unjudged" } as const;
  for (const [id, word] of Object.entries(want)) {
    const got = text(`[data-case=${id}] [data-testid=landing-gate]`);
    if (got !== word) wrong.push(`the ${id} landing reads "${got}", not "${word}"`);
    const el = document.querySelector(`[data-case=${id}] [data-testid=landing-gate]`);
    if (!el || el.getBoundingClientRect().width === 0) wrong.push(`the ${id} landing is not drawn at this width`);
  }
  if (!text("[data-case=none] [data-testid=landing-gate]").length) wrong.push("no Landing gate row drawn");
  const hover = document.querySelector("[data-case=none] [data-testid=landing-gate]")?.getAttribute("title") ?? "";
  if (!hover.includes("c2, c3")) wrong.push(`the unjudged claims are not named on hover: "${hover}"`);
  const own = document.querySelector("[data-testid=criterion-1-builder-own]");
  if (own?.textContent !== "Builder's own" || own.getBoundingClientRect().width === 0) wrong.push("criterion 1 is not marked \"Builder's own\" at this width");
  if (document.querySelector("[data-testid=criterion-2-builder-own]")) wrong.push("criterion 2, judged by another run, is marked the builder's");
  if (document.documentElement.scrollWidth > window.innerWidth) wrong.push(`the page scrolls sideways: ${document.documentElement.scrollWidth} px in ${window.innerWidth}`);
  return wrong;
}

window.__witness = {
  cases: [
    { name: "phone", width: 390 },
    { name: "desktop", width: 1440 },
  ],
  ready: () => Boolean(document.querySelector("[data-testid=criterion-2-verdict]")),
  stages: [
    { name: "light", run: async () => (theme("light"), await settle(), reads()) },
    { name: "dark", run: async () => (theme("dark"), await settle(), reads()) },
  ],
};
