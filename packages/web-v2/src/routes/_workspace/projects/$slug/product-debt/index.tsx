import { createFileRoute } from "@tanstack/react-router";
import { ProductDebtScreen } from "@/features/project-status/components/product-debt-list";
import { ProjectRefGate } from "@/features/projects/components/project-gate";
import { useCopy } from "@/lib/i18n/interface-language";

function ProductDebtPage() {
  const t = useCopy();
  return <ProjectRefGate label={t("status.debt.loading")}>{(p) => <ProductDebtScreen projectId={p.ref} slug={p.slug} />}</ProjectRefGate>;
}

export const Route = createFileRoute("/_workspace/projects/$slug/product-debt/")({ component: ProductDebtPage });
