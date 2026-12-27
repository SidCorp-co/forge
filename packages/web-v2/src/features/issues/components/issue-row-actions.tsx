// Calmer issue row renderers for the Issues list (ISS-293 redesign).

import {
  Avatar,
  Checkbox,
  EnumBadge,
  enumLabel,
  Icon,
  IconButton,
  Menu,
  type MenuItem,
  MonoTag,
  Spinner,
  StatusBadge,
  TD,
  Tooltip,
  TR,
  type WaitingOnView,
} from "@/design";
import { useCopy, useInterfaceLanguage, useLabel, useTimeFormat } from "@/lib/i18n/interface-language";
import type { Copy } from "@/lib/i18n/product-copy";
import { useRouter } from "@/lib/navigation/router";
import { useState } from "react";
import { initials, liveDependencies, workStepOf } from "../derive";
import type { EtaWords } from "../eta-words";
import { useStatusTone } from "../release-approval";
import {
  deriveQueuedStep,
  hasLiveAgentSession,
  queuedChipStatus,
  type QueuedStepView,
} from "../waiting";
import { agentHoldsEdit, heldByAgent } from "../edit-lock";
import { useGateReading } from "../gate-reading";
import {
  ISSUE_COMPLEXITIES,
  ISSUE_PRIORITIES,
  type IssueFailureInfo,
  type IssueRow,
} from "../types";
import {
  type RowActions,
  type RowSelection,
  LastWriteCell,
} from "./issue-table-row";
import { WaitingCell } from "./waiting-cell";
import { WaitingOnPersonChip } from "./waiting-on-person-chip";

/** ISS-700 — shared row-open behaviour: a pending flag set synchronously
 *  before navigation (so the row can dim + show a spinner) and a double-click
 *  guard (a second click during the pending window no-ops). The list stays
 *  mounted through client nav, so `pending` naturally clears on unmount —
 *  no reset needed. */
function useOpenIssue(slug: string, id: string) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const open = () => {
    if (pending) return;
    setPending(true);
    router.push(`/projects/${slug}/issues/${id}`);
  };
  return { open, pending };
}

/** ISS-700 — step · reason · time label for the Failed-badge tooltip. Falls
 *  back to a calm line when no failure data reached the row (AC #2). */
function failureTooltipLabel(t: Copy, step: string, when: string, info?: IssueFailureInfo | null): string {
  if (!info) return t("issues.failure.none");
  const reason = info.failureReason?.trim();
  const short = reason && reason.length > 140 ? `${reason.slice(0, 139)}…` : reason;
  const failed = t("issues.failure.stepFailed", { step });
  return short ? `${failed} · ${short} · ${when}` : `${failed} · ${when}`;
}

const hasLiveAgent = (s: IssueRow["agentStatus"]): boolean =>
  s === "running" || s === "queued" || s === "failed";

/** Compact execution-state chip — rendered only while an agent is live. The
 *  `failed` chip is wrapped in a `Tooltip` (AC #1) showing the failed step,
 *  reason, and timestamp — non-Failed statuses never get one (AC #6). */
function AgentChip({
  agentStatus,
  failureInfo,
}: {
  agentStatus: IssueRow["agentStatus"];
  failureInfo?: IssueFailureInfo | null;
}) {
  const t = useCopy();
  const L = useLabel();
  const time = useTimeFormat();
  if (!hasLiveAgent(agentStatus)) return null;
  const status =
    agentStatus === "running"
      ? "running"
      : agentStatus === "queued"
        ? "queued"
        : "failed";
  const chip = <StatusBadge family="run" value={status} />;
  if (status !== "failed") return chip;
  return (
    <Tooltip label={failureTooltipLabel(t, failureInfo ? L("workStep", failureInfo.failedStep) : "", failureInfo ? time.relative(failureInfo.failedAt) : "", failureInfo)} multiline>
      {chip}
    </Tooltip>
  );
}

/** ISS-436 merged status cell: the issue's lifecycle chip, the live agent's chip, and the gate
 *  holding a queued step — three chips, each carrying a fact something recorded. */
export function StatusCell({ row, part = "all" }: { row: IssueRow; part?: "all" | "lifecycle" | "live" }) {
  const queuedStep = deriveQueuedStep(
    row.pipelineHealth,
    hasLiveAgentSession(row.agentStatus),
  );
  const tone = useStatusTone(row.status);
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {part !== "live" && (
        <span className="whitespace-nowrap" data-testid="issue-status">
          <StatusBadge family="issue" value={row.status} step={workStepOf(row)} tone={tone} size="sm" />
        </span>
      )}
      {part !== "lifecycle" && <AgentChip agentStatus={row.agentStatus} failureInfo={row.failureInfo} />}
      {part !== "lifecycle" && queuedStep && <QueuedChip step={queuedStep} />}
    </div>
  );
}

/** ISS-903 — a queued step with no session, labelled with the gate holding it
 *  (or with "Queued" when nothing is). Colour resolves through an existing
 *  StatusKey's tone, like every other chip. */
