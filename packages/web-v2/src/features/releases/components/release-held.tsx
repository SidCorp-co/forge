// The issues a release cut claimed and could not close (ISS-1538, REQ-117 BC-2): each left at
// awaiting_release, named on the overview by key and title with the criteria it waits on in a few
// words. "Why" opens one plain line; the refusal's own words (routes, ids, bodies) live only in the
// Technical drawer (`ReleaseHeldRefusals`), never on the overview.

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

/** The way on for a held issue, in plain words, from the refusal's code; the code is never shown. */
export function wayOf(code: string | null) {
  return code === "CLOSE_LIVE_CRITERION_UNMET" ? ("releases.held.way.live" as const) : ("releases.held.way.gate" as const);
}

/** The refusal text for the Technical drawer, where raw detail lives. */
export function ReleaseHeldRefusals({ r }: { r: HeldRead }) {
  const t = useCopy();
  const held = r.held ?? [];
  if (held.length === 0) return null;
  return (
    <section className="grid min-w-0 gap-2" data-testid="release-held-refusals" aria-label={t("releases.held.refusals")}>
      <h3 className="text-12-5 font-medium text-muted">{t("releases.held.refusals")}</h3>
      <ul className="divide-y divide-line-subtle border-y border-line-subtle">
        {held.map((h) => (
          <li key={h.key} className="grid min-w-0 gap-0.5 py-1.5 text-13">
            <span className="font-medium text-fg">{h.key}</span>
            <span className="break-words font-mono text-12 text-muted">
              {h.code ? `${h.code}: ` : ""}
              {h.reason}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function ReleaseHeld({ r }: { r: HeldRead }) {
  const t = useCopy();
  const [open, setOpen] = useState<string | null>(null);
  const held = r.held ?? [];
  if (held.length === 0) return null;
  return (
    <section aria-label={t("releases.held.title")} className="grid min-w-0 gap-1" data-testid="release-held">
      <h2 className="mb-0.5 text-11-5 font-semibold uppercase tracking-wide text-muted">{t("releases.held.title")}</h2>
      <ul className="min-w-0">
        {held.map((h) => {
          const criteria = criteriaOf(h.reason);
          const shown = open === h.key;
          return (
            <li key={h.key} className="grid min-w-0 gap-1 border-t border-line-subtle py-2 text-14" data-testid="release-held-row" data-key={h.key}>
              <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5">
                <span className="font-medium text-fg">{h.key}</span>
                <span className="min-w-0 shrink grow basis-56 break-words text-fg line-clamp-2" title={h.title}>
                  {h.title}
                </span>
                <span className="text-13 text-muted">{criteria.length > 0 ? t(criteria.length === 1 ? "releases.held.criteria.one" : "releases.held.criteria.many", { list: criteria.join(", ") }) : t("releases.held.waits")}</span>
                <DisclosureToggle open={shown} onToggle={() => setOpen(shown ? null : h.key)} className="text-13" testId="release-held-toggle">
                  {t("releases.held.why")}
                </DisclosureToggle>
              </div>
              {shown ? (
                <p className="min-w-0 max-w-prose break-words text-13 text-muted" data-testid="release-held-reason">
                  {t(wayOf(h.code))}
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
