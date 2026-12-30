// @direct-test-of packages/core/src/assistant/prompt/layer.ts
// @direct-test-of packages/core/src/assistant/prompt/layers.ts
// @direct-test-of packages/core/src/assistant/door-persona.ts
// @direct-test-of packages/core/src/assistant/chat-room/persona.ts
// @direct-test-of packages/core/src/assistant/chat-room/question-voice.ts
// @direct-test-of packages/core/src/assistant/system-prompt.ts
// @direct-test-of packages/core/src/agent-sessions/auto-title.ts
// @direct-test-of packages/core/drizzle/migrations/0925_the_assistants_prompt_texts_are_taught_from_knowledge.sql
import type { TeachingEntry } from '@forge/contracts/teaching';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { provideSessionTitleTeaching } from '../../agent-sessions/auto-title.js';
import { provideAgentSessionsPorts } from '../../agent-sessions/ports.js';
import { provideTeachingReader, taughtText } from '../../knowledge/teaching.js';
import { seededReader, seededTeaching } from '../../knowledge/teaching-seed.fixture.js';

const said: string[] = [];
vi.mock('../external-chat.js', () => ({
  runExternalChatTurn: vi.fn(async (turn: { message: string }) => {
    said.push(turn.message);
    return { terminal: 'error', error: 'stopped here', reply: '', toolCalls: [], rounds: [] };
  }),
}));
vi.mock('../../db/client.js', () => ({
  db: {
    select: () => ({
      from: () => ({ where: () => ({ limit: async () => [{ name: 'Acme', slug: 'acme' }] }) }),
    }),
  },
}));
vi.mock('../../issues/index.js', async (actual) => ({
  ...(await actual<object>()),
  everyIssuePrefix: async () => [],
}));
vi.mock('../../project-config/index.js', async (actual) => ({
  ...(await actual<object>()),
  readProjectDocument: async () => null,
}));

const { applyAutoTitleAsync } = await import('../../agent-sessions/auto-title.js');
const { rocketChatPersona } = await import('../chat-room/persona.js');
const { agentAsks, agentOpensDay, agentReadsReply } = await import(
  '../chat-room/question-voice.js'
);
const persona = await import('../door-persona.js');
const { chatGatesBlock } = await import('../system-prompt.js');

const PROJECT = 'p-1';
const MOVED = [
  'assistant-door-web',
  'assistant-door-web-agent',
  'assistant-door-rocketchat',
  'assistant-door-ba',
  'assistant-door-ba-first',
  'assistant-door-widget',
  'assistant-linking',
  'assistant-issue-work-line',
  'assistant-await-reply-line',
  'assistant-mid-conversation',
  'assistant-chat-gates-open',
  'room-question-ask',
  'room-question-open-day',
  'room-question-read',
  'room-question-closed',
  'session-auto-title',
];

/** The seeded platform set with each moved text rewritten as an administrator's knowledge write would. */
function plant(mark: (slug: string) => string, tier: 'platform' | 'project'): void {
  const entries = new Map<string, TeachingEntry>();
  for (const slug of MOVED) {
    const seeded = seededTeaching().get(slug) as TeachingEntry;
    entries.set(slug, { ...seeded, body: `${mark(slug)} ${seeded.body}`, version: 2 });
  }
  provideTeachingReader(async (t) => {
    if (t.orgId === null) {
      return tier === 'platform'
        ? { id: 'planted', entries: new Map([...seededTeaching(), ...entries]) }
        : seededReader(t);
    }
    return tier === 'project' && t.projectId === PROJECT ? { id: 'own', entries } : undefined;
  });
}

async function everySurface(projectId?: string): Promise<string> {
  said.length = 0;
  const titled: string[] = [];
  provideSessionTitleTeaching({ taughtText: (slug) => taughtText(slug) });
  provideAgentSessionsPorts({
    callFastModel: async (_scope: unknown, prompt: string) => {
      titled.push(prompt);
      return null;
    },
  } as never);
  const round = {
    issueKey: 'ISS-1',
    step: { round: 1, prompt: 'Which?', needed: 'a name', recommended: null },
    parkDeadlineAt: null,
    askedBy: 'lan',
  } as never;
  const reply = { id: 'm1', text: 'the second', author: 'lan' };
  const room = { projectId: PROJECT, replyLanguage: null };
  await agentAsks({ ...room, questionId: 'q1', round });
  await agentOpensDay(room);
  await agentReadsReply({ ...room, round, reply, tools: null, closed: null });
  await agentReadsReply({ ...room, round, reply, tools: null, closed: 'it expired' });
  await applyAutoTitleAsync({ sessionId: 's1', userMessage: 'How to deploy', fallbackTitle: 'x' });
  const project = { id: projectId ?? PROJECT, name: 'Acme', slug: 'acme' };
  return [
    await persona.webConversationPersona('Acme', 'acme', 'Lan', projectId),
    await persona.webAgentConversationPersona(project, 'Lan'),
    await rocketChatPersona('Acme', 'lan', { projectId, botName: 'Bao', cut: 'deadline' }),
    await persona.baDoorPersona('Acme', 'REQ-1', 'Lan', projectId),
    await persona.baFirstRequirementsPersona('Acme', 'Lan', projectId),
    await persona.widgetDoorPersona({ title: 'Shop', greeting: 'Hi' }, projectId),
    await chatGatesBlock({ mode: 'off', profile: 'yolo' }, projectId),
    ...said,
    ...titled,
  ].join('\n');
}

afterEach(() => provideTeachingReader(seededReader));

describe('the assistant reads its prompt texts from knowledge (REQ-140 BC-1)', () => {
  it('serves a text rewritten at the platform tier on every surface, with no core change', async () => {
    plant((slug) => `PLANTED-${slug}`, 'platform');
    const served = await everySurface();
    for (const slug of MOVED) expect(served, slug).toContain(`PLANTED-${slug} `);
  });

  it("serves a project's own text over the platform's where the surface names the project", async () => {
    plant((slug) => `OWN-${slug}`, 'project');
    const served = await everySurface(PROJECT);
    // a session title is asked before any project is read, so it is the platform's alone
    for (const slug of MOVED.filter((s) => s !== 'session-auto-title')) {
      expect(served, slug).toContain(`OWN-${slug} `);
    }
    expect(served).not.toContain('OWN-session-auto-title');
  });

  it("fills a session title's message as written, never reading $& or $' in it as a replacement pattern", async () => {
    const asked: string[] = [];
    provideSessionTitleTeaching({
      taughtText: async () => ({ body: 'Title this: {message} END' }),
    });
    provideAgentSessionsPorts({
      callFastModel: async (_scope: unknown, prompt: string) => {
        asked.push(prompt);
        return null;
      },
    } as never);
    const message = "How do I deploy $& the app $' and $` here?";
    await applyAutoTitleAsync({ sessionId: 's1', userMessage: message, fallbackTitle: 'x' });
    expect(asked).toEqual([`Title this: ${message} END`]);
  });
});
