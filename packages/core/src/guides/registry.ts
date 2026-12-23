// The guides Forge serves, as the public `GET /api/guides` routes (`guides/routes.ts`), the MCP and the
// in-prompt pointers (`guides/guide-ref.ts`) read them. Core holds each one's index line and doors
// (`guides/catalog.ts`); its title, summary and text are read from the teaching snapshots, so a
// correction is a knowledge write with no release (REQ-140 BC-1,
// docs/modules/guides/where-a-page-lives.md).

import {
  guideOfPart,
  guideTeachingSlug,
  TAUGHT_GUIDE_PARTS,
  taughtText,
} from '../knowledge/index.js';
import { GUIDES } from './catalog.js';
import type { ForgeGuide, GuideMeta } from './types.js';

const GUIDE_BY_SLUG = new Map<string, GuideMeta>(GUIDES.map((g) => [g.slug, g]));

/** The guides an index lists first, in this order: where every role starts, then the Product's. */
const LISTED_FIRST: readonly string[] = ['agent-setup', 'product-role'];
const listedRank = (slug: string) => {
  const at = LISTED_FIRST.indexOf(slug);
  return at === -1 ? LISTED_FIRST.length : at;
};

/** Every guide's index line and doors, the start guides first. */
export function listGuides(): GuideMeta[] {
  return [...GUIDES].sort((a, b) => listedRank(a.slug) - listedRank(b.slug));
}

/** The index a reader is served: each guide's title, summary and version from its text in force. */
export async function guideIndex(): Promise<
  Pick<ForgeGuide, 'slug' | 'audience' | 'title' | 'summary' | 'version'>[]
> {
  return Promise.all(
    listGuides().map(async ({ slug }) => {
      const { title, summary, version } = await taughtText(guideTeachingSlug(slug));
      return { slug, audience: 'agent' as const, title, summary: summary ?? '', version };
    }),
  );
}

/** Whether `slug` names a guide or a page of one. */
export function guideExists(slug: string): boolean {
  return GUIDE_BY_SLUG.has(slug) || guideOfPart(slug) !== undefined;
}

export function getGuideMeta(slug: string): GuideMeta | undefined {
  return GUIDE_BY_SLUG.get(slug);
}

/** A guide's first page, or the page `slug` names, as the project's tiers (else the platform's) hold it. */
export async function getGuide(slug: string, projectId?: string): Promise<ForgeGuide | undefined> {
  const meta = GUIDE_BY_SLUG.get(slug);
  const partOf = guideOfPart(slug);
  if (!meta && !partOf) return undefined;
  const text = await taughtText(guideTeachingSlug(slug), projectId);
  const pages = await Promise.all(
    (TAUGHT_GUIDE_PARTS[slug] ?? []).map(async (page) => ({
      slug: page,
      title: (await taughtText(guideTeachingSlug(page), projectId)).title,
    })),
  );
  const doors = text.doors.length > 0 ? text.doors : meta?.doors;
  return {
    slug,
    audience: 'agent',
    title: text.title,
    summary: text.summary ?? '',
    version: text.version,
    body: text.body,
    ...(doors?.length ? { doors } : {}),
    ...(pages.length > 0 ? { pages } : {}),
    ...(partOf ? { partOf } : {}),
  };
}

/** Every page of a guide joined in order: what a check of what the guide teaches reads, never a session. */
export async function wholeGuideText(slug: string, projectId?: string): Promise<string> {
  const pages = [slug, ...(TAUGHT_GUIDE_PARTS[slug] ?? [])];
  const texts = await Promise.all(pages.map((p) => taughtText(guideTeachingSlug(p), projectId)));
  return texts.map((t) => t.body.trim()).join('\n\n');
}
