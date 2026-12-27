// A guide as it is served (ISS-1251): its method, then the doors it acts through, rendered from the
// door catalog, so a door is taught in one place and every page that names it reads the same card.

import type { CardAudience } from '@forge/contracts/capability-cards';
import { TEACHING_TEXT_MAX_BYTES } from '@forge/contracts/teaching';
import {
  cardText,
  type DoorCatalog,
  doorCatalog,
  doorNames,
  tier0Map,
} from '../lib/door-catalog.js';
import type { ForgeGuide } from './types.js';

/**
 * The catalog door a guide or a reader names: an MCP action, a REST write, a REST twin of one, or the
 * capability name a Tier-0 map gives it (`issues.merge`).
 */
const ALSO_NAMED: Readonly<Record<string, string>> = {
  'feedback.triage': 'project_feedback.triage',
};

export function doorNamed(catalog: DoorCatalog, asked: string) {
  const id = ALSO_NAMED[asked] ?? asked;
  const names = doorNames(catalog.doors);
  const named = (ref: string) =>
    catalog.doors.find(
      (d) => d.id === ref || d.twins?.includes(ref) || d.card?.id === ref || names.get(d.id) === ref,
    );
  // a route under other parameter names, or filled in, is the route the app serves (FB-1632)
  const route = named(id) ? null : catalog.servedRoute(id);
  return named(route ?? id);
}

/**
 * The page of one group a map names by its count (`releases.*`): each of its doors by name and when
 * to use it, so every name on a map leads to a card; null where no door is in the group.
 */
export function doorGroupPage(catalog: DoorCatalog, asked: string): string | null {
  const tool = asked.replace(/\.\*(?: \(\d+\))?$/, '');
  const names = doorNames(catalog.doors);
  const lines = catalog.doors.flatMap((d) => {
    const name = names.get(d.id);
    if (!d.card || !name?.startsWith(`${tool}.`)) return [];
    const route = name === d.id ? '' : ` (\`${d.id}\`)`;
    return [`- \`${name}\`${route}: when ${d.card.situations.map((s) => s.when).join('; or when ')}`];
  });
  if (lines.length === 0) return null;
  return `# \`${tool}.*\`

Each door of this group and when to reach for it. Before a door's first use read its card:
\`guides/doors.md?door=<its name here>\`.

${lines.sort().join('\n')}
`;
}

const DOORS_HEADING = '## The doors this guide acts through';

export const publicPage = (slug: string): string => `GET /api/guides/${slug}.md`;
export const projectPage =
  (projectId: string) =>
  (slug: string): string =>
    `GET /api/projects/${projectId}/guides/${slug}.md`;

function pagesBlock(guide: Served, pageAt: (slug: string) => string): string {
  if (guide.partOf) return `\n\nThe guide this page belongs to: \`${pageAt(guide.partOf)}\`.`;
  if (!guide.pages?.length) return '';
  return `\n\n## The rest, one page per step or situation

Read a page when you reach what it is for, not before.

${guide.pages.map((p) => `- ${p.title}: \`${pageAt(p.slug)}\``).join('\n')}`;
}

type Served = Pick<ForgeGuide, 'slug' | 'body' | 'doors' | 'pages' | 'partOf'>;

/** A guide's page as served: each door's whole card, or past the session budget a line naming where it is read. */
export function servedGuideBody(
  guide: Served,
  pageAt: (slug: string) => string = publicPage,
): string {
  const text = `${guide.body.trimEnd()}${pagesBlock(guide, pageAt)}`;
  if (!guide.doors?.length) return guide.pages?.length || guide.partOf ? `${text}\n` : guide.body;
  const catalog = doorCatalog();
  const doors = guide.doors.map((id) => {
    const door = doorNamed(catalog, id);
    if (!door) {
      throw new Error(
        `guide ${guide.slug}: it acts through ${id}, which this build serves no door as (guides/served.ts)`,
      );
    }
    return { id, door };
  });
  const whole = `${text}

${DOORS_HEADING}

Each door's card: when to reach for it, how, one worked call and the wrong way agents take.

${doors.map(({ door }) => cardText(door, 3)).join('\n\n')}
`;
  if (Buffer.byteLength(whole, 'utf8') <= TEACHING_TEXT_MAX_BYTES) return whole;
  return `${text}

${DOORS_HEADING}

Before a door's first use read its card (how, one worked call, the wrong way agents take) at
\`GET /api/guides/doors.md?door=<door>\`.

${doors.map(({ id, door }) => `- \`${id}\`: when ${door.card?.situations[0]?.when ?? door.summary}`).join('\n')}
`;
}

/**
 * The guide list as a guide body (ISS-1307): the MCP reads it as `guide:index`, so a reader carrying
 * that name onto REST asks for `guides/index.md`. Rendered from the registry `GET /api/guides` lists,
 * so it names exactly the guides served; each link is relative, so it resolves under either mount.
 */
export function guideIndexBody(
  guides: readonly Pick<ForgeGuide, 'slug' | 'title' | 'summary'>[],
): string {
  return `# Forge guides

Every guide core serves; read one as \`GET /api/guides/<slug>.md\`. The same list as JSON: \`GET /api/guides\`.

${guides.map((g) => `- [${g.title}](${g.slug}.md): ${g.summary}`).join('\n')}
`;
}

/** Every door a card teaches, by audience and situation; the doors no card teaches yet are counted. */
export function doorsPage(catalog: DoorCatalog): string {
  const taught = catalog.doors.filter((d) => d.card);
  const audiences = ['run', 'master', 'bot', 'person'] as const;
  const sections = audiences.map((a) => {
    const lines = taught.flatMap((d) =>
      (d.card?.situations ?? [])
        .filter((s) => d.card?.audience.includes(a) && (!s.for || s.for.includes(a)))
        .map((s) => `- when ${s.when} → \`${d.id}\``),
    );
    return `## For a ${a}\n\n${lines.join('\n')}`;
  });
  return `# Doors

Every door an agent acts through, by the situation that calls for it. A door's card, with its
practice, one worked call and the wrong way agents take: \`guides/doors.md?door=<door>\`.

${sections.join('\n\n')}

${catalog.doors.length - taught.length} of ${catalog.doors.length} doors carry no card yet.
`;
}

/**
 * One audience's Tier-0 map (ISS-1251): a line per situation, "when X → the door", the page a master's
 * skill points at, so the situations a master meets are rendered from the cards by the core its box
 * talks to rather than written into the skill a runner release ships.
 */
export function audienceMapPage(catalog: DoorCatalog, audience: CardAudience): string {
  return `# Your map (${audience})

When you meet one of these, use the door it names; before its first use, read its card
(\`guides/doors.md?door=<the door>\`).

${tier0Map(catalog.doors, audience).text}
`;
}
