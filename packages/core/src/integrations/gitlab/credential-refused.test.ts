import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readCommitLanding } from '../../issues/commit-landing.js';
import { provideCommitPlacement } from '../../issues/commit-placement.js';
import { offLandingFault } from '../../issues/criteria/verdict-landing.js';
import { credentialRefusalIn } from '../../lib/credential-refusal.js';
import { SourceHostCallError } from '../source-host/index.js';
import { buildGitLabClient } from './client.js';
import { clearGitLabHolds } from './cooldown.js';

/** The compare the ancestry reader asks, as the host adapter sends it. */
const compare = (c: ReturnType<typeof client>) =>
  c.json('GET', c.project(`/repository/compare?from=${A}&to=${B}`));

vi.mock('../../issues/mark-trail.js', () => ({
  markedCommitsOf: async () => new Map([['i', { sha: 'b'.repeat(40) }]]),
}));
vi.mock('../../db/client.js', () => {
  const chain: Record<string, unknown> = {};
  for (const m of ['select', 'from', 'innerJoin', 'where']) chain[m] = () => chain;
  chain.limit = async () => [{ projectId: 'p' }];
  return { db: chain };
});
vi.mock('../../issues/ports.js', async (orig) => ({
  ...(await orig<object>()),
  readLandingBranches: async () => ({ defaultBranch: 'main', promoted: null }),
}));

// ISS-1757 (sidchat FB-1063): the tracker's GitLab reads answered 401 and surfaced as an unplaced
// verdict and an asserted mark, naming no credential.

const TOKEN = 'glpat-SECRET-TOKEN-VALUE';
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);

function client() {
  return buildGitLabClient({
    bindingId: 'b1',
    config: { projectPath: 'thanhnguyen21/sidchat' } as never,
    secrets: { token: TOKEN } as never,
  });
}

const fetchMock = vi.fn<typeof fetch>();
beforeEach(() => {
  clearGitLabHolds();
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset();
  fetchMock.mockImplementation(
    async () => new Response(JSON.stringify({ message: '401 Unauthorized' }), { status: 401 }),
  );
});
afterEach(() => vi.unstubAllGlobals());

async function failure(p: Promise<unknown>): Promise<SourceHostCallError> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(SourceHostCallError);
  return err as SourceHostCallError;
}

describe('a GitLab 401 or 403 is a credential refusal naming status and repository', () => {
  it('names HTTP 401, the repository, and never the token', async () => {
    const err = await failure(compare(client()));
    const read = credentialRefusalIn(err.message);
    expect(read).toMatchObject({ status: 401, repository: 'thanhnguyen21/sidchat' });
    expect(err.message).not.toContain(TOKEN);
  });

  it('names HTTP 403 as well, and a 404 or 500 stays an ordinary failure', async () => {
    fetchMock.mockImplementationOnce(async () => new Response('{}', { status: 403 }));
    expect(credentialRefusalIn((await failure(compare(client()))).message)?.status).toBe(403);
    fetchMock.mockImplementationOnce(async () => new Response('{}', { status: 500 }));
    const err = await failure(compare(client()));
    expect(credentialRefusalIn(err.message)).toBeNull();
  });
});

describe('the verdict door and the merge mark name the credential refusal', () => {
  it('refuses a commit verdict VERDICT_COMMIT_CREDENTIAL_REFUSED, not unplaced', async () => {
    const err = await failure(compare(client()));
    provideCommitPlacement({
      commitPlacedOnLanding: async () => ({
        unread: `the ancestry reader could not answer: ${err.message}`,
      }),
    });
    const tx = {
      execute: async () => [{ target: 'main' }],
    } as never;
    const refusal = await offLandingFault(tx, { id: 'i', projectId: 'p' }, 7, B).catch((e) => e);
    expect(refusal).toMatchObject({ code: 'VERDICT_COMMIT_CREDENTIAL_REFUSED' });
    expect(refusal.detail).toContain('HTTP 401');
    expect(refusal.detail).toContain('thanhnguyen21/sidchat');
    expect(refusal.detail).not.toContain(TOKEN);
  });

  it('reads a mark commit as unread with the credential refusal named', async () => {
    const read = await readCommitLanding(
      { issueId: 'i', commit: A },
      {
        host: async () =>
          ({
            fullName: 'thanhnguyen21/sidchat',
            readCommit: () => compare(client()),
          }) as never,
      },
    ).catch((e) => e);
    expect(read).toMatchObject({ ok: false, code: 'COMMIT_UNVERIFIED' });
    expect(read.detail).toContain('credential refused');
    expect(read.detail).toContain('HTTP 401');
    expect(read.detail).toContain('thanhnguyen21/sidchat');
  });
});
