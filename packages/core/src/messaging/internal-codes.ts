// The internal codes no room's reader is shown (ISS-872, ISS-873): an issue key, an environment
// variable's name, a commit sha (or a room id, thread id or uuid the same hex rule catches, each
// named as what it is) or a credential word, and the places nobody can open. A pattern stays only for
// those (ISS-1602): an MR or PR number is taught in the shape a refusal gives and in the room
// agent's guide, and judged by the agent; a variable's name is a credential's name, so it stays. One list, read by the support
// session's screen (`support/screen.ts`) and by a chat room agent's question posts
// (`assistant/chat-room/question-voice.ts`), each refusing by name with the one shape that passes.
//
// An issue key is read by its prefix, never by its shape alone (ISS-1107): a store's order number
// (RIV-68493) is a prefix, a dash and digits too. The prefixes are the ones core mints for its own
// records (`FORGE_KEY_PREFIXES`) and every Forge project's issue prefix, less the codes the project
// declared its users read as their own (`userFacingCodes` in its project document).

import { RECORD_KEY_PREFIXES } from '@forge/contracts/record-keys';
import type { MessageRefusal } from './contract.js';

/**
 * The prefixes core mints a record key under, whatever project: the records (`ISS-673`, `REQ-66`,
 * `FB-147`, `MK-10`, `record-keys.ts:RECORD_KEY_PREFIXES`), a requirement's criterion
 * (`requirements/rules.ts`, `BC-8`) and a lesson (`knowledge/lesson-entries.ts`, `L-65`).
 */
export const FORGE_KEY_PREFIXES: readonly string[] = [...RECORD_KEY_PREFIXES, 'BC', 'L'];

/**
 * The prefixes a room reads as issue keys: core's own and every project's `issuePrefixes`, less the
 * `userFacing` codes the project declared its own. Upper case, each once.
 */
export function keyPrefixesOf(
  issuePrefixes: readonly string[],
  userFacing: readonly string[],
): readonly string[] {
  const own = new Set(userFacing.map((p) => p.toUpperCase()));
  const all = [...FORGE_KEY_PREFIXES, ...issuePrefixes].map((p) => p.toUpperCase());
  return [...new Set(all)].filter((p) => /^[A-Z][A-Z0-9]*$/.test(p) && !own.has(p));
}

/** The kind an issue key is named by. */
export const ISSUE_KEY = 'issue key';

/** A key under one of `prefixes`: the prefix, a dash and a number (ISS-89, FB-12, REQ-77). */
function issueKeyRe(prefixes: readonly string[]): RegExp | null {
  if (prefixes.length === 0) return null;
  return new RegExp(`\\b(?:${prefixes.join('|')})-\\d{1,6}\\b`, 'g');
}

/** A uuid, alone or as a Forge question thread's id (`question-<uuid>-<round>`). */
const UUID_RE = /(question-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/**
 * What a hex run the sha rule caught is, so the refusal points the writer at it: a run inside a
 * question thread's id or another uuid, a chat server's 24-hex room id, else a commit sha. Names
 * the match only; what is refused is the rule's.
 */
function hexRunKind(text: string, at: number, length: number): string {
  for (const u of text.matchAll(UUID_RE)) {
    if (at >= u.index && at + length <= u.index + u[0].length) {
      return u[1] ? 'thread id' : 'uuid';
    }
  }
  return length === 24 ? 'chat room id' : 'commit sha';
}

/**
 * One kind of internal code besides an issue key, as the refusal names it, and how it is found;
 * `named` names a match by what holds it where one rule catches more than one kind.
 */
const INTERNAL_CODES: readonly {
  kind: string;
  re: RegExp;
  named?: (text: string, at: number, length: number) => string;
}[] = [
  // upper snake case with at least one underscore, a wildcard segment included (VIRTUAL_MACHINES_*_KEY)
  {
    kind: 'environment variable name',
    re: /(?<![A-Za-z0-9_])[A-Z][A-Z0-9]*(?:_(?:[A-Z0-9]+|\*))+(?![A-Za-z0-9_])/g,
  },
  // 7 to 40 lower-case hex holding a letter and a digit: an order number is digits alone
  {
    kind: 'commit sha',
    re: /(?<![A-Za-z0-9])(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,40}(?![A-Za-z0-9])/g,
    named: hexRunKind,
  },
  {
    kind: 'credential word',
    re: /\b(?:tokens?|secrets?|passwords?|credentials?|key\s+rotation)\b/gi,
  },
];

/**
 * Where a reader cannot follow a post (ISS-1567): a path on the box that wrote it, a `file://` link
 * and a localhost address open nothing on a person's own device. One list for JavaScript and
 * Postgres alike, in the subset both read (`support/reply-patterns.ts`: no word-boundary escape, no
 * lookaround), so the screen refuses a post with the words the daily count reads. Group 1 is the
 * place itself; the group before it only keeps a path off a longer word or a web address.
 */
const NOT_A_LINK = '[^\\s)\\]>"\']*';
export const UNREACHABLE_PLACES: readonly { kind: string; source: string }[] = [
  {
    kind: 'box file path',
    source: `(?:^|[^A-Za-z0-9_./:~-])((?:~|/(?:home|root|tmp|var|opt|usr|etc|mnt|srv|Users))/${NOT_A_LINK})`,
  },
  { kind: 'file link', source: `(?:^|[^A-Za-z0-9])(file://${NOT_A_LINK})` },
  {
    kind: 'localhost link',
    source: `(?:^|[^A-Za-z0-9.-])((?:https?://(?:localhost|127\\.0\\.0\\.1|0\\.0\\.0\\.0|\\[::1\\])(?::[0-9]+)?|(?:localhost|127\\.0\\.0\\.1):[0-9]+)(?:/${NOT_A_LINK})?)`,
  },
];

/** The kinds of `UNREACHABLE_PLACES`: refused in any room, whoever reads it, for nobody can open one. */
export const PLACE_KINDS: ReadonlySet<string> = new Set(UNREACHABLE_PLACES.map((p) => p.kind));

/** The one pattern the database counts a post with: any of the places above (Postgres ARE). */
export const UNREACHABLE_PLACE_PATTERN = UNREACHABLE_PLACES.map((p) => p.source).join('|');

// the address is spelled out, never a placeholder a writer must guess (FB-1440)
export const recordLinkOn = (webBase: string | undefined): string | null => {
  const base = webBase?.trim().replace(/\/+$/, '');
  return base ? `${base}/projects/<slug>/issues/<documentId>` : null;
};

const NO_WEB_ADDRESS =
  'this deployment has no web address set, so there is no link to give: name the record by its title';

/** The way on a refusal of a place names: a link on the web base to the record the file is attached to. */
export const placeWayOn = (webBase: string | undefined): string => {
  const link = recordLinkOn(webBase);
  return `To point at a file, attach it to its issue and ${link ? `link that record on the web base, [what it is](${link})` : `say which record holds it (${NO_WEB_ADDRESS})`}, never a box path, a file:// or a localhost address`;
};

/**
 * `text` with each URL on the deployment's own web base blanked to spaces (ISS-1567): that link is the
 * sanctioned way to point at a record, so the key or uuid in its path is no code shown. Only the own
 * origin: a longer host (`base.evil.example`) or another site is read whole.
 */
export function withoutOwnLinks(text: string, webBase: string | undefined): string {
  const base = webBase?.trim().replace(/\/+$/, '');
  if (!base) return text;
  const own = new RegExp(
    `${base.replace(/[.*+?^$()|{}[\]\\]/g, '\\$&')}(?![A-Za-z0-9-]|\\.[A-Za-z0-9])(?:[/?#]${NOT_A_LINK})?`,
    'gi',
  );
  return text.replace(own, (m) => ' '.repeat(m.length));
}

/**
 * The target of a link to one of Forge's own pages, written as a link with words of its own
 * (`[the release sign-off](https://forge.example/projects/shop/issues/<documentId>)`): the reader
 * sees the words and taps through, and never reads the target (ISS-1343). A bare address shows what
 * it holds, so it is read like any other text.
 */
const FORGE_LINK_TARGET = /(?<=\]\()https?:\/\/[^\s()]+\/projects\/[\w-]+\/[^\s()]*(?=\))/g;

