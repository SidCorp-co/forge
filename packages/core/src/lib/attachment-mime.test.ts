// @direct-test-of ./attachment-mime.ts
import { describe, expect, it } from 'vitest';
import { mimeFromName, resolveAttachmentMime } from './attachment-mime.js';

const page = Buffer.from('<!doctype html><html><body>option A</body></html>');

describe('an uploaded html file keeps its type', () => {
  it.each(['hphome-ui-options-mobile.html', 'Option.HTM'])(
    'stores %s as text/html when the client declares nothing',
    (name) => {
      expect(mimeFromName(name)).toBe('text/html');
      for (const declaredMime of ['', 'application/octet-stream']) {
        expect(resolveAttachmentMime({ target: 'issue', name, declaredMime, bytes: page })).toEqual(
          {
            ok: true,
            mime: 'text/html',
          },
        );
      }
    },
  );

  it('believes a declared text/html and still refuses binary bytes under it', () => {
    const ok = resolveAttachmentMime({
      target: 'issue',
      name: 'a.html',
      declaredMime: 'text/html',
      bytes: page,
    });
    expect(ok).toEqual({ ok: true, mime: 'text/html' });
    const bad = resolveAttachmentMime({
      target: 'issue',
      name: 'a.html',
      declaredMime: 'text/html',
      bytes: Buffer.from([0, 1, 2]),
    });
    expect(bad).toMatchObject({ ok: false, reason: 'not-text' });
  });

  it('leaves an unmapped text extension as text/plain', () => {
    expect(
      resolveAttachmentMime({
        target: 'issue',
        name: 'x.log',
        declaredMime: '',
        bytes: Buffer.from('hi'),
      }),
    ).toEqual({ ok: true, mime: 'text/plain' });
  });
});
