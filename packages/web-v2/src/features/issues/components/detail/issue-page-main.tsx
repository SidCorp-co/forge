
import { FactsOnce } from "@/lib/facts-once";
import type { IssueBlocker } from "@forge/contracts/issue-standing";
import type { ParkThreadQuestion } from "@forge/contracts/park";
import type { ComponentProps } from "react";
import { DetailLeadEnd, type RecordView, RecordViewSwitch } from "@/design";
import { IssueBox } from "@/features/boxes";
import { useIssueForecast } from "@/features/forecast";
import { useInterfaceLanguage } from "@/lib/i18n/interface-language";
import { Deliverables } from "@/features/attachments";
import { IssuePreview } from "@/features/previews";
import { StewardNoteLines, useStewardNote } from "@/features/standing";
import { settingsHref } from "@/features/project-settings";
import { IssueQuestions } from "@/features/questions";
import type { useActivity, useAttachments, useComments } from "../../detail-hooks";
import type { useIssueStandingOf, useProjectMembers } from "../../hooks";
import { criterionRowStanding, useCriteria } from "../../criteria";
import { isDesignItem } from "../../state-line";
import type { IssueDetail } from "../../types";
import { AwaitingReleaseBanner } from "../awaiting-release-banner";
import { BlockerBanner } from "../blocker-banner";
import { IssueChanges } from "../issue-changes";
import { IssueCriteria } from "../issue-criteria";
import { type LiveAgentState, LiveAgent } from "../live-agent";
import { IssuePatternList } from "../issue-pattern-list";
import { UndoDrop } from "../undo-drop";
import { IssueDetails } from "./issue-details";
import { IssueStuckBanner, personStuckEffect } from "../issue-standing-bits";
import { IssueStateHead } from "./issue-state-head";

/** The main column of the page: the state head, the criteria, the preview, the change and the Details. */
export function IssuePageMain(props: {
  issue: IssueDetail;
  projectId: string;
  slug: string;
  id: string;
  canWrite: boolean;
  /** A person's view, or a developer's with every fold open and the agent text drawn. */
  view: RecordView;
  onView: (view: RecordView) => void;
  standingQ: ReturnType<typeof useIssueStandingOf>;
  blocker: IssueBlocker | null;
  threadQuestion: ParkThreadQuestion | null;
  onAnswerInThread: ((text: string) => Promise<unknown>) | undefined;
  agentState: LiveAgentState | null;
  liveStep: string | null;
  attachmentsQ: ReturnType<typeof useAttachments>;
  commentsQ: ReturnType<typeof useComments>;
  activityQ: ReturnType<typeof useActivity>;
  membersQ: ReturnType<typeof useProjectMembers>;
  mockupTarget: ComponentProps<typeof IssueDetails>["mockupTarget"];
  mockupCount: number | undefined;
  checklist: { key: string; text: string; checked: boolean }[];
}) {
  const { issue, projectId, slug, id, canWrite, view, standingQ, blocker, agentState, liveStep } = props;
  const forecast = useIssueForecast(issue.projectId, issue.displayId).data?.forecast;
  const developer = view === "developer";
  const language = useInterfaceLanguage();
  const standing = standingQ.data?.standing;
  const note = useStewardNote(projectId, "issue", issue.displayId);
  const files = props.attachmentsQ.data ?? [];
  const design = isDesignItem(issue);
  const criteria = useCriteria(issue.id, projectId).data?.criteria;
  const failing = (criteria ?? []).some((c) => criterionRowStanding(c.latest) === "fail");
  // a question the issue waits on is answered in Needs you, on the item it serves (REQ-68 BC-4, BC-9);
  // only the developer's view draws it here, as the record it is
  const panels = (
    <div className="grid gap-3 empty:hidden" data-testid="issue-panels">
      {developer ? (
        <IssueQuestions
          show="now"
          issueId={issue.id}
          slug={slug}
          parkedForInfo={issue.status === "needs_info"}
          waitingKind={issue.status === "needs_info" ? (issue.waitingKind ?? null) : null}
          threadQuestion={props.threadQuestion}
          onAnswerInThread={props.onAnswerInThread}
        />
      ) : null}
      <IssuePatternList issueId={issue.id} projectId={issue.projectId} show="open" />
    </div>
  );
  return (
          <FactsOnce>
          <div className="px-8 pb-16 pt-5 max-md:px-4" data-testid="issue-page-main">
            <div className="mb-3 flex justify-end" data-testid="issue-view-switch">
              <RecordViewSwitch view={view} onView={props.onView} />
            </div>
            <div data-highlight="waiting question">
              {standing ? <IssueStateHead standing={standing} forecast={forecast} panels={panels} developer={developer} design={design} hasFiles={files.length > 0} failing={failing} /> : panels}
            </div>
            {canWrite && issue.status === "dropped" ? <div className="mt-3"><UndoDrop issueId={issue.id} /></div> : null}
            {/* a stuck issue says why (REQ-48 BC-5); the steward's note follows it, cut to plain words in a person's view (REQ-43 BC-9) */}
            {standing ? <IssueStuckBanner standing={standing} developer={developer} className="mt-3 rounded-md" /> : null}
            <StewardNoteLines note={note} slug={slug} plain={!developer} lead={!(standing?.attentionGroup === "stuck" && note?.claims.stuck && (developer || personStuckEffect(standing, language)))} />
            {developer && blocker ? (
              <div className="mt-3">
                <BlockerBanner blocker={blocker} slug={slug} />
              </div>
            ) : null}
            {developer ? <AwaitingReleaseBanner projectId={issue.projectId} issueId={issue.id} /> : null}
            {developer && agentState ? <LiveAgent state={agentState} step={liveStep ?? "—"} slug={slug} issueId={id} /> : null}
            {/* where the issue stands and what it needs is this page's lead: below 1024px the rail follows it */}
            <DetailLeadEnd inset />
            <div className="border-b border-line-divider py-4">
              <IssueCriteria
                issue={issue}
                checklist={props.checklist}
                canWrite={canWrite}
                developer={developer}
              />
            </div>
            {/* what the item delivers follows the criteria rows and is folded, so its screenshots never fill the first screen (REQ-43 BC-9); a design item's files are what it asks to review, so they stay open */}
            <Deliverables rows={files} failed={props.attachmentsQ.isError} folded={!design} />
            <div className="border-b border-line-divider py-4" data-highlight="preview">
              <IssuePreview
                issueId={issue.id}
                issueLabel={issue.displayId}
                canWrite={canWrite}
                settingsHref={settingsHref(slug, "preview")}
                hasLiveRun={(issue.agentSessions ?? []).some((s) => s.status === "running")}
                row={!developer}
              />
            </div>
            {/* the box testing this issue now, and Reproduce opening one (ISS-1276) */}
            <div className="border-b border-line-divider py-4 empty:hidden" data-highlight="box">
              <IssueBox projectId={projectId} issueId={issue.id} slug={slug} canWrite={canWrite} />
            </div>
            <IssueChanges issue={issue} slug={slug} developer={developer} />
            <div className="pt-4">
              <IssueDetails
                key={view}
                issue={issue}
                projectId={projectId}
                slug={slug}
                canWrite={canWrite}
                developer={developer}
                attachmentsQ={props.attachmentsQ}
                commentsQ={props.commentsQ}
                activityQ={props.activityQ}
                membersQ={props.membersQ}
                standingQ={standingQ}
                mockupTarget={props.mockupTarget}
                mockupCount={props.mockupCount}
              />
            </div>
          </div>
          </FactsOnce>
  );
}
