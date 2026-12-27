// @direct-test-of packages/core/src/conversations/tree-ledgers.ts
// @direct-test-of packages/core/src/conversations/tree-shared.ts
// @direct-test-of packages/core/drizzle/migrations/0835_a_ruling_on_any_basis_carries_the_message_it_stands_on.sql
// @direct-test-of packages/core/drizzle/migrations/0825_a_ruling_carries_when_it_was_said_and_one_issue_holds_one_open_root.sql

import { readFileSync } from 'node:fs';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { conversationDecisions } from '../../src/db/schema-conversation-tree.js';
import { conversationMessages } from '../../src/db/schema-conversations.js';
import { runMigrationStatements } from '../helpers/channel-tree-migration.js';
import {
  call,
  code,
  detail,
  room,
  say,
  type TreeWorld,
  treeWorld,
} from '../helpers/conversation-tree-world.js';
import { closeWorld } from '../helpers/ecosystem-world.js';

let w: TreeWorld;
const SAID = '2026-12-23T06:30:00.000Z';

beforeAll(async () => {
  w = await treeWorld();
}, 120_000);

afterAll(closeWorld);

const ruling = (over: Record<string, unknown>) => ({
  decidedBy: w.ownerId,
  subject: 'Whether to create the second login app',
  statement: 'The owner wants the second app created',
  ...over,
});

describe('a ruling is dated by when the person said it (c5)', () => {
  it('stores the source message and reads its time back as the ruling’s', async () => {
    const m = await say(w.groupA, { userId: w.ownerId }, 'go ahead and create it');
    await db
      .update(conversationMessages)
      .set({ createdAt: new Date(SAID) })
      .where(eq(conversationMessages.id, m));
    const made = await call(
      w.ownerTok,
      'POST',
      room(w.groupA, '/decisions'),
      ruling({ evidence: [m] }),
    );
    expect(made.status, detail(made)).toBe(201);
    const read = await call(w.ownerTok, 'GET', room(w.groupA, '/decisions'));
    const [held] = read.body.decisions as Record<string, string>[];
    expect([held?.decidedAt, held?.saidAt, held?.sourceMessage]).toEqual([SAID, SAID, m]);
    expect(Date.parse(String(held?.recordedAt))).toBeGreaterThan(Date.parse(SAID) - 1);
    expect(held?.recordedAt).not.toBe(SAID);
  });

  it('backfills a ruling recorded before from its newest message (0821)', async () => {
    const older = await say(w.groupA, { userId: w.ownerId }, 'maybe the second one');
    const newer = await say(w.groupA, { userId: w.ownerId }, 'yes, that one');
    await db
      .update(conversationMessages)
      .set({ createdAt: new Date(SAID) })
      .where(eq(conversationMessages.id, newer));
    await db
      .update(conversationMessages)
      .set({ createdAt: new Date('2026-12-20T00:00:00.000Z') })
      .where(eq(conversationMessages.id, older));
    const made = await call(
      w.ownerTok,
      'POST',
      room(w.groupA, '/decisions'),
      ruling({ subject: 'An old choice', evidence: [older, newer] }),
    );
    expect(made.status, detail(made)).toBe(201);
    const id = String(made.body.id);
    await db.transaction(async (tx) => {
      await tx.execute(
        sql`ALTER TABLE conversation_decisions DROP CONSTRAINT conversation_decisions_said_chk`,
      );
      await tx.execute(
        sql`UPDATE conversation_decisions SET said_at = NULL, source_message_id = NULL WHERE id = ${id}::uuid`,
      );
      expect(await runMigrationStatements(tx, 'UPDATE "conversation_decisions"')).toBe(1);
      const [row] = await tx
        .select()
        .from(conversationDecisions)
        .where(eq(conversationDecisions.id, id));
      expect([row?.sourceMessageId, row?.saidAt?.toISOString()]).toEqual([newer, SAID]);
      await tx.execute(
        sql`ALTER TABLE conversation_decisions ADD CONSTRAINT conversation_decisions_said_chk CHECK (said_at IS NOT NULL AND source_message_id IS NOT NULL)`,
      );
    });
  });

  it('refuses a ruling attributed to a person with no message of theirs (TREE_DECISION_SOURCE_MISSING)', async () => {
    for (const over of [{}, { evidence: [] }]) {
      const r = await call(
        w.ownerTok,
        'POST',
        room(w.groupB, '/decisions'),
        ruling({ subject: 'Another choice', ...over }),
      );
      expect([r.status, code(r)], detail(r)).toEqual([422, 'TREE_DECISION_SOURCE_MISSING']);
    }
  });

  it('dates an assumption that cites a person’s message by that message, and 0835 dates the old ones', async () => {
    const m = await say(w.groupB, { userId: w.ownerId }, 'whatever you think');
    await db
      .update(conversationMessages)
      .set({ createdAt: new Date(SAID) })
      .where(eq(conversationMessages.id, m));
    const made = await call(
      w.ownerTok,
      'POST',
      room(w.groupB, '/decisions'),
      ruling({
        subject: 'A layout',
        evidence: [m],
        basis: 'assumption',
        conditions: 'assumed from the last layout',
      }),
    );
    expect(made.status, detail(made)).toBe(201);
    expect([made.body.saidAt, made.body.sourceMessage, made.body.decidedAt]).toEqual([
      SAID,
      m,
      SAID,
    ]);
    const id = String(made.body.id);
    const file = readFileSync(
      new URL(
        '../../drizzle/migrations/0835_a_ruling_on_any_basis_carries_the_message_it_stands_on.sql',
        import.meta.url,
      ),
      'utf8',
    );
    await db.transaction(async (tx) => {
      await tx.execute(
        sql`ALTER TABLE conversation_decisions DROP CONSTRAINT conversation_decisions_said_chk`,
      );
      await tx.execute(
        sql`UPDATE conversation_decisions SET said_at = NULL, source_message_id = NULL WHERE id = ${id}::uuid`,
      );
      // the check as it stood before 0835, which the file drops and widens
      await tx.execute(
        sql`ALTER TABLE conversation_decisions ADD CONSTRAINT conversation_decisions_said_chk CHECK (basis <> 'stated' OR (said_at IS NOT NULL AND source_message_id IS NOT NULL))`,
      );
      for (const statement of file.split('--> statement-breakpoint')) {
        await tx.execute(sql.raw(statement));
      }
      const [row] = await tx
        .select()
        .from(conversationDecisions)
        .where(eq(conversationDecisions.id, id));
      expect([row?.sourceMessageId, row?.saidAt?.toISOString()]).toEqual([m, SAID]);
    });
  });
});
