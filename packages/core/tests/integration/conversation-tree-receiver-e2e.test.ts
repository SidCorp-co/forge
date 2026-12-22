/**
 * ISS-2039 (REQ-143 BC-1, BC-3): a room's receiver session is its own, and a message needing no reply
 * completes only once it is placed. A runner-hosted session that declines with `(nothing to add)` is
 * completed through the session kernel and its bridge fires as it does in production: placed, the turn
 * is silent in the room and delivered; unplaced, the turn fails naming the unplaced messages and the
 * room is told the door's failed line. Placing the same (room, message, revision) again is one node.
 *
 * @direct-test-of packages/core/src/conversations/tree-completion.ts
 * @direct-test-of packages/core/src/conversations/decline.ts
 * @direct-test-of packages/core/src/conversations/conversation-agent-bridge.ts
 * @direct-test-of packages/core/src/conversations/conversation-agent-read.ts
 */

import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createChatSessionRow, transitionSessions } from '../../src/agent-sessions/index.js';
import { writeTranscript } from '../../src/agent-sessions/turns-helpers.js';
import { channelReceiverOf } from '../../src/conversations/conversation-agent-read.js';
import { windowPlacement } from '../../src/conversations/tree-completion.js';
import { db } from '../../src/db/client.js';
import { agentSessions } from '../../src/db/schema.js';
import {
  conversationMessages,
  conversations,
  conversationWindows,
} from '../../src/db/schema-conversations.js';
import { api, type Body } from '../helpers/api.js';
import {
  call,
  detail,
  nodeOf,
  room,
  type TreeWorld,
  treeWorld,
} from '../helpers/conversation-tree-world.js';
import { closeWorld } from '../helpers/ecosystem-world.js';

let w: TreeWorld;
let roomId: string;
let externalId: string;

/** A message of the room at the next seq (what the bridge's own rows leave), so a window's range holds exactly the messages a test names. */
async function say(
  conversationId: string,
  by: { userId: string },
  content: string,
  role: 'user' | 'assistant' = 'user',
): Promise<string> {
  const [top] = await db
    .select({ seq: sql<number>`coalesce(max(${conversationMessages.seq}), 0)::int` })
    .from(conversationMessages)
    .where(eq(conversationMessages.conversationId, conversationId));
  const [row] = await db
    .insert(conversationMessages)
    .values({
      conversationId,
      seq: (top?.seq ?? 0) + 1,
      role,
      content,
      authorUserId: role === 'user' ? by.userId : null,
      authorKey: role === 'user' ? by.userId : null,
    })
    .returning({ id: conversationMessages.id });
  if (!row) throw new Error('no message');
  return row.id;
}

const FAILED = 'the door failure sentence (generic)';

beforeAll(async () => {
  w = await treeWorld();
  const opened = await api(w.ownerTok, 'POST', '/api/conversations', {
    projectId: w.project,
    title: 'a receiver room',
  });
  expect(opened.status, JSON.stringify(opened.body)).toBe(201);
  roomId = String(opened.body.id);
  const [row] = await db
    .select({ externalId: conversations.externalId })
    .from(conversations)
    .where(eq(conversations.id, roomId));
  externalId = String(row?.externalId);
}, 120_000);

afterAll(closeWorld);

/** A window over the room's messages `first..last`, and the Agent session that answered it. */
async function turnOver(messageIds: string[]) {
  const seqs = (
    await Promise.all(
      messageIds.map(async (id) => {
        const r = await db.query.conversationMessages.findFirst({
          where: (m, { eq: is }) => is(m.id, id),
        });
        return r?.seq ?? 0;
      }),
    )
  ).sort((a, b) => a - b);
  const [window] = await db
    .insert(conversationWindows)
    .values({
      conversationId: roomId,
      projectId: w.project,
      adapter: 'web',
      firstSeq: seqs[0] ?? 0,
      lastSeq: seqs[seqs.length - 1] ?? 0,
      claimedAt: new Date(),
    })
    .returning({ id: conversationWindows.id });
  if (!window) throw new Error('no window');
  const session = await createChatSessionRow({
    projectId: w.project,
    userId: w.ownerId,
    title: 'Chat: ok thanks',
    runKind: 'system',
    claudeSessionId: `claude-${randomUUID()}`,
    metadata: {
      conversationAgent: {
        venue: { adapter: 'web', externalId, shape: 'direct', projectId: w.project },
        conversationId: roomId,
        windowId: window.id,
        deliveryKey: `window:${window.id}`,
        handleName: 'forge',
        question: 'ok thanks',
        asker: { userId: w.ownerId, viaTokenId: null },
        door: 'web-agent-completion',
        replies: { dedup: 'd', noDevice: 'n', failed: FAILED },
      },
    },
  });
  return { windowId: window.id, sessionId: session.id };
}

async function declineThenComplete(sessionId: string) {
  await db.transaction((tx) =>
    writeTranscript(tx, sessionId, [
      { type: 'assistant', content: '(nothing to add)', toolCalls: [] },
    ]),
  );
  await transitionSessions(db, {
    to: 'completed',
    set: { updatedAt: new Date() },
    where: eq(agentSessions.id, sessionId),
    reason: 'turn ended',
    actor: { type: 'sweeper' },
    source: 'conversation-tree-receiver-e2e',
  });
}

