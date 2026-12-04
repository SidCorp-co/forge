/**
 * @direct-test-of packages/core/src/support/master-ask.ts
 * @direct-test-of packages/core/src/support/master-ask-routes.ts
 * @direct-test-of packages/core/src/support/shared-picture.ts
 * @direct-test-of packages/core/src/db/schema-support-asks.ts
 * @direct-test-of packages/core/src/support/turn-retry.ts
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // the bot's token and the product API's credential are sealed in the integration vault
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { withKernelMarker } from '../../src/db/kernel-marker.js';
import { api } from '../helpers/api.js';
import { createTestFeedback, createTestIssue, rows } from '../helpers/factories.js';
import { refusalCodes, SupportWorld } from '../helpers/support-world.js';
import { inUntrustedFrame } from '../helpers/untrusted-frame.js';

// ISS-1243 (owner, 2026-11-15). Item 14: a room agent asks its master in its turn, and the answer
// comes back into the same session, which answers the person itself; nothing is relayed and nothing
// is posted beside it. Item 21: the ask wakes the master at once (an outbox event the master wake
// consumes) and its wait is recorded, a breach shown past the bound. Item 20: the agent reads what
// the masters hold for its thread and asker; the master reads the agent's open threads.

const w = new SupportWorld();
let slug = '';

beforeAll(async () => {
  await w.start();
  await w.bind();
  slug = String(
    (
      await rows<{ slug: string }>(sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`)
    )[0]?.slug,
  );
}, 120_000);

afterAll(() => w.stop());

type Out = Record<string, unknown>;
type Body = Record<string, unknown>;

/** `alice` writes `text`; the session runs `ask` on it once, and keeps every forge note it is handed. */
async function sessionDoes(
  text: string,
  ask: (thread: string) => Out,
  thread?: string,
): Promise<{ thread: string; out: Out; notes: { thread: string; text: string }[] }> {
  await w.settleWarm();
  let out: Out | null = null;
  const notes: { thread: string; text: string }[] = [];
  w.box.model = async (turn, act) => {
    for (const m of turn.messages) {
      if (m.from === 'forge') {
        notes.push({ thread: m.thread, text: m.text });
        continue;
      }
      if (typeof m.from === 'string' || out || !m.text.includes(text)) continue;
      out = await act(ask(m.thread));
    }
  };
  const said = await w.chat.say(w.chat.alice, text, thread);
  await expect.poll(() => out, { timeout: 15_000 }).not.toBeNull();
  return { thread: thread ?? said, out: out as unknown as Out, notes };
}

const asksOf = async (state?: 'all') =>
  api(
    w.owner,
    'GET',
    `/api/projects/${w.projectId}/support/master-asks${state ? `?state=${state}` : ''}`,
  );

