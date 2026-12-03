import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  closeWorld,
  type Doc,
  ok,
  type Reply,
  requester,
  startQueue,
  testEnv,
} from '../helpers/ecosystem-world.js';
import { createTestProject, createTestUser } from '../helpers/factories.js';

// @direct-test-of packages/core/src/workflows/design-service.ts
// @direct-test-of packages/core/src/workflows/design-log.ts
// @direct-test-of packages/core/src/workflows/read-back.ts
// @direct-test-of packages/core/src/workflows/projection.ts
//
// ISS-1545 criterion 2: a revision a person writes through the design door says why, and the served
// design read shows who, when, why and the from-to diff of every revision, as the room agent's log does.
// Revisions written before the reason was kept stay null: no backfill.

let projectId: string;
let flowId: string;
let say: (who: 'owner', method: string, path: string, body?: unknown) => Promise<Reply>;
const at = (path: string) => `/api/projects/${projectId}${path}`;

beforeAll(async () => {
  testEnv();
  const { app } = await import('../../src/index.js');
  await startQueue();
  const { signUserToken } = await import('../../src/credentials/jwt.js');
  const ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  say = requester(app, { owner: await signUserToken(ownerId) });
}, 120_000);

afterAll(() => closeWorld());

const WHY = 'The room decided a high-risk discharge is followed up in 24 hours.';

describe('a person-door revision keeps its why and the served read shows the diff', () => {
  it('shows who, when, why and from-to on the full and the summary read; an old revision stays null', async () => {
    const d: Doc = JSON.parse(
      readFileSync(
        new URL('../fixtures/workflows/post-discharge.design.json', import.meta.url),
        'utf8',
      ),
    );
    d.project = projectId;
    d.flow = 'why-flow';
    const made = ok(
      await say('owner', 'POST', at('/workflows'), { baseRevision: null, document: d }),
      201,
    );
    const id = made.document.id as string;
    flowId = id;
    ok(await say('owner', 'POST', at(`/workflows/${id}/design/propose`), { revision: 1 }));

    const read = ok(await say('owner', 'GET', at(`/workflows/${id}`)));
    const document = structuredClone(read.document as Doc);
    const step = document.steps.find((s: Doc) => s.id === 'followup-rule');
    const before = step.does as string;
    step.does = 'A high-risk discharge needs follow-up within 24 hours.';
    ok(
      await say('owner', 'PUT', at(`/workflows/${id}`), {
        baseRevision: read.revision,
        document,
        why: WHY,
      }),
    );

    for (const view of ['full', 'summary']) {
      const served = ok(await say('owner', 'GET', at(`/workflows/${id}/design?view=${view}`)));
      const [newest = {}, oldest] = served.revisions as Doc[];
      expect(newest, `${view}: the newest revision`).toMatchObject({
        revision: 2,
        fromRevision: 1,
        why: WHY,
      });
      expect(newest.proposedByName, 'who').toBeTruthy();
      expect(Number.isNaN(Date.parse(newest.proposedAt)), 'when').toBe(false);
      expect(newest.change.steps.changed).toEqual([
        expect.objectContaining({
          id: 'followup-rule',
          fields: [expect.objectContaining({ field: 'does', from: before, to: step.does })],
        }),
      ]);
      expect(oldest).toMatchObject({ revision: 1, why: null, fromRevision: null });
    }
  });

  it('refuses a why past the agent door max by name, and takes a write with none', async () => {
    const id = flowId;
    const read = ok(await say('owner', 'GET', at(`/workflows/${id}`)));
    const res = await say('owner', 'PUT', at(`/workflows/${id}`), {
      baseRevision: read.revision,
      document: read.document,
      why: 'x'.repeat(501),
    });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.json)).toContain('why must be one line');
    ok(
      await say('owner', 'PUT', at(`/workflows/${id}`), {
        baseRevision: read.revision,
        document: read.document,
      }),
    );
  });
});
