// What the devices kernel asks of the layers above it to tell an owner of a failed master and wake the
// masters of a project (ISS-1639), handed in with the rest of its ports by `execution-ports.ts`.

import { provideMasterFailurePorts } from './devices/index.js';
import { outageBoardOf } from './masters/index.js';
import { rewordNotifications } from './notifications/index.js';
import { emitPipelineWedge, resolvePipelineWedge, rewordedWedge } from './pipeline/index.js';
import { handOwnerNotice, lapseOwnerNotice } from './support/index.js';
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
  tellChannel: (notice: {
    projectId: string;
    key: string;
    lines: readonly string[];
    ask: string;
  }) => handOwnerNotice({ ...notice, kind: 'master-outage' }),
  lapseChannel: (notice: { projectId: string; key: string }) =>
    lapseOwnerNotice({ ...notice, kind: 'master-outage', why: 'the master is serving again' }),
  boardOf: outageBoardOf,
  untellOwner: resolvePipelineWedge,
  rewordOwner: (notice: { entityId: string; title: string; summary: string; nextStep: string }) => {
    const { resolutionKey, ...words } = rewordedWedge(notice.entityId, notice);
    return rewordNotifications(resolutionKey, words);
  },
};

export const provideMasterFailureWiring = (): void => provideMasterFailurePorts(ports);
