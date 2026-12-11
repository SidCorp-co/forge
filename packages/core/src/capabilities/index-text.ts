// The capability index every master and room prompt carries (ISS-1693, prompt-is-a-map): one line per
// capability, generated, never written. A capability is a guide the registry serves to agents, with the
// first door it acts through (`guides/registry.ts`), or a thing the project holds (`holdings.ts`): its
// test accounts by name, its environments and the Forge Box modes its devices serve. The agent that
// reads no guide still reads this, so it learns a capability exists without already knowing to look.
// The index has a hard budget, `CAPABILITY_INDEX_MAX_CHARS` (about 1.2k tokens): a guide line is
// whole (what it gives, when to reach for it, its door), never cut to fit, and where the lines overrun the build throws, naming the budget, so the
// registry cannot grow past what a prompt can carry in silence.

import type { CapabilityAudience } from '@forge/contracts/capability-check';
import type { Holdings } from './holdings.js';

/** The most characters the index takes in any prompt: about 1.2k tokens. */
export const CAPABILITY_INDEX_MAX_CHARS = 5000;

/** How many of one kind of holding a line names before it counts the rest. */
const NAMED_MAX = 4;

export interface IndexedGuide {
  slug: string;
  /** What the capability gives and when to reach for it: `ForgeGuide.index`. */
  gives: string;
  when: string;
  doors?: readonly string[] | undefined;
}

/** The door an agent of `audience` calls to ask what Forge holds, as it is written in the head and the card. */
export const CHECK_DOOR = {
  master: (projectId: string) =>
    `forge-runner api projects/${projectId}/capabilities/check -X POST -d '{"want":"<what you lack>"}'`,
  room: () => 'support.holds { thread, want }',
} as const;

/** A guide's first door as the line shows it: no `/api` prefix, and how many more it has. */
export function doorOf(door: string): string {
  return door.replace(/^(GET|POST|PUT|PATCH|DELETE) \/api\//, '$1 ');
}

/** What a line names for a guide with no door of its own: the read door the tail of the index spells out. */
export const READ_DOOR = 'read guide';

/** `- slug: what it gives; when <when> → door`: whole clauses from the registry, never a cut summary. */
export function guideLine(guide: IndexedGuide): string {
  const [first, ...more] = guide.doors ?? [];
  const door = first ? `${doorOf(first)}${more.length > 0 ? ` (+${more.length})` : ''}` : READ_DOOR;
  return `- ${guide.slug}: ${guide.gives}; when ${guide.when} → ${door}`;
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
  const lines = input.guides.map(guideLine);
  const text = [fixed, ...lines].join('\n');
  if (text.length > CAPABILITY_INDEX_MAX_CHARS) {
    throw new Error(
      `capabilities: the index takes ${text.length} characters, over its budget of ${CAPABILITY_INDEX_MAX_CHARS} (${input.guides.length} guides): shorten what the project holds or fold guides, never raise the budget unpriced`,
    );
  }
  return text;
}

/**
 * What an index leaves out of the guides it is owed (ISS-1693): each guide, and the first door of each
 * guide that has one, that the text does not carry, by name. Empty where the index is whole.
 */
export function indexGaps(text: string, guides: readonly IndexedGuide[]): string[] {
  const gaps: string[] = [];
  const lines = text.split('\n');
  for (const g of guides) {
    const line = lines.find((l) => l.startsWith(`- ${g.slug}:`));
    if (!line) {
      gaps.push(`guide ${g.slug}`);
      continue;
    }
    if (!g.gives.trim()) gaps.push(`gives of guide ${g.slug}`);
    if (!g.when.trim() || !line.includes(`; when ${g.when}`)) gaps.push(`when of guide ${g.slug}`);
    const [door] = g.doors ?? [];
    if (!line.includes(`→ ${door ? doorOf(door) : READ_DOOR}`)) {
      gaps.push(door ? `door ${door} of guide ${g.slug}` : `read door of guide ${g.slug}`);
    }
    if (line.endsWith('…') || line.includes('…')) gaps.push(`cut line of guide ${g.slug}`);
  }
  return gaps;
}
