// What stands where a credential goes and is none (ISS-2015): a placeholder (`<TOKEN>`, `${TOKEN}`,
// `{{token}}`, `xxx`, `***`, `REDACTED`), a secret said by its name or reference (`secret:<name>`,
// `secret://<scope>/<name>`), a word of prose, and a value shorter than a real credential. The room's
// screen (`secret-screen.ts`) hides the first two behind a plain word before it reads the message, so
// a credential header is read past a placeholder to a real value on the same line, and puts the last
// two back after. The shared scrubber (`@forge/observability`) keeps redacting all of them: over a
// log a redacted placeholder costs nothing, where a room keeps each one in a vault and tells a person
// they sent a credential.

import { FILTERED } from '@forge/observability';

/**
 * Whether the inside of a placeholder's brackets names a value rather than being one: words of any
 * script, with short numbers. Digits run into a word (past one closing digit), four digits together,
 * a word past 24 letters, or a word that changes case more than twice, is a value in brackets.
 */
function namesAValue(inner: string): boolean {
  if (!/^[\p{L}\p{M}\d\s_.…/|-]+$/u.test(inner)) return false;
  return (inner.match(/[\p{L}\p{M}\d]+/gu) ?? []).every(
    (word) =>
      /^(?:\d{1,3}|[\p{L}\p{M}]{1,24}\d?)$/u.test(word) &&
      (word.match(/\p{Ll}\p{Lu}/gu) ?? []).length <= 2,
  );
}

/**
 * Whether what follows `secret:` with no space is a secret's name: words joined by `-`, `_`, `.` or
 * `/`, a short number or a word with two closing digits among them, and at the end the six-character
 * mark a kept secret's name closes with. An opaque run (`secret:Zq8vN3pL…`) is a value.
 */
function isSecretName(name: string): boolean {
  const words = name.split(/[-_./]+/);
  const mark = words.length > 2 && /^[0-9a-f]{6}$/.test(words.at(-1) ?? '') ? 1 : 0;
  return words
    .slice(0, words.length - mark)
    .every((w) => /^(?:\d{1,3}|(?:[a-z]+|[A-Z]+|[A-Z][a-z]+)\d{0,2})$/.test(w) && w.length <= 24);
}

/**
 * What a token reads as: a run of twelve or more holding letters and digits both, or twenty letters
 * together, and no address.
 */
const holdsOpaqueRun = (text: string) =>
  text
    .split(/\s+/)
    .some(
      (w) =>
        !/^https?:/i.test(w) &&
        (/[A-Za-z]{20}/.test(w) || (w.length >= 12 && /\d/.test(w) && /[A-Za-z]/.test(w))),
    );

const NOT_IN_WORD = '(?<![\\p{L}\\p{N}_])';
const NO_WORD_AFTER = '(?![\\p{L}\\p{N}_])';
/** No letter, digit or mark going on after it, so `***$ecret…` is one value; another placeholder may. */
const ENDS_HERE = '(?![\\p{L}\\p{N}_#%^+=~]|\\$(?![{(])|!(?!\\s|$))';

/** A placeholder, with the quotes around it: its brackets' inside is group 1, 2, 3, 4 or 5. */
const PLACEHOLDER = new RegExp(
  `${NOT_IN_WORD}['\`]*(?:${[
    '<([^<>\\n]{1,80})>',
    '\\$?\\{\\{([^{}\\n]{1,80})\\}\\}',
    '\\$?\\{([A-Za-z_][^{}\\n]{0,79})\\}',
    '\\$\\(([^()\\n]{1,80})\\)',
    '\\[Secret kept: ([a-z0-9-]+)\\]',
    '\\$[A-Z]+(?:_[A-Z]+)*',
    '(?:[A-Za-z]{2,10}[-_]){0,2}(?:[xX]{3,}|[*•]{3,})(?![*•-])',
    '\\[?(?:REDACTED|FILTERED|MASKED|HIDDEN)\\]?',
    '\\.{3,}|…',
  ].join('|')})${ENDS_HERE}(?:['\`]+${NO_WORD_AFTER})?`,
  'giu',
);

/**
 * A secret's reference, or its name straight after `secret:`. One with a colon after it is a label of
 * its own (`secret:password: …`), so what it labels is still read.
 */
