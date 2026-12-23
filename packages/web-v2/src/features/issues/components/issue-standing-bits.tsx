
// What an issue's standing (core `issues/standing.ts`) says, put into the shared design pieces: the
// list row, whose turn as the shared WaitingOn and banner, the step bar, the criteria bar, and the
// facts the peek and the full page's rail show. Nothing here decides whose turn it is.

import type { Forecast } from "@forge/contracts/forecast";
import type { IssueStanding, IssueStandingRow } from "@forge/contracts/issue-standing";
import { WORK_STEPS } from "@forge/contracts/issue-vocabulary";
import { Link } from "@/lib/navigation/router";
import type { ReactNode } from "react";
import {
  ActorChip,
  type BannerTone,
  Fact,
  type ListRowView,
  MarkStrip,
  type MarkView,
  StatusBadge,
  StepBar,
  WaitBanner,
  WaitingOn,
} from "@/design";
import { EtaCell, EtaInline } from "@/features/forecast";
import { type Eta, type EtaClock, etaOfForecast } from "@/features/forecast";
import { ETA_COPY } from "@/lib/i18n/eta-copy";
import { feedbackHref } from "@/lib/routes/feedback";
import { requirementHref } from "@/lib/routes/requirements";
import { useCopy, useInterfaceLanguage, useLabel, useTimeFormat } from "@/lib/i18n/interface-language";
import type { Copy } from "@/lib/i18n/product-copy";
import { useFactOnce } from "@/lib/facts-once";
import { said, saidView } from "@/lib/i18n/said";
import { personText } from "@/lib/person-text";
import { issueHref } from "@/lib/routes/issues";
import { Written } from "@/lib/i18n/written";

const sentenceStart = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export const issueBadge = (r: Pick<IssueStandingRow, "status" | "standing">) => (
  <StatusBadge family="issue" value={r.status} step={r.standing.step} tone={r.standing.tone} />
);

/** The words a list row is drawn in: the chrome reader and the date and time formatter of the interface language. */
export interface RowWords {
  t: Copy;
  time: ReturnType<typeof useTimeFormat>;
}

/** The row words of the interface language, for `issueRowView`. */
export function useRowWords(): RowWords {
  const t = useCopy();
  const time = useTimeFormat();
  return { t, time };
}

/**
 * The secondary line, by name: its module and its requirement, and a high priority (ISS-1072). The
 * keys, criterion codes, the feedback it came from and how many criteria are met are the peek's and
 * the page's, read on demand.
 */
function factsLine(r: IssueStandingRow, t: Copy): string[] {
  const s = r.standing;
  const parts: string[] = [];
  if (s.module) parts.push(s.module.name);
  if (s.requirement) parts.push(s.requirement.title);
  if (r.priority === "high" || r.priority === "critical") parts.push(r.priority === "critical" ? t("issues.facts.critical") : t("issues.facts.high"));
  return parts;
}

/** A wait on one of its blockers names the blocker's role, its key and title in the tooltip; any other wait names whom core says. */
function waitCell(r: IssueStandingRow, t: Copy): ReactNode {
  const w = r.standing.waitingOn;
  const blocker = w.kind === "issue" ? r.standing.blockedBy.find((b) => b.key === w.ref) : undefined;
  return <WaitingOn w={w} whoNode={blocker ? <span title={`${blocker.key} ${blocker.title}`}>{t("issues.waits.blocker")}</span> : undefined} />;
}

/** An issue's ETA from the project forecast; null while the forecast has not answered for it. */
export const issueEta = (forecast: Forecast | undefined, clock: EtaClock): Eta | null => (forecast ? etaOfForecast(forecast, clock) : null);

export const issueRowView =
  (slug: string, { t, time }: RowWords, eta?: { of: (key: string) => Eta | null; clock: EtaClock; since?: ReadonlyMap<string, string> }) =>
  (r: IssueStandingRow): ListRowView => {
    const at = eta?.since?.get(r.key) ?? r.standing.touchedAt;
    return {
      key: r.key,
      href: issueHref(slug, r.key),
      title: <Written text={r.title} lang={r.writtenLang} />,
      facts: factsLine(r, t),
      ...(eta ? { eta: <EtaCell eta={eta.of(r.key)} clock={eta.clock} /> } : {}),
      state: issueBadge(r),
      waitingOn: waitCell(r, t),
      owner: r.standing.owner ? (
        <ActorChip name={r.standing.owner.name ?? t("issues.facts.unknown")} kind={r.standing.owner.kind} size={20} />
      ) : (
        <span className="text-subtle">{t("issues.facts.noOwner")}</span>
      ),
      age: { text: time.age(at), title: t("needs.lastActivity", { at: time.dateTime(at) }) },
      dim: r.standing.attentionGroup === "done",
    };
  };

