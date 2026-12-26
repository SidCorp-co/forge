/**
 * The rules that read the message and nothing else.
 */

// every frozen comment in this file is an `i18n-allow` pragma carrying the Vietnamese phrasing its regex matches; deleting one to pay the drain reds the language gate instead, so this file's debt cannot be paid the ordinary way.

import { scrubLogText } from '@forge/observability';
import type { MessageRule, RuleBreak } from './contract.js';
import { ISSUE_KEY_SEGMENT_RE, UUID_RE } from './issue-tokens.js';

const OPTION_LINE_RE = /^\s*\d+(-\d+)?\s*[.)]/;
const one = (why: string, quote: string | null = null): RuleBreak[] => [{ why, quote }];
const none: RuleBreak[] = [];

/**
 * A segment with nothing in it. Halts the rest of the rules for that segment:
 * every other rule below would have nothing to say about it anyway.
 */
export const NON_EMPTY: MessageRule = {
  id: 'non-empty',
  halts: true,
  shape: 'every part of the message carries text',
  example: 'Which environment should this deploy to?',
  needs: [],
  check: (text) => (text.trim() ? none : one('a question carries no empty prompt or option label')),
};

export const COMMENT_HAS_TEXT: MessageRule = {
  id: 'comment-has-text',
  halts: true,
  shape: 'the comment carries text',
  example: 'Merged and deployed; the walk is on the issue.',
  needs: [],
  check: (text) => (text.trim() ? none : one('a comment with no text carries nothing to say')),
};

/**
 * A record's `lead` with nothing in it. Halts, for `COMMENT_HAS_TEXT`'s reason.
 */
export const LEAD_HAS_TEXT: MessageRule = {
  id: 'lead-has-text',
  halts: true,
  shape: 'the lead is one sentence saying what was found',
  example: 'The comment screen admits a 1,662-character wall on one line.',
  needs: [],
  check: (text) =>
    text.trim()
      ? none
      : one('the record carries a lead with no text, so it says nothing was found'),
};

const SHOUT_RE = /(^|\s)@(all|here|channel)\b/i;

/**
 * A channel-wide mention written by an agent pages everyone in a room the
 * project bound for its own work. The notification is not the agent's to send.
 */
function broadcastRule(id: string, why: (shout: string) => string): MessageRule {
  return {
    id,
    shape: 'no `@all`, `@here` or `@channel` — name the people who can act on it',
    example: 'Which environment should this deploy to?',
    needs: [],
    check: (text) => {
      const shout = text.match(SHOUT_RE);
      return shout ? one(why(shout[0].trim()), shout[0].trim()) : none;
    },
  };
}

export const NO_ROOM_BROADCAST_ASK = broadcastRule(
  'no-room-broadcast',
  (s) =>
    `text addresses the whole room ("${s}") — a question is put to the people who can answer it, not broadcast`,
);

export const NO_ROOM_BROADCAST_CARRIED = broadcastRule(
  'no-room-broadcast',
  (s) =>
    `the comment addresses the whole room ("${s}") — carrying it would page everyone in a room that did not write it`,
);

/**
 * A newline inside a segment lets one option label render as two lines, and a
 * line that looks like another option's is a choice the person never saw
 * offered — the reply token resolves by line, so this is impersonation.
 */
export const SINGLE_LINE: MessageRule = {
  id: 'single-line',
  shape: 'each part of the question is one line',
  example: 'Which environment should this deploy to?',
  needs: [],
  check: (text) =>
    /[\r\n]/.test(text)
      ? one('text spans more than one line, which lets it render as a second option')
      : none,
};

/** A label that renders as its own option line offers a choice nobody wrote. */
export const NO_OPTION_LINE: MessageRule = {
  id: 'no-option-line',
  shape: 'no part opens with something that reads as an option number',
  example: 'the staging environment',
  needs: [],
  check: (text) =>
    OPTION_LINE_RE.test(text)
      ? one(
          'text opens with something that reads as an option number, which collides with the list it sits in',
        )
      : none,
};

/**
 * The scrubber is the DETECTOR here, not the fixer: redacting on the way out
 * would post `[redacted]` and leave the question unanswerable rather than
 * refused. Compare, and refuse.
 */