/** `text` with each Forge link target blanked to spaces, so a code only its target holds is no code shown. */
const shownOf = (text: string): string =>
  text.replace(FORGE_LINK_TARGET, (target) => ' '.repeat(target.length));

/**
 * The internal codes a text holds, each with the words that hold it, in the order of the kinds; an
 * issue key is one under `keyPrefixes` (`keyPrefixesOf`). A Forge link's target behind words of its
 * own is not read (`FORGE_LINK_TARGET`), nor is a URL on the deployment's own `webBase`
 * (`withoutOwnLinks`); a box path, a file link and a localhost link are read (`UNREACHABLE_PLACES`).
 */
export function internalCodesIn(
  written: string,
  keyPrefixes: readonly string[],
  webBase?: string,
): { kind: string; quote: string }[] {
  const text = shownOf(withoutOwnLinks(written, webBase));
  const found: { kind: string; quote: string }[] = [];
  const key = issueKeyRe(keyPrefixes);
  const kinds = key ? [{ kind: ISSUE_KEY, re: key }, ...INTERNAL_CODES] : INTERNAL_CODES;
  for (const { kind, re, named } of kinds) {
    for (const m of text.matchAll(re)) {
      if (found.some((f) => f.quote === m[0])) continue;
      found.push({ kind: named ? named(text, m.index, m[0].length) : kind, quote: m[0] });
    }
  }
  for (const { kind, source } of UNREACHABLE_PLACES) {
    for (const m of text.matchAll(new RegExp(source, 'gi'))) {
      const quote = (m[1] as string).replace(/[.,;:!?]+$/, '');
      if (!found.some((f) => f.quote === quote)) found.push({ kind, quote });
    }
  }
  return found;
}

/** The shape a post passes, said the same way by every refusal. */
export const plainWordsShape = (webBase: string | undefined): string => {
  const link = recordLinkOn(webBase);
  return `Say it in plain words, with no issue key, MR or PR number, environment variable name, commit sha, room or thread id, uuid or credential word; an order number or a PO code such as PO001453760102901 may stay. ${link ? `Point at a Forge record with a link on the web base, ${link}` : `A Forge record cannot be linked (${NO_WEB_ADDRESS})`}`;
};

/** The door for a product's own code read as an issue key, said by every refusal of one. */
export const USER_FACING_CODES_DOOR =
  "A prefix your product's people read as their own code is declared in the project document's userFacingCodes";

/** The refusal a screen hands back for each code a text holds, with the shape that passes. */
export function internalCodeRefusals(
  text: string,
  where: string,
  keyPrefixes: readonly string[],
  webBase?: string,
): MessageRefusal[] {
  return internalCodesIn(text, keyPrefixes, webBase).map((c) => ({
    rule: 'SUPPORT_INTERNAL_CODE',
    why: `${where}, and the message holds ${c.kind} "${c.quote}"`,
    quote: c.quote,
    shape: PLACE_KINDS.has(c.kind)
      ? placeWayOn(webBase)
      : c.kind === ISSUE_KEY
        ? `${plainWordsShape(webBase)}. ${USER_FACING_CODES_DOOR}`
        : plainWordsShape(webBase),
    example: 'Is the home page picture the one you approved last week?',
  }));
}