const SECRET_REFERENCE = new RegExp(
  `${NOT_IN_WORD}secret:(//)?([A-Za-z0-9][A-Za-z0-9_./-]*[A-Za-z0-9])(?=$|[\\s\`'",;)\\]}>*?.…])`,
  'gu',
);

/** A stored secret's reference by its grammar (`@forge/contracts/project-config:parseSecretRef`). */
const SCOPED_NAME = /^[a-z][a-z0-9-]{0,62}\/[a-z][a-z0-9-]{0,62}$/;

const TOKEN_HEADER =
  '(?:authorization|x-device-token|x-api-key|x-csrf-token|x-auth-token|private-token|x-gitlab-token)';
const SCHEME = '(?:bearer|basic|token|digest)';

/** The shortest value a token, a key or a secret is read as; a password may be a four-digit PIN. */
const TOKEN_MIN = 8;
const PASSWORD_MIN = 4;

/** A credential header's value too short to be a credential, closed by a quote, a comma or the line. */
const SHORT_HEADER_VALUE = new RegExp(
  `(\\b${TOKEN_HEADER}\\s*[:=]\\s*(?:${SCHEME}\\s+)?)((?!${SCHEME}\\b)[^\\s'"\`,;]{1,${TOKEN_MIN - 1}}(?:['\`]|(?=[",;]|\\s*$)))`,
  'gimu',
);

/** Text before a place, up to a credential header still open there: no quote closed it. */
const IN_HEADER = new RegExp(`\\b${TOKEN_HEADER}\\s*[:=][^'"\`\\n]*$`, 'i');