const BANNER: Record<IssueStanding["attentionGroup"], BannerTone> = {
  moving: "agent",
  stuck: "blocked",
  queued: "calm",
  paused: "calm",
  done: "calm",
};

/** The peek's one line: whom the issue waits on and for what, the rule on hover. */
export function IssueBanner({ standing, className }: { standing: IssueStanding; className?: string }) {
  const t = useCopy();
  const w = saidView(standing.waitingOn, useInterfaceLanguage());
  const g = standing.attentionGroup;
  return (
    <WaitBanner
      tone={BANNER[g]}
      head={g === "done" ? `${t("issues.attention.done")}.` : g === "stuck" ? t("issues.banner.stuck") : t("issues.banner.waitingOn", { who: w.who })}
      body={g === "done" ? t("issues.banner.nothingOwed") : g === "stuck" ? `${w.who}${w.act ? ` · ${w.act}` : ""}` : w.act}
      rule={w.rule}
      className={className}
      testId="issue-banner"
    />
  );
}

const STUCK_STATES = ["blocked", "overdue", "no_owner", "nobody_serves", "draft_carrier"] as const;

const personRead = (text: string, developer: boolean) => (developer ? text : personText(text));

/** The stuck reading as a short state: a release hold reads as one, else core's stuck code; a code this build does not know reads as one generic word. */
export function stuckStateKey(standing: Pick<IssueStanding, "releaseHold" | "times">) {
  if (standing.releaseHold) return "issues.stuckState.releaseHeld" as const;
  const code = standing.times.stuck?.code;
  const known = STUCK_STATES.find((c) => c === code);
  return known ? (`issues.stuckState.${known}` as const) : ("issues.stuckState.unknown" as const);
}

export function personStuckEffect(standing: Pick<IssueStanding, "waitingOn">, language: ReturnType<typeof useInterfaceLanguage>): string | null {
  const w = saidView(standing.waitingOn, language);
  const text = [w.who, w.act].filter(Boolean).join(" · ");
  return personRead(text, false) ?? (w.who ? [w.who, personText(w.act)].filter(Boolean).join(" · ") : null);
}

/**
 * The issue page's Stuck banner (REQ-48 BC-5; ISS-680): a person reads a short state and whom it
 * waits on for what. Core's own sentence (`times.stuck`) and the rule — a hold's code and reason,
 * a path — are agent text, drawn in the Developer view alone. An issue not stuck draws none.
 */
export function IssueStuckBanner({ standing, developer = false, className }: { standing: IssueStanding; developer?: boolean; className?: string }) {
  const t = useCopy();
  const language = useInterfaceLanguage();
  const stuck = standing.attentionGroup === "stuck" ? standing.times.stuck : null;
  const w = saidView(standing.waitingOn, language);
  const effectText = [w.who, w.act].filter(Boolean).join(" · ");
  // Now says it already, and the question and answered cards say it again: each fact once per page (REQ-43 BC-5)
  const effectOnce = useFactOnce(stuck ? effectText : null, 1);
  if (!stuck) return null;
  const reason = said(stuck.says.reason, language);
  const plain = (text: string | null | undefined) => (text ?? "").trim().replace(/\.$/, "").toLowerCase();
  const reasonShown = developer && plain(reason) !== plain(w.rule);
  // a person's banner names whom the issue waits on and, where it survives the person-view guard, for what; one with
  // nobody to name is drawn no more (REQ-43 BC-9, BC-7)
  const whole = personRead(effectText, developer);
  const effect = !effectOnce ? null : (whole ?? (developer || !w.who ? null : [w.who, personText(w.act)].filter(Boolean).join(" · ")));
  if (!developer && !effect) return null;
  return (
    <WaitBanner
      tone="blocked"
      head={t("issues.banner.stuck")}
      body={developer ? t(stuckStateKey(standing)) : ""}
      effect={effect ?? undefined}
      rule={developer ? w.rule : undefined}
      className={className}
      testId="issue-stuck-banner"
    >
      {reasonShown ? (
        <span className="block text-12 text-muted" data-testid="issue-stuck-detail">
          {reason}
        </span>
      ) : null}
    </WaitBanner>
  );
}