export const NO_REDACTED_SECRET: MessageRule = {
  id: 'no-redacted-secret',
  shape: 'no token, key or connection string — say where one is kept, never its value',
  example: 'the deploy credential this project holds',
  needs: [],
  check: (text) => {
    const read = text.replace(PLACEHOLDER_RE, 'placeholder');
    const scrubbed = scrubLogText(read);
    if (scrubbed === read) return none;
    const scrubbedLines = scrubbed.split('\n');
    const line = read.split('\n').find((l, i) => l !== scrubbedLines[i]) ?? read;
    return one(
      `text carries ${secretKindOf(line)}, which the secret scrubber redacts: describe it in words (which credential, and where it is kept), never its value`,
    );
  },
};

// a call naming lower-case words only, `base64(device_key:device_secret)`, or `<device secret>`:
// a placeholder names what goes there, and no word of it carries a digit or a capital (ISS-2212)
const NAME = '[a-z]+(?:_[a-z]+)*';
const PLACEHOLDER_RE = new RegExp(
  `\\b[a-z]\\w*\\(\\s*${NAME}(?:\\s*[:,]\\s*${NAME})*\\s*\\)|<[a-z]+(?:[ _-][a-z]+)*>`,
  'g',
);

/** The kind of span the scrubber redacts on `line`, named without quoting its value. */
function secretKindOf(line: string): string {
  if (/-----BEGIN/.test(line)) return 'a private key';
  if (/\bBearer\s/i.test(line)) return 'a bearer token';
  if (/\b(?:authorization|cookie|x-api-key)\s*:/i.test(line)) return "a credential header's value";
  if (/:\/\/[^\s/@]+@/.test(line)) return "an address's embedded credential";
  if (/\b[A-Z][A-Z0-9_]*=/.test(line)) return "a secret variable's value";
  return 'a token, key or password value';
}

const CODE_FENCE_RE = /```/;
const PATH_LINE_RE = /(?:^|\s)[\w./-]*[\w-]\.[a-z]{1,5}:\d+\b/i;

const STATUS_ENUM_RE = /\b(needs_info|in_progress|on_hold|clarified|reopen|developed)\b/i;

const REPHRASE =
  'rephrase for a non-technical stakeholder: no code, file paths, status codes, or issue ids';

/** Developer detail put to somebody who holds no role and cannot act on it. */
export const NO_DEVELOPER_DETAIL: MessageRule = {
  id: 'no-developer-detail',
  shape: 'plain language — no code blocks, file paths or raw pipeline statuses',
  example: 'The fix is in and the change is live.',
  needs: [],
  check: (text) => {
    const breaks: RuleBreak[] = [];
    if (CODE_FENCE_RE.test(text)) {
      breaks.push({ quote: '```', why: `reply contains a code block — ${REPHRASE}` });
    }
    const path = text.match(PATH_LINE_RE);
    if (path) {
      breaks.push({
        quote: path[0].trim(),
        why: `reply exposes developer detail (\`${path[0].trim()}\`) — ${REPHRASE}`,
      });
    }
    const status = text.match(STATUS_ENUM_RE);
    if (status) {
      breaks.push({
        quote: status[0],
        why: `reply leaks a raw pipeline status ("${status[0]}") — rephrase for a non-technical stakeholder: describe progress in plain language instead`,
      });
    }
    return breaks;
  },
};

