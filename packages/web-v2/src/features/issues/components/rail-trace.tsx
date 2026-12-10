
// The issue rail's trace rows (REQ-11 BC-3): the requirement revision the plan was made on when the
// requirement has moved since, the criteria it traces (an earlier wording's named stale), the workflow it builds or proposes, the feedback routed to it, the
// release that shipped it and the lease a run holds. Each is one short row, read from the issue and
// its standing; a row with nothing to say is left out.

import type { IssueStanding } from "@forge/contracts/issue-standing";
import { Link } from "@/lib/navigation/router";
import { MonoTag, statusReading, ToneBadge } from "@/design";
import { useCopy, useInterfaceLanguage, useTimeFormat } from "@/lib/i18n/interface-language";
import { feedbackHref } from "@/lib/routes/feedback";
import { releaseHref } from "@/lib/routes/releases";
import { workflowHref } from "@/lib/routes/workflows";
import type { IssueDetail } from "../types";

/** One rail property: its label on the left, its value on the right. */
export function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 py-2">
      <span className="fg-caption flex-none">{label}</span>
      <div className="min-w-0 text-right">{children}</div>
    </div>
  );
}

type TraceIssue = Pick<IssueDetail, "buildsWorkflow" | "proposesWorkflows" | "shippedIn" | "landedIn">;

/** One workflow's link and its standing in words: the flow's head status for the workflow it builds,
 *  and for one it proposes, the revision drawn here and that revision's own state, so a revision
 *  returned here never reads Approved because a later one drawn elsewhere was (ISS-569). */
function WorkflowLink({ w, slug, revision, reading }: { w: { flow: string; title: string }; slug: string; revision: number | null; reading: string }) {
  return (
    <span className="grid justify-items-end gap-0.5" data-testid="rail-workflow">
      <Link href={workflowHref(slug, w.flow)} className="fg-body-sm text-link hover:underline">
        {w.title}
      </Link>
      <span className="text-12 text-muted">
        {revision !== null ? `r${revision} · ` : ""}
        {reading}
      </span>
    </span>
  );
}

/** The workflow the issue builds, else every one it proposes a revision of (FB-140), each on its own line. */
function WorkflowTrace({ issue, slug }: { issue: TraceIssue; slug: string }) {
  const t = useCopy();
  const language = useInterfaceLanguage();
  const builds = issue.buildsWorkflow;
  if (builds) {
    const reading = builds.designStatus ? statusReading("design", builds.designStatus, language).label : t("issues.rail.notDrawn");
    return (
      <Row label={t("issues.rail.builds")}>
        <WorkflowLink w={builds} slug={slug} revision={null} reading={reading} />
      </Row>
    );
  }
  const proposes = issue.proposesWorkflows ?? [];
  if (proposes.length === 0) return null;
  return (
    <Row label={t("issues.rail.proposes")}>
      <span className="grid justify-items-end gap-2">
        {proposes.map((w) => (
          <WorkflowLink key={w.workflowId} w={w} slug={slug} revision={w.revision} reading={statusReading("designRevision", w.state, language).label} />
        ))}
      </span>
    </Row>
  );
}

export function RailTraceRows({
  issue,
  slug,
  standing,
}: {
  issue: TraceIssue;
  slug: string;
  standing: IssueStanding | undefined;
}) {
  const t = useCopy();
  const time = useTimeFormat();
  const req = standing?.requirement;
  return (
    <>
      {req && (req.criteria.length || req.staleCriteria.length) ? (
        <Row label={t("issues.rail.traces")}>
          {/* how many criteria it traces; their codes are the tooltip, never the face (REQ-11 BC-19) */}
          <span className="fg-body-sm" data-testid="rail-traces" title={req.criteria.join(", ") || undefined}>
            {req.criteria.length ? t("issues.rail.criteriaCount", { n: req.criteria.length }) : null}
            {req.staleCriteria.length ? (
              <span className="ml-1.5 text-12 text-muted" data-testid="stale-traces" title={t("issues.facts.staleShort", { codes: req.staleCriteria.join(", ") })}>
                {t("issues.rail.staleCount", { n: req.staleCriteria.length })}
              </span>
            ) : null}
          </span>
        </Row>
      ) : null}
      {req?.changedSincePlan ? (
        <Row label={t("issues.rail.planned")}>
          <span className="fg-body-sm text-warn-11" data-testid="changed-since-plan">
            {t("issues.facts.plannedOnShort", { planned: req.plannedRevision ?? "", now: req.currentRevision ?? "" })}
          </span>
        </Row>
      ) : null}
      <WorkflowTrace issue={issue} slug={slug} />
      {standing?.feedback.length ? (
        <Row label={t("issues.facts.feedback")}>
          <span className="flex flex-wrap justify-end gap-x-2 gap-y-1" data-testid="rail-feedback">
            {standing.feedback.map((k, i) => (
              <span key={k} className="inline-flex items-baseline gap-1">
                <Link href={feedbackHref(slug, k)} className="text-12 font-semibold text-link hover:underline" title={k}>
                  {t("issues.rail.feedbackItem", { n: i + 1 })}
                </Link>
                {standing.feedbackDropped.includes(k) ? <span className="text-12 text-muted">{t("issues.facts.dropped")}</span> : null}
              </span>
            ))}
          </span>
        </Row>
      ) : null}
      {issue.shippedIn ? (
        <Row label={t("issues.rail.release")}>
          <span className="inline-flex items-baseline gap-2" data-testid="rail-release">
            <Link href={releaseHref(slug, issue.shippedIn.version)} className="font-mono text-12 font-semibold text-link hover:underline">
              {issue.shippedIn.version}
            </Link>
            <span className="text-12 text-muted">{time.date(issue.shippedIn.at)}</span>
          </span>
        </Row>
      ) : issue.landedIn ? (
        <Row label={t("issues.rail.release")}>
          <span className="inline-flex items-baseline gap-2" data-testid="rail-landed">
            {/* the commit is the tooltip, never the face (REQ-11 BC-19) */}
            <span className="text-12" title={issue.landedIn.commit ?? undefined}>
              {t("issues.landedOn", { branch: issue.landedIn.branch })}
            </span>
            <span className="text-12 text-muted">{time.date(issue.landedIn.at)}</span>
          </span>
        </Row>
      ) : null}
      {/* a finished run's lease (expired, abandoned, unreadable) is Activity's, not a property (REQ-43 BC-8) */}
      {standing?.lease && (standing.lease.verdict === "live" || standing.lease.verdict === "shared") ? (
        <Row label={t("issues.facts.lease")}>
          <span className="inline-flex min-w-0 flex-wrap items-center justify-end gap-1.5" data-testid="rail-lease">
            <ToneBadge
              tone={statusReading("lease", standing.lease.verdict).tone}
              label={t(`issues.lease.${standing.lease.verdict}`)}
              title={standing.lease.verdict}
              value={standing.lease.verdict}
            />
            {standing.lease.holder ? <MonoTag>{standing.lease.holder}</MonoTag> : null}
          </span>
        </Row>
      ) : null}
    </>
  );
}
