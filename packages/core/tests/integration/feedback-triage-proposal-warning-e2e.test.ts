/**
 * ISS-2096 c35 (FB-1808): FB-1807's triage was proposed with a reproduction that said what it tried and
 * named what it left unproven, stored without a word, and refused at its accept as naming no attempt.
 * A proposal whose reproduction the accept would refuse is warned when written, quoting the words the
 * check matched, and an honest limit beside an attempt is accepted. Through the app's own routes,
 * against real Postgres.
 *
 * @direct-test-of packages/core/src/feedback/triage-checklist.ts
 * @direct-test-of packages/core/src/suggestions/propose.ts
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { api, userToken } from '../helpers/api.js';
import type { Doc } from '../helpers/ecosystem-world.js';
import { createTestProject, createTestUser, truncateAll } from '../helpers/factories.js';

let projectId: string;
let token: string;

beforeEach(async () => {
  await truncateAll();
  const ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  token = await userToken(ownerId);
});

const on = (method: 'GET' | 'POST', path: string, body?: unknown) =>
  api(token, method, `/api/projects/${projectId}${path}`, body);

async function ok(r: Promise<{ status: number; body: Doc }>, status?: number): Promise<Doc> {
  const res = await r;
  if (status === undefined) expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  else expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body;
}

async function refused(r: Promise<{ status: number; body: Doc }>): Promise<Doc[]> {
  const res = await r;
  expect(res.status, JSON.stringify(res.body)).toBeGreaterThanOrEqual(400);
  return res.body.error.refusals as Doc[];
}

async function fileBug(title: string): Promise<string> {
  return (await ok(on('POST', '/feedback', { kind: 'bug', title, screen: 'The board' }), 201))
    .feedback.key as string;
}

const statusOf = async (fb: string) => (await ok(on('GET', `/feedback/${fb}`))).feedback.status;

describe('a proposed triage is warned when its accept would refuse its reproduction', () => {
  // ISS-2096 c35 (FB-1808): a proposal whose reproduction its accept would refuse was stored without
  // a word; it is warned when written, and an honest limit beside an attempt is no such answer
  it('warns a proposal whose reproduction names no attempt, quoting the words, and accepts one naming a limit', async () => {
    const fb = await fileBug('Boxes refuse ios');
    const written = await ok(
      on('POST', '/suggestions', {
        kind: 'feedback_triage',
        feedback: fb,
        baseRevision: null,
        payload: {
          route: 'issue',
          note: 'ios boxes',
          answers: { criterion: 'none', severity: 'medium', reproduced: 'Not tried.' },
        },
      }),
      201,
    );
    expect(written.warnings).toEqual([
      expect.objectContaining({
        code: 'FEEDBACK_REPRODUCTION_EMPTY',
        path: '/payload/answers/reproduced',
        detail: expect.stringMatching(/^It says "Not tried"/),
      }),
    ]);
    const [atAccept] = await refused(
      on('POST', `/suggestions/${written.suggestion.id}/accept`, { reason: 'looks right' }),
    );
    expect(atAccept).toMatchObject({ code: 'FEEDBACK_REPRODUCTION_EMPTY' });
    expect(atAccept?.detail).toContain('"Not tried"');

    const honest = await ok(
      on('POST', '/suggestions', {
        kind: 'feedback_triage',
        feedback: fb,
        baseRevision: null,
        payload: {
          route: 'issue',
          note: 'ios boxes, with its limit',
          answers: {
            criterion: 'none',
            severity: 'medium',
            reproduced:
              "Asked for a box with mode ios (POST boxes): refused 409 BOX_MODE_UNAVAILABLE. Not tried: installing SidPeak's simulator build on a Mac; this run had no Mac to use.",
          },
        },
      }),
      201,
    );
    expect(honest.warnings).toBeUndefined();
    await ok(on('POST', `/suggestions/${honest.suggestion.id}/accept`, { reason: 'looks right' }));
    expect(await statusOf(fb)).toBe('triaged');
  });
});
