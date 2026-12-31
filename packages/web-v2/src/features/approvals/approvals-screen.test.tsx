// REQ-48 BC-11: Approvals is the one Needs you list. Each row reads the subject, the agent's proposal as
// a verb and its object, and tags, never the record's machinery; chips narrow it; a selection states
// what approving makes before it acts; a decline is refused without a reason; a decision is held five
// seconds for Undo before anything is posted; and the peek steps on to the next row once one is decided.
// REQ-68 BC-3: three decisions show at a time, the rest counted, so a test reaches its row by narrowing.
//
// @direct-test-of packages/web-v2/src/features/approvals/components/approval-row.tsx
// @direct-test-of packages/web-v2/src/features/approvals/components/approval-peek.tsx
// @direct-test-of packages/web-v2/src/features/approvals/components/decision-answers.tsx
// @direct-test-of packages/web-v2/src/features/approvals/use-decision-keys.ts
// @direct-test-of packages/web-v2/src/features/approvals/components/bulk-bar.tsx
// @direct-test-of packages/web-v2/src/test/approvals-read.ts
// @direct-test-of packages/web-v2/src/test/approvals-page.ts

import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APPROVALS_PROJECT as P, APPROVALS_READ as READ, STEWARD_DECISION } from "@/test/approvals-read";
import { answerIn, core, DECISIONS, keysDrawn, openAt, openLeftOut, posts, rowOf } from "@/test/approvals-page";
import { fakeCore, renderWithQuery } from "@/test/render";
import { ApprovalsScreen } from "./components/approvals-screen";
import { bulkSplit, bulkSummary, declineOf } from "./derive";
import { UNDO_MS } from "./use-decide";

vi.mock("@/lib/navigation/router", async () => (await import("@/test/navigation")).navigationDouble({ useRouter: () => ({ push: vi.fn() }) }));

