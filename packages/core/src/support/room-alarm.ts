import { logger } from '../lib/logger.js';
import { emitNotification } from '../notifications/index.js';
import { handOwnerNoticeOutcome } from './owner-notice.js';
import { incidentOwnersOf } from './room-incident-store.js';

// The bell goes first: it needs no chat room to route to (ISS-2327).
export interface RoomAlarm {
  projectId: string;
  kind: 'room-unread' | 'room-unanswered';
  key: string;
  title: string;
  lines: readonly string[];
  ask: string;
}

export async function raiseRoomAlarm(alarm: RoomAlarm): Promise<void> {
  const told = await handOwnerNoticeOutcome({
    projectId: alarm.projectId,
    kind: alarm.kind,
    channel: 'technical',
    key: alarm.key,
    lines: alarm.lines,
    ask: alarm.ask,
  }).catch((err: unknown) => ({
    handed: false as const,
    why: 'unrouted' as const,
    code: 'OWNER_NOTICE_FAILED',
    detail: err instanceof Error ? err.message : String(err),
  }));
  const refused = !told.handed && told.why === 'unrouted' ? `${told.code}: ${told.detail}` : null;
  if (refused) {
    logger.error(
      { projectId: alarm.projectId, kind: alarm.kind, key: alarm.key, refused },
      'support: a room alarm has no chat to reach; the owners are told on their bell alone',
    );
  }
  for (const userId of await incidentOwnersOf(alarm.projectId)) {
    await emitNotification({
      userId,
      projectId: alarm.projectId,
      type: 'ops_alert',
      severity: 'warning',
      title: alarm.title,
      body: [...alarm.lines, ...(refused ? [`The chat notice was refused: ${refused}`] : [])].join(
        '\n',
      ),
      dedupeKey: `${alarm.kind}:${alarm.key}`,
    });
  }
}
