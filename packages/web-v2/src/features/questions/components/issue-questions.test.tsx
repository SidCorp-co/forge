// The answer panel on an issue (ISS-257, ISS-258): an answer can say the issue still waits, sent as
// `stillWaits`; an answered card shows what the issue still waits on and what the answer did to it.
// A question names what it is about (ISS-583).
//
// @direct-test-of packages/web-v2/src/features/questions/components/question-subject.tsx
// @direct-test-of packages/web-v2/src/features/questions/components/question-view.tsx
// @direct-test-of packages/web-v2/src/features/questions/components/issue-questions.tsx
// @direct-test-of packages/web-v2/src/features/questions/index.ts

import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { fakeCore, renderWithQuery } from "@/test/render";
import type { AgentQuestion, QuestionStep } from "../types";
import { IssueQuestions } from "@/features/questions/components/issue-questions";

vi.mock("@/lib/navigation/router", async () => (await import("@/test/navigation")).navigationDouble());

const asked: AgentQuestion = {
  id: "q1",
  projectId: "p1",
  issueId: "i1",
  status: "open",
  blockerKind: "human",
  steps: [
    {
      round: 1,
      prompt: "Which flow ships first?",
      askedAt: "2026-10-06T00:00:00Z",
      answerShape: "free_text",
      needed: "the flow that ships first",
    },
  ],
  round: 1,
  plain: null,
  prompt: "Which flow ships first?",
  askedAt: "2026-10-06T00:00:00Z",
  maxRounds: 3,
  voidReason: null,
  endedReason: null,
  parkDeadlineAt: null,
  createdAt: "2026-10-06T00:00:00Z",
  updatedAt: "2026-10-06T00:00:00Z",
  answerShape: "free_text",
  options: [],
  recommendedOptionId: "",
  needed: "the flow that ships first",
  locked: false,
};

const answered: AgentQuestion = {
  ...asked,
  status: "answered",
  steps: [
    {
      round: 1,
      prompt: "Which flow ships first?",
      askedAt: "2026-10-06T00:00:00Z",
      answerShape: "free_text",
      needed: "the flow that ships first",
      answeredAt: "2026-10-06T01:00:00Z",
      answerText: "intake",
      hold: { reason: "the intake design lands first", blockedBy: { id: "i2", key: "ISS-12" } },
      resume: { kind: "held", at: "2026-10-06T01:00:01Z" },
    } satisfies QuestionStep,
  ],
};

