// REQ-111 BC-1, BC-4: a case read hands the lesson that should apply and counts its reuse hit.
//
// @direct-test-of packages/core/src/lessons/for-case.ts

import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import type { Doc } from '../helpers/ecosystem-world.js';
import { ok } from '../helpers/ecosystem-world.js';
import { createTestIssue } from '../helpers/factories.js';
import { approved, at, openLessonsWorld, say, w } from '../helpers/lessons-world.js';

openLessonsWorld();

describe('a case read hands the lesson that should apply and counts its reuse hit (REQ-111 BC-1, BC-4)', () => {
  it('hands the matching lesson with zero hits, then counts one when the issue comment applies it', async () => {
    const n = await approved(
      'When revising served guidance, update every applicable card, guide, and door behavior together.',
    );
    const seq = 9000 + Math.floor(Math.random() * 900);
    const issue = await createTestIssue(w.projectId, w.ownerId, seq, {
      status: 'open',
      createdAt: new Date(),
    });
    await db.execute(
      sql`UPDATE issues SET title = 'The card and the guide disagree', description = 'We revised the guidance this door serves; update the card, the guide and the door behavior.' WHERE id = ${issue.id}`,
    );
    const read = async () =>
      (await say('member', 'GET', `/api/issues/${issue.id}`)).json.lessons as Doc;
    const before = await read();
    expect(before.handed.map((h: Doc) => h.key)).toContain(`L-${n}`);
    expect(before).toMatchObject({ reuseHits: 0, applied: [] });
    ok(
      await say('member', 'POST', at('/lessons/applied'), {
        lessons: [n],
        output: { kind: 'issue', ref: issue.key },
      }),
    );
    expect(await read()).toMatchObject({ reuseHits: 1, applied: [`L-${n}`] });
  });
});
