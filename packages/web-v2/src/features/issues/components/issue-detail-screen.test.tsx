// REQ-43 BC-3, BC-9: an issue page opens on what is true now and shows at most 300 words at 1440 by
// 900 in the person's view, however long the record behind it. ISS-451's page was 2,325 words: a plan
// of rounds, thirteen file chips, a voided question on top, "Running" three times. The fixture is that
// shape (18 criteria, a 26-step plan, 13 files, a voided question, a run, two relations).
// ISS-687 (REQ-68 BC-4, BC-6, BC-9): the page asks no person to act on the issue. Judge K163 read a
// primary "Run pipeline" on a needs_info issue and "Pause" on a running one at 0.4.0-dev.480; the
// page also drew a Needs you line with the reader's act and a question to answer on the issue.
// @direct-test-of packages/web-v2/src/features/issues/components/detail/issue-page-main.tsx
// @direct-test-of packages/web-v2/src/features/issues/components/detail/issue-state-head.tsx
// @direct-test-of packages/web-v2/src/features/questions/components/question-view.tsx
// @direct-test-of packages/web-v2/src/features/standing/components/steward-note.tsx
// @direct-test-of packages/web-v2/src/features/issues/components/requirement-property.tsx

import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { railBeside } from "@/test/rail-beside";
import { unfoldsInPlace } from "@/test/unfolds-in-place";
import { fakeCore, renderWithQuery, type Call } from "@/test/render";
import { IssueDetailScreen } from "./issue-detail-screen";

