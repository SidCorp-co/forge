// REQ-43 BC-14..BC-18 (owner, 2026-11-10): the project home opens on the loop, Product → Delivery →
// Release → Audit, each stage's figure the one home read's; pressing a stage opens its drawer with a
// picture and Esc closes it; Needs you stands on the home itself, above the charts; each chart reads
// as a table to a screen reader and offers no table toggle. Every figure comes from one request.
//
// @direct-test-of packages/web-v2/src/design/chart-model.ts
// @direct-test-of packages/web-v2/src/design/patterns/bar-chart.tsx
// @direct-test-of packages/web-v2/src/routes/_workspace/projects/$slug/index.tsx
// @direct-test-of packages/web-v2/src/features/project-home/

import type { ProjectHome } from "@forge/contracts/project-home";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Call, fakeCore } from "@/test/render";
import { componentOf, renderRoute } from "@/test/route-tree";
import { feedbackBarsOf } from "@/features/feedback";
import { shipChartOf } from "@/features/releases";
import { stageParts } from "../model";

vi.mock("@/lib/ws/use-room", () => ({ useRoom: () => undefined }));

import { Route as HomeRoute } from "@/routes/_workspace/projects/$slug/index";

const P = "3f0c2a9e-6a51-4f7e-9d3c-0b6f1e2a7c11";
const project = { id: P, slug: "forge", name: "Forge", role: "admin", orgId: null, orgRole: null };
const AT = "2026-11-10T01:00:00.000Z";

const decision = {
  id: "q:1",
  group: "answer",
  area: "development",
  entity: "question",
  key: "q-1",
  title: "Which login provider ships first?",
  opens: { kind: "issue", key: "ISS-77" },
  question: "Which login provider ships first?",
  changes: "-",
  impact: "-",
  recommended: null,
  noRecommendation: "none",
  answers: [{ id: "a", label: "Google" }],
  touchedAt: AT,
  stuck: false,
  dueAt: null,
};

/** Oct 28 to Nov 10, the tenth day the busiest. */
const days = Array.from({ length: 14 }, (_, i) => ({ day: new Date(Date.UTC(2026, 9, 28 + i)).toISOString().slice(0, 10), releases: i % 3, issues: i === 10 ? 40 : i % 5 }));

function home(over: Partial<ProjectHome> = {}): ProjectHome {
  return {
    projectId: P,
    asOf: AT,
    tz: "UTC",
    product: {
      requirements: 12,
      byState: [
        { key: "agreed", count: 5 },
        { key: "in_delivery", count: 2 },
        { key: "accepted", count: 4 },
        { key: "draft", count: 1 },
      ],
      criteria: { proven: 36, total: 50 },
      areas: [{ name: "Delivery", requirements: 7, building: 1, proven: 20, total: 30 }],
      feedbackOpen: 3,
    },
    delivery: {
      open: 3,
      byStatus: [
        { key: "in_progress", count: 1 },
        { key: "on_hold", count: 1 },
        { key: "awaiting_release", count: 1 },
      ],
      running: 1,
      atRisk: 2,
      issues: [
        { key: "ISS-1", title: "The app shell loads attention, releases and needs-you on every page", titleLang: null, status: "in_progress", priority: "high", step: "test", touchedAt: AT, running: true },
        { key: "ISS-2", title: "forge-dev deploys as a docker-compose app", titleLang: null, status: "on_hold", priority: "medium", step: "build", touchedAt: AT, running: false },
        { key: "ISS-3", title: "An org-owned app routes by repository", titleLang: null, status: "awaiting_release", priority: "low", step: null, touchedAt: AT, running: false },
      ],
      truncated: false,
    },
    release: {
      days,
      shipped: days.reduce((n, d) => n + d.releases, 0),
      issues: days.reduce((n, d) => n + d.issues, 0),
      byState: [{ key: "shipped", count: 13 }, { key: "aborted", count: 1 }],
      timeline: [{ version: "0.4.0-dev.640", name: "Clearer home", issueCount: 4, releasedAt: AT }],
      recent: [{ version: "0.4.0-dev.640", name: "Clearer home", issueCount: 4, releasedAt: AT }],
    },
    audit: {
      open: 5,
      cleared: 2,
      byKind: [{ key: "red", count: 1 }, { key: "debt", count: 3 }, { key: "simplify", count: 1 }],
      byRating: [{ key: "low", count: 4 }, { key: "medium", count: 1 }],
      cells: [
        { type: "logic", kind: "debt", count: 3, places: [{ where: "standing.ts", count: 2 }, { where: "read.ts", count: 1 }] },
        { type: "logic", kind: "simplify", count: 1, places: [{ where: "read.ts", count: 1 }] },
        { type: "config", kind: "red", count: 1, places: [{ where: "check-copy-budget.mjs", count: 1 }] },
      ],
    },
    feedback: {
      weeks: ["2026-10-06", "2026-10-13", "2026-10-20", "2026-10-27", "2026-11-03", "2026-11-10"].map((week, i) => ({ week, fixed: i, declined: i % 2, open: 1 })),
    },
    needsYou: { decisions: [decision as never], total: 1 },
    ...over,
  };
}

