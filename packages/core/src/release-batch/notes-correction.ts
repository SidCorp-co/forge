// A shipped release's notes corrected by an authorized person (ISS-2093 c7): the note of one issue it
// carries is replaced, and the run keeps who, why and what it said before
// (`metadata.noteCorrections`). A release not shipped has no record to correct: its notes are the
// issues' own, written before the cut.

import type { ReleaseNotes } from '@forge/contracts/release-notes';
import { and, eq, isNotNull, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { pipelineRuns } from '../db/schema.js';
import { releaseRunsHoldingSql, replaceReleaseNote } from '../issues/index.js';
import { refuser } from '../lib/refusal.js';
import { writeRunMetadata } from '../pipeline/index.js';

export type NoteCorrectionCode =
  | 'RELEASE_NOTE_CORRECTION_REFUSED'
  | 'RELEASE_NOTE_NOT_SHIPPED'
  | 'RELEASE_NOTE_ISSUE_NOT_CARRIED';
const refuse = refuser<NoteCorrectionCode>('RELEASE_NOTE_CORRECTION_REFUSED');

export async function correctReleaseNote(args: {
  projectId: string;
  version: string;
  issueId: string;
  releaseNotes: ReleaseNotes;
  reason: string;
  userId: string;
  agency: 'human' | 'agent';
}) {
  const [run] = await db
    .select({ id: pipelineRuns.id })
    .from(pipelineRuns)
    .where(
      and(
        eq(pipelineRuns.projectId, args.projectId),
        eq(pipelineRuns.releaseVersion, args.version),
        isNotNull(pipelineRuns.releaseReleasedAt),
      ),
    )
    .limit(1);
  if (!run) {
    throw refuse(
      'RELEASE_NOTE_NOT_SHIPPED',
      `release ${args.version} has not shipped in this project: its notes are its issues' own, edited on the issue until it ships.`,
      '/version',
    );
  }
  const held = (await db.execute(sql`
    SELECT 1 FROM (${releaseRunsHoldingSql([args.issueId], sql`${args.projectId}::uuid`)}) h
     WHERE h.id = ${run.id}::uuid`)) as unknown as unknown[];
  if (held.length === 0) {
    throw refuse(
      'RELEASE_NOTE_ISSUE_NOT_CARRIED',
      `release ${args.version} does not carry issue ${args.issueId}, so it shows no note of it to correct. Name an issue on its roster (\`GET /api/projects/${args.projectId}/releases/${args.version}\`).`,
      '/issueId',
    );
  }
  await db.transaction(async (tx) => {
    const was = await replaceReleaseNote(tx, {
      issueId: args.issueId,
      projectId: args.projectId,
      version: args.version,
      userId: args.userId,
      agency: args.agency,
      reason: args.reason,
      notes: args.releaseNotes,
    });
    const entry = {
      issueId: args.issueId,
      by: args.userId,
      at: new Date().toISOString(),
      reason: args.reason,
      was,
      now: args.releaseNotes,
    };
    await writeRunMetadata(
      run.id,
      {
        value: sql`jsonb_set(coalesce(${pipelineRuns.metadata}, '{}'::jsonb), '{noteCorrections}',
          coalesce(${pipelineRuns.metadata} -> 'noteCorrections', '[]'::jsonb) || ${JSON.stringify([entry])}::jsonb)`,
        touch: false,
      },
      tx,
    );
  });
  return { version: args.version, issueId: args.issueId };
}
