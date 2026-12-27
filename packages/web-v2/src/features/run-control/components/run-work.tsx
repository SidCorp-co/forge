// A run's row says its master's name for it, else its work in words; its hover links every issue and requirement by key (ISS-2094).
import { type RunWorkIssue, runWorkName } from "@forge/contracts/run-work";
import type { ReactNode } from "react";
import { HoverCard } from "@/design";
import { useCopy } from "@/lib/i18n/interface-language";
import { Link } from "@/lib/navigation/router";
import { issueHref } from "@/lib/routes/issues";
import { requirementHref } from "@/lib/routes/requirements";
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

function WorkIssues({ slug, work, requirements = [], note }: { slug: string; work: readonly RunWorkIssue[]; requirements?: readonly string[]; note?: string }) {
  const parents = [...new Map(work.flatMap((w) => (w.parent && !work.some((o) => o.key === w.parent?.key) ? [[w.parent.key, w.parent] as const] : []))).values()];
  return (
    <div role="presentation" className="flex flex-col gap-1.5" data-testid="run-work-issues" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      {parents.map((p) => (
        <IssueLine key={p.key} slug={slug} issue={p} lead />
      ))}
      {work.map((w) => (
        <IssueLine key={w.key} slug={slug} issue={w} />
      ))}
      {requirements.map((key) => (
        <Link key={key} href={requirementHref(slug, key)} className="font-mono text-12 text-link hover:underline">
          {key}
        </Link>
      ))}
      {note ? <span className="text-12 text-muted">{note}</span> : null}
    </div>
  );
}

interface RunWorkLineProps {
  name?: string | null;
  work: Work;
  requirements?: readonly string[];
  slug: string | undefined;
  otherwise: string;
  children?: (title: string) => ReactNode;
  note?: string;
  className?: string;
}

export function RunWorkLine({ name: given, work, requirements = [], slug, otherwise, children, note, className }: RunWorkLineProps) {
  const t = useCopy();
  const name = runWorkName(work);
  const title = given ?? name?.title ?? otherwise;
  const drawn = children?.(title) ?? <span className="min-w-0 truncate">{title}</span>;
  if ((!name && requirements.length === 0) || !slug) {
    return (
      <span className={cn("flex min-w-0 max-w-full", className)} title={note ? `${title} · ${note}` : title}>
        {drawn}
      </span>
    );
  }
  return (
    <HoverCard inline label={t("runs.work.issues")} className={cn("flex min-w-0 max-w-full items-baseline gap-1.5", className)} content={<WorkIssues slug={slug} work={work ?? []} requirements={requirements} note={note} />} data-testid="run-work">
      {drawn}
      {!given && name && name.more > 0 ? <span className="shrink-0 text-muted">{t("runs.work.more", { n: name.more })}</span> : null}
    </HoverCard>
  );
}

export function RunWorkList({ work, requirements = [], slug }: { work: Work; requirements?: readonly string[]; slug: string }) {
  return (work && work.length > 0) || requirements.length > 0 ? <WorkIssues slug={slug} work={work ?? []} requirements={requirements} /> : null;
}