/** A label a token, a key or a secret is written under, standing right before its value. */
const TOKEN_LABEL =
  /(?:token|jwt|bearer|secret|key|cookie|authorization|csrf-token)[*`\\"'\s]*[:=]?[*`\\"'\s]*$/i;

/** Any script's letters alone: a word, never an opaque run. */
const WORD = /^[\p{L}\p{M}]{1,23}(?:-[\p{L}\p{M}]+)*$/u;

export interface Hidden {
  /** The text with each non-credential hidden behind a plain word the scrubber reads as prose. */
  text: string;
  /** `s` with every hidden run back as it was written. */
  restore(s: string): string;
  /** Whether a run the screen filtered is no credential, `before` being the kept text before it. */
  isNone(value: string, before: string): boolean;
}

/** `text` with every placeholder, secret name and too-short header value hidden from the scrubber. */
export function hideNonCredentials(text: string): Hidden {
  let mark = 'zqhidden';
  while (text.includes(mark)) mark += 'q';
  const held: string[] = [];
  // letters alone, so the scrubber reads the stand-in as a word whatever number it carries
  const hide = (run: string): string => {
    held.push(run);
    return `${mark}${[...String(held.length - 1)].map((d) => 'abcdefghij'[Number(d)]).join('')}z`;
  };
  const stands = `${mark}([a-j]+)z`;
  const standIn = new RegExp(stands, 'g');

  /** Whether the header `run` stands in goes on, unquoted, to what reads as a token after it. */
  const tokenFollows = (run: string, at: number, whole: string): boolean => {
    if (/['`]$/.test(run) || !IN_HEADER.test(whole.slice(0, at))) return false;
    const rest = /^[^'"`\n]*/.exec(whole.slice(at + run.length))?.[0] ?? '';
    return holdsOpaqueRun(rest);
  };

  const headerOver = new RegExp(
    `\\b(?:${TOKEN_HEADER}\\s*[:=]\\s*(?:${SCHEME}\\s+)?${stands}|cookie\\s*[:=]\\s*${stands}(?=["\\s]*$))`,
    'gim',
  );

  const hidden = text
    .replace(SECRET_REFERENCE, (run, ref: string | undefined, name: string) =>
      isSecretName(name) || (ref && SCOPED_NAME.test(name)) ? hide(run) : run,
    )
    .replace(PLACEHOLDER, (run, ...rest: unknown[]) => {
      const groups = rest.slice(0, 5) as (string | undefined)[];
      const inner = groups.slice(0, 4).find((g) => g !== undefined);
      const at = rest[5] as number;
      const whole = rest[6] as string;
      // the scrubber's own mark is its to read, a value in brackets is a value, and a bare `$` opens a
      // variable's name in capitals alone (`$TOKEN`), where `$ecretword` is a password
      if (run === FILTERED || (inner !== undefined && !namesAValue(inner))) return run;
      if (/^['`]*\$[A-Za-z]/.test(run) && /[a-z]/.test(run)) return run;
      return tokenFollows(run, at, whole) ? run : hide(run);
    })
    .replace(SHORT_HEADER_VALUE, (run, head: string, value: string, at: number, whole: string) =>
      value.startsWith(mark) || tokenFollows(value, at + head.length, whole)
        ? run
        : `${head}${hide(value)}`,
    )
    // a label whose value is hidden goes with it where the scrubber would go on to take the rest of
    // the line (a header, `?token=<TOKEN>' -d …`) or the spaces around `=` (`API_TOKEN = <TOKEN>`)
    .replace(headerOver, hide)
    .replace(new RegExp(`[?&][a-z_]+=${stands}(?![\\p{L}\\p{N}_])`, 'giu'), hide)
    .replace(
      new RegExp(`^\\s*(?:export\\s+)?[A-Z0-9_]+\\s*=\\s*["']?${stands}[\\s"';]*$`, 'gm'),
      hide,
    );

  const restore = (s: string): string => {
    let out = s;
    // a run hidden with its label holds an earlier stand-in, so what is put back is read again
    while (out.search(standIn) >= 0) {
      out = out.replace(standIn, (_, n: string) => {
        const i = Number([...n].map((c) => 'abcdefghij'.indexOf(c)).join(''));
        return held[i] ?? '';
      });
    }
    return out;
  };

  const onlyHidden = new RegExp(
    `^(?:${SCHEME}\\s+)?(?:[\\s'"\`\\\\()[\\].,;:]*${stands})+[\\s'"\`\\\\()[\\].,;:]*$`,
    'i',
  );
  const isNone = (value: string, before: string): boolean => {
    if (onlyHidden.test(value)) return true;
    const body = value.replace(/^['"`*]+|['"`*.,;:)\]]+$/g, '');
    if (/[^ -~]/.test(body) && WORD.test(body)) return true;
    // a command's own flag after an address (`--email bot@example.test --days 365`)
    if (/^--[a-z]+(?:-[a-z]+)*$/.test(body)) return true;
    return body.length < (TOKEN_LABEL.test(before) ? TOKEN_MIN : PASSWORD_MIN);
  };
  return { text: hidden, restore, isNone };
}

/** The most marks a mask draws for one run; its length is said beside it. */
const MASK_MAX = 12;

/** One run of a kept value, masked: each character a dot, the brackets of a placeholder left. */
function maskRun(run: string): string {
  const wrapped = /^(['"`]?(?:<|\$?\{\{?|\$\(|\[))(.+?)((?:>|\}\}?|\)|\])['"`]?)$/su.exec(run);
  const [open, body, close] = wrapped ? [wrapped[1], wrapped[2], wrapped[3]] : ['', run, ''];
  const length = [...(body ?? '')].length;
  return `${open}${'•'.repeat(Math.min(length, MASK_MAX))}${length > MASK_MAX ? '…' : ''}${close}`;
}

/**
 * What was captured, for the room's agent to read and never the value (ISS-2015 c4): each run of it
 * as dots, a placeholder's brackets left, then its length and what its characters are. A token shows
 * as one long run of letters and digits, prose as words of letters, `<TOKEN>` as `<•••••>`.
 */
export function maskOf(value: string): string {
  const runs = value.trim().split(/\s+/);
  const shown = runs.slice(0, 6).map(maskRun).join(' ');
  const has = [
    /\p{L}/u.test(value) ? 'letters' : '',
    /\d/.test(value) ? 'digits' : '',
    /[^\p{L}\p{M}\d\s]/u.test(value) ? 'marks' : '',
  ].filter(Boolean);
  const made =
    has.length > 1 ? `${has.slice(0, -1).join(', ')} and ${has.at(-1)}` : `${has[0]} alone`;
  const length = [...value.trim()].length;
  const what = runs.length === 1 ? 'one run' : `${runs.length} runs`;
  return `${shown}${runs.length > 6 ? ' …' : ''} (${length} characters, ${what} of ${made})`;
}
