// A gates page reads a failed deploy as one line (REQ-43 BC-11); the ids, commits and URL stay on the run.
import { describe, expect, it } from 'vitest';
import { deployFailedReason, gateChangeReason } from './gate-change-reason.js';

const LEGACY =
  'deploy of target `primary` (deployment nc000okgk8w40soocsswk008) failed: coolify reported deployment nc000okgk8w40soocsswk008 `failed` at 2026-11-08T08:59:53.880Z, and the target serves cbb01d52e006335b09f2bf469549ccc770c50942 (https://forge-dev-api.sidcorp.co/version -> cbb01d52e006335b09f2bf469549ccc770c50942)';

describe('what a gate change says of a failed deploy', () => {
  it('is one line naming the target and carries no id, hash or URL', () => {
    const line = deployFailedReason('primary');
    expect(line).toBe('The deploy of primary failed.');
    expect(line).not.toContain('`');
    expect(line).not.toMatch(/https?:|[0-9a-f]{12}/);
  });

  it("reads a row recorded with the run's whole account as that line", () => {
    expect(gateChangeReason('deploy_failed', LEGACY)).toBe(deployFailedReason('primary'));
  });

  it("leaves a person's reason and a reason it cannot place as written", () => {
    expect(gateChangeReason('set', LEGACY)).toBe(LEGACY);
    expect(gateChangeReason('deploy_failed', 'owner raised it by hand')).toBe(
      'owner raised it by hand',
    );
  });
});
