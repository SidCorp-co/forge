import { beforeEach, describe, expect, it, vi } from 'vitest';

const SESSION_ID = '00000000-0000-4000-8000-000000000001';
const PROJECT_ID = '00000000-0000-4000-8000-000000000003';
const NOW = new Date('2026-10-06T10:00:00Z');

const state = vi.hoisted(() => ({
  run: { status: 'running', kind: 'interactive' } as { status: string; kind: string } | undefined,
  set: [] as Array<Record<string, unknown>>,
  transitions: [] as Array<Record<string, unknown>>,
  frames: [] as Array<{
    deviceId: string;
    envelope: { event: string; data: Record<string, unknown> };
  }>,
  delivered: 1,
  listening: true,
  boundPath: '/bound' as string | null,
  preambleFails: false,
  transcript: [] as Array<Record<string, unknown>>,
  written: [] as Array<{ id: string; messages: unknown[] }>,
  seeded: [] as Array<Record<string, unknown>>,
  calls: [] as string[],
  box: { name: 'box-1', capabilities: { confinedChatNetwork: true } as Record<string, unknown> },
}));

vi.mock('../db/client.js', () => {
  const tx = {
    execute: async () => (state.run ? [state.run] : []),
    update: () => ({
      set: (v: Record<string, unknown>) => {
        state.set.push(v);
        return {
          where: () => ({
            returning: async () => [{ ...current(), ...v }],
          }),
        };
      },
    }),
  };
  const limit = async () => {
    state.calls.push('boxCapabilities');
    return [state.box];
  };
  const select = () => ({ from: () => ({ where: () => ({ limit }) }) });
  return { db: { transaction: async (fn: (t: unknown) => unknown) => fn(tx), select } };
});

const current = vi.hoisted(() => () => base);
vi.mock('../lib/device-pool.js', () => ({
  resolveSessionRepoPathForDevice: vi.fn(async () => {
    state.calls.push('bindingCheckout');
    return state.boundPath;
  }),
  findAvailableDeviceForProject: vi.fn(),
  findChatCapableDeviceForProject: vi.fn(),
}));
vi.mock('../pipeline/index.js', () => ({
  assertRunAcceptsWork: vi.fn(async () => {}),
  insertOneShotRun: vi.fn(async () => ({ id: 'run-next' })),
  openOneShotRun: vi.fn(async () => ({ id: 'run-1' })),
}));
const logError = vi.hoisted(() => vi.fn());
vi.mock('../lib/logger.js', () => ({ logger: { error: logError, warn: vi.fn(), info: vi.fn() } }));
vi.mock('./attachment-service.js', () => ({
  listSessionAttachmentsByIds: vi.fn(async (_s: string, ids: string[]) =>
    ids.map((id) => ({ id, name: `${id}.png` })),
  ),
}));
const applyAutoTitleAsync = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('./auto-title.js', () => ({ applyAutoTitleAsync }));
const broadcastSession = vi.hoisted(() => vi.fn());
const broadcastTurnAppended = vi.hoisted(() => vi.fn());
vi.mock('./broadcast.js', () => ({ broadcastSession, broadcastTurnAppended }));
vi.mock('./ports.js', () => ({
  agentSessionsPorts: () => ({
    boxIsListening: () => {
      state.calls.push('boxIsListening');
      return state.listening;
    },
    buildChatPreamble: async () => {
      if (state.preambleFails) throw new Error('preamble down');
      return 'PREAMBLE\n';
    },
    readContentLanguage: async () => ({
      contentLanguage: 'vi',
      keepTermsInEnglish: [],
      source: 'document',
      revision: 7,
    }),
    resolveSessionMcpServers: async () => ({ mcpServers: { forge: { url: 'x' } } }),
    sendToBoxNow: (deviceId: string, envelope: never) => {
      state.frames.push({ deviceId, envelope });
      return state.delivered;
    },
    toolReference: async () => 'TOOLS',
  }),
}));
vi.mock('./session-events.js', () => ({
  seedTurn: vi.fn(async (_tx: unknown, _id: string, a: Record<string, unknown>) => {
    state.seeded.push(a);
    return { lastSeq: 41 };
  }),
}));
vi.mock('./session-transition.js', () => ({
  transitionSessions: vi.fn(async (_exec: unknown, args: Record<string, unknown>) => {
    state.transitions.push(args);
    return { rows: [{ id: SESSION_ID }], refusals: [] };
  }),
}));
vi.mock('./turns-helpers.js', () => ({
  readTranscript: vi.fn(async () => {
    state.calls.push('readTranscript');
    return state.transcript;
  }),
  writeTranscript: vi.fn(async (_tx: unknown, id: string, messages: unknown[]) => {
    state.written.push({ id, messages });
    return { appended: [{ turnIndex: messages.length - 1 }] };
  }),
}));

