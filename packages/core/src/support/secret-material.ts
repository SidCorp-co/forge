// What stands where a credential goes and is none (ISS-2015): a placeholder, a secret said by its name or
// reference, a word, and a value shorter than a real credential. The room's screen hides the first two before
// it reads a message and puts the last two back after; the shared scrubber keeps redacting all of them.

import { FILTERED } from '@forge/observability';

function namesAValue(inner: string): boolean {
  if (!/^[\p{L}\p{M}\d\s_.…/|-]+$/u.test(inner)) return false;
  return (inner.match(/[\p{L}\p{M}\d]+/gu) ?? []).every(
    (word) =>
      /^(?:\d{1,3}|[\p{L}\p{M}]{1,24}\d?)$/u.test(word) &&
      (word.match(/\p{Ll}\p{Lu}/gu) ?? []).length <= 2,
  );
}

function isSecretName(name: string): boolean {
  const words = name.split(/[-_./]+/);
  const mark = words.length > 2 && /^[0-9a-f]{6}$/.test(words.at(-1) ?? '') ? 1 : 0;
  return words
    .slice(0, words.length - mark)
    .every((w) => /^(?:\d{1,3}|(?:[a-z]+|[A-Z]+|[A-Z][a-z]+)\d{0,2})$/.test(w) && w.length <= 24);
}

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
const ENDS_HERE = '(?![\\p{L}\\p{N}_#%^+=~]|\\$(?![{(])|!(?!\\s|$))';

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

const SECRET_REFERENCE = new RegExp(
  `${NOT_IN_WORD}secret:(//)?([A-Za-z0-9][A-Za-z0-9_./-]*[A-Za-z0-9])(?=$|[\\s\`'",;)\\]}>*?.…])`,
  'gu',
);

const SCOPED_NAME = /^[a-z][a-z0-9-]{0,62}\/[a-z][a-z0-9-]{0,62}$/;

const TOKEN_HEADER =
  '(?:authorization|x-device-token|x-api-key|x-csrf-token|x-auth-token|private-token|x-gitlab-token)';
const SCHEME = '(?:bearer|basic|token|digest)';

const TOKEN_MIN = 8;
const PASSWORD_MIN = 4;

const SHORT_HEADER_VALUE = new RegExp(
  `(\\b${TOKEN_HEADER}\\s*[:=]\\s*(?:${SCHEME}\\s+)?)((?!${SCHEME}\\b)[^\\s'"\`,;]{1,${TOKEN_MIN - 1}}(?:['\`]|(?=[",;]|\\s*$)))`,
  'gimu',
);

const IN_HEADER = new RegExp(`\\b${TOKEN_HEADER}\\s*[:=][^'"\`\\n]*$`, 'i');

const TOKEN_LABEL =
  /(?:token|jwt|bearer|secret|key|cookie|authorization|csrf-token)[*`\\"'\s]*[:=]?[*`\\"'\s]*$/i;

const WORD = /^[\p{L}\p{M}]{1,23}(?:-[\p{L}\p{M}]+)*$/u;

export interface Hidden {
  text: string;
  restore(s: string): string;
  isNone(value: string, before: string): boolean;
}

export function hideNonCredentials(text: string): Hidden {
  let mark = 'zqhidden';
  while (text.includes(mark)) mark += 'q';
  const held: string[] = [];
  const hide = (run: string): string => {
    held.push(run);
    return `${mark}${[...String(held.length - 1)].map((d) => 'abcdefghij'[Number(d)]).join('')}z`;
  };
  const stands = `${mark}([a-j]+)z`;
  const standIn = new RegExp(stands, 'g');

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
      if (run === FILTERED || (inner !== undefined && !namesAValue(inner))) return run;
      if (/^['`]*\$[A-Za-z]/.test(run) && /[a-z]/.test(run)) return run;
      return tokenFollows(run, at, whole) ? run : hide(run);
    })
    .replace(SHORT_HEADER_VALUE, (run, head: string, value: string, at: number, whole: string) =>
      value.startsWith(mark) || tokenFollows(value, at + head.length, whole)
        ? run
        : `${head}${hide(value)}`,
    )
    .replace(headerOver, hide)
    .replace(new RegExp(`[?&][a-z_]+=${stands}(?![\\p{L}\\p{N}_])`, 'giu'), hide)
    .replace(
      new RegExp(`^\\s*(?:export\\s+)?[A-Z0-9_]+\\s*=\\s*["']?${stands}[\\s"';]*$`, 'gm'),
      hide,
    );

  const restore = (s: string): string => {
    let out = s;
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
    if (/^--[a-z]+(?:-[a-z]+)*$/.test(body)) return true;
    return body.length < (TOKEN_LABEL.test(before) ? TOKEN_MIN : PASSWORD_MIN);
  };
  return { text: hidden, restore, isNone };
}

const MASK_MAX = 12;

function maskRun(run: string): string {
  const wrapped = /^(['"`]?(?:<|\$?\{\{?|\$\(|\[))(.+?)((?:>|\}\}?|\)|\])['"`]?)$/su.exec(run);
  const [open, body, close] = wrapped ? [wrapped[1], wrapped[2], wrapped[3]] : ['', run, ''];
  const length = [...(body ?? '')].length;
  return `${open}${'•'.repeat(Math.min(length, MASK_MAX))}${length > MASK_MAX ? '…' : ''}${close}`;
}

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
