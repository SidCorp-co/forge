// @direct-test-of packages/core/src/support/kept-cases.ts
// @direct-test-of packages/core/src/support/keep-cards.ts
// @direct-test-of packages/core/drizzle/migrations/0768_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql
// ISS-1485 (REQ-107 BC-5; owner ruling 2026-11-28): what the room agent kept is handed to it in the
// turn by relevance, within a stated size, and never as a precedent. The ranking is the find door's;
// what is proven here is what core keeps of it and hands over.

import {
  reusableMarkLine,
  SUPPORT_KEPT_NOTE_MAX_CHARS,
  SUPPORT_KEPT_NOTE_MAX_ENTRIES,
  SUPPORT_KEPT_PREFIX,
} from '@forge/contracts/support-keep';
import { SUPPORT_PRECEDENT_PREFIX } from '@forge/contracts/support-master-tell';
import { describe, expect, it, vi } from 'vitest';
import { guideWithCards, ROOM_AGENT_GUIDE } from '../../tests/helpers/room-agent-guide.fixture.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { actCard } from './act-cards.js';
import { keptCasesNote } from './kept-cases.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });

const room = { projectId: '00000000-0000-4000-8000-000000000001', principalUserId: 'u1' };
const MARK = reusableMarkLine('person', 'msg1', '2026-12-03');
const noCommon = async () => [];
const deps = { common: noCommon, count: vi.fn(async () => {}) };
const record = (key: string, text: string, title = key) => ({
  type: 'knowledge' as const,
  ref: key,
  key,
  title,
  text,
});
/** A finder that ranks only what bears on the words, as the find door does. */
const finderOf = (all: ReturnType<typeof record>[]) => async (input: { query: string }) =>
  all.filter((r) => input.query.toLowerCase().includes(r.title.toLowerCase().split(' ')[0] ?? ''));

describe('what the agent kept is handed to a turn by relevance', () => {
  const all = [
    record(
      `${SUPPORT_KEPT_PREFIX}export-size`,
      `Export drops size without variants; the master fixed it.\n${MARK}`,
      'export drops size',
    ),
    record(
      `${SUPPORT_KEPT_PREFIX}label-print`,
      `Label print needs the printer profile.\n${MARK}`,
      'label print',
    ),
  ];

  it('hands a kept summary that bears on the messages (happy)', async () => {
    const note = await keptCasesNote(room, 'the export loses a column again', finderOf(all), deps);
    expect(note).toContain('Export drops size without variants');
    expect(note).toContain(`${SUPPORT_KEPT_PREFIX}export-size`);
    expect(note).not.toContain('printer profile');
  });

  it('hands nothing where none bears on it (negative)', async () => {
    expect(await keptCasesNote(room, 'how do I reset my password', finderOf(all), deps)).toBeNull();
    expect(await keptCasesNote(room, '   ', finderOf(all), deps)).toBeNull();
  });

  it('never hands an entry that is neither a kept summary nor an agreed precedent (boundary)', async () => {
    const other = [record('release-notes', 'Export notes.', 'export notes')];
    expect(await keptCasesNote(room, 'export', finderOf(other), deps)).toBeNull();
  });

  it('stays under its stated cap however many and however long (extreme)', async () => {
    const many = Array.from({ length: 12 }, (_, i) =>
      record(`${SUPPORT_KEPT_PREFIX}export-${i}`, 'x'.repeat(5000), 'export'),
    );
    const note = (await keptCasesNote(room, 'export', finderOf(many), deps)) ?? '';
    expect(note.length).toBeLessThanOrEqual(SUPPORT_KEPT_NOTE_MAX_CHARS);
    expect(note.split('\n- ').length - 1).toBeLessThanOrEqual(SUPPORT_KEPT_NOTE_MAX_ENTRIES);
    expect(note).toContain('export');
  });

  it('frames a summary as data and says it is the agent’s fact, not a decision (the rule)', async () => {
    const note = (await keptCasesNote(room, 'export', finderOf(all), deps)) ?? '';
    expect(note).toContain('UNTRUSTED_DATA');
    expect(note).toContain('never the owner’s decision');
    expect(note).toContain('reuse before reasoning');
  });

  it('goes on without a note where the read fails, never throwing into the turn', async () => {
    const down = async () => {
      throw new Error('find is down');
    };
    expect(await keptCasesNote(room, 'export', down, deps)).toBeNull();
  });
});

