// The product debt part of the status report (ISS-2325 c1, REQ-117 BC-4): the figure of each group
// the debt counts, each opening the list of its items (ISS-2336). Absent where the read holds none,
// as core leaves the section out at zero.

import { PRODUCT_DEBT_GROUPS, PRODUCT_DEBT_FIGURE_OF } from "@forge/contracts/product-debt";
import type { ProjectStatus } from "@forge/contracts/project-status";
import { type EtaClock } from "@/features/forecast";
import { useCopy } from "@/lib/i18n/interface-language";
import { Link } from "@/lib/navigation/router";
import { productDebtHref } from "@/lib/routes/status";
import { ReportPart } from "./report-part";

export function ProductDebtPart({ s, slug, clock }: { s: Pick<ProjectStatus, "productDebt">; slug: string; clock: EtaClock }) {
  const t = useCopy();
  const d = s.productDebt;
  if (!d) return null;
  return (
    <ReportPart title={t("status.debt")} asOf={d.asOf} clock={clock} count={d.total} note={t("status.debt.linked", { n: d.sharePercent })} testId="status-product-debt">
      <ul className="grid grid-cols-2 gap-x-6 gap-y-2 border-t border-line-subtle pt-3 md:grid-cols-4">
        {PRODUCT_DEBT_GROUPS.map((g) => (
          <li key={g} data-testid="status-debt-group" data-group={g}>
            <Link href={productDebtHref(slug, g)} className="grid text-13 hover:underline">
              <span className="text-20 font-semibold text-fg">{d[PRODUCT_DEBT_FIGURE_OF[g]]}</span>
              <span className="text-muted">{t(`status.debt.${g}`)}</span>
            </Link>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-13">
        <Link href={productDebtHref(slug)} className="text-link hover:underline" data-testid="status-debt-open">
          {t("status.debt.open")}
        </Link>
      </p>
    </ReportPart>
  );
}
