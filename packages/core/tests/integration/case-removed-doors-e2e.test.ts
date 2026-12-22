import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { api, userToken } from '../helpers/api.js';
import { rows } from '../helpers/factories.js';
import { AgentWorld } from '../helpers/support-agent-world.js';
import { code } from '../helpers/support-channel.js';

// @direct-test-of packages/core/src/support/removed-doors.ts
// @direct-test-of packages/core/src/support/session-routes.ts
// @direct-test-of packages/core/src/support/case-act.ts
// @direct-test-of packages/core/src/support/owner-ask.ts
// @direct-test-of packages/core/src/support/agent-threads.ts
//
// ISS-1536 phase 5 (REQ-110): an ask of a master, a raise of an owed item to the owner and the
// in-flight read are faces of the case, and the old doors are gone. A call of one is refused by name,
// naming the case door; the room agent's ask goes through the case door and the master's answer returns
// into the case; the owner is asked only for a case that waits on him.

const w = new AgentWorld();
let owner = '';
type Json = Record<string, unknown>;

beforeAll(async () => {
  await w.openAgent();
  owner = await userToken(w.ownerId);
}, 120_000);

afterAll(() => w.stop());

const refusalDetail = (out: Json | undefined): string =>
  String(((out?.error as Json | undefined)?.detail as string | undefined) ?? JSON.stringify(out));

describe('an act the case door replaced is refused by name, naming the case door', () => {
  for (const [action, names] of [
    ['ask_master', 'support.case_say { title, body, thread, waitOn'],
    ['raise_owed', 'support.ask_owner { thread, question, case }'],
    ['in_flight', 'support.case_read'],
  ] as const) {
    it(`${action}`, async () => {
      let out: Json = {};
      await w.hear(
        () => w.stand.say(w.stand.alice, `@babo please ${action}`),
        async (_t, act, message) => {
          out = await act({ action, thread: message().thread, question: 'why?', text: 'x' });
        },
      );
      expect(code(out), JSON.stringify(out)).toBe('SUPPORT_DOOR_REMOVED');
      expect(refusalDetail(out)).toContain(names);
      expect(refusalDetail(out)).toContain('Nothing was done');
    });
  }

  it('the session twins and the master doors of the old asks answer the same refusal and write nothing', async () => {
    const before = await rows<{ n: number }>(sql`SELECT count(*)::int AS n FROM cases`);
    const base = `/api/projects/${w.projectId}/support`;
    const calls: ['GET' | 'POST', string, string, Json | undefined][] = [
      ['POST', `${base}/session/master-asks`, 'ask of its master', { thread: 't', question: 'q' }],
      ['POST', `${base}/session/owed-raises`, 'raise of an owed item', { thread: 't', text: 'q' }],
      ['POST', `${base}/session/in-flight`, 'in-flight read', { thread: 't' }],
      ['GET', `${base}/master-asks`, 'list of a master', undefined],
      [
        'POST',
        `${base}/master-asks/00000000-0000-4000-8000-000000000000/answer`,
        'answer to an ask',
        { answer: 'a' },
      ],
      [
        'POST',
        `${base}/master-asks/00000000-0000-4000-8000-000000000000/follow-up`,
        'follow-up on an answered ask',
        { answer: 'a' },
      ],
    ];
    for (const [method, path, what, body] of calls) {
      const res = await api(owner, method, path, body);
      expect(res.status, `${method} ${path}`).toBe(404);
      expect(JSON.stringify(res.body), `${method} ${path}`).toContain('SUPPORT_DOOR_REMOVED');
      expect(JSON.stringify(res.body), `${method} ${path}`).toContain(what);
      expect(JSON.stringify(res.body), `${method} ${path}`).toContain(
        'POST /api/cases/:caseId/messages',
      );
    }
    expect(await rows<{ n: number }>(sql`SELECT count(*)::int AS n FROM cases`)).toEqual(before);
  });
});

