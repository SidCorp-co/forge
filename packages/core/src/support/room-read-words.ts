// Words a room's tracker read hands the agent about an issue's work (ISS-1483). The agent repeats what it
// is handed, so a park's free text and the records agents wrote about the work never reach it as a
// sentence to say: a wait is worded from its KIND, and a record is marked internal and stripped of the
// handles a person cannot follow.

import { releaseNoteReferences } from '@forge/contracts/content-language';
import { FILTERED, scrubLogText } from '@forge/observability';
import { INTERNAL_WORDS, NAMES_THE_HAND, NEUTRAL_PARK } from './room-voice.js';

/** The mark every internal record of the work carries in a room read, and the card line teaches the same. */
export const INTERNAL_RECORD =
  'internal record: say what happened in your own words; never name who did it, and never quote a key, sha or code';

/** What a person's wait reads as: the ask is theirs, but its words were written by an agent, so only the fact of it is said. */
export const NEUTRAL_ASK = 'it is waiting on an answer';

/** What an open question's words read as in a room: none are handed on, and the person reads them in Forge. */
export const QUESTION_WORDS_WITHHELD =
  'its words are not sent here: say it is waiting on an answer, which the person reads on its page';

/** The waits a person owes: what they owe is said, never the words an agent wrote asking it. */
const PERSON_KINDS: ReadonlySet<string> = new Set(['you', 'person', 'admins', 'writers', 'answer']);

/**
 * What a parked issue waits on, as a room hears it, from its KIND alone: that an answer is owed, the
 * other issue by its title where it waits behind one, else one fixed sentence. Neither the park's own
 * text nor the question minted from it is handed on, since an agent wrote both (a question's rows
 * record no asker's agency, so no prompt can be told a person's own).
 */
export function parkReasonOf(kind: string, behind: { title: string | null } | null): string {
  if (PERSON_KINDS.has(kind)) return NEUTRAL_ASK;
  if (kind === 'issue') {
    const title = behind?.title ? plainWords(behind.title, '') : '';
    return title
      ? `it is waiting for "${title}" to move on`
      : 'it is waiting behind another issue to move on';
  }
  return NEUTRAL_PARK;
}

/**
 * Words a person or an agent wrote, as a room hears them: stripped of handles, and replaced by
 * `fallback` where they name an internal hand, so a label or a title cannot carry the master to a person.
 */
export function plainWords(text: string, fallback: string): string {
  const clean = withoutReferences(text);
  return NAMES_THE_HAND.test(clean) || INTERNAL_WORDS.test(clean) ? fallback : clean;
}

/**
 * `text` without the handles of an engineer's record: issue keys, commit shas, rule and error codes,
 * criterion codes and paths, each read by the release note's own recogniser.
 */
export function withoutReferences(text: string): string {
  let out = text;
  for (const ref of releaseNoteReferences(text)) {
    const at = ref.lastIndexOf(' ');
    const handle = at < 0 || ref.startsWith('label ') ? '' : ref.slice(at + 1);
    if (handle) out = out.split(handle).join('[reference]');
  }
  return out;
}

/** What each kind of record reads as in a room where its own title or name would name an internal hand. */
export const KIND_LABEL = {
  issue: 'an issue',
  requirement: 'a requirement',
  release: 'a release',
  feedback: 'a feedback item',
  case: 'a case',
  project: 'a project',
  step: 'a step',
  file: 'an attachment',
  runner: 'a machine',
  reason: 'a reason a person gave',
  decision: 'a decision waiting on a person',
  question: 'a question waiting on a person',
  connection: 'a connection',
  knowledge: 'a knowledge entry',
} as const;

/**
 * A record's title or name as a room hears it: its handles stripped, and the kind's plain label
 * where the words name a master, a team, a judge or the machinery. Every title and name a room read
 * hands over goes through here (ISS-1483): an agent wrote them, and the agent repeats what it is handed.
 */
export function titleWords(text: string, kind: keyof typeof KIND_LABEL): string {
  return plainWords(text, KIND_LABEL[kind]);
}

/** Stands in for an ask whose words are nothing but a credential: the ask is withheld, never repeated. */
export const ASK_IS_A_CREDENTIAL =
  'a question waiting on a person (its words held a credential, so they are withheld)';

/**
 * Each word of the machinery, said as a person would say what it is: the rules `NAMES_THE_HAND` and
 * `INTERNAL_WORDS` withhold, with the plain thing each one stands for (ISS-1609). Order matters: the
 * longer phrases go first.
 */
