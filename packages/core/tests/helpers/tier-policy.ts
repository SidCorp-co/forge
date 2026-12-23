import { TIER_POLICY_SLUG } from '@forge/contracts/tiers';
import { api } from './api.js';

/** A project's tier policy written and activated by `token`; a refused write or activation is returned, not thrown. */
export async function setTierPolicy(token: string, projectId: string, policy: unknown) {
  const written = await api(
    token,
    'PUT',
    `/api/projects/${projectId}/teaching/${TIER_POLICY_SLUG}`,
    { title: 'Tier policy', body: JSON.stringify(policy), reason: 'the project moved its line' },
  );
  if (written.status !== 200) return written;
  return api(
    token,
    'POST',
    `/api/projects/${projectId}/teaching-snapshots/${written.body.id}/activate`,
  );
}
