// Incidents of one kind in one room are one feedback item, each recorded incident an occurrence of it
// (ISS-2092 c12, REQ-138): repeated complaints collapse into one item with a count, never one item each.

import { resolveProjectHandle } from '../conversations/index.js';
import { db } from '../db/client.js';
import { fileSignalFeedback } from '../feedback/index.js';
import { logger } from '../lib/logger.js';
import type { IncidentRow } from './room-incident-store.js';
import { INCIDENT_TITLE } from './room-incident-tell.js';

/** The key one room's incidents of one kind share; a later one joins the open item that names it. */
export const incidentSignalKey = (incident: Pick<IncidentRow, 'rid' | 'signal'>): string =>
  `room-incident:${incident.rid}:${incident.signal}`;

/**
 * Files the incident into its project's feedback, as the project's own agent: an occurrence of the open
 * item of its room and kind, or a new item. It quotes no person's words, which stay on the incident. A
 * filing that fails is logged and the incident stands: the item is the count, the incident the record.
 */
export async function fileIncidentFeedback(
  incident: IncidentRow,
): Promise<{ key: string; created: boolean } | null> {
  const { projectId, rid, signal, id, thread } = incident;
  try {
    const agent = await db.transaction((tx) => resolveProjectHandle(tx, projectId));
    const filed = await fileSignalFeedback({
      projectId,
      actor: { userId: agent.userId, agency: 'agent' },
      request: {
        kind: 'bug',
        title: `${INCIDENT_TITLE[signal]} in room ${rid}`,
        screen: `room ${rid}`,
        body: `Each room incident of this kind in room ${rid} is one occurrence of this item. The quotes and the thread link stand on each incident: GET /api/projects/${projectId}/support/room-incidents.`,
      },
      signalKey: incidentSignalKey(incident),
      source: { projectId, issueId: null, runId: null, clientVersion: null },
      said: `incident ${id} in thread ${thread}`,
    });
    if (filed.ok) return { key: filed.key, created: filed.created };
    logger.error(
      { incident: id, refusals: filed.refusals },
      'support: a room incident’s feedback filing was refused',
    );
  } catch (err) {
    logger.error(
      { err, incident: id },
      'support: a room incident was kept and not filed as feedback',
    );
  }
  return null;
}
