import { useRouter } from "@/lib/navigation/router";
import { useCopy, useInterfaceLanguage } from "@/lib/i18n/interface-language";
import { Badge, HealthDot, Icon, MonoTag, StatusBadge, Tooltip } from "@/design";
import type { Copy, ProductCopyKey } from "@/lib/i18n/product-copy";
import { IssueRefBadge } from "@/features/issues";
import { RunWorkLine } from "@/features/run-control";
import { said } from "@/lib/i18n/said";
import { Link } from "@/lib/navigation/router";
import { issueHref } from "@/lib/routes/issues";
import {
  type StuckRuns,
  deriveLiveness,
  isAwaitingReply,
  sessionKind,
  sessionWhat,
  statusToChip,
  classifySessionOutcome,
  failureReasonLabel,
  SESSION_KIND_KEY,
  type AgentSessionDisplayStatus,
  type AgentSessionKind,
  type SessionRow,
} from "../types";

/** How many of a run's issues its row links; the title's hover links every one. */
const LINKED_ISSUES = 3;

/** `m ss` / `s` countdown for the reap-window label. */
function formatCountdown(ms: number, t: Copy): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(s / 60);
  if (m > 0) return t("sessions.reapIn.minutes", { m, s: String(s % 60).padStart(2, "0") });
  return t("sessions.reapIn.seconds", { s });
}

/** Title + issue/agent identity shared by table + card layouts. The title
 *  opens the session detail (when a slug is resolvable); the issue tag links
 *  back to the issue. A run is titled by its work and links the first issues
 *  it carries, its hover every one (ISS-2094). */
export function SessionIdentity({
  row,
  slug,
  onOpen,
}: {
  row: SessionRow;
  slug?: string;
  onOpen?: () => void;
}) {
  const router = useRouter();
  const t = useCopy();
  const issueId = row.metadata?.issueId;
  const kind = sessionKind(row);
  const language = useInterfaceLanguage();
  const what = sessionWhat(row);
  const otherwise = what ? said(what, language) : row.title?.trim() || t("sessions.untitled");
  const work = row.work ?? [];
  return (
    <div className="min-w-0">
      <RunWorkLine work={work} slug={slug} otherwise={otherwise} className="fg-body-sm">
        {(title) =>
          onOpen ? (
            <button type="button" onClick={onOpen} className="block min-w-0 truncate text-left text-fg hover:text-accent-text focus-visible:outline-none">
              {title}
            </button>
          ) : (
            <span className="min-w-0 truncate text-fg">{title}</span>
          )
        }
      </RunWorkLine>
      <div className="mt-1 flex flex-wrap items-center gap-1.5">
        {/* Pipeline (job-driven) vs interactive chat: a running chat spawns no job (ISS-378 AC#4). */}
        <MonoTag hue={kind === "chat" ? "flame" : "cobalt"}>{t(`sessions.kindWord.${kind}` as ProductCopyKey)}</MonoTag>
        {slug
          ? work.slice(0, LINKED_ISSUES).map((w) => (
              <Link key={w.key} href={issueHref(slug, w.key)} title={w.title} className="font-mono text-12 text-link hover:underline">
                {w.key}
              </Link>
            ))
          : null}
        {issueId &&
          (slug ? (
            <IssueRefBadge id={issueId} slug={slug} />
          ) : (
            <span className="fg-caption truncate">{issueId}</span>
          ))}
        {/* Jump to the pipeline-run timeline (ISS-378 AC#3). */}
        {row.pipelineRunId && (
          <Tooltip label={t("sessions.openRunTimeline")}>
            <button
              type="button"
              onClick={() => router.push(`/ops?run=${row.pipelineRunId}`)}
              className="inline-flex items-center gap-1 focus-visible:outline-none"
            >
              <MonoTag hue="neutral">
                <Icon name="pipeline" size={11} className="-mt-px inline" /> {t("sessions.runWord")}
              </MonoTag>
            </button>
          </Tooltip>
        )}
      </div>
    </div>
  );
}