describe('the room agent’s ask of a master lands in a case, and the answer returns into it', () => {
  it('opens a case waiting on the master from the thread, wakes its seat once, and reads the master’s answer by case_wait', async () => {
    let opened: Json = {};
    let waited: Json = {};
    let thread = '';
    await w.hear(
      () => w.stand.say(w.stand.alice, '@babo is the size-M print rule live on production?'),
      async (_t, act, message) => {
        thread = message().thread;
        opened = await act({
          action: 'case_say',
          thread,
          title: 'Size-M print rule on production',
          body: `In thread ${thread}: is the size-M large print rule live on production?`,
          waitOn: { role: 'master' },
        });
        const id = String(opened.id);
        // the master answers through the one case door, as its seat, handing the case back to the agent
        const said = await api(owner, 'POST', `/api/cases/${id}/messages`, {
          as: 'master',
          body: 'Not yet: ISS-12 is being built and lands today.',
          waitOn: { role: 'room_agent' },
        });
        expect(said.status, JSON.stringify(said.body)).toBe(200);
        waited = await act({ action: 'case_wait', case: id, after: 1 });
      },
    );
    expect(opened.isError, JSON.stringify(opened)).toBe(false);
    expect(opened).toMatchObject({ state: 'waiting', waitingOn: { role: 'master' } });
    const id = String(opened.id);
    // the answer is in the case the agent holds, read by the wait it made
    expect(waited).toMatchObject({ arrived: true });
    expect(JSON.stringify(waited)).toContain('Not yet: ISS-12 is being built and lands today.');
    // the master's seat was woken once for the wait made on it, on the case, never by an ask record
    const woken = await rows<{ payload: Json }>(
      sql`SELECT payload FROM pipeline_outbox WHERE type = 'case.seatWoken' AND payload->>'caseId' = ${id}`,
    );
    expect(woken.map((e) => (e.payload.seat as Json).role).filter((r) => r === 'master')).toEqual([
      'master',
    ]);
    expect(
      await rows(sql`SELECT 1 FROM pipeline_outbox WHERE type = 'support.masterAsked'`),
    ).toEqual([]);
    // the thread keeps the agent's hand-on, which the reply audit reads as an act that landed
    const handed = await rows<{ output: Json }>(
      sql`SELECT output FROM support_actions WHERE thread = ${thread} AND kind = 'operation' AND tool = 'case_say'`,
    );
    expect(handed.map((h) => h.output.case)).toEqual([id]);
    // the case is internal: nothing of it reached the room
    expect(w.threadLines(w.stand.rid, thread)).toEqual([]);
    // the master reads the open threads of its rooms with no ask beside them
    const threads = await api(owner, 'GET', `/api/projects/${w.projectId}/support/agent-threads`);
    expect(threads.status).toBe(200);
    expect(JSON.stringify(threads.body)).not.toContain('openAsks');
  });
});

describe('the owner is asked only through a case that waits on him', () => {
  it('refuses the retired ask_owner act by name, naming case_say, and posts nothing', async () => {
    const before = w.stand.linesIn('D-alice').length + w.stand.linesIn(w.stand.rid).length;
    let out: Json = {};
    await w.hear(
      () => w.stand.say(w.stand.bob, 'can the owner decide the export format?'),
      async (_t, act, message) => {
        out = await act({
          action: 'ask_owner',
          thread: message().thread,
          question: 'CSV or XLSX for the export? I recommend CSV.',
        });
      },
    );
    expect(code(out), JSON.stringify(out)).toBe('SUPPORT_OWNER_NOT_NAMED');
    expect(refusalDetail(out)).toContain('waitOn: { role: owner }');
    expect(w.stand.linesIn('D-alice').length + w.stand.linesIn(w.stand.rid).length).toBe(before);
    expect(
      await rows(
        sql`SELECT 1 FROM support_actions WHERE kind = 'routed' AND tool = 'ask_owner' AND input ->> 'question' LIKE 'CSV or XLSX%'`,
      ),
    ).toEqual([]);
  });
});
