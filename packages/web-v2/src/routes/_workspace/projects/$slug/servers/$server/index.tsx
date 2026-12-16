import { createFileRoute } from "@tanstack/react-router";
import { ProjectGate } from "@/features/projects";
import { ServerHistoryScreen } from "@/features/servers";
import { useCopy } from "@/lib/i18n/interface-language";
import { useParams } from "@/lib/navigation/router";

function ProjectServerPage() {
  const t = useCopy();
  const params = useParams<{ slug: string; server: string }>();
  return <ProjectGate label={t("servers.loading")}>{(p) => <ServerHistoryScreen projectId={p.id} slug={p.slug} server={decodeURIComponent(params.server)} />}</ProjectGate>;
}

export const Route = createFileRoute("/_workspace/projects/$slug/servers/$server/")({ component: ProjectServerPage });