/** Runner/device cell: friendly name (or short id for an unknown owner's
 *  device) + a shared-threshold alive/stale dot for live sessions. */
export function RunnerCell({
  row,
  deviceName,
  display,
  now,
  stuck,
}: {
  row: SessionRow;
  deviceName?: string;
  display: AgentSessionDisplayStatus;
  now: number;
  stuck: StuckRuns;
}) {
  if (!row.deviceId) return <span className="fg-caption text-subtle">—</span>;
  const live = display === "running" || display === "stalled";
  const liveness = live ? deriveLiveness(row, stuck, now) : null;
  const health =
    liveness?.state === "stale" || liveness?.state === "reaping"
      ? "attention"
      : liveness?.state === "alive"
        ? "healthy"
        : null;
  return (
    <div className="flex items-center gap-1.5 overflow-hidden">
      {health && <HealthDot health={health} withLabel={false} />}
      {deviceName ? (
        <span className="truncate fg-body-sm text-muted" title={deviceName}>
          {deviceName}
        </span>
      ) : (
        <MonoTag hue="neutral">{row.deviceId.slice(0, 8)}</MonoTag>
      )}
    </div>
  );
}

export function StatusCell({
  row,
  display,
  stage,
  now,
  stuck,
}: {
  row: SessionRow;
  display: AgentSessionDisplayStatus;
  stage: string | undefined;
  now: number;
  stuck: StuckRuns;
}) {
  const t = useCopy();
  const language = useInterfaceLanguage();
  const liveness = deriveLiveness(row, stuck, now);
  // ISS-664 — a finished interactive chat awaiting the owner's reply gets its
  // own distinct chip (the `waiting` StatusKey — amber "a human must act"),
  // taking priority over the generic idle→paused mapping used everywhere else
  // (ChatScreen/SessionScreen keep that mapping unchanged; this is list-only).
  const awaitingReply = isAwaitingReply(row);
  const outcome = classifySessionOutcome(display, row.failureReason, language);
  const chipStatus = awaitingReply
    ? "waiting"
    : outcome.bucket === "active"
      ? statusToChip(display)
      : outcome.statusKey;
  const reason = failureReasonLabel(row.failureReason, language) ?? row.failureReason ?? null;
  const showReason =
    !!reason && (display === "failed" || display === "stalled" || display === "cancelled_stale");
  const subLine = showReason ? reason : display === "cancelled" ? outcome.label : null;
  // Red reason text only for a genuine failure; swept/cleanup reads subtle.
  const reasonColor = outcome.bucket === "failed" ? "var(--warn-11)" : "var(--fg-subtle)";
  return (
    <div className="flex flex-col items-start gap-1">
      {!awaitingReply && outcome.tooltip ? (
        <Tooltip label={outcome.tooltip}>
          <StatusBadge family="run" value={chipStatus} stage={stage} size="md" />
        </Tooltip>
      ) : (
        <StatusBadge family="run" value={chipStatus} stage={stage} size="md" />
      )}
      {subLine && (
        <span className="fg-caption" style={{ color: reasonColor }}>
          {subLine}
        </span>
      )}
      {liveness.state === "stale" && liveness.reapInMs != null && (
        <span className="fg-caption text-subtle">
          {t("sessions.autoRecovers", { in: formatCountdown(liveness.reapInMs, t) })}
        </span>
      )}
      {liveness.state === "reaping" && (
        <span className="fg-caption text-subtle">{t("sessions.awaitingRecovery")}</span>
      )}
    </div>
  );
}

/** What species the row says it is: one word per kind, four of them. */
const KIND_TONE = {
  master: "accent",
  run_session: "cobalt",
  pipeline: "neutral",
  chat: "neutral",
} as const satisfies Record<AgentSessionKind, "neutral" | "accent" | "cobalt">;

export function SessionKindTag({ row }: { row: SessionRow }) {
  const t = useCopy();
  const kind = sessionKind(row);
  return <Badge tone={KIND_TONE[kind]}>{t(SESSION_KIND_KEY[kind])}</Badge>;
}
