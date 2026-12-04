
import { DetailHeader, DetailMobileTitle, StatusBadge, useListOrigin } from "@/design";
import { useCopy } from "@/lib/i18n/interface-language";
import { useRelease } from "../hooks";
import type { ReleaseDetail } from "../types";
import { RELEASES_LIST, releasesListHref } from "@/lib/routes/releases";
import { ReleaseActions } from "./release-actions";
import { ReleaseTitle } from "./release-bits";
import { heldBadgeOf } from "./release-held";
import { ReleasePage } from "./release-page";

/** A shipped release that closed none of its issues reads Awaiting live verdicts; core's release state stays shipped. */
function ReleaseBadge({ r }: { r: ReleaseDetail }) {
  const t = useCopy();
  return heldBadgeOf(r) ? <StatusBadge family="releaseState" value={r.state} label={t("releases.held.awaiting")} tone="blocked" /> : <StatusBadge family="releaseState" value={r.state} />;
}

export function ReleaseItemScreen({ projectId, slug, version }: { projectId: string; slug: string; version: string }) {
  const t = useCopy();
  const q = useRelease(projectId, version);
  const back = useListOrigin(RELEASES_LIST, releasesListHref(slug));
  const r = q.data?.release;
  return (
    <div className="min-h-full bg-app" data-testid="release-item-screen">
      <DetailHeader
        back={{ href: back, label: t("releases.title") }}
        title={r ? <ReleaseTitle r={r} /> : t("releases.releaseVersion", { version })}
        badge={r ? <ReleaseBadge r={r} /> : null}
        action={r ? <ReleaseActions projectId={projectId} r={r} /> : null}
      />
      {/* below the wide column the bar's acts leave the title no room: the page heads itself */}
      {r ? <DetailMobileTitle title={<ReleaseTitle r={r} />} badge={<ReleaseBadge r={r} />} /> : null}
      <ReleasePage projectId={projectId} slug={slug} version={version} />
    </div>
  );
}
