// An issue page that delivers files, witnessed on an ISS-351-like item (ISS-1569): a design item whose
// output is 2 html pages, 10 option pictures (A to E, mobile and desktop), 1 pdf and a few older frames,
// the html stored as text/plain as the real ones were. A reader must see option A's mobile picture,
// labelled, without opening anything, at 1440 and 400 px, and the page must not scroll sideways. The
// files are synthetic (generated SVG frames), never the real ones.
//
//   pnpm --filter web-v2 witness witness/issue-deliverables.witness.tsx --out <dir>

import { say, sayEn } from "@forge/contracts/said";
import { waitingOn } from "@forge/contracts/standing";
import type { IssueStanding } from "@forge/contracts/issue-standing";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { DetailLayout, FactsRail } from "@/design";
import { IssuePageMain } from "@/features/issues/components/detail/issue-page-main";
import type { AttachmentRow, IssueDetail } from "@/features/issues/types";
import "./entry";
import { InRouter } from "./router";

const NOW = "2026-12-04T05:00:00.000Z";
const OLD = "2026-12-02T05:00:00.000Z";

const frame = (w: number, h: number, hue: number, title: string) => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="100%" height="100%" fill="hsl(${hue} 40% 94%)"/><rect x="0" y="0" width="100%" height="${h * 0.07}" fill="hsl(${hue} 55% 40%)"/><text x="${w / 2}" y="${h / 2}" font-family="sans-serif" font-size="${Math.round(w / 9)}" text-anchor="middle" fill="hsl(${hue} 50% 25%)">${title}</text>${[0.62, 0.74, 0.86]
    .map((y) => `<rect x="${w * 0.08}" y="${h * y}" width="${w * 0.84}" height="${h * 0.07}" rx="6" fill="hsl(${hue} 40% 84%)"/>`)
    .join("")}</svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
};

const rows: AttachmentRow[] = [];
const bytes: Record<string, string> = {};
let n = 0;
const add = (name: string, mime: string, size: number, createdAt: string, src?: string) => {
  const id = `f${++n}`;
  const url = `/api/attachments/${id}/download`;
  rows.push({ id, issueId: "witness", uploaderId: null, name, mime, size, url, createdAt });
  if (src) bytes[url] = src;
};
const LETTERS = ["a", "b", "c", "d", "e"];
for (const [i, l] of LETTERS.entries()) add(`option-${l}-desktop.png`, "image/png", 90_000, NOW, frame(1280, 800, 20 + i * 60, `Option ${l.toUpperCase()} desktop`));
for (const [i, l] of LETTERS.entries()) add(`option-${l}-mobile.png`, "image/png", 60_000, NOW, frame(390, 844, 20 + i * 60, `Option ${l.toUpperCase()}`));
for (const f of ["login", "rooms", "contracts", "money"]) add(`figcraft-frame-${f}.png`, "image/png", 40_000, OLD, frame(600, 800, 200, f));
const page = (t: string) => `<!doctype html><html><body style="font-family:sans-serif;padding:16px"><h1>${t}</h1><p>Five options, A to E.</p></body></html>`;
add("hphome-ui-options-mobile.html", "text/plain", 106_500, NOW, page("Mobile options"));
add("hphome-ui-options-desktop.html", "text/plain", 133_000, NOW, page("Desktop options"));
add("hphome-ui-options.pdf", "application/pdf", 3_200_000, NOW);

// a generated image or page is answered where the page asks core for it: a `file://` page has no core
const setAttribute = Element.prototype.setAttribute;
Element.prototype.setAttribute = function (name: string, value: string) {
  return setAttribute.call(this, name, name === "src" && bytes[value] ? bytes[value] : value);
};
const srcSetter = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");
if (srcSetter?.set) {
  const set = srcSetter.set;
  Object.defineProperty(HTMLImageElement.prototype, "src", { ...srcSetter, set(value: string) { set.call(this, bytes[value] ?? value); } });
}
const criteria = [
  "design/hphome.figcraft is committed and opens",
  "Every screen of the app is drawn",
  "A PNG of every frame is attached to this issue",
  "The money format",
  "The owner has reviewed the PNGs on Forge",
].map((statement, i) => ({ id: `k${i}`, n: i + 1, statement, position: i, requirementCriterionId: null, latest: null }));
window.fetch = async (input: RequestInfo | URL) => {
  const url = String(input);
  const hit = Object.keys(bytes).find((u) => url.endsWith(u.replace("/api", "")));
  if (hit) return new Response(bytes[hit], { status: 200, headers: { "content-type": "text/html" } });
  if (url.includes("/patterns")) return new Response(JSON.stringify({ patterns: [], open: [], decided: [] }), { status: 200, headers: { "content-type": "application/json" } });
  if (url.includes("/preview")) return new Response(JSON.stringify({ preview: null }), { status: 200, headers: { "content-type": "application/json" } });
  if (url.includes("/criteria")) return new Response(JSON.stringify({ criteria }), { status: 200, headers: { "content-type": "application/json" } });
  return new Response("{}", { status: 404, headers: { "content-type": "application/json" } });
};

