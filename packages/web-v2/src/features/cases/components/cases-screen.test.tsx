// ISS-1536 phase 3 (REQ-110): a project's cases as the owner reads and answers them. Core is stood in
// for over `fetch` with the contracts' own `CASE_ROUTES`.
// @direct-test-of packages/web-v2/src/features/cases/components/case-screen.tsx
// @direct-test-of packages/web-v2/src/features/cases/api.ts

import { CASE_ROUTES, type CaseSummary, type CaseView } from "@forge/contracts/cases";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { fakeCore, renderWithQuery } from "@/test/render";
import { CaseScreen } from "./case-screen";
import { CasesScreen } from "./cases-screen";

vi.mock("@/lib/navigation/router", async (orig) => ({
  ...(await orig<object>()),
  useRouter: () => ({ push: () => undefined }),
  Link: ({ href, children }: { href: string; children: ReactNode }) => <a href={href}>{children}</a>,
}));

const PROJECT = "6f1c2a7e-0b8d-4c3e-9a51-2d4e6f8a0b1c";
const ASKED = "2b1c2d3e-4f50-4a61-8b72-93a4b5c6d7e8";
const OPEN = "3c2d3e4f-5061-4b72-9c83-a4b5c6d7e8f9";
const at = "2026-12-03T08:00:00.000Z";
const summary = (id: string, title: string, state: CaseSummary["state"], waitingOn: CaseSummary["waitingOn"]): CaseSummary => ({
  id, projectId: PROJECT, title, state, waitingOn, followUpAt: null, outcome: null, openedBy: "room_agent", order: null, messages: 2, createdAt: at, updatedAt: at,
});
const waiting = summary(ASKED, "Restart or roll back", "waiting", { role: "owner", projectId: PROJECT });
const list = [summary(OPEN, "Preview shows a blank page", "open", null), waiting];
const view: CaseView = {
  ...waiting,
  participants: [],
  origin: { none: "no member's room message is recorded for this case" },
  log: [
    { seq: 1, by: { role: "room_agent", projectId: PROJECT, userId: null }, move: "say", body: "The person reports a blank preview.", options: null, recommendation: null, evidence: null, at },
    { seq: 2, by: { role: "master", projectId: PROJECT, userId: null }, move: "wait", body: "Which of the two?", options: [{ label: "Restart" }, { label: "Roll back" }], recommendation: "Restart", evidence: null, at },
  ],
};
const path = (route: string, key: string, id: string) => route.replace(key, id).replace(/^\/api/, "");

function core() {
  return fakeCore((c) => {
    if (c.method === "GET" && c.path === path(CASE_ROUTES.ofProject, ":id", PROJECT)) return { body: { cases: list } };
    if (c.method === "GET" && c.path === path(CASE_ROUTES.get, ":caseId", ASKED)) return { body: view };
    if (c.method === "POST" && c.path === path(CASE_ROUTES.messages, ":caseId", ASKED)) return { body: { ...view, state: "open", waitingOn: null } };
    return undefined;
  });
}

describe("the Cases list", () => {
  it("puts the case waiting on the owner first, under Waiting on you", async () => {
    core();
    renderWithQuery(<CasesScreen projectId={PROJECT} slug="forge" canAnswer />);
    const rows = await screen.findAllByRole("link");
    expect(rows[0]?.textContent).toContain("Restart or roll back");
    expect(screen.getAllByText("Waiting on you").length).toBeGreaterThan(0);
    expect(screen.getByTestId("cases-band")).toBeTruthy();
  });

  it("does not put a case in the owner's group for one who cannot answer it", async () => {
    core();
    renderWithQuery(<CasesScreen projectId={PROJECT} slug="forge" canAnswer={false} />);
    await screen.findByText("Restart or roll back");
    expect(within(screen.getByTestId("cases-band")).getByText("Waiting on you").closest("[data-testid=band-figure]")?.textContent).toContain("0");
  });
});

describe("one case", () => {
  it("opens on the latest round, folds the earlier ones, and posts an option as a say by the owner", async () => {
    const calls = core();
    renderWithQuery(<CaseScreen caseId={ASKED} slug="forge" canAnswer />);
    expect((await screen.findByTestId("case-latest")).textContent).toContain("Which of the two?");
    expect(screen.queryByText("The person reports a blank preview.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Roll back" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST")).toBe(true));
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({ as: "owner", body: "Roll back" });
  });

  it("shows the evidence of an overtaken wait and lets the owner take it up", async () => {
    const record = { seq: 3, by: { role: "master" as const, projectId: PROJECT, userId: null }, move: "overtaken" as const, body: "It shipped.", options: null, recommendation: null, evidence: "ISS-41 closed", at };
    const calls = fakeCore((c) => ({ body: c.method === "GET" ? { ...view, log: [...view.log, record] } : view }));
    renderWithQuery(<CaseScreen caseId={ASKED} slug="forge" canAnswer />);
    expect((await screen.findByTestId("case-latest")).textContent).toContain("ISS-41 closed");
    fireEvent.click(screen.getByRole("button", { name: "Keep it mine" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST")).toBe(true));
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({ as: "owner", body: "Keep it mine", takeUp: true });
  });

  it("shows no composer on a resolved case, only its outcome", async () => {
    fakeCore(() => ({ body: { ...view, state: "resolved", waitingOn: null, outcome: "Restarted." } }));
    renderWithQuery(<CaseScreen caseId={ASKED} slug="forge" canAnswer />);
    expect((await screen.findByTestId("case-outcome")).textContent).toContain("Restarted.");
    expect(screen.queryByTestId("case-answer")).toBeNull();
  });
});
