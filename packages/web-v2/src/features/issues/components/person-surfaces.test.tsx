// REQ-43 BC-7 and BC-9 (ISS-496 round 4): every surface that draws agent- or core-written text goes
// through the one person-view guard, and an issue's Now and Done by are always drawn and agree.
// Planted red by drawing a code, a path, a field name and a lease name in a person's view.
//
// @direct-test-of packages/web-v2/src/lib/use-person-text.ts
// @direct-test-of packages/web-v2/src/features/issues/components/activity-feed.tsx
// @direct-test-of packages/web-v2/src/features/issues/components/comment-thread.tsx
// @direct-test-of packages/web-v2/src/design/patterns/body-view.tsx
// @direct-test-of packages/web-v2/src/features/issues/state-line.ts

import type { IssueStanding } from "@forge/contracts/issue-standing";
import type { Forecast } from "@forge/contracts/forecast";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithQuery } from "@/test/render";
import type { ActivityItem, CommentNode } from "../types";
import { ActivityFeed } from "./activity-feed";
import { CommentThread } from "./comment-thread";
import { IssueStateHead } from "./detail/issue-state-head";

vi.mock("@/lib/navigation/router", async () => (await import("@/test/navigation")).navigationDouble());
vi.mock("./body-editor", () => ({ BodyEditor: () => <textarea /> }));

afterEach(() => window.history.replaceState(null, "", "/"));

const updated = {
  id: "a1",
  action: "issue.updated",
  actorType: "device",
  createdAt: "2026-12-01T00:00:00Z",
  payload: { fields: ["mergedAt", "mergedCommitSha"], changes: [{ path: ["mergedAt"], op: "set" }, { path: ["mergedCommitSha"], op: "set" }] },
} as unknown as ActivityItem;

const decision = (words: string) =>
  ({ id: "a2", action: "record.decision", actorType: "user", createdAt: "2026-12-01T00:00:00Z", payload: { fields: [{ key: "decision", value: words }] } }) as unknown as ActivityItem;

describe("history reads field names only in the Developer view", () => {
  it("a person reads that it was updated, no field name", () => {
    renderWithQuery(<ActivityFeed items={[updated]} />);
    expect(screen.getByText("Updated")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/mergedAt|mergedCommitSha|Merged/);
  });

  it("the Developer view names the fields", () => {
    window.history.replaceState(null, "", "/?view=developer");
    renderWithQuery(<ActivityFeed items={[updated]} />);
    expect(document.body.textContent).toContain("mergedAt");
  });

  it("a decision holding a path or a lease name draws no such text for a person", () => {
    renderWithQuery(<ActivityFeed items={[decision("Kept lease forge-master-sid-xeon-1 and /home/dev/forge-local-docs/x.html")]} />);
    expect(document.body.textContent).not.toMatch(/xeon|forge-local-docs/);
  });
});

const comment = (over: Partial<CommentNode>): CommentNode =>
  ({ id: "c1", body: "Plan: round 3, packages/core/src/x.ts", intent: "note", createdAt: "2026-12-01T00:00:00Z", authorId: "u1", author: { displayName: "steward", isAgent: true }, replies: [], attachments: [], ...over }) as unknown as CommentNode;

describe("an agent's comment on a person's page", () => {
  it("draws no author and no Reply over nothing", () => {
    renderWithQuery(<CommentThread issueId="i1" comments={[comment({})]} members={[]} readOnly={false} />);
    expect(screen.queryByText("steward")).toBeNull();
    expect(screen.queryByRole("button", { name: "Reply" })).toBeNull();
  });

  it("draws a verdict record without its commit and evidence files, and as written in the Developer view", () => {
    const body = "```forge-record\nwhy: Counts moved.\ncommit: 4e00e0bd5bff5ff873032eb581e71c7468ce310a\nevidence: j859-bc10-account.txt\n```";
    const record = { kind: "verdict", contract: 1, lead: null, absent: [], at: 0, to: body.length, fields: [{ key: "why", value: "Counts moved.", over: 0 }, { key: "commit", value: "4e00e0bd5bff5ff873032eb581e71c7468ce310a", over: 0 }, { key: "evidence", value: "j859-bc10-account.txt", over: 0 }] };
    const nodes = [comment({ body, record } as unknown as Partial<CommentNode>)];
    renderWithQuery(<CommentThread issueId="i1" comments={nodes} members={[]} />);
    expect(screen.getByTestId("forge-record-card")).toHaveTextContent("Counts moved.");
    expect(document.body.textContent).not.toMatch(/4e00e0bd|j859/);
    cleanup();
    renderWithQuery(<CommentThread issueId="i1" comments={nodes} members={[]} developer />);
    expect(document.body.textContent).toContain("j859-bc10-account.txt");
  });

  it("is read as written in the Developer view", () => {
    renderWithQuery(<CommentThread issueId="i1" comments={[comment({})]} members={[]} developer />);
    expect(document.body.textContent).toContain("steward");
  });
});