describe('ISS-1243: a room agent asks its master in its turn', () => {
  it('records the ask, wakes the master, measures the wait, and hands the answer back into the same thread', async () => {
    const question = 'Is the size-M large print rule for MangoTee live on production?';
    const { thread, out, notes } = await sessionDoes('Size M in to đã xong chưa?', (t) => ({
      action: 'ask_master',
      thread: t,
      question,
    }));
    expect(out, JSON.stringify(out)).toMatchObject({ asked: true, project: slug });
    const askId = String(out.ask);
    // ISS-1457, ISS-1475: the ask's own teaching is a reaction and silence, so the answer's reply is
    // the only message that carries the answer (two replies in other words read as a double)
    expect(String(out.next)).toContain(
      "react to the asker's message with support.react and post nothing",
    );
    expect(String(out.next)).not.toContain('in hand');
    expect(String(out.next)).not.toContain('answer what you can');

    // the ask wakes the master: its event is on the outbox for the master wake to consume
    const events = await rows<{ payload: Body }>(
      sql`SELECT payload FROM pipeline_outbox WHERE type = 'support.masterAsked'
           AND payload->>'askId' = ${askId}`,
    );
    expect(events.map((e) => e.payload)).toEqual([
      { askId, projectId: w.projectId, roomId: expect.any(String), thread },
    ]);

    // the master reads it waiting, within the bound
    const open = await asksOf();
    expect(open.status, JSON.stringify(open.body)).toBe(200);
    expect(open.body).toMatchObject({ boundMinutes: 10, waiting: 1, breached: 0 });
    expect((open.body as { asks: Body[] }).asks).toEqual([
      expect.objectContaining({ id: askId, thread, question, answer: null, breached: false }),
    ]);

    // and the agent's open thread, a person waiting on it and the ask open there
    const threads = await api(w.owner, 'GET', `/api/projects/${w.projectId}/support/agent-threads`);
    expect(threads.status).toBe(200);
    expect((threads.body as { threads: Body[] }).threads).toContainEqual(
      expect.objectContaining({ thread, asker: 'alice', awaitingReply: true, openAsks: 1 }),
    );

    // past the bound it reads as a breach, on the ask and in the count
    await db.execute(
      sql`UPDATE support_master_asks SET asked_at = now() - interval '11 minutes' WHERE id = ${askId}::uuid`,
    );
    const late = await asksOf();
    expect(late.body).toMatchObject({ waiting: 1, breached: 1 });

    // the master answers: the answer is handed into the same thread for the session, and nothing posted
    const answer = 'Not yet: ISS-12 is being built and lands today.';
    const answered = await api(
      w.owner,
      'POST',
      `/api/projects/${w.projectId}/support/master-asks/${askId}/answer`,
      { answer },
    );
    expect(answered.status, JSON.stringify(answered.body)).toBe(200);
    expect(answered.body).toMatchObject({ id: askId, answer, breached: true });
    expect(Number((answered.body as Body).waitedMs)).toBeGreaterThan(10 * 60_000);
    await expect
      .poll(() => notes.some((n) => n.thread === thread && n.text.includes(answer)), {
        timeout: 15_000,
      })
      .toBe(true);
    // ISS-1425: the master's answer reaches the turn inside the untrusted frame
    const handed = notes.find((n) => n.thread === thread && n.text.includes(answer));
    expect(inUntrustedFrame(handed?.text ?? '', answer)).toBe(true);
    // ISS-1457: the reply to the answer says only what it adds to the holding line already posted
    expect(handed?.text).toContain('say in one short follow-up only what it changes');
    expect(handed?.text).toContain('support.silent');
    expect(await w.linesIn(thread)).toEqual([]);
    expect((await asksOf()).body).toMatchObject({ waiting: 0, breached: 0 });
    expect((await asksOf('all')).body).toMatchObject({ waiting: 0, breached: 1 });

    // answered once: a second answer, an unknown ask and a stranger are each refused by name
    const again = await api(
      w.owner,
      'POST',
      `/api/projects/${w.projectId}/support/master-asks/${askId}/answer`,
      { answer: 'Again' },
    );
    expect(again.status).toBe(409);
    expect(refusalCodes(again.body as Out)).toEqual(['SUPPORT_MASTER_ASK_ANSWERED']);
    const unknown = await api(
      w.owner,
      'POST',
      `/api/projects/${w.projectId}/support/master-asks/${randomUUID()}/answer`,
      { answer },
    );
    expect(unknown.status).toBe(404);
    expect(refusalCodes(unknown.body as Out)).toEqual(['SUPPORT_MASTER_ASK_UNKNOWN']);
    const stranger = await api(
      w.stranger,
      'POST',
      `/api/projects/${w.projectId}/support/master-asks/${askId}/answer`,
      { answer },
    );
    expect(stranger.status).toBe(403);
  });

  it('refuses, by name, an ask of a project the room does not follow', async () => {
    const { thread, out } = await sessionDoes('Hỏi giúp bên kho', (t) => ({
      action: 'ask_master',
      thread: t,
      question: 'Where is the stock sync?',
      project: 'no-such-project',
    }));
    expect(refusalCodes(out), JSON.stringify(out)).toEqual(['OPS_OUT_OF_SCOPE']);
    expect(await rows(sql`SELECT 1 FROM support_master_asks WHERE thread = ${thread}`)).toEqual([]);
  });

  it('reads what the masters hold for the thread and its asker: items, issues, step, ETA, landing, asks', async () => {
    // a thread of alice's with an item filed from it, carried by one issue in build and one landed
    const first = await sessionDoes('Đơn RIV-1 lỗi in', (t) => ({ action: 'thread', thread: t }));
    const thread = first.thread;
    const [room] = await rows<{ id: string }>(
      sql`SELECT room_id AS id FROM support_actions WHERE thread = ${thread} LIMIT 1`,
    );
    const building = await createTestIssue(w.projectId, w.ownerId, 9101, {
      status: 'in_progress',
      createdAt: new Date(),
    });
    const landed = await createTestIssue(w.projectId, w.ownerId, 9102, {
      status: 'open',
      createdAt: new Date(),
    });
    await db.execute(
      sql`INSERT INTO issue_work_state (issue_id, step, step_started_at) VALUES (${building.id}::uuid, 'build', now())`,
    );
    await withKernelMarker(db, (tx) =>
      tx.execute(
        sql`UPDATE issues SET status = 'awaiting_release', merged_at = now(),
              merged_commit_sha = ${'a'.repeat(40)}, merged_target = 'dev' WHERE id = ${landed.id}::uuid`,
      ),
    );
    await createTestFeedback(w.projectId, w.ownerId, 9101, [building.id, landed.id]);
    await db.execute(sql`
      INSERT INTO support_feedback_links (feedback_id, room_id, project_id, thread, last_phase)
      SELECT id, ${room?.id}::uuid, ${w.projectId}::uuid, ${thread}, 'triaged'
        FROM feedback WHERE project_id = ${w.projectId}::uuid AND fb_seq = 9101`);

    const { out } = await sessionDoes(
      'Vậy khi nào xong?',
      (t) => ({ action: 'in_flight', thread: t }),
      thread,
    );
    expect(out, JSON.stringify(out)).toMatchObject({
      thread,
      asker: { key: w.chat.alice.userId, label: 'alice' },
      promises: [],
      asks: [],
    });
    const [item] = out.items as Body[];
    expect(item).toMatchObject({ thread, feedback: 'FB-9101', project: slug, phase: 'triaged' });
    const issues = item?.issues as Body[];
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'ISS-9101',
        status: 'in_progress',
        step: 'build',
        landed: null,
        eta: expect.objectContaining({ says: expect.any(String) }),
      }),
      expect.objectContaining({
        key: 'ISS-9102',
        status: 'awaiting_release',
        landed: expect.objectContaining({ commit: 'a'.repeat(40), target: 'dev' }),
      }),
    ]);
    // an ETA is never a date the forecast does not hold
    const eta = issues[0]?.eta as Body;
    // the forecast was read (the composition root hands it in), and an ETA is never a date it does not hold
    expect(eta.says).not.toBe('no forecast was read for it');
    if (eta.likelyBy === null) expect(String(eta.says)).toMatch(/^no date: /);
    expect(await w.linesIn(thread)).toEqual([]);
  });
});

