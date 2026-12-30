// @direct-test-of packages/web-v2/src/features/agents/now.ts
// @direct-test-of packages/web-v2/src/features/boxes/labels.ts
// REQ-15 BC-10 (ISS-856) as a person sees it: the bar on a project page says nothing runs and when
// the project last moved; names the master, the runs, a release and a room's turn, each a link; says
// "can't read" for a source that did not answer and never that nothing runs; and moves when a
// project-room frame says so, reading again only then. Its face is plain words in the person's
// language, with no issue key, room id, step or box on it: those sit in the tooltip and behind the
// link (ISS-864, ui-copy-rule 10).
import type { BoxRecord } from "@forge/contracts/boxes";
import type { SupportTurnsView } from "@forge/contracts/project-now";
import { QueryClient } from "@tanstack/react-query";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/design";
import { productCopy } from "@/lib/i18n/product-copy";
import { type Call, fakeCore, renderWithQuery } from "@/test/render";
import { routeEvent } from "@/lib/ws/event-router";
import { BOX, projectBoxes } from "@/test/boxes";
import type { MasterStanding, RunLeasedBuild, RunStanding, RunStandingList } from "../types";

vi.mock("@/lib/navigation/router", async () => (await import("@/test/navigation")).navigationDouble({}));
vi.mock("@/lib/ws/use-room", () => ({ useRoom: () => {}, useRooms: () => {} }));

import { LiveBar } from "./live-bar";

const P = "11111111-1111-4111-8111-111111111111";
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

const master = (over: Partial<MasterStanding> = {}): MasterStanding => ({
    generatedAt: minutesAgo(0),
    projectId: P,
    state: "idle",
    sessionId: "m1",
    name: "master",
    device: { id: "d1", name: "box-a" },
    since: null,
    pass: null,
    passIssueTitle: null,
    lastPass: null,
    slots: null,
    runsOut: 0,
    lastBeatAt: null,
    silentAfterSeconds: 600,
    waitingOn: null,
    dialogsAnswered: null,
    pane: null,
  outdated: null,
  ...over,
});

const run = (over: Partial<RunStanding>): RunStanding => {
  const issue = over.issue === undefined ? { key: "ISS-5", title: "Fix it", status: "in_progress" } : over.issue;
  return {
    id: "r1",
    lane: "issue",
    state: "running",
    issue,
    issues: issue ? [issue.key] : [],
    requirements: [],
    work: issue ? [{ key: issue.key, title: issue.title, parent: null }] : [],
    title: "Fix it",
    says: { title: { key: "verbatim", text: "Fix it" }, rule: { key: "verbatim", text: "" } },
    step: { source: "work_state", step: "build", since: null },
    startedAt: minutesAgo(4),
    finishedAt: null,
    device: { id: "d1", name: "box-a" },
    release: null,
    deployLocks: [],
    ...over,
  } as unknown as RunStanding;
};

const list = (items: RunStanding[], m = master(), leased: RunLeasedBuild[] = []): RunStandingList => ({ items, master: m, leased }) as unknown as RunStandingList;
const leasedBuild = (over: Partial<RunLeasedBuild> = {}): RunLeasedBuild => ({
  issue: { key: "ISS-1070", title: "The app shell loads slowly", parent: null, status: "in_progress" },
  step: "build",
  stepStartedAt: minutesAgo(34),
  holder: "forge-master-box",
  byMaster: true,
  expiresAt: minutesAgo(-240),
  ...over,
});
const turns = (rooms: SupportTurnsView["rooms"]): SupportTurnsView => ({ generatedAt: minutesAgo(0), projectId: P, rooms });

interface World {
  live: RunStandingList;
  recent: RunStandingList;
  rooms: SupportTurnsView | { status: number };
  boxes?: BoxRecord[];
}

