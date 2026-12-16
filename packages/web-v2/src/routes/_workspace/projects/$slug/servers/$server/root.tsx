import { createFileRoute } from "@tanstack/react-router";
import { ProjectGate } from "@/features/projects";
import { RootRequestScreen } from "@/features/servers";
import { useCopy } from "@/lib/i18n/interface-language";
import { useParams } from "@/lib/navigation/router";

function ProjectServerRootPage() {
  const t = useCopy();
  const params = useParams<{ slug: string; server: string }>();
  return <ProjectGate label={t("servers.loading")}>{(p) => <RootRequestScreen projectId={p.id} slug={p.slug} server={decodeURIComponent(params.server)} />}</ProjectGate>;
}

export const Route = createFileRoute("/_workspace/projects/$slug/servers/$server/root")({ component: ProjectServerRootPage });