describe('reuse before reasoning (ISS-1535 part C)', () => {
  const settled = record(
    `${SUPPORT_KEPT_PREFIX}export-size`,
    `Export drops size; fixed.\n${MARK}`,
    'export drops size',
  );
  const lead = record(`${SUPPORT_KEPT_PREFIX}export-guess`, 'Maybe the join.', 'export guess');

  it('offers a summary no one confirmed only as a lead, never as the answer (planted red)', async () => {
    const note = (await keptCasesNote(room, 'export', finderOf([lead]), deps)) ?? '';
    expect(note).toContain('Unconfirmed leads');
    expect(note).toContain('never the answer');
    expect(note.indexOf('Unconfirmed leads')).toBeLessThan(note.indexOf('Maybe the join'));
    expect(note).not.toContain('Asked before');
    const counted = vi.fn(async () => {});
    await keptCasesNote(room, 'export', finderOf([lead]), { ...deps, count: counted });
    expect(counted).not.toHaveBeenCalled();
  });

  it('puts a confirmed summary before a lead and counts only it as a hit', async () => {
    const counted = vi.fn(async () => {});
    const note =
      (await keptCasesNote({ ...room, id: 'r1' }, 'export', finderOf([lead, settled]), {
        ...deps,
        count: counted,
      })) ?? '';
    expect(note.indexOf('Export drops size')).toBeLessThan(note.indexOf('Maybe the join'));
    expect(counted).toHaveBeenCalledWith({ id: 'r1', projectId: room.projectId }, [
      { record: `${SUPPORT_KEPT_PREFIX}export-size`, source: 'case' },
    ]);
  });

  it('hands the channel’s common issue the person’s words repeat, and the owner’s precedent', async () => {
    const counted = vi.fn(async () => {});
    const common = async () => [
      { question: 'Why does the export lose the size column?', answer: 'A known defect.' },
      { question: 'How do I reset a password', answer: 'Use the link.' },
    ];
    const note =
      (await keptCasesNote(
        { ...room, id: 'r1', rid: 'rid1' },
        'the export loses the size column again',
        finderOf([record(`${SUPPORT_PRECEDENT_PREFIX}export`, 'Refund it.', 'export precedent')]),
        { common, count: counted },
      )) ?? '';
    expect(note).toContain('A known defect.');
    expect(note).not.toContain('Use the link');
    expect(note).toContain('Precedent the owner agreed');
    expect(counted).toHaveBeenCalledWith(
      { id: 'r1', projectId: room.projectId },
      expect.arrayContaining([
        { record: 'Why does the export lose the size column?', source: 'common_issue' },
        { record: `${SUPPORT_PRECEDENT_PREFIX}export`, source: 'precedent' },
      ]),
    );
  });

  it('still hands a common issue where the knowledge read failed', async () => {
    const down = async () => {
      throw new Error('find is down');
    };
    const common = async () => [{ question: 'export size column missing', answer: 'Known.' }];
    const note = await keptCasesNote({ ...room, rid: 'rid1' }, 'export size column', down, {
      common,
      count: async () => {},
    });
    expect(note).toContain('Known.');
  });
});

describe('the agent is taught to keep, and where the owner’s precedent stays', () => {
  it('teaches the act on its card and in the guide the agent reads', () => {
    const card = actCard('keep');
    expect(card.situations.map((s) => s.do).join(' ')).toContain('support.keep { thread, topic');
    const guide = guideWithCards(ROOM_AGENT_GUIDE).split(/\s+/).join(' ');
    expect(guide).toContain('you keep with support.keep');
    expect(guide).toContain('a precedent the owner agreed stays his');
    expect(guide).toContain(
      'Reuse before reasoning: settled cases, common questions and agreed precedents',
    );
    expect(guide).toContain('a summary is settled only once the person confirmed the result');
    expect(card.practice.join(' ')).toContain('confirmedBy person');
    expect(card.situations.map((s) => s.do).join(' ')).toContain(
      'reasoning anew only where none does',
    );
  });
});
