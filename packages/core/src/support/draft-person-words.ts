// What a master's draft says to a person that the person cannot read as written (ISS-2111 c19): a chat
// message id, a time in UTC, and a voice other than the account's one 'em'. Read as facts on the
// master-draft-checks door; nothing here refuses a post.

/** A chat server message id: 17 letters and digits, mixed case, holding a digit (awJYu3uZRCCJ4XFiz). */
const MESSAGE_ID_RE =
  /(?<![A-Za-z0-9])(?=[A-Za-z0-9]*\d)(?=[A-Za-z0-9]*[a-z])(?=[A-Za-z0-9]*[A-Z])[A-Za-z0-9]{17}(?![A-Za-z0-9])/g;

/** A clock time written in UTC: 04:09Z, 04:09 UTC, 2026-12-26T04:09. */
const UTC_TIME_RE =
  /\b\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?\s?(?:Z\b|UTC\b|GMT\b)|\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/g;

/** A first person other than 'em', or the account naming itself in the third person. */
const OTHER_VOICE_RE = /(?<![\p{L}])(?:tôi|tớ|tui|babo)(?![\p{L}])/giu; // i18n-allow: the voices refused

const quoted = (re: RegExp, text: string) => [...new Set([...text.matchAll(re)].map((m) => m[0]))];

function inVietnam(written: string): string {
  const [h, m] = (written.match(/(\d{1,2}):(\d{2})(?!.*\d{1,2}:\d{2})/) ?? []).slice(1).map(Number);
  const hour = ((h ?? 0) + 7) % 24;
  const nextDay = (h ?? 0) + 7 >= 24 ? ', the next day' : '';
  return `"${String(hour).padStart(2, '0')}:${String(m ?? 0).padStart(2, '0')} (UTC+7)"${nextDay}`;
}

export function personWordsIn(text: string): string[] {
  const flags: string[] = [];
  const ids = quoted(MESSAGE_ID_RE, text);
  if (ids.length > 0) {
    flags.push(
      `a message id to a person: ${ids.map((q) => `"${q}"`).join(', ')}; quote what the message said, or link it`,
    );
  }
  const times = quoted(UTC_TIME_RE, text);
  if (times.length > 0) {
    flags.push(
      `a time in UTC: ${times.map((q) => `"${q}" is ${inVietnam(q)}`).join(', ')}; write it in Vietnam time (UTC+7) as given here`,
    );
  }
  const voices = quoted(OTHER_VOICE_RE, text);
  if (voices.length > 0) {
    flags.push(
      `another voice: ${voices.map((q) => `"${q}"`).join(', ')}; this account speaks as "em" alone and never names itself`,
    );
  }
  return flags;
}
