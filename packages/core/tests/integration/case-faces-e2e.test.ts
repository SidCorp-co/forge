import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { waitInCase } from '../../src/cases/index.js';
import { mintPat } from '../../src/credentials/pat.js';
import { PAT_GRANT_EPOCH } from '../../src/credentials/pat-permissions.js';
import { api } from '../helpers/api.js';
import { addProjectMember, createTestUser } from '../helpers/factories.js';
import { AgentWorld } from '../helpers/support-agent-world.js';
import { code } from '../helpers/support-channel.js';

// @direct-test-of packages/core/src/support/case-act.ts
// @direct-test-of packages/core/src/support/case-cards.ts
// @direct-test-of packages/core/src/support/case-routes.ts
// @direct-test-of packages/core/src/product-door/cases-tool.ts
// @direct-test-of packages/core/src/cases/wait.ts
// @direct-test-of packages/core/src/cases/service.ts
// @direct-test-of packages/contracts/src/support-case.ts
// @direct-test-of packages/core/src/support/own-acts.ts
// @direct-test-of packages/core/src/support/act-hint.ts
//
// ISS-1536 phase 2 (REQ-110): a case is reached by every face the record has so far. The room agent
// says, reads and waits through forge_support; a master, the owner and an MCP client through
// forge_cases; a token reaches the REST doors, which answered PAT_NOT_PERMITTED for every token. Each
// face reads and writes the SAME case, wait returns on the next message and on its bound, and each
// refusal the record owns answers by name through the face that met it.

const w = new AgentWorld();

/** A token minted now, at the menu's current grant epoch: `/api/cases` joined it at 5, so an older one is refused by name. */
const patToken = async (userId: string, projectIds: string[], name: string) =>
  (await mintPat({ permissions: ['*'], userId, name, projectIds, grantEpoch: PAT_GRANT_EPOCH }))
    .plaintext;
type Json = Record<string, unknown>;
const tokens = { owner: '', member: '', viewer: '' };
let caseId = '';

beforeAll(async () => {
  await w.openAgent();
  tokens.owner = await patToken(w.ownerId, [w.projectId], 'mcp-owner');
  const memberId = (await createTestUser({ verified: true })).id;
  await addProjectMember(w.projectId, memberId, 'member');
  tokens.member = await patToken(memberId, [w.projectId], 'mcp-member');
  const viewerId = (await createTestUser({ verified: true })).id;
  await addProjectMember(w.projectId, viewerId, 'viewer');
  tokens.viewer = await patToken(viewerId, [w.projectId], 'mcp-viewer');
}, 120_000);

afterAll(() => w.stop());

async function cases(
  who: keyof typeof tokens,
  args: Json,
): Promise<{ isError: boolean; json: Json }> {
  const res = await api(
    tokens[who],
    'POST',
    '/mcp',
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'forge_cases', arguments: args },
    },
    { accept: 'application/json, text/event-stream' },
  );
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const result = res.body.result as { content: { text: string }[]; isError?: boolean };
  const text = result.content[0]?.text ?? '{}';
  let json: Json = {};
  try {
    json = JSON.parse(text) as Json;
  } catch {
    json = { text };
  }
  return { isError: result.isError === true, json };
}

type View = {
  id: string;
  state: string;
  waitingOn: { role: string } | null;
  outcome: string | null;
  log: { seq: number; by: { role: string }; body: string }[];
  participants: { role: string }[];
};
const viewOf = (j: Json) => j as unknown as View;

