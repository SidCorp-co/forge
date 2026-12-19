// One mention per person per post (ISS-1955): the owner's operations-room thread read `@roto @roto`,
// one from core's addressee and one from the agent's own words. Pure text helpers, shared by the
// chat port that addresses a post and by the reply audit that names a doubled mention.

/** A mention as Rocket.Chat reads it: `@name`, never inside an email address. */
const MENTION = /(?:^|[^A-Za-z0-9._%+-])@([A-Za-z0-9._-]+)/g;

/** The usernames a text mentions, in order, lower-cased, a trailing dot (end of sentence) dropped. */
export function mentionNamesIn(text: string): string[] {
  return [...text.matchAll(MENTION)].map((m) =>
    (m[1] as string).replace(/[.]+$/, '').toLowerCase(),
  );
}

/**
 * `text` addressed to `addressee`: the mention goes in front unless the text already mentions that
 * person, so a post carries one mention of them whichever side wrote it.
 */
export function addressedText(text: string, addressee: string): string {
  return mentionNamesIn(text).includes(addressee.toLowerCase()) ? text : `@${addressee} ${text}`;
}

/** The first username a text mentions more than once, or null: `@roto @roto` or a name repeated later. */
export function doubledMentionIn(text: string): string | null {
  const seen = new Set<string>();
  for (const name of mentionNamesIn(text)) {
    if (seen.has(name)) return name;
    seen.add(name);
  }
  return null;
}
