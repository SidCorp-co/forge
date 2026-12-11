// The capability index every master and room prompt carries (ISS-1693, prompt-is-a-map): one line per
// capability, generated, never written. A capability is a guide the registry serves to agents, with the
// first door it acts through (`guides/registry.ts`), or a thing the project holds (`holdings.ts`): its
// test accounts by name, its environments and the Forge Box modes its devices serve. The agent that
// reads no guide still reads this, so it learns a capability exists without already knowing to look.
// The index has a hard budget, `CAPABILITY_INDEX_MAX_CHARS` (about a thousand tokens): a guide line is
// shortened to fit, and where even the bare lines overrun the build throws, naming the budget, so the
// registry cannot grow past what a prompt can carry in silence.

import type { CapabilityAudience } from '@forge/contracts/capability-check';
import type { ForgeGuide } from '../guides/types.js';
import type { Holdings } from './holdings.js';

/** The most characters the index takes in any prompt: about a thousand tokens. */
export const CAPABILITY_INDEX_MAX_CHARS = 4000;

/** The fewest characters of a guide's gist worth showing; under it the line is its slug and door. */
const GIST_MIN = 28;
const GIST_MAX = 70;

/** How many of one kind of holding a line names before it counts the rest. */
const NAMED_MAX = 4;

export type IndexedGuide = Pick<ForgeGuide, 'slug' | 'summary'> & {
  doors?: readonly string[] | undefined;
};

/** The door an agent of `audience` calls to ask what Forge holds, as it is written in the head and the card. */
export const CHECK_DOOR = {
  master: (projectId: string) =>
    `forge-runner api projects/${projectId}/capabilities/check -X POST -d '{"want":"<what you lack>"}'`,
  room: () => 'support.holds { thread, want }',
} as const;

