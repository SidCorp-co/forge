// The capability index every master and room prompt carries (ISS-1693, prompt-is-a-map): one line per
// capability, generated, never written. A capability is a guide the registry serves to agents, with the
// first door it acts through (`guides/registry.ts`), or a thing the project holds (`holdings.ts`): its
// test accounts by name, its environments and the Forge Box modes its devices serve. The agent that
// reads no guide still reads this, so it learns a capability exists without already knowing to look.
// The index has a hard budget, `CAPABILITY_INDEX_MAX_CHARS` (about 1.1k tokens): a guide line is
// whole (what it gives, when to reach for it, its door), never cut to fit, and where the lines overrun the build throws, naming the budget, so the
// registry cannot grow past what a prompt can carry in silence.

import type { CapabilityAudience } from '@forge/contracts/capability-check';
import type { StoreTrackState } from '@forge/contracts/store-tracks';
import type { SourceAccess } from '../integrations/source-host/index.js';
import { loginRouteWho } from '../project-config/index.js';
import type { Holdings } from './holdings.js';

/**
 * Most characters the index takes in any prompt (ISS-1693 c1): whole guide lines take about 3.8k, the
 * head, tail and bounded holdings the rest. Priced: 4800 not 4500 for the room-reply and channel-tree
 * guides (ISS-2032, ~75 tokens a prompt, ends when two guides fold); 5100 for the store tracks line
 * (ISS-2341, ~65 tokens; ISS-2092 c17 ~30 where none is recorded); 5450 for a master's source line (ISS-2394, ~80). Ends with a section of its own.
 */
export const CAPABILITY_INDEX_MAX_CHARS = 5450;

/** How many of one kind of holding a line names before it counts the rest and points at the check door. */
const NAMED_MAX = 2;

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

/** A guide with no door of its own is read with the door the tail of the index spells out: its line ends without an arrow. */
export const READ_DOOR = null;

/** `- slug: what it gives; when <when> → door`: whole clauses from the registry, never a cut summary. */
export function guideLine(guide: IndexedGuide): string {
  const [first, ...more] = guide.doors ?? [];
  const door = first ? ` → ${doorOf(first)}${more.length > 0 ? ` (+${more.length})` : ''}` : '';
  return `- ${guide.slug}: ${guide.gives}; when ${guide.when}${door}`;
}

const named = (names: readonly string[]) =>
  names.length > NAMED_MAX
    ? `${names.slice(0, NAMED_MAX).join(', ')} and ${names.length - NAMED_MAX} more`
    : names.join(', ');

/** A kind's count and its first names: the rest is read through the check door, never listed here. */
const counted = (names: readonly string[]) =>
  names.length > NAMED_MAX ? `${names.length}: ${named(names)}` : named(names);

/**
 * The lines of what the project holds, or a line saying it holds none of a kind that an agent says it
 * lacks most often: a kind left out would read as a kind nobody checked. Each kind names at most
 * NAMED_MAX holdings and counts the rest, so a project with many holds the same few lines; the check
 * door the head names lists them all. An environment's address is read through the check door, never carried here.
 */
export function holdingsLines(holdings: Holdings, audience: CapabilityAudience): string[] {
  const accounts = holdings.accounts.map(
    (a) => `${a.actor} (${a.role}${a.unaddressed ? ', cannot sign in yet' : ''})`,
  );
  const accountDoor =
    audience === 'master' ? 'sign in: `forge-runner judge-login`' : 'sign in: support.look';
  const lines: string[] = [];
  lines.push(
    accounts.length > 0
      ? `- Test accounts: ${counted(accounts)}; ${accountDoor}.`
      : '- Test accounts: none in a testing profile.',
  );
  for (const a of holdings.accounts.filter((h) => h.unaddressed).slice(0, NAMED_MAX)) {
    if (!a.unaddressed) continue;
    const { projectId, scope, name, adminOnly } = a.unaddressed;
    lines.push(
      audience === 'master'
        ? `- ${a.actor} cannot sign in yet: its secret names no sign-in address. ${loginRouteWho(scope, adminOnly)} It is added without reading the password: \`PATCH /api/projects/${projectId}/variables/secrets/${scope}/${name} {"set":{"loginRoute":"<https URL or /path>"}}\`.`
        : `- ${a.actor} cannot sign in yet: its secret names no sign-in address; support.ask_master to add it.`,
    );
  }
  if (holdings.strayTestSecrets.length > 0) {
    lines.push(`- Test secrets in no profile: ${counted(holdings.strayTestSecrets)}.`);
  }
  if (holdings.secrets.length > 0) {
    lines.push(`- Other secrets (names only): ${counted(holdings.secrets)}.`);
  }
  lines.push(
    holdings.environments.length > 0
      ? `- Environments: ${counted(holdings.environments.map((e) => `${e.name} (${e.tier})`))}.`
      : '- Environments: none declared.',
  );
  lines.push(
    holdings.boxes.length > 0
      ? `- Forge Box: ${holdings.boxes
          .map((b) => `${b.mode} on ${b.devices} device${b.devices === 1 ? '' : 's'}`)
          .join('; ')}; ${audience === 'master' ? 'guide boxes' : 'support.look'}.`
      : '- Forge Box: no bound device reports a mode it serves.',
  );
  lines.push(storeTracksLine(holdings.storeTracks ?? [], audience));
  if (audience === 'master' && holdings.source) lines.push(sourceLine(holdings.source));
  return lines;
}

