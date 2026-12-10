// A release's criteria as marks (ISS-496, REQ-43 BC-10): one mark per criterion, hover is its text,
// and the one count lives in a filter pill that shows only the unproven marks. No sentence says it.

import type { ReleasePage } from "@forge/contracts/release-page";
import { useState } from "react";
import { useCopy } from "@/lib/i18n/interface-language";
import { cn } from "@/lib/utils/cn";
import { releaseProofOf } from "../proof";
import { withoutCriterionCode } from "@/lib/utils/criterion-code";

export interface CriterionMark {
  key: string;
  text: string;
  proven: boolean;
}

/** Every criterion the page carries once: proven ones and the ones still open. */
export function criterionMarksOf(page: ReleasePage): CriterionMark[] {
  const seen = new Set<string>();
  const out: CriterionMark[] = [];
  const add = (issueKey: string | null, statement: string, proven: boolean) => {
    const key = `${issueKey ?? ""}:${statement}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ key, text: withoutCriterionCode(statement), proven });
  };
  for (const r of page.requirements) for (const p of r.proven) add(p.issueKey, p.statement, true);
  for (const p of page.untraced?.proven ?? []) add(p.issueKey, p.statement, true);
  for (const k of page.knownIssues) add(k.issueKey, k.statement, false);
  return out;
}

export function CriterionMarks({ page }: { page: ReleasePage }) {
  const t = useCopy();
  const [onlyOpen, setOnlyOpen] = useState(false);
  const marks = criterionMarksOf(page);
  if (marks.length === 0) return null;
  const open = marks.filter((m) => !m.proven).length;
  const proof = releaseProofOf(page.header.verified);
  const shown = onlyOpen ? marks.filter((m) => !m.proven) : marks;
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="criterion-marks">
      <button
        type="button"
        aria-pressed={onlyOpen}
        disabled={open === 0}
        onClick={() => setOnlyOpen((v) => !v)}
        className={cn(
          "rounded-full border px-2.5 py-0.5 text-12 tabular-nums",
          onlyOpen ? "border-warn-7 bg-warn-3 text-warn-11" : "border-line-subtle text-muted",
        )}
        data-testid="criterion-filter"
      >
        {t("releases.marks.pill", { proven: proof?.proven ?? marks.length - open, total: proof?.total ?? marks.length })}
      </button>
      <ul className="flex flex-wrap gap-1" aria-label={t("releases.marks.label")}>
        {shown.map((m) => (
          <li
            key={m.key}
            title={m.text}
            aria-label={m.text}
            data-testid="criterion-mark"
            data-proven={m.proven}
            className={cn("inline-block size-2.5 rounded-full", m.proven ? "bg-ok-9" : "border border-warn-9 bg-transparent")}
          />
        ))}
      </ul>
    </div>
  );
}