beforeEach(() => openAt());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the Approvals page", () => {
  it("shows three decisions at a time, each read as its proposal and tags, the rest counted, with the read's own count", async () => {
    core();
    renderWithQuery(<ApprovalsScreen projectId={P} slug="hop" />);
    await screen.findByTestId("approvals-screen");
    expect(screen.getAllByTestId("approval-row")).toHaveLength(3);
    for (const key of ["FB-135", "FB-137", "FB-139"]) expect(rowOf(key)).toBeTruthy();
    expect(screen.getByTestId("approvals-cap-more")).toHaveTextContent(`${READ.total - 3} more after these`);
    expect(screen.getByTestId("approvals-count")).toHaveTextContent(`Decisions waiting on you: ${READ.total}`);

    const fb = rowOf("FB-135");
    expect(within(fb).getByTestId("approval-proposal")).toHaveTextContent("New issue “Do not reset merged issues as wedges”");
    expect(within(fb).getByTestId("approval-tags")).toHaveTextContent(/Check first.*Bug · medium.*Not reproduced.*≈ FB-163 80%.*REQ-2 BC-10/);
    expect(within(rowOf("FB-137")).getByTestId("approval-tags")).toHaveTextContent(/Agent recommends.*Reproduced/);
    const search = screen.getByRole("searchbox");
    fireEvent.change(search, { target: { value: "system-context" } });
    expect(within(rowOf("system-context")).getByTestId("approval-proposal")).toHaveTextContent("Follow r17 2 designs built on it move to its approved revision");
    // a person's question reads as asked, with no proposal tag
    fireEvent.change(search, { target: { value: "REQ-141" } });
    expect(within(rowOf("REQ-141")).getByTestId("approval-proposal")).toHaveTextContent("Should the export keep the old column order");
    expect(screen.queryByTestId("approvals-cap-more")).toBeNull();

    const text = screen.getByTestId("approvals-screen").textContent ?? "";
    for (const internal of ["Suggestion ·", "Feedback triage", "Re-pin", "Decided on its page", "Asker not recorded", "feedback_triage", "suggestion:"]) expect(text).not.toContain(internal);
    expect(openLeftOut()).toHaveTextContent("FB-140");
  });

  it("narrows to a topic the address names, its chip clearing it, and to what the agent recommends", async () => {
    openAt("?topic=feedback");
    core();
    renderWithQuery(<ApprovalsScreen projectId={P} slug="hop" />);
    await screen.findByTestId("approvals-screen");
    expect(screen.getAllByTestId("approval-row").map((r) => r.dataset.topic)).toEqual(["feedback", "feedback", "feedback"]);
    expect(screen.getByTestId("approvals-cap-more")).toHaveTextContent("1 more after these");
    fireEvent.click(screen.getByTestId("approval-chip-recommends"));
    expect(screen.getAllByTestId("approval-row").map((r) => within(r).getByTestId("approval-tags").textContent)).toEqual([expect.stringContaining("Agent recommends"), expect.stringContaining("Agent recommends")]);
    // the count is the read's, whatever the chips narrow
    expect(screen.getByTestId("approvals-count")).toHaveTextContent(`Decisions waiting on you: ${READ.total}`);
    fireEvent.click(screen.getByTestId("approval-chip-topic"));
    expect(window.location.search).not.toContain("topic=");
    expect(screen.queryByTestId("approval-chip-topic")).toBeNull();
  });

  it("states what approving a selection makes before it acts, and approves only those an ✓ can", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const calls = core();
    renderWithQuery(<ApprovalsScreen projectId={P} slug="hop" />);
    await screen.findByTestId("approvals-screen");
    fireEvent.click(within(screen.getByTestId("approval-group-feedback")).getByRole("checkbox", { name: "Select all Feedback" }));
    // a group selects the three it shows (REQ-68 BC-3), never a fourth the person has not seen
    expect(screen.getByTestId("approval-bulk")).toHaveTextContent("3 selected");
    expect(screen.getByTestId("approval-bulk-summary")).toHaveTextContent("Approving makes 2 new issues · 1 requirement revision · 2 marked Check first");
    expect(posts(calls)).toHaveLength(0);
    fireEvent.click(screen.getByTestId("approval-bulk-approve"));
    // the three leave, and the next decision comes up in their place
    for (const key of ["FB-135", "FB-137", "FB-139"]) expect(keysDrawn()).not.toContain(key);
    expect(rowOf("FB-131")).toBeTruthy();
    expect(screen.getByTestId("approval-undo")).toHaveTextContent("3 items approved");
    await act(async () => vi.advanceTimersByTimeAsync(UNDO_MS));
    await waitFor(() => expect(posts(calls).map((c) => c.path)).toEqual(["s135", "s137", "s139"].map((s) => `/projects/${P}/suggestions/${s}/accept`)));
  });

  it("refuses a decline with no reason, then sends the reason the person typed", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const calls = core();
    renderWithQuery(<ApprovalsScreen projectId={P} slug="hop" />);
    await screen.findByTestId("approvals-screen");
    fireEvent.click(within(rowOf("FB-135")).getByTestId("approval-decline"));
    const peek = await screen.findByTestId("approval-peek");
    fireEvent.click(within(peek).getByTestId("approval-words-send"));
    expect(within(peek).getByRole("alert")).toHaveTextContent("A decline needs a reason");
    fireEvent.change(within(peek).getByTestId("approval-words"), { target: { value: "Already fixed by ISS-1229." } });
    fireEvent.click(within(peek).getByTestId("approval-words-send"));
    await act(async () => vi.advanceTimersByTimeAsync(UNDO_MS));
    await waitFor(() => expect(posts(calls)).toEqual([expect.objectContaining({ path: `/projects/${P}/suggestions/s135/reject`, body: { reason: "Already fixed by ISS-1229." } })]));
  });

  it("holds a decision five seconds: Undo puts the row back and nothing is ever posted", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const calls = core();
    renderWithQuery(<ApprovalsScreen projectId={P} slug="hop" />);
    await screen.findByTestId("approvals-screen");
    fireEvent.click(within(rowOf("FB-137")).getByTestId("approval-approve"));
    expect(keysDrawn()).not.toContain("FB-137");
    expect(screen.getByTestId("approval-undo")).toHaveTextContent("FB-137 approved");
    await act(async () => vi.advanceTimersByTimeAsync(UNDO_MS - 100));
    expect(posts(calls)).toHaveLength(0);
    fireEvent.click(screen.getByTestId("approval-undo-button"));
    expect(rowOf("FB-137")).toBeTruthy();
    await act(async () => vi.advanceTimersByTimeAsync(UNDO_MS * 2));
    expect(posts(calls)).toHaveLength(0);
  });

  it("opens a row in its peek, approves it there, and steps on to the next row", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    openAt("?topic=design_update");
    const calls = core();
    renderWithQuery(<ApprovalsScreen projectId={P} slug="hop" />);
    await screen.findByTestId("approvals-screen");
    fireEvent.click(within(rowOf("system-context")).getByTestId("approval-open"));
    const peek = await screen.findByTestId("approval-peek");
    expect(within(peek).getByTestId("approval-peek-proposal")).toHaveTextContent("Follow r17: 2 designs built on it move to its approved revision");
    expect(within(peek).getByTestId("approval-peek-table")).toHaveTextContent("design-runner");
    // what deciding changes and its impact, once each, as two properties (REQ-68 BC-1)
    expect(within(peek).getByTestId("approval-peek-stakes")).toHaveTextContent("ChangesWhat happens next on itImpactIt waits on this until it is decided.");
    fireEvent.click(answerIn(peek, "approve"));
    await waitFor(() => expect(within(screen.getByTestId("approval-peek")).getByTestId("approval-peek-proposal")).toHaveTextContent("Follow r18: 1 design built on it moves to its approved revision"));
    await act(async () => vi.advanceTimersByTimeAsync(UNDO_MS));
    await waitFor(() => expect(posts(calls)).toEqual([expect.objectContaining({ path: `/projects/${P}/workflows/wf-system-context/design/repins`, body: { revision: 17, designs: [{ workflowId: "wf-design-steward", revision: 10 }, { workflowId: "wf-design-runner", revision: 11 }] } })]));
  });
});

