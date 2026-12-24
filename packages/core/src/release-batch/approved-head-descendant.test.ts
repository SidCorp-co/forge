// @direct-test-of packages/core/src/release-batch/approved-head-descendant.ts
import { describe, expect, it } from 'vitest';
import type { SourceHost } from '../integrations/source-host/types.js';
import { ownReleaseDiff } from './approved-head-descendant.js';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);

type Change = { path: string; change: 'added' | 'changed' | 'removed' };
const host = (status: string, changes: Change[], files: Record<string, string> = {}) =>
  ({
    compareFiles: async () => ({ status, files: changes.map((c) => c.path), changes }),
    readFile: async (path: string, ref: string) => files[`${ref}:${path}`] ?? { missing: path },
  }) as unknown as SourceHost;
const pkg = (o: Record<string, unknown>) => JSON.stringify({ name: 'x', ...o });

describe('a head past the approved commit', () => {
  it("is the release's own where only the changelog and the version moved", async () => {
    const h = host(
      'ahead',
      [
        { path: 'CHANGELOG.md', change: 'changed' },
        { path: 'changelog.d/b.fixed.md', change: 'removed' },
        { path: 'package.json', change: 'changed' },
      ],
      {
        [`${A}:package.json`]: pkg({ version: '0.84.0' }),
        [`${B}:package.json`]: pkg({ version: '0.85.0' }),
      },
    );
    expect(await ownReleaseDiff(h, A, B)).toEqual({
      own: true,
      files: ['CHANGELOG.md', 'changelog.d/b.fixed.md', 'package.json'],
    });
  });

  it('is not where a source file changed', async () => {
    const r = await ownReleaseDiff(
      host('ahead', [{ path: 'src/app.ts', change: 'changed' }]),
      A,
      B,
    );
    expect(r).toMatchObject({ own: false });
    expect((r as { why: string }).why).toContain('src/app.ts');
  });

  it('is not where a manifest changed beyond its version', async () => {
    const h = host('ahead', [{ path: 'package.json', change: 'changed' }], {
      [`${A}:package.json`]: pkg({ version: '1', dependencies: {} }),
      [`${B}:package.json`]: pkg({ version: '2', dependencies: { evil: '1' } }),
    });
    expect(await ownReleaseDiff(h, A, B)).toMatchObject({ own: false });
  });

  it('is not a descendant where the branches diverged or the head is behind', async () => {
    for (const status of ['diverged', 'behind', 'identical']) {
      expect(await ownReleaseDiff(host(status, []), A, B)).toMatchObject({ own: false });
    }
  });

  it('is not where the host could not read the diff', async () => {
    const h = { compareFiles: async () => ({ why: 'rate limited' }) } as unknown as SourceHost;
    expect(await ownReleaseDiff(h, A, B)).toEqual({
      own: false,
      why: 'the diff could not be read: rate limited',
    });
  });
});
