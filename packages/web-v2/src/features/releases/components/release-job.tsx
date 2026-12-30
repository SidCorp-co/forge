// The running release's job in a reader's words; its ids stay on hover and in the opened detail.

import { useState } from "react";
import { useCopy, useTimeFormat } from "@/lib/i18n/interface-language";
import type { ReleaseDetail } from "../types";
import { DisclosureToggle } from "./release-bits";

export function ReleaseJobLine({ r }: { r: Pick<ReleaseDetail, "releaseJob"> }) {
  const t = useCopy();
  const time = useTimeFormat();
  const [open, setOpen] = useState(false);
  const job = r.releaseJob;
  if (!job) return null;
  if (job.state === "none") {
    return (
      <p className="text-13 text-muted" data-testid="release-job">
        {t("releases.job.absent")}
      </p>
    );
  }
  const jobId = job.jobId.slice(0, 8);
  const wait = job.state === "queued" ? job.wait : undefined;
  const ids = job.sessionId ? t("releases.job.ids", { job: jobId, session: job.sessionId.slice(0, 8) }) : t("releases.job.jobOnly", { job: jobId });
  return (
    <div className="grid gap-1 text-13 text-muted" data-testid="release-job">
      <span className="flex flex-wrap items-center gap-2">
        <span title={ids} data-testid="release-job-row">
          {wait && wait.max !== null
            ? t("releases.job.queuedOn", {
                position: wait.position,
                queued: wait.queued,
                box: wait.box,
                inUse: wait.inUse,
                max: wait.max,
                ago: time.relative(job.since),
              })
            : t(`releases.job.${job.state}`, { ago: time.relative(job.since) })}
        </span>
        <DisclosureToggle open={open} onToggle={() => setOpen((o) => !o)} className="text-12" testId="release-job-toggle">
          {t(open ? "releases.hide" : "releases.show")}
        </DisclosureToggle>
      </span>
      {open ? (
        <span className="grid gap-0.5 text-12" data-testid="release-job-detail">
          <span className="font-mono">{ids}</span>
          <span>{t("releases.job.one")}</span>
          {wait ? <span>{t("releases.job.ahead")}</span> : null}
        </span>
      ) : null}
    </div>
  );
}
