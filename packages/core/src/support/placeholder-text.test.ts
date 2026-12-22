// ISS-2078: a placeholder post is refused by name before anything reaches a room.
import { describe, expect, it } from 'vitest';
import { placeholderRefusal, placeholderShape } from './placeholder-text.js';

describe('a placeholder text', () => {
  it.each(['', '   \n ', 'x x x', 'X x X', 'xxx', '...', '. . .'])('is refused: %j', (text) => {
    const out = placeholderRefusal(text, '/text');
    expect(out && !out.ok && out.refusals[0]?.code).toBe('SUPPORT_POST_PLACEHOLDER');
  });

  it.each(['release 0.310.0 is live', 'ok', 'ok ok', 'x marks the spot'])(
    'with content is let through: %j',
    (text) => {
      expect(placeholderShape(text)).toBeNull();
      expect(placeholderRefusal(text, '/text')).toBeNull();
    },
  );
});

describe('the doors that publish text', () => {
  const refused = (out: { ok: boolean; refusals?: { code: string; path: string }[] }) =>
    !out.ok && out.refusals?.[0];

  it('a master post of x x x is refused before any room is read or written', async () => {
    const { postAsMaster } = await import('./master-post.js');
    const out = await postAsMaster({ userId: 'u', projectId: 'p' }, { text: 'x x x' } as Parameters<
      typeof postAsMaster
    >[1]);
    expect(refused(out)).toMatchObject({ code: 'SUPPORT_POST_PLACEHOLDER', path: '/text' });
  });

  it('a check finding of x x x is refused before the firing is claimed', async () => {
    const { checkResult } = await import('./checks.js');
    const out = await checkResult({} as Parameters<typeof checkResult>[0], {
      check: 'check:morning:2026-12-22',
      finding: 'x x x',
    });
    expect(refused(out)).toMatchObject({ code: 'SUPPORT_POST_PLACEHOLDER', path: '/finding' });
  });
});
