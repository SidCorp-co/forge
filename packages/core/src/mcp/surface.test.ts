// ISS-773: tools/list hands every client five small tools instead of every door with its whole
// guide (11 tools, 56 KB): forge_find, forge_describe and forge_call reach every action, and search
// and fetch are the names ChatGPT looks for. forge_call judges a call by its door's full input and
// refuses a wrong one by name, pointing at forge_describe.
//
// @direct-test-of packages/core/src/mcp/surface.ts

import { MCP_LISTED_TOOLS } from '@forge/contracts/mcp-tools';
import { SUGGESTION_PAYLOADS } from '@forge/contracts/suggestions';
import Ajv2020 from 'ajv/dist/2020.js';
import { Hono } from 'hono';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { PAT_GRANT_EPOCH } from '../credentials/pat-permissions.js';
import { provideChatWriteHold } from '../middleware/chat-write-hold.js';
import type { PrincipalVars } from '../middleware/require-pat.js';
import { CARDS } from '../product-door/design-tool.cards.js';
import { mcpMessageBody } from '../root-routes.js';
import { mcpHandler } from './handler.js';
import { mcpRequestClass } from './request-class.js';

// describe answers a carded action's card with the lessons proposed for it, read from Postgres, which
// this suite has none of (ISS-1251): a card here carries none proposed
vi.mock('../lessons/card-freshness.js', async (actual) => ({
  ...(await actual<typeof import('../lessons/card-freshness.js')>()),
  cardFreshness: async () => [],
}));

const principal = {
  kind: 'pat',
  agency: 'agent',
  agentUserId: null,
  name: 'mcp-client',
  userId: '00000000-0000-4000-8000-000000000773',
  tokenId: 'tok-773',
  scopes: ['read', 'write'],
  projectIds: null,
  permissions: ['*'],
  grantEpoch: PAT_GRANT_EPOCH,
  boundProjectId: null,
  deviceId: null,
  onBehalfOf: null,
} as unknown as PrincipalVars['principal'];

// the records half of forge_find reads Postgres, which this suite has none of (ISS-1256): it is the
// find door's, proven against a real database in find-door-e2e.test.ts
const records = vi.hoisted(() => ({ calls: [] as unknown[] }));
vi.mock('./find-records.js', () => ({
  findRecords: async (_p: unknown, input: unknown) => {
    records.calls.push(input);
    return { projectId: 'p', expanded: [], records: [], gap: true, degraded: true, open: '' };
  },
  fetchHit: async () => ({}),
}));

// a pat credential is no chat credential; the hold the process entry provides is never reached
beforeAll(() => {
  provideChatWriteHold({
    hold: async () => {},
    admit: async () => {},
    tool: async () => null,
  } as unknown as Parameters<typeof provideChatWriteHold>[0]);
});

/** /mcp as route-registry mounts it, recording the class `mcpRequestClass` gave each request. */
function app(classes: string[] = []) {
  const a = new Hono<{ Variables: PrincipalVars }>();
  a.use('/mcp', mcpRequestClass(), async (c, next) => {
    classes.push(c.get('patRequestClass') ?? 'unclassed');
    c.set('principal', principal);
    await next();
  });
  a.post('/mcp', mcpMessageBody, mcpHandler);
  return a;
}

type Answer = {
  result?: {
    tools?: { name: string; inputSchema: Record<string, unknown> }[];
    content?: { type: string; text: string }[];
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
  };
};

