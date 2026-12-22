import { useCopy } from "@/lib/i18n/interface-language";
import { otherEnd } from "../derive";
import { useIssueDeps } from "../hooks";

/** Waits that were retracted, listed with the issue's past in Activity (REQ-43 BC-8). */
export function IssuePastEdges({ issueId, projectId }: { issueId: string; projectId: string }) {
  const t = useCopy();
  const deps = useIssueDeps(issueId, true, projectId).data;
  const past = [...(deps?.incoming ?? []), ...(deps?.outgoing ?? [])].filter((e) => e.expired);
  if (past.length === 0) return null;
  return (
    <details className="text-13" data-testid="past-edges">
      <summary className="cursor-pointer select-none font-medium text-muted hover:text-fg">{t("issues.rail.expired")} ({past.length})</summary>
      <ul className="mt-1 divide-y divide-line-divider">
        {past.map((e) => {
          const other = otherEnd(e, issueId);
          return (
            <li key={e.id} className="py-1.5 text-muted line-through decoration-1">
              {t(`issues.relation.${e.kind}`)} {other.displayId ?? other.title ?? ""}
            </li>
          );
        })}
      </ul>
    </details>
  );
}
