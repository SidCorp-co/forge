// ISS-2394 c7 (roto, on 0.4.0-dev.1194): a missing Google or Sentry binding and a missing source host
// name the door that binds and the project.admin holder, never "an owner".
import { refusalWayOf } from '@forge/contracts/refusal-ways';
import { describe, expect, it, vi } from 'vitest';

const DOOR = 'POST /api/integration-connections/:id/bindings';
const LINK =
  'https://docs.google.com/spreadsheets/d/1nIF1ehhAbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit';
const reads = vi.hoisted(() => ({
  adminHolders: async () => [
    { name: 'roto', kind: 'agent' as const, owner: false },
    { name: 'owner', kind: 'human' as const, owner: true },
  ],
}));

vi.mock('../integrations/forge-reads.js', () => ({ forgeReads: () => reads }));
vi.mock('../integrations/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../integrations/index.js')>()),
  listBindingsForProject: async () => [],
}));

const { readProjectSheet } = await import('../integrations/google/read.js');
const { readProjectSentryIssues } = await import('../integrations/sentry/agent-read.js');
const { INTEGRATION_DOOR_REST_CARDS } = await import('./cards.js');

const said = async (run: () => Promise<unknown>) => {
  const err = (await run().then(
    () => {
      throw new Error('the read went through');
    },
    (e: unknown) => e,
  )) as { refusals: { code: string; detail: string }[] };
  return err.refusals[0];
};

describe('a missing binding names its door and holder', () => {
  it.each([
    ['GOOGLE_NO_BINDING', () => readProjectSheet({ projectId: 'p1', link: LINK })],
    ['SENTRY_NO_BINDING', () => readProjectSentryIssues({ projectId: 'p1' })],
  ])('%s', async (code, run) => {
    const refusal = await said(run);
    expect(refusal?.code).toBe(code);
    expect(refusal?.detail).toContain(DOOR);
    expect(refusal?.detail).toContain('Ask roto (agent) first, which holds project.admin');
    expect(refusal?.detail).toContain('waitOn: { role: "admin_agent" }');
    expect(refusal?.detail).not.toContain('an owner binds');
  });

  it('the Google card says who binds it, and no owner', () => {
    const card = JSON.stringify(
      INTEGRATION_DOOR_REST_CARDS['POST /api/projects/:projectId/integrations/google/sheet-reads'],
    );
    expect(card).toContain(DOOR);
    expect(card).toContain('project.admin');
    expect(card).not.toContain('an owner binds');
  });

  it('RELEASE_TAG_NO_SOURCE_HOST opens at the binding door, the agent first', () => {
    const opens = refusalWayOf('RELEASE_TAG_NO_SOURCE_HOST')?.opens;
    expect(opens).toContain(DOOR);
    expect(opens).toContain('an agent holding project.admin first, the owner last');
  });
});
