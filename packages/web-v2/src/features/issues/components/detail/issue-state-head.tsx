
// What is true of an issue right now. A person reads one line in plain words (`../../state-line.ts`):
// where it stands and what they can do, with "Done by" only where the forecast has a time (ISS-1569).
// The developer reads two lines and a named stepper: Now and Done by, in the standing's own words
// (core's `waitingOn`) and the forecast's. What one owes a person is asked as a decision on its item,
// in Needs you (REQ-68 BC-4, BC-6; ISS-687).

import type { Forecast } from "@forge/contracts/forecast";
import type { IssueStanding } from "@forge/contracts/issue-standing";
import type { ReactNode } from "react";
import { EtaInline } from "@/features/forecast";
import { etaOfForecast } from "@/features/forecast";
import { useFactOnce } from "@/lib/facts-once";
import { useEtaClock } from "@/lib/i18n/eta-clock";
import { useCopy, useInterfaceLanguage } from "@/lib/i18n/interface-language";
import { saidView } from "@/lib/i18n/said";
import { stateLineOf } from "../../held-line";
import { stateLineKey } from "../../state-line";
import { IssueSteps, stuckStateKey } from "../issue-standing-bits";

/** The Developer view's Now: who the issue waits on and for what. */
const nowText = (w: { who?: string | null; act?: string | null }) => [w.who, w.act].filter(Boolean).join(" · ");

function useNowFact(on: boolean, w: { who?: string | null; act?: string | null }) {
  useFactOnce(on ? nowText(w) : null, 0);
}

function Line({ label, children, testId }: { label: string; children: ReactNode; testId: string }) {
  return (
    <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1" data-testid={testId}>
      <span className="w-21 flex-none text-12 font-medium uppercase tracking-wide text-subtle">{label}</span>
      <span className="min-w-0 text-14">{children}</span>
    </div>
  );
}

export function IssueStateHead({
  standing,
  forecast,
  panels,
  developer,
  design,
  hasFiles,
  failing = false,
}: {
  standing: IssueStanding;
  forecast: Forecast | undefined;
  /** What the page draws under Now: the patterns, and in the developer's view the open questions. */
  panels?: ReactNode;
  /** The developer's view keeps the agent's lines and the stepper; a person reads one plain line. */
  developer: boolean;
  /** A design item at release reads "Ready to review"; `hasFiles` points the reader at them. */
  design: boolean;
  hasFiles: boolean;
  /** The latest verdict on a criterion fails: a built issue never reads as waiting for release alone. */
  failing?: boolean;
}) {
  const t = useCopy();
  const language = useInterfaceLanguage();
  const clock = useEtaClock();
  const w = saidView(standing.waitingOn, language);
  const done = standing.attentionGroup === "done";
  // the Developer view's Now is the first draw of what the issue waits on; later lines repeat it no more (REQ-43 BC-5)
  useNowFact(developer && !done, w);
  const eta = forecast && forecast.kind !== "landed" && forecast.kind !== "ended" ? etaOfForecast(forecast, clock) : null;
  // Done by is a forecast time where there is one and the issue is not stuck; else one word saying why there is none,
  // the same in both views and drawn for every issue, a closed or dropped one included (REQ-43 BC-9)
  const stuck = standing.attentionGroup === "stuck" && standing.times.stuck;
  const overdue = stuck && standing.times.stuck?.code === "overdue";
  // a stuck issue is forecast as if somebody served it, and the steward's line carries the date it is due: the forecast is not drawn beside it
  const timed = eta?.kind === "range" && !stuck ? eta : null;
  const word = done
    ? "issues.now.unknown"
    : overdue || standing.releaseHold ? stuckStateKey(standing) : standing.attentionGroup === "paused" ? "issues.stateLine.paused" : "issues.now.noForecast";
  const doneBy = (
    <Line label={t("issues.now.doneBy")} testId="issue-done-by">
      {timed ? <EtaInline eta={timed} clock={clock} /> : <span className="text-muted">{t(word)}</span>}
    </Line>
  );
  if (!developer) {
    const line = stateLineOf(standing, design, hasFiles, failing, language);
    return (
      <div className="grid gap-1.5 border-b border-line-divider pb-4" data-testid="issue-state-head">
        <Line label={t("issues.now.now")} testId="issue-state-line">
          {t(line.key, line.vars)}
        </Line>
        {doneBy}
        {panels}
      </div>
    );
  }
  return (
    <div className="grid gap-1.5 border-b border-line-divider pb-4" data-testid="issue-state-head">
      <Line label={t("issues.now.now")} testId="issue-now">
        {done ? t(stateLineKey(standing, design, hasFiles, failing)) : nowText(w)}
      </Line>
      {panels}
      {doneBy}
      <div className="pt-3">
        {/* the bar shows where the work stands; Now says it in words, so the bar names no step (REQ-43 BC-5);
            a person's view draws no bar at all (ISS-1569) */}
        <IssueSteps standing={standing} caption={false} named={false} />
      </div>
    </div>
  );
}