// ISS-539 c2 (K31, 0.4.0-dev.269): a row never sends an answer its person cannot see, and its ✕ is
// the answer core marks as declining, never whichever answer happens to take words.
describe("what each row's ✓ and ✕ send", () => {
  it("names on a question row the answer its ✓ sends, and opens its other answers in the peek", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    openAt("?q=REQ-141");
    const calls = core();
    renderWithQuery(<ApprovalsScreen projectId={P} slug="hop" />);
    await screen.findByTestId("approvals-screen");
    const row = rowOf("REQ-141");
    expect(within(row).getByTestId("approval-approve")).toHaveTextContent("Keep the old order");
    expect(within(row).getByTestId("approval-approve")).toHaveAccessibleName("Send “Keep the old order” for REQ-141");
    fireEvent.click(within(row).getByTestId("approval-other-answers"));
    const peek = await screen.findByTestId("approval-peek");
    expect(within(peek).getAllByTestId("approval-peek-answer-label").map((b) => b.textContent)).toEqual(["Keep the old order", "Use the new order"]);
    fireEvent.click(answerIn(peek, "new"));
    await act(async () => vi.advanceTimersByTimeAsync(UNDO_MS));
    await waitFor(() => expect(posts(calls)).toEqual([expect.objectContaining({ path: "/questions/q41/answer", body: { round: 1, optionId: "new" } })]));
  });

  // each answer's effect was only the button's tooltip, which a phone and a keyboard never open; then
  // it was said twice, once in a list and once beside the button (REQ-48 r3 BC-14): now once, on it
  it("says on each of the steward's answers, once, what it does to the item, the recommended one first and marked", async () => {
    fakeCore(({ path, method }) => (method === "GET" && path === DECISIONS ? { body: { ...READ, total: 1, decisions: [STEWARD_DECISION] } } : undefined));
    renderWithQuery(<ApprovalsScreen projectId={P} slug="hop" />);
    await screen.findByTestId("approvals-screen");
    fireEvent.click(within(rowOf("REQ-7")).getByTestId("approval-open"));
    const peek = await screen.findByTestId("approval-peek");
    const buttons = within(peek).getAllByTestId("approval-peek-answer");
    expect(buttons.map((e) => e.dataset.answer)).toEqual(STEWARD_DECISION.answers.map((a) => a.id));
    STEWARD_DECISION.answers.forEach((a, i) => {
      expect(a.effect, `the fixture's ${a.id} carries no effect`).toMatch(/ISS-7/);
      expect(buttons[i]).toHaveTextContent(`${a.label}${a.recommended ? "Recommended" : ""}${i + 1}${a.effect ?? ""}`);
      expect(peek.textContent?.split(a.effect ?? "").length).toBe(2);
    });
    expect(within(peek).getByTestId("approval-peek-why")).toHaveTextContent("Its plan and criteria pass the issue-ready check.");
    expect(within(peek).getByTestId("approval-peek-proposal")).toHaveTextContent("Open it, keep it as a draft, or drop it?");
  });

  it("names what it left out by title and next step, each opening its page, never by slug (REQ-48 r3 BC-17)", async () => {
    core();
    renderWithQuery(<ApprovalsScreen projectId={P} slug="hop" />);
    await screen.findByTestId("approvals-screen");
    const items = within(openLeftOut()).getAllByTestId("approvals-left-out-item");
    const flow = items.find((i) => i.textContent?.startsWith("Issue lifecycle"));
    expect(flow).toHaveTextContent("Issue lifecycle· next: update the design to the contract");
    expect(within(flow as HTMLElement).getByRole("link").getAttribute("href")).toBe("/projects/hop/workflows/issue-lifecycle");
    expect(screen.getByTestId("approvals-left-out")).not.toHaveTextContent("(issue-lifecycle");
  });

  it("names the across-projects figure the Attention tab carries beside its own count, never as its own (REQ-48 r3 BC-17)", async () => {
    core();
    renderWithQuery(<ApprovalsScreen projectId={P} slug="hop" across={128} />);
    await screen.findByTestId("approvals-screen");
    const count = screen.getByTestId("approvals-count");
    expect(count).toHaveTextContent(`Decisions waiting on you: ${READ.total}`);
    expect(within(count).getByTestId("approvals-count-across")).toHaveTextContent("128 across your projects");
    // the left-out line counts no figure under the header's words: one phrase, one count
    const left = openLeftOut();
    expect(left).not.toHaveTextContent("waiting on you");
    expect(left).toHaveTextContent("Also yours, not counted above:");
  });

  it("presses the answer a digit names, as the peek shows it on that answer", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    openAt("?q=REQ-141");
    const calls = core();
    renderWithQuery(<ApprovalsScreen projectId={P} slug="hop" />);
    await screen.findByTestId("approvals-screen");
    fireEvent.click(within(rowOf("REQ-141")).getByTestId("approval-open"));
    const peek = await screen.findByTestId("approval-peek");
    expect(answerIn(peek, "new").querySelector("kbd")).toHaveTextContent("2");
    expect(within(peek).getByTestId("approval-peek-keys")).not.toHaveTextContent(/approve/);
    fireEvent.keyDown(window, { key: "2" });
    await act(async () => vi.advanceTimersByTimeAsync(UNDO_MS));
    await waitFor(() => expect(posts(calls)).toEqual([expect.objectContaining({ path: "/questions/q41/answer", body: { round: 1, optionId: "new" } })]));
  });

  it("declines a release with the reason typed, and never sends its approve from the ✕", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    openAt("?q=0.4.0-dev.270");
    const calls = core();
    renderWithQuery(<ApprovalsScreen projectId={P} slug="hop" />);
    await screen.findByTestId("approvals-screen");
    fireEvent.click(within(rowOf("0.4.0-dev.270")).getByTestId("approval-decline"));
    const peek = await screen.findByTestId("approval-peek");
    fireEvent.click(within(peek).getByTestId("approval-words-send"));
    expect(within(peek).getByRole("alert")).toHaveTextContent("A decline needs a reason");
    fireEvent.change(within(peek).getByTestId("approval-words"), { target: { value: "Two criteria still red." } });
    fireEvent.click(within(peek).getByTestId("approval-words-send"));
    await act(async () => vi.advanceTimersByTimeAsync(UNDO_MS));
    await waitFor(() => expect(posts(calls)).toEqual([expect.objectContaining({ path: `/projects/${P}/release-batches/run-7/approvals/ap-7/decision`, body: { decision: "return", reason: "Two criteria still red." } })]));
  });

  it("asks the words a release approval takes before its ✓ sends it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    openAt("?q=0.4.0-dev.270");
    const calls = core();
    renderWithQuery(<ApprovalsScreen projectId={P} slug="hop" />);
    await screen.findByTestId("approvals-screen");
    fireEvent.click(within(rowOf("0.4.0-dev.270")).getByTestId("approval-approve"));
    const peek = await screen.findByTestId("approval-peek");
    fireEvent.change(within(peek).getByTestId("approval-words"), { target: { value: "Judged green." } });
    fireEvent.click(within(peek).getByTestId("approval-words-send"));
    await act(async () => vi.advanceTimersByTimeAsync(UNDO_MS));
    await waitFor(() => expect(posts(calls)).toEqual([expect.objectContaining({ body: { decision: "approve", reason: "Judged green." } })]));
  });

  it("offers in the peek a proposal's answers its ✓ and ✕ do not press (a requirement's Defer)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const base = READ.decisions.find((d) => d.key === "REQ-48");
    if (!base?.proposal) throw new Error("no proposal row");
    const path = `/api/projects/${P}/requirements/REQ-71`;
    const agree = {
      ...base,
      id: "requirement-agree:r71",
      key: "REQ-71",
      title: "Clinic referrals reach a clinician",
      opens: null,
      answers: [
        { id: "approve", label: "Agree", act: "requirement.agree" as const, path: `${path}/agree`, body: {}, needsReason: false, declines: false, effect: null, recommended: true },
        { id: "defer", label: "Defer", act: "requirement.defer" as const, path: `${path}/defer`, body: { reason: "After the clinic pilot." }, needsReason: false, declines: false, effect: null, recommended: false },
      ],
    };
    const calls = fakeCore(({ path: at, method }) => {
      if (method === "GET" && at === DECISIONS) return { body: { ...READ, total: 1, decisions: [agree] } };
      if (method === "POST") return { body: { ok: true } };
      return undefined;
    });
    renderWithQuery(<ApprovalsScreen projectId={P} slug="hop" />);
    await screen.findByTestId("approvals-screen");
    expect(within(rowOf("REQ-71")).queryByTestId("approval-decline")).toBeNull();
    fireEvent.click(within(rowOf("REQ-71")).getByTestId("approval-open"));
    const peek = await screen.findByTestId("approval-peek");
    fireEvent.click(answerIn(peek, "defer"));
    await act(async () => vi.advanceTimersByTimeAsync(UNDO_MS));
    await waitFor(() => expect(posts(calls)).toEqual([expect.objectContaining({ path: `/projects/${P}/requirements/REQ-71/defer` })]));
  });

  it("gives a ✕ to every row with a declining answer, and none to a kind core gives no decline", async () => {
    core();
    renderWithQuery(<ApprovalsScreen projectId={P} slug="hop" />);
    await screen.findByTestId("approvals-screen");
    const search = screen.getByRole("searchbox");
    const declines = (key: string) => {
      fireEvent.change(search, { target: { value: key } });
      return within(rowOf(key)).queryByTestId("approval-decline");
    };
    for (const key of ["FB-135", "REQ-41", "REQ-49", "0.4.0-dev.270"]) expect(declines(key)).toBeTruthy();
    for (const key of ["system-context", "REQ-141"]) expect(declines(key)).toBeNull();
  });
});

