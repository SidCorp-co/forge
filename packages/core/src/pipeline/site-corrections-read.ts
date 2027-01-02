// ISS-2276 c16-c19: the site corrections a shipped release's run carries (`release-batch/site-corrections.ts`
// writes them), read here so live reach and the release read weigh one reading.

import type { ReleaseSiteCorrectionView } from '@forge/contracts/releases';
import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { rowsOf } from '../db/raw-sql.js';

/** Every correction a run carries, oldest first. */
export function siteCorrectionsOf(metadata: unknown): ReleaseSiteCorrectionView[] {
  const raw = ((metadata ?? {}) as { siteCorrections?: unknown }).siteCorrections;
  return Array.isArray(raw) ? (raw as ReleaseSiteCorrectionView[]) : [];
}

/** The sites a run's newest corrections say never went live, each with the correction that says so. */
export function missingSitesOf(metadata: unknown): Map<string, ReleaseSiteCorrectionView> {
  const newest = new Map<string, ReleaseSiteCorrectionView>();
  for (const c of siteCorrectionsOf(metadata)) newest.set(c.site, c);
  return new Map([...newest].filter(([, c]) => !c.live));
}

/** The issues of a shipped release delivered solely by a site its newest correction says is missing. */
export async function offLiveBySite(
  projectId: string,
): Promise<Map<string, { version: string; site: string; waitsOn: string | null }>> {
  const rows = rowsOf<{ version: string; corrections: unknown }>(
    await db.execute(sql`
      SELECT release_version AS version, metadata -> 'siteCorrections' AS corrections
        FROM pipeline_runs
       WHERE project_id = ${projectId} AND release_released_at IS NOT NULL
         AND jsonb_typeof(metadata -> 'siteCorrections') = 'array'`),
  );
  const out = new Map<string, { version: string; site: string; waitsOn: string | null }>();
  for (const r of rows) {
    for (const [site, c] of missingSitesOf({ siteCorrections: r.corrections })) {
      for (const id of c.issueIds) out.set(id, { version: r.version, site, waitsOn: c.waitsOn });
    }
  }
  return out;
}
