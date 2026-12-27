// The list of what a project's product debt counts (ISS-2336, ISS-2325 c1): its figures at a glance,
// then each group shut to its label and count, its items oldest first with their dates, and a design's
// landed issues opening in a drawer. A long group reads its next page on demand.

import {
  PRODUCT_DEBT_GROUPS,
  type ProductDebtDesign,
  type ProductDebtGroup,
  type ProductDebtGroupName,
  type ProductDebtItem,
} from "@forge/contracts/product-debt";
import { useState } from "react";
import { Button, CountSection, ErrorState, ExpandRow, ExpandRows, PageContainer, PageTitle, ProjectLoader } from "@/design";
import { formatApiError } from "@/lib/api/error";
import { formatDate } from "@/lib/i18n/format";
import { useCopy, useInterfaceLanguage } from "@/lib/i18n/interface-language";
import { Link } from "@/lib/navigation/router";
import { feedbackHref } from "@/lib/routes/feedback";
import { issueHref } from "@/lib/routes/issues";
import { requirementHref } from "@/lib/routes/requirements";
import { workflowHref } from "@/lib/routes/workflows";
import { useProductDebt, useProductDebtPage } from "../hooks";

const ROW = "flex flex-wrap items-baseline gap-x-3 border-b border-line-subtle px-5 py-2 text-13";
const TITLE_LINK = "min-w-0 flex-1 text-fg hover:text-link hover:underline";

const hrefOf = (slug: string, group: ProductDebtGroupName, key: string) =>
  group === "feedback" ? feedbackHref(slug, key) : group === "issues" ? issueHref(slug, key) : group === "requirements" ? requirementHref(slug, key) : workflowHref(slug, key);

function DebtDesign({ slug, d }: { slug: string; d: ProductDebtDesign }) {
  const t = useCopy();
  const lang = useInterfaceLanguage();
  return (
    <ExpandRow
      id={d.id}
      testId="debt-design"
      head={
        <>
          <span className="min-w-0 flex-1 truncate" title={d.key}>
            {d.title}
          </span>
          <span className="text-13 text-muted">{t("status.debt.touched", { n: d.touchedBy.length })}</span>
          <span className="text-13 text-muted">{formatDate(d.at, lang)}</span>
        </>
      }
    >
      <p className="mb-3">
        <Link href={workflowHref(slug, d.key)} className="text-link hover:underline">
          {d.title}
        </Link>
      </p>
      <ul className="border-t border-line-subtle">
        {d.touchedBy.map((i) => (
          <li key={i.id} className="flex flex-wrap items-baseline gap-x-3 border-b border-line-subtle py-2" data-testid="debt-touch">
            <Link href={issueHref(slug, i.key)} className={TITLE_LINK} title={i.key}>
              {i.title}
            </Link>
            <span title={formatDate(i.linkedAt, lang)}>{i.via === "build" ? t("status.debt.via.build") : t("status.debt.via.requirement", { requirement: i.requirement ?? "" })}</span>
            <span>{t("status.debt.landed", { at: formatDate(i.landedAt, lang) })}</span>
          </li>
        ))}
      </ul>
    </ExpandRow>
  );
}

function Items({ slug, group, items }: { slug: string; group: ProductDebtGroupName; items: ProductDebtItem[] }) {
  const lang = useInterfaceLanguage();
  if (group === "designs") {
    return (
      <ExpandRows label={group}>
        {(items as ProductDebtDesign[]).map((d) => (
          <DebtDesign key={d.id} slug={slug} d={d} />
        ))}
      </ExpandRows>
    );
  }
  return (
    <ul>
      {items.map((i) => (
        <li key={i.id} className={ROW} data-testid="debt-item">
          <Link href={hrefOf(slug, group, i.key)} className={TITLE_LINK} title={i.key}>
            {i.title}
          </Link>
          <span className="text-muted">{formatDate(i.at, lang)}</span>
        </li>
      ))}
    </ul>
  );
}

/** One page past the first, then its own next page, each read on demand. */
function MorePage({ projectId, slug, group, offset }: { projectId: string; slug: string; group: ProductDebtGroupName; offset: number }) {
  const q = useProductDebtPage(projectId, group, offset);
  const page = q.data?.groups[group];
  if (!page) return null;
  return <PageTail projectId={projectId} slug={slug} group={group} page={page} />;
}

function PageTail({ projectId, slug, group, page }: { projectId: string; slug: string; group: ProductDebtGroupName; page: ProductDebtGroup }) {
  const t = useCopy();
  const [next, setNext] = useState<number | null>(null);
  const offset = page.more ? page.count - page.more.remaining : null;
  return (
    <>
      <Items slug={slug} group={group} items={page.items} />
      {next !== null ? (
        <MorePage projectId={projectId} slug={slug} group={group} offset={next} />
      ) : offset !== null ? (
        <div className="px-5 py-2">
          <Button variant="ghost" size="sm" onClick={() => setNext(offset)} data-testid="debt-more">
            {t("status.debt.more")}
          </Button>
        </div>
      ) : null}
    </>
  );
}

export function ProductDebtScreen({ projectId, slug }: { projectId: string; slug: string }) {
  const t = useCopy();
  const q = useProductDebt(projectId);
  if (q.isError) return <ErrorState title={t("status.debt.loadFailed")} message={formatApiError(q.error)} onRetry={() => void q.refetch()} />;
  if (!q.data) return <ProjectLoader label={t("status.debt.loading")} />;
  const d = q.data;
  return (
    <PageContainer className="grid gap-4" data-testid="product-debt">
      <PageTitle after={<span className="text-14 text-muted">{t("status.debt.items", { n: d.total })}</span>}>{t("status.debt")}</PageTitle>
      <div>
        {PRODUCT_DEBT_GROUPS.map((g) => {
          const page = d.groups[g];
          if (!page) return null;
          return (
            <section key={g} id={g} data-testid="debt-group" data-group={g}>
              <CountSection label={t(`status.debt.${g}`)} count={page.count} defaultOpen={typeof window !== "undefined" && window.location.hash === `#${g}`}>
                <PageTail projectId={projectId} slug={slug} group={g} page={page} />
              </CountSection>
            </section>
          );
        })}
      </div>
    </PageContainer>
  );
}
