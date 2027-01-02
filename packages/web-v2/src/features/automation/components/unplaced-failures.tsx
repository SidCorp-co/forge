// the refused deploys and repository reads a run recorded with neither a verification nor a case
// (ISS-2284 c7): core selects them, this lays out the one list, each row opening its fire
import { ViewHeading } from "@/design";
import { useCopy, useTimeFormat } from "@/lib/i18n/interface-language";
import { Link } from "@/lib/navigation/router";
import { fireHref } from "@/lib/routes/automation";
import type { UnplacedFailure } from "../types";

export function UnplacedFailures({ rows, slug }: { rows: readonly UnplacedFailure[]; slug: string }) {
  const t = useCopy();
  const time = useTimeFormat();
  if (rows.length === 0) return null;
  return (
    <section className="border-b border-line-subtle px-5 py-3 max-md:px-3" data-testid="automation-unplaced-failures">
      <ViewHeading right={<span className="text-13 text-muted">{rows.length}</span>}>{t("schedules.unplaced.title")}</ViewHeading>
      <ul className="border-t border-line-subtle">
        {rows.map((r) => (
          <li key={r.fireId} className="border-b border-line-subtle">
            <Link href={fireHref(slug, r.fireId)} className="flex flex-wrap items-center gap-2 py-2 text-13 hover:bg-hover">
              <span className="font-semibold">{r.scheduleName}</span>
              <span className="text-danger">{t(`schedules.record.failure.${r.kind}`)}</span>
              <span className="truncate text-muted" title={r.conclusion}>{r.conclusion}</span>
              <span className="ml-auto font-mono text-12 text-subtle" title={time.dateTime(r.at)}>{time.age(r.at)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
