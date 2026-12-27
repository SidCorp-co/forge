import type { ReleasePage } from "@forge/contracts/release-page";
import type { Copy } from "@/lib/i18n/product-copy";
import { releaseStandingOf } from "./release-standing";
import type { ReleaseDetail } from "./types";

// A release page face's words (REQ-40 BC-1..3, BC-8): unproven criteria are named there, never counted.

export function faceDateOf(releasedAt: string | null, changedAt: string | undefined, t: Copy, date: (iso: string) => string): string | null {
  if (releasedAt) return t("releaseFace.date.released", { at: date(releasedAt) });
  return changedAt ? t("releaseFace.date.changed", { at: date(changedAt) }) : null;
}

export function faceWhereOf(
  r: { state: ReleaseDetail["state"]; deployed: boolean | undefined; ownerDeploys: boolean; environment: ReleasePage["header"]["environment"] },
  t: Copy,
): { text: string; href: string | null } {
  const env = r.environment?.name ?? r.environment?.url ?? null;
  const href = r.environment?.url ?? null;
  if (r.state === "shipped" && r.deployed === false) return { text: t("releaseFace.where.notDeployed"), href: null };
  if (!env) return { text: t(r.ownerDeploys ? "releaseFace.where.owner" : "releaseFace.where.unknown"), href: null };
  return { text: t(r.state === "shipped" ? "releaseFace.where.on" : "releaseFace.where.to", { env }), href };
}

export const noVisualKeyOf = (ui: boolean | null | undefined) =>
  ui === false ? ("releases.line.noUi" as const) : ui === true ? ("releaseFace.visual.owed" as const) : ("releaseFace.visual.none" as const);

export function noCoverKeyOf(lines: readonly { ui?: boolean | null | undefined }[]) {
  if (lines.some((l) => l.ui === true)) return "releaseFace.cover.owed" as const;
  if (lines.length > 0 && lines.every((l) => l.ui === false)) return "releaseFace.cover.noUi" as const;
  return "releaseFace.cover.none" as const;
}

export function nextStepWordsOf(r: ReleaseDetail, t: Copy, date: (iso: string) => string): string {
  if ((r.held?.length ?? 0) > 0) return t("releaseFace.next.held");
  const standing = releaseStandingOf(r, t, date);
  if (standing.next) return t("releases.peek.next", { step: standing.next });
  return r.state === "shipped" ? shippedNextOf(r.criteria, t) : standing.status;
}

/** What a shipped release still owes its criteria: judged on the running build, then a fix for a fail; none only where neither waits (ISS-2326). */
function shippedNextOf(c: ReleaseDetail["criteria"] | undefined, t: Copy): string {
  if (c && c.open > 0) return t("releaseFace.next.judge", { n: c.open });
  if (c && c.failing > 0) return t("releaseFace.next.fix", { n: c.failing });
  return t("releaseFace.next.none");
}

export function byScreen<T extends { screen?: string | null | undefined }>(changes: readonly T[]): { screen: string | null; changes: T[] }[] {
  const groups = new Map<string | null, T[]>();
  for (const c of changes) {
    const screen = c.screen ?? null;
    groups.set(screen, [...(groups.get(screen) ?? []), c]);
  }
  return [...groups].map(([screen, list]) => ({ screen, changes: list })).sort((a, b) => Number(a.screen === null) - Number(b.screen === null));
}

const STANDINGS = [
  { key: "failing", words: "releaseFace.attention.failing", of: ["fail"] },
  { key: "unproven", words: "releaseFace.attention.unproven", of: ["short", "accepted"] },
  { key: "notJudged", words: "releaseFace.attention.notJudged", of: ["not_judged", "skipped"] },
] as const;

export function unprovenAttentionOf(page: Pick<ReleasePage, "knownIssues">, t: Copy, words: (statement: string) => string) {
  return STANDINGS.flatMap((s) => {
    const named = page.knownIssues.filter((k) => (s.of as readonly string[]).includes(k.standing)).map((k) => words(k.statement));
    return named.length > 0 ? [{ key: s.key, text: t(s.words), detail: [...new Set(named)].join("\n") }] : [];
  });
}

export const firstSentenceOf = (summary: string): string => /^[\s\S]*?[.!?](?=\s|$)/.exec(summary.trim())?.[0] ?? summary.trim();
