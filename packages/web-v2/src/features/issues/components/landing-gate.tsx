// ISS-2415 — what a landing held, as its mark recorded it: the gate log's exit at the landed commit and
// the claimed criteria with no verdict. Shown to a person, never a hold: one word, the reasons on hover.

import type { Copy } from "@/lib/i18n/product-copy";
import { useCopy } from "@/lib/i18n/interface-language";
import { cn } from "@/lib/utils/cn";
import type { LandingEvidence } from "../types";
import { Row } from "./rail-trace";

/** The row's word and tone: passed, the failing exit, or no log held to the landing. */
function gateWord(t: Copy, e: LandingEvidence): { word: string; warn: boolean } {
  if (!e.gate) return { word: t("issues.landing.noLog"), warn: true };
  if (e.gate.exitCode === 0) return { word: t("issues.landing.passed"), warn: false };
  return { word: t("issues.landing.exit", { code: e.gate.exitCode }), warn: true };
}

export function LandingGate({ evidence }: { evidence: LandingEvidence | null | undefined }) {
  const t = useCopy();
  if (!evidence) return null;
  const gate = gateWord(t, evidence);
  const unjudged = evidence.unjudged.length;
  const why = [
    evidence.gate ? t("issues.landing.logWhy", { code: evidence.gate.exitCode }) : t("issues.landing.absentWhy"),
    unjudged > 0 ? t("issues.landing.unjudgedWhy", { list: evidence.unjudged.map((n) => `c${n}`).join(", ") }) : null,
  ].filter(Boolean).join("\n");
  return (
    <Row label={t("issues.landing.label")}>
      <span className="fg-body-sm whitespace-nowrap" title={why} data-testid="landing-gate">
        <span className={cn(gate.warn ? "text-warn-11" : "text-muted")}>{gate.word}</span>
        {unjudged > 0 ? <span className="text-warn-11"> · {t("issues.landing.unjudged", { n: unjudged })}</span> : null}
      </span>
    </Row>
  );
}
