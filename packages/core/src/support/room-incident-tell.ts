// Who hears of a room incident (REQ-138): one alert per incident for the owners, retried by a timer.

import {
  ROOM_INCIDENT_CAREFUL,
  type RoomIncidentLine,
  type RoomIncidentSignal,
} from '@forge/contracts/room-incidents';
import { buildMessagePermalink } from '../integrations/rocketchat/index.js';
import { logger } from '../lib/logger.js';
import { markUntrusted } from '../lib/untrusted-text.js';
import { emitNotification } from '../notifications/index.js';
import { noticeProjectOf } from './notice-project.js';
import { handOwnerNotice } from './owner-notice.js';
import {
  type IncidentRow,
  incidentById,
  incidentOwnersOf,
  setTold,
  untoldIncidents,
} from './room-incident-store.js';
import { roomById } from './store.js';
import { roomAuth } from './thread.js';

const TITLE: Record<RoomIncidentSignal, string> = {
  answer_already_given: 'A person says the answer was already given',
  complaint: 'A person complained about the agent',
  question_repeated: 'The agent asked one open question again',
};
const QUOTE_MAX = 400;
const quoted = (l: RoomIncidentLine) =>
  `${l.author ?? 'the agent'}, ${l.at}: "${l.text.slice(0, QUOTE_MAX)}"`;

// the thread's own project where its master is placed to take it, never the shared room's by default (ISS-2288)
async function noticeProject(incident: IncidentRow): Promise<string> {
  const room = await roomById(incident.roomId);
  return room ? noticeProjectOf(room, incident.thread) : incident.projectId;
}

async function linkOf(incident: IncidentRow): Promise<string | null> {
  if (incident.threadLink) return incident.threadLink;
  const room = await roomById(incident.roomId);
  if (!room) return null;
  try {
    const { auth } = await roomAuth(room);
    return await buildMessagePermalink(auth, incident.rid, incident.thread);
  } catch (err) {
    logger.warn({ err, incident: incident.id }, 'support: a room incident has no thread link yet');
    return null;
  }
}

const wordCall = (i: IncidentRow) =>
  `POST /api/projects/${i.projectId}/support/room-incidents/${i.id}/word { word, message }`;
const stopCall = (i: IncidentRow) =>
  `POST /api/projects/${i.projectId}/support/room-incidents/${i.id}/stop { message, word? }`;

export async function tellIncident(id: string): Promise<void> {
  const incident = await incidentById(id);
  if (!incident) return;
  const { projectId, signal } = incident;
  const link = await linkOf(incident);
  const where = link ? [`Thread: ${link}`] : [];
  const quotes = incident.quotes.map(quoted);
  const owners = await incidentOwnersOf(projectId);
  const group = { groupKey: `room-incident:${id}`, groupTitle: TITLE[signal] };
  if (incident.ownersTold.length === 0 && owners.length > 0) {
    await emitNotification({
      recipients: owners,
      projectId,
      type: 'ops_alert',
      severity: 'warning',
      title: TITLE[signal],
      body: [...quotes, ...where].join('\n'),
      dedupeKey: `room-incident:${id}`,
      ...group,
    });
    await setTold(id, { ownersTold: owners, ...(link ? { threadLink: link } : {}) });
  }
  if (!incident.toldInChatAt) {
    const reached = await handOwnerNotice({
      projectId: await noticeProject(incident),
      kind: 'room-incident',
      key: `room-incident:${id}`,
      lines: [
        `${TITLE[signal]} in room ${incident.rid} (incident ${id})`,
        ...quotes.map((q) => markUntrusted(q, { source: 'a room line' })),
        ...where,
      ],
      ask:
        signal === ROOM_INCIDENT_CAREFUL
          ? `Put this to the owner in one message, quoting the person and with the thread's link: the agent is in careful mode in that thread only and is not paused. Say that a stop ('dừng', 'stop') said in that thread by an owner or by the person who complained is what stops it. Their words are kept on it by core: ${stopCall(incident)} to stop it, ${wordCall(incident)} to let it go on, \`message\` the id of their message.` // i18n-allow: the Vietnamese stop word a person says, read by meaning
          : "Put this to the owner in one message, quoting the lines and with the thread's link.",
    });
    if (reached) await setTold(id, { toldInChatAt: new Date() });
  }
  await tellPostsAnyway(incident, owners, where, group);
}

async function tellPostsAnyway(
  incident: IncidentRow,
  owners: string[],
  where: string[],
  group: { groupKey: string; groupTitle: string },
): Promise<void> {
  const { id, projectId, postsAnyway, postsTold } = incident;
  const untold = postsAnyway.slice(postsTold);
  if (untold.length === 0) return;
  const title = 'The agent posted while stopped in this thread';
  if (owners.length > 0) {
    await emitNotification({
      recipients: owners,
      projectId,
      type: 'ops_alert',
      severity: 'warning',
      title,
      body: [...untold.map(quoted), ...where].join('\n'),
      dedupeKey: `room-incident:${id}:posts:${postsAnyway.length}`,
      ...group,
    });
  }
  await handOwnerNotice({
    projectId: await noticeProject(incident),
    kind: 'room-incident',
    key: `room-incident:${id}:posts:${postsAnyway.length}`,
    lines: [`${title} (incident ${id})`, ...untold.map(quoted), ...where],
    ask: 'Put this to the owner in one line with the link: the agent posted in the thread after the stop and before their word.',
  });
  await setTold(id, { postsTold: postsAnyway.length });
}

export async function tellUntoldIncidents(now: Date = new Date()): Promise<void> {
  for (const incident of await untoldIncidents(now)) {
    try {
      await tellIncident(incident.id);
    } catch (err) {
      logger.error({ err, incident: incident.id }, 'support: telling a room incident failed');
    }
  }
}