describe('ISS-1483: a room agent works a case with its master', () => {
  // judge dev.857 c2: a new need in a long thread read as round 30 of an old case; the agent declares
  // the opening, core guesses nothing
  it('counts rounds from the latest ask the agent opened as a new case', async () => {
    const first = await sessionDoes('Một nhu cầu', (t) => ({
      action: 'ask_master',
      thread: t,
      question: 'Why is the first thing failing?',
    }));
    expect(first.out).toMatchObject({ round: 1 });
    const follow = await sessionDoes(
      'Vẫn vậy',
      (t) => ({ action: 'ask_master', thread: t, question: 'Is it the same cause?' }),
      first.thread,
    );
    expect(follow.out).toMatchObject({ round: 2 });
    const other = await sessionDoes(
      'Một việc khác hẳn',
      (t) => ({
        action: 'ask_master',
        thread: t,
        question: 'A different need: can the report be exported?',
        newCase: true,
      }),
      first.thread,
    );
    expect(other.out).toMatchObject({ round: 1 });
    const after = await sessionDoes(
      'Và nữa',
      (t) => ({ action: 'ask_master', thread: t, question: 'Which format?' }),
      first.thread,
    );
    expect(after.out).toMatchObject({ round: 2 });
    const all = await asksOf('all');
    const asks = (all.body as { asks: Body[] }).asks.filter((a) => a.thread === first.thread);
    expect(asks.map((a) => a.round).sort()).toEqual([1, 1, 2, 2]);
  });

  // ISS-1483 (owner, 2026-11-28): the agent owns a case and asks again until the problem and a solution
  // are both named; the thread's asks in order are the case, each carrying what the agent held of it
  it("keeps a thread's asks as one case: problem and solution as held, the round, and an answer that is not yet the reply", async () => {
    const first = await sessionDoes('Mapping không cho chọn option set', (t) => ({
      action: 'ask_master',
      thread: t,
      question: 'Why does the mapping screen not offer the option set?',
      problem: 'the option set is missing from the mapping list',
    }));
    expect(first.out, JSON.stringify(first.out)).toMatchObject({ asked: true, round: 1 });
    expect(String(first.out.next)).toContain('round 1 of this case');
    const one = String(first.out.ask);
    const partial = await api(
      w.owner,
      'POST',
      `/api/projects/${w.projectId}/support/master-asks/${one}/answer`,
      { answer: 'The list reads the legacy set only; I have not found why yours is absent.' },
    );
    expect(partial.status, JSON.stringify(partial.body)).toBe(200);

    const second = await sessionDoes(
      'Em thử lại vẫn không thấy',
      (t) => ({
        action: 'ask_master',
        thread: t,
        question: 'Is the set archived?',
        problem: 'the option set is missing from the mapping list',
        solution: 'unarchive the set',
      }),
      first.thread,
    );
    expect(second.out).toMatchObject({ asked: true, round: 2 });
    const two = String(second.out.ask);

    const all = await asksOf('all');
    const asks = (all.body as { asks: Body[] }).asks.filter((a) => a.thread === first.thread);
    expect(asks.map((a) => [a.id, a.round, a.problem, a.solution])).toEqual(
      expect.arrayContaining([
        [two, 2, 'the option set is missing from the mapping list', 'unarchive the set'],
        [one, 1, 'the option set is missing from the mapping list', null],
      ]),
    );

    // the answer is what the agent learns, held against the case: not yet a reply, never whose it was
    const answered = await api(
      w.owner,
      'POST',
      `/api/projects/${w.projectId}/support/master-asks/${two}/answer`,
      { answer: 'Archived on 20/11; unarchiving is safe.' },
    );
    expect(answered.status, JSON.stringify(answered.body)).toBe(200);
    expect(answered.body).toMatchObject({ round: 2, solution: 'unarchive the set' });
    await expect
      .poll(() => second.notes.some((n) => n.text.includes('Archived on 20/11')), {
        timeout: 15_000,
      })
      .toBe(true);
    const note = second.notes.find((n) => n.text.includes('Archived on 20/11'))?.text ?? '';
    expect(note).toContain('not yet a reply');
    expect(note).toContain('does the case now name the problem and a solution');
    expect(note).toContain(
      'speak as one team: never name a master, a run, a tool or a hand-off as the cause or as who is late, never blame, apologise once at most',
    );
    expect(note).not.toContain('is his read');
  });
});

