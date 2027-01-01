// A criterion's evidence reads in a BA's terms first (what was judged, when, which work), with the
// issue key as a secondary link; the inline issue link leads with the title. A criterion's detail and
// its evidence open in a side drawer from its row, never in place (ISS-1197 r2, REQ-43 r3 BC-17).
// @direct-test-of packages/web-v2/src/features/requirements/components/requirement-own-verdicts.tsx

import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CriteriaChecklist } from "./requirement-proof";
import type { RequirementDetail } from "../types";

vi.mock("@/lib/navigation/router", async () => (await import("@/test/navigation")).navigationDouble());

/** jsdom has no object URLs: hand out a stable one per file. */
function stubObjectUrls() {
  let n = 0;
  URL.createObjectURL = vi.fn(() => `blob:clip-${++n}`);
  URL.revokeObjectURL = vi.fn();
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Opens the `n`th criterion's row and hands back the drawer it opens. */
async function openRow(n = 0) {
  const line = screen.getAllByTestId("criterion-line")[n];
  if (!line) throw new Error(`no criterion row ${n}`);
  await userEvent.click(line);
  return screen.getByRole("dialog");
}

const d = {
  criteria: [{ code: "BC-1", form: "plain", sinceRevision: 1 }],
  standing: {
    shownRevision: 1,
    coverage: [
      {
        code: "BC-1",
        body: "Checkout totals include tax.",
        verdict: "passing", verdicts: [],
        issues: [
          { issueId: "i1", displayId: "ISS-12", title: "Add tax to checkout", status: "closed", tone: "done", note: null, files: [], criterion: 2, verdict: "pass", verdictAt: "2026-10-05T09:30:00Z", stale: false },
        ],
      },
    ],
  },
} as unknown as RequirementDetail;

// REQ-40 BC-4 (QA 0.4.0-dev.218): a verdict's own evidence note and the clip it kept
const kept = {
  criteria: [{ code: "BC-1", form: "plain", sinceRevision: 1 }],
  standing: {
    shownRevision: 1,
    coverage: [
      {
        code: "BC-1",
        body: "Each release has a page.",
        verdict: "passing", verdicts: [],
        issues: [
          {
            issueId: "i1",
            displayId: "ISS-492",
            title: "A release page a person can read",
            status: "developed",
            tone: "done",
            criterion: 1,
            verdict: "pass",
            verdictAt: "2026-10-09T10:00:00Z",
            note: "Opened 0.4.0 and read its version, date, commit and approver.",
            files: [{ attachmentId: "00000000-0000-4000-8000-0000000000aa", name: "bc1-header.webm", mime: "video/webm" }],
            stale: false,
          },
        ],
      },
    ],
  },
} as unknown as RequirementDetail;

// ISS-489 r2: an earlier wording and a build the live one lacks
const earlierAndOther = {
  criteria: [
    { code: "BC-10", form: "plain", sinceRevision: 1 },
    { code: "BC-11", form: "plain", sinceRevision: 1 },
  ],
  standing: {
    shownRevision: 2,
    coverage: [
      {
        code: "BC-10",
        body: "One.",
        verdict: "stale", verdicts: [],
        counts: null,
        why: "ISS-7 trace only an earlier wording of this criterion, so no verdict on them counts: the agent ties it to this wording, then it is judged again",
        issues: [{ issueId: "i7", displayId: "ISS-7", title: "Seven", status: "closed", tone: "done", note: null, files: [], criterion: 1, verdict: "pass", verdictAt: "2026-10-01T09:30:00Z", identity: "commit aaaaaaaaaaaa", commit: "a".repeat(40), inLiveBuild: null, notCounted: null, stale: true }],
      },
      {
        code: "BC-11",
        body: "Two.",
        verdict: "not_live", verdicts: [],
        counts: null,
        why: "judged only at builds the live one does not hold (ISS-8 criterion 1: commit bbbbbbbbbbbb): judge it again on the live build",
        issues: [{ issueId: "i8", displayId: "ISS-8", title: "Eight", status: "closed", tone: "done", note: null, files: [], criterion: 1, verdict: "pass", verdictAt: "2026-10-01T09:30:00Z", identity: "commit bbbbbbbbbbbb", commit: "b".repeat(40), inLiveBuild: false, notCounted: "judged at commit bbbbbbbbbbbb, which the live build does not hold", stale: false }],
      },
    ],
  },
} as unknown as RequirementDetail;

// ISS-588: a capability that already shipped is judged at the requirement itself, with no issue
const shipped = {
  criteria: [{ code: "BC-1", form: "plain", sinceRevision: 1 }],
  standing: {
    shownRevision: 1,
    facts: { issuesTotal: 0 },
    coverage: [
      {
        code: "BC-1",
        body: "A site lists its catalog.",
        verdict: "passing",
        issues: [],
        counts: { source: "requirement", verdictId: "v1", verdict: "pass", at: "2026-10-20T09:30:00Z", identity: "commit 111111111111", commit: "1".repeat(40), inLiveBuild: true },
        why: null,
        uncoveredReason: null,
        verdicts: [
          { verdictId: "v1", verdict: "pass", verdictAt: "2026-10-20T09:30:00Z", identity: "commit 111111111111", note: "Listed on the live site.", evidence: ["https://example.test/catalog.webm", "docs/catalog.md"], commit: "1".repeat(40), inLiveBuild: true, notCounted: null, stale: false },
        ],
      },
    ],
  },
} as unknown as RequirementDetail;

describe("a criterion judged at the requirement", () => {
  it("reads as the shipped capability, with the verdict and what it cites in its evidence", async () => {
    render(<CriteriaChecklist d={shipped} slug="epod" developer />);
    await openRow();
    expect(screen.getByTestId("criterion-shipped")).toHaveTextContent("Shipped capability");
    expect(screen.queryByText("No issues")).toBeNull();
    expect(screen.getByTestId("criterion-counts")).toHaveTextContent("Counts: Pass at the requirement, the newest verdict");
    const row = screen.getByTestId("criterion-own-verdict");
    expect(row).toHaveTextContent("Pass");
    expect(row).toHaveTextContent("commit 111111111111");
    expect(row).toHaveTextContent("Listed on the live site.");
    expect(within(row).getByRole("link", { name: "https://example.test/catalog.webm" })).toHaveAttribute("href", "https://example.test/catalog.webm");
    expect(row).toHaveTextContent("docs/catalog.md");
  });

  // ISS-2396 c7: a screenshot kept on a comment of the requirement opens from the verdict that cites it
  it("opens a file the verdict cites from the requirement, in place of its bare name", async () => {
    const withFile = structuredClone(shipped) as unknown as { standing: { coverage: Array<{ verdicts: Array<Record<string, unknown>> }> } };
    const [bc] = withFile.standing.coverage;
    Object.assign(bc?.verdicts[0] ?? {}, {
      evidence: ["signup-done.png", "docs/catalog.md"],
      files: [{ attachmentId: "a1", name: "signup-done.png", mime: "image/png", url: "/api/comments/attachments/a1" }],
    });
    render(<CriteriaChecklist d={withFile as unknown as RequirementDetail} slug="epod" developer />);
    await openRow();
    const row = screen.getByTestId("criterion-own-verdict");
    expect(within(row).getByTestId("verdict-file-toggle")).toHaveTextContent("signup-done.png");
    expect(within(row).queryByText("signup-done.png", { selector: "span" })).toBeNull();
    expect(row).toHaveTextContent("docs/catalog.md");
  });
});

describe("a criterion's evidence", () => {
  it("says what passed and when, with the issue key secondary", async () => {
    render(<CriteriaChecklist d={d} slug="epod" />);
    await openRow();
    // the heading names what it holds and counts nothing: counts live in the filter (REQ-43 BC-10)
    expect(screen.getByText(/^Evidence$/).textContent).not.toMatch(/\d/);
    const row = screen.getByTestId("criterion-evidence-row");
    expect(row).toHaveTextContent("Pass");
    expect(row.querySelector("span[title]")).not.toBeNull();
    const key = within(row).getByRole("link", { name: "ISS-12" });
    expect(key).toHaveAttribute("href", "/projects/epod/issues/ISS-12");
    expect(key.className).toContain("text-subtle");
  });

  // REQ-40 BC-4 (QA 0.4.0-dev.218): the row printed the issue title where the verdict's own evidence
  // note belongs, and the clip the verdict kept was not reachable from the criterion
  it("shows the verdict's own evidence note, not the issue title, and plays the clip it kept", async () => {
    stubObjectUrls();
    const fetchMock = vi.fn(() => Promise.resolve(new Response("webm", { headers: { "content-type": "video/webm" } })));
    vi.stubGlobal("fetch", fetchMock);
    render(<CriteriaChecklist d={kept} slug="epod" />);
    await openRow();
    const row = screen.getByTestId("criterion-evidence-row");
    expect(within(row).getByTestId("verdict-note")).toHaveTextContent("Opened 0.4.0 and read its version, date, commit and approver.");
    expect(row).not.toHaveTextContent("A release page a person can read");
    await userEvent.click(within(row).getByRole("button", { name: /Watch the clip: bc1-header.webm/ }));
    const video = await within(row).findByTestId("verdict-clip");
    expect(video.tagName).toBe("VIDEO");
    expect(video).toHaveAttribute("src", "blob:clip-1");
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/attachments/00000000-0000-4000-8000-0000000000aa/download");
    expect(init.credentials).toBe("include");
  });

  it("leads the inline link with the issue's title, not its key", async () => {
    render(<CriteriaChecklist d={d} slug="epod" />);
    const drawer = await openRow();
    expect(within(drawer).getByRole("link", { name: "Add tax to checkout" })).toBeInTheDocument();
  });

  // coverage-truth: REQ-32 read 1 of 16 passing while 7 held live, and nothing on the page said which
  // verdict a BC's standing came from; each BC now names the newest verdict, the one that counts
  it("names the verdict that counts, with its issue, criterion and identity, and why one does not count", async () => {
    const OLD = "e523c4b0ff9038187ad0e7d81f69a3e087c8c252";
    const NEW = "0fecd0850aa11bb22cc33dd44ee55ff6677889900";
    const two = {
      criteria: [{ code: "BC-1", form: "plain", sinceRevision: 1 }],
      standing: {
        shownRevision: 1,
        coverage: [
          {
            code: "BC-1",
            body: "Checkout totals include tax.",
            verdict: "passing", verdicts: [],
            counts: { source: "issue", issueId: "i2", displayId: "ISS-31", note: null, files: [], criterion: 4, verdict: "short", at: "2026-10-08T16:17:36Z", identity: `runtime ${NEW.slice(0, 12)}`, commit: NEW, inLiveBuild: true },
            why: null,
            issues: [
              { issueId: "i1", displayId: "ISS-12", title: "Add tax", status: "closed", tone: "done", note: null, files: [], criterion: 2, verdict: "fail", verdictAt: "2026-10-01T09:30:00Z", identity: `commit ${OLD.slice(0, 12)}`, commit: OLD, inLiveBuild: false, notCounted: `judged at commit ${OLD.slice(0, 12)}, which the live build does not hold`, stale: false },
              { issueId: "i2", displayId: "ISS-31", title: "Fix tax", status: "closed", tone: "done", note: null, files: [], criterion: 4, verdict: "short", verdictAt: "2026-10-08T16:17:36Z", identity: `runtime ${NEW.slice(0, 12)}`, commit: NEW, inLiveBuild: true, notCounted: null, stale: false },
            ],
          },
        ],
      },
    } as unknown as RequirementDetail;
    // the verdict that counts, its identity and build are agent text: the developer view's (REQ-43 BC-7)
    const { unmount } = render(<CriteriaChecklist d={two} slug="epod" />);
    await openRow();
    expect(screen.queryByTestId("criterion-counts")).toBeNull();
    expect(screen.queryByTestId("criterion-code")).toBeNull();
    unmount();
    render(<CriteriaChecklist d={two} slug="epod" developer />);
    await openRow();
    expect(screen.getByTestId("criterion-code")).toHaveTextContent("BC-1");
    const counts = screen.getByTestId("criterion-counts");
    expect(counts).toHaveTextContent("Counts: Short on ISS-31 criterion 4, the newest verdict");
    expect(counts).toHaveTextContent("runtime 0fecd0850aa1");
    const [old, fresh] = screen.getAllByTestId("criterion-evidence-row");
    expect(old).toHaveTextContent("commit e523c4b0ff90");
    expect(old).toHaveTextContent("does not count: judged at commit e523c4b0ff90, which the live build does not hold");
    expect(fresh).not.toHaveTextContent("does not count");
  });

  // ISS-489 r2: "Stale" meant an earlier wording and a build the live one lacks alike, and the reason
  // sat only inside the evidence expander; each now has its own word and its reason on the row
  it("gives an earlier wording and another build each its own word, with its reason in its drawer", async () => {
    render(<CriteriaChecklist d={earlierAndOther} slug="epod" />);
    const [earlier, other] = screen.getAllByTestId("criterion-row");
    expect(within(earlier).getByTestId("verdict-dot")).toHaveAccessibleName("Stale");
    expect(within(other).getByTestId("verdict-dot")).toHaveAccessibleName("Not live");
    expect(within(await openRow(0)).getByTestId("criterion-why")).toHaveTextContent("the agent ties it to this wording");
    await userEvent.keyboard("{Escape}");
    expect(within(await openRow(1)).getByTestId("criterion-why")).toHaveTextContent("judged only at builds the live one does not hold");
  });

  it("names no counting verdict where none is judged", async () => {
    render(<CriteriaChecklist d={d} slug="epod" />);
    await openRow();
    expect(screen.queryByTestId("criterion-counts")).toBeNull();
  });

  it("names why the accepted breakdown left a gap without an issue (R-6)", async () => {
    const gap = {
      criteria: [{ code: "BC-2", form: "plain", sinceRevision: 1 }],
      standing: {
        shownRevision: 1,
        facts: { issuesTotal: 1 },
        coverage: [
          { code: "BC-2", body: "Refunds post the same day.", verdict: "gap", verdicts: [], issues: [], uncoveredReason: "the bank's batch decides this" },
        ],
      },
    } as unknown as RequirementDetail;
    render(<CriteriaChecklist d={gap} slug="epod" />);
    await openRow();
    expect(screen.getByTestId("criterion-uncovered")).toHaveTextContent(
      "Left without an issue by the accepted breakdown: the bank's batch decides this",
    );
  });
});
