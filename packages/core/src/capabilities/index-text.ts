// The capability index every master and room prompt carries (ISS-1693, prompt-is-a-map): one line per
// capability, generated, never written. A capability is a guide the registry serves to agents, with the
// first door it acts through (`guides/registry.ts`), or a thing the project holds (`holdings.ts`): its
// test accounts by name, its environments and the Forge Box modes its devices serve. The agent that
// reads no guide still reads this, so it learns a capability exists without already knowing to look.
// Two budgets (ISS-2286 c86): Forge's head and whole guide lines, never cut, throw by name over theirs so the
// registry cannot outgrow a prompt in silence; what a project holds is compacted to a block of its own.

import type { CapabilityAudience } from '@forge/contracts/capability-check';
import type { StoreTrackState } from '@forge/contracts/store-tracks';
import type { SourceAccess } from '../integrations/source-host/index.js';
import { loginRouteWho } from '../project-config/index.js';
import type { Holdings } from './holdings.js';

/** Head, tail and whole guide lines, ~4.3k; priced: room-reply, channel-tree (ISS-2032, ~75 tokens, ends when two guides fold). */
export const CAPABILITY_INDEX_GUIDES_MAX_CHARS = 4400;
/** The held block with its heading, compacted, never thrown; priced: store tracks (ISS-2341 ~65, ISS-2092 c17 ~30), source (ISS-2394 ~80). */
export const CAPABILITY_HOLDINGS_MAX_CHARS = 1050;
export const CAPABILITY_INDEX_MAX_CHARS =
  CAPABILITY_INDEX_GUIDES_MAX_CHARS + CAPABILITY_HOLDINGS_MAX_CHARS;

/** How many of one kind of holding a line names before it counts the rest and points at the check door. */
const NAMED_MAX = 2;

const HELD_LINE_MAX = 420;

const HELD_HEAD = 'Held (the check lists all):';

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

/** A kind's count and its first `n` names: the rest is read through the check door, never listed here. */
const counted = (names: readonly string[], n: number = NAMED_MAX) => {
  if (names.length <= n) return names.join(', ');
  if (n === 0) return `${names.length}`;
  return `${names.length}: ${names.slice(0, n).join(', ')} and ${names.length - n} more`;
};

type HeldLine = (n: number) => string;

interface Held {
  line: HeldLine;
  /** A kind line says what is or is not held and is kept first; a detail line fills what room is left. */
  detail?: true;
}

const at =
  (line: string): HeldLine =>
  () =>
    line;

function fitLine(line: HeldLine, most: number): string | null {
  for (let n = most; n >= 0; n--) {
    const text = line(n);
    if (text.length <= HELD_LINE_MAX) return text;
  }
  return null;
}

const leftOut = (count: number) =>
  `- ${count} more held lines left out for length: the check above lists them.`;

const sizeOf = (lines: readonly string[]) => lines.reduce((sum, l) => sum + l.length + 1, 0);

/**
 * The held lines inside `budget`: detail lines leave first, then every line names fewer holdings down to
 * its count alone, then kind lines leave from the last; one line counts what left, pointing at the check.
 */
function fitHeld(held: readonly Held[], budget: number): string[] {
  const details = held.filter((h) => h.detail).length;
  for (let n = NAMED_MAX; n >= 0; n--) {
    const lines = held.map((h) => fitLine(h.line, n));
    for (let keep = details; keep >= 0; keep--) {
      let seen = 0;
      const fitted = inBudget(
        lines.filter((_, i) => !held[i]?.detail || seen++ < keep),
        held.length,
        budget,
      );
      if (fitted) return fitted;
    }
  }
  const kinds = held.filter((h) => !h.detail).map((h) => fitLine(h.line, 0));
  for (let keep = kinds.length - 1; keep >= 0; keep--) {
    const fitted = inBudget(kinds.slice(0, keep), held.length, budget);
    if (fitted) return fitted;
  }
  return [leftOut(held.length)];
}

function inBudget(
  lines: readonly (string | null)[],
  total: number,
  budget: number,
): string[] | null {
  const kept = lines.filter((l): l is string => l != null);
  const all = kept.length < total ? [...kept, leftOut(total - kept.length)] : kept;
  return sizeOf(all) <= budget ? all : null;
}

/**
 * The lines of what the project holds, or a line saying it holds none of a kind that an agent says it
 * lacks most often: a kind left out would read as a kind nobody checked. Each kind names at most
 * NAMED_MAX holdings and counts the rest, fewer where the block is full (`fitHeld`); the check door the
 * head names lists them all. An environment's address is read through the check door, never carried here.
 */
