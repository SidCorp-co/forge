/** @direct-test-of packages/core/src/integrations/github/merge-grant.ts */

import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { APP_PERMISSIONS } from './app-permissions.js';
import { githubMergeGrantGap } from './merge-grant.js';

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

const gapWith = (permissions: Record<string, string>) =>
  githubMergeGrantGap({
    appId: '42',
    privateKey,
    installationId: 7,
    repository: 'acme/catalog',
    fetchImpl: (async (url: string | URL | Request) =>
      Response.json(
        String(url).endsWith('/app')
          ? { slug: 'forge', owner: { login: 'acme', type: 'Organization' } }
          : { permissions },
      )) as typeof fetch,
  });

describe('the grant a merge needs (ISS-2093 c4)', () => {
  it('names administration: read and the refusal it causes where the App lacks it', async () => {
    const { administration: _none, ...held } = APP_PERMISSIONS;
    const said = await gapWith(held);
    expect(said).toContain('lacks `administration: read`');
    expect(said).toContain('protection-unreadable');
  });

  it('says nothing where the grant is held, or where only another permission is short', async () => {
    expect(await gapWith({ ...APP_PERMISSIONS })).toBeNull();
    const { issues: _none, ...held } = APP_PERMISSIONS;
    expect(await gapWith(held)).toBeNull();
  });
});
