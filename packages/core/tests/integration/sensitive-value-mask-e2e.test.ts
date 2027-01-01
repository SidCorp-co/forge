// REQ-146 BC-1: a sensitive value reaches no model prompt, no web reply and no stored reply.
//
// @direct-test-of packages/core/src/integrations/llm/chat.ts
// @direct-test-of packages/core/src/agent-sessions/chat-turn.ts
// @direct-test-of packages/core/src/agent-sessions/steer-turn.ts
// @direct-test-of packages/core/src/jobs/prepare-claimed-job.ts
// @direct-test-of packages/core/src/assistant/conversation-adapter.ts
// @direct-test-of packages/core/src/assistant/chat-room/port.ts
// @direct-test-of packages/core/src/conversations/transcript.ts
// @direct-test-of packages/core/src/session-output-scrub.ts

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
});

vi.mock('../../src/agent-sessions/chat-device.js', async (original) => ({
  ...(await original<typeof import('../../src/agent-sessions/chat-device.js')>()),
  requireListeningBox: () => {},
  requireConfiningBox: async () => {},
}));

import { createChatSessionRow, dispatchChatTurn } from '../../src/agent-sessions/index.js';
import { agentSessionsPorts } from '../../src/agent-sessions/ports.js';
import { steerRunningTurn } from '../../src/agent-sessions/steer-turn.js';
import { rocketChatConversationPorts } from '../../src/assistant/chat-room/port.js';
import { webConversationPorts } from '../../src/assistant/conversation-adapter.js';
import { runExternalChatTurn } from '../../src/assistant/external-chat.js';
import { recordDeliveredReply } from '../../src/conversations/index.js';
import { db } from '../../src/db/client.js';
import { register } from '../../src/integrations/llm/registry.js';
import type { ChatStreamRequest } from '../../src/integrations/llm/types.js';
import { encryptJson } from '../../src/integrations/vault.js';
import { prepareClaimedJob } from '../../src/jobs/prepare-claimed-job.js';
import { api, userToken } from '../helpers/api.js';
import {
  addProjectMember,
  bindTestRunner,
  createTestDevice,
  createTestIssue,
  createTestProject,
  createTestUser,
  rows,
  truncateAll,
} from '../helpers/factories.js';
import { writeNamedSecret } from '../helpers/named-secret.js';

const VALUE = 'cf-token-Zq8vN3pL5tR2wX7yK4mB9sD1';
const SHORT = 'q7Xz9';
const MASK = '[secret cloudflare/epod-token]';
const SAID = `use ${VALUE} and ${SHORT}`;
const MASKED = `use ${MASK} and ${SHORT}`;
const w = { ownerId: '', projectId: '', owner: '' };

async function stored(name: string, value: string) {
  const res = await writeNamedSecret(w.owner, w.projectId, 'cloudflare', name, value);
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
}

