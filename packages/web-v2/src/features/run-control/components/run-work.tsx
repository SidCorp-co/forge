// A run's row says what it works on in words (ISS-2094 criterion 16): the title of its issue, or of the
// issue that one was folded into, and `+N more` where several share the run. Its hover names every
// issue by its title, each key a link; a run over no issue is named by what it is.
import { type RunWorkIssue, runWorkName } from "@forge/contracts/run-work";
import type { ReactNode } from "react";
import { HoverCard } from "@/design";
import { useCopy } from "@/lib/i18n/interface-language";
import { Link } from "@/lib/navigation/router";
import { issueHref } from "@/lib/routes/issues";
import { cn } from "@/lib/utils/cn";

type Work = readonly RunWorkIssue[] | null | undefined;

function IssueLine({ slug, issue, lead = false }: { slug: string; issue: { key: string; title: string }; lead?: boolean }) {
  return (
    <span className={cn("flex min-w-0 items-baseline gap-2", lead && "font-medium")}>
      <Link href={issueHref(slug, issue.key)} className="shrink-0 font-mono text-12 text-link hover:underline">
        {issue.key}
      </Link>
      <span className="min-w-0 break-words">{issue.title}</span>
    </span>
  );
}

/** Every issue of the run by its title, under the issue its work belongs to. */
function WorkIssues({ slug, work, note }: { slug: string; work: readonly RunWorkIssue[]; note?: string }) {
  const parents = [...new Map(work.flatMap((w) => (w.parent && !work.some((o) => o.key === w.parent?.key) ? [[w.parent.key, w.parent] as const] : []))).values()];
  return (
    // the card is drawn in the row's own tree: a press in it opens the issue, never the row under it
    <div role="presentation" className="flex flex-col gap-1.5" data-testid="run-work-issues" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      {parents.map((p) => (
        <IssueLine key={p.key} slug={slug} issue={p} lead />
      ))}
      {work.map((w) => (
        <IssueLine key={w.key} slug={slug} issue={w} />
      ))}
      {note ? <span className="text-12 text-muted">{note}</span> : null}
    </div>
  );
}

interface RunWorkLineProps {
  work: Work;
  slug: string | undefined;
  /** What the run is, where it carries no issue: "Master pass", "Judge", "Triage". */
  otherwise: string;
  /** Draws the title, where it is a link or a button of its own; plain text otherwise. */
  children?: (title: string) => ReactNode;
  /** What else the hover says under the issues: the step, the box. */
  note?: string;
  className?: string;
}

/** The run's name on one line, cut by the row's width, with every issue it carries behind it. */
export function RunWorkLine({ work, slug, otherwise, children, note, className }: RunWorkLineProps) {
  const t = useCopy();
  const name = runWorkName(work);
  const title = name?.title ?? otherwise;
  const drawn = children?.(title) ?? <span className="min-w-0 truncate">{title}</span>;
  if (!name || !work || !slug) {
    return (
      <span className={cn("flex min-w-0 max-w-full", className)} title={note ? `${title} · ${note}` : title}>
        {drawn}
      </span>
    );
  }
  return (
    <HoverCard inline label={t("runs.work.issues")} className={cn("flex min-w-0 max-w-full items-baseline gap-1.5", className)} content={<WorkIssues slug={slug} work={work} note={note} />} data-testid="run-work">
      {drawn}
      {name.more > 0 ? <span className="shrink-0 text-muted">{t("runs.work.more", { n: name.more })}</span> : null}
    </HoverCard>
  );
}

/** The issues of a run as a list, for the detail its row opens. */
export function RunWorkList({ work, slug }: { work: Work; slug: string }) {
  return work && work.length > 0 ? <WorkIssues slug={slug} work={work} /> : null;
}
