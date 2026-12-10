// A release's one proof number drawn once (ISS-1001): a bar of its criteria proven of their total,
// where they were judged, and how many issues it carries where no list of them stands beside it (the
// list row; the page counts them on its Technical fold, which lists them, ISS-1179); and the short tags
// of what needs the decider's attention. The list row and the page header both draw these, from `proof.ts`.

import { ProgressBar } from "@/design";
import { useCopy } from "@/lib/i18n/interface-language";
import { cn } from "@/lib/utils/cn";
import type { ReleaseProof } from "../proof";

/** `figure` false draws the bar as a mark and leaves its count to the one line that says it (REQ-43 BC-5, BC-10): the release page's "n of m criteria not proven". */
export function ReleaseProofBar({ proof, issues, className, figure = true }: { proof: ReleaseProof | null; issues?: number; className?: string; figure?: boolean }) {
  const t = useCopy();
  const parts = [
    ...(proof && figure ? [t("releases.proof.of", { proven: proof.proven, total: proof.total })] : []),
    ...(proof?.on ? [t("releases.proof.on", { env: proof.on })] : []),
    ...(issues === undefined ? [] : [t("releases.issuesCount", { n: issues })]),
  ];
  if (parts.length === 0 && !proof) return null;
  return (
    <span className={cn("flex flex-wrap items-center gap-x-2.5 gap-y-1", className)} data-testid="release-proof" data-proven={proof?.proven} data-total={proof?.total}>
      {proof ? (
        <span className="w-40 max-md:w-28" title={t("releases.proof.label", { proven: proof.proven, total: proof.total })}>
          <ProgressBar value={(proof.proven / proof.total) * 100} tone={proof.proven === proof.total ? "green" : "accent"} className="h-1.5" />
        </span>
      ) : null}
      {parts.length > 0 ? <span className="text-12-5 text-muted tabular-nums">{parts.join(" · ")}</span> : null}
    </span>
  );
}

export interface ReleaseTag {
  key: string;
  text: string;
  tone: "warn" | "info";
}

export function ReleaseTags({ tags }: { tags: readonly ReleaseTag[] }) {
  if (tags.length === 0) return null;
  return (
    <span className="flex flex-wrap gap-1.5" data-testid="release-tags">
      {tags.map((tag) => (
        <span
          key={tag.key}
          data-tag={tag.key}
          className={cn(
            "whitespace-nowrap rounded-sm border px-1.5 text-11-5",
            tag.tone === "warn" ? "border-warn-7 text-warn-11" : "border-info-7 text-info-11",
          )}
        >
          {tag.text}
        </span>
      ))}
    </span>
  );
}
