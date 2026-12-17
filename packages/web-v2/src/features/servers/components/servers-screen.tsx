// A project's servers (REQ-126): each machine one line, its project and environment; a line opens the
// machine's history page.

import { EmptyState, PageTitle, RowItem, RowList, ToneBadge } from "@/design";
import { QueryBoundary } from "@/lib/api/query-boundary";
import { useCopy } from "@/lib/i18n/interface-language";
import { useServers } from "../hooks";
import { DefaultApproval } from "./default-approval";

export function ServersScreen({ projectId, slug }: { projectId: string; slug: string }) {
  const t = useCopy();
  const q = useServers(projectId);
  return (
    <div className="grid min-h-full content-start bg-app" data-testid="servers">
      <PageTitle>{t("servers.title")}</PageTitle>
      <QueryBoundary query={q} loadingLabel={t("servers.loading")} height="40vh">
        {(d) =>
          d.servers.length === 0 ? (
            <div className="px-5 py-10">
              <EmptyState message={t("servers.empty")} />
            </div>
          ) : (
            <RowList label={t("servers.title")} pageGutter>
              {d.servers.map((s) => (
                <RowItem
                  key={s.id}
                  title={s.name}
                  facts={[s.projectSlug, s.kind, s.holder?.name ?? t("servers.row.noHolder"), t("servers.row.services", { n: s.services.length })]}
                  trailing={<ToneBadge tone={s.environment === "prod" ? "err" : "neutral"} label={s.environment} title={s.environment} />}
                  href={`/projects/${slug}/servers/${encodeURIComponent(s.name)}`}
                  testId="server-row"
                />
              ))}
            </RowList>
          )
        }
      </QueryBoundary>
      <DefaultApproval projectId={projectId} />
    </div>
  );
}
