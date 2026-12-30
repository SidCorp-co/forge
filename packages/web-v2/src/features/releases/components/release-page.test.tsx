// The release page in the approved report shape (ISS-1001): its one proof number, What's new and Fixed
// with no key, commit, branch or change request on its face, what needs attention (absent when
// nothing does), everything technical behind one collapsed section, and the one act once, beside the hero.
// @direct-test-of packages/web-v2/src/features/releases/proof.ts
// @direct-test-of packages/web-v2/src/features/releases/release-report.ts
// @direct-test-of packages/web-v2/src/features/releases/release-face.ts
// @direct-test-of packages/web-v2/src/features/releases/components/release-proof.tsx
// ISS-1368: the rows and hero its face draws, so a toggle that unfolds in place is caught where it is added
// @direct-test-of packages/web-v2/src/features/releases/components/release-lines.tsx
// @direct-test-of packages/web-v2/src/features/releases/components/release-report.tsx
// @direct-test-of packages/web-v2/src/features/releases/components/release-bits.tsx

import type { ReleasePage as Page } from "@forge/contracts/release-page";
import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { releasePage, TECHNICAL } from "@/test/release-page";
import { fakeCore, renderWithQuery } from "@/test/render";
import { rawKeysOnFace } from "@/test/screen-face";
import { unfoldsInPlace } from "@/test/unfolds-in-place";
import { ReleaseItemScreen } from "./release-item-screen";
import { ReleasePage } from "./release-page";

