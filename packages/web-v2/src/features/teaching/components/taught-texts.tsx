// What teaches this project's agents, on its Agreements page (REQ-140 BC-1; ISS-2026): a band of
// figures with the texts by the tier each comes from, then this project's edits newest first with who
// made each and why, then the texts themselves. An edit opens its texts before and after (`?edit=`), a
// text opens as an agent reads it (`?text=`). A row names only
// the texts its edit changed, never the whole set it carries.

import { GroupHeader, Icon, OverviewBand, RowItem, RowList, StatusChip, useGroupFold, useNow, useUrlParams } from "@/design";
import { QueryBoundary } from "@/lib/api/query-boundary";
import { useCopy, useTimeFormat } from "@/lib/i18n/interface-language";
import type { Copy } from "@/lib/i18n/product-copy";
import { useTeaching } from "../hooks";
import type { TeachingEdit, TeachingOverview, TextInForce } from "../types";
import { activeIdOf, changedInList, editorOf, SOURCE_TONE, sourceGroups, STANDING_TONE, standingOf, titleFromSlug } from "../view";
import { EditDrawer } from "./edit-drawer";
import { TextDrawer } from "./text-drawer";

const lastAt = (edits: readonly TeachingEdit[]) => edits.map((e) => e.activatedAt ?? e.createdAt).sort().at(-1);

function Overview({ d, t }: { d: TeachingOverview; t: Copy }) {
  const time = useTimeFormat();
  const now = useNow(60_000);
  const active = activeIdOf(d.snapshots);
  const waiting = d.snapshots.filter((e) => standingOf(e, active) === "waiting").length;
  const count = (from: TextInForce["from"]) => d.effective.filter((x) => x.from === from).length;
  return (
    <OverviewBand
      label={t("teaching.title")}
      testId="teaching-band"
      figures={[
        { key: "texts", value: d.effective.length, label: t("teaching.texts") },
        { key: "waiting", value: waiting, label: t("teaching.standing.waiting") },
        { key: "last", value: time.age(lastAt(d.snapshots), now) || t("teaching.never"), label: t("teaching.lastEdit") },
      ]}
      flow={(["project", "org", "platform"] as const).map((from) => ({ key: from, label: t(`teaching.source.${from}`), count: count(from), tone: SOURCE_TONE[from] }))}
    />
  );
}

function Edits({ d, open, onOpen, t }: { d: TeachingOverview; open: string | null; onOpen: (id: string) => void; t: Copy }) {
  const time = useTimeFormat();
  const active = activeIdOf(d.snapshots);
  const titles = new Map(d.effective.map((x) => [x.slug, x.title]));
  if (d.snapshots.length === 0) return <p className="px-5 py-4 text-13 text-subtle">{t("teaching.noEdits")}</p>;
  return (
    <RowList label={t("teaching.edits")} testId="teaching-edits" className="md:px-2">
      {d.snapshots.map((e) => {
        const standing = standingOf(e, active);
        const changed = changedInList(e, d.snapshots)?.map((slug) => titles.get(slug) ?? titleFromSlug(slug));
        return (
          <RowItem
            key={e.id}
            testId="teaching-edit"
            title={changed?.join(", ") || t("teaching.edit")}
            facts={[editorOf(e, t), time.shortDateTime(e.createdAt)]}
            note={e.reason}
            trailing={<StatusChip tone={STANDING_TONE[standing]} label={t(`teaching.standing.${standing}`)} value={standing} />}
            selected={open === e.id}
            onClick={() => onOpen(e.id)}
          />
        );
      })}
    </RowList>
  );
}

function Texts({ texts, open, onOpen, t }: { texts: readonly TextInForce[]; open: string | null; onOpen: (slug: string) => void; t: Copy }) {
  const fold = useGroupFold("web-v2:teaching-fold");
  return (
    <div data-testid="teaching-texts">
      {sourceGroups(texts, t).map((g) => {
        const shown = fold.isOpen(g.id, g.collapsed);
        return (
          <div key={g.id}>
            <GroupHeader id={g.id} label={g.label} count={g.rows.length} tone={g.tone} open={shown} onToggle={() => fold.toggle(g.id, g.collapsed)} />
            {shown ? (
              <ul className="pl-5">
                {g.rows.map((x) => (
                  <RowItem
                    key={x.slug}
                    testId="taught-text"
                    title={x.title}
                    trailing={
                      <span className="flex items-center gap-2 pr-3 text-12 text-subtle">
                        {x.locked ? (
                          <span role="img" aria-label={t("teaching.locked")} title={t("teaching.locked")} className="inline-flex">
                            <Icon name="lock" size={13} />
                          </span>
                        ) : null}
                        {t("teaching.version", { n: x.version })}
                      </span>
                    }
                    selected={open === x.slug}
                    onClick={() => onOpen(x.slug)}
                  />
                ))}
              </ul>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

function Heading({ children }: { children: string }) {
  return <h3 className="px-5 pt-5 pb-2 text-14 font-semibold text-fg max-md:px-3">{children}</h3>;
}

export function TaughtTexts({ projectId }: { projectId: string }) {
  const t = useCopy();
  const [params, setParams] = useUrlParams();
  const q = useTeaching(projectId);
  const edit = params.get("edit");
  const text = params.get("text");
  return (
    <section aria-labelledby="taught-texts" className="border-t border-line-divider" data-testid="taught-texts">
      <h2 id="taught-texts" className="px-5 py-4 text-16 font-semibold text-fg max-md:px-3">
        {t("teaching.title")}
      </h2>
      <QueryBoundary query={q} loadingLabel={t("teaching.loading")} height="30vh">
        {(d) => (
          <>
            <Overview d={d} t={t} />
            <Heading>{t("teaching.edits")}</Heading>
            <Edits d={d} open={edit} onOpen={(id) => setParams({ edit: id })} t={t} />
            <Heading>{t("teaching.bySource")}</Heading>
            <Texts texts={d.effective} open={text} onOpen={(slug) => setParams({ text: slug })} t={t} />
            <EditDrawer projectId={projectId} id={edit} active={activeIdOf(d.snapshots)} onClose={() => setParams({ edit: null })} />
            <TextDrawer projectId={projectId} slug={text} title={d.effective.find((x) => x.slug === text)?.title ?? ""} onClose={() => setParams({ text: null })} />
          </>
        )}
      </QueryBoundary>
    </section>
  );
}
