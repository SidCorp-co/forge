// What runs on a project now, as the project bar draws it (REQ-15 BC-10): read from the run standing
// with its master and the leased builds no run covers beside it (ISS-1102), from each support room's
// turn, and from the boxes counted as the Boxes page counts them (ISS-2284), and derived into nothing core did not say. A source that did not answer is named unreadable, never read as idle (VISION: state-never-lies).
import type { BoxRecord } from "@forge/contracts/boxes";
import type { SupportRoomTurn, SupportTurnsView } from "@forge/contracts/project-now";
import { boxFigures } from "@/features/boxes";
import type { MasterStanding, RunLeasedBuild, RunStanding, RunStandingList } from "./types";

/** How the bar names the master: present or absent, working or idle. */
export type MasterWord = "working" | "idle" | "waiting" | "silent" | "absent";

const MASTER_WORD: Record<MasterStanding["state"], MasterWord> = {
  in_pass: "working",
  // no pass is open, and its pane works: somebody drives it by hand
  busy: "working",
  // no pass is open: its runs are listed on their own
  runs_out: "idle",
  idle: "idle",
  waiting_person: "waiting",
  silent: "silent",
  none: "absent",
};

export type NowItem =
  | { kind: "master"; word: MasterWord; issue: { key: string; title: string | null } | null; box: string | null }
  | { kind: "run"; run: RunStanding }
  /** An issue a live lease holds with no run over it: a direct-mode build (`runs/leased-builds.ts`). */
  | { kind: "leased"; build: RunLeasedBuild }
  | { kind: "release"; run: RunStanding }
  | { kind: "deploy"; run: RunStanding }
  /** The rooms whose bot is answering, or whose members wait on it: one item each, the fact said once (ISS-864). */
  | { kind: "answering"; rooms: SupportRoomTurn[] }
  | { kind: "waiting"; rooms: SupportRoomTurn[]; messages: number; since: string | null }
  | { kind: "boxes"; running: number; held: number; first: string };

/** A read as the bar holds it: still loading, failed, or its answer. */
export type Read<T> = { state: "loading" } | { state: "unreadable" } | { state: "read"; data: T };

export type NowSource = "runs" | "rooms" | "boxes";

export interface ProjectNow {
  items: NowItem[];
  /** Sources that did not answer; the bar says so for each, and never says nothing runs while one stands. */
  unreadable: NowSource[];
  loading: boolean;
  /** Something moves: a run, a leased build, a working or waiting master, a room answering or waited on. */
  busy: boolean;
  /** The newest instant anything finished or moved, for the line that says nothing runs. */
  lastActivityAt: string | null;
}

const laneKind = (r: RunStanding): "run" | "release" | "deploy" =>
  r.lane === "release" ? "release" : r.lane === "deploy" ? "deploy" : "run";

const newest = (instants: (string | null | undefined)[]): string | null =>
  instants.reduce<string | null>((best, at) => (at && (!best || Date.parse(at) > Date.parse(best)) ? at : best), null);

const oldest = (instants: (string | null)[]): string | null =>
  instants.reduce<string | null>((best, at) => (at && (!best || Date.parse(at) < Date.parse(best)) ? at : best), null);

export interface ItemScope {
  key: string;
  releaseRunId: string | null;
  version: string | null;
}

function ofItem(i: NowItem, item: ItemScope): boolean {
  switch (i.kind) {
    case "master":
      return i.issue?.key === item.key;
    case "run":
    case "deploy":
      return i.run.issue?.key === item.key || i.run.issues.includes(item.key);
    case "release":
      return i.run.id === item.releaseRunId || (item.version !== null && i.run.release?.version === item.version) || i.run.issues.includes(item.key);
    case "leased":
      return i.build.issue.key === item.key;
    default:
      return false;
  }
}

export function itemNow(now: ProjectNow, item: ItemScope): ProjectNow {
  const items = now.items.filter((i) => ofItem(i, item));
  return { ...now, items, busy: items.some((i) => i.kind !== "master" || i.word === "working" || i.word === "waiting") };
}

export function projectNowOf(
  live: Read<RunStandingList>,
  recent: Read<RunStandingList>,
  rooms: Read<SupportTurnsView>,
  boxes: Read<readonly BoxRecord[]>,
): ProjectNow {
  const items: NowItem[] = [];
  const unreadable: NowSource[] = [];
  if (live.state === "read") {
    const m = live.data.master;
    const key = m.pass?.issueKey ?? null;
    const title =
      m.passIssueTitle ?? live.data.items.find((r) => r.issue?.key === key)?.issue?.title ?? live.data.leased.find((b) => b.issue.key === key)?.issue.title ?? null;
    items.push({ kind: "master", word: MASTER_WORD[m.state], issue: key ? { key, title } : null, box: m.device?.name ?? null });
    for (const run of live.data.items) items.push({ kind: laneKind(run), run });
    for (const build of live.data.leased) items.push({ kind: "leased", build });
  } else if (live.state === "unreadable") unreadable.push("runs");
  if (rooms.state === "read") {
    const answering = rooms.data.rooms.filter((r) => r.state === "answering");
    const waiting = rooms.data.rooms.filter((r) => r.state === "waiting");
    if (answering.length > 0) items.push({ kind: "answering", rooms: answering });
    if (waiting.length > 0) {
      const messages = waiting.reduce((n, r) => n + r.waiting, 0);
      items.push({ kind: "waiting", rooms: waiting, messages, since: oldest(waiting.map((r) => r.waitingSince)) });
    }
  } else if (rooms.state === "unreadable") unreadable.push("rooms");
  if (boxes.state === "read") {
    const { running, held } = boxFigures(boxes.data);
    const first = boxes.data.find((b) => b.state === "person") ?? boxes.data.find((b) => b.state === "agent" || b.state === "warm");
    if (running > 0 && first) items.push({ kind: "boxes", running, held, first: first.id });
  } else if (boxes.state === "unreadable") unreadable.push("boxes");
  const busy = items.some((i) => i.kind !== "master" || i.word === "working" || i.word === "waiting");
  const finished = recent.state === "read" ? recent.data.items.map((r) => r.finishedAt) : [];
  const lastPass = live.state === "read" ? [live.data.master.lastPass?.endedAt] : [];
  const roomActs = rooms.state === "read" ? rooms.data.rooms.map((r) => r.lastActivityAt) : [];
  return {
    items,
    unreadable,
    loading: live.state === "loading" || rooms.state === "loading" || boxes.state === "loading",
    busy,
    lastActivityAt: newest([...finished, ...lastPass, ...roomActs]),
  };
}
