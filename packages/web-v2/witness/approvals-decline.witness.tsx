// ISS-2174 (ISS-2395 c1): every request waiting on the viewer has Approve, Decline and Open, and a
// Decline asks why. The page first draws the read core served before (a choice question and a case
// waiting on the owner, neither with a declining answer, so no ✕), then the read core serves now: each
// row's ✕ asks why, refuses an empty reason in place, and posts the typed reason to the door that
// answers it, a question's `{ round, decline, text }` and a case's say `{ as, body }`.
//
//   pnpm --filter web-v2 witness witness/approvals-decline.witness.tsx --out <dir>

import { type DecisionAnswer, type NeedsYouDecision, needsYouDecisionsSchema } from "@forge/contracts/needs-you-decisions";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { ApprovalsScreen } from "@/features/approvals";
import "./entry";
import { InRouter } from "./router";

const P = "6f0ee160-8432-4b84-98cf-956b6cd65a29";
const at = "2026-12-30T09:00:00.000Z";
const option = (id: string, label: string, path: string, body: Record<string, unknown>, recommended: boolean): DecisionAnswer => ({
  id,
  label,
  act: path.startsWith("/api/cases/") ? "case.answer" : "question.answer",
  path,
  body,
  needsReason: false,
  declines: false,
  effect: null,
  recommended,
});
const QP = "/api/questions/q41/answer";
const CP = "/api/cases/c7/messages";
const question = (withDecline: boolean): NeedsYouDecision => ({
  id: "question:q41",
  group: "answer",
  area: "questions",
  entity: "question",
  key: "q41",
  title: "Mail domains",
  opens: null,
  question: "How many domains does the mail service get?",
  changes: "What the run that asked goes on with",
  impact: "The run that asked waits on this.",
  recommended: { answerId: "two", why: "Whoever asked recommends “Two domains”.", by: "asker" },
  noRecommendation: null,
  answers: [
    option("two", "Two domains", QP, { round: 1, optionId: "two" }, true),
    option("one", "One domain", QP, { round: 1, optionId: "one" }, false),
    ...(withDecline
      ? [{ ...option("decline", "Decline", QP, { round: 1, decline: true }, false), needsReason: true, declines: true, effect: "Answers none of the options; your reason goes to whoever asked." }]
      : []),
  ],
  touchedAt: at,
  stuck: false,
  dueAt: null,
  topic: "question",
  proposal: null,
});
const ownerCase = (withDecline: boolean): NeedsYouDecision => ({
  id: "case:c7",
  group: "answer",
  area: "questions",
  entity: "question",
  key: "c7",
  title: "Old files after the fix",
  opens: null,
  question: "Re-export every old file, or only the new ones?",
  changes: "Your answer is recorded and the case goes on.",
  impact: "The case waits on you; they hold their ask.",
  recommended: { answerId: "option-1", why: "Only the new ones", by: "asker" },
  noRecommendation: null,
  answers: [
    option("option-1", "Only the new ones", CP, { as: "owner", body: "Only the new ones" }, true),
    option("option-2", "Re-export all", CP, { as: "owner", body: "Re-export all" }, false),
    ...(withDecline
      ? [{ ...option("decline", "Decline", CP, { as: "owner" }, false), needsReason: true, declines: true, effect: "Takes none of the options; your reason is your say in the case." }]
      : []),
  ],
  touchedAt: at,
  stuck: false,
  dueAt: null,
  topic: "question",
  proposal: null,
});
const readOf = (withDecline: boolean) =>
  needsYouDecisionsSchema.parse({ generatedAt: at, total: 2, decisions: [question(withDecline), ownerCase(withDecline)], notDecisions: [] });

const served = { now: false };
const posted: { url: string; body: unknown }[] = [];
window.localStorage.clear();
window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  if (init?.method === "POST") {
    posted.push({ url, body: JSON.parse(String(init.body)) });
    return new Response("{}", { headers: { "content-type": "application/json" } });
  }
  if (url.includes(`/projects/${P}/needs-you/decisions`)) return new Response(JSON.stringify(readOf(served.now)), { headers: { "content-type": "application/json" } });
  return new Promise<Response>(() => {});
};

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
createRoot(document.getElementById("root") as HTMLElement).render(
  <InRouter at="/projects/hop/approvals" pattern="/projects/$slug/approvals">
    <QueryClientProvider client={client}>
      <main className="bg-app" style={{ minHeight: "100vh" }}>
        <ApprovalsScreen projectId={P} slug="hop" />
      </main>
    </QueryClientProvider>
  </InRouter>,
);