const standing = {
  state: "awaiting_release",
  step: "release",
  stepStartedAt: NOW,
  moves: [],
  tone: "ready",
  attentionGroup: "moving",
  waitingOn: waitingOn("master", { who: say("standing.who.master"), act: say("issues.standing.act.recordVerdictsAtLanding"), rule: say("standing.who.nobody") }),
  criteria: { total: 5, met: 0, failing: 0, skipped: 0 },
  requirement: null,
  module: null,
  feedback: [],
  feedbackDropped: [],
  blockedBy: [],
  blocks: [],
  lease: null,
  inFlight: false,
  branch: null,
  headSha: null,
  owner: null,
  wave: null,
  touchedAt: NOW,
  withheld: null,
  releaseHold: null,
  times: { actClass: "agent", since: NOW, dueAt: null, stuck: null, carriedBy: null, basis: "x" },
} as unknown as IssueStanding;

const issue = {
  id: "witness",
  projectId: "p",
  displayId: "ISS-351",
  issSeq: 351,
  title: "Design the whole HP HOME app in FigCraft before the UI is rewritten",
  status: "awaiting_release",
  priority: "high",
  category: "feature",
  description: "x",
  plan: null,
  acceptanceCriteria: criteria.map((c) => `- [ ] ${c.statement}`).join("\n"),
  metadata: null,
  agentSessions: [],
  labels: [],
  mergedAt: null,
  proposesWorkflows: [],
} as unknown as IssueDetail;

const query = (data: unknown) => ({ data, isError: false, isLoading: false }) as never;
void sayEn;

const root = document.getElementById("root");
if (!root) throw new Error("the page has no #root");
createRoot(root).render(
  <InRouter>
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <DetailLayout rail={<FactsRail>Properties</FactsRail>}>
        <IssuePageMain
          issue={issue}
          projectId="p"
          slug="gwork"
          id="witness"
          canWrite={false}
          view="person"
          onView={() => {}}
          standingQ={query({ standing, stepOutcomes: [] })}
          blocker={null}
          threadQuestion={null}
          onAnswerInThread={undefined}
          agentState={null}
          liveStep={null}
          attachmentsQ={query(rows)}
          commentsQ={query({ totalCount: 0, comments: [] })}
          activityQ={query([])}
          membersQ={query([])}
          mockupTarget={undefined as never}
          mockupCount={0}
          checklist={criteria.map((c) => ({ key: `k${c.n}`, text: c.statement, checked: false }))}
        />
      </DetailLayout>
    </QueryClientProvider>
  </InRouter>,
);

const optionAMobile = () =>
  [...document.querySelectorAll("img")].find((i) => /option a/i.test(i.alt) && /mobile/i.test(i.alt)) as HTMLImageElement | undefined;
const wordsOf = (el: Element | null) => (el?.textContent ?? "").match(/[\p{L}\p{N}]+(?:['’.\-/:][\p{L}\p{N}]+)*/gu)?.length ?? 0;

function sideways(): string[] {
  const d = document.documentElement;
  return d.scrollWidth === d.clientWidth ? [] : [`the page scrolls sideways: scrollWidth ${d.scrollWidth} is not clientWidth ${d.clientWidth}`];
}

function visible(): string[] {
  const img = optionAMobile();
  if (!img) return ["option A's mobile picture is not on the page without opening something"];
  const r = img.getBoundingClientRect();
  const label = img.closest("figure, li, button, div")?.textContent ?? "";
  const wrong: string[] = [];
  if (r.width < 60 || r.top >= window.innerHeight) wrong.push(`option A's mobile picture is not in the first screen (top ${Math.round(r.top)}, window ${window.innerHeight})`);
  if (!/option a/i.test(label)) wrong.push("option A's mobile picture carries no label beside it");
  return wrong;
}

function jargon(): string[] {
  const main = document.querySelector("[data-testid=issue-page-main]")?.textContent ?? "";
  const bad = main.match(/\b[0-9a-f]{10,40}\b|landing|verdict|Awaiting release/i);
  return bad ? [`the page says "${bad[0]}" to a person`] : [];
}

const measures = () => {
  const lead = document.querySelector("[data-testid=issue-state-head]");
  console.log(`witness words: state head ${wordsOf(lead)}, page ${wordsOf(document.querySelector("[data-testid=issue-page-main]"))}`);
  return [] as string[];
};

window.__witness = {
  cases: [
    { name: "desktop-1440", width: 1440, height: 1000 },
    { name: "phone-400", width: 400, height: 844 },
  ],
  ready: () => Boolean(document.querySelector("[data-testid=issue-state-head]")) && Boolean(document.querySelector("[data-testid=criterion-2-verdict], [data-testid=issue-criteria]")),
  stages: [
    { name: "page", run: () => [...sideways(), ...visible(), ...jargon(), ...measures()] },
    {
      name: "opened",
      run: async () => {
        const open = (document.querySelector("[data-testid=details-files] button") ?? optionAMobile()?.closest("button")) as HTMLElement | null;
        open?.click();
        await new Promise((r) => setTimeout(r, 400));
        return sideways();
      },
    },
  ],
};
