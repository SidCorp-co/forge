import type { StandingGroup, StandingGroupLabels } from "@forge/contracts/standing";
import type { ListGroup } from "@/design";
import { enumLabel } from "@/design/vocabulary";
import type { useTimeFormat } from "@/lib/i18n/interface-language";
import { type Copy, type ProductCopyKey, productCopy } from "@/lib/i18n/product-copy";
import type { FireProduced, FireStanding } from "./types";

export function fireWhy(f: Pick<FireStanding, "refusal" | "error" | "reason">, language = "en"): string | null {
  if (f.refusal) return f.refusal;
  if (f.error) return f.error;
  return f.reason ? enumLabel("fireSkipReason", f.reason, language) : null;
}


const PRODUCED: Array<keyof FireProduced> = ["proposals", "issues", "runs", "notifications"];

export const producedAny = (p: FireProduced) => PRODUCED.some((k) => p[k] > 0);

export function producedLine(p: FireProduced, t: Copy = productCopy()): string {
  const parts = PRODUCED.filter((k) => p[k] > 0).map((k) => t(`schedules.produced.${k}.${p[k] === 1 ? "one" : "many"}` as ProductCopyKey, { n: p[k] }));
  if (parts.length === 0) return t("schedules.produced.nothing");
  return parts.join(" · ");
}

export function recordWord(f: Pick<FireStanding, "record" | "recordMissing">, t: Copy): string | null {
  if (f.record) return t(f.record.action.taken ? "schedules.record.acted" : "schedules.record.noAction");
  return f.recordMissing ? t("schedules.record.missing") : null;
}

export function outcomeLine(f: Pick<FireStanding, "record" | "recordMissing" | "produced">, t: Copy): string {
  const word = recordWord(f, t);
  if (!word) return producedLine(f.produced, t);
  return producedAny(f.produced) ? `${word} · ${producedLine(f.produced, t)}` : word;
}

export const shortId = (id: string) => id.slice(0, 8);


export interface RowCtx {
  t: Copy;
  language: string;
  time: ReturnType<typeof useTimeFormat>;
}

type AutomationGroupFamily = "schedule" | "fire";

/** A tab's groups in the order the contract declares them, the labels read in the reader's language. */
export function automationGroups<R extends { attentionGroup: G }, G extends StandingGroup>(
  rows: readonly R[],
  order: readonly G[],
  labels: StandingGroupLabels<G>,
  family: AutomationGroupFamily,
  t: Copy,
): ListGroup<R>[] {
  return order.map((g) => ({
    id: g,
    label: t(`schedules.group.${family}.${g}.label` as ProductCopyKey),
    tone: labels[g].tone,
    collapsed: labels[g].collapsed,
    rows: rows.filter((r) => r.attentionGroup === g),
  }));
}
