import { createFileRoute } from "@tanstack/react-router";
import { CaseScreen } from "@/features/cases";
import { canManageProject, ProjectGate } from "@/features/projects";
import { useCopy } from "@/lib/i18n/interface-language";
import { useParams } from "@/lib/navigation/router";

// One case alone (ISS-1536): read by its id, so a reader it is not for is refused by core, by name.
function ProjectCasePage() {
  const t = useCopy();
  const { caseId } = useParams<{ slug: string; caseId: string }>();
  return <ProjectGate label={t("cases.title")}>{(p) => <CaseScreen caseId={caseId} slug={p.slug} canAnswer={canManageProject(p.role)} />}</ProjectGate>;
}

export const Route = createFileRoute("/_workspace/projects/$slug/cases/$caseId/")({ component: ProjectCasePage });