const { dispatchChatTurn } = await import('./chat-turn.js');
const { ROOM_AGENT_MODEL, ROOM_AGENT_FALLBACK_MODEL, markRoomModelLimited, clearRoomModelLimits } =
  await import('./room-model.js');

let base: Record<string, unknown>;

function sessionOf(over: Record<string, unknown> = {}) {
  base = {
    id: SESSION_ID,
    projectId: PROJECT_ID,
    userId: 'u-1',
    deviceId: 'd-1',
    pipelineRunId: 'run-1',
    title: 'Mine',
    status: 'idle',
    repoPath: '/r',
    claudeSessionId: 'claude-old',
    startedAt: new Date(0),
    kind: 'chat',
    metadata: { deviceId: 'd-1' },
    ...over,
  };
  return base as never;
}

const project = { id: PROJECT_ID, slug: 'forge' };
const frame = () => state.frames[0]?.envelope;
/** The keys a turn merges into the row's metadata: the one JSON parameter of its `||` merge. */
const metaWritten = () => {
  const merge = state.set[0]?.metadata as { queryChunks: unknown[] } | undefined;
  const json = merge?.queryChunks.find((c): c is string => typeof c === 'string');
  if (json === undefined) throw new Error('the turn wrote no metadata merge');
  return JSON.parse(json) as Record<string, unknown>;
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  Object.assign(state, {
    run: { status: 'running', kind: 'interactive' },
    delivered: 1,
    listening: true,
    boundPath: '/r',
    preambleFails: false,
    transcript: [{ type: 'user', content: 'earlier' }],
    box: { name: 'box-1', capabilities: { confinedChatNetwork: true } },
  });
  for (const k of ['set', 'transitions', 'frames', 'written', 'seeded', 'calls'] as const) {
    state[k].length = 0;
  }
});

describe('dispatchChatTurn: a support room agent runs on the pinned model', () => {
  const room = (metadata: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
    session: sessionOf({ metadata: { deviceId: 'd-1', ...metadata } }),
    project,
    client: { deviceId: 'd-1' },
    message: 'x',
    credential: 'turn-token',
    ...extra,
  });

  it('a room session starts with the one pinned model and records which model answered', async () => {
    await dispatchChatTurn(room({ supportRoom: true }));
    expect(frame()?.data.model).toBe(ROOM_AGENT_MODEL);
    expect(metaWritten()).toMatchObject({ answeringModel: ROOM_AGENT_MODEL });
  });

  it('a resumed room turn is pinned too, and a caller cannot ask for another model', async () => {
    await dispatchChatTurn(room({ supportRoom: true, model: 'haiku' }, { model: 'haiku' }));
    expect(frame()?.event).toBe('agent:send');
    expect(frame()?.data.model).toBe(ROOM_AGENT_MODEL);
  });

  it('a room turn runs on the second model while the pinned one is limited, and the session says so', async () => {
    markRoomModelLimited(ROOM_AGENT_MODEL, null);
    try {
      await dispatchChatTurn(room({ supportRoom: true }));
      expect(frame()?.data.model).toBe(ROOM_AGENT_FALLBACK_MODEL);
      expect(metaWritten()).toMatchObject({
        answeringModel: ROOM_AGENT_FALLBACK_MODEL,
        answeringModelFellBack: true,
      });
    } finally {
      clearRoomModelLimits();
    }
  });

  it('every other agent keeps its own model: a chat session is not pinned', async () => {
    await dispatchChatTurn(room({}));
    expect(frame()?.data).not.toHaveProperty('model');
    expect(metaWritten()).not.toHaveProperty('answeringModel');
  });
});

describe('dispatchChatTurn: a pre-built turn records the language its text told (ISS-2166 c2)', () => {
  it('records the told language in its own context, on a resumed turn too, never reading another', async () => {
    const language = {
      contentLanguage: 'en',
      keepTermsInEnglish: ['PR'],
      source: 'document' as const,
      revision: 3,
    };
    await dispatchChatTurn({
      session: sessionOf({}),
      project,
      client: { deviceId: 'd-1' },
      message: 'BUILT',
      preBuilt: true,
      told: { language, context: 'artifact' },
    });
    expect(metaWritten().contentLanguage).toEqual({ ...language, context: 'artifact' });
    expect(frame()?.data).toMatchObject({ message: 'BUILT' });
  });
});
