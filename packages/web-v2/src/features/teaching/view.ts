// An edit carries its tier's whole set, so what it changed is what its base held at another version, or not at all, and what it dropped.

import type { LegendTone, ListGroup } from "@/design";
import type { Copy } from "@/lib/i18n/product-copy";
import type { TeachingEdit, TeachingEntry, TeachingScope, TextInForce } from "./types";

export type EditStanding = "active" | "waiting" | "outdated" | "replaced" | "rolledBack";

export const STANDING_TONE: Record<EditStanding, LegendTone> = {
  active: "run",
  waiting: "you",
  outdated: "neutral",
  replaced: "done",
  rolledBack: "blocked",
};

export function standingOf(edit: Pick<TeachingEdit, "state" | "baseId">, activeId: string | null): EditStanding {
  if (edit.state === "active") return "active";
  if (edit.state === "superseded") return "replaced";
  if (edit.state === "rolled_back") return "rolledBack";
  return edit.baseId === activeId ? "waiting" : "outdated";
}

export const activeIdOf = (edits: readonly TeachingEdit[]): string | null => edits.find((e) => e.state === "active")?.id ?? null;

type Versioned = { slug: string; version: number };

export function changedSlugs(edit: readonly Versioned[], base: readonly Versioned[] | null): string[] {
  const before = new Map((base ?? []).map((e) => [e.slug, e.version]));
  const after = new Set(edit.map((e) => e.slug));
  return [...edit.filter((e) => before.get(e.slug) !== e.version).map((e) => e.slug), ...[...before.keys()].filter((slug) => !after.has(slug))];
}

export function changedInList(edit: TeachingEdit, edits: readonly TeachingEdit[]): string[] | null {
  if (!edit.baseId) return changedSlugs(edit.slugs, null);
  const base = edits.find((e) => e.id === edit.baseId);
  return base ? changedSlugs(edit.slugs, base.slugs) : null;
}

export interface TextChange {
  slug: string;
  title: string;
  before: string | null;
  after: string | null;
}

export function changesOf(edit: readonly TeachingEntry[], base: readonly TeachingEntry[] | null): TextChange[] {
  const after = new Map(edit.map((e) => [e.slug, e]));
  const before = new Map((base ?? []).map((e) => [e.slug, e]));
  return changedSlugs(edit, base).map((slug) => {
    const now = after.get(slug);
    const was = before.get(slug);
    return { slug, title: (now ?? was)?.title ?? titleFromSlug(slug), before: was ? readable(was.body) : null, after: now ? readable(now.body) : null };
  });
}

export const editorOf = (edit: Pick<TeachingEdit, "createdBy" | "createdByName">, t: Copy): string => (edit.createdBy ? (edit.createdByName ?? "—") : t("teaching.byForge"));

export const titleFromSlug = (slug: string) => slug.replace(/^guide-/, "").replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase());

export function asJsonText(body: string): string | null {
  if (!body.trimStart().startsWith("{")) return null;
  try {
    return JSON.stringify(JSON.parse(body), null, 2);
  } catch {
    return null;
  }
}

const readable = (body: string) => asJsonText(body) ?? body;

const SOURCES: readonly TeachingScope[] = ["project", "org", "platform"];

export function sourceGroups(texts: readonly TextInForce[], t: Copy): ListGroup<TextInForce>[] {
  const groups = SOURCES.map((from) => ({
    id: from,
    label: t(`teaching.source.${from}`),
    tone: SOURCE_TONE[from],
    rows: texts.filter((x) => x.from === from).sort((a, b) => a.title.localeCompare(b.title)),
  })).filter((g) => g.rows.length > 0);
  return groups.map((g) => ({ ...g, collapsed: g.id === "platform" && groups.length > 1 }));
}

export const SOURCE_TONE: Record<TeachingScope, LegendTone> = { project: "run", org: "ready", platform: "neutral" };
