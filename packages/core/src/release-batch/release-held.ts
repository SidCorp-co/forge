// The issues a release's cut claimed and could not close, named on its page (ISS-1538): the close guard
// refused them (`issues/close-live-unmet.ts`) and the refusal sat only in the batch's finish record, so
// the release page read as complete while an issue waited at `awaiting_release`. A fact already on the
// run (`metadata.rosterRefused`, written with its residue by `residue.ts:markResidue`), read here, with
// each issue's key and title; an issue closed since by a record against the version drops out.

import type { ReleaseHeldIssue } from '@forge/contracts/releases';
import { inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { issues } from '../db/schema.js';
import { activeIssuePrefix } from '../issues/index.js';
import { formatIssueRef } from '../lib/issue-ref.js';

interface Refused {
  id: string;
  code: string | null;
  reason: string;
}

const refusedOf = (metadata: unknown): Refused[] => {
  const list = (metadata as { rosterRefused?: unknown } | null)?.rosterRefused;
  if (!Array.isArray(list)) return [];
  return list.flatMap((r: unknown) => {
    const { id, code, reason } = (r ?? {}) as { id?: unknown; code?: unknown; reason?: unknown };
    return typeof id === 'string' && typeof reason === 'string'
      ? [{ id, code: typeof code === 'string' ? code : null, reason }]
      : [];
  });
};

/** Each issue the run could not close and has not closed since, with the refusal that kept it. */
export async function heldViewsOf(
  projectId: string,
  metadata: unknown,
): Promise<ReleaseHeldIssue[]> {
  const refused = refusedOf(metadata);
  if (refused.length === 0) return [];
  const [rows, prefix] = await Promise.all([
    db
      .select({ id: issues.id, issSeq: issues.issSeq, title: issues.title, status: issues.status })
      .from(issues)
      .where(
        inArray(
          issues.id,
          refused.map((r) => r.id),
        ),
      ),
    activeIssuePrefix(projectId),
  ]);
  const byId = new Map(rows.map((r) => [r.id, r]));
  return refused.flatMap((r) => {
    const row = byId.get(r.id);
    // closed since, by a record against the version, it is held no more
    if (!row || row.status === 'closed') return [];
    return [
      {
        key: row.issSeq != null ? formatIssueRef(prefix, row.issSeq) : r.id,
        title: row.title ?? '(untitled)',
        code: r.code,
        reason: r.reason,
      },
    ];
  });
}