async function turnOfWindow(windowId: string): Promise<Body | undefined> {
  for (let i = 0; i < 100; i++) {
    const read = (await api(w.ownerTok, 'GET', `/api/conversations/${roomId}`)).body;
    const turn = (read.agentTurns as Body[]).find((t) => t.windowId === windowId);
    if (turn && (turn.state === 'delivered' || turn.state === 'failed')) return turn;
    await new Promise((r) => setTimeout(r, 100));
  }
  return undefined;
}

describe('a message needing no reply completes only once placed (BC-3)', () => {
  it('fails a declining turn that left its message unplaced, naming the message', async () => {
    const msg = await say(roomId, { userId: w.ownerId }, 'ok thanks');
    const { windowId, sessionId } = await turnOver([msg]);
    expect(await windowPlacement(windowId)).toEqual({
      found: true,
      checked: 1,
      unplaced: [{ id: msg, seq: expect.any(Number) }],
    });
    await declineThenComplete(sessionId);
    const turn = await turnOfWindow(windowId);
    expect(turn?.state, JSON.stringify(turn)).toBe('failed');
    expect(String(turn?.reason)).toContain('TREE_MESSAGE_NOT_PLACED');
    expect(String(turn?.reason)).toContain(msg);
    const read = (await api(w.ownerTok, 'GET', `/api/conversations/${roomId}`)).body;
    const said = (read.messages as Body[]).map((m) => String(m.content));
    expect(said).toContain(FAILED);
  });

  it('completes it as silence, posting nothing, once the message is placed; placing twice is one node', async () => {
    const msg = await say(roomId, { userId: w.ownerId }, 'approved, go ahead');
    const place = {
      message: msg,
      acts: [
        {
          act: 'open',
          kind: 'decision',
          statement: 'The owner approved going ahead with the pending change',
          project: w.project,
        },
      ],
    };
    const first = await call(w.ownerTok, 'POST', room(roomId, '/place'), place);
    const again = await call(w.ownerTok, 'POST', room(roomId, '/place'), place);
    expect([first.status, again.status], detail(again)).toEqual([201, 200]);
    expect(nodeOf(again).id).toBe(nodeOf(first).id);

    const { windowId, sessionId } = await turnOver([msg]);
    expect(await windowPlacement(windowId)).toEqual({ found: true, checked: 1, unplaced: [] });
    const before = (
      (await api(w.ownerTok, 'GET', `/api/conversations/${roomId}`)).body.messages as Body[]
    ).length;
    await declineThenComplete(sessionId);
    const turn = await turnOfWindow(windowId);
    expect(turn?.state, JSON.stringify(turn)).toBe('delivered');
    const after = (await api(w.ownerTok, 'GET', `/api/conversations/${roomId}`)).body
      .messages as Body[];
    // the silence is recorded as an assistant row with no text; nothing is said
    expect(
      after
        .slice(before)
        .map((m) => String(m.content))
        .filter((c) => c !== ''),
    ).toEqual([]);
  });

  it('counts only the window’s own inbound messages', async () => {
    const inside = await say(roomId, { userId: w.ownerId }, 'inside the window');
    const reply = await say(roomId, { userId: w.ownerId }, 'the assistant spoke', 'assistant');
    const outside = await say(roomId, { userId: w.ownerId }, 'a later message');
    const { windowId } = await turnOver([inside, reply]);
    const p = await windowPlacement(windowId);
    expect(p.found && p.unplaced.map((m) => m.id)).toEqual([inside]);
    expect(outside).not.toBe(inside);
    expect(await windowPlacement(randomUUID())).toEqual({ found: false });
  });
});

describe('a room is answered from its own receiver session (BC-1)', () => {
  it("resumes the room's latest completed turn session, never another room's and never a failed one", async () => {
    const a = await db
      .insert(conversations)
      .values({ adapter: 'web', externalId: `rx-${randomUUID()}`, shape: 'direct' })
      .returning({ id: conversations.id });
    const other = a[0]?.id ?? '';
    const mk = async (conversationId: string, status: 'completed' | 'failed') => {
      const claude = `claude-${randomUUID()}`;
      const s = await createChatSessionRow({
        projectId: w.project,
        userId: w.ownerId,
        runKind: 'system',
        claudeSessionId: claude,
        metadata: {
          conversationAgent: {
            venue: { adapter: 'web', externalId: 'x', shape: 'direct', projectId: w.project },
            conversationId,
            windowId: randomUUID(),
            deliveryKey: randomUUID(),
            claimedAt: new Date().toISOString(),
            deliveredAt: new Date().toISOString(),
          },
        },
      });
      await transitionSessions(db, {
        to: status,
        set: {
          updatedAt: new Date(),
          ...(status === 'failed' ? { failureReason: 'agent_killed' } : {}),
        },
        where: eq(agentSessions.id, s.id),
        reason: 'test',
        actor: { type: 'sweeper' },
        source: 'conversation-tree-receiver-e2e',
      });
      return { id: s.id, claude };
    };
    const mine = await mk(roomId, 'completed');
    await mk(roomId, 'failed');
    const theirs = await mk(other, 'completed');
    const found = await channelReceiverOf(w.project, roomId);
    expect(found?.claudeSessionId).toBe(mine.claude);
    expect(found?.sessionId).toBe(mine.id);
    expect((await channelReceiverOf(w.project, other))?.sessionId).toBe(theirs.id);
    expect(await channelReceiverOf(w.project, randomUUID())).toBeNull();
  });
});
