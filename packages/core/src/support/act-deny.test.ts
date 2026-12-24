import { beforeEach, describe, expect, it, vi } from 'vitest';

const supportApisOf = vi.fn();
vi.mock('../integrations/support-api/index.js', () => ({ supportApisOf }));
const readProjectDocument = vi.fn(async (): Promise<unknown> => null);
vi.mock('../project-config/index.js', () => ({ readProjectDocument }));
vi.mock('./store.js', () => ({ insertAction: vi.fn() }));
vi.mock('./thread-conversation.js', () => ({ threadConversation: vi.fn() }));
const raiseTechnical = vi.fn(async (..._args: unknown[]) => ({ ok: true }));
vi.mock('./technical-channel.js', () => ({ raiseTechnical }));

const { deniedActRefusal } = await import('./act-deny.js');
type Room = Parameters<typeof deniedActRefusal>[0];

const room = { id: 'room-1', projectId: 'project-1' } as Room;
// a name that says nothing of deletion: only its DELETE method puts it in data_deletion
const act = { action: 'propose_fix', thread: 't-1', tool: 'customer_cleanup' };
const deleteTool = {
  name: 'customer_cleanup',
  method: 'DELETE',
  path: '/customers/{id}',
  summary: 'Tidy a customer',
  binding: 'shop',
};

describe("deniedActRefusal: a support tool's class read from its binding", () => {
  beforeEach(() => {
    supportApisOf.mockReset();
  });

  it('refuses a DELETE tool as data_deletion where the binding is read', async () => {
    supportApisOf.mockResolvedValue({ bindings: [], tools: [deleteTool] });
    const out = await deniedActRefusal(room, act);
    expect(out?.ok).toBe(false);
    expect(out && !out.ok && out.refusals[0]?.code).toBe('SUPPORT_ACT_DENIED');
  });

  it('fails closed where the bindings cannot be read, never classifying by the name alone', async () => {
    supportApisOf.mockImplementation(async () => {
      throw new Error('support-api: binding b1 (shop) holds a fault');
    });
    await expect(deniedActRefusal(room, act)).rejects.toThrow('binding b1 (shop) holds a fault');
  });
});

describe('deniedActRefusal: a production deploy is named as people know it, and core raises nothing (ISS-2228)', () => {
  it("refuses the deploy by its class, never the binding's id, and teaches the agent to raise it itself", async () => {
    const binding = '6f1c2a9e-4b7d-4c1e-9a3f-2d8e7b6c5a41';
    readProjectDocument.mockResolvedValue({
      document: { environments: { live: { tier: 'production', deployment: { binding } } } },
    });
    raiseTechnical.mockClear();
    const out = await deniedActRefusal(room, { action: 'deploy', thread: 't-1', target: binding });
    expect(out && !out.ok ? out.refusals[0]?.code : undefined).toBe('SUPPORT_ACT_DENIED');
    const detail = String(out && !out.ok ? out.refusals[0]?.detail : '');
    expect(detail).toContain('a production deploy');
    expect(detail).toContain('support.technical');
    expect(detail).not.toContain(binding);
    // core composes and posts no sentence of the denial: the agent raises it
    expect(raiseTechnical).not.toHaveBeenCalled();
  });
});
