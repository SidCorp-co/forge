// ISS-2387 c6: a relayed call names the resident master of its ticket's project on its box.
// @direct-test-of packages/core/src/integrations/mcp-relay.ts

import { beforeEach, describe, expect, it } from 'vitest';
import { ensureMasterSession } from '../../src/devices/index.js';
import { actingMasterOf } from '../../src/integrations/index.js';
import {
  createTestDevice,
  createTestProject,
  createTestUser,
  truncateAll,
} from '../helpers/factories.js';

const w = { projectId: '', box: '', otherBox: '' };

beforeEach(async () => {
  await truncateAll();
  const owner = (await createTestUser({ verified: true })).id;
  w.projectId = (await createTestProject(owner)).id;
  w.box = await createTestDevice(owner);
  w.otherBox = await createTestDevice(owner);
});

describe('the acting master a relayed call names', () => {
  it("is the live master's pane name on the ticket's box, and none elsewhere", async () => {
    const grant = { projectId: w.projectId, bindingId: 'b-1', deviceId: w.box };
    expect(await actingMasterOf(grant)).toBeNull();
    await ensureMasterSession({ deviceId: w.box, projectId: w.projectId, name: 'forge-master-gc' });
    expect(await actingMasterOf(grant)).toBe('forge-master-gc');
    expect(await actingMasterOf({ ...grant, deviceId: w.otherBox })).toBeNull();
    expect(await actingMasterOf({ projectId: w.projectId, bindingId: 'b-1' })).toBeNull();
  });
});
