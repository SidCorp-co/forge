
// What a requirement's standing (core `requirements/standing.ts`) says, put into the shared design
// pieces: its whose-turn as the shared banner, the issue or release the wait is about linked inside its
// act, its lifecycle as the shared step bar, and each verdict as a dot carrying the verdict's own
// glyph and named on it, so a verdict is never told by colour alone. Nothing here draws a colour, a
// step or a verdict word of its own. The header's badge says the state, so neither the banner nor the
// bar says it again (REQ-43 BC-5).

import { Link } from "@/lib/navigation/router";
import {
  type BcVerdict,
  type CoverageIssue,
  criteriaCoverageOf,
  REQUIREMENT_LIFECYCLE,
  type RequirementStanding,
  type RequirementState,
  type RequirementWaitingKind,
  type RequirementWaitingOn,
} from "@forge/contracts/requirements";
import { type BannerTone, LEGEND, StepBar, statusReading, WaitBanner } from "@/design";
import { StewardNoteLines, useStewardNote } from "@/features/standing";
import { useCopy, useInterfaceLanguage, useLabel } from "@/lib/i18n/interface-language";
import type { Copy, ProductCopyKey } from "@/lib/i18n/product-copy";
import { said, saidView } from "@/lib/i18n/said";
import { issueHref } from "@/lib/routes/issues";
import { releaseHref } from "@/lib/routes/releases";
import { cn } from "@/lib/utils/cn";

/**
 * One verdict as a dot carrying the verdict's glyph (✓ × ↻ ⇣ ○ !), so its shape tells it apart where
 * its colour does not; named on it, since it is the verdict's one mark on its row (REQ-43 BC-10).
 */
export function VerdictDot({ verdict }: { verdict: BcVerdict }) {
  const r = statusReading("bcVerdict", verdict, useInterfaceLanguage());
  const c = LEGEND[r.tone];
  return (
    <span
      role="img"
      aria-label={r.label}
      title={r.label}
      className="grid size-4 flex-none place-items-center rounded-pill border text-12 font-bold leading-none"
      style={{ background: c.bg, borderColor: c.dot, color: c.fg }}
      data-testid="verdict-dot"
      data-verdict={verdict}
    >
      {r.glyph}
    </span>
  );
}

/** One small cell per criterion, in the colour of its verdict: the proof drawn as marks, with no figure and nothing that turns. */
function VerdictCells({ coverage }: { coverage: RequirementStanding["coverage"] }) {
  const language = useInterfaceLanguage();
  return (
    <span className="flex flex-wrap items-center gap-0.5" data-testid="verdict-cells" aria-hidden>
      {coverage.map((c) => {
        const r = statusReading("bcVerdict", c.verdict, language);
        return <span key={c.code} className="h-2 w-3 rounded-sm" style={{ background: LEGEND[r.tone].dot }} title={r.label} data-verdict={c.verdict} />;
      })}
    </span>
  );
}

/**
 * Whether there is any proof to read: an issue built against it, or a verdict on a criterion. Before
 * that a criterion has no verdict to show, so a proposal nobody has built reads as criteria, never as
 * each one failed or a gap, and the strip counts nothing verified (ISS-1109, FB-567).
 */
export const proofStarted = (standing: RequirementStanding): boolean =>
  standing.coverage.some((c) => c.issues.length > 0 || c.verdicts.length > 0) || standing.facts.issuesTotal > 0;

const onLifecycle = (state: RequirementState) => REQUIREMENT_LIFECYCLE.indexOf(state as (typeof REQUIREMENT_LIFECYCLE)[number]);

/**
 * Draft → Agreed → In delivery → Delivered → Accepted as a bar, and the step core says comes next. The
 * header's badge names the state, so the bar draws its place and names no step of its own.
 */
function Stepper({ state, next }: { state: RequirementState; next: RequirementState | null }) {
  const t = useCopy();
  const label = useLabel();
  const at = onLifecycle(state);
  // deferred is off the line: it says the step it goes back to
  if (at < 0) {
    return next ? (
      <p className="text-12 text-muted" data-testid="step-off-line">
        {t("requirements.step.next", { state: label("requirementState", next) })}
      </p>
    ) : null;
  }
  return (
    <StepBar
      steps={REQUIREMENT_LIFECYCLE.map((s, i) => ({
        key: s,
        label: label("requirementState", s),
        state: i < at || (i === at && s === "accepted") ? "done" : i === at ? "now" : "next",
        tone: s === "delivered" ? "you" : "run",
      }))}
      named={false}
    />
  );
}

const BANNER_TONE: Record<RequirementWaitingKind, BannerTone> = {
  you: "you",
  person: "calm",
  answer: "calm",
  agent: "agent",
  issue: "run",
  release: "run",
  none: "calm",
};

/** Where what a wait is about lives: the parked issue's page, or the release's. */
const REFERS_HREF = {
  issue: issueHref,
  release: releaseHref,
} as const satisfies Record<NonNullable<RequirementWaitingOn["refers"]>, (slug: string, ref: string) => string>;

/**
 * What the act shows of the item it is about: the issue's title core named it by ("make a decision on
 * “Export filters”", ISS-1184), its key behind the link; a release by its version ("cut 0.1.0").
 */
