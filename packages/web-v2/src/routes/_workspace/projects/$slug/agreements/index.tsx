import { createFileRoute } from "@tanstack/react-router";
import { AgreementsScreen } from "@/features/agreements";
import { canManageProject, ProjectGate } from "@/features/projects";
import { TaughtTexts } from "@/features/teaching";
import { useCopy } from "@/lib/i18n/interface-language";

function ProjectAgreementsPage() {
  const t = useCopy();
  return (
    <ProjectGate label={t("agreements.loading")}>
      {(p) => (
        <AgreementsScreen projectId={p.id} slug={p.slug} canManage={canManageProject(p.role)}>
          <TaughtTexts projectId={p.id} canManage={canManageProject(p.role)} />
        </AgreementsScreen>
      )}
    </ProjectGate>
  );
}

export const Route = createFileRoute("/_workspace/projects/$slug/agreements/")({ component: ProjectAgreementsPage });
