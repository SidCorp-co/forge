// Migration 0915 (ISS-2096 c31, c32, c33): a lesson gains `step_read_at`; a decline or triage of an item the
// lessons pass filed, kept before, is set aside so it counts toward no lesson, and every other correction
// stays; the triage routing page teaches what such an item is.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { groundBefore, type MigrationGround } from '../helpers/migration-ground.js';

const TAG = '0915_a_lesson_reaches_forge_only_for_a_step_and_a_lesson_born_item_corrects_nothing';

let ground: MigrationGround;

beforeAll(async () => {
  ground = await groundBefore(TAG);
}, 120_000);

afterAll(async () => {
  await ground.drop();
});

describe(TAG, () => {
  it('sets aside the corrections kept from lesson-born items and leaves every other one', async () => {
    const m = await ground.fresh();
    try {
      const person = randomUUID();
      const orgId = randomUUID();
      const projectId = randomUUID();
      await m.sql`INSERT INTO users (id, email, password_hash, kind) VALUES (${person}, ${`${person}@forge.test`}, '!x', 'human')`;
      await m.sql`INSERT INTO organizations (id, slug, name, is_personal, created_by) VALUES (${orgId}, ${`org-${orgId.slice(0, 8)}`}, 'Org', false, ${person})`;
      await m.sql`INSERT INTO projects (id, slug, name, org_id, created_by) VALUES (${projectId}, ${`p-${projectId.slice(0, 8)}`}, 'Atlas', ${orgId}, ${person})`;
      const items = [
        ['lesson-declined', `lesson-process/${randomUUID()}`, 'feedback_declined'],
        ['lesson-triaged', `lesson-process/${randomUUID()}`, 'feedback_triaged'],
        ['other-declined', 'bug:the logo is blue', 'feedback_declined'],
      ] as const;
      for (const [i, [name, signal, source]] of items.entries()) {
        const id = randomUUID();
        await m.sql`INSERT INTO feedback (id, project_id, fb_seq, kind, title, where_seen, status, reported_by, reporter_agency, signal_key)
          VALUES (${id}, ${projectId}, ${i + 1}, 'change_request', ${name}, 'Forge', 'declined', ${person}, 'agent', ${signal})`;
        await m.sql`INSERT INTO corrections (project_id, source, source_ref, item_kind, item_id, item_key, reason, agency)
          VALUES (${projectId}, ${source}, ${`${id}:${name}`}, 'feedback', ${id}, ${`FB-${i + 1}`}, ${`${name} reason`}, 'human')`;
      }

      await m.migrate();

      const after = await m.sql<{ reason: string; rejected: boolean; why: string | null }[]>`
        SELECT reason, rejected_at IS NOT NULL AS rejected, rejected_reason AS why FROM corrections ORDER BY reason`;
      expect(after.map((r) => [r.reason, r.rejected])).toEqual([
        ['lesson-declined reason', true],
        ['lesson-triaged reason', true],
        ['other-declined reason', false],
      ]);
      expect(after[0]?.why).toContain('ISS-2096 c32');
      const [column] = await m.sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'lessons' AND column_name = 'step_read_at'`;
      expect(column?.n).toBe(1);
    } finally {
      await m.drop();
    }
  });
});
