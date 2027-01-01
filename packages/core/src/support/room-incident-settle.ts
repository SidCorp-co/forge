// A master's record that a room incident is not about its agent (ISS-2283 c137, FB-1892): the quotes
// are people talking to each other, or the agent never spoke there. Core checks the incident may be
// settled, never the reason's truth: the reason is kept on the incident, the owners still read it,
// and an explicit stop said after it makes it stand again (`room-incident-store.ts:stopThread`).

import type { RoomIncidentSettle, RoomIncidentView } from '@forge/contracts/room-incidents';
import { incidentView, settleIncident } from './room-incident-store.js';
import {
  type IncidentOutcome,
  incidentFor,
  refuseIncident,
  unknownIncident,
} from './room-incident-word.js';

const NOTHING = 'Nothing was recorded.';

export async function recordSettle(
  projectId: string,
  incidentId: string,
  caller: { userId: string },
  input: RoomIncidentSettle,
  now: Date = new Date(),
): Promise<IncidentOutcome<RoomIncidentView>> {
  const incident = await incidentFor(projectId, incidentId);
  if (!incident) return unknownIncident(projectId, incidentId);
  if (incident.state === 'settled') {
    return refuseIncident(
      'ROOM_INCIDENT_SETTLED',
      '/incident',
      `incident ${incidentId} was settled at ${incident.settledAt?.toISOString()} ("${incident.settleReason}"); it is in no brief. ${NOTHING}`,
    );
  }
  if (incident.state === 'resumed') {
    return refuseIncident(
      'ROOM_INCIDENT_RESUMED',
      '/incident',
      `the word on incident ${incidentId} was recorded at ${incident.resumedAt?.toISOString()}: posting there stands already. ${NOTHING}`,
    );
  }
  if (incident.stoppedAt) {
    return refuseIncident(
      'ROOM_INCIDENT_STOPPED',
      '/incident',
      `a stop was said in thread ${incident.thread} (message ${incident.stopMessageId}, ${incident.stoppedAt.toISOString()}): only the word of the owner or of the complaint's author ends it, at POST /api/projects/${incident.projectId}/support/room-incidents/${incident.id}/word. ${NOTHING}`,
    );
  }
  const settled = await settleIncident(
    incident.id,
    { settledBy: caller.userId, settleReason: input.reason },
    now,
  );
  if (!settled) {
    return refuseIncident(
      'ROOM_INCIDENT_STOPPED',
      '/incident',
      `incident ${incidentId} changed while it was being settled; read it again with GET /api/projects/${projectId}/support/room-incidents. ${NOTHING}`,
    );
  }
  return { ok: true, value: incidentView(settled) };
}
