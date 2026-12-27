// The cleanup run's landings a release carries, in its Technical drawer (REQ-158, ISS-2334): each
// commit past the one the release before it shipped, or why they are not read yet.

import { useCopy } from "@/lib/i18n/interface-language";
import type { ReleaseDetail } from "../types";
import { shortSha } from "./release-bits";

export function ReleaseCleanupLandings({ r }: { r: Pick<ReleaseDetail, "cleanup"> }) {
  const t = useCopy();
  const c = r.cleanup;
  if (!c) return null;
  const read = c.landings.state === "read" ? c.landings : null;
  return (
    <section className="grid gap-2" data-testid="release-cleanup">
      <h3 className="text-13 font-medium">{t("releases.cleanup.title", { n: read?.commits.length ?? 0 })}</h3>
      {read ? (
        <ul className="grid gap-1 text-13">
          {read.commits.map((m) => (
            <li key={m.sha} data-testid="release-cleanup-commit">
              <span className="font-mono text-12 text-muted">{shortSha(m.sha)}</span> {m.subject}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-13 text-muted" title={c.landings.state === "unread" ? c.landings.why : undefined}>
          {t("releases.cleanup.unread")}
        </p>
      )}
      {read ? <p className="text-12 text-muted">{t("releases.cleanup.since", { sha: shortSha(read.since) })}</p> : null}
    </section>
  );
}
