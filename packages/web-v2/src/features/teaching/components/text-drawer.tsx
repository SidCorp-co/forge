// One taught text as an agent reads it: prose rendered, a policy laid out a key a line.

import { DetailDrawer, Markdown, StatusChip } from "@/design";
import { QueryBoundary } from "@/lib/api/query-boundary";
import { useCopy } from "@/lib/i18n/interface-language";
import { useTaughtText } from "../hooks";
import { asJsonText, SOURCE_TONE } from "../view";

function Body({ body }: { body: string }) {
  const json = asJsonText(body);
  if (json === null) return <Markdown>{body}</Markdown>;
  return <pre className="overflow-x-auto whitespace-pre-wrap break-words font-mono text-12 leading-relaxed-1-6 text-fg">{json}</pre>;
}

export function TextDrawer({ projectId, slug, title, onClose }: { projectId: string; slug: string | null; title: string; onClose: () => void }) {
  const t = useCopy();
  const q = useTaughtText(projectId, slug);
  return (
    <DetailDrawer label={title} trigger={false} open={slug !== null} onOpenChange={(o) => (o ? undefined : onClose())} width={640}>
      {slug ? (
        <QueryBoundary query={q} loadingLabel={t("teaching.loading")} height="inline">
          {(d) => (
            <div className="grid gap-4" data-testid="text-detail">
              <span className="flex items-center gap-2 text-12 text-subtle">
                <StatusChip tone={SOURCE_TONE[d.from]} label={t(`teaching.source.${d.from}`)} value={d.from} />
                {t("teaching.version", { n: d.version })}
              </span>
              <Body body={d.body} />
            </div>
          )}
        </QueryBoundary>
      ) : null}
    </DetailDrawer>
  );
}
