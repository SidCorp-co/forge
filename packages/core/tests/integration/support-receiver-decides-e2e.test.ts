import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { roomMessagesOwed } from '../../src/support/master-voice-owed.js';
import { receiveOwed } from '../../src/support/receiver.js';
import { addProjectMember, createTestProject, rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { placeEach, type ReceiverTurn, type TreeCall } from '../helpers/support-receiver-turn.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/receiver.ts
// @direct-test-of packages/core/src/support/receiver-turn.ts
// @direct-test-of packages/core/src/support/receiver-act.ts
// @direct-test-of packages/core/src/support/receiver-state.ts
// @direct-test-of packages/core/src/support/inbound.ts
// @direct-test-of packages/core/src/support/tree-facts.ts
// @direct-test-of packages/core/src/conversations/room-receiver.ts
// @direct-test-of packages/core/src/conversations/channel-scope.ts
// @direct-test-of packages/core/src/conversations/tree-ledgers.ts
//
// ISS-2111 (REQ-143): the room receiver decides by meaning what core once hard-coded. The receiver's model is
// scripted, so this proves the wiring (what it may decide, what core then does with the decision), never a
// model's judgement. Each case was run red on the code it replaces before it was run green.

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
let A: string;
let B: string;

const ok = (out: Record<string, unknown>) => expect(out.isError, JSON.stringify(out)).toBe(false);

/** The row of one chat message, once the room recorded it. */
async function rowOf(messageId: string): Promise<string> {
  await expect
    .poll(
      async () =>
        (
          await rows<{ id: string }>(
            sql`SELECT id FROM support_actions WHERE kind = 'message_in' AND external_id = ${messageId}`,
          )
        ).length,
      { timeout: 15_000 },
    )
    .toBe(1);
  const [row] = await rows<{ id: string }>(
    sql`SELECT id FROM support_actions WHERE kind = 'message_in' AND external_id = ${messageId}`,
  );
  return String(row?.id);
}

const placedState = async (messageId: string) =>
  (
    await rows<{ state: string }>(
      sql`SELECT output->'receiver'->>'state' AS state FROM support_actions WHERE external_id = ${messageId} AND kind = 'message_in'`,
    )
  )[0]?.state;

const wakes = async (row: string, project: string) =>
  (
    await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM pipeline_outbox WHERE type = 'roomAsk.asked' AND payload->>'askId' = ${row} AND payload->>'projectId' = ${project}`,
    )
  )[0]?.n;

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  A = w.projectId;
  const [home] = await rows<{ org_id: string; slug: string }>(
    sql`SELECT org_id, slug FROM projects WHERE id = ${A}::uuid`,
  );
  B = (await createTestProject(w.ownerId, { orgId: String(home?.org_id), name: 'Sid Desk' })).id;
  await db.execute(sql`UPDATE projects SET slug = 'sid-desk' WHERE id = ${B}::uuid`);
  await addProjectMember(B, w.ownerId, 'owner');
  await w.bindTarget({
    rids: [chat.rid],
    support: { readers: 'users' },
    masterVoice: { projects: [String(home?.slug), 'sid-desk'] },
  });
}, 120_000);

afterAll(() => w.stop());

describe('the receiver decides the project of each point', () => {
  it('places a message of room A about project B on B, and wakes B’s master, not A’s', async () => {
    let handedProjects: { id: string }[] = [];
    w.box.receiverModel = async (turn, tree) => {
      handedProjects = turn.projects;
      for (const m of turn.place) {
        ok(
          await tree(
            'place',
            {
              message: m.id,
              acts: [
                {
                  act: 'open',
                  kind: 'wait',
                  statement: 'The export button of the mobile app is broken; the agent owes a look',
                  project: B,
                },
              ],
            },
            undefined,
            m.thread,
          ),
        );
      }
    };
    const id = await chat.say(chat.bob, 'the export button is broken in the mobile app');
    const row = await rowOf(id);
    await expect.poll(() => placedState(id), { timeout: 20_000 }).toBe('placed');
    expect(handedProjects.map((p) => p.id).sort()).toEqual([A, B].sort());
    expect((await roomMessagesOwed(B)).map((m) => m.id)).toContain(row);
    expect((await roomMessagesOwed(A)).map((m) => m.id)).not.toContain(row);
    expect(await wakes(row, B)).toBe(1);
    expect(await wakes(row, A)).toBe(0);
    const [node] = await rows<{ project_id: string }>(
      sql`SELECT n.project_id FROM conversation_nodes n JOIN conversation_messages m ON m.id = n.born_message_id WHERE m.external_id = ${id}`,
    );
    expect(node?.project_id).toBe(B);
  });
});

describe('a message placed after it was handed on unplaced still wakes the master it was placed on (ISS-2043)', () => {
  it('wakes B’s master once when the late placement settles the failed row, never A’s', async () => {
    let row = '';
    w.box.receiverModel = async (turn, tree) => {
      const m = turn.place[0];
      ok(
        await tree(
          'place',
          {
            message: m?.id,
            acts: [
              {
                act: 'open',
                kind: 'wait',
                statement: 'The owner asks B’s master for the invoice export; it owes an answer',
                project: B,
              },
            ],
          },
          undefined,
          m?.thread,
        ),
      );
      // the wait ran out first: the row was handed on unplaced, and the placement arrived after
      await db.execute(
        sql`UPDATE support_actions SET output = jsonb_set(output, '{receiver,state}', '"failed"') WHERE kind = 'message_in' AND id = ${row}::uuid`,
      );
    };
    const id = await chat.say(chat.bob, 'the invoice export is missing, please look');
    row = await rowOf(id);
    await expect.poll(() => placedState(id), { timeout: 20_000 }).toBe('failed');
    expect(await wakes(row, B)).toBe(0);
    await receiveOwed();
    expect(await placedState(id)).toBe('placed');
    expect(await wakes(row, B)).toBe(1);
    expect(await wakes(row, A)).toBe(0);
    await receiveOwed();
    expect(await wakes(row, B)).toBe(1);
  });
});

describe('a reaction is the receiver’s call', () => {
  it('sets none on arrival, and the one the receiver asks for', async () => {
    w.box.receiverModel = placeEach;
    const quiet = await chat.say(chat.bob, 'thanks, that works');
    await expect.poll(() => placedState(quiet), { timeout: 20_000 }).toBe('placed');
    expect(chat.reactions.filter((r) => r.messageId === quiet)).toEqual([]);

    w.box.receiverModel = async (turn, tree: TreeCall) => {
      await placeEach(turn, tree);
      const m = turn.place[0];
      ok(
        await w.box.tool(turn.token, {
          action: 'react',
          thread: m?.thread,
          message: m?.message,
          emoji: 'hourglass_flowing_sand',
        }),
      );
    };
    const asked = await chat.say(chat.bob, 'please check the failed syncs');
    await expect.poll(() => placedState(asked), { timeout: 20_000 }).toBe('placed');
    expect(chat.reactions.filter((r) => r.messageId === asked)).toEqual([
      { messageId: asked, emoji: 'hourglass_flowing_sand' },
    ]);
    expect(chat.reactions.filter((r) => r.emoji === 'eyes')).toEqual([]);
  });
});

describe('one receiver session serves a channel', () => {
  it('resumes the same session for two threads of the room', async () => {
    const seen: ReceiverTurn[] = [];
    w.box.receiverModel = async (turn, tree) => {
      seen.push(turn);
      await placeEach(turn, tree);
    };
    const first = await chat.say(chat.bob, 'the first thread: where is my invoice?');
    await expect.poll(() => placedState(first), { timeout: 20_000 }).toBe('placed');
    const second = await chat.say(chat.bob, 'a second thread: can I change my address?');
    await expect.poll(() => placedState(second), { timeout: 20_000 }).toBe('placed');
    const [one, two] = seen.slice(-2) as [ReceiverTurn, ReceiverTurn];
    expect(one.thread).not.toBe(two.thread);
    expect(one.conversation).not.toBe(two.conversation);
    expect(two.claudeSessionId).toBe(
      one.claudeSessionId ?? `claude-receiver-${one.sessionId.slice(0, 8)}`,
    );
  });
});

describe('an ask never re-asks what a decision settled', () => {
  it('refuses it naming the decision, and takes an ask about anything else', async () => {
    let decision = '';
    let refused: Record<string, unknown> = {};
    let other: Record<string, unknown> = {};
    w.box.receiverModel = async (turn, tree) => {
      const m = turn.place[0];
      await placeEach(turn, tree);
      if (turn.text.includes('plan da3c16ef') && !decision) {
        const made = await tree('decision', {
          decidedBy: m?.person,
          subject: 'approve plan da3c16ef',
          kind: 'approval',
          statement: 'Lucy approved plan da3c16ef',
          evidence: [m?.id],
          basis: 'stated',
          project: turn.home,
        });
        ok(made);
        decision = String(made.id);
      } else if (decision) {
        refused = await tree('ask', {
          person: m?.person,
          subject: 'approve plan da3c16ef',
          statement: 'Could you approve plan da3c16ef?',
          project: turn.home,
        });
        other = await tree('ask', {
          person: m?.person,
          subject: 'which size chart',
          statement: 'Men or women size chart?',
          project: turn.home,
        });
      }
    };
    const thread = await chat.say(chat.bob, 'I approve plan da3c16ef');
    await expect.poll(() => decision, { timeout: 20_000 }).not.toBe('');
    await chat.say(chat.bob, 'any news?', thread);
    await expect
      .poll(() => JSON.stringify(refused), { timeout: 20_000 })
      .toContain('TREE_ASK_DECIDED');
    expect(JSON.stringify(refused)).toContain(decision);
    await expect.poll(() => JSON.stringify(other), { timeout: 20_000 }).not.toBe('{}');
    ok(other);
  });
});

describe('a directive is both a decision and a wait', () => {
  it('teaches the receiver both rows, and the thread then shows the decision', async () => {
    let taught = false;
    w.box.receiverModel = async (turn, tree) => {
      const m = turn.place[0];
      taught = w.box.receiverTurns.some((t) =>
        /so is a directive|and so is a directive/.test(t.text),
      );
      ok(
        await tree(
          'place',
          {
            message: m?.id,
            acts: [
              {
                act: 'open',
                kind: 'wait',
                statement: 'The agent owes the change so a receiver session is one per channel',
                project: turn.home,
              },
            ],
          },
          undefined,
          m?.thread,
        ),
      );
      ok(
        await tree(
          'decision',
          {
            decidedBy: m?.person,
            subject: 'a receiver session is one per channel',
            kind: 'direction',
            statement: 'A receiver session is one per channel, woken in place',
            evidence: [m?.id],
            basis: 'stated',
            project: turn.home,
          },
          undefined,
          m?.thread,
        ),
      );
    };
    const id = await chat.say(chat.bob, 'the receiver session should be one per channel');
    await expect.poll(() => placedState(id), { timeout: 20_000 }).toBe('placed');
    expect(taught).toBe(true);
    const [wait] = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM conversation_nodes n JOIN conversation_messages m ON m.id = n.born_message_id WHERE m.external_id = ${id} AND n.kind = 'wait'`,
    );
    const [decided] = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM conversation_decisions d JOIN conversation_messages m ON m.id = ANY(d.evidence) WHERE m.external_id = ${id} AND d.state = 'effective'`,
    );
    expect([wait?.n, decided?.n]).toEqual([1, 1]);
  });
});

describe('one receiver session row per channel', () => {
  it('wakes the same session for each message and chains no parent', async () => {
    w.box.receiverModel = placeEach;
    const before = (
      await rows<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM agent_sessions WHERE metadata->'conversationAgent'->'receiver' IS NOT NULL`,
      )
    )[0]?.n as number;
    const sessions = new Set<string>();
    for (let i = 0; i < 3; i++) {
      const id = await chat.say(chat.bob, `one more matter, number ${i}`);
      await expect.poll(() => placedState(id), { timeout: 20_000 }).toBe('placed');
    }
    const after = await rows<{ id: string; parent: string | null }>(
      sql`SELECT id, parent_session_id AS parent FROM agent_sessions WHERE metadata->'conversationAgent'->'receiver' IS NOT NULL`,
    );
    for (const r of after) sessions.add(r.id);
    expect(after.length).toBe(before);
    expect(after.every((r) => r.parent === null)).toBe(true);
  });
});
