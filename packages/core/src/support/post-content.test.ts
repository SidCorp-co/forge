import { describe, expect, it } from 'vitest';
import { hasNoContent, noContentRefusal } from './post-content.js';

// ISS-2287 c16 (ISS-2078 c1): a master post or a check's finding of `x x x` reached the room
describe('a post with no content', () => {
  it('is punctuation alone or one short token repeated, and is refused by name', () => {
    for (const junk of ['x x x', 'X  x', '...', '- - -', 'ok ok ok']) {
      expect(hasNoContent(junk), junk).toBe(true);
    }
    expect(noContentRefusal('x x x', '/text')).toMatchObject({
      ok: false,
      refusals: [{ code: 'SUPPORT_POST_NO_CONTENT', path: '/text' }],
    });
  });

  it('takes a short real answer and real words unchanged', () => {
    for (const real of ['Done.', 'OK', 'Yes, done.', 'The import runs again.', 'abcd abcd']) {
      expect(hasNoContent(real), real).toBe(false);
      expect(noContentRefusal(real, '/text')).toBeNull();
    }
  });
});
