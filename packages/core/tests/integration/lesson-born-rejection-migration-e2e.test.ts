// Migration 0928 (ISS-2096 c32): a kept rejection of a suggestion on a lesson-born item is set aside.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { groundBefore, type MigrationGround } from '../helpers/migration-ground.js';

const TAG = '0928_a_rejected_suggestion_on_a_lesson_born_item_corrects_nothing';

let ground: MigrationGround;

beforeAll(async () => {
  ground = await groundBefore(TAG);
}, 300_000);

afterAll(async () => {
  await ground.drop();
});

describe(TAG, () => {
  it('sets aside the rejections kept on lesson-born items and leaves every other one', async () => {
    const m = await ground.fresh();
    try {
      const person = randomUUID();
      const orgId = randomUUID();
      const projectId = randomUUID();
      await m.sql`INSERT INTO users (id, email, password_hash, kind) VALUES (${person}, ${`${person}@forge.test`}, '!x', 'human')`;
      await m.sql`INSERT INTO organizations (id, slug, name, is_personal, created_by) VALUES (${orgId}, ${`org-${orgId.slice(0, 8)}`}, 'Org', false, ${person})`;
      await m.sql`INSERT INTO projects (id, slug, name, org_id, created_by) VALUES (${projectId}, ${`p-${projectId.slice(0, 8)}`}, 'Atlas', ${orgId}, ${person})`;
      const items = [
        ['lesson-rejected', `lesson-process/${randomUUID()}`],
        ['other-rejected', 'bug:the logo is blue'],
      ] as const;
      for (const [i, [name, signal]] of items.entries()) {
        const fb = randomUUID();
        const sid = randomUUID();
        await m.sql`INSERT INTO feedback (id, project_id, fb_seq, kind, title, where_seen, status, reported_by, reporter_agency, signal_key)
          VALUES (${fb}, ${projectId}, ${i + 1}, 'change_request', ${name}, 'Forge', 'new', ${person}, 'agent', ${signal})`;
        await m.sql`INSERT INTO suggestions (id, project_id, kind, feedback_id, payload, fingerprint, status, producer_kind, decided_by, reason, decided_at)
          VALUES (${sid}, ${projectId}, 'feedback_triage', ${fb}, '{}'::jsonb, ${name}, 'rejected', 'agent', ${person}, 'no', now())`;
        await m.sql`INSERT INTO corrections (project_id, source, source_ref, item_kind, item_id, item_key, reason, agency)
          VALUES (${projectId}, 'suggestion_rejected', ${sid}, 'suggestion', ${sid}, ${`FB-${i + 1}`}, ${`${name} reason`}, 'human')`;
      }

      await m.migrate();

      const after = await m.sql<{ reason: string; rejected: boolean; why: string | null }[]>`
        SELECT reason, rejected_at IS NOT NULL AS rejected, rejected_reason AS why FROM corrections ORDER BY reason`;
      expect(after.map((r) => [r.reason, r.rejected])).toEqual([
        ['lesson-rejected reason', true],
        ['other-rejected reason', false],
      ]);
      expect(after[0]?.why).toContain('ISS-2096 c32');
    } finally {
      await m.drop();
    }
  });
});