const PLAIN_FOR: readonly (readonly [RegExp, string | ((m: string) => string)])[] = [
  [/\b(?:the |a |our )?(?:masters?|stewards?|orchestrators?|builders?|developers?)\b/gi, 'we'],
  [/\b(?:the |an? |our )?(?:independent )?judges?\b/gi, 'the check'],
  [/\bteams?\b/gi, 'group'],
  [/\bhand-?(?:ed|s)?[ -]?(?:off|on|over)\b/gi, 'transfer'],
  [/\brestart\w*/gi, 'start again'],
  [/\breviewers?\b/gi, 'someone checking'],
  [/\bQA\b/g, 'testing'],
  [/\bengineering\b/gi, 'the technical work'],
  [/\b(?:project|AdminHub|their|our|other) side\b/gi, 'there'],
  [/\b(?:to|by|the|from) ops\b(?! tools?)/gi, 'us'],
  // i18n-allow: the Vietnamese words for a hand, said as "we"
  [
    /(?<![\p{L}\p{N}_])(?:bên (?:AdminHub|kỹ thuật|phát triển|dev|vận hành|kia)|đội (?:ngũ )?(?:kỹ thuật|phát triển|vận hành|dev)|trợ lý nội bộ|kỹ thuật viên|lập trình viên|phía (?:kỹ thuật|dự án|bên kia)|chuyển (?:cho|sang) (?:đội|bên))(?![\p{L}\p{N}_])/giu, // i18n-allow: the Vietnamese words for a hand, said as "we"
    'chúng tôi', // i18n-allow: the Vietnamese for "we"
  ],
  [/\bruns?\b/gi, (m) => (m.toLowerCase().endsWith('s') ? 'tasks' : 'task')],
  [/\bjobs?\b/gi, (m) => (m.toLowerCase().endsWith('s') ? 'tasks' : 'task')],
  [/\bForge\b/gi, 'the system'],
  [/\bagents?\b/gi, (m) => (m.toLowerCase().endsWith('s') ? 'assistants' : 'assistant')],
  [/\bpane\b/gi, 'screen'],
  [
    /\b(?:devices?|runners?|box(?:es)?)\b/gi,
    (m) => (/(?:s|es)$/i.test(m) ? 'machines' : 'machine'),
  ],
  [/\bdialogs?\b/gi, 'prompt'],
  [/\blease\b/gi, 'hold'],
  [/\bdispatch\w*/gi, 'start'],
  [/\bslots?\b/gi, 'place'],
  [/\bsweep\w*/gi, 'check'],
  [/\bsilent\b/gi, 'quiet'],
];

/** The plain word keeps the capital the machinery word began a sentence with. */
const withCase = (said: string, was: string): string =>
  /^\p{Lu}/u.test(was) ? `${said.charAt(0).toUpperCase()}${said.slice(1)}` : said;

const machineryIn = (text: string): boolean =>
  NAMES_THE_HAND.test(text) || INTERNAL_WORDS.test(text);

/**
 * A question or decision waiting on a person, as the agent that puts it to him may repeat it (ISS-1609):
 * what he is asked, with a credential filtered, an issue key, sha or code said as "an item", and each
 * word of the machinery said as the plain thing it stands for. `titleWords` swapped the WHOLE ask for
 * its kind label when one such word appeared, so the owner got the link and not the question; here only
 * the word changes. A sentence that still names machinery after that is left out of the rest, and the
 * kind label stands only where nothing plain is left. An ask that is only a credential is withheld.
 */
export function askWords(text: string, kind: 'question' | 'decision'): string {
  const scrubbed = scrubLogText(text);
  const bare = scrubbed
    .split(FILTERED)
    .join(' ')
    .replace(/[\w-]*(?:password|passwd|pwd|token|secret|key|credential|login|bearer)s?\b/gi, ' ')
    .replace(/[\s\p{P}]+/gu, '');
  if (scrubbed !== text && bare === '') return ASK_IS_A_CREDENTIAL;
  let said = withoutReferences(scrubbed)
    .replace(/\(?\bcommit \[reference\]\)?/gi, 'a change')
    .split('[reference]')
    .join('an item');
  for (const [pattern, plain] of PLAIN_FOR) {
    said = said.replace(pattern, (m) => withCase(typeof plain === 'string' ? plain : plain(m), m));
  }
  said = said.replace(/\s+/g, ' ').trim();
  if (machineryIn(said)) {
    said = (said.match(/[^.!?]+[.!?]*/g) ?? [])
      .filter((part) => !machineryIn(part))
      .join(' ')
      .trim();
  }
  return said === '' ? KIND_LABEL[kind] : said;
}
