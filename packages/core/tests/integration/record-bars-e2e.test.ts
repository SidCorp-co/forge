import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // the bot's token is sealed in the integration vault
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { readUnlinkedIdeas, workingDayCutoff } from '../../src/support/owner-ideas.js';
import { handQuotesOwed, readQuotedRecords } from '../../src/support/record-bars.js';
import { createTestFeedback, createTestRequirement } from '../helpers/factories.js';
import { AgentWorld, OWNER_ID } from '../helpers/support-agent-world.js';

// @direct-test-of packages/core/src/support/owner-ideas.ts
// @direct-test-of packages/core/src/support/record-bars.ts
//
// ISS-1541 (REQ-117 BC-5, BC-6): over the real tables, the planted rows each rule must find and the ones
// it must leave: an owner idea with no record after a working day, and a record write carrying a long
// quoted utterance of a person.

const w = new AgentWorld();
let roomId = '';
const NOW = new Date('2026-12-03T12:00:00Z');
const LONG = 'The owner wants the board to show every blocked issue with the reason it is blocked.';
const QUOTE = Array.from({ length: 30 }, (_, i) => `said${i}`).join(' ');

const put = (
  thread: string,
  at: string,
  key: string | null,
  text: string,
  extra: { kind?: string; actor?: string; feedbackId?: string } = {},
) =>
  db.execute(sql`INSERT INTO support_actions
    (room_id, project_id, thread, kind, actor_kind, actor_key, input, feedback_id, created_at)
    VALUES (${roomId}::uuid, ${w.projectId}::uuid, ${thread}, ${extra.kind ?? 'message_in'},
      ${extra.actor ?? 'member'}, ${key}, ${JSON.stringify({ text })}::jsonb,
      ${extra.feedbackId ?? null}::uuid, ${at}::timestamptz)`);

beforeAll(async () => {
  await w.openAgent();
  roomId = String((await w.rooms()).find((r) => r.rid === w.rid)?.id);
  // owed: the owner's idea, a working day old, nothing recorded
  await put('t-owed', '2026-12-01T10:00:00Z', OWNER_ID, LONG);
  // not owed: a Feedback the agent recorded in the thread since
  await createTestFeedback(w.projectId, w.ownerId, 901);
  const [fbRow] = (await db.execute(
    sql`SELECT id FROM feedback WHERE project_id = ${w.projectId}::uuid AND fb_seq = 901`,
  )) as unknown as { id: string }[];
  const fb = String(fbRow?.id);
  await put('t-linked', '2026-12-01T10:00:00Z', OWNER_ID, LONG);
  await put('t-linked', '2026-12-01T11:00:00Z', null, 'recorded', {
    kind: 'feedback_recorded',
    actor: 'session',
    feedbackId: fb,
  });
  // not owed: someone else's long message, the owner's short one, one under a day old, one past the week
  await put('t-other', '2026-12-01T10:00:00Z', 'someone-else', LONG);
  await put('t-short', '2026-12-01T10:00:00Z', OWNER_ID, 'ok thanks');
  await put('t-fresh', '2026-12-03T08:00:00Z', OWNER_ID, LONG);
  await put('t-old', '2026-11-20T10:00:00Z', OWNER_ID, LONG);
  // the records: a long quote in a knowledge entry, in a memory and in a criterion; short ones beside
  await db.execute(sql`INSERT INTO knowledge_entries (project_id, kind, slug, title, body, updated_at)
    VALUES (${w.projectId}::uuid, 'rule', 'quoted-rule', 'Quoted', ${`He said "${QUOTE}" so do it`}, ${NOW.toISOString()}::timestamptz),
           (${w.projectId}::uuid, 'rule', 'plain-rule', 'Plain', ${'A rule in its own words, with "a short term" kept.'}, ${NOW.toISOString()}::timestamptz)`);
  await db.execute(sql`INSERT INTO memories (project_id, source, source_ref, text_content, updated_at)
    VALUES (${w.projectId}::uuid, 'note', 'n-1', ${`> ${QUOTE}`}, ${NOW.toISOString()}::timestamptz)`);
  const req = await createTestRequirement(w.projectId, 4141, 'Quoted requirement');
  await db.execute(sql`INSERT INTO requirement_revisions
    (requirement_id, revision, state, spec, author_id, author_agency)
    VALUES (${req.id}::uuid, 1, 'draft', '{}'::jsonb, ${w.ownerId}::uuid, 'human')`);
  await db.execute(sql`INSERT INTO requirement_criteria (requirement_id, code, body, since_revision, created_at)
    VALUES (${req.id}::uuid, 'BC-1', ${`Owner: “${QUOTE}”`}, 1, ${NOW.toISOString()}::timestamptz),
           (${req.id}::uuid, 'BC-2', 'The board shows each blocked issue.', 1, ${NOW.toISOString()}::timestamptz)`);
}, 120_000);

afterAll(() => w.stop());

describe('an owner idea with no record after a working day (BC-6)', () => {
  it('finds only the owner’s long, unlinked, old-enough message of the week', async () => {
    const ideas = await readUnlinkedIdeas(
      w.projectId,
      new Date(NOW.getTime() - 7 * 86_400_000),
      workingDayCutoff(NOW),
    );
    expect(ideas.map((i) => i.thread)).toEqual(['t-owed']);
  });

  it('a later day reaches the message that was too fresh the day before', async () => {
    const later = await readUnlinkedIdeas(
      w.projectId,
      new Date(NOW.getTime() - 7 * 86_400_000),
      workingDayCutoff(new Date('2026-12-04T12:00:00Z')),
    );
    expect(later.map((i) => i.thread).sort()).toEqual(['t-fresh', 't-owed']);
  });
});

describe('a long quoted utterance in a record write (BC-5)', () => {
  it('names the knowledge entry, the memory and the criterion that carry one, and not the short quote', async () => {
    const found = await readQuotedRecords(
      w.projectId,
      new Date(NOW.getTime() - 86_400_000),
      new Date(NOW.getTime() + 86_400_000),
    );
    expect(found.map((r) => r.ref).sort()).toEqual([
      'REQ-4141 BC-1',
      'knowledge quoted-rule',
      'memory note:n-1',
    ]);
  });

  it('a window the writes fall outside finds nothing', async () => {
    const found = await readQuotedRecords(
      w.projectId,
      new Date('2026-11-01T00:00:00Z'),
      new Date('2026-11-02T00:00:00Z'),
    );
    expect(found).toEqual([]);
  });
});

describe('the owed rewrite of a quoted record reaches the Audit (BC-5)', () => {
  it('records one open debt per quoted record, naming the record and never the quote, once', async () => {
    const found = await readQuotedRecords(
      w.projectId,
      new Date(NOW.getTime() - 86_400_000),
      new Date(NOW.getTime() + 86_400_000),
    );
    expect(await handQuotesOwed(w.projectId, found)).toBe(3);
    expect(await handQuotesOwed(w.projectId, found)).toBe(0);
    const rows = (await db.execute(
      sql`SELECT location, detail, check_name FROM delivery_debts
           WHERE project_id = ${w.projectId}::uuid AND cleared_at IS NULL ORDER BY location`,
    )) as unknown as { location: string; detail: string; check_name: string }[];
    expect(rows.map((r) => r.location).sort()).toEqual([
      'REQ-4141 BC-1',
      'knowledge quoted-rule',
      'memory note:n-1',
    ]);
    expect(rows.every((r) => r.check_name === 'quoted_utterance')).toBe(true);
    expect(rows.some((r) => r.detail.includes('said3'))).toBe(false);
  });
});
