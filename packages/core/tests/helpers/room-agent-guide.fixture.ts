// The guides as the migrations seed them, every page of one joined, so a sentence is pinned wherever its page stands.

import { getGuideMeta } from '../../src/guides/registry.js';
import { doorNamed } from '../../src/guides/served.js';
import type { ForgeGuide } from '../../src/guides/types.js';
import { seededTeaching } from '../../src/knowledge/teaching-seed.fixture.js';
import { guideTeachingSlug, TAUGHT_GUIDE_PARTS } from '../../src/knowledge/teaching-slugs.js';
import { cardText, doorCatalog } from '../../src/lib/door-catalog.js';

function seededGuide(slug: string): ForgeGuide {
  const seeded = seededTeaching();
  const entries = [slug, ...(TAUGHT_GUIDE_PARTS[slug] ?? [])].map((page) => {
    const entry = seeded.get(guideTeachingSlug(page));
    if (!entry) throw new Error(`the seed holds no text ${guideTeachingSlug(page)}`);
    return entry;
  });
  const [first] = entries as [(typeof entries)[number]];
  const doors = getGuideMeta(slug)?.doors;
  return {
    slug,
    audience: 'agent',
    title: first.title,
    summary: first.summary ?? '',
    version: first.version,
    body: entries.map((e) => e.body.trim()).join('\n\n'),
    ...(doors ? { doors } : {}),
  };
}

export const guideAsRead = (slug: string): ForgeGuide | undefined =>
  getGuideMeta(slug) && seededGuide(slug);

export function guideWithCards(guide: ForgeGuide): string {
  if (!guide.doors?.length) return guide.body;
  const catalog = doorCatalog();
  const cards = guide.doors.map((id) => {
    const door = doorNamed(catalog, id);
    if (!door) throw new Error(`guide ${guide.slug} acts through ${id}, which no door serves`);
    return cardText(door, 3);
  });
  return [guide.body, ...cards].join('\n\n');
}

export const ROOM_AGENT_GUIDE = seededGuide('room-agent');
export const DISPATCH_GUIDE = seededGuide('dispatch');
export const FORGE_MASTER_GUIDE = seededGuide('forge-master');
export const ISSUE_FLOW_GUIDE = seededGuide('issue-flow');
export const QA_GUIDE = seededGuide('qa');
export const ECOSYSTEM_INBOX_GUIDE = seededGuide('ecosystem-inbox');
export const RELEASE_TAGS_GUIDE = seededGuide('release-tags');
export const PRODUCT_ROLE_GUIDE = seededGuide('product-role');
export const WORKFLOW_TEMPLATES_GUIDE = seededGuide('workflow-templates');
export const ASSISTANT_METHOD = seededGuide('answering-as-the-assistant').body;

export async function servedWhole(
  request: (path: string) => Response | Promise<Response>,
  slug: string,
): Promise<string> {
  const read = async (path: string) => {
    const res = await request(path);
    if (res.status !== 200) throw new Error(`${path} answers ${res.status}`);
    return res.text();
  };
  const first = await read(`/guides/${slug}.md`);
  const rest = first.split('\n## The rest, one page per step or situation')[1] ?? '';
  const pages = [...rest.matchAll(/`GET \/api(\/guides\/[a-z-]+\.md)`$/gm)].map((m) => m[1] ?? '');
  const texts = [first, ...(await Promise.all(pages.map(read)))];
  const lines = texts.flatMap((t) =>
    [...t.matchAll(/^- `([^`]+)`: when /gm)].map((m) => m[1] ?? ''),
  );
  const cards = await Promise.all(
    lines.map((door) => read(`/guides/doors.md?door=${encodeURIComponent(door)}`)),
  );
  return [...texts, ...cards].join('\n\n');
}