async function webRoom() {
  const res = await api(w.owner, 'POST', '/api/conversations', {
    projectId: w.projectId,
    title: 'leak probe',
    people: [],
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as unknown as { id: string; externalId: string; shape: 'direct' | 'group' };
}

const contents = async (conversationId: string) =>
  (
    await rows<{ content: string }>(
      sql`SELECT content FROM conversation_messages WHERE conversation_id = ${conversationId} AND role = 'assistant' ORDER BY seq`,
    )
  ).map((r) => r.content);

beforeEach(async () => {
  await truncateAll();
  w.ownerId = (await createTestUser({ verified: true })).id;
  w.projectId = (await createTestProject(w.ownerId)).id;
  await addProjectMember(w.projectId, w.ownerId, 'admin');
  w.owner = await userToken(w.ownerId);
  await stored('epod-token', VALUE);
  await stored('short-pin', SHORT);
});

async function box() {
  const device = await createTestDevice(w.ownerId);
  await bindTestRunner(w.projectId, device);
  return device;
}

describe('a prompt holds no sensitive value (a value under 6 characters is left as written)', () => {
  it('the chat turn: what the person typed is masked before it reaches the model', async () => {
    const sent: ChatStreamRequest[] = [];
    register('openai', () => ({
      id: 'scripted',
      defaultModel: 'scripted-model',
      async *stream(req) {
        sent.push(req);
        yield { type: 'chunk', text: 'ok' } as const;
        yield { type: 'done' } as const;
      },
    }));
    await runExternalChatTurn({
      projectId: w.projectId,
      adapter: 'web',
      message: SAID,
      userId: w.ownerId,
    });
    expect(sent.length).toBeGreaterThan(0);
    const said = JSON.stringify(sent.map((r) => r.messages));
    expect(said.includes(VALUE)).toBe(false);
    expect(said).toContain(MASKED);
  });

  it('the room agent: its cold start and a message steered into its turn', async () => {
    const device = await box();
    const frames: Array<{ event: string; data: unknown }> = [];
    const spy = vi.spyOn(agentSessionsPorts(), 'sendToBoxNow').mockImplementation((_d, frame) => {
      frames.push(frame);
      return 1;
    });
    try {
      const session = await createChatSessionRow({ projectId: w.projectId, userId: w.ownerId });
      const running = await dispatchChatTurn({
        session,
        project: { id: w.projectId, slug: 'leak' },
        client: { deviceId: device },
        message: SAID,
      });
      await steerRunningTurn({
        session: running,
        message: SAID,
        priority: 'next',
        attachmentIds: [],
      });
    } finally {
      spy.mockRestore();
    }
    expect(frames.map((f) => f.event)).toEqual(['agent:start', 'agent:steer']);
    for (const frame of frames) {
      const said = JSON.stringify(frame.data);
      expect(said.includes(VALUE), frame.event).toBe(false);
      expect(said, frame.event).toContain(MASKED);
    }
  });

  it('the job: its user prompt and the payload the box is handed', async () => {
    const device = await box();
    const { id: issueId } = await createTestIssue(w.projectId, w.ownerId, 1, {
      status: 'in_progress',
      createdAt: new Date(),
    });
    const [run] = await rows<{ id: string }>(sql`
      INSERT INTO pipeline_runs (project_id, kind, status) VALUES (${w.projectId}, 'system', 'running') RETURNING id`);
    const [job] = await rows<{ id: string }>(sql`
      INSERT INTO jobs (project_id, issue_id, pipeline_run_id, created_by, type, payload, status)
      VALUES (${w.projectId}, ${issueId}, ${run?.id}, ${w.ownerId}, 'drive',
              ${JSON.stringify({ promptString: SAID })}::jsonb, 'queued') RETURNING id`);
    const prepared = await prepareClaimedJob({
      jobId: job?.id as string,
      deviceId: device,
      policy: {
        revision: 1,
        qa: 'none',
        status: 'in_progress',
        from: 'job',
        model: 'opus',
        profile: 'default',
        deniedTools: [],
      } as never,
      hold: { sessionId: randomUUID(), heldAt: new Date() },
    });
    const said = JSON.stringify([prepared.promptString, prepared.payload]);
    expect(said.includes(VALUE)).toBe(false);
    expect(prepared.promptString).toContain(MASKED);
  });
});

describe('a reply shown or stored holds no sensitive value (a value under 6 characters is left as written)', () => {
  it('the web chat: the pushed reply, its stored row and its blocks', async () => {
    const room = await webRoom();
    const venue = {
      adapter: 'web' as const,
      externalId: room.externalId,
      shape: room.shape,
      projectId: w.projectId,
    };
    const receipt = await webConversationPorts.deliver(venue, { text: SAID, proof: null } as never);
    const pushed = JSON.stringify(
      await rows<Record<string, unknown>>(sql`SELECT payload FROM pipeline_outbox`),
    );
    expect(pushed.includes(VALUE)).toBe(false);
    expect(pushed).toContain(MASKED);
    expect(receipt.deliveredText).toBe(MASKED);
    await recordDeliveredReply({
      conversationId: room.id,
      projectId: w.projectId,
      text: SAID,
      blocks: [{ type: 'text', text: SAID }],
      receipt,
    });
    expect(await contents(room.id)).toEqual([MASKED]);
    const blocks = JSON.stringify(
      await rows<Record<string, unknown>>(
        sql`SELECT blocks FROM conversation_messages WHERE conversation_id = ${room.id}`,
      ),
    );
    expect(blocks.includes(VALUE)).toBe(false);
  });

  it('the Agent-mode web chat: what its box session says', async () => {
    const session = await createChatSessionRow({ projectId: w.projectId, userId: w.ownerId });
    const said = await agentSessionsPorts().scrubSessionOutput(session.id, [
      { line: JSON.stringify({ type: 'assistant', text: SAID }) },
    ]);
    expect(JSON.stringify(said).includes(VALUE)).toBe(false);
    expect(JSON.stringify(said)).toContain(MASKED);
  });

  it('the chat room reply path: the record holds the text as posted', async () => {
    const connectionId = randomUUID();
    const secretsEnc = encryptJson({ authToken: 'bot-token', userId: 'bot' });
    await db.execute(sql`
      INSERT INTO integration_connections (id, owner_type, owner_id, provider, active, config, secrets_enc)
      VALUES (${connectionId}, 'user', ${w.ownerId}, 'rocketchat', true,
              ${JSON.stringify({ serverUrl: 'https://chat.example.test' })}::jsonb, ${secretsEnc})`);
    await db.execute(sql`
      INSERT INTO integration_bindings (id, connection_id, project_id, provider, role, active, config)
      VALUES (${randomUUID()}, ${connectionId}, ${w.projectId}, 'rocketchat', 'service', true,
              ${JSON.stringify({ rids: ['R1'] })}::jsonb)`);
    const posted: unknown[] = [];
    const fetched = vi.spyOn(globalThis, 'fetch').mockImplementation((async (
      _url: unknown,
      init?: { body?: unknown },
    ) => {
      posted.push(init?.body);
      return Response.json({ success: true, message: { _id: 'm1' } });
    }) as never);
    let receipt: { messageId: string | null; deliveredText?: string | undefined };
    try {
      const { namespaceFromServerUrl } = await import('../../src/integrations/rocketchat/index.js');
      receipt = await rocketChatConversationPorts.deliver(
        {
          adapter: 'rocketchat',
          externalId: `${namespaceFromServerUrl('https://chat.example.test')} R1`,
          shape: 'group',
          projectId: w.projectId,
        },
        { text: SAID, proof: null } as never,
      );
    } finally {
      fetched.mockRestore();
    }
    expect(JSON.stringify(posted).includes(VALUE)).toBe(false);
    expect(receipt.deliveredText).toBe(MASKED);
  });
});