// REQ-68 BC-2: a reason is asked only where a rule needs one, prefilled from the recommendation
const CASE = "b0110793-0000-4000-8000-000000000000";
describe("what the master takes (REQ-68 BC-3)", () => {
  // REQ-68 BC-3, judged red on dev.325 (K98): the master's decisions were headed "Also yours"
  it("heads what the master takes as not the viewer's, apart from what is theirs", async () => {
    fakeCore(({ path, method }) => {
      if (method === "GET" && path === DECISIONS) {
        return {
          body: {
            ...READ,
            notDecisions: [
              ...READ.notDecisions,
              { reason: "agent_takes", count: 7, items: [{ key: "FB-277", title: "FB-277", next: "the master takes it", opens: { kind: "feedback", key: "FB-277" } }] },
              { reason: "overtaken", count: 1, items: [{ key: CASE, title: "Export column", next: "take it up", opens: { kind: "case", key: CASE } }] },
            ],
          },
        };
      }
      return undefined;
    });
    renderWithQuery(<ApprovalsScreen projectId={P} slug="hop" />);
    await screen.findByTestId("approvals-screen");
    openLeftOut();
    const taken = screen.getByRole("region", { name: "7 the agent takes itself" });
    expect(taken).toHaveTextContent("Not yours, the master decides them: 7 the agent takes itself");
    expect(taken).not.toHaveTextContent("Also yours");
    const overtaken = screen.getByRole("region", { name: "1 overtaken, open to take up" });
    expect(within(overtaken).getByRole("link", { name: "Export column" })).toHaveAttribute("href", `/projects/hop/cases/${CASE}`);
  });
});