function serve(read: ProjectHome): Call[] {
  return fakeCore((c) => {
    const path = c.path.split("?")[0] ?? "";
    if (path === "/projects") return { body: [project] };
    // the page leaves by the URL's slug at once, before the project list names its uuid
    if (path.endsWith("/home")) return { body: read };
    // anything else the page asks for is a read it should not send; answer it so the count says so
    return { body: {} };
  });
}

async function open(read: ProjectHome = home()) {
  const calls = serve(read);
  await renderRoute({ at: "/projects/forge", pattern: "/projects/$slug", page: componentOf(HomeRoute, "routes/_workspace/projects/$slug/index.tsx") });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 300));
  });
  await screen.findByTestId("project-home");
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe("the project home (REQ-43 BC-14..BC-18)", () => {
  it("opens on the loop, each stage's figure the read's, from one request", async () => {
    const calls = await open();
    const figure = (id: string) => screen.getByTestId(`home-stage-${id}-figure`).textContent;
    expect([figure("product"), figure("delivery"), figure("release"), figure("audit")]).toEqual(["72%", "3", String(home().release.shipped), "5"]);
    const reads = calls.map((c) => c.path.split("?")[0] ?? "").filter((p) => p !== "/projects");
    expect(reads).toHaveLength(1);
    expect(reads[0]).toMatch(/^\/projects\/[^/]+\/home$/);
  });

  it("says how many open issues are at risk beside what runs, opening the list it counts (REQ-41 BC-13)", async () => {
    await open();
    const risk = screen.getByTestId("home-stage-delivery-risk");
    expect(risk).toHaveTextContent("2 at risk");
    expect(risk.getAttribute("href")).toMatch(/\/projects\/[^/]+\/issues\?attention=stuck$/);
    expect(screen.getByTestId("home-stage-delivery-card")).toHaveTextContent("1 running");
    expect(screen.queryByTestId("home-stage-release-risk")).toBeNull();
  });

  it("opens a stage's drawer with its picture on a press, and Esc closes it; nothing expands in place", async () => {
    await open();
    expect(screen.queryByTestId("home-board")).toBeNull();
    // the stretched button (owner's gate, ISS-1196): the stage's control holds its name alone, never a list or a block
    for (const id of ["product", "delivery", "release", "audit"]) {
      expect(screen.getByTestId(`home-stage-${id}`).querySelector("div, ul, ol, li, p, section, svg")).toBeNull();
    }
    expect(screen.getByTestId("home-stage-delivery")).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(screen.getByTestId("home-stage-delivery"));
    const drawer = await screen.findByTestId("home-drawer-delivery");
    expect(within(drawer).getAllByTestId("home-issue-card")).toHaveLength(3);
    expect(within(drawer).getByTestId("home-board-building")).toHaveTextContent("1");
    expect(within(drawer).getByTestId("home-drawer-full")).toHaveAttribute("href", "/projects/forge/issues");
    expect(screen.getByTestId("project-home").contains(drawer)).toBe(false);
    fireEvent.keyDown(drawer, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("home-drawer-delivery")).toBeNull());

    fireEvent.click(screen.getByTestId("home-stage-audit"));
    expect(within(await screen.findByTestId("home-drawer-audit")).getAllByTestId("home-audit-cell").length).toBeGreaterThan(0);
  });

  it("draws Needs you on the home itself, above the charts, never only in a drawer", async () => {
    await open();
    const needs = screen.getAllByTestId("list-group").find((g) => g.getAttribute("data-group") === "needs") as HTMLElement;
    expect(within(needs).getByTestId("group-count").textContent).toBe("1");
    const row = screen.getByText("Which login provider ships first?");
    const home = screen.getByTestId("project-home");
    expect(home.contains(needs) && home.contains(row)).toBe(true);
    const charts = screen.getByTestId("home-chart-shipped");
    for (const el of [needs, row]) expect(el.compareDocumentPosition(charts) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("reads each chart to a screen reader as a table, with no table toggle on screen", async () => {
    await open();
    const tables = screen.getAllByTestId("home-chart-table");
    expect(tables).toHaveLength(2);
    expect(within(tables[0]).getAllByRole("row")).toHaveLength(15);
    expect(screen.queryByRole("button", { name: /table/i })).toBeNull();
    expect(screen.queryByText(/^Data$/)).toBeNull();
  });

  it("says Nothing under Needs you, and quiet charts, for a project with nothing yet", async () => {
    const quiet = home({
      release: { ...home().release, days: days.map((d) => ({ ...d, releases: 0, issues: 0 })), shipped: 0, issues: 0, timeline: [], recent: [] },
      feedback: { weeks: home().feedback.weeks.map((w) => ({ ...w, fixed: 0, declined: 0, open: 0 })) },
      needsYou: { decisions: [], total: 0 },
    });
    await open(quiet);
    expect(screen.getByTestId("dashboard-needs-none")).toHaveTextContent("Nothing");
    expect(screen.getByTestId("home-chart-shipped")).toHaveTextContent("Nothing shipped");
  });
});

// A chart draws no bar for a zero day or a zero segment, so a printed value hung on a drawn bar's index
// or on one fixed segment lands on the wrong bar or vanishes (agenfold on forge-dev, dev.639: its peak
// unlabelled and "13" printed over the day after; four of six feedback weeks with no total). The value
// each bar prints travels with the bar's own row instead.
describe("the values the home's charts print", () => {
  const day = (d: number, issues: number) => ({ day: `2026-11-${String(d).padStart(2, "0")}`, releases: issues ? 1 : 0, issues });

  it("marks the highest day and today on their own rows, whatever zero days come first", () => {
    const { points } = shipChartOf([day(1, 0), day(2, 0), day(3, 29), day(4, 52), day(5, 13), day(6, 8)]);
    expect(points.map((p) => p.mark)).toEqual([null, null, null, 52, null, 8]);
  });

  it("puts each week's total on its topmost drawn segment, open or not", () => {
    const bars = feedbackBarsOf([
      { week: "2026-10-26", fixed: 64, declined: 110, open: 0 },
      { week: "2026-11-02", fixed: 107, declined: 0, open: 0 },
      { week: "2026-11-09", fixed: 15, declined: 2, open: 4 },
      { week: "2026-10-12", fixed: 0, declined: 0, open: 0 },
    ]);
    expect(bars.map((b) => [b.cap_fixed, b.cap_declined, b.cap_open])).toEqual([
      [null, 174, null],
      [107, null, null],
      [null, null, 21],
      [null, null, null],
    ]);
  });
});

// QA on forge-dev dev.640: the bars took their colours from their place, so a failed release and a
// red finding were drawn green, reading as healthy. A part wears what it means, the tone its badge
// wears everywhere else.
describe("the colour each stage's parts wear", () => {
  it("draws a failure as a failure and a success as a success, whatever its place in the bar", () => {
    const tones = Object.fromEntries(Object.entries(stageParts(home())).map(([stage, parts]) => [stage, Object.fromEntries(parts.map((p) => [p.key, p.tone]))]));
    expect(tones.release).toMatchObject({ shipped: "ready", failed: "err" });
    expect(tones.audit).toMatchObject({ red: "err", debt: "you" });
    expect(tones.delivery).toMatchObject({ building: "run", landed: "you" });
  });
});
