// REQ-163: a relayed call is judged before it is sent, carries an 830 KB body whole, names the acting
// master to the provider, and never hands back the provider credential or the ticket.

import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const PROVIDER_CREDENTIAL = 'Bearer provider-credential-never-returned';

vi.mock('../integrations/store.js', async (orig) => ({
  ...(await orig<typeof import('../integrations/store.js')>()),
  findBindingWithConnectionById: vi.fn(async (id: string) =>
    id === 'b-own' || id === 'b-other'
      ? {
          binding: { id, projectId: id === 'b-own' ? 'p-own' : 'p-other', provider: 'autoflow' },
          connection: { id: 'c1', secretsEnc: Buffer.from('x') },
        }
      : null,
  ),
}));
vi.mock('../integrations/agent-access-store.js', () => ({
  listAgentGrantedBindings: vi.fn(async (projectId: string) =>
    projectId === 'p-own' ? [{ binding: { id: 'b-own' } }] : [],
  ),
}));

vi.mock('../integrations/forge-reads.js', () => ({
  forgeReads: () => ({
    adminHolders: async () => [{ name: 'roto', kind: 'agent' as const, owner: false }],
  }),
}));

const upstreamOf = vi.fn();
const masterOf = vi.fn(
  async (_grant: unknown): Promise<string | null> => 'forge-master-getcontent',
);
vi.mock('../integrations/mcp-relay.js', async (orig) => ({
  ...(await orig<typeof import('../integrations/mcp-relay.js')>()),
  relayUpstreamOf: (...args: unknown[]) => upstreamOf(...args),
  actingMasterOf: (grant: unknown) => masterOf(grant),
}));

const RUN = '11ea4de0-c653-4539-a86b-45b468003c03';
const runPort = vi.fn(async (caller: { deviceId: string | null }, asked: string) =>
  asked === RUN && caller.deviceId === 'device-sid-xeon-1'
    ? { ok: true, run: { sessionId: 's-1', runId: RUN, boxRunId: null } }
    : { ok: false, why: 'no run declared on this box answers to it' },
);
vi.mock('../permissions/ports.js', async (orig) => {
  const real = await orig<typeof import('../permissions/ports.js')>();
  return {
    ...real,
    permissionsPort: (name: string) =>
      name === 'runNamedByCall' ? runPort : real.permissionsPort(name as never),
  };
});

const relay = await import('../integrations/mcp-relay.js');
const { mcpRelayRoutes } = await import('./mcp-relay-routes.js');
const { errorHandler } = await import('../middleware/error.js');

const app = new Hono();
app.route('/api/mcp-relay', mcpRelayRoutes);
app.onError(errorHandler as never);

const sent: { url: string; headers: Headers; body: number }[] = [];

beforeEach(() => {
  sent.length = 0;
  upstreamOf.mockResolvedValue({
    url: 'https://provider.test/mcp',
    headers: { authorization: PROVIDER_CREDENTIAL },
  });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const body = init.body ? new Uint8Array(init.body as ArrayBuffer).byteLength : 0;
    sent.push({ url, headers: new Headers(init.headers), body });
    return new Response(
      '{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"ok"}]}}',
      {
        headers: { 'content-type': 'application/json', authorization: PROVIDER_CREDENTIAL },
      },
    );
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const ticketFor = (bindingId: string, projectId: string) =>
  relay.signRelayTicket({ projectId, bindingId, deviceId: 'device-sid-xeon-1' });

const call = async (bindingId: string, ticket: string, body: string, run?: string) =>
  app.request(`/api/mcp-relay/${bindingId}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${ticket}`,
      'content-type': 'application/json',
      ...(run ? { 'x-forge-run': run } : {}),
    },
    body,
  });