export function waitRefText(w: RequirementWaitingOn): string | null {
  if (!w.ref) return null;
  const named = w.says?.act.vars?.issue;
  return typeof named === "string" ? named.replace(/^“(.*)”$/, "$1") : w.ref;
}

/** The act, with the issue or release it names linked where the wait says what it is about ("cut 0.1.0, then approve it"). */
function WaitAct({ act, w, slug }: { act: string; w: RequirementWaitingOn; slug: string }) {
  const text = waitRefText(w);
  const at = w.refers && w.ref && text ? act.indexOf(text) : -1;
  if (!w.refers || !w.ref || !text || at < 0) return <>{act}</>;
  return (
    <>
      {act.slice(0, at)}
      <Link href={REFERS_HREF[w.refers](slug, w.ref)} className={cn("text-link hover:underline", text === w.ref && "whitespace-nowrap font-mono")} data-testid="wait-ref" data-refers={w.refers}>
        {text}
      </Link>
      {act.slice(at + text.length)}
    </>
  );
}

/**
 * The strip's first line: whom it waits on and for what, or that nothing is owed (the badge says it
 * ended). A stuck one says why in core's sentence (`times.stuck`, REQ-48 BC-5); nothing here infers it.
 */
function RequirementBanner({ standing, slug, className }: { standing: RequirementStanding; slug: string; className?: string }) {
  const t = useCopy();
  const language = useInterfaceLanguage();
  const w = saidView(standing.waitingOn, language);
  const stuck = standing.attentionGroup === "overdue" ? standing.times.stuck : null;
  const done = standing.attentionGroup === "done" || standing.attentionGroup === "dropped";
  return (
    <WaitBanner
      tone={stuck ? "blocked" : BANNER_TONE[w.kind]}
      head={t(done ? "requirements.banner.nothingOwed" : stuck ? "requirements.banner.stuck" : w.kind === "you" ? "requirements.banner.waitingOnYou" : "requirements.banner.waitingOn", { who: w.who })}
      body={done ? null : stuck ? said(stuck.says.reason, language) : <WaitAct act={w.act} w={standing.waitingOn} slug={slug} />}
      rule={w.rule}
      effect={done ? undefined : w.effect}
      className={className}
    />
  );
}

/**
 * The top of a requirement on every width, its full page's and its peek's alike: whom it waits on and
 * for what, where it stands on the lifecycle and the step after, and "k/n verified". The count per
 * verdict lives in the criteria's filter (REQ-43 BC-10), so the strip counts no verdict.
 */
export function RequirementProgress({ standing, slug, inset }: { standing: RequirementStanding; slug: string; inset: string }) {
  const t = useCopy();
  const { passing: k, criteria: total } = criteriaCoverageOf(standing.coverage);
  const n = total > 0 && proofStarted(standing) ? total : 0;
  const line = onLifecycle(standing.state) >= 0 || standing.next !== null;
  return (
    <section aria-label={t("requirements.progress.label")} className="border-b border-line-subtle bg-surface" data-testid="requirement-progress">
      <RequirementBanner standing={standing} slug={slug} className={cn(inset, "py-2.5")} />
      {line || n > 0 ? (
        <div className={cn("flex flex-wrap items-start gap-x-8 gap-y-3 py-3", inset)}>
          {line ? (
            <div className="min-w-0 max-w-140 grow basis-75">
              <Stepper state={standing.state} next={standing.next} />
            </div>
          ) : null}
          {n > 0 ? (
            <div className="flex items-center gap-2" data-testid="progress-verified" role="img" aria-label={t("requirements.verified", { a: k, b: n })}>
              {/* criteria proven, drawn as one cell per criterion in its verdict's colour: a mark, never a ring that reads as a spinner; the count is the criteria filter's, never said twice (REQ-43 BC-5, BC-10) */}
              <VerdictCells coverage={standing.coverage} />
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

/** "Agreed 03/10/2026, 14:05 by Lan": when a revision was agreed and by whom, for a tooltip. */
export const agreedTitle = (t: Copy, at: string, name: string | null) =>
  name ? t("requirements.revision.agreedAtBy", { at, name }) : t("requirements.revision.agreedAt", { at });

/** The diff's inserted and deleted text, in the legend's ready and came-back colours. */
export const diffColours = { ins: LEGEND.ready, del: LEGEND.err };

/** A requirement page's head: its progress, then, in the Developer view, the steward's current note under it (REQ-48 BC-7). */
export function RequirementStandingHead({ projectId, reqKey, standing, slug, inset, developer = false }: { projectId: string; reqKey: string; standing: RequirementStanding; slug: string; inset: string; developer?: boolean }) {
  const note = useStewardNote(projectId, "requirement", reqKey);
  return (
    <>
      <RequirementProgress standing={standing} slug={slug} inset={inset} />
      {/* the steward's note is the agent's narration, the Developer view's; the strip above already says whose turn it is (REQ-43 BC-5, BC-7) */}
      {developer ? <StewardNoteLines note={note} slug={slug} className={inset} /> : null}
    </>
  );
}

/** A verdict's word, on an issue criterion or at the requirement. */
export const VERDICT_WORD: Record<NonNullable<CoverageIssue["verdict"]>, ProductCopyKey> = {
  pass: "requirements.verdict.pass",
  short: "requirements.verdict.short",
  fail: "requirements.verdict.fail",
  skipped: "requirements.verdict.skipped",
};