function QueuedChip({ step }: { step: QueuedStepView }) {
  const t = useCopy();
  const language = useInterfaceLanguage();
  const gate = useGateReading(step.gate);
  const chip = (
    <StatusBadge family="run" value={queuedChipStatus(step)} label={gate?.short ?? t("issues.queued")} />
  );
  if (!gate) return chip;
  return (
    <Tooltip label={`${enumLabel("jobType", step.jobType, language)} · ${gate.detail}`} multiline>
      {chip}
    </Tooltip>
  );
}

/**
 * Build the flat list of menu items for a row's overflow ⋯ action. The current
 * value of each field is skipped so every item is an actual change. Labels are
 * prefixed (`Status:` / `Priority:` / …) so the flat list still reads clearly.
 */
function useRowMenuItems(
  row: IssueRow,
  actions: RowActions,
  open: () => void,
): MenuItem[] {
  const t = useCopy();
  const L = useLabel();
  const items: MenuItem[] = [
    { label: t("issues.row.open"), icon: "arrowRight", onSelect: open },
  ];

  if (actions.canWrite === false) return items;

  if (heldByAgent(row.status, row.agentStatus)) {
    items.push({ label: agentHoldsEdit(t), disabled: true, separatorBefore: true });
    return items;
  }

  for (const g of row.moves) {
    items.push({
      label: `${t("issues.field.status")}: ${L("issueStatus", g.to)}`,
      danger: g.kind === "discard",
      separatorBefore: g.startsGroup,
      onSelect: () => actions.transition({ id: row.id, from: row.status, toStatus: g.to }),
    });
  }
  for (const p of ISSUE_PRIORITIES) {
    if (p === row.priority) continue;
    items.push({
      label: `${t("issues.field.priority")}: ${L("issuePriority", p)}`,
      onSelect: () => actions.patch({ id: row.id, body: { priority: p } }),
    });
  }
  for (const c of ISSUE_COMPLEXITIES) {
    if (c === row.complexity) continue;
    items.push({
      label: `${t("issues.field.complexity")}: ${t(`issues.complexity.${c}` as never)}`,
      onSelect: () => actions.patch({ id: row.id, body: { complexity: c } }),
    });
  }
  if (row.complexity) {
    items.push({
      label: `${t("issues.field.complexity")}: ${t("issues.complexity.clear")}`,
      onSelect: () => actions.patch({ id: row.id, body: { complexity: null } }),
    });
  }
  return items;
}

/** Overflow row-action menu (⋯). Disabled while a mutation is in flight. */
function RowMenu({
  row,
  actions,
  open,
}: {
  row: IssueRow;
  actions: RowActions;
  open: () => void;
}) {
  const items = useRowMenuItems(row, actions, open);
  const t = useCopy();
  return (
    <Menu
      align="right"
      items={items}
      trigger={
        <IconButton
          icon="more"
          size="sm"
          variant="ghost"
          aria-label={t("issues.row.actions")}
          disabled={actions.isPending}
        />
      }
    />
  );
}

/** Who the row is with: the person it is assigned to, else the device a live agent run is on. */
export interface RowAssignee {
  label: string;
  agent: boolean;
}

function AssigneeCell({ assignee }: { assignee: RowAssignee | null }) {
  if (!assignee) return <span className="fg-caption text-subtle">—</span>;
  return (
    <span className="flex min-w-0 max-w-48 items-center gap-2" title={assignee.label}>
      {assignee.agent ? (
        <span className="inline-flex size-5.5 flex-none items-center justify-center rounded-pill bg-accent-tint text-accent-text">
          <Icon name="agent" size={13} />
        </span>
      ) : (
        <Avatar initials={initials(assignee.label)} size={22} />
      )}
      <span className="fg-caption truncate text-muted">{assignee.label}</span>
    </span>
  );
}

/** Since the row was last written, against the table's one instant; every row has one, a settled issue included. */
const msSinceWrite = (row: IssueRow, now: number): number | null => {
  const at = Date.parse(row.updatedAt);
  return Number.isNaN(at) || now <= 0 ? null : Math.max(0, now - at);
};

function actionLine(t: Copy, row: IssueRow, eta: EtaWords | null): string | null {
  const blocker = liveDependencies(row.dependencies).incoming.find((e) => e.kind === "blocks" && e.holds);
  if (blocker) return t("issues.row.blockedBy", { key: blocker.fromDisplayId ?? t("issues.deps.anIssue") });
  return eta?.overdue ? eta.text : null;
}

