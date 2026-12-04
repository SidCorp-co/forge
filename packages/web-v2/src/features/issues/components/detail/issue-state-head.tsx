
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
}) {
  const t = useCopy();
  const language = useInterfaceLanguage();
  const clock = useEtaClock();
  const w = saidView(standing.waitingOn, language);
  const done = standing.attentionGroup === "done";
  const eta = forecast && forecast.kind !== "landed" && forecast.kind !== "ended" ? etaOfForecast(forecast, clock) : null;
  if (!developer) {
    return (
      <div className="grid gap-1.5 border-b border-line-divider pb-4" data-testid="issue-state-head">
        <p className="min-w-0 text-16 font-medium leading-snug text-fg" data-testid="issue-state-line">
          {t(stateLineKey(standing, design, hasFiles))}
          {eta ? (
            <span className="ml-2 text-14 font-normal text-muted">
              {t("issues.now.doneBy")} <EtaInline eta={eta} clock={clock} />
            </span>
          ) : null}
        </p>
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
          {eta ? <EtaInline eta={eta} clock={clock} /> : <span className="text-muted">{t("issues.now.unknown")}</span>}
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
