// One edit opened: its before is the set it was built on, read by its own id.

import { useState } from "react";
import { Button, DetailDrawer, Input, Property, PropertyList, Section, StatusChip, focusOnMount } from "@/design";
import { QueryBoundary } from "@/lib/api/query-boundary";
import { RefusalLine } from "@/lib/api/refusal-line";
import { useCopy, useTimeFormat } from "@/lib/i18n/interface-language";
import type { Copy } from "@/lib/i18n/product-copy";
import { useTeachingAct, useTeachingEdit } from "../hooks";
import type { TeachingEditRead, TeachingEntry } from "../types";
import { changesOf, type EditStanding, editorOf, STANDING_TONE, standingOf } from "../view";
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

// A project admin's acts on an edit: a waiting one is activated, the one in force is rolled back with a reason.
function Acts({ projectId, id, standing, t }: { projectId: string; id: string; standing: EditStanding; t: Copy }) {
  const act = useTeachingAct(projectId);
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="edit-acts">
      {standing === "waiting" ? (
        <Button type="button" size="sm" variant="primary" loading={act.isPending} onClick={() => act.mutate({ activate: id })}>
          {t("teaching.activate")}
        </Button>
      ) : null}
      {standing === "active" && !asking ? (
        <Button type="button" size="sm" variant="ghost" onClick={() => setAsking(true)}>
          {t("teaching.rollback")}
        </Button>
      ) : null}
      {standing === "active" && asking ? (
        <form
          className="flex w-full flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            act.mutate({ rollback: reason.trim() }, { onSuccess: () => setAsking(false) });
          }}
        >
          <Input aria-label={t("teaching.endedReason")} placeholder={t("teaching.endedReason")} value={reason} onChange={(e) => setReason(e.target.value)} className="min-w-64 flex-1" ref={focusOnMount} />
          <Button type="submit" size="sm" variant="danger" disabled={!reason.trim()} loading={act.isPending}>
            {t("teaching.rollback")}
          </Button>
          <Button type="button" size="sm" variant="ghost" disabled={act.isPending} onClick={() => setAsking(false)}>
            {t("common.cancel")}
          </Button>
        </form>
      ) : null}
      {act.error ? <RefusalLine error={act.error} /> : null}
    </div>
  );
}

export function EditDrawer({ projectId, id, active, canManage, onClose }: { projectId: string; id: string | null; active: string | null; canManage: boolean; onClose: () => void }) {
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
                  {canManage ? <Acts key={e.id} projectId={projectId} id={e.id} standing={standing} t={t} /> : null}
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
