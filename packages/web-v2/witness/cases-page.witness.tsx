// A project's Cases page and one case alone (ISS-1536 phase 3, REQ-110) witnessed as drawn, at desktop
// width and on a phone (390×844): the list opens on its figures with the case waiting on the owner
// first, and the case opens on its latest round with the options and the recommended one marked, the
// earlier rounds folded. Core is stood in for; each stage logs its first view's word count.
//
//   pnpm --filter web-v2 witness witness/cases-page.witness.tsx --out <dir>

import { CASE_ROUTES, type CaseSummary, type CaseView } from "@forge/contracts/cases";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { NavRail, TopBarSlotProvider } from "@/design";
import { CaseScreen, CasesScreen } from "@/features/cases";
import { ShellTopBar } from "@/features/shell/components/shell-top-bar";
import { buildActiveKey, projectMenu, workspaceNavItems } from "@/features/shell/nav-model";
import "./entry";
import { firstScreenWords } from "./first-screen";
import { InRouter } from "./router";

const PROJECT = "6f1c2a7e-0b8d-4c3e-9a51-2d4e6f8a0b1c";
const ASKED = "2b1c2d3e-4f50-4a61-8b72-93a4b5c6d7e8";
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
const route = (r: string, key: string, id: string) => r.replace(key, id).replace(/^\/api/, "");
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

const row = (id: string, title: string, state: CaseSummary["state"], waitingOn: CaseSummary["waitingOn"], min: number, outcome: string | null = null): CaseSummary => ({
  id, projectId: PROJECT, title, state, waitingOn, followUpAt: null, outcome, openedBy: "room_agent", order: null, messages: 3, createdAt: ago(min + 30), updatedAt: ago(min),
});
const list = [
  row("c-open", "Preview shows a blank page", "open", null, 12),
  row(ASKED, "Restart or roll back the preview", "waiting", { role: "owner", projectId: PROJECT }, 4),
  row("c-master", "Why the nightly build is slow", "waiting", { role: "master", projectId: PROJECT }, 45),
  row("c-done", "Wrong price on the menu page", "resolved", null, 600, "Fixed and released."),
];
const view: CaseView = {
  ...(list[1] as CaseSummary),
  participants: [],
  origin: { none: "no member's room message is recorded for this case" },
  log: [
    { seq: 1, by: { role: "room_agent", projectId: PROJECT, userId: null }, move: "say", body: "A person reports the preview shows a blank page since this morning.", options: null, recommendation: null, evidence: null, at: ago(34) },
    { seq: 2, by: { role: "master", projectId: PROJECT, userId: null }, move: "say", body: "The last deploy changed the preview build; checking its log.", options: null, recommendation: null, evidence: null, at: ago(20) },
    { seq: 3, by: { role: "master", projectId: PROJECT, userId: null }, move: "wait", body: "The build itself is healthy; the preview cache is stale. Which do you want?", options: [{ label: "Restart", detail: "Clears the cache, about a minute." }, { label: "Roll back", detail: "Back to the last release." }], recommendation: "Restart", evidence: null, at: ago(4) },
  ],
};

window.fetch = async (input: RequestInfo | URL) => {
  const path = new URL(String(input), "http://forge.invalid").pathname.replace(/^.*?\/api/, "");
  if (path === route(CASE_ROUTES.ofProject, ":id", PROJECT)) return json({ cases: list });
  if (path === route(CASE_ROUTES.get, ":caseId", ASKED)) return json(view);
  return new Promise<Response>(() => {});
};

const noop = () => {};
const phone = window.innerWidth < 600;
const at = "/projects/orvio/cases";
let show: (v: "list" | "case") => void = noop;

function Host() {
  const [v, setV] = useState<"list" | "case">("list");
  show = setV;
  return v === "list" ? <CasesScreen projectId={PROJECT} slug="orvio" canAnswer /> : <CaseScreen caseId={ASKED} slug="orvio" canAnswer />;
}

createRoot(document.getElementById("root") as HTMLElement).render(
  <InRouter at={at} pattern="/projects/$slug/cases">
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TopBarSlotProvider>
        <div style={{ display: "flex", minHeight: "100vh" }} className="bg-app">
          {phone ? null : (
            <div style={{ height: "100vh", flex: "none", position: "sticky", top: 0 }}>
              <NavRail compact={false} workspaceItems={workspaceNavItems(0, undefined)} projectItems={projectMenu({})} activeKey={buildActiveKey(at, "orvio")} onNavigate={noop} groupOpen={{ delivery: true }} onChooseGroups={noop} />
            </div>
          )}
          <div className="flex min-w-0 flex-1 flex-col">
            <ShellTopBar chatOpen={false} onToggleChat={noop} />
            <main style={{ flex: 1, minWidth: 0 }} data-testid="witness-page"><Host /></main>
          </div>
        </div>
      </TopBarSlotProvider>
    </QueryClientProvider>
  </InRouter>,
);

const q = (sel: string) => document.querySelector<HTMLElement>(sel);
const settle = () => new Promise((r) => setTimeout(r, 500));
const theme = (t: "light" | "dark") => {
  document.documentElement.dataset.theme = t;
  document.documentElement.classList.toggle("dark", t === "dark");
};

function common(label: string): string[] {
  const wrong: string[] = [];
  const page = q("[data-testid=witness-page]");
  if (page) {
    const first = firstScreenWords(page);
    const whole = firstScreenWords(page, { whole: true });
    console.log(`${label} ${window.innerWidth}px: ${first.count} words on the first view, ${whole.count} on the whole page: ${first.words.join(" ")}`);
  }
  if (document.documentElement.scrollWidth > window.innerWidth) wrong.push(`the page scrolls sideways: ${document.documentElement.scrollWidth} px in ${window.innerWidth}`);
  return wrong;
}

function listOk(): string[] {
  const wrong = common("list");
  if (!q("[data-testid=cases-band]")) wrong.push("no overview band");
  const first = q("[data-testid=grouped-list] a")?.textContent ?? "";
  if (!first.includes("Restart or roll back the preview")) wrong.push(`the first row is "${first.slice(0, 40)}", not the case waiting on you`);
  if (/c-open|c-master|2b1c2d3e/.test(document.body.textContent ?? "")) wrong.push("a raw id is shown");
  return wrong;
}

function caseOk(): string[] {
  const wrong = common("case");
  if (!q("[data-testid=case-latest]")?.textContent?.includes("preview cache is stale")) wrong.push("the latest round is not first");
  if (document.body.textContent?.includes("checking its log")) wrong.push("an earlier round is open before it is asked for");
  if (!q("[data-testid=case-answer]")) wrong.push("no answer area");
  if (!q("[data-testid=case-earlier]")) wrong.push("no earlier rounds fold");
  return wrong;
}

window.__witness = {
  cases: [
    { name: "desktop", width: 1440 },
    { name: "phone", width: 390, height: 844 },
  ],
  ready: () => !!q("[data-testid=cases-band]") && !!q("[data-testid=grouped-list] a"),
  stages: [
    { name: "list-light", run: async () => (theme("light"), await settle(), listOk()) },
    { name: "list-dark", run: async () => (theme("dark"), await settle(), listOk()) },
    {
      name: "case-light",
      run: async () => {
        theme("light");
        show("case");
        for (let i = 0; i < 20 && !q("[data-testid=case-answer]"); i++) await settle();
        return caseOk();
      },
    },
    { name: "case-dark", run: async () => (theme("dark"), await settle(), caseOk()) },
  ],
};