vi.mock("@/lib/navigation/router", async () => (await import("@/test/navigation")).navigationDouble({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/projects/forge/releases/0.4.0",
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

const SHA = "c54e6b82".padEnd(40, "0");

const DETAIL = {
  key: "0.4.0",
  version: "0.4.0",
  name: "Readable releases",
  state: "draft",
  runId: null,
  head: SHA,
  approval: null,
  verified: { level: "some_criteria", proven: 2, total: 3, check: null, provider: null, judgedOn: "production" },
  issueCount: 2,
  issues: [
    {
      id: "i1",
      key: "ISS-1",
      title: "Release page",
      status: "awaiting_release",
      requirement: "REQ-40",
      proof: "proven",
      changeRequest: { label: "!2070", number: 2070, title: "feat(release): page", url: "https://git.example/mr/2070", state: "merged", order: null },
    },
  ],
  promotion: null,
  gates: [],
  cuts: [],
  attempts: [],
  approvals: [],
  criteria: { total: 3, proven: 2, failing: 0, open: 1, unproven: 0 },
  issueCriteria: [],
  requirementsCompleted: [],
  feedbackAnswered: [],
  feedbackToldCounts: { told: 0, not_told: 0, before_notices: 0, on_ship: 0 },
  corrections: [],
  notes: { sections: [], designs: [], withoutNotes: [], reworked: [], language: "en", attention: [] },
  changes: TECHNICAL.changes,
  production: null,
  continuedAs: null,
  can: { cut: true, decide: false, split: false },
  attentionGroup: "needs_you",
  waitingOn: { kind: "you", who: "You", act: "Cut 0.4.0", rule: "r", ref: null, dueAt: null },
};

const userPage = (over: Partial<Page> = {}) =>
  releasePage({
    header: { ...releasePage().header, state: "draft", verified: DETAIL.verified as Page["header"]["verified"] },
    improvements: [{ issueKey: "ISS-1", kind: "new", section: "Added", line: "Releases read as pages", detail: "Open any release and read it.", requirementKey: "REQ-40", screen: "Releases" }],
    fixes: [{ issueKey: "ISS-2", kind: "fixed", section: "Fixed", line: "Dates show correctly.", detail: null, requirementKey: null, screen: null }],
    ...over,
  });

function serve(page: Page = userPage(), detail: Record<string, unknown> = DETAIL) {
  return fakeCore((c) => {
    if (c.path === "/projects/p1/releases/0.4.0") return { body: { release: detail } };
    if (c.path === "/projects/p1/releases") return { body: { releases: [] } };
    if (c.path === "/projects/p1/releases/0.4.0/page?view=user") return { body: page };
    if (c.path === "/projects/p1/releases/0.4.0/page?view=developer") return { body: { ...page, view: "developer", technical: TECHNICAL } };
    return { body: {} };
  });
}

beforeEach(() => {
  window.history.replaceState(null, "", "/projects/forge/releases/0.4.0");
  vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response("", { status: 404 }))));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the release page in the report shape (ISS-1001)", () => {
  it("draws its one proof count in the hero, from the release's own count, where it was judged (REQ-40 BC-5)", async () => {
    serve();
    renderWithQuery(<ReleasePage projectId="p1" slug="forge" version="0.4.0" />);
    const count = await screen.findByTestId("hero-criteria");
    expect(count).toHaveTextContent("2/3Criteria passed");
    expect(count).toHaveAttribute("title", "on production");
    expect(screen.queryByTestId("release-proof")).toBeNull();
    expect(screen.getByTestId("release-detail").textContent?.match(/(?<![\d/])\d+\/\d+(?![\d/])|\d+ of \d+/g)).toEqual(["2/3"]);
    expect(document.body).not.toHaveTextContent(/checks met|criteria proven/);
  });

  it("draws What's new and Fixed in the notes' words, a change under its screen, with no key, commit, branch or change request on its face", async () => {
    serve();
    const { container } = renderWithQuery(<ReleasePage projectId="p1" slug="forge" version="0.4.0" />);
    await screen.findByTestId("whats-new");
    const row = screen.getByTestId("whats-new-row");
    expect(row).toHaveTextContent(/New.*Releases read as pages/);
    expect(screen.getByTestId("whats-new")).toContainElement(screen.getAllByTestId("screen-name")[0] ?? null);
    expect(screen.getByTestId("fixed-row")).toHaveTextContent("Dates show correctly.");
    expect(rawKeysOnFace(container)).toEqual([]);
    for (const word of ["!2070", "feat(release): page"]) expect(within(screen.getByTestId("release-detail")).queryByText(word, { exact: false })).toBeNull();
  });

  it("names the unproven criteria and an unapproved release under Needs attention, with no count of them (REQ-40 BC-8)", async () => {
    const issue = (standing: "fail" | "short" | "accepted" | "not_judged", statement: string) => ({ issueKey: "ISS-1", requirementKey: null, bc: null, statement, standing, reason: null, elsewhere: null });
    serve(
      userPage({
        actionRequired: [],
        knownIssues: [issue("fail", "The page prints."), issue("short", "The list loads."), issue("accepted", "The chart reads."), issue("not_judged", "A phone reads it.")],
        header: { ...userPage().header, state: "awaiting_approval", approval: { required: true, state: "pending", by: null, at: null } },
      }),
    );
    renderWithQuery(<ReleasePage projectId="p1" slug="forge" version="0.4.0" />);
    const items = await screen.findAllByTestId("page-attention-item");
    expect(items.map((i) => i.textContent)).toEqual(["Criteria failing", "Criteria unproven", "Criteria not judged", "Not approved"]);
    fireEvent.click(within(items[0]).getByRole("button"));
    expect(screen.getByTestId("page-attention-detail").textContent).toBe("The page prints.\nThe list loads.");
    expect(screen.getByRole("listitem", { name: "The list loads." })).toHaveAttribute("data-count", "failing");
    expect(screen.getByRole("listitem", { name: "The chart reads." })).toHaveAttribute("data-count", "unproven");
    // the toggle beside the marks still shows only the unproven ones, and says no number
    expect(screen.getByTestId("criterion-filter").textContent).not.toMatch(/\d/);
    const all = screen.getAllByTestId("criterion-mark").length;
    fireEvent.click(screen.getByTestId("criterion-filter"));
    const opened = screen.getAllByTestId("criterion-mark");
    expect(opened.length).toBeLessThanOrEqual(all);
    for (const m of opened) expect(m).not.toHaveAttribute("data-count", "proven");
  });

  it("leaves Needs attention out entirely when nothing needs it", async () => {
    serve(userPage({ actionRequired: [], knownIssues: [], header: { ...userPage().header, verified: { level: "criteria", proven: 3, total: 3, check: null, provider: null, judgedOn: null }, approval: { required: false, state: "not_asked", by: null, at: null } } }), {
      ...DETAIL,
      verified: { level: "criteria", proven: 3, total: 3, check: null, provider: null, judgedOn: null },
    });
    renderWithQuery(<ReleasePage projectId="p1" slug="forge" version="0.4.0" />);
    await screen.findByTestId("whats-new");
    expect(screen.queryByTestId("page-attention")).toBeNull();
    expect(document.body).not.toHaveTextContent("Needs attention");
  });

  // REQ-43 r3 BC-17: the technical detail opens in a side drawer, never in place
  it("keeps change requests, the commit and the developer notes behind one Technical drawer", async () => {
    const calls = serve();
    renderWithQuery(<ReleasePage projectId="p1" slug="forge" version="0.4.0" />);
    await screen.findByTestId("release-technical-fold");
    // its progress drawn first: where it stands on its own lifecycle, then its hero
    const steps = within(screen.getByTestId("release-steps")).getByTestId("step-bar");
    expect(steps.compareDocumentPosition(await screen.findByTestId("release-hero")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId("release-technical-summary")).toHaveAttribute("aria-expanded", "false");
    // the issue count sits on the fold that lists them, never as "Issues 2" with no list (ISS-1179 item 6)
    expect(screen.getByTestId("release-technical-summary")).toHaveTextContent("Technical · Issues 2 · Change requests 1");
    expect(screen.getByTestId("release-hero")).not.toHaveTextContent("Issues");
    expect(screen.queryByTestId("release-technical-body")).toBeNull();
    // the developer view is not read until the section is opened
    expect(calls.some((c) => c.path.endsWith("view=developer"))).toBe(false);
    fireEvent.click(screen.getByTestId("release-technical-summary"));
    const body = await screen.findByTestId("release-technical-body");
    expect(screen.getByRole("dialog")).toContainElement(body);
    expect(body).toHaveTextContent(SHA.slice(0, 7));
    expect(await within(body).findByTestId("page-technical")).toBeTruthy();
    expect(calls.some((c) => c.path.endsWith("view=developer"))).toBe(true);
  });

  // ISS-1197 r2 (REQ-43 r3 BC-17): nothing on a release's face unfolds in place
  it("unfolds nothing in place on its face", async () => {
    serve();
    renderWithQuery(<ReleasePage projectId="p1" slug="forge" version="0.4.0" />);
    await screen.findByTestId("release-technical-fold");
    expect(unfoldsInPlace(document.body)).toEqual([]);
  });

  // ISS-1164 (REQ-70 BC-1): who may approve, by name, beside who decided
  it("names who may approve the release beside who decided, names only", async () => {
    const people = [
      { id: "u-1", name: "Linh", kind: "human" as const },
      { id: "u-2", name: "Ada", kind: "human" as const },
    ];
    serve(userPage({ header: { ...userPage().header, approvers: people } }));
    renderWithQuery(<ReleasePage projectId="p1" slug="forge" version="0.4.0" />);
    await screen.findByTestId("release-technical-fold");
    await screen.findByTestId("release-report");
    fireEvent.click(screen.getByTestId("release-technical-summary"));
    const approvers = await screen.findByTestId("standing-approvers");
    expect(approvers).toHaveTextContent("May approve");
    expect(approvers).toHaveTextContent("Linh, Ada");
    expect(approvers).not.toHaveTextContent("u-1");
    expect(screen.getByTestId("standing-approver")).toBeTruthy();
  });

  it("offers the one act once, with the hero, and not in the header (REQ-40 BC-2)", async () => {
    serve();
    renderWithQuery(<ReleaseItemScreen projectId="p1" slug="forge" version="0.4.0" />);
    const hero = await screen.findByTestId("release-hero");
    expect(screen.getAllByTestId("release-actions")).toHaveLength(1);
    expect(screen.getAllByTestId("release-cut")).toHaveLength(1);
    expect(hero).toContainElement(screen.getByTestId("release-cut"));
  });

  it("says the next step in the hero only where the reader has no act to take on it, shipped releases too", async () => {
    serve(userPage(), { ...DETAIL, state: "landed", landedOn: "release/stg", approvalRequired: true, can: { cut: false, decide: false, split: false } });
    const { unmount } = renderWithQuery(<ReleasePage projectId="p1" slug="forge" version="0.4.0" />);
    expect(await screen.findByTestId("standing-next")).toHaveTextContent("Next: Have it judged on production first");
    unmount();
    serve();
    renderWithQuery(<ReleasePage projectId="p1" slug="forge" version="0.4.0" />);
    await screen.findByTestId("release-report");
    expect(screen.queryByTestId("standing-next")).toBeNull();
  });

  it.each([
    ["criteria still to judge", { total: 8, proven: 5, failing: 0, open: 3, unproven: 0 }, "Next: the live judge reads the open criteria (3)."],
    ["none judged yet", { total: 31, proven: 0, failing: 0, open: 31, unproven: 0 }, "Next: the live judge reads the open criteria (31)."],
    ["a criterion failing", { total: 4, proven: 3, failing: 1, open: 0, unproven: 0 }, "Next: fix the failing criteria (1)."],
    ["nothing owed", { total: 3, proven: 3, failing: 0, open: 0, unproven: 0 }, "Next: none."],
    ["no criteria at all", { total: 0, proven: 0, failing: 0, open: 0, unproven: 0 }, "Next: none."],
  ])("a shipped release with %s says its next step once, beside the hero", async (_case, criteria, words) => {
    serve(userPage(), { ...DETAIL, state: "shipped", releasedAt: "2026-12-27T00:00:00.000Z", criteria, can: { cut: false, decide: false, split: false } });
    renderWithQuery(<ReleasePage projectId="p1" slug="forge" version="0.4.0" />);
    const next = await screen.findAllByTestId("standing-next");
    expect(next).toHaveLength(1);
    expect(next[0]).toHaveTextContent(words);
    expect(screen.getByTestId("release-hero")).toContainElement(next[0] ?? null);
  });
});

// QA 0.4.0-dev.220: the header said "8 of 22 criteria proven" while the list showed 5 proven + 15 not
// yet proven. The seeded set of release-page-range-e2e.test.ts, as core serves it: a pass, a short, a
// pass on an earlier build only, a fail, a proven criterion tracing no code, and one of an issue
// tracing no requirement. The page's one proof number and the roster behind Technical sum alike.
describe("the proof number and the Technical section's roster say one count (BC-5)", () => {
  const verified = { level: "some_criteria" as const, proven: 4, total: 6, check: null, provider: null, judgedOn: null };
  const page = releasePage({
    header: { ...releasePage().header, verified },
    requirements: [
      {
        key: "REQ-1",
        title: "Visit reminders",
        completes: false,
        proven: [
          { code: "BC-1", statement: "A nurse sees the reminder", short: false, issueKey: "ISS-1", n: 1, countedUnderCutover: false },
          { code: "BC-2", statement: "A nurse sees it on a phone", short: true, issueKey: "ISS-1", n: 2, countedUnderCutover: false },
          { code: null, statement: "(REQ-1 BC-2) the reminder names the patient", short: false, issueKey: "ISS-2", n: 1, countedUnderCutover: false },
        ],
        unproven: 2,
        business: { total: 3, proven: [{ code: "BC-1", statement: "A nurse is reminded of the visit" }, { code: "BC-2", statement: "The reminder reaches a phone" }] },
      },
    ],
    untraced: { proven: [{ code: null, statement: "the list loads in a second", short: false, issueKey: "ISS-3", n: 1, countedUnderCutover: false }], unproven: 0 },
  });

  it("reads the same proven and total in the hero and the roster's rows", async () => {
    serve(page, { ...DETAIL, verified, criteria: { proven: 4, failing: 1, open: 1, unproven: 0, total: 6 } });
    renderWithQuery(<ReleasePage projectId="p1" slug="forge" version="0.4.0" />);
    await screen.findByTestId("release-technical-fold");
    expect(await screen.findByTestId("hero-criteria")).toHaveTextContent("4/6");
    fireEvent.click(screen.getByTestId("release-technical-summary"));
    await screen.findByTestId("page-requirements");
    // the requirement's 3 proven rows, the untraced one, and the 2 still open sum to the hero's 6
    expect(screen.getByTestId("page-requirement")).toHaveTextContent("3 checks trace to REQ-1");
    const open = screen.getAllByTestId("page-known-issue").map((r) => Number(r.querySelector("[data-open]")?.getAttribute("data-open")));
    expect(screen.queryByText(/^\d+ open$/)).toBeNull();
    expect(3 + (page.untraced?.proven.length ?? 0) + open.reduce((a, b) => a + b, 0)).toBe(6);
    // a roster row marks each criterion by its number on its issue (REQ-43 BC-7, BC-10)
    const iss2 = screen.getAllByTestId("page-change").find((r) => r.getAttribute("data-row-key") === "ISS-2");
    if (!iss2) throw new Error("no ISS-2 row");
    fireEvent.click(within(iss2).getAllByRole("button")[0]);
    const lines = [...within(iss2).getByTestId("page-row-detail").querySelectorAll("li")].map((l) => l.textContent);
    expect(lines).toEqual(["✓#1(REQ-1 BC-2) the reminder names the patient"]);
  });
});
