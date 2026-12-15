// A direct variable write names the issue that needs it (ISS-1831): resolved on the project, kept on
// the history row by the caller, and noted on the issue in the write's own transaction.

import type { VariableRefusalCode } from '@forge/contracts/variables';
import { and, eq } from 'drizzle-orm';
import { insertComment } from '../comments/service.js';
import { db, type Tx } from '../db/client.js';
import { issues } from '../db/schema.js';
import { refuser } from '../lib/refusal.js';

const refuse = refuser<VariableRefusalCode>('VARIABLE_REFUSED');

/** The issue a variable write or proposal names on this project, by uuid or by its key (`ISS-12`). */
export async function issueOf(projectId: string, ref: string): Promise<string> {
  const seq = /^[A-Za-z][A-Za-z0-9]*-([1-9][0-9]*)$/.exec(ref)?.[1];
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ref);
  const [row] =
    seq || uuid
      ? await db
          .select({ id: issues.id })
          .from(issues)
          .where(
            and(
              eq(issues.projectId, projectId),
              seq ? eq(issues.issSeq, Number(seq)) : eq(issues.id, ref),
            ),
          )
          .limit(1)
      : [];
  if (!row) {
    throw refuse(
      'VARIABLE_PROPOSAL_ISSUE_UNKNOWN',
      `this project holds no issue ${ref}; a variable write or proposal names the issue that needs the change, by its key or uuid.`,
      '/issue',
    );
  }
  return row.id;
}

/**
 * A direct write for an issue is noted on it in the write's own transaction (ISS-1831): the writer
 * composes nothing, and the note carries the key, scope and fingerprint, never a value.
 */
export async function noteOnIssue(
  tx: Tx,
  caller: { userId: string; agency: 'human' | 'agent' },
  issueId: string | null,
  act: 'added' | 'changed' | 'deleted',
  row: { key: string; environment: string | null },
  fingerprint: string | null,
): Promise<void> {
  if (!issueId) return;
  await insertComment(
    {
      issueId,
      authorId: caller.userId,
      authorDeviceId: null,
      parentId: null,
      intent: 'note',
      writtenLang: 'en',
      body: `Variable ${row.key} ${act} on ${row.environment === null ? 'every environment' : `environment ${row.environment}`} by ${caller.agency === 'agent' ? "the project's master" : 'a project admin'} through the variables door${fingerprint ? ` (fingerprint ${fingerprint})` : ''}. Recorded in the variables audit against this issue; no value is held here.`,
    },
    tx,
  );
}
