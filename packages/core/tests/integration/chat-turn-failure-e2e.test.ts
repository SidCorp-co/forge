/**
 * A chat turn whose model stream breaks partway (dev QA 2026-10-07, conversation 3d24ec07: a
 * Vietnamese long-spec ask read the project, streamed an English draft for ~45 s, and its stream
 * broke). It is asked again; a second break ends it failed, and the turn itself posts nothing: the
 * person is told only core's one plain Vietnamese turn-failed line for the thread, by the window's
 * status (ISS-875). The ask is the production one; the model is the one thing scripted.
 */

// @direct-test-of packages/core/src/assistant/turn-failure.ts

import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it, vi } from 'vitest';

interface Request {
  /** A tool the round calls, or the text it streams. */
  tool?: { name: string; args: unknown };
  text?: string;
  /** The stream breaks after the text, with this provider error. */
  breaks?: string;
}
const script: { requests: Request[]; asked: string[] } = { requests: [], asked: [] };

vi.mock('../../src/integrations/llm/chat.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  openChat: async () => ({
    model: 'scripted',
    provider: {
      id: 'scripted',
      defaultModel: 'scripted',
      async *stream(req: { messages: { role: string; content: unknown }[] }) {
        const users = req.messages.filter((m) => m.role === 'user');
        script.asked.push(String(users.at(-1)?.content ?? ''));
        const next = script.requests.shift() ?? { text: 'Xong.' };
        if (next.tool) {
          yield {
            type: 'tool_call',
            id: `call-${randomUUID()}`,
            name: next.tool.name,
            arguments: JSON.stringify(next.tool.args),
          };
          yield { type: 'done' };
          return;
        }
        for (const piece of (next.text ?? '').split(/(?<=\. )/))
          yield { type: 'chunk', text: piece };
        if (next.breaks) {
          yield { type: 'error', message: next.breaks };
          return;
        }
        yield { type: 'done' };
      },
    },
  }),
}));

const { runConversationTurn } = await import('../../src/assistant/turn-runner.js');
const { webConversationTurn } = await import('../../src/assistant/web-turn-inputs.js');
const { ConversationProgress } = await import('../../src/assistant/conversation-progress.js');
const { api, userToken } = await import('../helpers/api.js');
const { createTestProject, createTestUser } = await import('../helpers/factories.js');

let token = '';
let projectId = '';
let owner = '';

const SPEC_ASK =
  'Soạn giúp mình một spec issue thật dài và chi tiết cho tính năng xuất báo cáo tiến độ hằng tuần của một project ra PDF: bối cảnh, mục tiêu, người dùng, phạm vi và ngoài phạm vi, luồng chính, các trường hợp lỗi, tiêu chí nghiệm thu (ít nhất 12 tiêu chí), rủi ro, kế hoạch kiểm thử và câu hỏi mở. Chỉ soạn, đừng tạo issue.'; // i18n-allow: the production ask replayed as the test case

const VI_DRAFT =
  'Spec: Xuất báo cáo tiến độ hằng tuần ra PDF. 1. Bối cảnh: người quản lý dự án cần gửi một bản tóm tắt tiến độ mỗi tuần mà không phải chép tay từ nhiều màn hình. 2. Mục tiêu: '; // i18n-allow: the draft a Vietnamese turn streams

function knowledgeTools() {
  return {
    tools: [
      {
        type: 'function' as const,
        function: {
          name: 'forge_knowledge',
          description: 'knowledge',
          parameters: { type: 'object' },
        },
      },
    ],
    ranAs: () => owner,
    // the grant the real forge_knowledge read declares, which the agreement gate reads to let a
    // read through (REQ-30 BC-4, ISS-439 round 3)
    grantOf: () => 'knowledge:read' as const,
    async execute() {
      return {
        content: [{ type: 'text' as const, text: 'knowledge: reports are read on the overview' }],
      };
    },
  };
}

