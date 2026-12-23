// What teaches a project's agents, witnessed on its Agreements page (REQ-140 BC-1; ISS-2026): the
// section's band, edits and texts at 1440 px and at 390 px without scrolling sideways, an edit opened
// with its texts before and after, and a text opened. Each stage prints its visible words
// (witness/first-screen.ts) and is shot in both themes.
//
//   pnpm --filter web-v2 witness witness/taught-texts.witness.tsx --out <dir>

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { BottomTabBar, TopBarSlotProvider } from "@/design";
import { AgreementsScreen } from "@/features/agreements";
import { TaughtTexts } from "@/features/teaching";
import { ShellTopBar } from "@/features/shell/components/shell-top-bar";
import { bottomTabItems } from "@/features/shell/nav-model";
import { AGREEMENT_RUNS, AGREEMENTS_PROJECT as P, AGREEMENTS_VIEW, agreementDetail } from "@/test/agreements.fixture";
import { editRead, TEACHING, taughtText } from "@/test/teaching.fixture";
import { firstScreenWords } from "./first-screen";
import "./entry";
import { InRouter } from "./router";

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
window.sessionStorage.clear();
window.fetch = async (input: RequestInfo | URL) => {
  const path = new URL(String(input), "http://forge.test").pathname.replace(/^\/api/, "");
  if (path === `/projects/${P}/agreements`) return json(AGREEMENTS_VIEW);
  const one = /\/agreements\/([a-z0-9-]+)$/.exec(path);
  if (one?.[1]) return json(agreementDetail(one[1]));
  if (path === `/projects/${P}/teaching`) return json(TEACHING);
  const edit = /\/teaching-snapshots\/([a-z0-9-]+)$/.exec(path);
  if (edit?.[1]) return json(editRead(edit[1]));
  const text = /\/teaching\/([a-z0-9-]+)$/.exec(path);
  if (text?.[1]) return json(taughtText(text[1]));
  if (path.endsWith("/runs/standing")) return json(AGREEMENT_RUNS);
  return new Promise<Response>(() => {});
};

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const phone = window.innerWidth < 768;
const noop = () => {};

createRoot(document.getElementById("root") as HTMLElement).render(
  <InRouter at="/projects/hop/agreements" pattern="/projects/$slug/agreements">
    <QueryClientProvider client={client}>
      <TopBarSlotProvider>
        <div className="flex h-dvh overflow-hidden bg-shell" data-shell>
          {phone ? null : <div className="h-full flex-none border-r border-line bg-surface" style={{ width: 280 }} />}
          <div className="flex min-w-0 flex-1 flex-col" data-page data-witness="page">
            <ShellTopBar chatOpen={false} onToggleChat={noop} />
            <main className="min-h-0 flex-1 overflow-y-auto bg-app pb-[calc(56px+env(safe-area-inset-bottom))] window-md:pb-0" data-witness="main">
              <div className="flex min-h-full min-w-0 flex-col">
                <AgreementsScreen projectId={P} slug="hop" canManage>
                  <TaughtTexts projectId={P} />
                </AgreementsScreen>
              </div>
            </main>
          </div>
          <BottomTabBar items={bottomTabItems(4)} activeKey="home" onSelect={noop} />
        </div>
      </TopBarSlotProvider>
    </QueryClientProvider>
  </InRouter>,
);

const settle = (ms = 500) => new Promise((r) => setTimeout(r, ms));
const theme = (t: "light" | "dark") => {
  document.documentElement.dataset.theme = t;
  document.documentElement.classList.toggle("dark", t === "dark");
};

/** Prints the words a person sees, as the word budget counts them. */
function words(stage: string, root: HTMLElement | null): string[] {
  if (!root) return [`${stage}: nothing to count`];
  const { count, words: w } = firstScreenWords(root);
  console.log(`WORDS teaching-${stage} ${count} :: ${w.slice(0, 200).join(" ")}`);
  return [];
}

const sideways = () => (document.documentElement.scrollWidth > window.innerWidth ? [`the page scrolls sideways: ${document.documentElement.scrollWidth} px in ${window.innerWidth}`] : []);

const q = (sel: string) => document.querySelector<HTMLElement>(sel);

/** The section scrolled into view, its figures, its edits with their reasons and its texts drawn. */
function section(): string[] {
  q("[data-testid=taught-texts]")?.scrollIntoView();
  const wrong: string[] = [];
  const edits = [...document.querySelectorAll<HTMLElement>("[data-testid=teaching-edit]")];
  if (edits.length !== 3) wrong.push(`${edits.length} edits are drawn, not the three`);
  if (!edits[0]?.innerText.includes("Tier policy") || edits[0].innerText.includes("Room reply")) wrong.push("the newest edit does not name the one text it changed");
  if (!edits[1]?.innerText.includes("Room agent")) wrong.push("an edit does not say who made it");
  if (document.querySelectorAll("[data-testid=taught-text]").length !== 3) wrong.push("the project's and organization's texts are not drawn");
  return wrong;
}

const press = (sel: string, n = 0) => document.querySelectorAll<HTMLElement>(`${sel} button`)[n]?.click();
const shut = () => q("[role=dialog] header button")?.click();

function editOpen(): string[] {
  const d = q("[data-testid=edit-detail]");
  if (!d) return ["the edit did not open"];
  const wrong: string[] = [];
  if (!d.querySelector("ins")?.textContent) wrong.push("the edit marks nothing added");
  if (d.querySelectorAll("[data-testid=edit-change]").length !== 2) wrong.push("the edit does not draw its two changed texts");
  return wrong;
}

const textOpen = () => (q("[data-testid=text-detail] pre")?.innerText.includes('"declared"') ? [] : ["the policy is not laid out as JSON"]);

const drawer = () => document.querySelector<HTMLElement>("[role=dialog]");

window.__witness = {
  cases: [
    { name: "desktop", width: 1440 },
    { name: "phone", width: 390 },
  ],
  ready: () => document.querySelectorAll("[data-testid=teaching-edit]").length > 0,
  stages: [
    { name: "section-light", run: async () => (theme("light"), section(), await settle(900), [...sideways(), ...section(), ...words("section", q("[data-testid=taught-texts]"))]) },
    { name: "section-dark", run: async () => (theme("dark"), await settle(), sideways()) },
    { name: "edit-light", run: async () => (theme("light"), press("[data-testid=teaching-edit]", 1), await settle(900), [...editOpen(), ...sideways(), ...words("edit", drawer())]) },
    { name: "edit-dark", run: async () => (theme("dark"), await settle(), editOpen()) },
    { name: "text-light", run: async () => (theme("light"), shut(), await settle(), press("[data-testid=taught-text]", 1), await settle(900), [...textOpen(), ...sideways()]) },
  ],
};
