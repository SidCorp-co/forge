// A direct variable write names the issue that needs it (ISS-1831): resolved on the project, kept on
// the history row by the caller, and noted on the issue in the write's own transaction.

import type { VariableAskKind, VariableRefusalCode } from '@forge/contracts/variables';
import { and, eq } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import { issues } from '../db/schema.js';
import { refuser } from '../lib/refusal.js';
import { projectConfigPorts } from './ports.js';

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

export interface ProposalAnchor {
  issueId: string | null;
  asked: { kind: VariableAskKind; id: string; by: string | null } | null;
}

/**
 * What a proposal stands on (ISS-2321 c11): the issue that needs it, the room message or case a person
 * asked in, or both. One naming neither is refused by name, and so is an ask this project does not hold.
 */
export async function anchorOf(
  projectId: string,
  req: { issue?: string | undefined; asked?: { kind: VariableAskKind; id: string } | undefined },
): Promise<ProposalAnchor> {
  if (req.issue === undefined && req.asked === undefined) {
    throw refuse(
      'VARIABLE_PROPOSAL_UNANCHORED',
      'a proposal names the issue that needs the change ({ issue: <key or uuid> }), or the room message or case in which a person asked for it ({ asked: { kind: "message" | "case", id } }, the message by its id or the chat\'s own message id). It named neither; nothing was proposed.',
      '/issue',
    );
  }
  const issueId = req.issue === undefined ? null : await issueOf(projectId, req.issue);
  if (req.asked === undefined) return { issueId, asked: null };
  const held = await projectConfigPorts().askOf(projectId, req.asked);
  if (!held) {
    throw refuse(
      'VARIABLE_PROPOSAL_ASK_UNKNOWN',
      `this project holds no ${req.asked.kind === 'case' ? 'case' : "person's message in its rooms"} ${req.asked.id}; name the ${req.asked.kind === 'case' ? 'case by its id' : "message by its id or the chat's own message id"}, or the issue that needs the change. Nothing was proposed.`,
      '/asked/id',
    );
  }
  return { issueId, asked: { kind: req.asked.kind, id: held.id, by: held.by } };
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
  await projectConfigPorts().noteOnIssue(tx, {
    issueId,
    authorId: caller.userId,
    body: `Variable ${row.key} ${act} on ${row.environment === null ? 'every environment' : `environment ${row.environment}`} by ${caller.agency === 'agent' ? "the project's master" : 'a project admin'} through the variables door${fingerprint ? ` (fingerprint ${fingerprint})` : ''}. Recorded in the variables audit against this issue; no value is held here.`,
  });
}
