// A room thread as a redacted replay fixture (ISS-1524; orchestrator ruling 2026-12-02: fixtures are
// exported by core from real threads, never written by hand). A room's stored messages may hold a
// credential or a person's details, so the export reads them only here, inside core, and what it
// writes holds neither: every text goes through the shared secret and personal-data scrubber
// (`@forge/observability:scrubPersonalData`), members and message ids become aliases, times become
// offsets, and a picture is a reference by alias, never its bytes. The fixture states how each field
// was masked, and an export where a secret shape survives the scrub is refused by name, never written.
// The replay check (`thread-replay.ts`) reads these; nothing here blocks or rewrites a reply.

import { containsSecret, scrubPersonalData } from '@forge/observability';
import { imagesOfInput } from './images.js';

/** The fixture's shape version: the replay check refuses a file that names another. */
export const THREAD_FIXTURE_SCHEMA = 'forge.room-thread-fixture/1';

/** How each field of a fixture was masked, stated in every fixture so a reader needs no other record. */
export const THREAD_FIXTURE_MASKING = {
  text: 'every message, handed-in fact and reply text goes through scrubPersonalData (@forge/observability): secret shapes, email addresses, phone/id/card numbers and names are replaced by placeholders ([Filtered], [email], [number], [name]); then every run of two or more capitalised words, and every capitalised word inside a sentence, that is not a known product term or one of the own terms of the project (its support.term list: glossary titles and aliases) is replaced by [name] (a name with no label or listed surname leaks nowhere; it also masks a capitalised product or place name and a heading that is no term of the project, and leaves unmasked only a single name that opens a sentence)',
  members:
    'a member account id and display name are replaced by member-N, numbered by first message in the thread',
  ids: 'chat message ids, thread and turn ids are replaced by aliases (m1.., turn-1..); the room, its rid and every project id are dropped',
  times:
    'absolute times are dropped; each item carries seconds since the thread opened (offsetSeconds)',
  images:
    'a picture is its alias, type and a scrubbed file name; the upload reference and the bytes are dropped',
  looks: 'a look at a screen is a count per reply (looks): the box it looked at is dropped',
} as const;

export interface FixtureImage {
  alias: string;
  mime: string;
  name: string;
}

export interface FixtureMessage {
  id: string;
  offsetSeconds: number;
  from: string;
  text: string;
  images: FixtureImage[];
}

export interface FixtureHandedIn {
  offsetSeconds: number;
  text: string;
}

export interface FixtureReply {
  id: string;
  offsetSeconds: number;
  /** The message it answered, by alias, where the row names one. */
  to: string | null;
  turn: string | null;
  text: string;
  /** The looks at a screen its turn took. */
  looks: number;
  pictures?: number;
}

export interface ThreadFixture {
  schema: typeof THREAD_FIXTURE_SCHEMA;
  /** True for a fixture made over planted data in a test; real ones come from the export alone. */
  synthetic: boolean;
  /** What the fixture is, in the exporter's words (masked like any text). */
  label: string;
  roomKind: string;
  masking: typeof THREAD_FIXTURE_MASKING & { redactions: Record<string, number> };
  messages: FixtureMessage[];
  handedIn: FixtureHandedIn[];
  replies: FixtureReply[];
}

/** One stored action of the thread, as the export needs it. */
export interface ThreadRow {
  kind: string;
  actorKind: string;
  actorKey: string | null;
  tool: string | null;
  input: unknown;
  externalId: string | null;
  turnId: string | null;
  createdAt: Date;
}

// terms that are no person: the product's own names, browsers and weekdays/months a message may carry
const KNOWN_TERMS: ReadonlySet<string> = new Set([
  'Forge',
  'Claude',
  'Code',
  'Chrome',
  'Firefox',
  'Safari',
  'Edge',
  'Google',
  'GitHub',
  'GitLab',
  'Slack',
  'Zalo',
  'Facebook',
  'Shopify',
  'WordPress',
  'Cloudflare',
  'Coolify',
  'Docker',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
  'January',
  'February',
  'March',
  'April',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]);