async function rpc(method: string, params: Record<string, unknown>, classes?: string[]) {
  const res = await app(classes).request('/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-06-18',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const text = await res.text();
  return { status: res.status, text, json: JSON.parse(text) as Answer };
}

const call = async (name: string, args: Record<string, unknown>) => {
  const res = await rpc('tools/call', { name, arguments: args });
  const result = res.json.result ?? {};
  return {
    isError: result.isError === true,
    text: (result.content ?? []).map((c) => c.text).join('\n'),
    data: result.structuredContent ?? {},
  };
};

describe('tools/list', () => {
  it('lists the five tools alone, in at most 3 KB', async () => {
    const res = await rpc('tools/list', {});
    const tools = res.json.result?.tools ?? [];
    expect(tools.map((t) => t.name)).toEqual([...MCP_LISTED_TOOLS]);
    const bytes = Buffer.byteLength(JSON.stringify({ tools }));
    expect(bytes).toBeLessThanOrEqual(3 * 1024);
  });

  it('lists each in strict JSON Schema', async () => {
    const strict = new Ajv2020({ strict: true, strictRequired: true });
    for (const t of (await rpc('tools/list', {})).json.result?.tools ?? []) {
      expect(strict.validateSchema(t.inputSchema), t.name).toBe(true);
      expect(() => strict.compile(t.inputSchema), t.name).not.toThrow();
      expect(JSON.stringify(t.inputSchema)).not.toMatch(/"\$schema"/);
    }
  });
});

describe('forge_find and forge_describe', () => {
  it('finds requirements.create by what it does', async () => {
    const found = await call('forge_find', { query: 'draft a new requirement' });
    expect(found.isError).toBe(false);
    expect(
      (found.data.actions as string[]).some((a) => a.startsWith('requirements.create — ')),
    ).toBe(true);
  });

  // ISS-1256: one door — the words that find an action search the project's records too
  it('asks the find door for the records the same words name, and answers them beside the actions', async () => {
    records.calls.length = 0;
    const found = await call('forge_find', { query: 'chia slot', type: ['term'] });
    expect(found.isError).toBe(false);
    expect(records.calls).toEqual([{ query: 'chia slot', type: ['term'] }]);
    expect(found.data).toMatchObject({ records: [], gap: true });
    expect(Array.isArray(found.data.actions)).toBe(true);
  });

  it('searches no records when it lists every action', async () => {
    records.calls.length = 0;
    await call('forge_find', {});
    expect(records.calls).toEqual([]);
  });

  it('points a breakdown at the suggestions guide, and its card shows a whole breakdown the payload takes (ISS-2286 c74)', async () => {
    const d = await call('forge_describe', { action: 'design.suggestion_create' });
    expect(d.isError).toBe(false);
    expect(d.data.more).toBe('guide:suggestions');
    const card = CARDS.suggestion_create.example as { body: { payload: unknown } };
    expect(SUGGESTION_PAYLOADS.breakdown.schema.safeParse(card.body.payload).success).toBe(true);
    expect((await call('forge_describe', { action: 'design.design_get' })).data.more).toBe(
      'guide:workflow-design',
    );
  });

  it('the breakdown card says an accept opens every complete slice, words hold nothing, and a wait outside the project leaves the slice out (ISS-2286 c75)', () => {
    const said = [...CARDS.suggestion_create.practice].join(' ');
    expect(said).toContain('Accepting a breakdown opens every complete slice at once.');
    expect(said).toContain('Words in a slice’s description or the rationale hold nothing');
    expect(said).toMatch(/blockedBy or contractWaits, written by the accept itself/);
    const outside = CARDS.suggestion_create.situations.find((x) =>
      x.when.includes('outside the project'),
    );
    expect(outside?.do).toContain(
      'leave that slice out, list its BCs in uncovered with the reason',
    );
    expect(outside?.do).toContain('propose it once the wait is over');
  });

  it("answers one action's input and its own guide, and nothing of another action", async () => {
    const d = await call('forge_describe', { action: 'requirements.create' });
    expect(d.isError).toBe(false);
    expect(d.data).toMatchObject({
      action: 'requirements.create',
      input: { type: 'object', required: ['title'] },
      call: 'forge_call { action: "requirements.create", args }',
    });
    expect(d.data.guide).toMatch(/^create \{/);
    expect(d.data.guide).not.toMatch(/revise \{/);
    // its card rides along, without a second example beside the action's own (ISS-1251)
    expect(d.data.card).toMatchObject({ purpose: expect.any(String) });
    expect(d.data.card).not.toHaveProperty('cardExample');
    // Amnesty (ISS-1251): 10 KB, not 8. It trades about 1.8 KB more on the largest actions'
    // describe, because an action's capability card is part of its describe by design, and costs that
    // context on every forge_describe call. It ends when requirements.create's input field texts are
    // compacted (REQ-78 BC-3), debt db715025-9a0c-4b44-805a-f499f2848e21; the budget returns to 8 KB.
    expect(Buffer.byteLength(d.text)).toBeLessThan(10 * 1024);
  });

  // REQ-78 BC-3: describe alone is enough to call it, so it names the document's schema where it is
  // served and carries a call, saying what each placeholder in it stands for
  it('answers a write its document schema and an example to call as written', async () => {
    const d = await call('forge_describe', { action: 'design.design_create' });
    expect(d.isError).toBe(false);
    expect(d.data.documentSchema).toMatch(/^https?:\/\/[^/]+\/api\/schemas\/workflow-v2\.json$/);
    expect(d.data.example).toMatchObject({ action: 'design.design_create', args: { body: {} } });
    expect(d.data.exampleNote).toMatch(/<project uuid> is your project's id/);
    expect(d.data.guide).not.toMatch(/\n-$/);
  });

  it('refuses an action that is not one by name, with the nearest', async () => {
    const d = await call('forge_describe', { action: 'requirements.creat' });
    expect(d.isError).toBe(true);
    expect(d.text).toMatch(/MCP_ACTION_UNKNOWN/);
    expect(d.text).toMatch(/requirements\.creat is no action; nearest: .*requirements\./);
  });
});

describe('forge_call', () => {
  const project = '00000000-0000-4000-8000-0000000007a3';

  it('judges args by the door input, refusing a key it does not take with the describe hint', async () => {
    const r = await call('forge_call', {
      action: 'issues.list',
      args: { projectId: project, nope: 1 },
    });
    expect(r.isError, r.text).toBe(true);
    expect(r.text).toMatch(/BAD_REQUEST/);
    expect(r.text).toMatch(/Unrecognized key: \\"nope\\"/);
    expect(r.text).toContain(
      'forge_describe { action: "issues.list" } answers its input and guide.',
    );
  });

  it('refuses an action in args, an unknown action and a call without one, each by name', async () => {
    const inArgs = await call('forge_call', { action: 'issues.list', args: { action: 'get' } });
    expect(inArgs.text).toMatch(/MCP_CALL_ACTION_IN_ARGS/);
    const unknown = await call('forge_call', { action: 'issues.burn', args: {} });
    expect(unknown.text).toMatch(/MCP_ACTION_UNKNOWN/);
    const none = await call('forge_call', { args: {} });
    expect(none.isError).toBe(true);
    expect(none.text).toMatch(/`action` is required/);
  });

  it('refuses a call to fetch with an id search never returns, by name', async () => {
    const r = await call('fetch', { id: 'project:abc' });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/MCP_FETCH_ID_INVALID/);
  });

  // REQ-78 BC-11: a client on MCP alone follows a pointer to a guide; describe names the one to read
  it('reads a Forge guide and the guide index through fetch, and describe names the guide', async () => {
    const index = await call('fetch', { id: 'guide:index' });
    expect(index.text).toContain('guide:agent-setup');
    const guide = await call('fetch', { id: 'guide:product-role' });
    expect(guide.isError).toBeFalsy();
    expect(guide.text).toContain("Working a project's Product");
    const none = await call('fetch', { id: 'guide:no-such-guide' });
    expect(none.isError).toBe(true);
    expect(none.text).toMatch(/MCP_FETCH_GUIDE_UNKNOWN/);
    const described = await call('forge_describe', { action: 'requirements.create' });
    expect(described.text).toContain('guide:requirement-lifecycle');
  });
});

describe('the class of a forge_call is the class of the action it runs', () => {
  it.each([
    ['forge_call', { action: 'issues.list', args: {} }, 'read'],
    ['forge_call', { action: 'requirements.create', args: { title: 'x' } }, 'write'],
    ['forge_call', { action: 'requirements.get', args: {} }, 'read'],
    ['forge_call', { action: 'nodot', args: {} }, 'write'],
    ['forge_find', { query: 'x' }, 'read'],
    ['forge_describe', { action: 'requirements.create' }, 'read'],
    ['search', { query: 'x' }, 'read'],
    ['fetch', { id: 'issue:x' }, 'read'],
  ])('%s %j is %s', async (name, args, expected) => {
    const classes: string[] = [];
    await rpc('tools/call', { name, arguments: args }, classes);
    expect(classes).toEqual([expected]);
  });
});