function core(world: World): Call[] {
  return fakeCore((call) => {
    if (call.path.startsWith(`/projects/${P}/runs/standing?scope=live`)) return { body: world.live };
    if (call.path.startsWith(`/projects/${P}/runs/standing?scope=finished`)) return { body: world.recent };
    if (call.path === `/projects/${P}/boxes`) return { body: { boxes: world.boxes ?? [] } };
    if (call.path === `/projects/${P}/support/turns`) {
      return "status" in world.rooms ? { status: world.rooms.status, body: { code: "BOOM", message: "down" } } : { body: world.rooms };
    }
    return undefined;
  });
}

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
const within = (ui: ReactElement) => <TooltipProvider delay={0}>{ui}</TooltipProvider>;
const mount = (qc = client()) => renderWithQuery(within(<LiveBar projectId={P} slug="forge" />), qc);
const bar = () => screen.getByTestId("live-bar");
/** The issues a row's hover names, each key a link, over the step and the box. */
const card = () => screen.findByTestId("run-work-issues");
/** What no face of the bar may carry: keys, room ids, boxes, raw steps. */
const CODES = /ISS-\d|GENERAL|HELP|box-a|\bbuild\b|\bdeploy\b|run_column/;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the project bar (REQ-15 BC-10)", () => {
  it("says nothing runs, with the time the project last moved", async () => {
    const ended = "2026-11-01T09:41:00Z";
    core({ live: list([]), recent: list([run({ state: "done", finishedAt: ended })]), rooms: turns([]) });
    mount();
    await waitFor(() => expect(bar().dataset.state).toBe("quiet"));
    const nothing = screen.getByTestId("live-bar-nothing");
    expect(nothing.textContent).toContain("Nothing running");
    expect(nothing.textContent).toMatch(/last activity \d{2}:\d{2}/);
    // an idle master is what "nothing running" already says
    expect(bar().textContent).not.toContain("Master");
    expect(screen.queryByText("can't read", { exact: false })).toBeNull();
  });

  it("says so in the product's own words", async () => {
    core({ live: list([]), recent: list([]), rooms: turns([]) });
    mount();
    await waitFor(() => expect(bar().dataset.state).toBe("quiet"));
    expect(screen.getByTestId("live-bar-nothing").textContent).toContain(productCopy("en")("agents.now.nothing"));
    cleanup();
    core({
      live: list([], master({ state: "in_pass", pass: { id: "p1", sessionId: "m1", verb: "dispatch", startedAt: minutesAgo(1), issueKey: "ISS-9", trigger: "nudge" }, passIssueTitle: "Fix the release page" })),
      recent: list([]),
      rooms: turns([{ roomId: "room-1", rid: "GENERAL", kind: "support", sessionId: null, state: "answering", waiting: 0, waitingSince: null, lastActivityAt: minutesAgo(0) }]),
    });
    mount();
    await waitFor(() => expect(bar().dataset.state).toBe("busy"));
    expect(bar().textContent).toContain(productCopy("en")("agents.now.master.on", { title: "Fix the release page" }));
    expect(bar().textContent).toContain(productCopy("en")("agents.now.answering"));
    expect(bar().textContent).not.toMatch(CODES);
  });

  it("names the master on its issue, each run, a release and a room's turn in words, each a link with its codes behind it", async () => {
    core({
      live: list(
        [
          run({}),
          run({ id: "r2", lane: "release", issue: null, release: { version: "1.4.0", stage: "deploy", verdict: null, attemptAt: null }, startedAt: minutesAgo(12) }),
        ],
        master({ state: "in_pass", pass: { id: "p1", sessionId: "m1", verb: "dispatch", startedAt: minutesAgo(1), issueKey: "ISS-9", trigger: "nudge" }, passIssueTitle: "Fix the release page" }),
      ),
      recent: list([]),
      rooms: turns([{ roomId: "room-1", rid: "GENERAL", kind: "support", sessionId: "s-room-1", state: "answering", waiting: 0, waitingSince: null, lastActivityAt: minutesAgo(0) }]),
    });
    mount();
    await waitFor(() => expect(bar().dataset.state).toBe("busy"));
    // collapsed: one line naming the first items and counting the rest
    expect(screen.getAllByTestId("live-bar-item")).toHaveLength(3);
    expect(bar().textContent).toContain("+1");
    fireEvent.click(screen.getByRole("button", { name: "Show all" }));
    const rows = screen.getByTestId("live-bar-list");
    const href = (name: string) => screen.getAllByRole("link", { name }).map((a) => a.getAttribute("href"));
    expect(href("Master working: Fix the release page")).toContain("/projects/forge/issues/ISS-9");
    expect(href("Build: Fix it")).toContain("/projects/forge/issues/ISS-5");
    expect(rows.textContent).toContain("4m");
    expect(href("Releasing 1.4.0")).toContain("/projects/forge/releases/1.4.0");
    // ISS-941: a room with a session opens that session's page, where its turns are watched live
    expect(href("Bot answering")).toContain("/projects/forge/agents/s-room-1");
    expect(screen.queryByTestId("live-bar-nothing")).toBeNull();
    expect(bar().textContent).not.toMatch(CODES);
    const [build] = screen.getAllByRole("link", { name: "Build: Fix it" });
    if (!build) throw new Error("no run link");
    await userEvent.setup().hover(build);
    expect((await card()).textContent).toBe("ISS-5Fix itbuild · box-a");
  });

  // the ISS-691 judge (2026-11-03): at 390 wide the bar's linked title, capped at 28rem alone, pushed
  // every requirement page sideways; jsdom lays nothing out, so this pins the bounds a browser obeys
  it("bounds each item and its link by the bar, never by the title's length, capping at 28rem from sm up", async () => {
    core({ live: list([run({ issue: { key: "ISS-5", title: "A".repeat(200), status: "in_progress" } })]), recent: list([]), rooms: turns([]) });
    mount();
    await waitFor(() => expect(bar().dataset.state).toBe("busy"));
    const [item] = screen.getAllByTestId("live-bar-item");
    if (!item) throw new Error("no item");
    expect(item.className.split(" ")).toEqual(expect.arrayContaining(["min-w-0", "max-w-full"]));
    const link = item.querySelector("a");
    expect(link?.className.split(" ")).toEqual(expect.arrayContaining(["min-w-0", "max-w-full", "truncate", "sm:max-w-md"]));
    expect(link?.className.split(" ")).not.toContain("max-w-md");
  });

  it("says the master's work once when a run carries the issue it works", async () => {
    core({
      live: list([run({})], master({ state: "in_pass", pass: { id: "p1", sessionId: "m1", verb: "dispatch", startedAt: minutesAgo(1), issueKey: "ISS-5", trigger: "nudge" } })),
      recent: list([]),
      rooms: turns([]),
    });
    mount();
    await waitFor(() => expect(bar().dataset.state).toBe("busy"));
    expect(screen.getAllByTestId("live-bar-item")).toHaveLength(1);
    expect(bar().textContent).toContain("Master working: Fix it");
    expect(bar().textContent).toContain("4m");
    expect(bar().textContent).not.toMatch(CODES);
  });

  it("says can't read for a source that did not answer, and never that nothing runs", async () => {
    core({ live: list([]), recent: list([]), rooms: { status: 500 } });
    mount();
    await waitFor(() => expect(screen.getByTestId("live-bar-unreadable-rooms").textContent).toBe("Can't read chat rooms"));
    expect(bar().dataset.state).toBe("unreadable");
    expect(screen.queryByTestId("live-bar-nothing")).toBeNull();
    expect(bar().textContent).not.toContain("Nothing running");
  });

  it("moves on a project-room frame without a reload, and reads nothing again without one", async () => {
    const world: World = { live: list([]), recent: list([]), rooms: turns([]) };
    const calls = core(world);
    const qc = client();
    mount(qc);
    await waitFor(() => expect(bar().dataset.state).toBe("quiet"));
    const liveReads = () => calls.filter((c) => c.path.includes("scope=live")).length;
    const roomReads = () => calls.filter((c) => c.path.endsWith("/support/turns")).length;
    expect(liveReads()).toBe(1);
    // no frame: nothing is read again, however long the page stays open
    await new Promise((r) => setTimeout(r, 400));
    expect(liveReads()).toBe(1);
    // a run is declared on an issue: core tells the project room
    world.live = list([run({ issue: { key: "ISS-7", title: "New", status: "in_progress" } })]);
    routeEvent({ event: "project.now.changed", data: { projectId: P, source: "runs" }, timestamp: minutesAgo(0) }, qc);
    await waitFor(() => expect(screen.getByRole("link", { name: "Build: New" })).toBeTruthy());
    expect(bar().dataset.state).toBe("busy");
    expect(liveReads()).toBe(2);
    // a member's message waits in a room: only the rooms are read again
    world.rooms = turns([{ roomId: "room-1", rid: "HELP", kind: "support", sessionId: null, state: "waiting", waiting: 2, waitingSince: minutesAgo(3), lastActivityAt: minutesAgo(0) }]);
    routeEvent({ event: "project.now.changed", data: { projectId: P, source: "rooms" }, timestamp: minutesAgo(0) }, qc);
    await waitFor(() => expect(bar().textContent).toContain("2 messages waiting"));
    // a room with no session opens its channel
    expect(screen.getAllByRole("link", { name: "2 messages waiting" })[0]?.getAttribute("href")).toBe("/projects/forge/channels/HELP");
    expect(roomReads()).toBe(2);
    expect(liveReads()).toBe(2);
  });
});

