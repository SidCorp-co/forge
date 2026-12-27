import type { ReleasePage } from "@forge/contracts/release-page";
import type { Copy } from "@/lib/i18n/product-copy";
import { releaseStandingOf } from "./release-standing";
import type { ReleaseDetail } from "./types";

// What a release page's face says beside its standing (REQ-40 BC-1, BC-2, BC-3, BC-8): its date and
// where it runs, why a line shows nothing, the reader's next step where they have no act, and the
// criteria that need attention, named and never counted.

/** The date of a release: when it went out, else when its record last changed. */
export function faceDateOf(releasedAt: string | null, changedAt: string | undefined, t: Copy, date: (iso: string) => string): string | null {
  if (releasedAt) return t("releaseFace.date.released", { at: date(releasedAt) });
  return changedAt ? t("releaseFace.date.changed", { at: date(changedAt) }) : null;
}

/** Where it runs, by the environment's name and never a commit; `href` where the environment has an address. */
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

/** Why a line shows no clip or shot: its landing touched no screen, a screen changed and nothing is marked yet, or nobody said. */
export const noVisualKeyOf = (ui: boolean | null | undefined) =>
  ui === false ? ("releases.line.noUi" as const) : ui === true ? ("releaseFace.visual.owed" as const) : ("releaseFace.visual.none" as const);

/** Why the hero has no cover: read off every line it could have taken one from. */
export function noCoverKeyOf(lines: readonly { ui?: boolean | null | undefined }[]) {
  if (lines.some((l) => l.ui === true)) return "releaseFace.cover.owed" as const;
  if (lines.length > 0 && lines.every((l) => l.ui === false)) return "releaseFace.cover.noUi" as const;
  return "releaseFace.cover.none" as const;
}

/** The next step for a reader with no act of their own on this release, in plain words. */
export function nextStepWordsOf(r: ReleaseDetail, t: Copy, date: (iso: string) => string): string {
  if ((r.held?.length ?? 0) > 0) return t("releaseFace.next.held");
  const standing = releaseStandingOf(r, t, date);
  if (standing.next) return t("releases.peek.next", { step: standing.next });
  return r.state === "shipped" ? t("releaseFace.next.none") : standing.status;
}

/** Changes grouped by the screen a user meets them on, in the order first met; one group with no name where none is known. */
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

/** The criteria the release does not prove on its build, one entry per standing, each naming them. */
export function unprovenAttentionOf(page: Pick<ReleasePage, "knownIssues">, t: Copy, words: (statement: string) => string) {
  return STANDINGS.flatMap((s) => {
    const named = page.knownIssues.filter((k) => (s.of as readonly string[]).includes(k.standing)).map((k) => words(k.statement));
    return named.length > 0 ? [{ key: s.key, text: t(s.words), detail: [...new Set(named)].join("\n") }] : [];
  });
}

/** The summary's first sentence, whole: what the hero shows, the rest of it opening on demand. */
export const firstSentenceOf = (summary: string): string => /^[\s\S]*?[.!?](?=\s|$)/.exec(summary.trim())?.[0] ?? summary.trim();