const CAP_WORD = "(?<![\\p{L}\\p{M}\\d_'’-])\\p{Lu}[\\p{Ll}\\p{M}]+(?![\\p{L}\\p{M}\\d_:=])";
const CAP_RUN = new RegExp(`${CAP_WORD}(?:[^\\S\\n]+${CAP_WORD})*`, 'gu');
const OPENS_SENTENCE = /(?:^|[.!?…:\n])[\s"'“”‘’([«*•-]*(?:\d+[.)]\s*)?$/u;

/** The capitalised words of the project's own terms (its glossary titles and aliases): names of the product, never of a person. */
export function termWordsOf(terms: readonly string[]): ReadonlySet<string> {
  const words = new Set<string>();
  for (const term of terms)
    for (const m of term.matchAll(new RegExp(CAP_WORD, 'gu'))) words.add(m[0]);
  return words;
}

/**
 * Masks what scrubPersonalData cannot know: a person's name with no label and no listed surname
 * (a Vietnamese or English one alike). Every run of two or more capitalised words is a name, and so
 * is a single capitalised word inside a sentence; a known product term, the project's own terms
 * (`keep`, from its `support.term` list), an acronym and a camel-case word are not. Inside a run the
 * known words stay and each stretch of unknown ones becomes one `[name]`, so a product name beside a
 * person's keeps the product. The trade, chosen: it over-masks a capitalised product, place or heading
 * the project has no term for; it leaves only a single name opening a sentence, which no rule tells
 * from the sentence's first word.
 */
export function maskNames(
  text: string,
  onName: () => void,
  keep: ReadonlySet<string> = new Set(),
): string {
  const known = (w: string) => KNOWN_TERMS.has(w) || keep.has(w);
  return text.replace(CAP_RUN, (run: string, at: number) => {
    const words = run.split(/[^\S\n]+/u);
    if (words.every(known)) return run;
    // an earlier placeholder, `[Filtered]`, is already masked
    if (text[at - 1] === '[' && text[at + run.length] === ']') return run;
    if (words.length === 1 && OPENS_SENTENCE.test(text.slice(0, at))) return run;
    // the run's words and the spaces between them, each stretch of unknown words one name
    const parts = run.split(/([^\S\n]+)/u);
    let out = '';
    let pending = false;
    let gap = '';
    for (const part of parts) {
      if (/^[^\S\n]+$/u.test(part)) {
        gap = part;
        continue;
      }
      if (known(part)) {
        if (pending) {
          out += '[name]';
          onName();
          pending = false;
        }
        out += (out ? gap : '') + part;
      } else if (pending) {
        // the same stretch of unknown words: one name
      } else {
        pending = true;
        out += out ? gap : '';
      }
    }
    if (pending) {
      out += '[name]';
      onName();
    }
    return out;
  });
}

const textOf = (input: unknown, key: string): string => {
  const v = (input as Record<string, unknown> | null)?.[key];
  return typeof v === 'string' ? v : '';
};

const countOf = (input: unknown, key: string): number => {
  const v = (input as Record<string, unknown> | null)?.[key];
  return Array.isArray(v) ? v.length : 0;
};

/**
 * The fixture of a thread's rows: messages members wrote in order, what core handed in as notes, and
 * the replies the agent posted, each masked. Pure: the rows are read elsewhere.
 */
export function threadFixtureOf(input: {
  rows: readonly ThreadRow[];
  roomKind: string;
  label: string;
  synthetic: boolean;
  /** The project's own terms (its `support.term` glossary titles and aliases), kept unmasked. */
  terms?: readonly string[];
}): ThreadFixture {
  const keep = termWordsOf(input.terms ?? []);
  const rows = [...input.rows].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const start = rows[0]?.createdAt.getTime() ?? 0;
  const offset = (r: ThreadRow) => Math.round((r.createdAt.getTime() - start) / 1000);
  const redactions: Record<string, number> = { email: 0, number: 0, name: 0, secret: 0 };
  const mask = (text: string, where: string): string => {
    const out = scrubPersonalData(text);
    for (const k of Object.keys(redactions)) {
      redactions[k] =
        (redactions[k] ?? 0) + (out.redactions[k as keyof typeof out.redactions] ?? 0);
    }
    out.text = maskNames(
      out.text,
      () => {
        redactions.name = (redactions.name ?? 0) + 1;
      },
      keep,
    );
    if (containsSecret(out.text)) {
      throw new Error(
        `the thread fixture's ${where} still holds a secret shape after the scrub; nothing was written. Add its shape to @forge/observability's secret patterns, then export again.`,
      );
    }
    return out.text;
  };

  const members = new Map<string, string>();
  const memberOf = (key: string) => {
    let alias = members.get(key);
    if (!alias) {
      alias = `member-${members.size + 1}`;
      members.set(key, alias);
    }
    return alias;
  };
  const messageIds = new Map<string, string>();
  const turns = new Map<string, string>();
  const looksByTurn = new Map<string, number>();
  for (const r of rows) {
    if (r.kind === 'operation' && r.tool === 'look' && r.turnId) {
      looksByTurn.set(r.turnId, (looksByTurn.get(r.turnId) ?? 0) + 1);
    }
  }
  let images = 0;
  const messages: FixtureMessage[] = [];
  const handedIn: FixtureHandedIn[] = [];
  const replies: FixtureReply[] = [];
  for (const r of rows) {
    if (r.kind === 'message_in' && r.actorKind === 'member') {
      const id = `m${messageIds.size + 1}`;
      if (r.externalId) messageIds.set(r.externalId, id);
      messages.push({
        id,
        offsetSeconds: offset(r),
        from: memberOf(r.actorKey ?? 'unknown'),
        text: mask(textOf(r.input, 'text'), `${id} text`),
        images: imagesOfInput(r.input).map((i) => {
          images += 1;
          return {
            alias: `image-${images}`,
            mime: i.mime,
            name: mask(i.name, `image-${images} name`),
          };
        }),
      });
    } else if (r.kind === 'message_in' && r.actorKind === 'core') {
      const note = textOf(r.input, 'note');
      if (note) {
        handedIn.push({
          offsetSeconds: offset(r),
          text: mask(note, `handed-in fact ${handedIn.length + 1}`),
        });
      }
    } else if (r.kind === 'reply') {
      const id = `r${replies.length + 1}`;
      const request = (r.input as { request?: { message?: unknown } } | null)?.request?.message;
      const replyTo = typeof request === 'string' ? request : null;
      let turn: string | null = null;
      if (r.turnId) {
        turn = turns.get(r.turnId) ?? `turn-${turns.size + 1}`;
        turns.set(r.turnId, turn);
      }
      replies.push({
        id,
        offsetSeconds: offset(r),
        to: replyTo ? (messageIds.get(replyTo) ?? null) : null,
        turn,
        text: mask(textOf(r.input, 'text'), `${id} text`),
        looks: r.turnId ? (looksByTurn.get(r.turnId) ?? 0) : 0,
        pictures: countOf(r.input, 'shots') + countOf(r.input, 'attachments'),
      });
    }
  }
  return {
    schema: THREAD_FIXTURE_SCHEMA,
    synthetic: input.synthetic,
    label: mask(input.label, 'label'),
    roomKind: input.roomKind,
    masking: { ...THREAD_FIXTURE_MASKING, redactions },
    messages,
    handedIn,
    replies,
  };
}
