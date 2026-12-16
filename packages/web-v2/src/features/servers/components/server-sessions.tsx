// A machine's recorded sessions (REQ-126 BC-15; ui-copy-rule): one line each (kind, who, when, state);
// what was typed and what came back opens in a drawer, read only once its line is opened, already
// scrubbed of secrets by core before it was stored.

import { useState } from "react";
import { Button, EmptyState, ExpandRow, ExpandRows, Property, PropertyList, ToneBadge } from "@/design";
import { QueryBoundary } from "@/lib/api/query-boundary";
import { useCopy } from "@/lib/i18n/interface-language";
import type { ProductCopyKey } from "@/lib/i18n/product-copy";
import { RECENT_SESSIONS, type SessionRow, sessionRowsOf } from "../session-rows";
import { useServerSession, useServerSessions } from "../hooks";

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

function Entries({ projectId, row }: { projectId: string; row: SessionRow }) {
  const t = useCopy();
  const q = useServerSession(projectId, row.id);
  return (
    <QueryBoundary query={q} loadingLabel={t("servers.loading")} height="inline">
      {(d) => (
        <>
          <PropertyList testId="server-session-detail">
            <Property label={t("servers.detail.who")}>{d.session.actor.name}</Property>
            <Property label={t("servers.session.started")}>{when(d.session.startedAt)}</Property>
            {d.session.endedAt ? <Property label={t("servers.session.ended")}>{when(d.session.endedAt)}</Property> : null}
            {d.session.endReason ? <Property label={t("servers.session.reason")}><span className="min-w-0 break-words">{d.session.endReason}</span></Property> : null}
          </PropertyList>
          {d.entries.length === 0 ? (
            <div className="py-6">
              <EmptyState message={t("servers.session.noEntries")} />
            </div>
          ) : (
            <ol className="mt-3 grid gap-1" data-testid="server-session-entries">
              {d.entries.map((e) => (
                <li key={e.seq} data-kind={e.kind} className="min-w-0">
                  <span className="text-12 text-subtle">{t(`servers.session.${e.kind}` as ProductCopyKey)}</span>
                  <pre className="min-w-0 max-w-full whitespace-pre-wrap break-all font-mono text-12">{e.text}</pre>
                </li>
              ))}
            </ol>
          )}
        </>
      )}
    </QueryBoundary>
  );
}

export function ServerSessions({ projectId, server }: { projectId: string; server: string }) {
  const t = useCopy();
  const [all, setAll] = useState(false);
  const q = useServerSessions(projectId, server);
  return (
    <QueryBoundary query={q} loadingLabel={t("servers.loading")} height="inline">
      {(d) => {
        const rows = sessionRowsOf(server, d.sessions);
        const shown = all ? rows : rows.slice(0, RECENT_SESSIONS);
        if (rows.length === 0) {
          return (
            <p className="px-5 py-2 text-13 text-subtle max-md:px-3" data-testid="server-sessions-empty">
              {t("servers.sessions.empty")}
            </p>
          );
        }
        return (
          <>
            <ExpandRows label={t("servers.sessions")} testId="server-sessions">
              {shown.map((r) => (
                <ExpandRow
                  key={r.id}
                  id={r.id}
                  testId="server-session"
                  head={
                    <>
                      <span className="min-w-0 truncate text-14 font-medium">{t(`servers.session.${r.level}` as ProductCopyKey)}</span>
                      <span className="min-w-0 flex-1 truncate text-12 text-subtle">
                        {r.who} · {when(r.at)} · {t("servers.session.entries", { n: r.entries })}
                      </span>
                    </>
                  }
                  trail={<ToneBadge tone={r.tone} label={t(`servers.session.${r.state}` as ProductCopyKey)} title={r.state} />}
                >
                  <Entries projectId={projectId} row={r} />
                </ExpandRow>
              ))}
            </ExpandRows>
            {rows.length > shown.length ? (
              <div className="px-5 py-3">
                <Button variant="ghost" onClick={() => setAll(true)}>
                  {t("servers.sessions.more", { n: rows.length })}
                </Button>
              </div>
            ) : null}
          </>
        );
      }}
    </QueryBoundary>
  );
}
