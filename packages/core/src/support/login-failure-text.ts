// The login failure as the turn that ENDS on it (ISS-1525, ISS-1524). Claude Code answers a turn
// with one line, `Login expired · Please run /login`, once the login it reads has run out. The old
// check read the words anywhere in the last assistant entry, so a reply that merely mentioned
// /login ("please run /login if it asks again") read the room unhealthy. This one matches the
// failure: the entry's whole text, every text block of it, is that one line and nothing else.
// What it still takes for the failure: an answer that is exactly the line `Please run /login`.

const FAILURE_LINE =
  /^(?:api error:?\s*\d{3}\s*[·\-–:]\s*)?(?:(?:login expired|not logged in|invalid api key|oauth token has expired)\s*[·\-–:]\s*)?please run \/login\.?$|^login expired\.?$/i;

/** The text blocks of an assistant entry as stored (`agent-sessions/turns-helpers.ts:writeTranscript`): a string, `{ text }`, an array of blocks, or those inside `value`, `message` and `content`. */
function textsOf(content: unknown): string[] | null {
  if (typeof content === 'string') return [content];
  if (Array.isArray(content)) {
    const out: string[] = [];
    for (const block of content) {
      if (typeof block === 'string') out.push(block);
      else if (block && typeof block === 'object') {
        const b = block as { type?: unknown; text?: unknown };
        if (b.type === 'text' && typeof b.text === 'string') out.push(b.text);
        else if (b.type === undefined && typeof b.text === 'string') out.push(b.text);
        else return null; // a tool call or other block: the turn did more than fail
      }
    }
    return out;
  }
  if (content && typeof content === 'object') {
    // a stored turn is `{ value: <transcript entry> }`, an entry `{ type, message: { content } }`
    const o = content as { text?: unknown; value?: unknown; message?: unknown; content?: unknown };
    if (typeof o.text === 'string') return [o.text];
    for (const inner of [o.value, o.message, o.content]) {
      if (inner !== undefined) return textsOf(inner);
    }
  }
  return null;
}

/** Whether the entry is the login failure: its whole text is the one line, and it holds nothing else. */
export function loginFailedIn(content: unknown): boolean {
  const texts = textsOf(content);
  if (!texts || texts.length === 0) return false;
  const whole = texts.join('\n').trim();
  return FAILURE_LINE.test(whole);
}