export function sourceLine(source: SourceAccess): string {
  const bound = source.bound.filter((b) => b.active);
  const free = source.covering.filter((c) => !bound.some((b) => b.connectionId === c.connectionId));
  const has =
    bound.length > 0
      ? `bound (${counted(bound.map((b) => `${b.provider}, agentAccess ${b.agentAccess}`))})`
      : `no binding for ${source.repository ?? 'an undeclared repository'}`;
  const covers = free[0]
    ? `; connection ${free[0].connectionId} covers it${free.length > 1 ? ` (+${free.length - 1})` : ''}${bound.length > 0 ? '' : ' → integration-connections/:id/bindings'}`
    : '';
  const admins = source.admins.map((a) => (a.kind === 'agent' ? `${a.name} (agent)` : a.name));
  return `- Source: ${has}${covers}; ask project.admin in order: ${admins.length > 0 ? counted(admins) : 'nobody'}.`;
}

export const STORE_TRACKS_DOOR = {
  master: 'GET projects/:id/store-tracks',
  room: 'support.system',
};

export function storeTrackWords(t: StoreTrackState): string {
  const build = t.build ? ` (${t.build})` : '';
  const rollout = t.rollout === null ? '' : ` ${t.rollout}%`;
  return `${t.app} ${t.store} ${t.track} ${t.version}${build}${rollout} since ${t.since.slice(0, 10)}`;
}

export const UNRECORDED_STATE =
  'a store or deploy state no record holds is unknown, never unreleased';

export function storeTracksLine(
  tracks: readonly StoreTrackState[],
  audience: CapabilityAudience,
): string {
  if (tracks.length === 0) {
    return `- Store tracks: none recorded; ${UNRECORDED_STATE} → ${STORE_TRACKS_DOOR[audience]}.`;
  }
  const shown = [...tracks.filter((t) => t.public), ...tracks.filter((t) => !t.public)];
  return `- Store tracks (public is released; unlisted is unknown, never unreleased; read before asking a promotion): ${counted(shown.map(storeTrackWords))} → ${STORE_TRACKS_DOOR[audience]}.`;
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
    `Before you say there is no browser, test account, key or environment, or ask a person for one, ask Forge: ${
      audience === 'master'
        ? `\`${CHECK_DOOR.master(input.projectId)}\``
        : `\`${CHECK_DOOR.room()}\``
    }. It names what is held and its door.`,
  ].join('\n');
  const held = input.holdings
    ? [`Held (the check lists all):`, ...holdingsLines(input.holdings, audience)]
    : [
        'What this project holds could not be read while this was built: do not conclude it holds none; run the check above.',
      ];
  const tail = `Guides (read with ${input.read('<slug>')}; no → door: guide only):`;
  const fixed = [head, ...held, tail].join('\n');
  const lines = input.guides.map(guideLine);
  const text = [fixed, ...lines].join('\n');
  if (text.length > CAPABILITY_INDEX_MAX_CHARS) {
    throw new Error(
      `capabilities: the index takes ${text.length} characters, over its budget of ${CAPABILITY_INDEX_MAX_CHARS} (${input.guides.length} guides, ${held.join('\n').length} of holdings): fold guides or shorten their lines, never raise the budget unpriced`,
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
    if (door ? !line.includes(` → ${doorOf(door)}`) : line.includes(' → ')) {
      gaps.push(door ? `door ${door} of guide ${g.slug}` : `read door of guide ${g.slug}`);
    }
    if (line.endsWith('…') || line.includes('…')) gaps.push(`cut line of guide ${g.slug}`);
  }
  return gaps;
}

/**
 * What a prompt carries where the index could not be composed (a Forge defect the error tracker hears):
 * a line saying so and the check door, so the agent is told it has no index rather than reading none.
 */
export function capabilityIndexUnavailable(
  projectId: string,
  audience: CapabilityAudience,
  depth: 2 | 3,
): string {
  const door = audience === 'master' ? CHECK_DOOR.master(projectId) : CHECK_DOOR.room();
  return [
    `${'#'.repeat(depth)} What Forge gives you (index unavailable)`,
    `The capability index could not be built (a Forge defect, reported). Do not conclude Forge holds no browser, test account, key or environment: ask it, \`${door}\`.`,
  ].join('\n');
}