/** The first clause of a summary, cut at a word: what the capability gives. */
export function gistOf(summary: string, max: number): string {
  const first = (summary.split(/(?<=\.)\s/)[0] ?? summary)
    .replace(/[\s.,;:]+$/, '')
    .replace(/\s+/g, ' ');
  if (first.length <= max) return first;
  const cut = first.slice(0, max - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), GIST_MIN)).trimEnd()}…`;
}

/** A guide's first door as the line shows it: no `/api` prefix, and how many more it has. */
export function doorOf(door: string): string {
  return door.replace(/^(GET|POST|PUT|PATCH|DELETE) \/api\//, '$1 ');
}

export function guideLine(guide: IndexedGuide, gist: number): string {
  const [first, ...more] = guide.doors ?? [];
  const door = first ? ` → ${doorOf(first)}${more.length > 0 ? ` (+${more.length})` : ''}` : '';
  const said = gist > 0 ? `: ${gistOf(guide.summary, gist)}` : '';
  return `- ${guide.slug}${said}${door}`;
}

const named = (names: readonly string[]) =>
  names.length > NAMED_MAX
    ? `${names.slice(0, NAMED_MAX).join(', ')} and ${names.length - NAMED_MAX} more`
    : names.join(', ');

/**
 * The lines of what the project holds, or a line saying it holds none of a kind that an agent says it
 * lacks most often: a kind left out would read as a kind nobody checked. Environments carry their
 * address for a master only; a room's prompt names the environment and never a host.
 */
export function holdingsLines(holdings: Holdings, audience: CapabilityAudience): string[] {
  const accounts = holdings.accounts.map(
    (a) =>
      `${a.actor} (${a.role}, profile ${a.profile}${a.environments.length > 0 ? `, signs in on ${a.environments.join('/')}` : ''})`,
  );
  const accountDoor =
    audience === 'master'
      ? "read one with `forge-runner api 'jobs/self/testing-profiles/<profile>/secrets?actor=<actor>&environment=<env>'`, or sign in a box with `forge-runner judge-login`"
      : 'support.look signs in as one on a screen';
  const lines: string[] = [];
  lines.push(
    accounts.length > 0
      ? `- Test accounts held: ${named(accounts)}; ${accountDoor}.`
      : '- Test accounts held: none in a testing profile.',
  );
  if (holdings.strayTestSecrets.length > 0) {
    lines.push(
      `- Test-scope secrets stored, named by no profile: ${named(holdings.strayTestSecrets)}; a profile actor naming one makes it an account.`,
    );
  }
  if (holdings.secrets.length > 0) {
    lines.push(`- Other secrets stored (names only): ${named(holdings.secrets)}.`);
  }
  lines.push(
    holdings.environments.length > 0
      ? `- Environments: ${named(
          holdings.environments.map(
            (e) => `${e.name} (${e.tier}${audience === 'master' && e.url ? `, ${e.url}` : ''})`,
          ),
        )}.`
      : '- Environments: none declared.',
  );
  lines.push(
    holdings.boxes.length > 0
      ? `- Forge Box (a browser a person can watch): ${holdings.boxes
          .map((b) => `${b.mode} on ${b.devices} device${b.devices === 1 ? '' : 's'}`)
          .join(
            '; ',
          )}; ${audience === 'master' ? 'POST /projects/:id/boxes, guide boxes' : 'support.look'}.`
      : '- Forge Box: no bound device reports a mode it serves.',
  );
  return lines;
}

export interface CapabilityIndexInput {
  projectId: string;
  audience: CapabilityAudience;
  guides: readonly IndexedGuide[];
  /** What the project holds; null where it could not be read, which the index says rather than omits. */
  holdings: Holdings | null;
  /** How this agent reads a guide. */
  read: (slug: string) => string;
  depth: 2 | 3;
}

export function capabilityIndexText(input: CapabilityIndexInput): string {
  const { audience } = input;
  const head = [
    `${'#'.repeat(input.depth)} What Forge gives you (index)`,
    `Before you tell a person there is no browser, test account, key or environment, or ask them for one, ask Forge what it holds: ${
      audience === 'master'
        ? `\`${CHECK_DOOR.master(input.projectId)}\``
        : `\`${CHECK_DOOR.room()}\``
    }. It names what is held and its door, and counts each ask for what Forge already held.`,
  ].join('\n');
  const held = input.holdings
    ? [`Held for this project:`, ...holdingsLines(input.holdings, audience)]
    : [
        'What this project holds could not be read while this was built: do not conclude it holds none; run the check above.',
      ];
  const tail = `Guides, one per capability, read with ${input.read('<slug>')}:`;
  const fixed = [head, ...held, tail].join('\n');
  const room = CAPABILITY_INDEX_MAX_CHARS - fixed.length - 1;
  const render = (gist: number) => input.guides.map((g) => guideLine(g, gist));
  const size = (lines: readonly string[]) => lines.reduce((n, l) => n + l.length + 1, 0);
  for (let gist = GIST_MAX; ; gist -= 6) {
    const g = gist < GIST_MIN ? 0 : gist;
    const lines = render(g);
    if (size(lines) <= room) return [fixed, ...lines].join('\n');
    if (g === 0) {
      throw new Error(
        `capabilities: the index takes ${fixed.length + size(lines)} characters with every guide as a bare line, over its budget of ${CAPABILITY_INDEX_MAX_CHARS} (${input.guides.length} guides): shorten what the project holds or fold guides, never raise the budget unpriced`,
      );
    }
  }
}

/**
 * What an index leaves out of the guides it is owed (ISS-1693): each guide, and the first door of each
 * guide that has one, that the text does not carry, by name. Empty where the index is whole.
 */
export function indexGaps(text: string, guides: readonly IndexedGuide[]): string[] {
  const gaps: string[] = [];
  for (const g of guides) {
    if (!text.split('\n').some((l) => l.startsWith(`- ${g.slug}`))) {
      gaps.push(`guide ${g.slug}`);
      continue;
    }
    const [door] = g.doors ?? [];
    if (door && !text.includes(doorOf(door))) gaps.push(`door ${door} of guide ${g.slug}`);
  }
  return gaps;
}