describe("answering a question on an issue", () => {
  it("sends what the issue still waits on, and the blocking issue picked by its title, with the answer", async () => {
    const calls = fakeCore((call) =>
      call.path.includes("/issues/search")
        ? { body: { items: [{ id: "i12", displayId: "ISS-12", title: "Intake design" }], total: 1 } }
        : call.method === "GET"
          ? { body: { questions: [asked] } }
          : { body: { ...answered } },
    );
    renderWithQuery(<IssueQuestions issueId="i1" />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("checkbox", { name: "The issue still waits after this answer" }));
    await user.type(screen.getByRole("textbox", { name: /Your answer/ }), "intake");
    await user.type(screen.getByRole("textbox", { name: /What it still waits on/ }), " the intake design lands first ");
    await user.type(screen.getByRole("combobox", { name: "Blocked by issue" }), "intake");
    await user.click(await screen.findByRole("option", { name: /ISS-12/ }));
    await user.click(screen.getByRole("button", { name: "Send answer" }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: "POST",
        path: "/questions/q1/answer",
        body: {
          text: "intake",
          round: 1,
          stillWaits: { reason: "the intake design lands first", blockedBy: "ISS-12" },
        },
      }),
    );
  });

  it("will not send a still-waits answer that does not say what it waits on", async () => {
    const calls = fakeCore(() => ({ body: { questions: [asked] } }));
    renderWithQuery(<IssueQuestions issueId="i1" />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("checkbox", { name: "The issue still waits after this answer" }));
    await user.type(screen.getByRole("textbox", { name: /Your answer/ }), "intake");
    await user.click(screen.getByRole("button", { name: "Send answer" }));
    expect(await screen.findByText("Say what the issue still waits on, or untick the box.")).toBeTruthy();
    expect(calls.filter((c) => c.method === "POST")).toEqual([]);
  });

  it("sends a plain answer without stillWaits", async () => {
    const calls = fakeCore((call) =>
      call.method === "GET" ? { body: { questions: [asked] } } : { body: { ...answered } },
    );
    renderWithQuery(<IssueQuestions issueId="i1" />);
    const user = userEvent.setup();
    await user.type(await screen.findByRole("textbox", { name: /Your answer/ }), "intake");
    await user.click(screen.getByRole("button", { name: "Send answer" }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: "POST",
        path: "/questions/q1/answer",
        body: { text: "intake", round: 1 },
      }),
    );
  });

  it("shows on an answered card what the issue still waits on and what the answer did", async () => {
    fakeCore(() => ({ body: { questions: [answered] } }));
    renderWithQuery(<IssueQuestions issueId="i1" />);
    expect(await screen.findByText("Still waits on ISS-12: the intake design lands first")).toBeTruthy();
    expect(screen.getByTestId("answer-resume").textContent).toBe(
      "Stays parked.",
    );
    expect(screen.queryByTestId("still-waits")).toBeNull();
  });

  it("shows on an answered card that an agent carried a named person's recorded decision (ISS-1985)", async () => {
    const [step] = answered.steps as QuestionStep[];
    const carried = { ...answered, steps: [{ ...step, source: { key: "default", value: "not required", by: "tungdd" } }] };
    fakeCore(() => ({ body: { questions: [carried, { ...answered, id: "q2" }] } }));
    renderWithQuery(<IssueQuestions issueId="i1" />);
    expect(await screen.findByText("Recorded decision · tungdd")).toBeTruthy();
    expect(screen.getAllByTestId("answer-source")).toHaveLength(1);
  });

  it("names the account that asked it, and no asker where the system asked (REQ-48 BC-12)", async () => {
    fakeCore(() => ({
      body: {
        questions: [
          { ...asked, asker: { id: "u9", name: "Steward", kind: "agent" } },
          { ...asked, id: "q2", asker: null },
        ],
      },
    }));
    renderWithQuery(<IssueQuestions issueId="i1" />);
    expect(await screen.findByText("Asked by Steward")).toBeTruthy();
    expect(screen.getAllByTestId("question-asker")).toHaveLength(1);
  });

  it("names the issue's own merge mark an open question waits on, and drops it once answered", async () => {
    fakeCore(() => ({
      body: {
        questions: [
          { ...asked, awaitsMerge: { issueId: "i1", key: "ISS-1" } },
          { ...answered, id: "q2", awaitsMerge: { issueId: "i1", key: "ISS-1" } },
        ],
      },
    }));
    renderWithQuery(<IssueQuestions issueId="i1" />);
    expect(await screen.findByText("Waiting on: merge mark of ISS-1")).toBeTruthy();
    expect(screen.getAllByTestId("waits-on-mark")).toHaveLength(1);
  });
});

describe("the assistant's suggested answer on an issue's question (REQ-41 BC-2)", () => {
  const suggestion = {
    round: 1,
    by: "assistant" as const,
    at: "2026-10-09T00:00:00Z",
    from: ["ISS-1", "REQ-1"],
    model: "m",
    attempts: 1,
    outcome: "suggested" as const,
    text: "intake first",
    why: "REQ-1 puts intake before billing.",
  };

  it("shows a free-text suggestion with its why and sends it in one click", async () => {
    const calls = fakeCore((call) =>
      call.method === "GET" ? { body: { questions: [{ ...asked, suggestion }] } } : { body: { ...answered } },
    );
    renderWithQuery(<IssueQuestions issueId="i1" />);
    const line = await screen.findByTestId("question-offered-answer");
    expect(line).toHaveTextContent("Suggested by the assistant: intake first REQ-1 puts intake before billing. (read ISS-1, REQ-1)");
    await userEvent.setup().click(screen.getByRole("button", { name: "Send the suggested answer" }));
    await waitFor(() =>
      expect(calls).toContainEqual({ method: "POST", path: "/questions/q1/answer", body: { text: "intake first", round: 1 } }),
    );
  });

  it("shows the asker's own recommendation instead, and nothing for another round's suggestion", async () => {
    const free = asked.steps?.[0] as QuestionStep;
    fakeCore(() => ({
      body: {
        questions: [
          { ...asked, suggestion, steps: [{ ...free, recommended: "billing first" } as QuestionStep] },
          { ...asked, id: "q3", suggestion: { ...suggestion, round: 2 } },
        ],
      },
    }));
    renderWithQuery(<IssueQuestions issueId="i1" />);
    const lines = await screen.findAllByTestId("question-offered-answer");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toHaveAttribute("data-by", "asker");
    expect(lines[0]).toHaveTextContent("billing first");
    expect(lines[0]).not.toHaveTextContent("intake first");
  });

  it("marks the offered option the assistant picked on a choice round", async () => {
    const option = (id: string, label: string) => ({ id, label, authority: "writer", bindsTo: "session", executedBy: "agent" });
    const choice = {
      ...asked,
      answerShape: "choice",
      recommendedOptionId: "gone",
      options: [option("keep", "Keep"), option("move", "Move")],
      steps: [{ round: 1, prompt: "Keep or move?", askedAt: "2026-10-06T00:00:00Z", answerShape: "choice", options: [], recommendedOptionId: "gone" }],
      suggestion: { ...suggestion, text: "Move", optionId: "move" },
    };
    fakeCore(() => ({ body: { questions: [choice] } }));
    renderWithQuery(<IssueQuestions issueId="i1" />);
    expect(await screen.findByText("Suggested by the assistant")).toBeTruthy();
    expect(screen.queryByText("Recommended")).toBeNull();
  });
});

