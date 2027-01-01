import { refusalWayOf } from '@forge/contracts/refusal-ways';
import { describe, expect, it, vi } from 'vitest';

const DOOR = 'POST /api/integration-connections/:id/bindings';
const LINK =
  'https://docs.google.com/spreadsheets/d/1nIF1ehhAbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit';
const reads = vi.hoisted(() => ({
  declaredRepository: async () => null,
  adminHolders: async () => [
    { name: 'roto', kind: 'agent' as const, owner: false },
    { name: 'owner', kind: 'human' as const, owner: true },
  ],
}));
const held = vi.hoisted(() => ({ bindings: [] as unknown[], stored: null as unknown }));

vi.mock('../integrations/forge-reads.js', () => ({ forgeReads: () => reads }));
vi.mock('../integrations/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../integrations/index.js')>()),
  listBindingsForProject: async () => held.bindings,
  findBindingWithConnectionById: async () => held.stored,
  decryptConnectionSecrets: () => ({}),
  getIntegration: () => ({}),
  grantHolds: () => true,
}));

const { readProjectSheet } = await import('../integrations/google/read.js');
const { readProjectSentryIssues } = await import('../integrations/sentry/agent-read.js');
const { INTEGRATION_DOOR_REST_CARDS } = await import('./cards.js');
const { sourceHostForBinding } = await import('../integrations/source-host/resolve.js');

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

  it('GOOGLE_NO_CREDENTIAL', async () => {
    held.bindings = [
      {
        binding: { id: 'b1', provider: 'google', active: true, createdAt: new Date(0) },
        connection: { id: 'c1', active: true },
      },
    ];
    const refusal = await said(() => readProjectSheet({ projectId: 'p1', link: LINK }));
    held.bindings = [];
    expect(refusal?.code).toBe('GOOGLE_NO_CREDENTIAL');
    expect(refusal?.detail).toContain('PATCH /api/integration-connections/c1');
    expect(refusal?.detail).toContain('org.admin');
    expect(refusal?.detail).toContain(DOOR);
    expect(refusal?.detail).toContain('Ask roto (agent) first, which holds project.admin');
    expect(refusal?.detail).not.toContain('an owner re-enters');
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

  // the 0.4.0-dev.1197 judge: a change request whose stored binding was removed or switched off was
  // refused naming no call and nobody to ask
  const stored = (binding: boolean, connection: boolean) => ({
    binding: { id: 'b1', projectId: 'p1', provider: 'github', active: binding },
    connection: { id: 'c1', active: connection },
  });
  it.each([
    ['gone', null, DOOR],
    ['switched off', stored(false, true), 'PUT /api/projects/p1/bindings/b1'],
    ['on a switched-off connection', stored(true, false), 'PATCH /api/integration-connections/c1'],
  ])(
    'a change request whose stored binding is %s names the way on and who',
    async (_w, pair, door) => {
      held.stored = pair;
      const err = await sourceHostForBinding('b1', 'p1').then(
        () => {
          throw new Error('the binding resolved');
        },
        (e: unknown) => e as Error,
      );
      held.stored = null;
      expect(err.message).toContain(door);
      expect(err.message).toContain('Ask roto (agent) first, which holds project.admin');
      expect(err.message).not.toContain('POST /api/projects/p1/bindings');
    },
  );
});