export function IssueTableLine({
  row,
  slug,
  actions,
  selection,
  assignee,
  now,
  stuck,
  eta,
  waiting,
}: {
  row: IssueRow;
  slug: string;
  actions: RowActions;
  selection?: RowSelection;
  assignee: RowAssignee | null;
  /** One instant for the whole table, so the waiting figures on two rows are a
   *  comparison and not two independent readings of the clock. */
  now: number;
  /** Why core reads this issue stuck and who acts on it, from the one standing read, or null. */
  stuck: string | null;
  eta: EtaWords | null;
  waiting: WaitingOnView | null;
}) {
  const { open, pending } = useOpenIssue(slug, row.id);
  const t = useCopy();
  const next = actionLine(t, row, eta);

  return (
    <TR
      className={`group cursor-pointer ${pending ? "opacity-60" : ""}`}
      aria-busy={pending}
      data-row-key={row.displayId}
      onClick={(e) => {
        // a click on the row opens the issue, but not one that lands on a control inside it (a chip's menu, the checkbox, the row menu)
        if ((e.target as HTMLElement).closest("button, a, input, [role=menu], [role=menuitem]")) return;
        open();
      }}
    >
      {selection && (
        <TD className="w-9 pr-0 max-md:w-7 max-md:pl-3">
          {/* the row ignores a click that lands on a button, so the checkbox needs no wrapper */}
          <Checkbox
            checked={selection.selected}
            onChange={selection.onToggle}
            disabled={actions.isPending}
            ariaLabel={t("issues.row.select", { key: row.displayId })}
          />
        </TD>
      )}
      <TD className="w-full max-w-0 max-md:px-2 md:min-w-70" data-testid="issue-id-cell">
        <div className="flex min-w-0 flex-col gap-0.5 max-md:flex-row max-md:flex-wrap max-md:items-center max-md:gap-x-2">
          <div className="flex min-w-0 items-center gap-2 max-md:contents">
            <button
              type="button"
              onClick={open}
              aria-label={t("issues.row.openKey", { key: row.displayId })}
              className="flex-none cursor-pointer rounded-sm hover:opacity-80 focus-visible:outline-none focus-visible:shadow-focus max-md:order-3"
            >
              <MonoTag hue="cobalt">{row.displayId}</MonoTag>
            </button>
            <button
              type="button"
              onClick={open}
              aria-label={t("issues.row.openTitled", { key: row.displayId, title: row.title })}
              className="group/title min-w-0 cursor-pointer rounded-sm text-left focus-visible:outline-none focus-visible:shadow-focus max-md:order-1 max-md:basis-full"
            >
              <span data-testid="issue-title" className="fg-body-sm block truncate text-fg group-hover/title:text-accent-text group-hover/title:underline max-md:line-clamp-2 max-md:whitespace-normal">{row.title}</span>
            </button>
            {pending && <Spinner size={14} className="max-md:order-3" />}
            {row.priority !== "none" && (
              <span className="flex-none max-md:order-3" data-testid="issue-priority">
                <EnumBadge family="priority" value={row.priority} />
              </span>
            )}
            <span className="contents max-md:[&>*]:order-3">
              <WaitingOnPersonChip since={row.waitingOnPersonSince} now={now} />
            </span>
          </div>
          {next ? (
            <span className={`fg-caption truncate max-md:order-2 max-md:basis-full ${eta?.overdue && next === eta.text ? "text-danger" : "text-muted"}`} data-testid="issue-next-line">
              {next}
            </span>
          ) : waiting ? (
            <span className="min-w-0 max-md:order-2 max-md:basis-full md:hidden" data-testid="issue-waiting-line">
              <WaitingCell w={waiting} />
            </span>
          ) : null}
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 max-md:order-4 md:hidden" data-testid="issue-phone-line">
            <StatusCell row={row} part="live" />
            <LastWriteCell ms={msSinceWrite(row, now)} stuck={stuck} exact={row.updatedAt} />
          </span>
        </div>
      </TD>
      <TD className="max-md:px-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <StatusCell row={row} part="lifecycle" />
          <span className="max-md:hidden">
            <StatusCell row={row} part="live" />
          </span>
        </div>
      </TD>
      <TD className="max-w-60 max-md:hidden" data-testid="issue-waiting-cell">
        {waiting ? <WaitingCell w={waiting} /> : <span className="fg-caption text-subtle">—</span>}
      </TD>
      <TD className="max-w-50 max-md:hidden">
        <AssigneeCell assignee={assignee} />
      </TD>
      <TD className="whitespace-nowrap max-md:hidden" data-testid="issue-eta-cell">
        {eta ? (
          <span className={eta.overdue ? "fg-caption font-semibold text-danger" : "fg-caption text-muted"} title={eta.was ? t("issues.eta.expected", { when: eta.was }) : undefined}>
            {eta.text || "—"}
          </span>
        ) : (
          <span className="fg-caption text-subtle">—</span>
        )}
      </TD>
      <TD className="whitespace-nowrap max-md:hidden">
        <LastWriteCell ms={msSinceWrite(row, now)} stuck={stuck} exact={row.updatedAt} />
      </TD>
      <TD className="w-px text-right max-md:px-1">
        <div className="opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 max-lg:opacity-100">
          <RowMenu row={row} actions={actions} open={open} />
        </div>
      </TD>
    </TR>
  );
}