describe("the reason a rule asks for", () => {
  // REQ-68 BC-2, judged short on dev.325 (K98): the recommended answer opened a words box prefilled
  // from the recommendation, and a second press sent it; one press now sends those words
  it("sends the recommended agree in one press, with the recommendation's why as its reason", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const base = READ.decisions.find((d) => d.key === "REQ-48");
    if (!base?.proposal) throw new Error("no proposal row");
    const path = `/api/projects/${P}/requirements/REQ-72/agree`;
    const why = "Restores BC-3 — The ward lead asked for it";
    const agree = {
      ...base,
      id: "requirement-agree:r72",
      key: "REQ-72",
      title: "Referrals reach a clinician",
      opens: null,
      recommended: { answerId: "approve", why, by: "rule" as const },
      answers: [{ id: "approve", label: "Agree", act: "requirement.agree" as const, path, body: { revision: 1, reason: why }, needsReason: true, declines: false, effect: null, recommended: true }],
    };
    const calls = fakeCore(({ path: at, method }) => {
      if (method === "GET" && at === DECISIONS) return { body: { ...READ, total: 1, decisions: [agree] } };
      if (method === "POST") return { body: { ok: true } };
      return undefined;
    });
    renderWithQuery(<ApprovalsScreen projectId={P} slug="hop" />);
    await screen.findByTestId("approvals-screen");
    fireEvent.click(within(rowOf("REQ-72")).getByTestId("approval-approve"));
    expect(screen.queryByTestId("approval-words")).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(UNDO_MS));
    await waitFor(() => expect(posts(calls)).toEqual([expect.objectContaining({ path: `/projects/${P}/requirements/REQ-72/agree`, body: { revision: 1, reason: why } })]));
  });

  // ISS-645, REQ-4 BC-16: a revision's accept is a sign-off and records why, so the one-click accept
  // sends the recommendation's why that core put in its body: the revision's own words, which the row
  // shows before the press, since they are recorded under the person's name (ISS-645 r2, judge K144)
  it("sends the recommended revision accept in one press, with the recommendation's why as its reason", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const base = READ.decisions.find((d) => d.key === "REQ-48");
    if (!base?.proposal) throw new Error("no proposal row");
    const path = `/api/projects/${P}/requirements/REQ-73/revisions/2/accept`;
    const why = "BC-2 keeps a referral's notes — The ward lead asked for it";
    const accept = {
      ...base,
      id: "revision-accept:r73",
      key: "REQ-73",
      title: "Referrals keep their notes",
      opens: null,
      proposal: null,
      recommended: { answerId: "accept", why, by: "rule" as const },
      answers: [{ id: "accept", label: "Accept revision 2", act: "revision.accept" as const, path, body: { reason: why }, needsReason: true, declines: false, effect: null, recommended: true }],
    };
    const calls = fakeCore(({ path: at, method }) => {
      if (method === "GET" && at === DECISIONS) return { body: { ...READ, total: 1, decisions: [accept] } };
      if (method === "POST") return { body: { ok: true } };
      return undefined;
    });
    renderWithQuery(<ApprovalsScreen projectId={P} slug="hop" />);
    await screen.findByTestId("approvals-screen");
    // the reason the ✓ records, on the row before the press
    const shown = within(rowOf("REQ-73")).getByTestId("approval-reason");
    expect(shown).toHaveTextContent(`Reason ${why}`);
    expect(shown).toHaveAttribute("title", why);
    // said once: an open row's peek says it under Why, and the row no longer repeats it
    fireEvent.click(within(rowOf("REQ-73")).getByTestId("approval-open"));
    expect(within(await screen.findByTestId("approval-peek-why")).getByText(why)).toBeInTheDocument();
    expect(within(rowOf("REQ-73")).queryByTestId("approval-reason")).toBeNull();
    fireEvent.click(within(rowOf("REQ-73")).getByTestId("approval-open"));
    fireEvent.click(within(rowOf("REQ-73")).getByTestId("approval-approve"));
    expect(screen.queryByTestId("approval-words")).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(UNDO_MS));
    await waitFor(() => expect(posts(calls)).toEqual([expect.objectContaining({ path: `/projects/${P}/requirements/REQ-73/revisions/2/accept`, body: { reason: why } })]));
  });

  // a revision that gives no words of its own: core recommends nothing, so the row shows no reason
  // and its ✓ asks the person for theirs rather than sending any
  it("asks for the reason of a revision accept core gave no words to, and shows none on the row", async () => {
    const base = READ.decisions.find((d) => d.key === "REQ-48");
    if (!base?.proposal) throw new Error("no proposal row");
    const path = `/api/projects/${P}/requirements/REQ-74/revisions/3/accept`;
    const accept = {
      ...base,
      id: "revision-accept:r74",
      key: "REQ-74",
      title: "Referrals name their owner",
      opens: null,
      proposal: null,
      recommended: null,
      noRecommendation: "Revision 3 says neither what it changes nor why.",
      answers: [{ id: "accept", label: "Accept revision 3", act: "revision.accept" as const, path, body: {}, needsReason: true, declines: false, effect: null, recommended: false }],
    };
    const calls = fakeCore(({ path: at, method }) => (method === "GET" && at === DECISIONS ? { body: { ...READ, total: 1, decisions: [accept] } } : undefined));
    renderWithQuery(<ApprovalsScreen projectId={P} slug="hop" />);
    await screen.findByTestId("approvals-screen");
    expect(within(rowOf("REQ-74")).queryByTestId("approval-reason")).toBeNull();
    fireEvent.click(within(rowOf("REQ-74")).getByTestId("approval-approve"));
    expect(await screen.findByTestId("approval-words")).toBeInTheDocument();
    expect(posts(calls)).toEqual([]);
  });
});