/** Triage → … → Release with the current step lit; an issue past release is all done. */
export function IssueSteps({ standing, caption = true, named = true }: { standing: IssueStanding; caption?: boolean; named?: boolean }) {
  const t = useCopy();
  const L = useLabel();
  const time = useTimeFormat();
  const over = standing.state === "awaiting_release" || standing.state === "closed";
  const at = standing.step ? WORK_STEPS.indexOf(standing.step) : -1;
  if (!over && at < 0) return null;
  return (
    <StepBar
      steps={WORK_STEPS.map((step, i) => ({
        key: step,
        label: L("workStep", step),
        state: over || i < at ? "done" : i === at ? "now" : "next",
        tone: standing.tone === "you" ? "you" : "run",
      }))}
      caption={
        caption && !over && standing.stepStartedAt ? (
          <span title={time.dateTime(standing.stepStartedAt)}>
            {t("issues.steps.since", { step: L("workStep", standing.step ?? ""), at: time.relative(standing.stepStartedAt) })}
          </span>
        ) : undefined
      }
      named={named}
    />
  );
}

/** One mark per step and per criterion, the peek's at-a-glance strip: "Steps ▮▮▮▯ Test · Criteria ▮▮▯▯ 2 of 4 met". */
export function IssueStrip({ standing }: { standing: IssueStanding }) {
  const t = useCopy();
  const L = useLabel();
  const over = standing.state === "awaiting_release" || standing.state === "closed";
  const at = standing.step ? WORK_STEPS.indexOf(standing.step) : -1;
  const c = standing.criteria;
  const unjudged = Math.max(0, c.total - c.met - c.failing - c.skipped);
  const crit: MarkView[] = [
    ...Array.from({ length: c.met }, (_, i) => ({ key: `m${i}`, label: t("issues.crit.met"), tone: "ready" as const })),
    ...Array.from({ length: c.failing }, (_, i) => ({ key: `f${i}`, label: t("issues.crit.failing"), tone: "err" as const })),
    ...Array.from({ length: c.skipped }, (_, i) => ({ key: `s${i}`, label: t("issues.crit.skipped"), tone: "neutral" as const })),
    ...Array.from({ length: unjudged }, (_, i) => ({ key: `u${i}`, label: t("issues.crit.unjudged") })),
  ];
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-12 text-muted" data-testid="issue-strip">
      {over || at >= 0 ? (
        <span className="inline-flex items-center gap-2">
          {t("issues.steps.title")}
          <MarkStrip
            size="sm"
            marks={WORK_STEPS.map((step, i) => ({
              key: step,
              label: over || i < at ? t("common.stepDone", { label: L("workStep", step) }) : i === at ? t("common.stepNow", { label: L("workStep", step) }) : t("common.stepNext", { label: L("workStep", step) }),
              fill: over || i < at ? "var(--neutral-11)" : i === at ? undefined : "var(--neutral-7)",
              tone: i === at && !over ? (standing.tone === "you" ? "you" : "run") : undefined,
            }))}
          />
          <span className="text-fg">{over ? t("common.statusKey.done") : L("workStep", standing.step ?? "")}</span>
        </span>
      ) : null}
      <span className="inline-flex items-center gap-2">
        {t("issues.tab.criteria")}
        {c.total ? (
          <>
            <MarkStrip size="sm" marks={crit} />
            <span className="text-fg">{t("issues.crit.ofMet", { met: c.met, total: c.total })}</span>
          </>
        ) : (
          <span className="text-subtle">{t("issues.steps.none")}</span>
        )}
      </span>
    </div>
  );
}

/** The peek's facts, each once and each beside where it comes from: whom it waits on, the
 *  requirement it serves, its module, its branch, its owner. State and whose turn are the head's
 *  and the banner's, so they are not repeated here. */
