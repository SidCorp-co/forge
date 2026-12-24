import type { FindingState, SecurityConfig } from '@forge/contracts/security';
import { SECURITY_CHECKS } from '@forge/contracts/security';
import type { Refusal } from '../lib/refusal.js';

export interface ReportedFinding {
  fingerprint: string;
  summary: string;
}

export interface StoredFinding {
  fingerprint: string;
  state: FindingState;
}

export interface FindingDiff {
  fresh: ReportedFinding[];
  /** On the record and unacknowledged: its `last_seen_at` moves, nothing wakes. */
  seen: string[];
  acknowledged: string[];
}

export function diffFindings(
  reported: readonly ReportedFinding[],
  stored: readonly StoredFinding[],
): FindingDiff {
  const held = new Map(stored.map((s) => [s.fingerprint, s.state]));
  const diff: FindingDiff = { fresh: [], seen: [], acknowledged: [] };
  for (const f of reported) {
    const state = held.get(f.fingerprint);
    if (state === undefined) diff.fresh.push(f);
    else if (state === 'acknowledged') diff.acknowledged.push(f.fingerprint);
    else diff.seen.push(f.fingerprint);
  }
  return diff;
}

export function enablementRefusal(
  security: SecurityConfig | undefined,
  check: string | null,
): Refusal | null {
  if (!security) {
    return {
      code: 'SECURITY_NOT_ENABLED',
      path: '/security',
      detail:
        'this project has no `security` block in its project document, so it runs no security check; add the block (PUT /api/projects/:id/config) naming the checks and their targets to opt in',
    };
  }
  if (check !== null && !security.checks.some((c) => c.check === check)) {
    const named = security.checks.map((c) => c.check).join(', ');
    return {
      code: 'SECURITY_CHECK_NOT_ENABLED',
      path: '/check',
      detail: `this project's \`security\` block does not name the check "${check}" (it names: ${named}); the checks Forge knows are ${SECURITY_CHECKS.join(', ')}`,
    };
  }
  return null;
}
