// A server's page (REQ-126 BC-15; ui-copy-rule): it opens on a few figures and the newest events, one
// line each (what, who, when, how it ended); who approved it, the result, what changed and the rest open
// in a drawer. Commands and scoped credentials are one list, newest first, nothing inlined.

import type { ServerCommandView } from "@forge/contracts/servers";
import { useState } from "react";
import { Button, EmptyState, ExpandRow, ExpandRows, PageTitle, Property, PropertyList, SectionTitle, StatCell, StatRow, ToneBadge } from "@/design";
import { QueryBoundary } from "@/lib/api/query-boundary";
import { useCopy } from "@/lib/i18n/interface-language";
import type { Copy, ProductCopyKey } from "@/lib/i18n/product-copy";
import { Link } from "@/lib/navigation/router";
import { serversApi } from "../api";
import { useServerCommands, useServerGrants, useServerMembers, useServerMetrics } from "../hooks";
import { ServerSessions } from "./server-sessions";
import { changeLines, figuresOf, type HistoryRow, historyOf, RECENT_ROWS } from "../history";

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
/** The figure's short form: no year, so a cell never wraps. */
const shortWhen = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const percent = (n: number | null) => (n === null ? "-" : `${n}%`);
const words = (t: Copy, family: "state" | "what", value: string) => t(`servers.${family}.${value}` as ProductCopyKey);
/** An Auto run is no person's approval: its badge says Auto, not Approved. */
const stateOf = (row: HistoryRow) => (row.mode === "auto" && row.state === "approved" ? "auto" : row.state);
const fieldWord = (t: Copy, key: string) => (FIELD_KEYS.has(key) ? t(`servers.field.${key}` as ProductCopyKey) : KEY_WORDS(key));
const FIELD_KEYS: ReadonlySet<string> = new Set(["approverIds", "standing", "envNames", "image", "replicas", "command"]);
const KEY_WORDS = (k: string) => k.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[._]/g, " ").toLowerCase().replace(/^./, (c) => c.toUpperCase());

/** Before or after, one line a key, ids read as names; a key with no copy reads as its own words. */
function Changes({ of, names }: { of: Record<string, unknown>; names: ReadonlyMap<string, string> }) {
  const t = useCopy();
  return (
    <span className="grid min-w-0 gap-0.5">
      {changeLines(of, names, t("servers.detail.none"), t("servers.unknown")).map((l) => (
        <span key={l.key} className="min-w-0 break-words">
          <span className="text-subtle">{fieldWord(t, l.key)}: </span>
          {l.value}
        </span>
      ))}
    </span>
  );
}

const environmentWord = (t: ReturnType<typeof useCopy>, of: NonNullable<HistoryRow["environment"]>): string =>
  of.service === "unknown" ? t("servers.env.unknown", { env: of.machine }) : of.service;

