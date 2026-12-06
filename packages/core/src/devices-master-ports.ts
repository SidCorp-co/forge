// What the devices kernel asks of the layers above it to tell an owner of a failed master and wake the
// masters of a project (ISS-1639), handed in with the rest of its ports by `execution-ports.ts`.

import { provideMasterFailurePorts } from './devices/index.js';
import { emitPipelineWedge, resolvePipelineWedge } from './pipeline/index.js';
import { wakeMastersForProject } from './ws/index.js';

const ports = {
  wakeMasters: (projectId: string) =>
    wakeMastersForProject({ projectId, issueId: null, status: 'open' }),
  tellOwner: (notice: {
    projectId: string;
    entityId: string;
    reason: string;
    title: string;
    summary: string;
    nextStep: string;
  }) =>
    emitPipelineWedge({
      projectId: notice.projectId,
      hop: 'heartbeat',
      entity: 'runner',
      entityId: notice.entityId,
      reason: notice.reason,
      action: notice.nextStep,
      title: notice.title,
      summary: notice.summary,
      nextStep: notice.nextStep,
    }),
  untellOwner: resolvePipelineWedge,
};

export const provideMasterFailureWiring = (): void => provideMasterFailurePorts(ports);