describe("bulkSummary", () => {
  it("counts each proposal's yields, the rows marked Check first, and the ones no ✓ approves", () => {
    const s = bulkSummary(READ.decisions);
    expect(s.yields).toEqual([
      { kind: "new_issue", n: 2 },
      { kind: "revision", n: 1 },
      { kind: "closed", n: 1 },
      { kind: "design_update", n: 3 },
      { kind: "draft_issue", n: 3 },
      { kind: "approved", n: 1 },
    ]);
    expect(s.checkFirst).toBe(3);
    // the question's recommended answer is an ✓; the release's approve and REQ-41's revision accept,
    // recommended by nobody, take words (REQ-4 BC-16), so a bulk approve leaves them for their peek
    expect(s.noApprove).toBe(2);
    // a question with two plain answers and none recommended is answered in its peek, never guessed
    const open = READ.decisions.filter((d) => d.key === "REQ-141").map((d) => ({ ...d, answers: d.answers.map((a) => ({ ...a, recommended: false })) }));
    expect(bulkSummary(open)).toEqual({ yields: [], checkFirst: 0, noApprove: 1 });
  });
});

describe("bulkSplit", () => {
  it("names the rows a bulk Decline cannot send, never dropping them from the selection", () => {
    const { sent, left } = bulkSplit(READ.decisions, "decline");
    expect(sent.map((x) => x.d.id)).toEqual(READ.decisions.filter((d) => declineOf(d)).map((d) => d.id));
    expect(left.map((d) => d.id)).toEqual(READ.decisions.filter((d) => !declineOf(d)).map((d) => d.id));
    expect(sent.length + left.length).toBe(READ.decisions.length);
    expect(sent.every((x) => x.answer.declines)).toBe(true);
    expect(left.length).toBeGreaterThan(0);
  });
});

