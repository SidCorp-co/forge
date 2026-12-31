// ISS-1869 (FB-1168): a source host binding whose agent access is none is refused naming the setting,
// who changes it and the door that asks for it; a missing or off binding keeps its own reason.
import { describe, expect, it, vi } from 'vitest';
import { notGrantedMessage } from '../integrations/agent-access.js';

const binding = (over: Record<string, unknown>) => ({
  binding: {
    id: 'b1',
    provider: 'github',
    active: true,
    agentAccess: 'none',
    createdAt: new Date(0),
    ...over,
  },
  connection: { active: true },
});
const state: { pairs: ReturnType<typeof binding>[] } = { pairs: [] };

const reads = vi.hoisted(() => ({
  declaredRepository: async () => null,
  adminHolders: async () => [
    { name: 'roto', kind: 'agent' as const, owner: false },
    { name: 'owner', kind: 'human' as const, owner: true },
  ],
}));

vi.mock('../integrations/forge-reads.js', () => ({ forgeReads: () => reads }));
vi.mock('../integrations/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../integrations/index.js')>()),
  forgeReads: () => reads,
  listBindingsForProject: async () => state.pairs,
  effectiveConfig: () => ({}),
  decryptConnectionSecrets: () => ({}),
}));

const { registerAllIntegrations } = await import('../integration-registry.js');
registerAllIntegrations();
const { onHost } = await import('./source-door.js');

async function refusal(): Promise<{ code: string | undefined; message: string }> {
  try {
    await onHost('p1', async () => 'reached');
  } catch (err) {
    const e = err as {
      code?: string;
      refusals?: { code: string; detail: string }[];
      message: string;
    };
    return {
      code: e.refusals?.[0]?.code ?? e.code,
      message: JSON.stringify(e.refusals ?? e.message),
    };
  }
  throw new Error('the door reached the host');
}

describe('a binding agents are not granted', () => {
  it('names the setting, who may change it and the door that asks', async () => {
    state.pairs = [binding({})];
    const out = await refusal();
    expect(out.code).toBe('SOURCE_HOST_UNAVAILABLE');
    expect(out.message).toContain('agentAccess');
    expect(out.message).toContain('roto (agent)');
    expect(out.message).toContain('PUT /api/projects/p1/bindings/b1');
    expect(out.message).toContain('not_granted');
    expect(out.message).toContain('admin_agent');
  });

  it('says the same in the message text itself', async () => {
    const text = await notGrantedMessage('p1', 'github', 'b1');
    expect(text).toContain('agentAccess');
    expect(text.indexOf('roto (agent)')).toBeLessThan(text.indexOf('owner last'));
  });

  it('keeps a missing binding refused by name, naming a served door and whom to ask', async () => {
    state.pairs = [];
    const out = await refusal();
    expect(out.code).toBe('SOURCE_HOST_UNAVAILABLE');
    expect(out.message).toContain('no_binding');
    expect(out.message).toContain('POST /api/integration-connections/:id/bindings');
    expect(out.message).not.toContain('/api/projects/:id/bindings');
    expect(out.message).toContain('roto (agent)');
  });

  it('keeps a switched-off binding refused by name, with its why', async () => {
    state.pairs = [binding({ active: false })];
    const out = await refusal();
    expect(out.code).toBe('SOURCE_HOST_UNAVAILABLE');
    expect(out.message).toContain('binding_disabled');
  });
});
