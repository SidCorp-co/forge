
// The Issues page: one table with filters (REQ-147, ISS-2145). Filtering, sorting and
// pagination are SERVER-side through the search endpoint — the rows on screen are one page, so
// anything derived from `rows` describes the page and never the project. Live via WS on
// `['issues','search']`, the one key the event-router invalidates.

import { LoadingState, ErrorState, Pagination, Spinner } from "@/design";
import { useRef } from "react";
import { formatApiError } from "@/lib/api/error";
import { useCopy, useLabel } from "@/lib/i18n/interface-language";
import type { Copy } from "@/lib/i18n/product-copy";
import { useEtaClock } from "@/lib/i18n/eta-clock";
import { issueEta } from "./issue-standing-bits";
import { useProjectForecast } from "@/features/forecast";
import { projectRoom } from "@/lib/ws/rooms";
import { useRoom } from "@/lib/ws/use-room";
import { useReportShown } from "@/design/hooks/use-page-shown";
import { ISSUES_PAGE_SIZE } from "../api";
import { useIssues, usePatchIssue } from "../hooks";
import { ISSUE_PRIORITIES, type IssueStatus } from "../types";
import { etaWords, expectedAt } from "../eta-words";
import { paramOf, PRESET_PARAM, statusCounts, toggled } from "../status-filter";
import { BulkActionBar } from "./bulk-action-bar";
import { IssuesToolbar, type ToolbarOption } from "./issues-toolbar";
import type { RowActions } from "./issue-table-row";
import { IssuesEmptyState } from "./list/issues-empty-state";
import { IssuesTable } from "./list/issues-table";
import { PinViewButton } from "./list/pin-view-button";
import { useIssueFilterOptions } from "./list/use-filter-options";
import { DEFAULT_SORT, useIssueListParams } from "./list/use-list-params";
import { usePageSelection } from "./list/use-page-selection";
import { useGuardedTransition } from "./use-guarded-transition";
import { standingKeyOf, useStandings, useStuckReasons } from "@/features/standing";
import { paramOfList, ATTENTION, WAITING_ON } from "../attention-filter";

const sourceOptionsOf = (t: Copy): ToolbarOption[] => [
  { value: "", label: t("issues.filter.any") },
  { value: "auto", label: t("issues.source.auto") },
  { value: "manual", label: t("issues.source.manual") },
];

interface IssuesListViewProps {
  scope: { projectId: string; slug: string };
  /** Open the New-issue dialog (owned by the host screen). */
  onNewIssue?: () => void;
  /** False for project viewers (read-only): row quick-action mutations
   *  (transition / priority / complexity) are hidden. Optional, defaults
   *  true so other callers keep their behaviour. */
  canWrite?: boolean;
}

function UnknownFilterNotice({ values, onReset }: { values: readonly string[]; onReset: () => void }) {
  const t = useCopy();
  if (values.length === 0) return null;
  return (
    <p role="status" className="fg-body-sm px-4 text-warning sm:px-6" data-testid="issues-unknown-filter">
      {t("issues.filter.unknown", { values: values.join(", ") })}{" "}
      <button type="button" onClick={onReset} className="font-semibold text-link hover:underline">
        {t("issues.toolbar.reset")}
      </button>
    </p>
  );
}

/** The rows are as old as the read that brought them; while a filter's rows load, the previous rows
 *  keep the previous read's time (a new query key reads 0, which would age every row to "0s"). */
function useKeptReadAt(dataUpdatedAt: number): number {
  const atRef = useRef(dataUpdatedAt);
  if (dataUpdatedAt > 0) atRef.current = dataUpdatedAt;
  return atRef.current;
}

/** Shown while the previous rows stand under a filter whose own rows have not arrived. */
function SwitchingNotice() {
  const t = useCopy();
  return (
    <div role="status" className="fg-caption flex items-center gap-2 px-4 py-2 text-muted sm:px-6" data-testid="issues-switching">
      <Spinner size={14} />
      {t("issues.board.loading")}
    </div>
  );
}

