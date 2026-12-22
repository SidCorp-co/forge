// The room agent's guide as a test reads it: the teaching text the migrations seed at the platform
// tier (`knowledge/teaching-seed.fixture.ts`), its entries joined in order as `guides/registry.ts:getGuide`
// serves them, under the doors core carries for it. A test pinning a sentence of the guide reads it here
// rather than from a literal in core, so the sentence is a knowledge write away from changing.

import { getCodeGuide, getGuideMeta } from '../../src/guides/registry.js';
import type { ForgeGuide } from '../../src/guides/types.js';
import { seededTeaching } from '../../src/knowledge/teaching-seed.fixture.js';
import { guideTeachingSlug, TAUGHT_GUIDE_PARTS } from '../../src/knowledge/teaching-slugs.js';

export function seededGuideBody(slug: string): string | undefined {
  const seeded = seededTeaching();
  const first = seeded.get(guideTeachingSlug(slug));
  if (!first) return undefined;
  const more = (TAUGHT_GUIDE_PARTS[slug] ?? []).map((part) => {
    const entry = seeded.get(guideTeachingSlug(part));
    if (!entry)
      throw new Error(`the seed holds no text ${guideTeachingSlug(part)} for guide ${slug}`);
    return entry.body;
  });
  return more.length === 0 ? first.body : [first.body, ...more].map((b) => b.trim()).join('\n\n');
}

function seededGuide(slug: string): ForgeGuide {
  const meta = getGuideMeta(slug);
  const body = seededGuideBody(slug);
  if (!meta || body === undefined) throw new Error(`no seeded guide ${slug}`);
  return { ...meta, body };
}

export const ROOM_AGENT_GUIDE: ForgeGuide = seededGuide('room-agent');

/** A guide as an agent reads it: the one core carries in code, or the one the seed teaches. */
export function guideAsRead(slug: string): ForgeGuide | undefined {
  return (
    getCodeGuide(slug) ?? (seededGuideBody(slug) === undefined ? undefined : seededGuide(slug))
  );
}