// ISS-583 c3: the peek a person answers a parked business question from names the requirement it is
// about, its key opening the requirement; a question about nothing names nothing.
describe("what a question decision is about", () => {
  const asked = READ.decisions.find((d) => d.key === "REQ-141");
  if (!asked) throw new Error("the read holds no REQ-141 question");
  const readWith = (decision: typeof asked) => ({ ...READ, total: 1, decisions: [decision] });

  it("names the requirement in the peek, its key opening the requirement's page", async () => {
    fakeCore(({ path, method }) =>
      method === "GET" && path === DECISIONS ? { body: readWith({ ...asked, subject: { kind: "requirement", key: "REQ-74", title: "Delivery moves on by itself" } }) } : undefined,
    );
    renderWithQuery(<ApprovalsScreen projectId={P} slug="hop" />);
    await screen.findByTestId("approvals-screen");
    fireEvent.click(within(rowOf("REQ-141")).getByTestId("approval-other-answers"));
    const peek = await screen.findByTestId("approval-peek");
    const line = within(peek).getByTestId("question-subject");
    expect(line).toHaveTextContent("About REQ-74 · Delivery moves on by itself");
    expect(within(line).getByRole("link", { name: "REQ-74" })).toHaveAttribute("href", "/projects/hop/requirements/REQ-74");
  });

  it("names nothing on a question about nothing", async () => {
    fakeCore(({ path, method }) => (method === "GET" && path === DECISIONS ? { body: readWith(asked) } : undefined));
    renderWithQuery(<ApprovalsScreen projectId={P} slug="hop" />);
    await screen.findByTestId("approvals-screen");
    fireEvent.click(within(rowOf("REQ-141")).getByTestId("approval-other-answers"));
    const peek = await screen.findByTestId("approval-peek");
    expect(within(peek).queryByTestId("question-subject")).toBeNull();
  });
});
