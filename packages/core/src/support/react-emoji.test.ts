import { supportReactRequestSchema } from '@forge/contracts/support-react';
import { describe, expect, it } from 'vitest';

// ISS-1727: the door takes any well-formed emoji name; the chat server refuses one it lacks, by name
describe('support.react emoji', () => {
  const base = { thread: 'abc123', message: 'Hx3kQp9mZt2LrWv8d' };
  it.each(['hourglass_flowing_sand', ':smile:', 'cat', 'man-shrugging', '+1'])(
    'takes %s',
    (emoji) => {
      expect(supportReactRequestSchema.safeParse({ ...base, emoji }).success).toBe(true);
    },
  );
  it.each(['', 'not an emoji!', '::', ':a b:', '🙂'])('refuses the malformed %j', (emoji) => {
    expect(supportReactRequestSchema.safeParse({ ...base, emoji }).success).toBe(false);
  });
});
