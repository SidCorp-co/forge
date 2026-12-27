import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { sql } from 'drizzle-orm';
import { wakeDueFollowUps } from '../../src/cases/index.js';
import { caseMeasuresOf } from '../../src/cases/measures.js';
import { mintPat } from '../../src/credentials/pat.js';
import { PAT_GRANT_EPOCH } from '../../src/credentials/pat-permissions.js';
import { forgeCasesTool } from '../../src/product-door/cases-tool.js';
import { api, userToken } from '../helpers/api.js';
import { addProjectMember, createTestUser, rows } from '../helpers/factories.js';
import { AgentWorld } from '../helpers/support-agent-world.js';
import { code } from '../helpers/support-channel.js';

// @direct-test-of packages/core/src/cases/rules.ts
// @direct-test-of packages/core/src/cases/service.ts
// @direct-test-of packages/core/src/product-door/cases-tool.ts
//
// ISS-2282: a master put its own case into a wait on the owner, the premise then proved false, and
// nothing but the owner could clear it, so the follow-up nagged him for a question nobody asked.

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new AgentWorld();
let master = '';
let memberId = '';

beforeAll(async () => {
  await w.openAgent();
  const member = await createTestUser({ verified: true });
  await addProjectMember(w.projectId, member.id, 'member');
  memberId = member.id;
  master = await userToken(member.id);
}, 120_000);

afterAll(() => w.stop());

const at = new Date(Date.now() + 3_600_000);
const later = new Date(at.getTime() + 60_000);
const withdraw = {
  reason: 'The premise was false: the export was never broken.',
  evidence: 'ISS-41',
};

async function openWaiting() {
  const opened = await api(w.owner, 'POST', `/api/projects/${w.projectId}/cases`, {
    title: 'Mail export fix',
    as: 'master',
    message: 'The mail export drops a column.',
    seats: [{ role: 'owner' }, { role: 'room_agent' }],
  });
  expect(opened.status, JSON.stringify(opened.body)).toBe(201);
  const id = String(opened.body.id);
  const waited = await api(master, 'POST', `/api/cases/${id}/messages`, {
    as: 'master',
    body: 'Ship the mail fix or hold it?',
    waitOn: { role: 'owner' },
    options: [{ label: 'Ship it' }, { label: 'Hold it' }],
    recommendation: 'Ship it',
    followUpAt: at.toISOString(),
  });
  expect(waited.status, JSON.stringify(waited.body)).toBe(200);
  return id;
}

const say = (id: string, as: string, extra: Record<string, unknown>) =>
  api(as === 'owner' ? w.owner : master, 'POST', `/api/cases/${id}/messages`, {
    as,
    body: 'Taking this back.',
    ...extra,
  });

const wokenByFollowUp = async (id: string) =>
  (
    await rows(
      sql`SELECT follow_up_woken_at FROM cases WHERE id = ${id} AND follow_up_woken_at IS NOT NULL`,
    )
  ).length;

describe('a seat withdraws the wait it raised', () => {
  it('clears the wait and its follow-up, logs `withdrawn` and no follow-up fires at its time', async () => {
    const id = await openWaiting();
    const res = await say(id, 'master', { withdraw });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({
      state: 'waiting',
      waitingOn: { role: 'master' },
      followUpAt: null,
      outcome: null,
    });
    const last = (res.body.log as Record<string, unknown>[]).at(-1);
    expect(last).toMatchObject({
      move: 'withdrawn',
      by: { role: 'master' },
      reason: withdraw.reason,
      evidence: withdraw.evidence,
    });
    await wakeDueFollowUps(later);
    expect(await wokenByFollowUp(id)).toBe(0);
    const again = await say(id, 'master', { withdraw });
    expect(code(again.body)).toBe('CASE_WITHDRAW_NO_WAIT');
  });

  it("refuses another seat's withdraw by name, saying who raised the wait", async () => {
    const id = await openWaiting();
    const res = await say(id, 'room_agent', { withdraw });
    expect(code(res.body), JSON.stringify(res.body)).toBe('CASE_WITHDRAW_NOT_RAISER');
    expect(JSON.stringify(res.body)).toContain(`master of project ${w.projectId}`);
    const owners = await say(id, 'owner', { withdraw });
    expect(code(owners.body)).toBe('CASE_WITHDRAW_NOT_RAISER');
  });

  it('refuses a withdraw with no evidence or no reason', async () => {
    const id = await openWaiting();
    const noEvidence = await say(id, 'master', { withdraw: { reason: withdraw.reason } });
    expect(code(noEvidence.body), JSON.stringify(noEvidence.body)).toBe(
      'CASE_WITHDRAW_EVIDENCE_REQUIRED',
    );
    const noReason = await say(id, 'master', { withdraw: { evidence: withdraw.evidence } });
    expect(code(noReason.body)).toBe('CASE_WITHDRAW_REASON_REQUIRED');
    const both = await say(id, 'master', { withdraw, resolve: { outcome: 'x' } });
    expect(code(both.body)).toBe('CASE_MOVE_CONFLICT');
  });

  it("takes the card's own taught example on the MCP door, from the raising master", async () => {
    const id = await openWaiting();
    const example = forgeCasesTool({} as never).cards?.say?.example as Record<string, unknown>;
    expect(example.withdraw, 'the say card teaches withdraw').toBeDefined();
    const token = (
      await mintPat({
        permissions: ['*'],
        userId: memberId,
        name: 'mcp-master',
        projectIds: [w.projectId],
        grantEpoch: PAT_GRANT_EPOCH,
      })
    ).plaintext;
    const res = await api(
      token,
      'POST',
      '/mcp',
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'forge_cases', arguments: { action: 'say', ...example, caseId: id } },
      },
      { accept: 'application/json, text/event-stream' },
    );
    const result = res.body.result as { content: { text: string }[]; isError?: boolean };
    expect(result?.isError, JSON.stringify(res.body)).not.toBe(true);
    expect(JSON.parse(result.content[0]?.text ?? '{}')).toMatchObject({
      waitingOn: { role: 'master' },
    });
  });

  it('tells the raiser, refused a plain move on its own wait, to withdraw it', async () => {
    const id = await openWaiting();
    const res = await say(id, 'master', { resolve: { outcome: 'Not needed after all.' } });
    expect(code(res.body)).toBe('CASE_NOT_YOURS_TO_MOVE');
    expect(JSON.stringify(res.body)).toContain('withdraw { reason, evidence }');
  });

  it('refuses a withdraw of a wait the owner already answered', async () => {
    const id = await openWaiting();
    expect((await say(id, 'owner', {})).status).toBe(200);
    const res = await say(id, 'master', { withdraw });
    expect(code(res.body), JSON.stringify(res.body)).toBe('CASE_WITHDRAW_NO_WAIT');
  });
});

describe('a withdrawn escalation is never counted as answered by the owner', () => {
  it('leaves his later message out of the answered escalations', () => {
    const t = (n: number) => new Date(Date.UTC(2026, 11, 1, n));
    const entry = (seq: number, role: string, move: string, hasOptions = false) => ({
      seq,
      role,
      move,
      hasOptions,
      at: t(seq),
    });
    const log = [
      entry(1, 'master', 'wait', true),
      entry(2, 'master', 'withdrawn'),
      entry(3, 'owner', 'say'),
    ];
    expect(caseMeasuresOf(new Map([['c', log]]), t(0), t(10)).escalationsAnswered).toBe(0);
  });
});
