// ISS-2289 (ISS-2215): a merge request or an approval GitLab took is never answered as nothing written.

import { describe, expect, it } from 'vitest';
import { SourceHostCallError, SourceHostOutcomeUnknown } from '../source-host/index.js';
import { gitlabAgentVerbs } from './agent-verbs.js';
import type { GitLabClient } from './client.js';

const limited = () => new SourceHostCallError(429, 'GET /repository/branches returned HTTP 429');

function clientAnswering(answer: (method: string, path: string) => unknown) {
  return {
    fullName: 'sidcorp-it/app',
    webUrl: 'https://gitlab.example/sidcorp-it/app',
    scrub: (text: string) => text,
    project: (suffix: string) => `/projects/1${suffix}`,
    json: async <T>(method: string, path: string): Promise<T> => answer(method, path) as T,
  } as unknown as GitLabClient;
}

const verbs = (answer: (method: string, path: string) => unknown) =>
  gitlabAgentVerbs(clientAnswering(answer), async () => {
    throw limited();
  });

const ask = { head: 'feat/x', base: 'main', title: 'x' };
const made = {
  iid: 7,
  state: 'opened',
  web_url: 'https://gitlab.example/sidcorp-it/app/-/merge_requests/7',
  source_branch: 'feat/x',
  target_branch: 'main',
};

describe('gitlab openChangeRequest answers for what GitLab did', () => {
  it('answers the number and link of a created request whose target branch read is refused 429', async () => {
    const opened = await verbs(() => made).openChangeRequest(ask);
    expect(opened).toMatchObject({ number: 7, url: made.web_url, baseSha: null });
  });

  it.each([
    ['a 502', new SourceHostCallError(502, 'POST /merge_requests returned HTTP 502')],
    ['a timeout', new DOMException('The operation was aborted due to timeout', 'TimeoutError')],
  ])('says the outcome is unknown, not nothing written, on %s', async (_name, failure) => {
    const call = verbs(() => {
      throw failure;
    }).openChangeRequest(ask);
    await expect(call).rejects.toBeInstanceOf(SourceHostOutcomeUnknown);
    await expect(call).rejects.toThrow(/Do NOT open it again/);
  });

  it('passes an explicit refusal through as the host call it was', async () => {
    const refused = new SourceHostCallError(409, 'POST /merge_requests returned HTTP 409');
    const call = verbs(() => {
      throw refused;
    }).openChangeRequest(ask);
    await expect(call).rejects.toBe(refused);
  });
});

describe('gitlab submitReview reports an approval apart from its note', () => {
  const refusingNotes = (method: string, path: string) => {
    if (method === 'POST' && path.endsWith('/notes')) throw limited();
    if (path === '/user') return { username: 'bot' };
    return { iid: 7, sha: 'a'.repeat(40), source_branch: 'feat/x' };
  };

  it('answers approved with the note named as not written and who sends it alone', async () => {
    const review = await verbs(refusingNotes).submitReview({
      number: 7,
      event: 'APPROVE',
      body: 'ok',
    });
    expect(review).toMatchObject({ state: 'approved', reviewId: null });
    expect(review.note?.outcome).toBe('not-written');
    expect(review.note?.reason).toMatch(/project\.write.*change-requests\/7\/comments/);
  });

  it('refuses a comment review whose only write is the note', async () => {
    const call = verbs(refusingNotes).submitReview({ number: 7, event: 'COMMENT', body: 'ok' });
    await expect(call).rejects.toThrow(/429/);
  });
});
