// The index as a prompt carries it (ISS-1693): the guides the registry serves to agents and what the
// project holds, read now. A project's holdings that cannot be read are said as unread, never left out.

import type { CapabilityAudience } from '@forge/contracts/capability-check';
import { getGuideMeta, listGuides } from '../guides/index.js';
import { logger } from '../lib/logger.js';
import { type Holdings, readHoldings } from './holdings.js';
import { capabilityIndexText, type IndexedGuide } from './index-text.js';

/** Every guide the registry serves to an agent, with its doors: the set the index must name whole. */
export function agentGuides(): IndexedGuide[] {
  return listGuides()
    .filter((g) => g.audience === 'agent')
    .map((g) => {
      const guide = getGuideMeta(g.slug);
      if (!guide?.index) {
        throw new Error(
          `capabilities: guide ${g.slug} declares no index line (gives, when) in the registry`,
        );
      }
      return { slug: g.slug, gives: guide.index.gives, when: guide.index.when, doors: guide.doors };
    });
}

/** What the project holds, or null where the read failed (said in the index, and logged). */
export async function holdingsOrNull(projectId: string): Promise<Holdings | null> {
  try {
    return await readHoldings(projectId);
  } catch (err) {
    logger.error(
      { err: (err as Error).message, projectId },
      'capabilities: what the project holds could not be read, the index says so in place of it',
    );
    return null;
  }
}

/** The index for a master's orientation or a room's brief. */
export async function capabilityIndexFor(
  projectId: string,
  audience: CapabilityAudience,
  depth: 2 | 3 = 2,
): Promise<string> {
  return capabilityIndexText({
    projectId,
    audience,
    guides: agentGuides(),
    holdings: await holdingsOrNull(projectId),
    read: (slug) =>
      audience === 'master'
        ? `\`forge-runner api guides/${slug}.md\``
        : `\`GET /api/guides/${slug}.md\``,
    depth,
  });
}
