import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // the bot's token is sealed in the integration vault
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

vi.mock('../../src/assistant/external-chat.js', () => ({
  runExternalChatTurn: async () => ({
    conversationId: null,
    reply: 'Room input is needed to unblock the run.',
    terminal: 'done',
    error: null,
    iterations: 1,
    toolCalls: [],
    progress: null,
    rounds: [],
  }),
}));

import { db } from '../../src/db/client.js';
import { namespaceFromServerUrl } from '../../src/integrations/rocketchat/namespace.js';
import { createTestIssue, rows } from '../helpers/factories.js';
import { AgentWorld, OWNER_ID } from '../helpers/support-agent-world.js';
import { code } from '../helpers/support-channel.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';

// @direct-test-of packages/core/src/support/question-task.ts
//
// ISS-1560 (FB-911): a room whose binding names no owner leaves the question's own wait to say who
// owes it, the project's writers; a person it names answers by citing their own message, anyone else
// is refused by name with the step that gives the room an owner.

const w = new AgentWorld();
let chat: StandInRocketChat;
let seq = 9700;

beforeAll(async () => {
  await w.openAgent();
  chat = w.stand;
}, 120_000);

afterAll(() => w.stop());

async function parked(prompt: string): Promise<string> {
  const issue = await createTestIssue(w.projectId, w.ownerId, ++seq, {
    status: 'in_progress',
    createdAt: new Date(),
  });
  const { askQuestion } = await import('../../src/questions/index.js');
  const id = randomUUID();
  await askQuestion({
    id,
    projectId: w.projectId,
    issueId: issue.id,
    askedBy: w.ownerId,
    prompt,
    blockerKind: 'human',
    answer: { shape: 'free_text', needed: 'the region to use' },
  } as Parameters<typeof askQuestion>[0]);
  return id;
}

const statusOf = async (id: string) =>
  (
    await rows<{ status: string }>(sql`SELECT status FROM agent_questions WHERE id = ${id}::uuid`)
  )[0]?.status;

describe('ISS-1560: the wait names who owes a question where the binding names no owner', () => {
  it('takes the answer of a person the wait names where the binding names no owner, and refuses anyone else by name', async () => {
    const strip = (on: boolean) =>
      db.execute(
        on
          ? sql`UPDATE integration_bindings SET config = config #- '{support,grants,owner}' WHERE project_id = ${w.projectId}::uuid AND config #> '{support,grants,owner}' IS NOT NULL`
          : sql`UPDATE integration_bindings SET config = jsonb_set(config, '{support,grants,owner}', to_jsonb(${OWNER_ID}::text)) WHERE project_id = ${w.projectId}::uuid AND config #> '{support}' IS NOT NULL`,
      );
    await db.execute(sql`
      INSERT INTO assistant_speaker_links (source, external_namespace, external_id, user_id, confirmed_via)
      VALUES ('rocketchat', ${namespaceFromServerUrl(chat.serverUrl)}, ${OWNER_ID}, ${w.ownerId}, 'channel_email_match')`);
    await strip(true);
    try {
      const ask = async (who: typeof chat.alice, text: string) => {
        const id = await parked(`Which region may ${text} use?`);
        let out: Record<string, unknown> = {};
        await w.hear(
          () => chat.say(who, text),
          async (_turn, act, message) => {
            out = await act({
              action: 'answer_question',
              thread: message().thread,
              forgeQuestion: id,
              message: message().message ?? '',
            });
          },
        );
        return { id, out };
      };
      const writer = await ask(chat.alice, 'the eu region');
      expect(writer.out.isError, JSON.stringify(writer.out)).toBe(false);
      expect(await statusOf(writer.id)).toBe('answered');
      const other = await ask(chat.bob, 'the us region');
      expect(code(other.out), JSON.stringify(other.out)).toBe('SUPPORT_ANSWER_NOT_THE_OWNER');
      expect(JSON.stringify(other.out)).toContain('grants.owner');
      expect(JSON.stringify(other.out)).toContain('waits on');
      expect(await statusOf(other.id)).toBe('open');
    } finally {
      await strip(false);
    }
  });
});
