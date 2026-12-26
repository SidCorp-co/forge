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

vi.mock('../integrations/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../integrations/index.js')>()),
  forgeReads: () => ({ declaredRepository: async () => null }),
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
    expect(out.message).toContain('project admin or owner');
    expect(out.message).toContain('POST /api/questions');
    expect(out.message).toContain('not_granted');
  });

  it('says the same in the message text itself', () => {
    const text = notGrantedMessage('github', 'b1');
    expect(text).toContain('agentAccess');
    expect(text).toContain('POST /api/questions');
  });

  // FB-1442 (ISS-2289 c83): no binding names who binds the repository and the door that asks them
  it('keeps a missing binding refused by name, naming who binds it and the door that asks', async () => {
    state.pairs = [];
    const out = await refusal();
    expect(out.code).toBe('SOURCE_HOST_UNAVAILABLE');
    expect(out.message).toContain('no_binding');
    expect(out.message).toContain('project admin or owner');
    expect(out.message).toContain('POST /api/projects/:id/bindings');
    expect(out.message).toContain('POST /api/questions');
  });

  it('keeps a switched-off binding refused by name, with its why', async () => {
    state.pairs = [binding({ active: false })];
    const out = await refusal();
    expect(out.code).toBe('SOURCE_HOST_UNAVAILABLE');
    expect(out.message).toContain('binding_disabled');
  });
});