const rows = () => [...document.querySelectorAll<HTMLElement>("[data-testid=approval-row]")];
const rowOf = (key: string) => rows().find((r) => r.dataset.key === key);
const peek = () => document.querySelector<HTMLElement>("[data-testid=approval-peek]");
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const closePeek = () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));

function type(field: HTMLTextAreaElement, text: string) {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(field, text);
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

/** What each row offers: Approve (its ✓), Decline (its ✕) and Open. */
function offers(want: boolean): string[] {
  const wrong: string[] = [];
  for (const key of ["q41", "c7"]) {
    const row = rowOf(key);
    if (!row) wrong.push(`no row ${key}`);
    if (!row?.querySelector("[data-testid=approval-approve]")) wrong.push(`${key} offers no Approve`);
    if (!row?.querySelector("[data-testid=approval-open]")) wrong.push(`${key} offers no Open`);
    if (Boolean(row?.querySelector("[data-testid=approval-decline]")) !== want) wrong.push(`${key} ${want ? "offers no" : "already offers a"} Decline`);
  }
  return wrong;
}

/** Press a row's ✕, refuse an empty reason in place, then send `why` and wait out the Undo. */
async function decline(key: string, why: string): Promise<string[]> {
  closePeek();
  await wait(200);
  rowOf(key)?.querySelector<HTMLElement>("[data-testid=approval-decline]")?.click();
  await wait(300);
  const field = peek()?.querySelector<HTMLTextAreaElement>("[data-testid=approval-words]");
  if (field?.placeholder !== "Why not?") return [`${key}'s Decline asks "${field?.placeholder ?? "nothing"}", not why`];
  peek()?.querySelector<HTMLElement>("[data-testid=approval-words-send]")?.click();
  await wait(200);
  if (!(peek()?.querySelector("[role=alert]")?.textContent ?? "").includes("A decline needs a reason")) return [`${key}: an empty decline is not refused in place`];
  type(field, why);
  await wait(100);
  peek()?.querySelector<HTMLElement>("[data-testid=approval-words-send]")?.click();
  await wait(5600);
  return [];
}

window.__witness = {
  cases: [{ name: "desktop", width: 1280 }],
  ready: () => rows().length === 2,
  stages: [
    { name: "before", run: async () => (await wait(200), offers(false)) },
    {
      name: "after",
      run: async () => {
        served.now = true;
        await client.invalidateQueries();
        await wait(400);
        return offers(true);
      },
    },
    {
      name: "why-asked",
      run: async () => {
        rowOf("q41")?.querySelector<HTMLElement>("[data-testid=approval-decline]")?.click();
        await wait(300);
        peek()?.querySelector<HTMLElement>("[data-testid=approval-words-send]")?.click();
        await wait(200);
        const alert = peek()?.querySelector("[role=alert]")?.textContent ?? "";
        return alert.includes("A decline needs a reason") ? [] : ["an empty decline is not refused in place"];
      },
    },
    {
      name: "question-decline-asks-why",
      run: async () => {
        const why = "Neither: the mail service moves to the parent company.";
        const wrong = await decline("q41", why);
        const sent = posted.find((p) => p.url.endsWith("/questions/q41/answer"));
        if (JSON.stringify(sent?.body) !== JSON.stringify({ round: 1, decline: true, text: why })) wrong.push(`the question's decline posted ${JSON.stringify(sent)}`);
        return wrong;
      },
    },
    {
      name: "case-decline-asks-why",
      run: async () => {
        served.now = true;
        await client.invalidateQueries();
        await wait(400);
        const why = "Neither: the old files were never sent to anyone.";
        const wrong = rowOf("c7") ? await decline("c7", why) : ["the case row is gone before its decline"];
        const sent = posted.find((p) => p.url.endsWith("/cases/c7/messages"));
        if (JSON.stringify(sent?.body) !== JSON.stringify({ as: "owner", body: why })) wrong.push(`the case's decline posted ${JSON.stringify(sent)}`);
        return wrong;
      },
    },
  ],
};
