// A red CI check that is neither the build nor the deploy's health (ISS-1638, owner 2026-12-06, REQ-122
// BC-15) blocks neither shipping nor closing: it is recorded as cleanup debt, once per check and
// commit (`cleanup/gate-debt.ts:recordForgeDebt`), for the Audit to rate or clear. The declared gate
// check is the gate's own (`declared-gate.ts`), so it is left out here, never counted twice.

import { recordForgeDebt } from '../cleanup/index.js';
import type { HostCheck } from '../integrations/source-host/index.js';
import {
  currentHeadRuns,
  resolveSourceHost,
  runPassed,
} from '../integrations/source-host/index.js';
import { readProjectDocument } from '../project-config/index.js';

/** The checks at `commit` that ended red and are not the declared gate's. Pure. */
export function unrelatedRedsOf(
  checks: readonly HostCheck[],
  declaredGate: string | null,
  commit: string,
): HostCheck[] {
  const sha = commit.toLowerCase();
  const at = checks.map((c) => ({ ...c, headSha: c.headSha.toLowerCase() }));
  return currentHeadRuns(Object.fromEntries(at.map((c) => [c.id, c])), sha).filter(
    (r) =>
      r.name !== declaredGate && r.status === 'completed' && !runPassed(r) && isRed(r.conclusion),
  );
}

const isRed = (conclusion: string | null) =>
  conclusion === 'failure' || conclusion === 'timed_out' || conclusion === 'startup_failure';

export interface UnrelatedRedDeps {
  readChecks?: (projectId: string, commit: string) => Promise<HostCheck[]>;
  declaredGate?: (projectId: string) => Promise<string | null>;
}

/** Record each unrelated red at the commit as one open debt; answers how many were written. */
export async function recordUnrelatedReds(
  projectId: string,
  commit: string,
  deps: UnrelatedRedDeps = {},
): Promise<number> {
  const readChecks =
    deps.readChecks ?? (async (id, sha) => (await resolveSourceHost(id)).readChecks(sha));
  const declared =
    deps.declaredGate ??
    (async (id) => {
      const gate = (await readProjectDocument(id))?.document.validation.gate;
      return gate && gate.type !== 'none' ? gate.name : null;
    });
  const reds = unrelatedRedsOf(
    await readChecks(projectId, commit),
    await declared(projectId),
    commit,
  );
  let written = 0;
  for (const run of reds) {
    const wrote = await recordForgeDebt({
      projectId,
      item: {
        kind: 'red',
        check: `ci:${run.name}`,
        where: `commit ${commit.slice(0, 12)}`,
        detail: `CI check \`${run.name}\` ended ${run.conclusion} at the commit a release shipped. It is unrelated to the build and to the deploy's health, so it held nothing back; the Audit rates or clears it.`,
        impact: {
          type: 'logic',
          rating: 'medium',
          reason:
            'Recorded by Forge, rated by no agent: a red CI check a release shipped past (REQ-122).',
        },
      },
    });
    if (wrote) written += 1;
  }
  return written;
}