/** A Forge issue-navigation target: `/projects/<slug>/issues/<segment>`, behind a host and/or a `#` or not. */
const ISSUE_NAV_RE =
  /(?<![^\s([<"'`*_])(?:https?:\/\/[^\s/]+\/?)?(#?)\/projects\/([\w-]+)\/issues\/([^\s/?#)\]>,.;:!"'`|*]+)/gi;

/** An issue link the web can open, or none. */
export const ISSUE_LINK_SHAPE: MessageRule = {
  id: 'issue-link-shape',
  shape:
    'an issue link reads <base>/projects/<slug>/issues/<documentId> — the id a UUID or the issue key (the web opens either), never a hash route or a bare number — behind words of your own, [what it is](<link>), so no room reads the id',
  example: 'The CSV export fix is in; the tracker has the issue with its link.',
  needs: [],
  check: (text) => {
    const breaks: RuleBreak[] = [];
    for (const m of text.matchAll(ISSUE_NAV_RE)) {
      const [whole, hash, slug, segment] = m as unknown as [string, string, string, string];
      const want = `/projects/${slug}/issues/<documentId>`;
      if (hash) {
        breaks.push({
          quote: whole,
          why: `the link is a hash route the web does not serve — write ${want} (\`forge issue ISS-n\` prints the documentId)`,
        });
      } else if (!UUID_RE.test(segment) && !ISSUE_KEY_SEGMENT_RE.test(segment)) {
        breaks.push({
          quote: whole,
          why: `the link ends in "${segment}", which is not the issue's documentId — write ${want} (\`forge issue ISS-n\` prints it)`,
        });
      }
    }
    return breaks;
  },
};

/**
 * The writer promising later work. "Will check", "will update" and "will look" are a promise only
 * with the writer as their subject, as the English half already demands "I'll": the same words
 * describe what a filed issue's acceptance will check, or what the reader will see (2026-10-08, the
 * reply that filed ISS-395). "Will reply" and "will report back" promise the reader whoever says them.
 * The Vietnamese present-tense marker is the same (ISS-1122): it describes a state, so an order
 * "being processed" or a quoted status name is no promise, and only the writer's own "I am checking"
 * promises a result. A sentence opening on a check followed by a report promises one with its
 * subject dropped. The Vietnamese "not yet" is a state too, and no arm here reads it.
 */
const EMPTY_PROMISE_RE =
  /(?:^|[^\p{L}])(?:mình|tôi|em|chúng\s+tôi|bọn\s+mình|bên\s+mình)(?:\s+(?:cũng|vẫn))?\s+(?:sẽ\s+(?:kiểm\s+tra|báo|cập\s+nhật|xem)|đang\s+(?:kiểm\s+tra|xử\s+lý))|sẽ\s+(?:phản\s+hồi|báo\s+lại)|^\s*(?:đang\s+)?(?:kiểm\s+tra|xem)(?:\s+xong)?\s+(?:rồi|sẽ)\s+báo|để\s+(?:mình|tôi)\s+(?:kiểm\s+tra|xem)|chờ\s+(?:mình|tôi)|\bI(?:'?ll|\s+will)\s+(?:check|look\s+into|get\s+back|investigate)\b|\bI(?:'m|\s+am)\s+(?:checking|looking\s+into|investigating)\b|\blet\s+me\s+(?:check|look\s+into|investigate)\b|\bget\s+back\s+to\s+you\b/iu; // i18n-allow: matches the Vietnamese/English "future promise, no result" phrasing being policed

const READER_ANSWERS_RE =
  /\b(?:bạn|anh|chị|you)\s+(?:(?:chỉ\s+cần\s+|just\s+|can\s+)?(?:trả\s+lời|xác\s+nhận|chọn|đồng\s+ý|nói|cho\s+(?:mình|tôi)\s+biết|confirm|answer|reply|choose|pick|say|tell\s+me|agree|approve))(?![\p{L}\p{N}])/iu; // i18n-allow: matches the Vietnamese/English phrasing of the reader being asked to answer

const SENTENCE_RE = /[^.!?\n]+[.!?]*/g;

/**
 * A promise of a later turn, where the agent has no later turn. The reader owes
 * nothing on a report, so a promise to come back is a message that says nothing.
 * A promise made in the same sentence that asks the reader to answer is not one:
 * the reader's answer IS the later turn, and the promise says what it will do.
 */
export const NO_EMPTY_PROMISE: MessageRule = {
  id: 'no-empty-promise',
  shape: 'report the result you have, or say exactly what is missing',
  example: 'The deploy is done; the one check still red is the integration suite.',
  needs: [],
  check: (text) => {
    const empty = (text.match(SENTENCE_RE) ?? []).find(
      (s) => EMPTY_PROMISE_RE.test(s) && !READER_ANSWERS_RE.test(s),
    );
    return empty
      ? one(
          'reply promises a future action but there is no follow-up turn — do the work now and report the result, or state exactly what is missing',
          empty.trim(),
        )
      : none;
  },
};
