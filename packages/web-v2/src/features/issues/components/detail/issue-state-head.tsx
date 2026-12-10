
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
import { useEtaClock } from "@/lib/i18n/eta-clock";
import { useCopy, useInterfaceLanguage } from "@/lib/i18n/interface-language";
import { saidView } from "@/lib/i18n/said";
import { stateLineKey } from "../../state-line";
import { IssueSteps } from "../issue-standing-bits";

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
  const eta = forecast && forecast.kind !== "landed" && forecast.kind !== "ended" ? etaOfForecast(forecast, clock) : null;
  if (!developer) {
    // a person reads Now and Done by, each once: a stuck issue's reading and whom it waits on are its Now
    // (the stuck banner is the Developer view's), and a forecast that is no time, or one for an issue
    // nobody serves, reads as one word, never as the forecast's own sentence (REQ-43 BC-9, BC-5)
    // a stuck issue's Now is the Stuck banner below, which names its state and whom it waits on, so no second line says it
    const stuck = standing.attentionGroup === "stuck" && standing.times.stuck;
    const timed = !stuck && eta?.kind === "range" ? eta : null;
    return (
      <div className="grid gap-1.5 border-b border-line-divider pb-4" data-testid="issue-state-head">
        {stuck ? null : (
          <Line label={t("issues.now.now")} testId="issue-state-line">
            {t(stateLineKey(standing, design, hasFiles, failing))}
          </Line>
        )}
        {done ? null : (
          <Line label={t("issues.now.doneBy")} testId="issue-done-by">
            {timed ? <EtaInline eta={timed} clock={clock} /> : <span className="text-muted">{t("issues.now.none")}</span>}
          </Line>
        )}
        {panels}
      </div>
    );
  }
  return (
    <div className="grid gap-1.5 border-b border-line-divider pb-4" data-testid="issue-state-head">
      <Line label={t("issues.now.now")} testId="issue-now">
        {done ? t("issues.attention.done") : [w.who, w.act].filter(Boolean).join(" · ")}
      </Line>
      {panels}
      {done ? null : (
        <Line label={t("issues.now.doneBy")} testId="issue-done-by">
          {/* a forecast that only says who it waits on repeats Now: one word instead (REQ-43 BC-5) */}
          {eta && eta.kind !== "waits" ? <EtaInline eta={eta} clock={clock} /> : <span className="text-muted">{t(eta ? "issues.now.none" : "issues.now.unknown")}</span>}
        </Line>
      )}
      <div className="pt-3">
        {/* the bar shows where the work stands; Now says it in words, so the bar names no step (REQ-43 BC-5);
            a person's view draws no bar at all (ISS-1569) */}
        <IssueSteps standing={standing} caption={false} named={false} />
      </div>
    </div>
  );
}