describe("ISS-1301: a master's answer is handed to the room's session once", () => {
  // ISS-1301 (FB-723, Forge-Communicate 2026-11-18 03:33-03:35Z): a turn that took a master's
  // answer and posted nothing left it unanswered, and it was handed again twice more, the same
  // answer each time saying answer the person now
  it("hands a master's answer to the session once, though the turn that took it posts nothing, and still hands a person's message again", async () => {
    const { thread, out } = await sessionDoes('Release 0.26.0 lên đi nhé', (t) => ({
      action: 'ask_master',
      thread: t,
      question: 'The release decider approves 0.26.0: record it and deploy?',
    }));
    const askId = String(out.ask);
    await w.settleWarm();
    // each turn from here completes and says nothing for what it was handed
    w.box.idleTurnsAct = false;
    const handed: string[] = [];
    w.box.model = async (turn) => {
      for (const m of turn.messages) {
        if (m.thread !== thread) continue;
        handed.push(m.from === 'forge' ? 'answer' : String(m.message));
      }
    };
    try {
      const answered = await api(
        w.owner,
        'POST',
        `/api/projects/${w.projectId}/support/master-asks/${askId}/answer`,
        { answer: 'Recorded; 0.26.0 deploys to production now.' },
      );
      expect(answered.status, JSON.stringify(answered.body)).toBe(200);
      await expect.poll(() => handed.length, { timeout: 15_000 }).toBe(1);
      await w.settleWarm();
      // past the first retry's 5 s back-off: [ANSWER_HANDED_AGAIN] before the fix
      await new Promise((r) => setTimeout(r, 7_000));
      await w.settleWarm();
      expect(handed).toEqual(['answer']);
      const retried = await rows<{ n: number }>(sql`
        SELECT count(*)::int AS n FROM support_actions
         WHERE thread = ${thread} AND tool IN ('turn_retry', 'turn_unanswered')`);
      expect(retried[0]?.n).toBe(0);

      // a person's message the next turn leaves unanswered still waits again (ISS-977, ISS-1007)
      const id = await w.chat.say(w.chat.alice, 'Bao giờ lên production?', thread);
      await expect.poll(() => handed.length, { timeout: 60_000, interval: 200 }).toBe(4);
      await expect
        .poll(
          async () =>
            (
              await rows(sql`SELECT 1 FROM support_actions
                WHERE thread = ${thread} AND tool = 'turn_unanswered'`)
            ).length,
          { timeout: 15_000 },
        )
        .toBe(1);
      await w.settleWarm();
      expect(handed).toEqual(['answer', id, id, id]);
    } finally {
      w.box.idleTurnsAct = true;
    }
  }, 120_000);
});