// ISS-826: an option worded to be answered in words is chosen with them, and sends both
describe("an option answered in words", () => {
  const option = (id: string, label: string, takesText?: boolean) => ({ id, label, authority: "writer", bindsTo: "project", executedBy: "human", locked: false, ...(takesText ? { takesText } : {}) });
  const choice = {
    ...asked,
    answerShape: "choice",
    recommendedOptionId: "per",
    options: [option("all", "Keep every criterion"), option("per", "Decide per criterion, named in the answer", true)],
    steps: [{ round: 1, prompt: "Which criteria stay?", askedAt: "2026-10-06T00:00:00Z", answerShape: "choice", options: [], recommendedOptionId: "per" }],
  } as unknown as AgentQuestion;

  it("waits for the words, then sends the option and its words together", async () => {
    const calls = fakeCore((call) => (call.method === "GET" ? { body: { questions: [choice] } } : { body: { ...answered } }));
    renderWithQuery(<IssueQuestions issueId="i1" />);
    const user = userEvent.setup();
    const per = await screen.findByRole("button", { name: "Choose Decide per criterion, named in the answer" });
    expect(per).toBeDisabled();
    expect(screen.getAllByTestId("option-words")).toHaveLength(1);
    await user.type(screen.getByRole("textbox", { name: /Your answer for Decide per criterion/ }), "BC-1 keep, BC-2 drop");
    await user.click(per);
    await waitFor(() => expect(calls).toContainEqual({ method: "POST", path: "/questions/q1/answer", body: { optionId: "per", text: "BC-1 keep, BC-2 drop", round: 1 } }));
  });
});

// ISS-583 c3: a parked business question names what it is about where a person answers it, so they
// never ask which requirement; its key opens the requirement where the page knows the project.
describe("what a question is about", () => {
  const about = { ...asked, subject: { kind: "requirement" as const, key: "REQ-74", title: "Delivery moves on by itself" } };

  it("names the requirement on the card, its key opening the requirement's page", async () => {
    fakeCore(() => ({ body: { questions: [about] } }));
    renderWithQuery(<IssueQuestions issueId="i1" slug="hop" />);
    const line = await screen.findByTestId("question-subject");
    expect(line).toHaveTextContent("About REQ-74 · Delivery moves on by itself");
    expect(screen.getByRole("link", { name: "REQ-74" })).toHaveAttribute("href", "/projects/hop/requirements/REQ-74");
  });

  it("names a contract by its reference, as plain text where the project is not known", async () => {
    fakeCore(() => ({ body: { questions: [{ ...asked, subject: { kind: "contract", key: "forge/forge-api" } }] } }));
    renderWithQuery(<IssueQuestions issueId="i1" />);
    expect(await screen.findByTestId("question-subject")).toHaveTextContent("About forge/forge-api");
    expect(screen.queryByRole("link", { name: "forge/forge-api" })).toBeNull();
  });

  it("says nothing about a question that names nothing", async () => {
    fakeCore(() => ({ body: { questions: [{ ...asked, subject: null }] } }));
    renderWithQuery(<IssueQuestions issueId="i1" slug="hop" />);
    await screen.findByText("Which flow ships first?");
    expect(screen.queryByTestId("question-subject")).toBeNull();
  });
});
