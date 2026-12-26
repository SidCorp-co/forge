// @direct-test-of packages/core/src/assistant/voiced-refusal.ts
// ISS-2111 c16: a refused chat-room speaker hears the agent's admitted line or nothing, never core's.

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenedMessage } from '../conversations/index.js';
import { provideMessageReads } from '../messaging/reads.js';

const delivered: { adapter: string; message: ScreenedMessage }[] = [];
const model = vi.fn<(scope: unknown, prompt: string) => Promise<string | null>>();

vi.mock('../integrations/llm/index.js', () => ({
  callFastModel: (scope: unknown, prompt: string) => model(scope, prompt),
}));
vi.mock('../conversations/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../conversations/index.js')>()),
  conversationTransport: (adapter: string) => ({
    adapter,
    deliver: async (_venue: unknown, message: ScreenedMessage) => {
      delivered.push({ adapter, message });
      return { messageId: 'm-1' };
    },
  }),
  reserveDelivery: async () => true,
  recordDeliveredReply: async () => undefined,
}));

const { refuseAuthority } = await import('./authority-refusal.js');

// biome-ignore format: the i18n-allow pragma must stay on the line it allows
const VI = { said: 'Cho mình xem tiến độ dự án tuần này', linkReply: 'Tài khoản chat của bạn chưa liên kết với Forge nên mình chưa làm thay bạn được. Bạn đăng nhập Forge bằng cùng email rồi xác nhận liên kết nhé.', roleReply: 'Tài khoản của bạn chưa có vai trò trong dự án này nên mình chưa làm được.' }; // i18n-allow: a Vietnamese room
const PROJECT = 'd1bb4907-74d9-4228-85ff-76121523af7d';
const UNLINKED_DETAIL =
  'rocketchat speaker "lan" (id u9 on chat.example) is not linked to a Forge account. No screen for it yet: POST /api/projects/<id>/speaker-links.';

beforeAll(() => {
  provideMessageReads({
    activeIssuePrefix: async () => 'ISS',
    heldIssuePrefixes: async () => [],
    citedIssues: async () => [],
    workflowDesign: async () => ({ kind: 'missing', flows: [] }),
    contractHolding: async () => ({ projectSlug: 'p', versions: [], named: false }),
    readsTechnical: async () => true,
    reportRunFrames: async () => [],
    agreedRecords: async () => [],
  });
});

beforeEach(() => {
  delivered.length = 0;
  model.mockReset();
});

const venue = (adapter: string) => ({
  adapter,
  externalId: 'chat.example r1',
  shape: 'group',
  projectId: PROJECT,
  title: null,
});
const window = { id: 'w-1', conversationId: 'c-1', projectId: PROJECT } as never;
const args = { refusalFor: async () => UNLINKED_DETAIL } as never;
const lan = { authorKey: 'u9', authorLabel: 'lan', said: VI.said };

async function refuse(adapter: string, refusal?: { code: string; message: string }) {
  return refuseAuthority(args, venue(adapter) as never, window, 'k-1', {} as never, lan, refusal);
}

describe('a refused speaker in a chat room hears the agent or nothing, never a line of core', () => {
  it("an unlinked speaker gets the agent's line in their language, with a proof, and the detail stays on the record", async () => {
    model.mockResolvedValue(VI.linkReply);
    const out = await refuse('rocketchat');
    expect(delivered).toHaveLength(1);
    expect(delivered[0]?.message.proof, 'a chat room got text no check admitted').not.toBeNull();
    expect(delivered[0]?.message.text).toMatch(/^T\u00e0i kho\u1ea3n chat/);
    expect(out).toMatchObject({
      decision: 'authority-refused',
      detail: { told: true, reason: 'SPEAKER_UNLINKED', refusal: UNLINKED_DETAIL },
    });
    const prompt = model.mock.calls[0]?.[1] ?? '';
    expect(prompt).toContain(lan.said);
    expect(prompt, 'the id and path of the record reached the agent').not.toMatch(/u9|\/api\//);
  });

  it('with no line from the agent nothing is posted, and the window says nobody was told', async () => {
    model.mockResolvedValue(null);
    const out = await refuse('rocketchat');
    expect(delivered).toEqual([]);
    expect(out).toMatchObject({ decision: 'authority-refused', detail: { told: false } });
  });

  it("a line the reply check holds is not posted: the agent's empty promise stays unsaid", async () => {
    model.mockResolvedValue('I will link your account for you and get back to you later today.');
    const out = await refuse('rocketchat');
    expect(delivered).toEqual([]);
    expect(out).toMatchObject({ detail: { told: false } });
  });

  it("a turn authority refusal hands the agent the code's facts, never the refusal's sentence", async () => {
    model.mockResolvedValue(VI.roleReply);
    await refuse('rocketchat', {
      code: 'TURN_NO_ROLE',
      message: 'User 42 holds no role on project x.',
    });
    expect(model.mock.calls[0]?.[1]).toContain('holds no role in this project');
    expect(model.mock.calls[0]?.[1]).not.toContain('User 42');
    expect(delivered[0]?.message.proof).not.toBeNull();
  });

  it("a web page is the person's own Forge client: it shows the refusal by name, and no model runs", async () => {
    await refuse('web', { code: 'TURN_NO_ROLE', message: 'You hold no role on this project.' });
    expect(model).not.toHaveBeenCalled();
    expect(delivered).toEqual([
      { adapter: 'web', message: { text: 'You hold no role on this project.', proof: null } },
    ]);
  });
});
