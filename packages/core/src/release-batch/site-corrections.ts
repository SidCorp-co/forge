// ISS-2276 c16-c20 (ISS-2224): a release recorded shipped on every site, of which one never went live.
// The release stays its agent's record (`release-is-the-agents-record`): whoever may settle releases
// records which declared site is missing, why and on what evidence, and later the evidence that it is
// live. Each correction is appended to the run beside the original site record, never over it, and
// the newest correction of a site says where it stands.

import type { ReleaseSiteCorrectionView } from '@forge/contracts/releases';
import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { rowsOf } from '../db/raw-sql.js';
import {
  missingSitesOf,
  releaseRunsByVersion,
  siteCorrectionsOf,
  writeRunMetadata,
} from '../pipeline/index.js';
import { resolveReleaseSites } from './channel.js';
import { refuseRelease } from './refuse.js';

export type SiteCorrection = ReleaseSiteCorrectionView;
export { missingSitesOf, siteCorrectionsOf };

export interface SiteCorrectionBody {
  site: string;
  live: boolean;
  reason?: string | undefined;
  evidence?: string | undefined;
  /** Who the missing site waits on, in words a reader knows (a person, a team, the master). */
  waitsOn?: string | undefined;
  /** The roster issues the missing site alone delivered: only these stop reading live. */
  issueIds?: readonly string[] | undefined;
}

const HOW_TO_DECLARE =
  "declare each separately deployed part as a site of the production environment in the project document (`environments.<production>.sites: [{ name, url, deployment }]`, PUT /api/projects/:id/config), so a release record that leaves one out is refused by that site's name";

/** Append one correction to a shipped release's run, or refuse it by name and change nothing. */
export async function recordSiteCorrection(args: {
  projectId: string;
  version: string;
  userId: string;
  body: SiteCorrectionBody;
  now?: Date;
}): Promise<{ version: string; missing: string[]; correction: SiteCorrection }> {
  const { projectId, version, body } = args;
  const [run] = await releaseRunsByVersion(projectId, version);
  if (!run || run.releasedAt === null) {
    throw refuseRelease(
      'RELEASE_SITE_CORRECTION_NOT_SHIPPED',
      `Release ${version} ${run ? 'is not marked shipped' : 'is worn by no release of this project'}: a site correction says part of a shipped release never went live. A release still open is finished with the sites it reached, each named in \`sites\`.`,
      '/version',
    );
  }
  const declared = (await resolveReleaseSites(projectId)).map((s) => s.site);
  if (!declared.includes(body.site)) {
    throw refuseRelease(
      'RELEASE_SITE_UNDECLARED',
      `Production declares no site \`${body.site}\`${declared.length > 0 ? ` (its sites are ${declared.map((d) => `\`${d}\``).join(', ')})` : ''}, so nothing says it was part of ${version}. To record a part deployed separately, ${HOW_TO_DECLARE}; nothing was changed.`,
      '/site',
    );
  }
  const reason = body.reason?.trim() ?? '';
  if (!body.live && reason === '') {
    throw refuseRelease(
      'RELEASE_SITE_CORRECTION_REASON',
      `A correction saying \`${body.site}\` never went live says why in \`reason\`; nothing was changed.`,
      '/reason',
    );
  }
  const evidence = body.evidence?.trim() ?? '';
  if (evidence === '') {
    throw refuseRelease(
      'RELEASE_SITE_CORRECTION_EVIDENCE',
      `A site correction names what was read in \`evidence\` (the probe and its answer showing \`${body.site}\` ${body.live ? 'serving' : 'not serving'} ${version}); nothing was changed.`,
      '/evidence',
    );
  }
  const missing = missingSitesOf(run.metadata);
  if (body.live && !missing.has(body.site)) {
    throw refuseRelease(
      'RELEASE_SITE_NOT_MISSING',
      `No correction says \`${body.site}\` of ${version} is missing, so there is nothing to restore; nothing was changed.`,
      '/live',
    );
  }
  const roster = new Set(await rosterOf(run.id));
  const outside = (body.issueIds ?? []).filter((id) => !roster.has(id));
  if (outside.length > 0) {
    throw refuseRelease(
      'RELEASE_SITE_CORRECTION_ISSUES',
      `\`issueIds\` names ${outside.join(', ')}, not on ${version}'s roster: only the issues that release carried can stop reading live; nothing was changed.`,
      '/issueIds',
    );
  }
  const correction: SiteCorrection = {
    site: body.site,
    live: body.live,
    reason: reason || null,
    evidence,
    waitsOn: body.live ? null : body.waitsOn?.trim() || null,
    issueIds: body.live ? [] : [...new Set(body.issueIds ?? [])],
    by: args.userId,
    at: (args.now ?? new Date()).toISOString(),
  };
  const all = [...siteCorrectionsOf(run.metadata), correction];
  await writeRunMetadata(run.id, { merge: { siteCorrections: all }, touch: true });
  const after = missingSitesOf({ siteCorrections: all });
  return { version, missing: [...after.keys()], correction };
}

async function rosterOf(runId: string): Promise<string[]> {
  const rows = rowsOf<{ id: string }>(
    await db.execute(sql`
      SELECT DISTINCT n.id FROM pipeline_runs r
       CROSS JOIN LATERAL (
         SELECT jsonb_array_elements_text(r.release_roster -> k.key) AS id
           FROM (VALUES ('issueIds'), ('rosterClosed')) AS k(key)
          WHERE jsonb_typeof(r.release_roster -> k.key) = 'array') n
       WHERE r.id = ${runId}`),
  );
  return rows.map((r) => r.id);
}
