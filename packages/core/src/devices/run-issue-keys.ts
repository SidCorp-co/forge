// The issues a declared run names, read by their numbers: the keys as its record holds them, and where each stands.

import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { issues } from '../db/schema.js';
import { heldIssuePrefixes } from '../issues/index.js';
import { canonicalIssueKey, issueRefNeedsHeldPrefixes, parseIssueRef } from '../lib/issue-ref.js';

/**
 * Each issue's status right now, keyed as the run's metadata will hold it.
 */
export async function readIssueStatuses(
  projectId: string,
  seqs: number[],
): Promise<Record<string, string>> {
  if (seqs.length === 0) return {};
  const rows = await db
    .select({ issSeq: issues.issSeq, status: issues.status })
    .from(issues)
    .where(and(eq(issues.projectId, projectId), inArray(issues.issSeq, seqs)));
  return Object.fromEntries(rows.map((r) => [canonicalIssueKey(r.issSeq), r.status]));
}

/** Every key this run will be recorded under, in the ONE form the metadata holds. */
export async function canonicaliseIssueKeys(
  projectId: string,
  issueKeys: string[],
): Promise<{ keys: string[]; seqs: number[] }> {
  const accepts = issueKeys.some((k) => issueRefNeedsHeldPrefixes(k))
    ? await heldIssuePrefixes(projectId)
    : [];
  const seqs: number[] = [];
  for (const raw of issueKeys) {
    const parsed = parseIssueRef(raw, accepts);
    if (!parsed.ok) throw new Error(`openRunSession: ${parsed.message}`);
    seqs.push(parsed.issSeq);
  }
  return { keys: seqs.map(canonicalIssueKey), seqs };
}
