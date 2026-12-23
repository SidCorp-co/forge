import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { api } from '../helpers/api.js';
import { addProjectMember, createTestProject, rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import type { Member } from '../helpers/support-chat-types.js';
import { ProductApi, refusalCodes, SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/master-fix.ts
// @direct-test-of packages/core/src/support/master-fix-route.ts
// @direct-test-of packages/core/src/support/propose.ts
// @direct-test-of packages/core/src/support/fixes.ts
// @direct-test-of packages/core/src/support/access.ts
// @direct-test-of packages/core/tests/helpers/support-product-api.ts

// ISS-2091 (REQ-128 BC-13): a voiced room's master runs an act a named project declares; the product is a fixture.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
let homeSlug = '';
let hubId = '';
let hubSlug = '';
let strayId = '';
let straySlug = '';

const HUB_SECRET = 'sk_live_adminhub_7f3c9d21aa54be08';
const STRAY_SECRET = 'sk_live_stray_0000111122223333';
const base = () => `/api/projects/${w.projectId}/support`;
const alice = (): Member => chat.alice;
const bob = (): Member => chat.bob;

const CREATE_HUB_USER = {
  name: 'create_hub_user',
  kind: 'fix',
  method: 'POST',
  path: '/hub-users',
  summary: 'create an AdminHub login',
  params: {
    hub: { in: 'body', description: 'the hub', pattern: 'cnw|lsm', required: true },
    email: {
      in: 'body',
      description: 'the new user’s email',
      pattern: '[^@\\s]+@[^@\\s]+\\.[a-z]{2,}',
      required: true,
    },
    firstName: { in: 'body', description: 'first name', pattern: '[^\\s]{1,40}', required: true },
    lastName: { in: 'body', description: 'last name', pattern: '[^\\s]{1,40}', required: true },
    role: { in: 'body', description: 'admin or user', pattern: 'admin|user', required: true },
  },
} as const;
const RESEND_INVOICE = {
  name: 'resend_invoice',
  kind: 'fix',
  method: 'POST',
  path: '/orders/{orderId}/invoice',
  summary: 'resend the invoice',
  params: { orderId: { in: 'path', description: 'the order number', pattern: '[0-9]{3,10}' } },
} as const;
const STRAY_ACT = {
  name: 'stray_act',
  kind: 'fix',
  method: 'POST',
  path: '/orders/{orderId}/invoice',
  summary: 'an act of a project the room does not name',
  params: { orderId: { in: 'path', description: 'the order number', pattern: '[0-9]{3,10}' } },
} as const;

async function bindSupportApi(projectId: string, name: string, secret: string, tools: unknown[]) {
  const made = await api(w.owner, 'POST', '/api/integration-connections', {
    provider: 'support-api',
    displayName: name,
    config: { baseUrl: w.product.base },
    secrets: { headers: { Authorization: `Bearer ${secret}` } },
    bindings: [{ projectId, role: 'service', target: { provider: 'support-api', tools } }],
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
}

async function say(who: Member, text: string, thread?: string): Promise<string> {
  const id = await chat.say(who, text, thread);
  await expect
    .poll(
      async () =>
        (
          await rows(
            sql`SELECT 1 FROM support_actions WHERE external_id = ${id} AND kind = 'message_in'`,
          )
        ).length,
      { timeout: 15_000 },
    )
    .toBe(1);
  return id;
}

const propose = (body: Record<string, unknown>) =>
  api(w.owner, 'POST', `${base()}/master-fixes`, { rid: chat.rid, ...body });
const agree = (body: Record<string, unknown>) =>
  api(w.owner, 'POST', `${base()}/master-fixes/agree`, { rid: chat.rid, ...body });

const LOGIN = {
  hub: 'cnw',
  email: 'an.nguyen@example.com',
  firstName: 'An',
  lastName: 'Nguyen',
  role: 'user',
};
const loginCalls = () => w.product.calls.filter((c) => c.url === '/v1/hub-users');
const proposalCount = async () =>
  (
    await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM support_proposals WHERE project_id = ${w.projectId}::uuid`,
    )
  )[0]?.n ?? 0;

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  const [home] = await rows<{ slug: string; org_id: string }>(
    sql`SELECT slug, org_id FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  homeSlug = String(home?.slug);
  const orgId = String(home?.org_id);
  const hub = await createTestProject(w.ownerId, { orgId, name: 'AdminHub' });
  const stray = await createTestProject(w.ownerId, { orgId, name: 'Stray product' });
  for (const p of [hub, stray]) await addProjectMember(p.id, w.ownerId, 'owner');
  hubId = hub.id;
  strayId = stray.id;
  hubSlug = String(
    (await rows<{ slug: string }>(sql`SELECT slug FROM projects WHERE id = ${hubId}::uuid`))[0]
      ?.slug,
  );
  straySlug = String(
    (await rows<{ slug: string }>(sql`SELECT slug FROM projects WHERE id = ${strayId}::uuid`))[0]
      ?.slug,
  );
  await w.bindTarget({
    rids: [chat.rid],
    masterVoice: {
      projects: [homeSlug, hubSlug],
      readers: 'users',
      grants: { abilities: ['file_items'], confirmers: ['alice'] },
    },
  });
  await bindSupportApi(hubId, 'AdminHub API', HUB_SECRET, [CREATE_HUB_USER, RESEND_INVOICE]);
  await bindSupportApi(strayId, 'Stray API', STRAY_SECRET, [STRAY_ACT]);
}, 180_000);

afterAll(() => w.stop());

describe('what the room’s projects declare', () => {
  it('lists each project of the room with its fix acts and their arguments, never the stray project', async () => {
    await say(alice(), 'Có ai ở đây không?');
    const read = await api(w.owner, 'GET', `${base()}/master-fixes?rid=${chat.rid}`);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    const projects = (
      read.body as {
        projects: {
          project: string;
          home: boolean;
          fixes: { name: string; params: Record<string, { pattern?: string }> }[];
        }[];
      }
    ).projects;
    expect(projects.map((p) => p.project).sort()).toEqual([homeSlug, hubSlug].sort());
    const hub = projects.find((p) => p.project === hubSlug);
    expect(hub?.fixes.map((f) => f.name)).toContain('create_hub_user');
    expect(hub?.fixes.find((f) => f.name === 'create_hub_user')?.params.role?.pattern).toBe(
      'admin|user',
    );
    expect(JSON.stringify(read.body)).not.toContain('stray_act');
  });
});

describe('C1, C2, C4, C5: the AdminHub login asked for in the catalog room', () => {
  let thread = '';
  let proposal = '';
  let before = 0;

  it('a member who may not confirm asks: it is proposed on AdminHub, waits, and names who may agree', async () => {
    before = loginCalls().length;
    thread = await say(
      bob(),
      'Cho mình xin login AdminHub cnw cho An Nguyen an.nguyen@example.com, quyền user.',
    );
    const out = await propose({
      thread,
      tool: 'create_hub_user',
      args: LOGIN,
      asker: bob().userId,
      message: thread,
    });
    expect(out.status, JSON.stringify(out.body)).toBe(201);
    const value = out.body as { pending: boolean; proposal: string; waitsOn: string; next: string };
    expect(value.pending).toBe(true);
    expect(value.waitsOn).toContain('@alice');
    expect(value.next).toContain('master-fixes/agree');
    proposal = value.proposal;
    expect(loginCalls().length).toBe(before);
    const [row] = await rows<{ declared: string; ask: string }>(
      sql`SELECT declared_by_project_id AS declared, ask_message AS ask FROM support_proposals WHERE code = ${proposal}`,
    );
    expect(row).toEqual({ declared: hubId, ask: thread });
  });

  it('C4: the member’s own ok does not run it, and the refusal names who may agree', async () => {
    const ok = await say(bob(), 'ok, làm đi', thread);
    const out = await agree({ thread, proposal, message: ok });
    expect(refusalCodes(out.body)).toContain('SUPPORT_NOT_A_CONFIRMER');
    expect(JSON.stringify(out.body)).toContain('@alice');
    expect(loginCalls().length).toBe(before);
  });

  it('C1, C2: a confirmer’s agreement runs it once, with AdminHub’s own credential', async () => {
    const ok = await say(alice(), 'OK, tạo đi', thread);
    const out = await agree({ thread, proposal, message: ok });
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    expect(out.body).toMatchObject({ ran: true });
    expect(loginCalls().length).toBe(before + 1);
    const call = loginCalls().at(-1);
    expect(call?.auth).toBe(`Bearer ${HUB_SECRET}`);
    expect(JSON.parse(call?.body ?? '{}')).toEqual(LOGIN);
    const again = await agree({ thread, proposal, message: ok });
    expect(refusalCodes(again.body)).toContain('SUPPORT_PROPOSAL_UNKNOWN');
    expect(loginCalls().length).toBe(before + 1);
  });

  it('C5: the log names the asking message, who asked, who agreed, the project and the result', async () => {
    const [ran] = await rows<{ output: Record<string, unknown> }>(
      sql`SELECT a.output FROM support_actions a JOIN support_proposals p ON p.id = a.proposal_id
           WHERE p.code = ${proposal} AND a.kind = 'fix_ran'`,
    );
    expect(ran?.output).toMatchObject({
      status: 201,
      ok: true,
      record: {
        project: hubSlug,
        askedBy: 'bob',
        askMessage: thread,
        agreedBy: 'alice',
      },
    });
  });

  it('C5: the password and the credential the product answered with reach neither the log nor the master', async () => {
    const [{ n } = { n: -1 }] = await rows<{ n: number }>(sql`
      SELECT ((SELECT count(*) FROM support_actions
               WHERE project_id = ${w.projectId}::uuid
                 AND (output::text LIKE ${`%${ProductApi.HUB_PASSWORD}%`}
                   OR output::text LIKE ${`%${HUB_SECRET}%`}
                   OR input::text LIKE ${`%${ProductApi.HUB_PASSWORD}%`}))
           + (SELECT count(*) FROM support_proposals
               WHERE project_id = ${w.projectId}::uuid
                 AND (result::text LIKE ${`%${ProductApi.HUB_PASSWORD}%`}
                   OR result::text LIKE ${`%${HUB_SECRET}%`})))::int AS n`);
    expect(n).toBe(0);
  });

  it('C5: the answer the master is handed holds neither', async () => {
    const thread2 = await say(
      alice(),
      'Tạo giúp login lsm cho Binh Tran binh.tran@example.com, quyền admin.',
    );
    const proposed = await propose({
      thread: thread2,
      tool: 'create_hub_user',
      args: {
        ...LOGIN,
        hub: 'lsm',
        email: 'binh.tran@example.com',
        firstName: 'Binh',
        lastName: 'Tran',
        role: 'admin',
      },
      asker: alice().userId,
      message: thread2,
    });
    const { proposal: code, next } = proposed.body as { proposal: string; next: string };
    expect(next).toContain('asked for this themselves');
    const out = await agree({ thread: thread2, proposal: code, message: thread2 });
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    expect(out.body).toMatchObject({ ran: true });
    const text = JSON.stringify(out.body);
    expect(text).not.toContain(ProductApi.HUB_PASSWORD);
    expect(text).not.toContain(HUB_SECRET);
  });
});

describe('C3: an argument outside the declared shape is refused, naming it, and nothing is sent', () => {
  let thread = '';
  const attempt = async (args: Record<string, unknown>) => {
    const calls = w.product.calls.length;
    const proposals = await proposalCount();
    const out = await propose({
      thread,
      tool: 'create_hub_user',
      args,
      asker: bob().userId,
      message: thread,
    });
    expect(w.product.calls.length).toBe(calls);
    expect(await proposalCount()).toBe(proposals);
    return out;
  };

  it('an unknown hub', async () => {
    thread = await say(bob(), 'Cho mình login AdminHub.');
    const out = await attempt({ ...LOGIN, hub: 'xyz' });
    expect(refusalCodes(out.body)).toContain('SUPPORT_TOOL_ARGS');
    expect(JSON.stringify(out.body)).toContain('hub does not match the pattern cnw|lsm');
  });

  it('a role other than admin or user', async () => {
    const out = await attempt({ ...LOGIN, role: 'owner' });
    expect(refusalCodes(out.body)).toContain('SUPPORT_TOOL_ARGS');
    expect(JSON.stringify(out.body)).toContain('role does not match the pattern admin|user');
  });

  it('an extra field such as a password', async () => {
    const out = await attempt({ ...LOGIN, password: 'Hunter2-Hunter2' });
    expect(refusalCodes(out.body)).toContain('SUPPORT_TOOL_ARGS');
    expect(JSON.stringify(out.body)).toContain('password is not a parameter of create_hub_user');
  });

  it('a missing required field', async () => {
    const { lastName: _l, ...short } = LOGIN;
    const out = await attempt(short);
    expect(JSON.stringify(out.body)).toContain('lastName is required');
  });
});

describe('C2: the declaring project is the room’s home, one the binding names, or refused by name', () => {
  let thread = '';

  it('a tool two projects declare, naming no project, is refused naming both and the valid shape', async () => {
    thread = await say(alice(), 'Gửi lại hoá đơn đơn 4455 giúp.');
    const before = await proposalCount();
    const out = await propose({
      thread,
      tool: 'resend_invoice',
      args: { orderId: '4455' },
      asker: alice().userId,
      message: thread,
    });
    expect(refusalCodes(out.body)).toContain('SUPPORT_FIX_PROJECT_AMBIGUOUS');
    const text = JSON.stringify(out.body);
    expect(text).toContain(homeSlug);
    expect(text).toContain(hubSlug);
    expect(text).toContain('`project`');
    expect(await proposalCount()).toBe(before);
  });

  it('naming the project runs the act on that project’s own binding and credential', async () => {
    for (const [slug, secret] of [
      [hubSlug, HUB_SECRET],
      [homeSlug, ProductApi.SECRET],
    ] as const) {
      const proposed = await propose({
        thread,
        tool: 'resend_invoice',
        args: { orderId: '4455' },
        asker: alice().userId,
        message: thread,
        project: slug,
      });
      expect(proposed.status, JSON.stringify(proposed.body)).toBe(201);
      const out = await agree({
        thread,
        proposal: (proposed.body as { proposal: string }).proposal,
        message: thread,
      });
      expect(out.body).toMatchObject({ ran: true });
      expect(w.product.calls.at(-1)).toMatchObject({
        url: '/v1/orders/4455/invoice',
        auth: `Bearer ${secret}`,
      });
    }
  });

  it('an act of a project the binding does not name is refused by name, and nothing is sent', async () => {
    const calls = w.product.calls.length;
    const named = await propose({
      thread,
      tool: 'stray_act',
      args: { orderId: '4455' },
      asker: alice().userId,
      message: thread,
      project: straySlug,
    });
    expect(refusalCodes(named.body)).toContain('SUPPORT_FIX_PROJECT_NOT_NAMED');
    expect(JSON.stringify(named.body)).toContain(straySlug);
    const unnamed = await propose({
      thread,
      tool: 'stray_act',
      args: { orderId: '4455' },
      asker: alice().userId,
      message: thread,
    });
    expect(refusalCodes(unnamed.body)).toContain('SUPPORT_TOOL_UNDECLARED');
    expect(w.product.calls.length).toBe(calls);
  });

  it('a tool that is no fix act is not run here', async () => {
    const out = await propose({
      thread,
      tool: 'order_status',
      args: { orderId: '4455' },
      asker: alice().userId,
      message: thread,
      project: homeSlug,
    });
    expect(refusalCodes(out.body)).toContain('SUPPORT_TOOL_KIND');
  });

  it('a message that is not the asker’s own in the thread is refused naming it', async () => {
    const other = await say(bob(), 'Mình cũng cần.');
    const out = await propose({
      thread,
      tool: 'resend_invoice',
      args: { orderId: '4455' },
      asker: alice().userId,
      message: other,
      project: homeSlug,
    });
    expect(refusalCodes(out.body)).toContain('SUPPORT_FIX_ASK_MESSAGE');
  });
});

describe('C1: a caller that voices no such room is refused by name, and nothing is sent', () => {
  it('a room the project does not hold', async () => {
    const calls = w.product.calls.length;
    const thread = await say(alice(), 'Tạo login giúp.');
    const out = await propose({
      rid: 'nosuchroom',
      thread,
      tool: 'create_hub_user',
      args: LOGIN,
      asker: alice().userId,
      message: thread,
    });
    expect(refusalCodes(out.body)).toContain('SUPPORT_ROOM_UNKNOWN');
    expect(w.product.calls.length).toBe(calls);
  });

  it('a user with no write on the project', async () => {
    const calls = w.product.calls.length;
    const out = await api(w.stranger, 'POST', `${base()}/master-fixes`, {
      rid: chat.rid,
      thread: 'x',
      tool: 'create_hub_user',
      args: LOGIN,
      asker: alice().userId,
      message: 'x',
    });
    expect(out.status).toBeGreaterThanOrEqual(400);
    expect(w.product.calls.length).toBe(calls);
  });

  it('a room whose binding is not converted: refused SUPPORT_FIX_ROOM_NOT_VOICED', async () => {
    const calls = w.product.calls.length;
    const thread = await say(alice(), 'Tạo login giúp, lần nữa.');
    const saved = await w.retarget({
      masterVoice: undefined,
      support: { readers: 'users', grants: { abilities: ['file_items'] } },
    });
    expect(saved.status, JSON.stringify(saved.body)).toBeLessThan(300);
    const out = await propose({
      thread,
      tool: 'create_hub_user',
      args: LOGIN,
      asker: alice().userId,
      message: thread,
    });
    expect(refusalCodes(out.body)).toContain('SUPPORT_FIX_ROOM_NOT_VOICED');
    expect(w.product.calls.length).toBe(calls);
  });
});
