import type { StatusDeployGap } from '@forge/contracts/project-status';
import { readProductionGap } from '../project-config/index.js';

/** A deploy binding with no production environment, as the status says it (ISS-1488); undefined where declared. */
export async function deployGapOf(
  projectId: string,
  now: Date,
): Promise<StatusDeployGap | undefined> {
  const gap = await readProductionGap(projectId);
  return gap
    ? { asOf: now.toISOString(), code: gap.code, detail: gap.detail, says: { detail: gap.says } }
    : undefined;
}
