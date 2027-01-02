// @direct-test-of packages/core/src/support/system-read.ts
// @direct-test-of packages/core/src/support/ability-acts.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

const listActiveDeployBindingsForProvider = vi.fn();
vi.mock('../integrations/index.js', async (orig) => ({
  ...(await orig<typeof import('../integrations/index.js')>()),
  listActiveDeployBindingsForProvider,
}));
const deployAdapterForBinding = vi.fn();
vi.mock('../project-config/index.js', async (orig) => ({
  ...(await orig<typeof import('../project-config/index.js')>()),
  deployAdapterForBinding,
}));
vi.mock('../runners/index.js', async (orig) => ({
  ...(await orig<typeof import('../runners/index.js')>()),
  runHostCommand: vi.fn(),
}));
vi.mock('../permissions/index.js', async (orig) => ({
  ...(await orig<typeof import('../permissions/index.js')>()),
  holderNames: vi.fn(async () => ['an admin']),
}));
vi.mock('./grants.js', async (orig) => ({
  ...(await orig<typeof import('./grants.js')>()),
  supportConfigOf: vi.fn(async () => null),
}));
vi.mock('./store.js', () => ({ insertAction: vi.fn(), latestThreadWriter: vi.fn() }));
vi.mock('./outcome.js', async (orig) => ({
  ...(await orig<typeof import('./outcome.js')>()),
  knownThread: vi.fn(async () => true),
}));

const { deploysPart } = await import('./system-read.js');
const { provideSupportLivePorts } = await import('./live-ports.js');
provideSupportLivePorts({
  listLiveRuns: vi.fn(),
  wakeProjectMasters: vi.fn(),
  readServerData: vi.fn(),
  serviceDeployStates: vi.fn(async () => []),
  orderApproverFault: vi.fn(async () => null),
});
const { proposeDeploy } = await import('./ability-acts.js');
type Room = Parameters<typeof proposeDeploy>[0];

describe('an operations room and deploy state (ISS-1946)', () => {
  const ops = { id: 'r1', kind: 'operations', projectId: 'home', bindingId: 'b' } as Room;

  beforeEach(() => {
    listActiveDeployBindingsForProvider.mockReset();
    deployAdapterForBinding.mockReset();
  });

  it('refuses a deploy by name: the read opens no write', async () => {
    const out = await proposeDeploy(ops, { thread: 't', target: 'bind-1' });
    expect(out.ok).toBe(false);
    expect(!out.ok && out.refusals[0]?.code).toBe('SUPPORT_ABILITY_NOT_GRANTED');
    expect(listActiveDeployBindingsForProvider).not.toHaveBeenCalled();
  });

  it('reads the deploy state of a project of its scope that is not its home, read-only', async () => {
    listActiveDeployBindingsForProvider.mockResolvedValue([{ binding: { id: 'bind-1' } }]);
    deployAdapterForBinding.mockResolvedValue({
      adapter: {
        provider: 'coolify',
        latestDeployment: async () => ({
          id: 'd1',
          status: 'finished',
          at: 'now',
          sourceRevision: 'abc',
        }),
      },
      target: {},
    });
    const out = (await deploysPart(ops, {
      id: 'other',
      slug: 'gwork',
      name: 'g',
      issuePrefix: null,
    })) as unknown[];
    expect(out).toEqual([
      expect.objectContaining({
        target: 'bind-1',
        deployment: expect.objectContaining({ id: 'd1' }),
      }),
    ]);
    expect(deployAdapterForBinding).toHaveBeenCalledWith('other', 'bind-1', expect.any(Number));
  });
});

describe('a project room keeps its own fence', () => {
  it("refuses another project's deploy targets by name", async () => {
    const room = { id: 'r2', kind: 'support', projectId: 'home' } as Room;
    const out = await deploysPart(room, { id: 'other', slug: 'x', name: 'x', issuePrefix: null });
    expect(out).toEqual({ unread: expect.stringContaining('own room') });
  });
});
