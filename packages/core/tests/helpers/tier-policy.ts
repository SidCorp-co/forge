import { TIER_POLICY_SLUG } from '@forge/contracts/tiers';
import { sql } from 'drizzle-orm';
import { db } from '../../src/db/client.js';
import { forgetTeaching } from '../../src/knowledge/teaching.js';
import { api } from './api.js';

/** The policy written by `token` as a candidate, not in force until it is activated. */
export const writeTierPolicy = (token: string, projectId: string, policy: unknown) =>
  api(token, 'PUT', `/api/projects/${projectId}/teaching/${TIER_POLICY_SLUG}`, {
    title: 'Tier policy',
    body: JSON.stringify(policy),
    reason: 'the project moved its line',
  });

/** A project's tier policy written and activated by `token`; a refused write or activation is returned, not thrown. */
export async function setTierPolicy(token: string, projectId: string, policy: unknown) {
  const written = await writeTierPolicy(token, projectId, policy);
  if (written.status !== 200) return written;
  return api(
    token,
    'POST',
    `/api/projects/${projectId}/teaching-snapshots/${written.body.id}/activate`,
  );
}

/** A project's tier policy put in force as its only snapshot, for a world with no person's session to activate one. */
export async function seedTierPolicy(projectId: string, policy: unknown) {
  const entry = {
    slug: TIER_POLICY_SLUG,
    title: 'Tier policy',
    body: JSON.stringify(policy),
    version: 1,
    doors: [],
    locked: false,
  };
  await db.execute(sql`DELETE FROM teaching_snapshots WHERE project_id = ${projectId}`);
  await db.execute(sql`
    INSERT INTO teaching_snapshots (org_id, project_id, state, entries, reason, activated_at)
    SELECT org_id, id, 'active', ${JSON.stringify({ [TIER_POLICY_SLUG]: entry })}::jsonb, 'seeded', now()
      FROM projects WHERE id = ${projectId}`);
  forgetTeaching();
}