export function IssuesListView({
  scope,
  onNewIssue,
  canWrite = true,
}: IssuesListViewProps) {
  const { projectId, slug } = scope;
  const view = useIssueListParams(slug);
  const { q, selection: statusSel, waiting, attention, unknownFilter, source, priority, createdBy, assignee, label, moduleId, sort, page, setParams } = view;
  const t = useCopy();
  const L = useLabel();
  const defaultPinLabel = `${t("issues.screen.title")}${q ? ` · "${q}"` : ""}`;
  const priorityOptions: ToolbarOption[] = [{ value: "", label: t("issues.filter.any") }, ...ISSUE_PRIORITIES.map((p) => ({ value: p, label: L("issuePriority", p) }))];

  useRoom(projectRoom(projectId));

  const issuesQ = useIssues(projectId, {
    q,
    priority,
    createdBy: createdBy || undefined,
    assignee: assignee || undefined,
    label: label || undefined,
    module: moduleId || undefined,
    status: statusSel.statuses ? [...statusSel.statuses] : undefined,
    source,
    waitingOn: waiting,
    attention,
    sort,
    page,
    pageSize: ISSUES_PAGE_SIZE,
  });
  const options = useIssueFilterOptions(projectId, moduleId);
  const stuck = useStuckReasons(projectId, "issue");
  const standings = useStandings(projectId);
  const patch = usePatchIssue();
  const {
    requestTransition,
    dialog: reasonDialog,
    isPending: transitionPending,
  } = useGuardedTransition();

  const rows = issuesQ.data?.items ?? [];
  useReportShown(rows.map((r) => r.displayId));
  const now = useKeptReadAt(issuesQ.dataUpdatedAt);
  const switching = issuesQ.isPlaceholderData;
  const total = issuesQ.data?.totalCount ?? 0;
  // the chips' counts are the search's own buckets, read under every filter but status: one query for rows and counts
  const counts = statusCounts(issuesQ.data?.extra?.buckets);
  const forecasts = new Map((useProjectForecast(projectId).data?.issues ?? []).map((i) => [i.key, i.forecast]));
  const clock = useEtaClock();
  const etaOf = (key: string, status: IssueStatus) => {
    const forecast = forecasts.get(key);
    return forecasts.size === 0 ? null : etaWords(status, expectedAt(issueEta(forecast, clock)), clock.now, clock.timeZone);
  };
  const pageCount = Math.max(1, Math.ceil(total / ISSUES_PAGE_SIZE));

  const actions: RowActions = {
    patch: patch.mutate,
    transition: ({ id, from, toStatus }) => requestTransition({ id, status: from }, toStatus),
    isPending: patch.isPending || transitionPending,
    canWrite,
  };

  const bulkEnabled = canWrite;
  const selection = usePageSelection(
    rows,
    JSON.stringify([q, statusSel.statuses, waiting, attention, source, priority, createdBy, assignee, label, moduleId, sort, page]),
  );

  const projectHasIssues = (counts?.all ?? 0) > 0;

  return (
    <>
      {reasonDialog}
      <IssuesToolbar
        waiting={{ value: waiting, onChange: (next) => setParams({ waiting: paramOfList(next, WAITING_ON), page: "" }) }}
        attention={{ value: attention, onChange: (next) => setParams({ attention: paramOfList(next, ATTENTION), page: "" }) }}
        status={{
          selection: statusSel,
          counts,
          onPreset: (p) => setParams({ status: PRESET_PARAM[p], page: "" }),
          onToggle: (st) => setParams({ status: paramOf(toggled(statusSel, st)), page: "" }),
        }}
        query={view.rawQ}
        onQuery={view.setRawQ}
        fields={[
          { param: "priority", title: t("issues.field.priority"), value: priority ?? "", options: priorityOptions },
          { param: "createdBy", title: t("issues.field.createdBy"), value: createdBy, options: options.creatorOptions },
          { param: "assignee", title: t("issues.field.assignee"), value: assignee, options: options.assigneeOptions },
          { param: "label", title: t("issues.field.label"), value: label, options: options.labelOptions },
          { param: "module", title: t("issues.field.module"), value: moduleId, options: options.moduleOptions },
          { param: "source", title: t("issues.field.source"), value: source ?? "", options: sourceOptionsOf(t) },
        ]}
        extraChips={[]}
        onParam={(param, value) => setParams({ [param]: value, page: "" })}
        onClear={view.isFiltered ? view.clearAll : undefined}
        trailing={<PinViewButton pathname={view.pathname} search={view.search} defaultLabel={defaultPinLabel} />}
      />

      <UnknownFilterNotice values={unknownFilter} onReset={view.clearAll} />

      {bulkEnabled && (
        <div className="px-4 sm:px-6">
          <BulkActionBar projectId={projectId} selectedRows={selection.selectedRows} onCleared={selection.clearSelection} />
        </div>
      )}

      {issuesQ.isLoading && <LoadingState label={t("issues.board.loading")} rows={6} />}

      {issuesQ.isError && (
        <div className="px-4 sm:px-6">
          <ErrorState
            title={t("issues.list.loadFailed")}
            message={formatApiError(issuesQ.error)}
            onRetry={() => void issuesQ.refetch()}
          />
        </div>
      )}

      {!issuesQ.isLoading && !issuesQ.isError && rows.length === 0 && (
        <IssuesEmptyState
          inModule={!!moduleId}
          isFiltered={view.isFiltered}
          projectHasIssues={projectHasIssues}
          onClear={view.clearAll}
          onNewIssue={onNewIssue}
        />
      )}

      {!issuesQ.isLoading && !issuesQ.isError && rows.length > 0 && (
        <>
          {switching && <SwitchingNotice />}
          <div aria-busy={switching} className={switching ? "opacity-50 transition-opacity" : "transition-opacity"}>
          <IssuesTable
            rows={rows}
            sort={sort}
            onSort={(next) => setParams({ sort: next !== DEFAULT_SORT ? next : "", page: "" })}
            slug={slug}
            actions={actions}
            now={now}
            stuck={stuck}
            waitingOf={(key) => standings.get(standingKeyOf("issue", key))?.waitingOn ?? null}
            etaOf={etaOf}
            memberNames={options.memberNames}
            selection={bulkEnabled ? selection : undefined}
          />
          </div>

          {pageCount > 1 && (
            <div className="flex justify-end px-4 py-4 sm:px-6">
              <Pagination
                page={page}
                pageCount={pageCount}
                onChange={(p) => setParams({ page: p > 1 ? String(p) : "" })}
              />
            </div>
          )}
        </>
      )}
    </>
  );
}