describe('ISS-1553: a master corrects an answered ask', () => {
  it('ISS-1553: a master corrects an answered ask on the same ask, and the same agent is handed it', async () => {
    const { thread, out, notes } = await sessionDoes('Nhà cung cấp PGPrints gắn bên nào?', (t) => ({
      action: 'ask_master',
      thread: t,
      question: 'Which brands is the PGPrints supplier attached to?',
    }));
    const askId = String(out.ask);
    const base = `/api/projects/${w.projectId}/support/master-asks/${askId}`;
    const first = 'PGPrints is attached on Brand A only.';
    const fix =
      'Corrected, read on both brands and on stg: on Brand B it is not attached to a service.';

    // a follow-up on an ask still waiting is refused by name: the answer door takes the first answer
    const early = await api(w.owner, 'POST', `${base}/follow-up`, { answer: fix });
    expect(early.status).toBe(409);
    expect(refusalCodes(early.body as Out)).toEqual(['SUPPORT_MASTER_ASK_NOT_ANSWERED']);

    expect((await api(w.owner, 'POST', `${base}/answer`, { answer: first })).status).toBe(200);
    await expect
      .poll(() => notes.some((n) => n.thread === thread && n.text.includes(first)), {
        timeout: 15_000,
      })
      .toBe(true);

    // the second answer is still refused, and its refusal names the way to correct
    const again = await api(w.owner, 'POST', `${base}/answer`, { answer: fix });
    expect(refusalCodes(again.body as Out)).toEqual(['SUPPORT_MASTER_ASK_ANSWERED']);
    expect(JSON.stringify(again.body)).toContain(`${base.slice(base.indexOf('/api'))}/follow-up`);

    // the follow-up is accepted, numbered, and reaches the same thread beside the first answer
    const followed = await api(w.owner, 'POST', `${base}/follow-up`, { answer: fix });
    expect(followed.status, JSON.stringify(followed.body)).toBe(200);
    expect(followed.body).toMatchObject({ id: askId, thread, followUp: 1, answer: first });
    await expect
      .poll(() => notes.some((n) => n.thread === thread && n.text.includes(fix)), {
        timeout: 15_000,
      })
      .toBe(true);
    const handed = notes.find((n) => n.thread === thread && n.text.includes(fix));
    expect(inUntrustedFrame(handed?.text ?? '', fix)).toBe(true);
    expect(handed?.text).toContain('Your ask has a follow-up');
    expect(handed?.text).toContain(first);
    expect(await w.linesIn(thread)).toEqual([]);
    const second = await api(w.owner, 'POST', `${base}/follow-up`, { answer: `${fix} Again.` });
    expect(second.body).toMatchObject({ followUp: 2 });

    // wrong input and a stranger are refused by name
    const unknown = await api(
      w.owner,
      'POST',
      `/api/projects/${w.projectId}/support/master-asks/${randomUUID()}/follow-up`,
      { answer: fix },
    );
    expect(unknown.status).toBe(404);
    expect(refusalCodes(unknown.body as Out)).toEqual(['SUPPORT_MASTER_ASK_UNKNOWN']);
    expect((await api(w.owner, 'POST', `${base}/follow-up`, { answer: '' })).status).toBe(400);
    expect((await api(w.owner, 'POST', `${base}/follow-up`, { answer: fix, x: 1 })).status).toBe(
      400,
    );
    expect((await api(w.stranger, 'POST', `${base}/follow-up`, { answer: fix })).status).toBe(403);
  });
});
