
import {
  Checkbox,
  SortableTH,
  Table,
  TBody,
  TH,
  THead,
  TR,
  getCoreRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState,
} from "@/design";
import type { WaitingOnView } from "@/design";
import type { StuckReason } from "@/features/standing";
import { useCopy } from "@/lib/i18n/interface-language";
import type { Copy } from "@/lib/i18n/product-copy";
import { hasLiveAgentSession } from "../../waiting";
import type { EtaWords } from "../../eta-words";
import type { IssueRow, IssueSort } from "../../types";
import { IssueTableLine, type RowAssignee } from "../issue-row-actions";
import type { RowActions } from "../issue-table-row";
import { DEFAULT_SORT } from "./use-list-params";

/** The columns a phone leaves out: it keeps Issue and Status, and the next action rides the issue's second line. */
const NARROW_HIDDEN: ReadonlySet<string> = new Set(["waiting", "assignee", "eta", "updatedAt"]);

const columnsOf = (t: Copy): ColumnDef<IssueRow, unknown>[] => [
  { id: "createdAt", header: t("issues.col.issue"), enableSorting: true, sortDescFirst: true },
  { id: "status", header: t("issues.field.status"), enableSorting: false },
  { id: "waiting", header: t("issues.col.waiting"), enableSorting: false },
  { id: "assignee", header: t("issues.field.assignee"), enableSorting: false },
  { id: "eta", header: t("issues.col.eta"), enableSorting: false },
  { id: "updatedAt", header: t("issues.col.updated"), enableSorting: true, sortDescFirst: true },
];

/** The person an issue is assigned to, else the agent working it, named by the device its run is on. */
function assigneeOf(row: IssueRow, names: Map<string, RowAssignee>, t: Copy): RowAssignee | null {
  const person = row.assigneeId ? names.get(row.assigneeId) : undefined;
  if (person) return person;
  if (!hasLiveAgentSession(row.agentStatus)) return null;
  const live = row.agentSessions?.find((s) => hasLiveAgentSession(s.status));
  return { label: live?.deviceName ? t("issues.assignee.agentOn", { device: live.deviceName }) : t("issues.assignee.agent"), agent: true };
}

function sortToState(sort: IssueSort): SortingState {
  const [id, dir] = sort.split(":");
  return [{ id, desc: dir === "desc" }];
}

function stateToSort(state: SortingState): IssueSort {
  const first = state[0];
  if (!first) return DEFAULT_SORT;
  return `${first.id}:${first.desc ? "desc" : "asc"}` as IssueSort;
}

interface TableSelection {
  selected: ReadonlySet<string>;
  toggleRow: (id: string, next: boolean) => void;
  allOnPageSelected: boolean;
  someOnPageSelected: boolean;
  toggleAllOnPage: (next: boolean) => void;
}

/** One page of issues in one flush table, sorted on the server. */
export function IssuesTable({
  rows,
  sort,
  onSort,
  slug,
  actions,
  now,
  memberNames,
  selection,
  stuck,
  etaOf,
  waitingOf,
}: {
  rows: IssueRow[];
  sort: IssueSort;
  onSort: (next: IssueSort) => void;
  slug: string;
  actions: RowActions;
  now: number;
  memberNames: Map<string, RowAssignee>;
  /** Absent when the reader cannot act on rows in bulk. */
  selection?: TableSelection;
  /** Why each issue is stuck and who acts on it, by issue key, from the one standing read (REQ-48 BC-8, REQ-74 BC-5). */
  stuck: ReadonlyMap<string, StuckReason>;
  etaOf: (key: string, status: IssueRow["status"]) => EtaWords | null;
  /** Whom each open issue waits on, from the one standing read; null where it is finished or the read has not answered. */
  waitingOf: (key: string) => WaitingOnView | null;
}) {
  const t = useCopy();
  const columns = columnsOf(t);
  const sorting = sortToState(sort);
  const sortTable = useReactTable<IssueRow>({
    columns,
    data: rows,
    manualSorting: true,
    enableSortingRemoval: true,
    getCoreRowModel: getCoreRowModel(),
    state: { sorting },
    onSortingChange: (updater) => {
      onSort(stateToSort(typeof updater === "function" ? updater(sorting) : updater));
    },
  });
  const headers = sortTable.getHeaderGroups()[0]?.headers ?? [];

  return (
    <Table aria-label={t("issues.screen.title")} className="md:min-w-215">
      <THead>
        <TR>
          {selection && (
            <TH className="w-9 pr-0">
              <Checkbox
                checked={selection.allOnPageSelected}
                indeterminate={selection.someOnPageSelected}
                onChange={selection.toggleAllOnPage}
                ariaLabel={t("issues.table.selectAll")}
              />
            </TH>
          )}
          {headers.map((header) => (
            <SortableTH
              key={header.id}
              header={header}
              className={NARROW_HIDDEN.has(header.id) ? "max-md:hidden" : undefined}
            />
          ))}
          <TH className="sr-only">{t("issues.table.actions")}</TH>
        </TR>
      </THead>
      <TBody>
        {rows.map((row) => (
          <IssueTableLine
            key={row.id}
            row={row}
            slug={slug}
            actions={actions}
            now={now}
            stuck={stuck.get(row.displayId)?.line ?? null}
            assignee={assigneeOf(row, memberNames, t)}
            eta={etaOf(row.displayId, row.status)}
            waiting={waitingOf(row.displayId)}
            selection={
              selection
                ? {
                    selected: selection.selected.has(row.id),
                    onToggle: (next) => selection.toggleRow(row.id, next),
                  }
                : undefined
            }
          />
        ))}
      </TBody>
    </Table>
  );
}
