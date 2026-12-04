// The issues a release cut claimed and could not close (ISS-1538, REQ-117 BC-2): each left at
// awaiting_release, named on the overview by key and title with the criteria it waits on in a few
// words. The refusal's own words open on demand under the row, never inline.

import { useState } from "react";
import { useCopy } from "@/lib/i18n/interface-language";
import { DisclosureToggle } from "./release-bits";
import type { ReleaseDetail } from "../types";

type HeldRead = Pick<ReleaseDetail, "held">;

/** The criteria a refusal names ("criterion 3: its newest verdict ..."), in the order it names them. */
export function criteriaOf(reason: string): number[] {
  return [...new Set([...reason.matchAll(/criterion (\d+)/g)].map((m) => Number(m[1])))];
}

/**
 * A cut that failed holding issues while its build is served reads as held, not failed: core's
 * `sites` says the version is running, and `held` names what the cut left behind.
 */
export function heldBadgeOf(r: Pick<ReleaseDetail, "state" | "sites"> & HeldRead): boolean {
  return r.state === "failed" && (r.held?.length ?? 0) > 0 && r.sites.some((s) => s.state === "shipped");
}

export function ReleaseHeld({ r }: { r: HeldRead }) {
  const t = useCopy();
  const [open, setOpen] = useState<string | null>(null);
  const held = r.held ?? [];
  if (held.length === 0) return null;
  return (
    <section aria-label={t("releases.held.title")} className="grid gap-1" data-testid="release-held">
      <h2 className="mb-0.5 text-11-5 font-semibold uppercase tracking-wide text-muted">{t("releases.held.title")}</h2>
      <ul>
        {held.map((h) => {
          const criteria = criteriaOf(h.reason);
          const shown = open === h.key;
          return (
            <li key={h.key} className="grid gap-1 border-t border-line-subtle py-2 text-14" data-testid="release-held-row" data-key={h.key}>
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                <span className="font-medium text-fg">{h.key}</span>
                <span className="min-w-0 flex-1 truncate text-fg" title={h.title}>
                  {h.title}
                </span>
                <span className="text-13 text-muted">{criteria.length > 0 ? t(criteria.length === 1 ? "releases.held.criteria.one" : "releases.held.criteria.many", { list: criteria.join(", ") }) : t("releases.held.waits")}</span>
                <DisclosureToggle open={shown} onToggle={() => setOpen(shown ? null : h.key)} className="text-13" testId="release-held-toggle">
                  {t("releases.held.why")}
                </DisclosureToggle>
              </div>
              {shown ? (
                <p className="max-w-prose break-words text-13 text-muted" data-testid="release-held-reason">
                  {h.reason}
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