async function turn(message: string) {
  const res = await api(token, 'POST', '/api/conversations', {
    projectId,
    title: 'spec',
    people: [],
  });
  expect(res.status).toBe(201);
  const room = res.body as unknown as { id: string; externalId: string; shape: 'direct' | 'group' };
  const venue = {
    adapter: 'web' as const,
    externalId: room.externalId,
    shape: room.shape,
    projectId,
  };
  const inputs = webConversationTurn({
    project: { id: projectId, slug: 'failures', name: 'Failures' },
    handleName: 'forge',
    askedBy: null,
    window: {
      venue,
      conversationId: room.id,
      windowId: randomUUID(),
      deliveryKey: `window:${randomUUID()}`,
      mode: 'assistant',
      question: message,
      latest: message,
      images: [],
      conversationContext: async () => null,
      reserve: async () => true,
    },
    progress: new ConversationProgress(room.id, randomUUID()),
    externalStop: new AbortController().signal,
  });
  const tools = knowledgeTools();
  return runConversationTurn({
    ...inputs,
    prepare: async () => ({ tools }),
    venue,
    authority: {
      userId: owner,
      projectId,
      origin: 'message' as const,
      viaTokenId: null,
      grant: null,
      fence: null,
      scopes: [],
      grantEpoch: 0,
    },
    speakerUserId: owner,
    speakerKey: owner,
    message,
    mayDecline: true,
    deliveryKey: `window:${randomUUID()}`,
  });
}

beforeAll(async () => {
  owner = (await createTestUser({ verified: true })).id;
  token = await userToken(owner);
  projectId = (await createTestProject(owner)).id;
});

describe('a turn whose model stream breaks partway', () => {
  it('is asked again, and the answer the second request gives is delivered', async () => {
    script.asked = [];
    script.requests = [
      { tool: { name: 'forge_knowledge', args: { action: 'list' } } },
      { text: VI_DRAFT, breaks: 'anthropic stream ended: overloaded_error' },
      { text: `${VI_DRAFT}gửi PDF trong một lần bấm.` },
    ];
    const outcome = await turn(SPEC_ASK);
    expect(outcome).toMatchObject({ kind: 'delivered' });
  });

  it('that breaks again ends failed, carrying no report of what it read or drafted (ISS-875)', async () => {
    script.asked = [];
    script.requests = [
      { tool: { name: 'forge_knowledge', args: { action: 'list' } } },
      { text: VI_DRAFT, breaks: 'stream disconnected' },
      { text: VI_DRAFT, breaks: 'stream disconnected' },
    ];
    const outcome = await turn(SPEC_ASK);
    expect(outcome).toMatchObject({
      kind: 'failed',
      code: 'ASSISTANT_TURN_FAILED',
      cause: 'provider',
    });
    expect(outcome).not.toHaveProperty('report');
  });
});

describe('the turn is told the language the person asked in, from its first request', () => {
  it('a Vietnamese ask carries the reply language beside the message on every request', async () => {
    script.asked = [];
    script.requests = [
      { tool: { name: 'forge_knowledge', args: { action: 'list' } } },
      { text: 'Bản spec đây.' }, // i18n-allow: the reply a Vietnamese turn gives
    ];
    await turn(SPEC_ASK);
    expect(script.asked.length).toBeGreaterThanOrEqual(2);
    for (const asked of script.asked) {
      expect(asked).toContain(
        'Reply language (a hint from the words of this message): it reads as Vietnamese.',
      );
    }
  });

  it('"chạy giúp ISS-365", the production ask with its function word, is told as Vietnamese too', async () => {
    script.asked = [];
    script.requests = [
      { tool: { name: 'forge_knowledge', args: { action: 'list' } } },
      { text: 'ISS-365 đã đóng nên không chạy lại được.' }, // i18n-allow: the reply a Vietnamese turn gives
    ];
    await turn('chạy giúp ISS-365'); // i18n-allow: the production ask replayed with its function word, as turn-context-language.test.ts has it
    expect(script.asked[0]).toContain(
      'Reply language (a hint from the words of this message): it reads as Vietnamese.',
    );
  });
});
