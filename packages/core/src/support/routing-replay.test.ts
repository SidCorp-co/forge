// @direct-test-of packages/core/src/support/routing-signals.ts
// @direct-test-of packages/core/src/support/prompt.ts
// ISS-1564 c3: the routing signal alone is not the turn. This replays the synthetic message of a project's
// recorded thread through the turn text an operations room's session reads (`roomMessages`), then lets a
// stand-in agent act ONLY on what that text holds, as the room-agent guide teaches: a head naming
// `routing.threadProject` is a case for that project (support.case_say), and a head naming none is not
// the agent's to route. A recorded thread is a case_say to gwork; before the fix, and in an unrecorded
// thread, the same message reads project null and the stand-in is silent. Synthetic text only.
import { describe, expect, it, vi } from 'vitest';

vi.mock('../assistant/index.js', () => ({ resolveSpeaker: async () => ({ linked: false }) }));
// the heavy imports of the prompt build query fragments at import: a chainable stand-in, awaited as no rows
vi.mock('../db/client.js', () => {
  const chain: unknown = new Proxy(() => chain, {
    get: (_t, key) => (key === 'then' ? undefined : chain),
    apply: () => chain,
  });
  return { db: chain };
});
vi.mock('../conversations/index.js', () => ({ readMessages: async () => [] }));
vi.mock('./channel-read.js', () => ({
  writerRoles: async () => new Map(),
  writerAddresses: async () => new Map(),
}));
vi.mock('./room-incident-store.js', () => ({ shownIncidents: async () => [] }));
vi.mock('./stall.js', () => ({ stallNoteOf: () => null }));
vi.mock('./ops-scope.js', () => ({
  projectsInScope: async () => [
    { id: 'p-1', slug: 'gwork' },
    { id: 'p-2', slug: 'forge' },
  ],
}));
const recorded = vi.hoisted(() => ({ threads: new Map<string, string>() }));
vi.mock('./thread.js', () => ({
  roomAuth: async () => ({ namespace: 'chat.example' }),
  projectSlugsOfRecordedThreads: async () =>
    new Map([...recorded.threads].map(([thread, slug]) => [thread, [slug]])),
}));

import { roomMessages } from './prompt.js';
import type { ActionRow, RoomRow } from './store.js';

const room = {
  id: 'r-1',
  kind: 'operations',
  scope: 'forge',
  bindingId: 'b-1',
  rid: 'RID',
  projectId: 'p-2',
} as RoomRow;
const message = (thread: string): ActionRow =>
  ({
    id: 'm-1',
    thread,
    externalId: 'ext-1',
    actorKind: 'member',
    actorKey: 'owner-key',
    actorLabel: 'owner',
    kind: 'message_in',
    input: { text: 'Six items from the review are with the developers now?' },
  }) as unknown as ActionRow;

/** What the stand-in agent does with the turn: the act it takes from the head alone, or none. */
async function standInAgent(turnText: string): Promise<{ act: string; project: string }[]> {
  const acts: { act: string; project: string }[] = [];
  for (const line of turnText.split('\n')) {
    if (!line.startsWith('{"thread":')) continue;
    const head = JSON.parse(line) as { routing?: { threadProject?: string } };
    const project = head.routing?.threadProject;
    if (project) acts.push({ act: 'case_say', project });
  }
  return acts;
}

describe('a recorded project thread, replayed as the turn the session reads (ISS-1564)', () => {
  it('is a case_say to gwork once the thread is recorded for it', async () => {
    recorded.threads = new Map([['THREAD-GWORK', 'gwork']]);
    const text = await roomMessages(room, [message('THREAD-GWORK')]);
    expect(text).toContain('"threadProject":"gwork"');
    expect(await standInAgent(text)).toEqual([{ act: 'case_say', project: 'gwork' }]);
  });

  it('planted red: the same message in a thread no binding records reads project null and the agent is silent', async () => {
    recorded.threads = new Map();
    const text = await roomMessages(room, [message('THREAD-GWORK')]);
    expect(text).not.toContain('threadProject');
    expect(await standInAgent(text), 'OPS_REPLAY_SILENT: no case_say, project null').toEqual([]);
  });
});