function Detail({ row, names }: { row: HistoryRow; names: ReadonlyMap<string, string> }) {
  const t = useCopy();
  return (
    <PropertyList testId="server-event-detail">
      <Property label={t("servers.detail.who")}>{row.who || t("servers.unknown")}</Property>
      <Property label={t("servers.detail.when")}>{when(row.at)}</Property>
      {row.service ? <Property label={t("servers.detail.service")}>{row.service}</Property> : null}
      {row.environment ? <Property label={t("servers.detail.environment")}>{environmentWord(t, row.environment)}</Property> : null}
      <Property label={t("servers.detail.state")}>{words(t, "state", stateOf(row))}</Property>
      {row.tokenGrant ? <Property label={t("servers.detail.tokenGrant")}><span className="min-w-0 break-words" data-testid="token-grant">{words(t, "what", row.tokenGrant.kind)} · {row.tokenGrant.who}{row.tokenGrant.apps.length ? ` · ${row.tokenGrant.apps.join(", ")}` : ""} · {when(row.tokenGrant.at)}</span></Property> : null}
      {row.mode ? <Property label={t("servers.detail.mode")}>{t(`servers.mode.${row.mode}` as ProductCopyKey)}</Property> : null}
      {row.approver ? <Property label={t(row.state === "rejected" ? "servers.detail.rejector" : "servers.detail.approver")}>{row.approver}</Property> : null}
      {row.expiresAt ? <Property label={t("servers.detail.expires")}>{when(row.expiresAt)}</Property> : null}
      {row.certificate ? (
        <Property label={t("servers.detail.certificate")}>
          <pre className="min-w-0 max-w-full select-all whitespace-pre-wrap break-all font-mono text-12">{row.certificate}</pre>
        </Property>
      ) : null}
      {row.ordered ? <Property label={t("servers.detail.command")}><pre className="min-w-0 max-w-full whitespace-pre-wrap break-all font-mono text-12" data-testid="ordered-command">{row.ordered}</pre></Property> : null}
      {row.result ? (
        <Property label={t("servers.detail.result")}><span className="min-w-0 whitespace-pre-wrap break-words">{row.result}</span></Property>
      ) : row.state === "rejected" ? (
        <Property label={t("servers.detail.result")}>{t("servers.detail.notRun")}</Property>
      ) : null}
      {row.note ? <Property label={t("servers.detail.note")}><span className="min-w-0 break-words">{row.note}</span></Property> : null}
      {row.before ? (
        <Property label={t("servers.detail.before")}>
          <Changes of={row.before} names={names} />
        </Property>
      ) : null}
      {row.after ? (
        <Property label={t("servers.detail.after")}>
          <Changes of={row.after} names={names} />
        </Property>
      ) : null}
      {row.unrecorded ? <Property label={t("servers.detail.changes")}><span data-testid="not-recorded">{t("servers.detail.notRecorded")}</span></Property> : null}
    </PropertyList>
  );
}

function Line({ row, names }: { row: HistoryRow; names: ReadonlyMap<string, string> }) {
  const t = useCopy();
  const head = (
    <>
      <span className="min-w-0 truncate text-14 font-medium">
        {words(t, "what", row.what)}
        {row.service ? <span className="text-muted"> · {row.service}</span> : null}
        {row.environment ? <span className="text-muted"> · {environmentWord(t, row.environment)}</span> : null}
      </span>
      <span className="min-w-0 flex-1 truncate text-12 text-subtle">
        {row.who || t("servers.unknown")}
        {row.agency === "agent" ? ` · ${t("servers.agent")}` : ""} · {when(row.at)}
      </span>
    </>
  );
  return (
    <ExpandRow id={row.key} head={head} title={<span className="min-w-0 truncate">{words(t, "what", row.what)}</span>} trail={<ToneBadge tone={row.tone} label={words(t, "state", stateOf(row))} title={stateOf(row)} />} testId="server-event">
      <Detail row={row} names={names} />
    </ExpandRow>
  );
}

