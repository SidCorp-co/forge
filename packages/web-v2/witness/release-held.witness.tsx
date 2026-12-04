// The held list of a release page (ISS-1538 criterion 2), over the three issues dev.913's cut held:
// a long title and a long refusal naming routes and ids must not widen the page column, push "Why"
// off the right edge or show the refusal as visible text. Measured at 1440, 1366 and 390 px.
//
//   pnpm --filter web-v2 witness witness/release-held.witness.tsx --out <dir>

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { ReleaseItemScreen } from "@/features/releases/components/release-item-screen";
import "./entry";
import HELD from "./release-held.fixture.json";
import { DETAIL, DEVELOPER_PAGE, P, SLUG, USER_PAGE } from "./releases-redesign.fixture";
import { InRouter } from "./router";

const LONG = "Close guard and rule ledger: a release that cannot close an issue names it, and the issue's criteria it still waits on, in words a reader follows";
const held = HELD.map((h, i) => ({ ...h, title: i === 0 ? LONG : h.title }));

window.fetch = async () => new Promise<Response>(() => {});
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } } });
client.setQueryData(["release", P, "0.56.0"], { release: { ...DETAIL, held } });
client.setQueryData(["release-page", P, "0.56.0", "user"], USER_PAGE);
client.setQueryData(["release-page", P, "0.56.0", "developer"], DEVELOPER_PAGE);
createRoot(document.getElementById("root") as HTMLElement).render(
  <InRouter at={`/projects/${SLUG}/releases/0.56.0`} pattern="/projects/$slug/releases/$release">
    <QueryClientProvider client={client}>
      <ReleaseItemScreen projectId={P} slug={SLUG} version="0.56.0" />
    </QueryClientProvider>
  </InRouter>,
);

const settle = (ms = 150) => new Promise((ok) => setTimeout(ok, ms));
const section = () => document.querySelector<HTMLElement>("[data-testid=release-held]");

function measures(): string[] {
  const el = document.documentElement;
  const out: string[] = [];
  const w = window.innerWidth;
  const detail = document.querySelector<HTMLElement>("[data-testid=release-detail]");
  out.push(`measure width=${w} doc scrollWidth=${el.scrollWidth} clientWidth=${el.clientWidth} detail=${detail?.clientWidth}/${detail?.scrollWidth} held=${section()?.getBoundingClientRect().width}`);
  const wrong: string[] = [];
  if (el.scrollWidth !== el.clientWidth) wrong.push(`the page scrolls sideways: ${el.scrollWidth} px in ${el.clientWidth}`);
  if (detail && detail.scrollWidth !== detail.clientWidth) wrong.push(`the release column overflows: ${detail.scrollWidth} px in ${detail.clientWidth}`);
  for (const t of document.querySelectorAll<HTMLElement>("[data-testid=release-held-toggle]")) {
    const r = t.getBoundingClientRect();
    if (r.right > w || r.left < 0) wrong.push(`a Why toggle sits at ${Math.round(r.left)}..${Math.round(r.right)} in a ${w} px window`);
  }
  console.log(out.join("\n"));
  return wrong;
}

async function why(): Promise<string[]> {
  for (const t of document.querySelectorAll<HTMLButtonElement>("[data-testid=release-held-toggle]")) t.click();
  await settle();
  const wrong: string[] = [];
  const reasons = [...document.querySelectorAll<HTMLElement>("[data-testid=release-held-reason]")];
  if (reasons.length === 0) wrong.push("Why opens no reason");
  const text = section()?.textContent ?? "";
  if (/POST|\/api\/|[0-9a-f]{8}-[0-9a-f]{4}|`|CLOSE_/.test(text)) wrong.push("the held list shows raw refusal text");
  for (const r of reasons) {
    const b = r.getBoundingClientRect();
    if (b.right > window.innerWidth || b.left < 0) wrong.push(`a reason sits at ${Math.round(b.left)}..${Math.round(b.right)}`);
  }
  return [...wrong, ...measures()];
}

window.__witness = {
  cases: [
    { name: "w1440", width: 1440 },
    { name: "w1366", width: 1366 },
    { name: "w390", width: 390, height: 844 },
  ],
  ready: () => section() != null,
  stages: [
    { name: "closed", run: async () => measures() },
    { name: "why", run: why },
  ],
};
