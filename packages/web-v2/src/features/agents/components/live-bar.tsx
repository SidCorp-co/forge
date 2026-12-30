// The bar on every project page that says what runs on the project now (REQ-15 BC-10, ISS-856): the
// master, the runs and jobs in flight, releases and deploys, and the support rooms' turns, one line
// collapsed and a short flat list open, each item a link. A build a lease holds with no run over it
// (a direct-mode master's, ISS-1102) is running too, said as the master's where core says it is. It reads the run standing and the rooms'
// turns once and again only when a project-room frame says they moved; it never polls. Its face is
// plain words in the person's language (ISS-864, `ui-copy-rule` 10): an issue's title, never its key;
// keys, room ids, steps and boxes sit behind each item's hover, a run's listing every issue it carries.
import { type UseQueryResult, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { LiveDot, Tooltip, useNow } from "@/design";
import { formatClock, formatElapsed } from "@/lib/i18n/format";
import { useCopy, useInterfaceLanguage, useLabel } from "@/lib/i18n/interface-language";
import type { Copy } from "@/lib/i18n/product-copy";
import { said } from "@/lib/i18n/said";
import { Link } from "@/lib/navigation/router";
import type { SupportRoomTurn } from "@forge/contracts/project-now";
import { type RunWorkIssue, runWorkName } from "@forge/contracts/run-work";
import { boxesPageHref, useProjectBoxes } from "@/features/boxes";
import { RunWorkLine } from "@/features/run-control";
import { masterHref, runHref } from "@/lib/routes/agents";
import { sessionHref } from "@/lib/routes/automation";
import { issueHref } from "@/lib/routes/issues";
import { releaseHref } from "@/lib/routes/releases";
import { projectRoom } from "@/lib/ws/rooms";
import { useRoom } from "@/lib/ws/use-room";
import { type ItemScope, itemNow, type NowItem, type ProjectNow, projectNowOf, type Read } from "../now";
import { nowQueries } from "../queries";
import type { RunLeasedBuild, RunStanding } from "../types";

/** How many items the collapsed line names before it counts the rest. */
const LINE_ITEMS = 3;
/** Elapsed times move by the minute; the clock is local and reads nothing. */
const TICK_MS = 30_000;

const readOfQuery = <T,>(q: UseQueryResult<T>): Read<T> =>
  q.isError ? { state: "unreadable" } : q.data === undefined ? { state: "loading" } : { state: "read", data: q.data };

const channelHref = (slug: string, rid: string) => `/projects/${encodeURIComponent(slug)}/channels/${encodeURIComponent(rid)}`;

/** A room entry opens the session answering the room, where its turns are watched live (ISS-941); its channel where it has none. */
const roomHref = (slug: string, room: SupportRoomTurn | undefined) =>
  room?.sessionId ? sessionHref(slug, room.sessionId) : channelHref(slug, room?.rid ?? "");

/** The identifiers an item keeps off its face, for its tooltip. */
const tipOf = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(" · ");

interface Row {
  key: string;
  text: string;
  name?: string | null;
  work?: readonly RunWorkIssue[];
  requirements?: readonly string[];
  href: string;
  tip: string;
  since: string | null;
}

type Language = ReturnType<typeof useInterfaceLanguage>;
type Label = ReturnType<typeof useLabel>;

function runRow(r: RunStanding, t: Copy, label: Label, language: Language, slug: string): Row {
  const named = runWorkName(r.work);
  const title = r.name ?? named?.title ?? said(r.says.title, language);
  const step = r.step.source === "work_state" ? label("workStep", r.step.step) : null;
  return {
    key: r.id,
    text: step ? t("agents.now.run", { step, title }) : title,
    name: r.name,
    work: r.work,
    requirements: r.requirements,
    href: named ? issueHref(slug, named.key) : runHref(slug, r.id),
    tip: tipOf(r.step.step, r.device?.name),
    since: r.startedAt,
  };
}

function leasedRow(b: RunLeasedBuild, t: Copy, label: Label, slug: string): Row {
  const work = [b.issue];
  const named = runWorkName(work) ?? b.issue;
  const title = named.title;
  const step = b.step ? label("workStep", b.step) : null;
  const text = b.byMaster
    ? step
      ? t("agents.now.leased.master", { step, title })
      : t("agents.now.leased.masterAny", { title })
    : step
      ? t("agents.now.run", { step, title })
      : title;
  return { key: `leased:${b.issue.key}`, text, work, href: issueHref(slug, named.key), tip: tipOf(b.step, b.holder), since: b.stepStartedAt };
}

type MasterItem = Extract<NowItem, { kind: "master" }>;

function boxesText({ running, held }: Extract<NowItem, { kind: "boxes" }>, t: Copy): string {
  if (running === 1) return held === 1 ? t("agents.now.boxHeld") : t("agents.now.box");
  return held > 0 ? t("agents.now.boxesHeld", { n: running, held }) : t("agents.now.boxes", { n: running });
}

/** The master's line, carrying the step, box and start of the run or leased build on its issue. */
function masterRow(item: MasterItem, folded: NowItem | undefined, t: Copy, slug: string): Row {
  const fold = folded?.kind === "run" ? folded.run : null;
  const lease = folded?.kind === "leased" ? folded.build : null;
  const work = fold?.work ?? (lease ? [lease.issue] : undefined);
  const named = runWorkName(work);
  const title = fold?.name ?? named?.title ?? item.issue?.title ?? null;
  const key = named?.key ?? item.issue?.key ?? null;
  return {
    key: "master",
    text: item.word === "working" && title ? t("agents.now.master.on", { title }) : t(`agents.now.master.${item.word}`),
    ...(work ? { work, name: fold?.name ?? null } : {}),
    href: key ? issueHref(slug, key) : masterHref(slug),
    tip: tipOf(work ? null : item.issue?.key, fold?.step.step ?? lease?.step, fold?.device?.name ?? lease?.holder ?? item.box),
    since: fold?.startedAt ?? lease?.stepStartedAt ?? null,
  };
}

function rowsOf(now: ProjectNow, t: Copy, label: Label, language: Language, slug: string): Row[] {
  const master = now.items.find((i) => i.kind === "master");
  const masterKey = master?.issue?.key ?? null;
  // a run or a leased build on the issue the master works is the master's work: said once, on the master's line
  const folded = now.items.find(
    (i) => masterKey !== null && ((i.kind === "run" && i.run.issues.includes(masterKey)) || (i.kind === "leased" && i.build.issue.key === masterKey)),
  );
  const rowOf = (item: NowItem): Row | null => {
    switch (item.kind) {
      case "master":
        return item.word === "idle" ? null : masterRow(item, folded, t, slug);
      case "run":
        return item === folded ? null : runRow(item.run, t, label, language, slug);
      case "leased":
        return item === folded ? null : leasedRow(item.build, t, label, slug);
      case "release": {
        const r = item.run;
        const version = r.release?.version ?? null;
        return {
          key: r.id,
          text: version ? t("agents.now.releasing", { v: version }) : t("agents.now.releasingAny"),
          href: version ? releaseHref(slug, version) : runHref(slug, r.id),
          tip: tipOf(r.release?.stage ?? r.step.step, r.device?.name),
          since: r.startedAt,
        };
      }
      case "deploy": {
        const r = item.run;
        const lock = r.deployLocks[0];
        return {
          key: r.id,
          text: lock ? t("agents.now.deploying", { env: lock.environment }) : t("agents.now.deployingAny"),
          href: runHref(slug, r.id),
          tip: tipOf(lock?.subject, r.device?.name),
          since: r.startedAt,
        };
      }
      case "answering":
        return {
          key: "answering",
          text: item.rooms.length === 1 ? t("agents.now.answering") : t("agents.now.answeringIn", { n: item.rooms.length }),
          href: roomHref(slug, item.rooms[0]),
          tip: tipOf(...item.rooms.map((r) => r.rid)),
          since: null,
        };
      case "boxes":
        return { key: "boxes", text: boxesText(item, t), href: boxesPageHref(slug, item.first), tip: "", since: null };
      case "waiting":
        return {
          key: "waiting",
          text: item.messages === 1 ? t("agents.now.waitingOne") : t("agents.now.waiting", { n: item.messages }),
          href: roomHref(slug, item.rooms[0]),
          tip: tipOf(...item.rooms.map((r) => r.rid)),
          since: item.since,
        };
    }
  };
  return now.items.map(rowOf).filter((r): r is Row => r !== null);
}

// an item, the tooltip wrapping its link and the link are bounded by the bar, never by their text: a
// long issue title at phone width truncates inside the screen instead of pushing every page sideways
function RowLine({ row, at, slug }: { row: Row; at: number; slug: string }) {
  const language = useInterfaceLanguage();
  const link = (
    <Link href={row.href} className="block min-w-0 max-w-full truncate font-medium text-link hover:underline sm:max-w-md">
      {row.text}
    </Link>
  );
  return (
    <>
      {row.work?.length || row.requirements?.length ? (
        <RunWorkLine name={row.name} work={row.work} requirements={row.requirements} slug={slug} otherwise={row.text} note={row.tip}>
          {() => link}
        </RunWorkLine>
      ) : row.tip ? (
        <Tooltip label={row.tip} className="min-w-0 max-w-full">
          {link}
        </Tooltip>
      ) : (
        link
      )}
      {row.since ? <span className="shrink-0 text-muted tabular-nums">{formatElapsed(at - Date.parse(row.since), language)}</span> : null}
    </>
  );
}

export function LiveBar({ projectId, slug, item }: { projectId: string; slug: string; item?: ItemScope | null }) {
  const t = useCopy();
  const language = useInterfaceLanguage();
  const [open, setOpen] = useState(false);
  const at = useNow(TICK_MS);
  useRoom(projectRoom(projectId));
  const live = useQuery(nowQueries.live(projectId));
  const recent = useQuery(nowQueries.recent(projectId));
  const rooms = useQuery(nowQueries.rooms(projectId));
  const boxes = useProjectBoxes(projectId);
  const whole = projectNowOf(readOfQuery(live), readOfQuery(recent), readOfQuery(rooms), readOfQuery(boxes));
  const now = item ? itemNow(whole, item) : whole;
  const label = useLabel();
  const rows = rowsOf(now, t, label, language, slug);
  const quiet = !now.busy && !now.loading && now.unreadable.length === 0;
  const line = rows.slice(0, LINE_ITEMS);
  const rest = rows.length - line.length;
  if (item === null || (item && rows.length === 0 && now.unreadable.length === 0)) return null;
  return (
    <section
      aria-label={t("agents.now.region")}
      data-testid="live-bar"
      data-state={now.unreadable.length > 0 ? "unreadable" : now.loading ? "loading" : quiet ? "quiet" : "busy"}
      className="sticky top-0 z-20 border-b border-line bg-app text-12"
    >
      <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-1">
        <LiveDot state={now.busy ? "live" : "offline"} />
        {now.unreadable.map((source) => (
          <span key={source} data-testid={`live-bar-unreadable-${source}`} className="text-danger">
            {t(`agents.now.cantRead.${source}`)}
          </span>
        ))}
        {now.loading && now.unreadable.length === 0 ? <span className="text-muted">{t("agents.now.reading")}</span> : null}
        {quiet ? (
          <span data-testid="live-bar-nothing">
            {t("agents.now.nothing")} ·{" "}
            <span className="text-muted">
              {now.lastActivityAt ? t("agents.now.lastActivity", { at: formatClock(now.lastActivityAt, language) }) : t("agents.now.noActivity")}
            </span>
          </span>
        ) : null}
        {line.map((row) => (
          <span key={row.key} className="inline-flex min-w-0 max-w-full items-center gap-1.5" data-testid="live-bar-item">
            <RowLine row={row} at={at} slug={slug} />
          </span>
        ))}
        {rest > 0 ? <span className="text-muted">{t("agents.now.more", { n: rest })}</span> : null}
        {rows.length > LINE_ITEMS ? (
          <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="ml-auto text-muted hover:underline">
            {open ? t("agents.now.collapse") : t("agents.now.expand")}
          </button>
        ) : null}
      </div>
      {open ? (
        <ul data-testid="live-bar-list" className="border-t border-line px-4 py-1">
          {rows.map((row) => (
            <li key={row.key} className="flex min-w-0 items-center gap-x-3 py-0.5">
              <RowLine row={row} at={at} slug={slug} />
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
