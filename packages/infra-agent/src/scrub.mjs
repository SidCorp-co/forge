// What the agent says is scrubbed before it leaves the machine (ISS-1847, REQ-126 BC-8): a log line
// or a command's output can carry a credential, and the history ledger and a master's output must
// not. The agent also scrubs every secret it was itself handed, by value.

const FILTERED = '[filtered]';

const PATTERNS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, FILTERED],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, `Bearer ${FILTERED}`],
  [/\b(?:forge_(?:pat|share|mcp)_[A-Za-z0-9_]+|fsk_[A-Za-z0-9_-]{8,}|fw_(?:sess|stat)_[A-Za-z0-9_-]{8,})/g, FILTERED],
  [/\b(?:AKIA[0-9A-Z]{12,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|sk-[A-Za-z0-9_-]{20,})/g, FILTERED],
  [/\b((?:client-key|client-certificate|certificate-authority)-data["']?\s*[=:]\s*)[A-Za-z0-9+/=]{8,}/g, `$1${FILTERED}`],
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:)[^\s@/]+@/gi, `$1${FILTERED}@`],
  [
    /((?:secret|passw[a-z]*|token|credential|api[_-]?key|private[_-]?key|auth[a-z]*)[A-Za-z0-9_.-]*["']?\s*[=:]\s*)("[^"\n]*"|'[^'\n]*'|[^\s,;]+)/gi,
    `$1${FILTERED}`,
  ],
];

/** `text` with every secret-shaped span, and every value in `held`, replaced. */
export function scrub(text, held = []) {
  let out = String(text);
  for (const secret of held) {
    if (typeof secret === 'string' && secret.length >= 6) out = out.split(secret).join(FILTERED);
  }
  for (const [pattern, to] of PATTERNS) out = out.replace(pattern, to);
  return out;
}

/** The last `max` characters, where the end of a log is what a person wants. */
export function tailChars(text, max) {
  return text.length <= max ? text : `...${text.slice(text.length - (max - 3))}`;
}

/**
 * A command's output cut to its last `max` characters, saying so: the first line names how many
 * whole lines of how many are shown and how to read the rest, and the marker is inside `max`, so a
 * later cut of the whole report cannot take it. Output that fits is returned as it is.
 */
export function tailMarked(text, max) {
  if (text.length <= max) return text;
  const total = text.split('\n').length;
  const mark = (shown, chars) =>
    `[cut: last ${shown} of ${total} lines shown (${chars} of ${text.length} characters); the rest is not kept, rerun the command narrower to read it: pipe it through grep, or head -n or tail -n for another part]`;
  const budget = Math.max(0, max - mark(total, text.length).length - 1);
  let body = text.slice(text.length - budget);
  const atLineStart = budget >= text.length || text[text.length - budget - 1] === '\n';
  if (!atLineStart && body.includes('\n')) body = body.slice(body.indexOf('\n') + 1);
  return `${mark(body.split('\n').length, body.length)}\n${body}`;
}
