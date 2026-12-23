// A text before and after an edit, in one column: what went is struck, what came is underlined, so the
// change reads without its colours, and the lines it left alone are folded to a count. A text new to
// the tier has no before, so it reads plain under one mark.

import { keyedByContent, StatusChip } from "@/design";
import { useCopy } from "@/lib/i18n/interface-language";
import { cn } from "@/lib/utils/cn";
import { type DiffLine, diffText, type Part } from "../text-diff";

function Marked({ part }: { part: Part }) {
  if (part.mark === "removed") return <del className="bg-danger-3 text-danger-11">{part.text}</del>;
  if (part.mark === "added") return <ins className="bg-ok-3 text-ok-11">{part.text}</ins>;
  return <>{part.text}</>;
}

const contentOf = (l: DiffLine) => (l.kind === "gap" ? `gap:${l.lines}` : `${l.kind}:${l.parts.map((p) => p.mark + p.text).join("")}`);

export function TextComparison({ before, after }: { before: string | null; after: string | null }) {
  const t = useCopy();
  if (before === null)
    return (
      <div className="grid gap-2 text-13 leading-relaxed-1-6" data-testid="text-new">
        <StatusChip tone="ready" label={t("teaching.new")} value="new" />
        <p className="whitespace-pre-wrap break-words text-fg">{after}</p>
      </div>
    );
  const lines = diffText(before, after ?? "");
  return (
    <div className="grid gap-2 whitespace-pre-wrap break-words text-13 leading-relaxed-1-6" data-testid="text-comparison">
      {keyedByContent(lines, contentOf).map(({ key, item: l }) =>
        l.kind === "gap" ? (
          <p key={key} className="text-12 text-subtle" data-kind="gap">
            {t("teaching.unchanged", { n: l.lines })}
          </p>
        ) : (
          <p key={key} data-kind={l.kind} className={cn(l.kind === "same" ? "text-muted" : "text-fg")}>
            {keyedByContent(l.parts, (p) => p.mark + p.text).map((p) => (
              <Marked key={p.key} part={p.item} />
            ))}
          </p>
        ),
      )}
    </div>
  );
}
