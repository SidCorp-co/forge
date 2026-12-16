import { createFileRoute } from "@tanstack/react-router";
import { ProjectGate } from "@/features/projects";
import { ServersScreen } from "@/features/servers";
import { useCopy } from "@/lib/i18n/interface-language";

function ProjectServersPage() {
  const t = useCopy();
  return <ProjectGate label={t("servers.loading")}>{(p) => <ServersScreen projectId={p.id} slug={p.slug} />}</ProjectGate>;
}

export const Route = createFileRoute("/_workspace/projects/$slug/servers/")({ component: ProjectServersPage });