describe('the project relay a master calls on its pane ticket (REQ-163)', () => {
  it('relays an 830 KB bundle whole, names the acting master, and answers without the credential', async () => {
    const bundle = 'a'.repeat(830 * 1024);
    const message = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'publish_app_version', arguments: { bundle } },
    });
    const ticket = await ticketFor('b-own', 'p-own');
    const res = await call('b-own', ticket, message, RUN);

    expect(res.status).toBe(200);
    expect(sent).toHaveLength(1);
    const [up] = sent;
    expect(up?.body).toBe(new TextEncoder().encode(message).byteLength);
    expect(up?.headers.get('authorization')).toBe(PROVIDER_CREDENTIAL);
    expect(up?.headers.get('x-forge-acting-project')).toBe('p-own');
    expect(up?.headers.get('x-forge-acting-device')).toBe('device-sid-xeon-1');
    expect(up?.headers.get('x-forge-acting-run')).toBe(RUN);
    expect(up?.headers.get('x-forge-acting-master')).toBe('forge-master-getcontent');
    const text = await res.text();
    expect(text).toContain('"ok"');
    expect(text).not.toContain('provider-credential');
    expect(res.headers.get('authorization')).toBeNull();
    expect([...res.headers.values()].join(' ')).not.toContain(ticket);
  });

  it("names the resident master on a master's own call, which names no run (ISS-2387 c6)", async () => {
    const ticket = await ticketFor('b-own', 'p-own');
    expect((await call('b-own', ticket, '{}')).status).toBe(200);
    expect(sent[0]?.headers.get('x-forge-acting-master')).toBe('forge-master-getcontent');
    expect(sent[0]?.headers.get('x-forge-acting-run')).toBeNull();
    masterOf.mockResolvedValueOnce(null);
    await call('b-own', ticket, '{}');
    expect(sent[1]?.headers.get('x-forge-acting-master')).toBeNull();
  });

  it('refuses a call naming no declared open run of its box by name, and sends nothing (ISS-2410)', async () => {
    const ticket = await ticketFor('b-own', 'p-own');
    for (const named of ['not a run; x-other: y', '53077902-cb16-408f-904c-e0e4b762a1c9']) {
      const res = await call('b-own', ticket, '{}', named);
      expect(res.status).toBe(422);
      const answer = (await res.json()) as { code: string; detail: string };
      expect(answer.code).toBe('RUN_HEADER_UNKNOWN');
      expect(answer.detail).toContain(named);
    }
    expect(sent).toHaveLength(0);
  });

  it("refuses a ticket for another project's binding by name, saying who grants it, and sends nothing", async () => {
    const ticket = await ticketFor('b-other', 'p-other');
    const res = await call('b-own', ticket, '{}');
    expect(res.status).toBe(403);
    const answer = (await res.json()) as { code: string; detail: string };
    expect(answer.code).toBe('INTEGRATION_RELAY_FORBIDDEN');
    expect(answer.detail).toContain('project admin');
    expect(sent).toHaveLength(0);
    expect(JSON.stringify(answer)).not.toContain('provider-credential');
  });

  it('refuses a binding no longer granted to agents, naming who turns it on, and sends nothing', async () => {
    const ticket = await ticketFor('b-other', 'p-other');
    const res = await call('b-other', ticket, '{}');
    expect(res.status).toBe(403);
    const answer = (await res.json()) as { code: string; detail: string };
    expect(answer.code).toBe('INTEGRATION_RELAY_FORBIDDEN');
    expect(answer.detail).toContain('PUT /api/projects/p-other/bindings/b-other');
    expect(answer.detail).toContain('Ask roto (agent) first, which holds project.admin');
    expect(sent).toHaveLength(0);
  });

  it('refuses a body over the limit by name, naming the limit and the size sent, and sends nothing', async () => {
    const ticket = await ticketFor('b-own', 'p-own');
    const over = relay.MCP_RELAY_BODY_MAX_BYTES + 1;
    const res = await call('b-own', ticket, 'x'.repeat(over));
    expect(res.status).toBe(400);
    const answer = (await res.json()) as { code: string; detail: string };
    expect(answer.code).toBe('INTEGRATION_RELAY_BODY_TOO_LARGE');
    expect(answer.detail).toContain(String(over));
    expect(answer.detail).toContain(String(relay.MCP_RELAY_BODY_MAX_BYTES));
    expect(sent).toHaveLength(0);
  });

  it('refuses a connection with no usable credential by name, and sends nothing', async () => {
    upstreamOf.mockResolvedValueOnce(null);
    const ticket = await ticketFor('b-own', 'p-own');
    const res = await call('b-own', ticket, '{}');
    const answer = (await res.json()) as { code: string };
    expect(answer.code).toBe('INTEGRATION_RELAY_NO_CREDENTIAL');
    expect(sent).toHaveLength(0);
  });
});
