// @direct-test-of packages/core/src/support/room-incident-note.ts
// @direct-test-of packages/core/src/support/room-incident-watch.ts
// @direct-test-of packages/core/src/support/room-incident-store.ts
// REQ-138 revision 4 (ISS-2138): a complaint puts its thread in careful mode and pauses nothing; only an explicit stop
// recorded in a thread holds the agent's posts in that thread. Red on the code that read the pause room-wide.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IncidentRow } from './room-incident-store.js';
import type { RoomRow } from './store.js';

const state = vi.hoisted(() => ({
  shown: [] as unknown[],
  stoppedIn: vi.fn(async (_room: string, _thread: string): Promise<unknown> => null),
  anyway: vi.fn(async () => {}),
}));

vi.mock('./room-incident-store.js', () => ({
  shownIncidents: async () => state.shown,
  stoppedIn: state.stoppedIn,
  addPostAnyway: state.anyway,
  quoteOf: (l: unknown) => l,
  recentLines: async () => [],
  unansweredPostsOf: () => [],
}));
vi.mock('./room-incident-careful.js', () => ({
  threadDecisionLines: async (_room: string, thread: string) =>
    thread === 'A' ? ['tung on "label": print it from the order page (decision d1)'] : [],
}));
vi.mock('./room-incident-tell.js', () => ({ tellIncident: async () => {} }));
vi.mock('./master-voice.js', () => ({}));
vi.mock('./store.js', () => ({ roomById: async () => null }));

const { incidentNote, postReadFacts, withIncidents } = await import('./room-incident-note.js');
const { readAgentPost } = await import('./room-incident-watch.js');

const room = { id: 'room-1', projectId: 'p1' } as unknown as RoomRow;
const incident = (over: Partial<IncidentRow>): IncidentRow =>
  ({
    id: 'inc-942f4bad',
    projectId: 'p1',
    roomId: 'room-1',
    rid: 'rid',
    thread: 'A',
    signal: 'complaint',
    state: 'standing',
    quotes: [{ messageId: 'm1', thread: 'A', author: 'tung', text: 'đuổi thằng babo đi', at: 't' }], // i18n-allow: the Vietnamese stop word a person says, read by meaning
    stoppedAt: null,
    stopMessageId: null,
    stopWord: null,
    word: null,
    resumedAt: null,
    createdAt: new Date('2026-12-24T02:50:00Z'),
    ...over,
  }) as IncidentRow;

beforeEach(() => {
  state.shown = [];
  state.stoppedIn.mockReset();
  state.stoppedIn.mockResolvedValue(null);
  state.anyway.mockClear();
});

describe('a complaint puts its own thread in careful mode and nothing else', () => {
  it('carries the thread’s decisions and the quote into that thread’s turn, and asks the reply to cite what it changed', async () => {
    state.shown = [incident({})];
    const out = await withIncidents(room, 'messages', new Set(['A']));
    expect(out).toContain('careful mode');
    expect(out).toContain('đuổi thằng babo đi'); // i18n-allow: the Vietnamese stop word a person says, read by meaning
    expect(out).toContain('print it from the order page');
    expect(out).toContain('says what you changed');
    expect(out).toContain('"thread":"A"');
    expect(out).not.toMatch(/post nothing|STOP POSTING|until the project's owner/i);
  });

  it('gives another thread of the room no incident note at all', async () => {
    state.shown = [incident({})];
    expect(await withIncidents(room, 'messages', new Set(['B']))).toBe('messages');
  });

  it('is told to stop on an explicit stop alone, in that thread', () => {
    const stopped = incident({
      stoppedAt: new Date('2026-12-24T03:00:00Z'),
      stopMessageId: 'm9',
      stopWord: 'dừng', // i18n-allow: the Vietnamese stop word a person says, read by meaning
    });
    const note = incidentNote(stopped);
    expect(note).toContain('You are stopped in this thread');
    expect(note).toContain('other threads of the room are not affected');
    expect(incidentNote(incident({}))).not.toContain('You are stopped');
  });

  it('carries the word of a complaint’s author as it carries an owner’s, scoped to the thread', () => {
    const note = incidentNote(
      incident({
        state: 'resumed',
        word: 'ok, cho trả lời tiếp', // i18n-allow: the Vietnamese stop word a person says, read by meaning
        resumedAt: new Date('2026-12-24T04:00:00Z'),
      }),
    );
    expect(note).toContain('ok, cho trả lời tiếp'); // i18n-allow: the Vietnamese stop word a person says, read by meaning
    expect(note).toContain('thread A again');
  });
});

describe('a post is flagged only where an explicit stop stands in its own thread', () => {
  const post = { messageId: 'p1', thread: 'A', text: 'Dạ em xin lỗi.' }; // i18n-allow: the Vietnamese stop word a person says, read by meaning

  it('keeps and flags nothing for a complaint with no stop (planted: the old code kept it as a post made anyway)', async () => {
    const read = await readAgentPost(room, post);
    expect(read.stopped).toBeNull();
    expect(state.anyway).not.toHaveBeenCalled();
    expect(postReadFacts(read, room).join('\n')).not.toContain('stopped');
  });

  it('reads the stop of the post’s own thread, never the room’s', async () => {
    state.stoppedIn.mockImplementation(async (_r, thread) =>
      thread === 'A' ? incident({ stoppedAt: new Date(), stopMessageId: 'm9' }) : null,
    );
    const here = await readAgentPost(room, post);
    expect(here.stopped?.id).toBe('inc-942f4bad');
    expect(state.anyway).toHaveBeenCalledOnce();
    expect(postReadFacts(here, room).join('\n')).toContain('holds you stopped in this thread');
    state.anyway.mockClear();
    const there = await readAgentPost(room, { ...post, thread: 'B' });
    expect(there.stopped).toBeNull();
    expect(state.anyway).not.toHaveBeenCalled();
  });
});

describe('the room-wide pause model is gone from the code', () => {
  it('has no reader of a room-wide pause left in the support or masters modules', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const files = [
      ...readdirSync(here).map((f) => join(here, f)),
      ...readdirSync(join(here, '..', 'masters')).map((f) => join(here, '..', 'masters', f)),
    ].filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
    const offenders = files.filter((f) =>
      /ROOM_INCIDENT_PAUSES|\bpauseOf\(|resumeRoom|post nothing in this room, in any thread/.test(
        readFileSync(f, 'utf8'),
      ),
    );
    expect(offenders).toEqual([]);
  });
});