describe('the room agent and an MCP client work one case', () => {
  it('a case the room agent opens through its tool is read through the MCP face, seated and waiting on the master', async () => {
    let said: Json = {};
    await w.hear(
      () => w.stand.say(w.stand.alice, '@babo the export lost the size column on our products'),
      async (_t, act, message) => {
        const { thread } = message();
        said = await act({
          action: 'case_say',
          thread,
          title: 'CSV export drops the size column',
          body: 'A user’s export lacks the size column for products with no variants. Is it the variant join?',
          waitOn: { role: 'master' },
        });
        await act({ action: 'silent', thread, message: message().message, reason: 'test' });
      },
    );
    expect(said.isError, JSON.stringify(said)).toBe(false);
    const opened = viewOf(said);
    caseId = opened.id;
    expect(opened).toMatchObject({ state: 'waiting', waitingOn: { role: 'master' } });
    expect(opened.participants.map((p) => p.role).sort()).toEqual([
      'admin_agent',
      'asker',
      'master',
      'owner',
      'room_agent',
    ]);

    const read = await cases('owner', { action: 'read', caseId });
    expect(read.isError, JSON.stringify(read)).toBe(false);
    expect(viewOf(read.json).log).toMatchObject([{ seq: 1, by: { role: 'room_agent' } }]);
    const listed = await cases('owner', {
      action: 'list',
      projectId: w.projectId,
      waitingOn: 'master',
    });
    expect((listed.json.cases as { id: string }[]).map((c) => c.id)).toContain(caseId);
  });

  it('wait returns on the next message a master says through the MCP face, and the agent reads it', async () => {
    let waited: Json = {};
    let read: Json = {};
    await w.hear(
      () => w.stand.say(w.stand.alice, '@babo any news on the export?'),
      async (_t, act, message) => {
        const { thread } = message();
        const waiting = act({ action: 'case_wait', case: caseId, after: 1 });
        const said = await cases('owner', {
          action: 'say',
          caseId,
          as: 'master',
          body: 'It is the variant join. Fixed for new exports; old files are exported again.',
        });
        expect(said.isError, JSON.stringify(said)).toBe(false);
        waited = await waiting;
        read = await act({ action: 'case_read', case: caseId, after: 1 });
        await act({ action: 'silent', thread, message: message().message, reason: 'test' });
      },
    );
    expect(waited.isError, JSON.stringify(waited)).toBe(false);
    expect(waited).toMatchObject({ arrived: true, timedOut: false });
    expect(viewOf(waited.case as Json).log.map((m) => [m.seq, m.by.role])).toEqual([[2, 'master']]);
    expect(viewOf(read).state).toBe('open');
    expect(viewOf(read).log[0]?.body).toContain('variant join');
  });

  it('a token reaches the REST doors the case record serves, which refused every token before', async () => {
    const ok = await api(tokens.owner, 'GET', `/api/cases/${caseId}`);
    expect([ok.status, (ok.body as unknown as View).id]).toEqual([200, caseId]);
    const list = await api(tokens.owner, 'GET', `/api/projects/${w.projectId}/cases`);
    expect(list.status).toBe(200);
    const said = await api(tokens.owner, 'POST', `/api/cases/${caseId}/messages`, {
      as: 'owner',
      body: 'Please re-export the two files already sent.',
    });
    expect(said.status, JSON.stringify(said.body)).toBe(200);
  });

  it('the room agent resolves the case with its outcome, and the MCP face reads it resolved', async () => {
    let out: Json = {};
    await w.hear(
      () => w.stand.say(w.stand.bob, '@babo is the export sorted?'),
      async (_t, act, message) => {
        out = await act({
          action: 'case_say',
          case: caseId,
          body: 'Settled.',
          resolve: {
            outcome: 'The export keeps the size column from now on; old files are exported again.',
          },
        });
        await act({
          action: 'silent',
          thread: message().thread,
          message: message().message,
          reason: 'test',
        });
      },
    );
    expect(out.isError, JSON.stringify(out)).toBe(false);
    const read = viewOf((await cases('owner', { action: 'read', caseId })).json);
    expect(read).toMatchObject({
      state: 'resolved',
      outcome: expect.stringContaining('size column'),
    });
  });
});