export function holdingsLines(holdings: Holdings, audience: CapabilityAudience): string[] {
  const accounts = holdings.accounts.map(
    (a) => `${a.actor} (${a.role}${a.unaddressed ? ', cannot sign in yet' : ''})`,
  );
  const accountDoor =
    audience === 'master' ? 'sign in: `forge-runner judge-login`' : 'sign in: support.look';
  const held: Held[] = [];
  held.push({
    line:
      accounts.length > 0
        ? (n) => `- Test accounts: ${counted(accounts, n)}; ${accountDoor}.`
        : at('- Test accounts: none in a testing profile.'),
  });
  const onBoxes = (holdings.boxLogins ?? []).map(
    (l) => `${l.name} (${l.role}, ${l.environment}) on box ${l.box} at ${l.path}`,
  );
  if (onBoxes.length > 0) {
    held.push({
      line: (n) => `- Test logins kept on a box, not in Forge: ${counted(onBoxes, n)}.`,
    });
  }
  for (const a of holdings.accounts.filter((h) => h.unaddressed).slice(0, NAMED_MAX)) {
    if (!a.unaddressed) continue;
    const { projectId, scope, name, adminOnly } = a.unaddressed;
    held.push({
      detail: true,
      line: at(
        audience === 'master'
          ? `- ${a.actor} cannot sign in yet: its secret names no sign-in address. ${loginRouteWho(scope, adminOnly)} It is added without reading the password: \`PATCH /api/projects/${projectId}/variables/<the id of secret://${scope}/${name}> {"set":{"loginRoute":"<https URL or /path>"}}\`.`
          : `- ${a.actor} cannot sign in yet: its secret names no sign-in address; support.ask_master to add it.`,
      ),
    });
  }
  const { strayTestSecrets: stray, secrets } = holdings;
  if (stray.length > 0)
    held.push({ line: (n) => `- Test secrets in no profile: ${counted(stray, n)}.` });
  if (secrets.length > 0)
    held.push({ line: (n) => `- Other secrets (names only): ${counted(secrets, n)}.` });
  const environments = holdings.environments.map((e) => `${e.name} (${e.tier})`);
  held.push({
    line:
      environments.length > 0
        ? (n) => `- Environments: ${counted(environments, n)}.`
        : at('- Environments: none declared.'),
  });
  held.push({
    line: at(
      holdings.boxes.length > 0
        ? `- Forge Box: ${holdings.boxes
            .map((b) => `${b.mode} on ${b.devices} device${b.devices === 1 ? '' : 's'}`)
            .join('; ')}; ${audience === 'master' ? 'guide boxes' : 'support.look'}.`
        : '- Forge Box: no bound device reports a mode it serves.',
    ),
  });
  held.push({ line: (n) => storeTracksLine(holdings.storeTracks ?? [], audience, n) });
  const { source } = holdings;
  if (audience === 'master' && source) held.push({ line: (n) => sourceLine(source, n) });
  return fitHeld(held, CAPABILITY_HOLDINGS_MAX_CHARS - HELD_HEAD.length - 1);
}

export function sourceLine(source: SourceAccess, n: number = NAMED_MAX): string {
  const bound = source.bound.filter((b) => b.active);
  const free = source.covering.filter((c) => !bound.some((b) => b.connectionId === c.connectionId));
  const has =
    bound.length > 0
      ? `bound (${counted(
          bound.map((b) => `${b.provider}, agentAccess ${b.agentAccess}`),
          n,
        )})`
      : `no binding for ${source.repository ?? 'an undeclared repository'}`;
  const covers = free[0]
    ? `; connection ${free[0].connectionId} covers it${free.length > 1 ? ` (+${free.length - 1})` : ''}${bound.length > 0 ? '' : ' → integration-connections/:id/bindings'}`
    : '';
  const admins = source.admins.map((a) => (a.kind === 'agent' ? `${a.name} (agent)` : a.name));
  return `- Source: ${has}${covers}; ask project.admin in order: ${admins.length > 0 ? counted(admins, n) : 'nobody'}.`;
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
  n: number = NAMED_MAX,
): string {
  if (tracks.length === 0) {
    return `- Store tracks: none recorded; ${UNRECORDED_STATE} → ${STORE_TRACKS_DOOR[audience]}.`;
  }
  const shown = [...tracks.filter((t) => t.public), ...tracks.filter((t) => !t.public)];
  return `- Store tracks (public is released; unlisted is unknown, never unreleased; read before asking a promotion): ${counted(shown.map(storeTrackWords), n)} → ${STORE_TRACKS_DOOR[audience]}.`;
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
    ? [HELD_HEAD, ...holdingsLines(input.holdings, audience)]
    : [
        'What this project holds could not be read while this was built: do not conclude it holds none; run the check above.',
      ];
  const tail = `Guides (read with ${input.read('<slug>')}; no → door: guide only):`;
  const lines = input.guides.map(guideLine);
  const own = [head, tail, ...lines].join('\n').length;
  if (own > CAPABILITY_INDEX_GUIDES_MAX_CHARS) {
    throw new Error(
      `capabilities: the index's own text takes ${own} characters, over its budget of ${CAPABILITY_INDEX_GUIDES_MAX_CHARS} (${input.guides.length} guides): fold guides or shorten their lines, never raise the budget unpriced`,
    );
  }
  return [head, ...held, tail, ...lines].join('\n');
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