const standing = (over: Record<string, unknown>) =>
  ({
    state: "needs_info",
    step: null,
    attentionGroup: "queued",
    tone: "waiting",
    waitingOn: { kind: "none", who: "", act: "", rule: null, ref: null, dueAt: null },
    releaseHold: null,
    times: { actClass: "person_act", since: "2026-12-01T00:00:00Z", dueAt: null, stuck: null, carriedBy: null, basis: "b" },
    ...over,
  }) as unknown as IssueStanding;

const head = (s: IssueStanding) =>
  renderWithQuery(<IssueStateHead standing={s} forecast={undefined} developer={false} design={false} hasFiles={false} />);

describe("an issue's Now and Done by (REQ-43 BC-9)", () => {
  it("a stuck issue draws Now, and Done by says why in a word, never None", () => {
    head(standing({ attentionGroup: "stuck", times: { actClass: "person_act", since: "2026-12-01T00:00:00Z", dueAt: null, stuck: { code: "overdue", since: "2026-12-01T00:00:00Z", reason: "", via: null, says: { reason: { key: "standing.stuck.blocked" } } }, carriedBy: null, basis: "b" } }));
    expect(screen.getByTestId("issue-state-line")).toHaveTextContent("Stuck");
    expect(screen.getByTestId("issue-done-by")).toHaveTextContent("Overdue");
    expect(screen.getByTestId("issue-done-by")).not.toHaveTextContent("None");
  });

  it("a dropped issue reads Dropped, not Done, and still draws its Done by row", () => {
    head(standing({ state: "dropped", attentionGroup: "done" }));
    expect(screen.getByTestId("issue-state-line")).toHaveTextContent("Dropped");
    expect(screen.getByTestId("issue-state-line")).not.toHaveTextContent("Done");
    expect(screen.getByTestId("issue-done-by")).toHaveTextContent("—");
  });

  it("an overdue issue says Overdue in both views, a forecast time notwithstanding", () => {
    const overdue = standing({ attentionGroup: "stuck", times: { actClass: "person_act", since: "2026-12-01T00:00:00Z", dueAt: null, stuck: { code: "overdue", since: "2026-12-01T00:00:00Z", reason: "", via: null, says: { reason: { key: "standing.stuck.blocked" } } }, carriedBy: null, basis: "b" } });
    const forecast = {
      kind: "forecast",
      asOf: "2026-12-02T00:00:00Z",
      anchoredAt: "2026-12-02T00:00:00Z",
      confidence: { level: "medium", n: 12, spread: 0.5 },
      p50At: "2099-01-01T00:00:00Z",
      p85At: "2099-01-02T00:00:00Z",
      p50Minutes: 60,
      p85Minutes: 120,
      ahead: 0,
      aheadKeys: [],
      waitsOn: [],
      basis: { n: 12, spread: 0.5 },
      late: null,
    } as unknown as Forecast;
    for (const developer of [false, true]) {
      renderWithQuery(<IssueStateHead standing={overdue} forecast={forecast} developer={developer} design={false} hasFiles={false} />);
      expect(screen.getByTestId("issue-done-by")).toHaveTextContent("Overdue");
      cleanup();
    }
  });

  it("a dropped issue reads Dropped in the Developer view too, never Done", () => {
    renderWithQuery(<IssueStateHead standing={standing({ state: "dropped", attentionGroup: "done" })} forecast={undefined} developer design={false} hasFiles={false} />);
    expect(screen.getByTestId("issue-now")).toHaveTextContent("Dropped");
    expect(screen.getByTestId("issue-now")).not.toHaveTextContent("Done");
  });

  it("a stuck issue draws no forecast date beside the date its steward line gives (ISS-496)", () => {
    const nobodyServes = standing({ attentionGroup: "stuck", times: { actClass: "other", since: "2026-12-01T00:00:00Z", dueAt: "2027-01-04T18:32:55Z", stuck: { code: "nobody_serves", since: "2026-12-01T00:00:00Z", reason: "", via: null, says: { reason: { key: "standing.stuck.blocked" } } }, carriedBy: null, basis: "b" } });
    const forecast = {
      kind: "forecast",
      asOf: "2026-12-02T00:00:00Z",
      anchoredAt: "2026-12-02T00:00:00Z",
      confidence: { level: "high", n: 48, spread: 0 },
      p50At: "2099-01-01T00:00:00Z",
      p85At: "2099-01-02T00:00:00Z",
      p50Minutes: 60,
      p85Minutes: 120,
      ahead: 0,
      aheadKeys: [],
      waitsOn: [],
      basis: { n: 48, spread: 0 },
      late: null,
    } as unknown as Forecast;
    renderWithQuery(<IssueStateHead standing={nobodyServes} forecast={forecast} developer={false} design={false} hasFiles={false} />);
    expect(screen.getByTestId("issue-done-by")).toHaveTextContent("No forecast");
    expect(screen.getByTestId("issue-done-by").textContent).not.toMatch(/20\d\d|Jan|Mon|Tue|Wed|Thu|Fri|Sat|Sun/);
  });

  it("a queued issue with no forecast says so in two words", () => {
    head(standing({ state: "open" }));
    expect(screen.getByTestId("issue-done-by")).toHaveTextContent("No forecast");
  });
});
