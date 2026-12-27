// A `forge-record: question` comment is a question the run asked, so it is a Question row: the HOP
// run's master asked the owner through one (8e5533b8 on ISS-1), no row was written, and the issue
// read "a person paused it" while the owner was the one owed (FB-55's class). The row is keyed by
// the comment's own id, so a re-mirror of the same comment asks nothing twice.

import { ISSUE_TERMINAL_STATUSES } from '@forge/contracts/issue-machine';
import { eq, sql } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import { type IssueStatus, issues } from '../../db/schema.js';
import { type ForgeRecord, readForgeRecords } from '../../messaging/forge-record.js';
import type { Actor } from '../activity.js';
import { askParkQuestion } from '../ports.js';
import { projectMembersOf, projectOwnerOf } from '../project-people.js';

/** Addressees a question record names that are not a person: the run asks itself nothing. */
const AGENT_ADDRESSEES = new Set(['agent', 'run', 'master', 'self']);

const ANYONE = new Set(['', 'person', 'human', 'user', 'team']);

async function addresseeOf(
  projectId: string,
  to: string,
  tx: Tx,
): Promise<{ askedOfUserId?: string } | { refused: string }> {
  const named = to.replace(/^@/, '');
  if (ANYONE.has(named)) return {};
  const owner = await projectOwnerOf(projectId, tx);
  if (named === 'owner' || named === 'the owner') {
    return owner ? { askedOfUserId: owner.userId } : {};
  }
  const members = [...(await projectMembersOf(projectId, tx)), ...(owner ? [owner] : [])];
  const hit = members.find((m) => m.userId === named || m.name.toLowerCase() === named);
  if (hit) return { askedOfUserId: hit.userId };
  return {
    refused: `QUESTION_ASKED_OF_NOT_MEMBER: this comment's \`forge-record: question\` names \`to: ${to}\`, who is no member of this project, so it is stored as prose only and nobody is asked. Name a member by display name, \`owner\`, or leave \`to\` out to ask the project's people`,
  };
}

/**
 * A round's text on one line: the `role:ask` screen refuses a newline in any part of a round
 * (`messaging/text-rules.ts:SINGLE_LINE`), and the full text stays in the comment that asked.
 */
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/**
 * The question's own words, or `null` where the record and its comment carry none: a record asking
 * nothing is not minted, because a prompt made up for it ("which of these readings holds") named
 * choices nobody had sent and held the issue open with nothing to answer (ISS-812).
 */
function promptOf(record: ForgeRecord, body: string): string | null {
  const named = record.fields.find((f) => f.key === 'prompt' || f.key === 'question')?.value;
  if (named?.trim()) return oneLine(named);
  const prose = oneLine(
    `${body.slice(0, record.at)} ${body.slice(record.to)}`
      .replace(/^#+\s*question\s*$/gim, '')
      .replace(/`forge-record:[^`]*`/g, ''),
  );
  if (prose) return prose;
  return record.fields.some((f) => f.key === 'reading') ? 'Which reading holds?' : null;
}

const toOf = (record: ForgeRecord) =>
  record.fields
    .find((f) => f.key === 'to')
    ?.value.trim()
    .toLowerCase() ?? '';

function neededOf(record: ForgeRecord): string {
  const readings = record.fields.filter((f) => f.key === 'reading').map((f) => f.value.trim());
  const needed = record.fields.find((f) => f.key === 'needs' || f.key === 'needed')?.value.trim();
  if (readings.length === 0) {
    return (needed && oneLine(needed)) || 'The run did not say what would settle this';
  }
  const listed = readings.map((r, i) => `(${i + 1}) ${oneLine(r)}`).join('; ');
  return `${needed ? `${oneLine(needed)}; ` : ''}which reading holds, by number or in your own words: ${listed}`;
}

/** The question row a comment already is, by its id, where one was minted for it. */
async function questionExists(tx: Tx, commentId: string): Promise<boolean> {
  const asked = (await tx.execute(
    sql`SELECT 1 FROM agent_questions WHERE id = ${commentId}`,
  )) as unknown as unknown[];
  return asked.length > 0;
}

/** The issue a question would stop, or the warning owed where the work is finished. */
async function liveIssueOf(
  tx: Tx,
  issueId: string,
  what: string,
): Promise<{ projectId: string } | { warning: string } | null> {
  const [issue] = await tx
    .select({ projectId: issues.projectId, status: issues.status })
    .from(issues)
    .where(eq(issues.id, issueId))
    .limit(1);
  if (!issue) return null;
  if (ISSUE_TERMINAL_STATUSES.includes(issue.status as IssueStatus)) {
    return {
      warning: `QUESTION_ISSUE_TERMINAL: ${what} is stored as prose only — the issue is \`${issue.status}\`, so no answer could reach the work it asks about`,
    };
  }
  return { projectId: issue.projectId };
}

/**
 * An agent's `intent: question` comment is a question a person owes an answer to (ISS-260, FB-55):
 * a free-text Question keyed by the comment's own id, so `GET /api/questions/<comment id>` reads it
 * and `POST /api/questions/<comment id>/answer` answers it. A comment whose question fence already
 * minted the row asks nothing twice. A comment a person marks as a question is owed an agent's reply instead
 * (`devices/comment-inbox.ts`), and mints nothing.
 */
export async function mintCommentQuestion(
  comment: { id: string; issueId: string; body: string },
  tx: Tx,
): Promise<string[]> {
  const issue = await liveIssueOf(tx, comment.issueId, 'this `intent: question` comment');
  if (!issue) return [];
  if ('warning' in issue) return [issue.warning];
  if (await questionExists(tx, comment.id)) return [];
  const record = readForgeRecords(comment.body).find((r) => r.record?.kind === 'question')?.record;
  const to = record ? toOf(record) : '';
  if (AGENT_ADDRESSEES.has(to)) return [];
  const addressee = await addresseeOf(issue.projectId, to, tx);
  if ('refused' in addressee) return [];
  await askParkQuestion(tx, {
    id: comment.id,
    projectId: issue.projectId,
    issueId: comment.issueId,
    prompt: oneLine(comment.body) || 'The run asked a question in the thread.',
    needed:
      'the answer to the question in this comment — the run that asked reads it on this question',
    ...addressee,
  });
  return [];
}

export async function mintRecordQuestion(
  comment: { id: string; issueId: string; body: string },
  record: ForgeRecord,
  actor: Actor,
  tx: Tx,
): Promise<string[]> {
  if (actor.agency !== 'agent') return [];
  const to = toOf(record);
  if (AGENT_ADDRESSEES.has(to)) return [];
  const issue = await liveIssueOf(tx, comment.issueId, "this comment's `forge-record: question`");
  if (!issue) return [];
  if ('warning' in issue) return [issue.warning];
  if (await questionExists(tx, comment.id)) return [];
  const prompt = promptOf(record, comment.body);
  if (prompt === null) {
    return [
      "QUESTION_SHAPE_INVALID: this comment's `forge-record: question` is stored as prose only — it carries no question text and no `reading` lines, so a person could not tell what is asked. Put the question in the comment body, or in a `prompt:` field, and each choice in a `reading:` field",
    ];
  }
  const addressee = await addresseeOf(issue.projectId, to, tx);
  if ('refused' in addressee) return [addressee.refused];
  await askParkQuestion(tx, {
    id: comment.id,
    projectId: issue.projectId,
    issueId: comment.issueId,
    prompt,
    needed: neededOf(record),
    ...addressee,
  });
  return [];
}