export function IssuePeekProperties({
  row,
  slug,
  forecast,
  clock,
}: {
  row: IssueStandingRow;
  slug: string;
  forecast?: Forecast | undefined;
  clock: EtaClock;
}) {
  const s = row.standing;
  const t = useCopy();
  const language = useInterfaceLanguage();
  const sub = (text: ReactNode) => <span className="mt-0.5 block text-12 text-subtle">{text}</span>;
  return (
    <div className="divide-y divide-line-divider" data-testid="issue-peek-facts">
      {s.attentionGroup !== "done" ? (
        <Fact label={t("issues.facts.waitsOn")}>
          <span className="min-w-0">
            <WaitingOn w={s.waitingOn} />
            {s.waitingOn.rule ? sub(sentenceStart(said(s.waitingOn.says.rule, language))) : null}
          </span>
        </Fact>
      ) : null}
      {forecast && forecast.kind !== "landed" && forecast.kind !== "ended" ? (
        <Fact label={ETA_COPY[clock.lang].header} testId="issue-peek-forecast">
          <EtaInline eta={etaOfForecast(forecast, clock)} clock={clock} />
        </Fact>
      ) : null}
      {s.requirement ? (
        <Fact label={t("issues.facts.requirement")}>
          <span className="min-w-0">
            <Link href={requirementHref(s.requirement.project?.slug ?? slug, s.requirement.key)} className="font-mono text-12 font-semibold text-link hover:underline">
              {s.requirement.project ? `${s.requirement.project.slug}/${s.requirement.key}` : s.requirement.key}
            </Link>
            {s.requirement.criteria.length ? <span className="ml-1.5 font-mono text-12">{s.requirement.criteria.join(", ")}</span> : null}
            {s.requirement.staleCriteria.length ? (
              <span className="ml-1.5 text-13" data-testid="stale-traces">
                · {t("issues.facts.staleShort", { codes: s.requirement.staleCriteria.join(", ") })}
              </span>
            ) : null}
            {s.requirement.changedSincePlan ? (
              <span className="ml-1.5 text-13" data-testid="changed-since-plan">
                · {t("issues.facts.plannedOnShort", { planned: s.requirement.plannedRevision ?? "", now: s.requirement.currentRevision ?? "" })}
              </span>
            ) : null}
            {sub(s.requirement.title)}
          </span>
        </Fact>
      ) : null}
      {s.module ? (
        <Fact label={t("issues.field.module")}>
          <span className="min-w-0">
            <span className="font-mono text-12">{s.module.path}</span>
            {sub(s.module.name)}
          </span>
        </Fact>
      ) : null}
      {s.branch ? (
        <Fact label={t("issues.rail.branch")}>
          <span className="min-w-0">
            <span className="font-mono text-12">
              {s.branch}
              {s.headSha ? ` · ${s.headSha.slice(0, 7)}` : ""}
            </span>
            {s.lease?.holder ? sub(`${s.lease.holder} · ${t("issues.facts.leaseWord")} ${t(`issues.lease.${s.lease.verdict}`).toLowerCase()}`) : null}
          </span>
        </Fact>
      ) : null}
      <Fact label={t("issues.facts.owner")}>
        {s.owner ? <ActorChip name={s.owner.name ?? t("issues.facts.unknown")} kind={s.owner.kind} /> : <span className="text-subtle">{t("issues.facts.noOwner")}</span>}
      </Fact>
      {s.blocks.length ? (
        <Fact label={t("issues.rail.blocks")}>
          <span className="flex min-w-0 flex-wrap gap-x-2">
            {s.blocks.map((b) => (
              <Link key={b.key} href={issueHref(slug, b.key)} className="font-mono text-12 font-semibold text-link hover:underline" title={b.title}>
                {b.key}
              </Link>
            ))}
          </span>
        </Fact>
      ) : null}
      {s.feedback.length ? (
        <Fact label={t("issues.facts.fromLabel")}>
          <span className="flex min-w-0 flex-wrap gap-x-2">
            {s.feedback.map((k) => (
              <span key={k} className="inline-flex items-baseline gap-1">
                <Link href={feedbackHref(slug, k)} className="font-mono text-12 font-semibold text-link hover:underline">
                  {k}
                </Link>
                {s.feedbackDropped.includes(k) ? <span className="text-12 text-muted">{t("issues.facts.dropped")}</span> : null}
              </span>
            ))}
          </span>
        </Fact>
      ) : null}
    </div>
  );
}