export function ServerHistoryScreen({ projectId, slug, server }: { projectId: string; slug: string; server: string }) {
  const t = useCopy();
  const [all, setAll] = useState(false);
  // older pages, read on demand after the first: `older` follows `cursor`, the newest page is the query's
  const [older, setOlder] = useState<{ rows: ServerCommandView[]; cursor: string | null } | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const commands = useServerCommands(projectId, server);
  const grants = useServerGrants(projectId);
  const members = useServerMembers(projectId);
  const names = new Map((members.data ?? []).map((m) => [m.userId, m.displayName ?? m.email]));
  const read = useServerMetrics(projectId, server).data;
  const readings = read?.metrics ?? null;
  const why = read?.reason ? t(`servers.metric.${read.reason}` as ProductCopyKey) : null;
  // a refused credential reads as lost permission, never as a figure the machine lacks (BC-11)
  const unread = readings?.unreadable
    ? t(readings.unreadable.kind === "permission_lost" ? "servers.metric.lost" : "servers.metric.down")
    : null;
  const readTone = unread ? "err" : undefined;
  const query = { isLoading: commands.isLoading || grants.isLoading, isError: commands.isError || grants.isError, error: commands.error ?? grants.error, data: commands.data && grants.data ? { commands: [...commands.data.commands, ...(older?.rows.filter((o) => !commands.data?.commands.some((c) => c.id === o.id)) ?? [])], grants: grants.data.grants } : undefined, refetch: () => Promise.all([commands.refetch(), grants.refetch()]) };
  return (
    <div className="grid min-h-full content-start bg-app" data-testid="server-history">
      <PageTitle>{server}</PageTitle>
      <div className="flex items-center justify-between gap-3 px-5 pb-1 text-13 max-md:px-3">
        <Link href={`/projects/${slug}/servers`} className="text-link">
          {t("servers.back")}
        </Link>
        <Link href={`/projects/${slug}/servers/${encodeURIComponent(server)}/root`} className="text-link" data-testid="ask-root">
          {t("servers.root.ask")}
        </Link>
      </div>
      <QueryBoundary query={query} loadingLabel={t("servers.loading")} height="40vh">
        {(d) => {
          const rows = historyOf(server, d.commands, d.grants);
          const f = figuresOf(rows);
          const shown = all ? rows : rows.slice(0, RECENT_ROWS);
          const cursor = older ? older.cursor : (commands.data?.nextCursor ?? null);
          const loadOlder = () => {
            if (!cursor) return;
            setLoadingOlder(true);
            serversApi
              .commands(projectId, server, cursor)
              .then((page) => setOlder((o) => ({ rows: [...(o?.rows ?? []), ...page.commands], cursor: page.nextCursor })))
              .catch(() => undefined)
              .finally(() => setLoadingOlder(false));
          };
          return (
            <>
              {why ? (
                <p className="px-5 pt-3 text-13 text-subtle max-md:px-3" data-testid="server-metrics-reason" title={read?.owed}>
                  {why}
                </p>
              ) : null}
              {readings ? (
                <StatRow cells={3}>
                  <StatCell label={t("servers.metric.cpu")} value={unread ?? percent(readings.cpu)} tone={readTone} />
                  <StatCell label={t("servers.metric.memory")} value={unread ?? percent(readings.memory)} tone={readTone} />
                  <StatCell label={t("servers.metric.disk")} value={unread ?? percent(readings.disk)} tone={readTone} />
                </StatRow>
              ) : null}
              <StatRow cells={5}>
                <StatCell label={t("servers.stat.total")} value={f.total} />
                <StatCell label={t("servers.stat.waiting")} value={f.waiting} tone={f.waiting ? "you" : undefined} />
                <StatCell label={t("servers.stat.failed")} value={f.failed} tone={f.failed ? "err" : undefined} />
                <StatCell label={t("servers.stat.open")} value={f.open} />
                <StatCell label={t("servers.stat.last")} value={f.last ? <span className="whitespace-nowrap text-16">{shortWhen(f.last)}</span> : "-"} />
              </StatRow>
              <div className="px-5 pt-4 max-md:px-3">
                <SectionTitle>{t("servers.sessions")}</SectionTitle>
              </div>
              <ServerSessions projectId={projectId} server={server} />
              {rows.length === 0 ? (
                <div className="px-5 py-10">
                  <EmptyState message={t("servers.history.empty")} />
                </div>
              ) : (
                <>
                  <ExpandRows label={t("servers.history")} testId="server-events">
                    {shown.map((r) => (
                      <Line key={r.key} row={r} names={names} />
                    ))}
                  </ExpandRows>
                  {rows.length > shown.length ? (
                    <div className="px-5 py-3">
                      <Button variant="ghost" onClick={() => setAll(true)}>
                        {t("servers.history.more", { n: rows.length })}
                      </Button>
                    </div>
                  ) : null}
                  {all && cursor ? (
                    <div className="px-5 py-3">
                      <Button variant="ghost" disabled={loadingOlder} onClick={loadOlder} data-testid="server-history-older">
                        {t("servers.history.older")}
                      </Button>
                    </div>
                  ) : null}
                </>
              )}
            </>
          );
        }}
      </QueryBoundary>
    </div>
  );
}
