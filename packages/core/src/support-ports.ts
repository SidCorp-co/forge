// The support domain's live-work ports, filled once at boot by the process entry: the runs standing
// are the runs domain's and the wake of a project's masters is the ws domain's, so each is handed in
// from its owner's face (ISS-1516).

import { provideCaseOrderPort, provideCaseSeatAbsence } from './cases/index.js';
import { cleanupLeftOwed } from './cleanup/index.js';
import { provideChatNamesPort, reopenOnCheckFail } from './issues/index.js';
import { provideCleanupLeft, provideRoomIncidents, provideUnprovenRooms } from './masters/index.js';
import { listRunStanding } from './runs/index.js';
import {
  caseOrderReach,
  orderApproverFault,
  readServerData,
  serviceDeployStates,
} from './servers/index.js';
import {
  chatNamesOfProject,
  incidentsOwedTo,
  provideSupportLivePorts,
  provideSupportReplayPorts,
  roomAgentAbsence,
  unprovenRoomsOf,
} from './support/index.js';
import { wakeMastersForProject } from './ws/index.js';

export function provideSupportPorts(): void {
  provideSupportLivePorts({
    listLiveRuns: (projectId, limit) =>
      listRunStanding(projectId, { scope: 'live', limit, offset: 0 }, null),
    wakeProjectMasters: (projectId) =>
      wakeMastersForProject({ projectId, issueId: null, status: 'open' }),
    readServerData: (projectId, actor, request) => readServerData(projectId, actor, request),
    serviceDeployStates,
    orderApproverFault,
  });
  provideSupportReplayPorts({ reopenOnCheckFail });
  provideRoomIncidents(incidentsOwedTo);
  provideChatNamesPort({ chatNamesOfProject });
  provideUnprovenRooms(unprovenRoomsOf);
  // what a cleanup run left unreported, said on the master's pass beside the rooms (ISS-2284 c70)
  provideCleanupLeft(cleanupLeftOwed);
  provideCaseSeatAbsence(roomAgentAbsence);
  provideCaseOrderPort(caseOrderReach);
}
