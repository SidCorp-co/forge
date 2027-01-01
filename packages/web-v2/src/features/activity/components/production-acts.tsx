// Every agent act on a production resource of one project, found after the fact (ISS-2418 c2).

import type { OrgActivityProject, ProductionActFacet, ProductionActItem } from "@forge/contracts/org-activity";
import type { ReactNode } from "react";
import { Button, EmptyState, ListToolbar, RowItem, RowList, type SelectOption, ToolbarSelect, useUrlParams } from "@/design";
import { useCopy, useCopyLocale } from "@/lib/i18n/interface-language";
import { useProductionActs } from "../hooks";

const ANY = "any";

function options(any: string, facets: ProductionActFacet[]): SelectOption[] {
  return [{ value: ANY, label: any }, ...facets.map((f) => ({ value: f.value, label: `${f.label} (${f.n})` }))];
}

function ProductionAct({ act }: { act: ProductionActItem }) {
  const t = useCopy();
  const locale = useCopyLocale();
  const at = new Date(act.at);
  const credential = act.credential ? (
    <span title={act.credential.id}>{act.credential.label ?? t("activity.prod.tokenGone")}</span>
  ) : (
    t("activity.prod.noToken")
  );
  return (
    <RowItem
      rowKey={act.id}
      title={act.doorLabel}
      tip={act.door}
      lead={
        <span className="inline-block min-w-26 font-normal text-subtle" title={at.toLocaleString(locale)}>
          {at.toLocaleString(locale, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
        </span>
      }
      facts={[act.actor ?? "—", act.resource.name ? `${act.resource.kind} ${act.resource.name}` : act.resource.kind, credential]}
      trailing={<span className="text-12 text-muted">{t(`activity.prod.act.${act.act}`)}</span>}
      testId="production-act"
    />
  );
}

export function ProductionActs({ orgId, projects }: { orgId: string; projects: OrgActivityProject[] }): ReactNode {
  const t = useCopy();
  const [params, setParams] = useUrlParams();
  const project = projects.find((p) => p.slug === params.get("project")) ?? projects[0] ?? null;
  const filter = { door: params.get("door"), resource: params.get("resource"), actor: params.get("actor") };
  const q = useProductionActs(orgId, project?.projectId ?? null, filter);
  const pages = q.data?.pages ?? [];
  const facets = pages[0]?.facets ?? { doors: [], resources: [], actors: [] };
  const items = pages.flatMap((p) => p.items);
  const total = pages[0]?.total ?? null;
  const pick = (key: string) => (v: string) => setParams({ [key]: v === ANY ? null : v });
  if (!project) {
    return (
      <div className="px-5 py-10">
        <EmptyState message={t("activity.empty")} />
      </div>
    );
  }
  return (
    <div className="min-w-0" data-testid="production-acts">
      <ListToolbar testId="production-acts-filters">
        <ToolbarSelect
          label={t("activity.prod.filter.project")}
          value={project.slug}
          onChange={(slug) => setParams({ project: slug, door: null, resource: null, actor: null })}
          options={projects.map((p) => ({ value: p.slug, label: p.name }))}
        />
        <ToolbarSelect label={t("activity.prod.filter.door")} value={filter.door ?? ANY} onChange={pick("door")} options={options(t("activity.prod.anyDoor"), facets.doors)} />
        <ToolbarSelect label={t("activity.prod.filter.resource")} value={filter.resource ?? ANY} onChange={pick("resource")} options={options(t("activity.prod.anyResource"), facets.resources)} />
        <ToolbarSelect label={t("activity.prod.filter.actor")} value={filter.actor ?? ANY} onChange={pick("actor")} options={options(t("activity.prod.anyActor"), facets.actors)} />
      </ListToolbar>
      <p className="flex items-baseline gap-2 px-5 pt-4 pb-2 max-md:px-3" data-testid="production-acts-total">
        <span className="font-mono text-20 font-semibold tabular-nums text-fg">{total ?? "…"}</span>
        <span className="text-13 text-muted">{t(total === 1 ? "activity.prod.unitOne" : "activity.prod.unit")}</span>
      </p>
      {q.isLoading ? (
        <p className="px-5 py-2 text-13 text-subtle">…</p>
      ) : items.length === 0 ? (
        <div className="px-5 py-10">
          <EmptyState message={t("activity.prod.empty")} />
        </div>
      ) : (
        <RowList label={t("activity.prod.title")} pageGutter>
          {items.map((act) => (
            <ProductionAct key={act.id} act={act} />
          ))}
        </RowList>
      )}
      {q.hasNextPage ? (
        <div className="px-5 py-3 max-md:px-3">
          <Button size="sm" onClick={() => void q.fetchNextPage()} loading={q.isFetchingNextPage} data-testid="production-acts-more">
            {t("activity.prod.more")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
