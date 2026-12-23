// One edit opened: where it stands, who made it, when and why, who put it in force or ended it, and
// each text it changed, before against after. Its before is the set it was built on, read by its own id.

import { DetailDrawer, Property, PropertyList, Section, StatusChip } from "@/design";
import { QueryBoundary } from "@/lib/api/query-boundary";
import { useCopy, useTimeFormat } from "@/lib/i18n/interface-language";
import type { Copy } from "@/lib/i18n/product-copy";
import { useTeachingEdit } from "../hooks";
import type { TeachingEditRead, TeachingEntry } from "../types";
import { changesOf, editorOf, STANDING_TONE, standingOf } from "../view";
import { TextComparison } from "./text-comparison";

function Facts({ e, t }: { e: TeachingEditRead; t: Copy }) {
  const time = useTimeFormat();
  const by = (name: string | null, at: string | null) => [name, at ? time.shortDateTime(at) : null].filter(Boolean).join(" · ") || "—";
  return (
    <PropertyList testId="edit-facts">
      <Property label={t("teaching.reason")}>{e.reason}</Property>
      <Property label={t("teaching.written")}>{by(editorOf(e, t), e.createdAt)}</Property>
      {e.activatedAt ? <Property label={t("teaching.activated")}>{by(e.activatedByName, e.activatedAt)}</Property> : null}
      {e.endedReason ? <Property label={t("teaching.ended")}>{by(e.endedByName, null)}</Property> : null}
      {e.endedReason ? <Property label={t("teaching.endedReason")}>{e.endedReason}</Property> : null}
    </PropertyList>
  );
}

function Changes({ entries, base }: { entries: readonly TeachingEntry[]; base: readonly TeachingEntry[] | null }) {
  return changesOf(entries, base).map((c) => (
    <Section key={c.slug} title={c.title} testId="edit-change">
      <TextComparison before={c.before} after={c.after} />
    </Section>
  ));
}

function ChangesFromBase({ projectId, e, t }: { projectId: string; e: TeachingEditRead; t: Copy }) {
  const base = useTeachingEdit(projectId, e.baseId);
  if (!e.baseId) return <Changes entries={e.entries} base={null} />;
  return (
    <QueryBoundary query={base} loadingLabel={t("teaching.loading")} height="inline">
      {(b) => <Changes entries={e.entries} base={b.entries} />}
    </QueryBoundary>
  );
}

export function EditDrawer({ projectId, id, active, onClose }: { projectId: string; id: string | null; active: string | null; onClose: () => void }) {
  const t = useCopy();
  const q = useTeachingEdit(projectId, id);
  return (
    <DetailDrawer label={t("teaching.edit")} trigger={false} open={id !== null} onOpenChange={(o) => (o ? undefined : onClose())} width={640}>
      {id ? (
        <QueryBoundary query={q} loadingLabel={t("teaching.loading")} height="inline">
          {(e) => {
            const standing = standingOf(e, active);
            return (
              <div className="grid gap-5" data-testid="edit-detail">
                <div className="grid gap-2">
                  <StatusChip tone={STANDING_TONE[standing]} label={t(`teaching.standing.${standing}`)} value={standing} />
                  <Facts e={e} t={t} />
                </div>
                <div className="border-t border-line-divider pt-5">
                  <ChangesFromBase projectId={projectId} e={e} t={t} />
                </div>
              </div>
            );
          }}
        </QueryBoundary>
      ) : null}
    </DetailDrawer>
  );
}