describe('the master’s tool cites the owner’s answer as the REST door does (ISS-2282 c41)', () => {
  it('resolves a case waiting on the owner by answeredIn, and refuses a wrong entry with the same reason', async () => {
    const opened = await cases('owner', {
      action: 'open',
      projectId: w.projectId,
      title: 'Which layout ships',
      as: 'master',
      message: 'Two layouts are ready.',
      seats: [{ role: 'owner' }, { role: 'room_agent' }],
      waitOn: { role: 'owner' },
      options: [{ label: 'a' }, { label: 'b' }],
      recommendation: 'a',
    });
    expect(opened.isError, JSON.stringify(opened)).toBe(false);
    const id = viewOf(opened.json).id;
    const say = (as: string, body: string, more: Json = {}) =>
      cases('owner', { action: 'say', caseId: id, as, body, ...more });
    expect((await say('room_agent', 'He chose a.')).isError).toBe(false);
    const resolve = (answeredIn?: number) =>
      say('master', 'Done as he chose.', {
        resolve: { outcome: 'Layout a shipped, as the owner chose.' },
        ...(answeredIn ? { answeredIn } : {}),
      });
    const bare = await resolve();
    expect(JSON.stringify(bare.json)).toContain('CASE_NOT_YOURS_TO_MOVE');
    expect(JSON.stringify(bare.json)).toContain('answeredIn');
    expect(JSON.stringify((await resolve(1)).json)).toContain('before his current wait began');
    const done = await resolve(2);
    expect(done.isError, JSON.stringify(done)).toBe(false);
    expect(viewOf(done.json).state).toBe('resolved');
  });
});

describe('each refusal answers by name through the face that met it', () => {
  it('names a title beside a case, and neither, as the room agent’s own mistakes', async () => {
    let both: Json = {};
    let neither: Json = {};
    await w.hear(
      () => w.stand.say(w.stand.alice, '@babo and another thing'),
      async (_t, act, message) => {
        both = await act({ action: 'case_say', case: caseId, title: 'a new need', body: 'x' });
        neither = await act({ action: 'case_say', body: 'x' });
        await act({
          action: 'silent',
          thread: message().thread,
          message: message().message,
          reason: 'test',
        });
      },
    );
    expect(code(both)).toBe('SUPPORT_REFUSED');
    expect(code(neither)).toBe('SUPPORT_REFUSED');
  });

  it('refuses a say in a resolved case CASE_RESOLVED, and a viewer a say as master by name, over MCP', async () => {
    const resolved = await cases('owner', { action: 'say', caseId, as: 'master', body: 'more' });
    expect(resolved.isError).toBe(true);
    expect(code(resolved.json)).toBe('CASE_RESOLVED');
    const viewer = await cases('viewer', { action: 'say', caseId, as: 'master', body: 'more' });
    expect(viewer.isError).toBe(true);
  });

  it('a seat that is not the one a case waits on cannot move it, planted through the room agent', async () => {
    let opened: Json = {};
    let moved: Json = {};
    await w.hear(
      () => w.stand.say(w.stand.alice, '@babo a second need'),
      async (_t, act, message) => {
        opened = await act({
          action: 'case_say',
          thread: message().thread,
          title: 'Which shipping rate applies',
          body: 'Which rate?',
          waitOn: { role: 'master' },
        });
        moved = await act({
          action: 'case_say',
          case: viewOf(opened).id,
          body: 'Never mind, the owner decides.',
          waitOn: { role: 'owner' },
          options: [{ label: 'flat' }, { label: 'by weight' }],
          recommendation: 'flat',
        });
        await act({
          action: 'silent',
          thread: message().thread,
          message: message().message,
          reason: 'test',
        });
      },
    );
    expect(opened.isError, JSON.stringify(opened)).toBe(false);
    expect(code(moved)).toBe('CASE_NOT_YOURS_TO_MOVE');
  });
});

describe('wait holds to its bound and answers that nothing came', () => {
  it('returns timedOut with no message past `after` once the bound passes, and at once for one already there', async () => {
    const actor = { userId: w.ownerId, agency: null };
    const open = await cases('owner', {
      action: 'open',
      projectId: w.projectId,
      title: 'A quiet case',
      as: 'master',
      message: 'First.',
      seats: [{ role: 'room_agent' }],
    });
    const id = viewOf(open.json).id;
    const started = Date.now();
    const quiet = await waitInCase(actor, id, 1, { timeoutMs: 600, pollMs: 100 });
    expect(quiet.ok && quiet.value).toMatchObject({ arrived: false, timedOut: true });
    expect(Date.now() - started).toBeGreaterThanOrEqual(600);
    const there = await waitInCase(actor, id, 0, { timeoutMs: 600, pollMs: 100 });
    expect(there.ok && there.value).toMatchObject({ arrived: true, timedOut: false });
    const gone = await waitInCase(actor, '00000000-0000-4000-8000-000000000000', 0, {
      timeoutMs: 100,
    });
    expect(gone.ok).toBe(false);
  });
});