describe("the project bar names a run by its work (ISS-2094)", () => {
  it("names a run over several issues by their parent and counts the rest, each key a link in its hover", async () => {
    const parent = { key: "ISS-2094", title: "Masters keep working" };
    const work = [
      { key: "ISS-1994", title: "Heavy work off the request path", parent },
      { key: "ISS-1995", title: "One machine hold", parent },
      { key: "ISS-2028", title: "A gate before the land", parent: null },
    ];
    core({
      live: list(
        [run({ issue: { key: "ISS-1994", title: "Heavy work off the request path", status: "open" }, issues: work.map((w) => w.key), work })],
        master({ state: "in_pass", pass: { id: "p1", sessionId: "m1", verb: "dispatch", startedAt: minutesAgo(1), issueKey: "ISS-1995", trigger: "nudge" } }),
      ),
      recent: list([]),
      rooms: turns([]),
    });
    mount();
    const strip = await screen.findByRole("link", { name: "Master working: Masters keep working" });
    expect(strip.getAttribute("href")).toBe("/projects/forge/issues/ISS-2094");
    expect(screen.getAllByTestId("live-bar-item")).toHaveLength(1);
    expect(bar().textContent).toContain("+2 more");
    expect(bar().textContent).not.toMatch(CODES);
    await userEvent.setup().hover(strip);
    const links = [...(await card()).querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href")]);
    expect(links).toEqual(["ISS-2094", "ISS-1994", "ISS-1995", "ISS-2028"].map((k) => [k, `/projects/forge/issues/${k}`]));
    expect((await card()).textContent).toContain("One machine hold");
  });
});

describe("the project bar reads a run by its master's name for it (ISS-2094)", () => {
  it("says the name on a run's line and on the master's, its issues in the hover", async () => {
    const work = [
      { key: "ISS-1994", title: "Heavy work off the request path", parent: null },
      { key: "ISS-1995", title: "One machine hold", parent: null },
    ];
    core({
      live: list(
        [
          run({ id: "r1", name: "Room chat goes through the receiver", issues: work.map((w) => w.key), work }),
          run({ id: "r2", name: "Merge eight branches into dev", issue: { key: "ISS-5", title: "Fix it", status: "in_progress" } }),
        ],
        master({ state: "in_pass", pass: { id: "p1", sessionId: "m1", verb: "dispatch", startedAt: minutesAgo(1), issueKey: "ISS-1995", trigger: "nudge" } }),
      ),
      recent: list([]),
      rooms: turns([]),
    });
    mount();
    const strip = await screen.findByRole("link", { name: "Master working: Room chat goes through the receiver" });
    expect(await screen.findByRole("link", { name: "Build: Merge eight branches into dev" })).toBeInTheDocument();
    expect(bar().textContent).not.toContain("more");
    expect(bar().textContent).not.toMatch(CODES);
    await userEvent.setup().hover(strip);
    expect([...(await card()).querySelectorAll("a")].map((a) => a.textContent)).toEqual(["ISS-1994", "ISS-1995"]);
  });
});

describe("the project bar counts a leased build (ISS-1102)", () => {
  // ISS-1102 (QA on dev.577): a direct-mode master builds through its own subagents under an issue
  // lease, with no run record; the Issues header read "Nothing running" beside three rows "In progress ·
  // Build". Core serves those leased builds beside the runs, and the bar counts them as running.
  it("counts a leased build with no run as running, named as the master's, its codes in the hover", async () => {
    core({
      live: list([], master(), [leasedBuild(), leasedBuild({ issue: { key: "ISS-1100", title: "Owed checks wait a day", parent: null, status: "in_progress" }, stepStartedAt: minutesAgo(17), byMaster: false, holder: "someone-else" })]),
      recent: list([]),
      rooms: turns([]),
    });
    mount();
    await waitFor(() => expect(bar().dataset.state).toBe("busy"));
    expect(screen.queryByTestId("live-bar-nothing")).toBeNull();
    expect(screen.getAllByTestId("live-bar-item")).toHaveLength(2);
    const href = (name: string) => screen.getAllByRole("link", { name }).map((a) => a.getAttribute("href"));
    expect(href("Master · Build: The app shell loads slowly")).toContain("/projects/forge/issues/ISS-1070");
    expect(href("Build: Owed checks wait a day")).toContain("/projects/forge/issues/ISS-1100");
    expect(bar().textContent).toContain("34m");
    expect(bar().textContent).not.toMatch(CODES);
    expect(bar().textContent).not.toContain("forge-master-box");
    const [own] = screen.getAllByRole("link", { name: "Master · Build: The app shell loads slowly" });
    if (!own) throw new Error("no leased build link");
    await userEvent.setup().hover(own);
    expect((await card()).textContent).toBe("ISS-1070The app shell loads slowlybuild · forge-master-box");
  });

  it("says a leased build once when the master's pass names its issue", async () => {
    core({
      live: list([], master({ state: "in_pass", pass: { id: "p1", sessionId: "m1", verb: "dispatch", startedAt: minutesAgo(1), issueKey: "ISS-1070", trigger: "nudge" } }), [leasedBuild()]),
      recent: list([]),
      rooms: turns([]),
    });
    mount();
    await waitFor(() => expect(bar().dataset.state).toBe("busy"));
    expect(screen.getAllByTestId("live-bar-item")).toHaveLength(1);
    expect(bar().textContent).toContain("Master working: The app shell loads slowly");
    expect(bar().textContent).toContain("34m");
  });
});

describe("the bar above one issue (ISS-2096 c21)", () => {
  it("names that issue's work and release alone, and is absent where it has none", async () => {
    const world = () => ({
      live: list([
        run({}),
        run({ id: "r2", lane: "release", issue: null, issues: ["ISS-5"], release: { version: "1.4.0", stage: "deploy", verdict: null, attemptAt: null } }),
        run({ id: "r3", lane: "release", issue: null, issues: ["ISS-8"], release: { version: "0.82.0", stage: "deploy", verdict: null, attemptAt: null } }),
        run({ id: "r4", issue: { key: "ISS-8", title: "Someone else's", status: "in_progress" } }),
      ]),
      recent: list([]),
      rooms: turns([{ roomId: "room-1", rid: "GENERAL", kind: "support" as const, sessionId: null, state: "answering" as const, waiting: 0, waitingSince: null, lastActivityAt: minutesAgo(0) }]),
    });
    const above = (key: string) =>
      renderWithQuery(within(<LiveBar projectId={P} slug="forge" item={{ key, releaseRunId: null, version: null }} />), client());
    core(world());
    above("ISS-5");
    await waitFor(() => expect(screen.getAllByTestId("live-bar-item")).toHaveLength(2));
    expect(bar().textContent).toContain("Releasing 1.4.0");
    expect(bar().textContent).not.toContain("0.82.0");
    expect(bar().textContent).not.toContain("Someone else's");
    expect(bar().textContent).not.toContain("Bot answering");
    cleanup();
    const calls = core(world());
    above("ISS-9");
    await waitFor(() => expect(calls.length).toBeGreaterThanOrEqual(3));
    await waitFor(() => expect(screen.queryByTestId("live-bar")).toBeNull());
  });
});

describe("the project bar reads the project's boxes as the Boxes page counts them (ISS-2284 c122)", () => {
  const boxChanged = (boxId: string, state: BoxRecord["state"]) =>
    ({ event: "box.changed", data: { boxId, projectId: P, issueId: null, state, holder: null, actSeq: null, at: minutesAgo(0) }, timestamp: minutesAgo(0) }) as const;
  const ofState = (states: BoxRecord["state"][]): BoxRecord[] => {
    const [held, agent] = projectBoxes(Date.now(), true).filter((b) => b.id === BOX.held || b.id === BOX.admin);
    return states.map((state, i) => ({ ...(i === 0 ? held : agent), id: `b0c0000${i}-0000-4000-8000-000000000001`, projectId: P, state }));
  };

  it("names one running and one held box, never saying nothing runs, and moves on the box frame", async () => {
    const world: World = { live: list([]), recent: list([]), rooms: turns([]), boxes: ofState(["person", "agent", "closed"]) };
    core(world);
    const qc = client();
    mount(qc);
    await waitFor(() => expect(screen.getByRole("link", { name: "2 boxes running · 1 held" })).toBeTruthy());
    expect(bar().dataset.state).toBe("busy");
    expect(bar().textContent).not.toContain("Nothing running");
    world.boxes = ofState(["person"]);
    routeEvent(boxChanged("b0c00001-0000-4000-8000-000000000001", "closed"), qc);
    await waitFor(() => expect(screen.getByRole("link", { name: "Box held" })).toBeTruthy());
    world.boxes = ofState(["closed"]);
    routeEvent(boxChanged("b0c00000-0000-4000-8000-000000000001", "closed"), qc);
    await waitFor(() => expect(bar().dataset.state).toBe("quiet"));
  });
});
