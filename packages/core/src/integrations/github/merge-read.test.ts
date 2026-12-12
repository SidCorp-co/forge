/**
 * The read of a base branch's protection (ISS-1793): a 403 names the App's missing grant and the
 * installation that lacks it, so a master can tell a credential gap from a route fault; a 404 is an
 * unprotected branch and a 5xx or a timeout keeps its own bare answer, never worded as a grant gap.
 */

import { describe, expect, it } from 'vitest';
import { GitHubPublishError, type GitHubRepoClient } from './client.js';
import { decideMerge, type MergeReadout } from './merge-eligibility.js';
import { readProtection } from './merge-read.js';

/** A repository client whose protection read answers with the given error. */
function clientAnswering(err: GitHubPublishError | null, body: unknown = {}): GitHubRepoClient {
  return {
    bindingId: 'b1',
    appId: '1',
    owner: 'acme',
    repo: 'orbit',
    fullName: 'acme/orbit',
    async get<T>(): Promise<T> {
      throw new Error('not used');
    },
    async publish<T>(): Promise<T> {
      if (err) throw err;
      return body as T;
    },
  };
}

const forbidden = () =>
  new GitHubPublishError({
    op: 'lookup',
    status: 403,
    message: 'GET /branches/main/protection returned HTTP 403',
  });

const open: MergeReadout = {
  number: 7,
  state: 'open',
  draft: false,
  merged: false,
  mergeCommitSha: null,
  mergedAt: null,
  headSha: 'a'.repeat(40),
  baseRef: 'main',
  mergeable: true,
  mergeableState: 'clean',
};

describe('readProtection: a 403 names the missing App grant', () => {
  it('names administration: read and the Forge GitHub App installation', async () => {
    const readout = await readProtection(clientAnswering(forbidden()), 'main');
    expect(readout.kind).toBe('unreadable');
    if (readout.kind !== 'unreadable') return;
    expect(readout.why).toContain('administration: read');
    expect(readout.why).toContain('Forge GitHub App installation');
    expect(readout.why).toContain('HTTP 403');
  });

  it('carries the grant into the MERGE_REFUSED detail a master reads', async () => {
    const protection = await readProtection(clientAnswering(forbidden()), 'main');
    const decision = decideMerge({ pull: open, protection, headChecks: [] });
    expect(decision.kind).toBe('refuse');
    if (decision.kind !== 'refuse') return;
    expect(decision.reason).toBe('protection-unreadable');
    expect(decision.detail).toContain('administration: read');
    expect(decision.detail).toContain('Forge GitHub App installation');
  });
});

describe('readProtection: other failures keep their answer', () => {
  it('a 404 is an unprotected branch, not a refusal', async () => {
    const notFound = new GitHubPublishError({ op: 'lookup', status: 404, message: 'not found' });
    expect(await readProtection(clientAnswering(notFound), 'main')).toEqual({
      kind: 'unprotected',
    });
  });

  it('a 500 keeps the bare HTTP answer and is not worded as a grant gap', async () => {
    const serverError = new GitHubPublishError({ op: 'lookup', status: 500, message: 'boom' });
    const readout = await readProtection(clientAnswering(serverError), 'main');
    expect(readout).toEqual({ kind: 'unreadable', why: 'GitHub answered HTTP 500' });
  });

  it('a timeout with no status keeps its own text (boundary: 403 is status-only)', async () => {
    const timeout = new GitHubPublishError({
      op: 'lookup',
      status: null,
      timedOut: true,
      message: 'timed out',
    });
    const readout = await readProtection(clientAnswering(timeout), 'main');
    expect(readout).toEqual({
      kind: 'unreadable',
      why: 'GitHub answered HTTP nothing after a timeout',
    });
  });

  it('a readable protection lists its required checks', async () => {
    const body = { required_status_checks: { contexts: ['ci'], checks: [{ context: 'lint' }] } };
    expect(await readProtection(clientAnswering(null, body), 'main')).toEqual({
      kind: 'protected',
      requiredChecks: ['ci', 'lint'],
    });
  });
});
