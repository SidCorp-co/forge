import { createFileRoute } from "@tanstack/react-router";
import { CasesScreen } from "@/features/cases";
import { canManageProject, ProjectGate } from "@/features/projects";
import { useCopy } from "@/lib/i18n/interface-language";

// A project's cases (ISS-1536): what waits on the owner first, then the rest by state.
function ProjectCasesPage() {
  const t = useCopy();
  return <ProjectGate label={t("cases.title")}>{(p) => <CasesScreen projectId={p.id} slug={p.slug} canAnswer={canManageProject(p.role)} />}</ProjectGate>;
}

export const Route = createFileRoute("/_workspace/projects/$slug/cases/")({ component: ProjectCasesPage });
