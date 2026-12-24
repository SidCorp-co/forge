
import { Button, PageTitle, TopBarActions } from "@/design";
import { useProjects } from "@/features/projects";
import { canWriteProject } from "@/features/projects";
import { useSearchParams } from "@/lib/navigation/router";
import { useState } from "react";
import { useCopy } from "@/lib/i18n/interface-language";
import { IssuesListView } from "./issues-list-view";
import { useIssueStanding } from "../hooks";
import { ReleaseApprovalProvider } from "../release-approval";
import { NewIssueDialog } from "./new-issue-dialog";

interface IssuesScreenProps {
  scope: { projectId: string; slug: string };
}

export function IssuesScreen({ scope }: IssuesScreenProps) {
  const projectsQ = useProjects();
  const canWrite = canWriteProject(projectsQ.data?.find((p) => p.id === scope.projectId)?.role);
  const t = useCopy();
  // New-issue dialog — opened locally or by `?new=1`, which ⌘K pushes onto this
  // route. The router keeps the screen mounted on this route, so the query is followed, not read once.
  const [newOpen, setNewOpen] = useState(false);
  const searchParams = useSearchParams();
  const wantsNew = searchParams.get("new") === "1";

  const showNew = newOpen || wantsNew;

  // Closing drops `new` from this entry and keeps the rest, so Back and reload stay shut. The
  // router hears the replace and keeps its own entry state, which Back reads.
  const closeNew = () => {
    setNewOpen(false);
    if (typeof window === "undefined") return;
    const sp = new URLSearchParams(window.location.search);
    if (!sp.has("new")) return;
    sp.delete("new");
    const qs = sp.toString();
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${qs ? `?${qs}` : ""}`);
  };

  // the table draws its rows from the issue list, which carries no project rule; the standing read
  // says whether a release needs a person's approval
  const releaseApproval = useIssueStanding(scope.projectId, "open").data?.releaseApproval;

  const header = (
    <>
      <PageTitle>{t("issues.screen.title")}</PageTitle>
      {canWrite && (
        <TopBarActions>
          <Button variant="primary" size="sm" icon="plus" onClick={() => setNewOpen(true)}>
            {t("issues.newIssue")}
          </Button>
        </TopBarActions>
      )}
    </>
  );

  return (
    <>
      {/* no page container: the list is flush with the sidebar edge, and only the toolbar keeps a gutter (ISS-49); the title and New issue sit in the top bar */}
      <div className="flex min-h-full flex-col pb-6">
        {header}
        <ReleaseApprovalProvider value={releaseApproval}>
          <IssuesListView scope={scope} canWrite={canWrite} onNewIssue={canWrite ? () => setNewOpen(true) : undefined} />
        </ReleaseApprovalProvider>
      </div>

      <NewIssueDialog open={showNew && canWrite} onClose={closeNew} scope={scope} />
    </>
  );
}
