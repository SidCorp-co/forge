import type { IssueStanding } from "@forge/contracts/issue-standing";
import type { ProductCopyKey } from "@/lib/i18n/product-copy";
import { said } from "@/lib/i18n/said";
import { stateLineKey } from "./state-line";

export interface StateLine {
  key: ProductCopyKey;
  vars?: Record<string, string>;
}

export function stateLineOf(
  standing: Pick<IssueStanding, "state" | "attentionGroup" | "waitingOn">,
  design: boolean,
  hasFiles: boolean,
  failing: boolean,
  language: string,
): StateLine {
  const key = stateLineKey(standing, design, hasFiles, failing);
  const { says, kind } = standing.waitingOn;
  if (key !== "issues.stateLine.answer" || !says) return { key };
  const named = says.who.key === "issues.standing.who.supply" ? null : said(says.who, language);
  const reason = says.rule?.key === "issues.rule.answered" ? says.rule.vars?.reason : undefined;
  const need = reason && typeof reason === "object" && "vars" in reason ? reason.vars?.why : undefined;
  if (typeof need === "string") return { key: "issues.stateLine.needs", vars: { need, who: named ?? "a person" } };
  if (kind === "person" && standing.state === "needs_info" && named) return { key: "issues.stateLine.answerFrom", vars: { who: named } };
  return { key };
}