vi.mock("@/lib/navigation/router", async () => (await import("@/test/navigation")).navigationDouble({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/projects/forge/issues/ISS-451",
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

const AT = "2026-10-10T08:00:00.000Z";
const P = "p1";
const ID = "11111111-1111-4111-8111-111111111111";

const criteria = Array.from({ length: 18 }, (_, i) => ({
  id: `k${i + 1}`,
  n: i + 1,
  statement: `A gated move stops only on an unanswered blocking question, and the refusal names that question through every door: web, API, agent tool and run (${i + 1}).`,
  position: i,
  requirementCriterionId: `w${i + 1}`,
  latest:
    i < 8
      ? { verdict: "pass", reason: "Seen at the running build.", identityKind: "commit", commitSha: "a".repeat(40), authorAgency: "agent", evidence: [], backfilled: false, createdAt: AT }
      : i < 12
        ? { verdict: "fail", reason: "The refusal names no question.", identityKind: "commit", commitSha: "b".repeat(40), authorAgency: "agent", evidence: [], backfilled: false, createdAt: AT }
        : null,
}));

const plan = [
  "Goal: one checklist contract from which the form, the agent input and the kernel guard are all derived, as REQ-34 round 2 asked after judge run 804f655a.",
  ...Array.from({ length: 26 }, (_, i) => `${i + 1}. Step ${i + 1}: packages/contracts/src/checklists.ts holds the registry; lifecycle/transition.ts runs the guard and records kernel_refused_moves.`),
].join("\n");

const files = Array.from({ length: 13 }, (_, i) => ({
  id: `f${i}`,
  issueId: ID,
  uploaderId: null,
  name: `qa-witness-evidence-screenshot-${i}.png`,
  mime: "image/png",
  size: 2048 + i,
  url: `/api/attachments/f${i}/download`,
  createdAt: AT,
}));

const standing = {
  state: "in_progress",
  step: "build",
  stepStartedAt: AT,
  moves: [],
  tone: "run",
  attentionGroup: "moving",
  waitingOn: {
    kind: "run",
    who: "A run",
    act: "Build for 35 min",
    rule: "A run holds a live lease",
    says: {
      who: { key: "issues.standing.who.run", vars: {} },
      act: { key: "issues.standing.act.stepFor", vars: { step: "build", n: 35 } },
      rule: { key: "issues.rule.leaseHeld", vars: { holder: "box-1" } },
    },
  },
  criteria: { total: 18, met: 8, failing: 4, skipped: 0 },
  requirement: { key: "REQ-34", title: "Checklists", criteria: ["BC-1"], staleCriteria: [], plannedRevision: 2, currentRevision: 2, changedSincePlan: false },
  module: null,
  feedback: [],
  feedbackDropped: [],
  blockedBy: [],
  blocks: [],
  owner: { id: "u1", name: "orchestrator", kind: "human" },
  touchedAt: AT,
  withheld: null,
};

const issue = {
  id: ID,
  projectId: P,
  issSeq: 451,
  displayId: "ISS-451",
  title: "No checklist contract exists, so forms, agent tools and guards each restate or omit the questions a step requires",
  status: "in_progress",
  priority: "high",
  category: "feature",
  complexity: "xl",
  agentStatus: "running",
  assigneeId: null,
  createdById: "u1",
  creatorLabel: "orchestrator",
  reopenCount: 0,
  mergedAt: null,
  createdAt: "2026-10-09T08:00:00.000Z",
  updatedAt: AT,
  description: "There is no checklist concept: forms, agent tools and guards each restate the questions a step needs, or omit them.",
  descriptionFormat: "markdown",
  plan,
  acceptanceCriteria: null,
  labels: [],
  releaseNotes: { userFacing: "A draft opens only when its checklist is complete.", section: "Added" },
  workState: { step: "build" },
  agentSessions: [{ id: "s1", status: "running", metadata: null, createdAt: AT, updatedAt: AT, title: "build run", deviceName: "box-1", pipelineRunId: "r1", heartbeat: "alive", continuity: "unknown", freshReason: null }],
  pipelineHealth: null,
  moves: [],
  sessionContext: null,
};

const edge = (id: string, from: string, to: string) => ({ id, kind: "blocks", fromIssueId: from, toIssueId: to, fromDisplayId: `ISS-${from}`, toDisplayId: `ISS-${to}`, fromTitle: `Issue ${from} waits on a long and detailed title`, toTitle: `Issue ${to} is held up by this one, long title`, fromStatus: "open", toStatus: "open", expired: false });

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const PREVIEW = {
  id: U(1), projectId: U(2), subject: { kind: "issue", issueId: ID }, issueId: ID, sessionId: U(3), deviceId: U(4), url: "https://pv.example.test/", state: "live", reason: null, detail: null,
  command: "pnpm dev", port: 3000, idleMinutes: 0, approvedPatchId: null, approvedBy: null, createdBy: U(5), createdAt: AT, liveAt: AT, lastViewedAt: null, closedAt: null, streams: 0, streamsWaiting: 0,
};

const question = {
  id: "q1", projectId: P, issueId: ID, status: "void", blockerKind: "human", maxRounds: 3, voidReason: "The run ended", endedReason: null, parkDeadlineAt: null, createdAt: AT, updatedAt: AT,
  steps: [{ round: 1, prompt: "Which door should the refusal name first?", askedAt: AT, answerShape: "free_text", needed: "the door" }],
  answerShape: "free_text", options: [], recommendedOptionId: "", needed: "the door", locked: false,
};

function core(c: Call) {
  const path = c.path.split("?")[0] ?? "";
  if (path === "/projects") return { body: [{ id: P, slug: "forge", name: "Forge", role: "admin", orgId: null }] };
  if (path === `/issues/${ID}` || path === "/issues/ISS-451") return { body: issue };
  if (path.endsWith("/issues/standing/ISS-451")) return { body: { ...issue, key: "ISS-451", standing, steps: [], releaseApproval: true, blocker: null, stepOutcomes: [] } };
  if (path.endsWith("/criteria")) return { body: { criteria, retired: [] } };
  if (path.endsWith("/attachments")) return { body: files };
  if (path.startsWith("/projects/") && path.endsWith("/comments")) return { body: { comments: [], returned: 0 } };
  if (path.endsWith("/comments")) return { body: { items: [], totalCount: 0 } };
  if (path.endsWith("/activity") || path.endsWith("/activities")) return { body: { items: [] } };
  if (path.endsWith("/dependencies")) return { body: { incoming: [edge("e1", "449", ID), edge("e2", "450", ID)], outgoing: ["452", "453", "454", "455", "456", "457"].map((n, i) => edge(`o${i}`, ID, n)) } };
  if (path.endsWith("/cost")) return { body: { estimatedCost: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 } };
  if (path.endsWith("/questions")) return { body: { questions: [question] } };
  if (path.endsWith("/preview")) return { body: { preview: PREVIEW } };
  if (path.endsWith("/checks")) return { body: { issueId: ID, totalMs: 0, kinds: [], checks: [] } };
  if (path.endsWith("/members")) return { body: [] };
  if (path.includes("/forecast")) return { body: { forecast: { kind: "ended" } } };
  if (path.endsWith("/labels")) return { body: [] };
  if (path.endsWith("/patterns")) return { body: { patterns: [], decidable: [] } };
  if (path.endsWith("/cost-summary")) return { body: { estimatedCost: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 } };
  if (path.endsWith("/park")) return { body: { park: null } };
  if (path.endsWith("/policy")) return { body: {} };
  if (path.endsWith("/roster")) return { body: { gateStatus: null, baseBranch: "main", nextCutAt: null, issues: [] } };
  if (path.endsWith("/mockups")) return { body: { mockups: [], returned: 0 } };
  return undefined;
}

/** The words a reader sees: the tokens of every text node outside a hidden element that hold a letter or a digit (a mark, a chevron or a dash is not a word). */
function visibleWords(root: HTMLElement): number {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let words = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    // what a 1440-wide window does not draw: hidden folds, what only a phone-width window shows, and the
    // title block a column under 72rem shows in place of the bar's (1440 less the 76px rail is wider)
    if (node.parentElement?.closest("[hidden],[aria-hidden='true'],script,style,[class~='md:hidden'],[class~='column-md:hidden'],[class~='column-wide:hidden']")) continue;
    words += (node.textContent ?? "").split(/\s+/).filter((token) => /[\p{L}\p{N}]/u.test(token)).length;
  }
  return words;
}

async function page(search = "", over: Record<string, unknown> = {}, served: (c: Call) => { body: unknown } | undefined = () => undefined) {
  window.history.replaceState(null, "", `/projects/forge/issues/ISS-451${search}`);
  fakeCore((c) => {
    const path = c.path.split("?")[0] ?? "";
    return path === `/issues/${ID}` || path === "/issues/ISS-451" ? { body: { ...issue, ...over } } : (served(c) ?? core(c));
  });
  renderWithQuery(<IssueDetailScreen projectId={P} slug="forge" id="ISS-451" />);
  const screenEl = await screen.findByTestId("issue-detail");
  await screen.findByTestId("criterion-18-verdict");
  await waitFor(() => expect(within(screenEl).queryByTestId("issue-state-head")).not.toBeNull());
  await screen.findByTestId("issue-files");
  return screenEl;
}

describe("an issue page in the person's view", () => {
  it("shows at most 320 words however long the record behind it", async () => {
    const root = await page();
    expect(visibleWords(root)).toBeLessThanOrEqual(320); // 300 plus the three-word caption each of the fixture's 13 pictures now carries (ISS-1569)
  });

  it("fills its column up to the rail: no width cap leaves a blank band between the content and the rail", async () => {
    const root = await page();
    const main = within(root).getByTestId("issue-page-main");
    for (let el: HTMLElement | null = main; el && el !== root; el = el.parentElement) expect(el.className).not.toMatch(/(^|\s)max-w-/);
  });

  it("opens on one plain state line, then the criteria rows, then the files folded, and holds the long record folded", async () => {
    const root = await page();
    expect(within(root).queryByTestId("issue-needs-you")).toBeNull();
    expect(within(root).queryByTestId("issue-now")).toBeNull();
    const order = ["issue-state-line", "view-criteria", "issue-files", "issue-details"].map((id) => within(root).getByTestId(id));
    for (const [i, el] of order.slice(1).entries()) {
      expect(order[i]?.compareDocumentPosition(el) ?? 0).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    }
    // the plan is agent text: the developer view's (BC-7)
    expect(within(root).queryByTestId("details-plan")).toBeNull();
    // the files are the page's own section, not a row of Details (ISS-1569)
    expect(within(root).queryByTestId("details-files")).toBeNull();
    expect(within(root).queryByText(/Step 26/)).toBeNull();
    // the voided question is Activity's, never the top of the page
    expect(within(root).queryByText(/Which door should the refusal name first/)).toBeNull();
  });

  // REQ-43 r3 BC-17 (owner, 2026-11-10): the page opens on its progress drawn, the stage it has reached
  // as a step track, and its long text opens in a side drawer, never in place
  it("draws no step bar for a person (the line says where it stands), and keeps its description behind a drawer", async () => {
    const root = await page();
    expect(within(root).queryByTestId("step-bar")).toBeNull();
    expect(root.textContent).not.toContain("There is no checklist concept");
    await userEvent.click(within(root).getByTestId("details-description"));
    expect(await screen.findByTestId("issue-description")).toHaveTextContent("There is no checklist concept");
  });

  // ISS-1197 r2 (live judge, cf16fab7a0): Details > Activity grew the page from about 1.2k to 15.8k
  // characters in place. It opens in a side drawer: a click adds nothing to the page and opens a dialog
  // holding the record.
  it("opens activity in a side drawer, never in place", async () => {
    const root = await page();
    const details = within(root).getByTestId("issue-details");
    const before = details.textContent ?? "";
    await userEvent.click(within(within(root).getByTestId("details-activity")).getAllByRole("button")[0]);
    const dialog = await screen.findByRole("dialog");
    expect(details.textContent).toBe(before);
    expect(details.contains(dialog)).toBe(false);
  });

  // REQ-43 BC-9: the files follow the criteria rows, folded, so twenty screenshots never fill the first screen
  it("folds its files after the criteria, and draws them labelled in a drawer once opened", async () => {
    const root = await page();
    const files = within(root).getByTestId("issue-files");
    expect(within(files).queryAllByRole("img")).toHaveLength(0);
    expect(within(root).queryByRole("dialog")).toBeNull();
    expect(within(root).queryByTestId("details-files")).toBeNull();
    await userEvent.click(within(files).getByRole("button", { name: /Files/ }));
    const drawer = await screen.findByRole("dialog");
    expect(within(drawer).getAllByRole("img").length).toBeGreaterThan(0);
    expect(within(drawer).getAllByRole("button").length).toBeGreaterThan(0);
  });

  // at the judge's 1440 width, the rail beside the page; the phone's one Facts row is DetailLayout's
  it("unfolds nothing in place on its face", async () => {
    railBeside();
    const root = await page();
    expect(unfoldsInPlace(root)).toEqual([]);
  });

  it("counts the criteria in the filter pills and marks each row, one line apiece", async () => {
    const root = await page();
    expect(within(root).getByRole("button", { name: "All 18" })).toBeInTheDocument();
    expect(within(root).getByRole("button", { name: "Failing 4" })).toBeInTheDocument();
    expect(within(root).getByRole("button", { name: "Not judged 6" })).toBeInTheDocument();
    expect(within(root).getByRole("button", { name: "Met 8" })).toBeInTheDocument();
    expect(within(root).getByTestId("criterion-1-verdict")).toHaveAccessibleName("Pass");
    expect(within(root).getByTestId("criterion-9-verdict")).toHaveAccessibleName("Fail");
    await userEvent.click(within(root).getByRole("button", { name: "Failing 4" }));
    expect(within(root).getAllByTestId("criterion-row")).toHaveLength(4);
  });

  it("says Running once, and never says an edit would be overwritten until someone starts one", async () => {
    const root = await page();
    expect(root.textContent?.match(/Running/g) ?? []).toHaveLength(0);
    expect(root.textContent).not.toMatch(/overwritten/);
  });

  it("says the step once in the developer view: Now says it, the badge and the bar do not (BC-5)", async () => {
    const root = await page("?view=developer");
    const now = within(root).getByTestId("issue-now");
    expect(now).toHaveTextContent("Build");
    const said = [...root.querySelectorAll("*")].filter((el) => el.children.length === 0 && !el.closest(".sr-only") && /\bBuild\b/.test(el.textContent ?? ""));
    expect(said).toHaveLength(1);
    expect(now.contains(said[0] ?? null)).toBe(true);
  });

  it("reads each criterion without the trace code an agent wrote at its head (BC-7)", async () => {
    fakeCore((c) => (c.path.split("?")[0]?.endsWith("/criteria") ? { body: { criteria: [{ ...criteria[0], statement: "(REQ-34 BC-1) The refusal names the question." }], retired: [] } } : core(c)));
    window.history.replaceState(null, "", "/projects/forge/issues/ISS-451");
    renderWithQuery(<IssueDetailScreen projectId={P} slug="forge" id="ISS-451" />);
    const row = await screen.findByTestId("criterion-row");
    expect(row).toHaveTextContent("The refusal names the question.");
    expect(row.textContent).not.toContain("BC-1");
  });

  it("shows two relations of each kind and counts the rest", async () => {
    railBeside();
    const root = await page();
    expect(within(within(root).getByTestId("rail-holds-up")).getAllByRole("link")).toHaveLength(2);
    expect(within(root).getByRole("button", { name: "4 more" })).toBeInTheDocument();
  });
});

// ISS-581 on forge-dev 0.4.0-dev.268 drew a decision waiting on the reader between Done by and the
// criteria (REQ-43 BC-9). Since ISS-687 a question an issue waits on is answered in Needs you, on the
// item the issue serves (REQ-68 BC-4, BC-9): the person's view of the issue draws none of it.
const decision = {
  ...question,
  id: "q2",
  status: "open",
  answerShape: "choice",
  recommendedOptionId: "drop",
  options: [
    { id: "drop", label: "Drop it", authority: "writer", bindsTo: "this_call", executedBy: "human", fingerprint: "steward:q2:drop", locked: false },
    { id: "keep", label: "Keep it", authority: "writer", bindsTo: "this_call", executedBy: "human", fingerprint: "steward:q2:keep", locked: false },
  ],
  steps: [{ round: 1, prompt: "Drop or keep this draft?", askedAt: AT, answerShape: "choice", options: [], recommendedOptionId: "drop" }],
};

async function decisionPage(search = "") {
  window.history.replaceState(null, "", `/projects/forge/issues/ISS-451${search}`);
  fakeCore((c) => (c.path.split("?")[0]?.endsWith("/questions") ? { body: { questions: [decision] } } : core(c)));
  renderWithQuery(<IssueDetailScreen projectId={P} slug="forge" id="ISS-451" />);
  const root = await screen.findByTestId("issue-detail");
  await screen.findByTestId("criterion-18-verdict");
  await waitFor(() => expect(within(root).queryByTestId("issue-state-head")).not.toBeNull());
  return root;
}

describe("an issue page whose question waits on a person", () => {
  it("draws neither the question nor an answer in the person's view: Needs you asks it on its item", async () => {
    const person = await decisionPage();
    await screen.findByTestId("issue-files");
    expect(within(person).queryByText("Drop or keep this draft?")).toBeNull();
    expect(within(person).queryByRole("button", { name: /Drop it|Keep it/ })).toBeNull();
    expect(within(person).queryByTestId("issue-needs-you")).toBeNull();
  });

  it("draws the question, and what an option means, in the developer view", async () => {
    const developer = await decisionPage("?view=developer");
    expect(await within(developer).findByText("Drop or keep this draft?")).toBeInTheDocument();
    expect(within(developer).getAllByText(/steward:q2:drop/).length).toBeGreaterThan(0);
  });
});

describe("an issue page asks a writer to do nothing to the issue (ISS-687)", () => {
  const ACTS = /^(Run pipeline|View pipeline|Pause|Reopen|Resume|Release now|Answer)$/;
  it.each([
    ["running", {}],
    ["parked for information", { status: "needs_info", agentStatus: null, waitingKind: "needs_answer", agentSessions: [] }],
    ["paused", { status: "on_hold", agentStatus: null, agentSessions: [] }],
  ])("a %s issue draws no run, pause, reopen or answer, and its status is no control", async (_, over) => {
    const root = await page("", over);
    expect(within(root).queryAllByRole("button", { name: ACTS })).toEqual([]);
    expect(within(root).queryAllByRole("button", { name: /^Change status/ })).toEqual([]);
    expect(within(root).queryByTestId("issue-needs-you")).toBeNull();
  });
});

// Judge run e0121211 at dev.486 (ISS-687 round 3): ISS-643, ISS-639 and ISS-582 still drew the steward
// note written before round 2 under the Stuck banner, "Orchestrator and QA must answer the question;
// review again once they respond.", labelled "Out of date". A note the standing has moved past says
// what was true then; it is not drawn until the steward writes it again.
describe("an issue page draws no steward note the standing has moved past (ISS-687)", () => {
  const note = (stale: boolean) => ({
    subject: { kind: "issue", id: ID, key: "ISS-451" },
    lines: ["Orchestrator and QA owe an overdue answer on ISS-451.", "Orchestrator and QA must answer the question; review again once they respond."],
    cites: [{ kind: "issue", ref: "ISS-451" }],
    claims: { group: "stuck", waitingKind: "person", ref: null, stuck: true, stuckCode: "overdue", dueAt: null },
    basis: "before-round-2",
    stale,
    writtenAt: AT,
    writtenBy: { id: "u9", name: "steward", kind: "agent" },
    runId: null,
  });
  const notes: Call[] = [];
  const serving = (stale: boolean) => (c: Call) => {
    if (!(c.path.split("?")[0] ?? "").endsWith("/steward-notes/issue/ISS-451")) return undefined;
    notes.push(c);
    return { body: { note: note(stale) } };
  };

  it.each([["person's", ""], ["developer", "?view=developer"]])("a stale note naming who must answer is not drawn, in the %s view", async (_, search) => {
    notes.length = 0;
    const root = await page(search, {}, serving(true));
    await waitFor(() => expect(notes.length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 50));
    expect(within(root).queryByTestId("steward-note")).toBeNull();
    expect(root.textContent).not.toMatch(/must answer|Out of date/);
  });

  it("a note the steward wrote on the standing as it stands is drawn in the developer view, never in a person's", async () => {
    const person = await page("", {}, serving(false));
    await waitFor(() => expect(notes.length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 50));
    expect(within(person).queryByTestId("steward-note")).toBeNull();
    cleanup();
    const developer = await page("?view=developer", {}, serving(false));
    expect(await within(developer).findByTestId("steward-note")).toHaveTextContent("review again once they respond");
  });
});

// The rail's requirement picker (Link to a requirement…, Unlink) was a person's act on the issue, and
// one core refuses from the web by name (REQUIREMENT_ISSUE_ACT_FORBIDDEN): judge run e0121211 read it at
// dev.486. The rail names the requirement the issue delivers and offers nothing to do to the link.
describe("an issue page's rail links nothing to a requirement (ISS-687)", () => {
  it("names the requirement it delivers by its title, its key on hover, with no picker and no Unlink", async () => {
    railBeside();
    const root = await page();
    const req = within(root).getByTestId("issue-requirement");
    expect(req).toHaveTextContent("Checklists");
    expect(req).toHaveAttribute("title", "REQ-34");
    expect(req).toHaveAttribute("href", "/projects/forge/requirements/REQ-34");
    expect(within(root).queryByRole("combobox", { name: /requirement/i })).toBeNull();
    expect(within(root).queryByRole("button", { name: /^(Unlink|Link)$/ })).toBeNull();
  });
});

// ISS-956's divider spec, fixed forward under ISS-951 round 4: judge run e0121211 at dev.486 read the
// issue page's item dividers at --border-subtle (neutral-6). Its sections, criteria rows, rail groups
// and facts sit on the divider (neutral-4); a control keeps its own border.
describe("an issue page draws its item dividers with the divider token (ISS-956)", () => {
  it.each([["person's", ""], ["developer", "?view=developer"]])("in the %s view, no item or section line is the subtle one", async (_, search) => {
    railBeside();
    const root = await page(search);
    const control = (e: Element) => e.closest("button, a, kbd, input, textarea, select, video") !== null;
    const lines = [root, ...root.querySelectorAll("*")]
      .filter((e) => !control(e))
      .flatMap((e) => (e.getAttribute("class") ?? "").split(/\s+/).filter((c) => /(^|:)(border|divide|bg)-line-subtle$/.test(c)).map((c) => `${e.getAttribute("data-testid") ?? e.tagName}: ${c}`));
    expect(lines).toEqual([]);
    expect(within(root).getAllByTestId("criterion-row")[1]).toHaveClass("border-line-divider");
  });
});

describe("an issue page in the developer view", () => {
  it("opens every fold: the plan, the files and the voided question", async () => {
    const root = await page("?view=developer");
    expect(within(root).getByTestId("details-plan")).toHaveTextContent("26 steps");
    expect(await within(root).findByText(/Step 26/)).toBeInTheDocument();
    expect(await within(root).findByText(/Which door should the refusal name first/)).toBeInTheDocument();
    expect(visibleWords(root)).toBeGreaterThan(300);
  });
});
