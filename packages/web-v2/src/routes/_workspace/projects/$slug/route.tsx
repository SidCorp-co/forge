import { Outlet, createFileRoute, useMatch } from "@tanstack/react-router";
import { LiveBar } from "@/features/agents";
import { useIssue } from "@/features/issues";
import { useProjectRef } from "@/features/projects/project-ref";
import { MovedNotice } from "@/features/shell/components/moved-notice";
import { useParams } from "@/lib/navigation/router";

/** What runs on the project now, above every project page once the project's uuid is known (REQ-15 BC-10). */
function ProjectNowBar() {
  const slug = useParams<{ slug: string }>()?.slug;
  const { ref, row } = useProjectRef(slug);
  const onIssue = useMatch({ from: "/_workspace/projects/$slug/issues/$id/", shouldThrow: false });
  if (!slug || !row || ref !== row.id) return null;
  return onIssue ? <IssueNowBar projectId={row.id} slug={row.slug} id={onIssue.params.id} /> : <LiveBar projectId={row.id} slug={row.slug} />;
}

/** Above an issue, the bar is that issue's own (the page reads the same query, so this asks nothing more). */
function IssueNowBar({ projectId, slug, id }: { projectId: string; slug: string; id: string }) {
  const issue = useIssue(id, projectId).data;
  const item = issue ? { key: issue.displayId, releaseRunId: issue.releaseBatchRunId ?? null, version: issue.shippedIn?.version ?? null } : null;
  return <LiveBar projectId={projectId} slug={slug} item={item} />;
}

function ProjectLayout() {
  return (
    <div className="flex min-h-full min-w-0 flex-col">
      <ProjectNowBar />
      <MovedNotice />
      <Outlet />
    </div>
  );
}

export const Route = createFileRoute("/_workspace/projects/$slug")({ component: ProjectLayout });
