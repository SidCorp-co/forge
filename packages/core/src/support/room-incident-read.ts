// A line of a room as an incident is judged from (REQ-138): the agent reads these, core reads none of them.

import type { RoomIncidentLine } from '@forge/contracts/room-incidents';

export interface RoomLine extends RoomIncidentLine {
  who: 'member' | 'agent';
  authorKey: string | null;
  addressed?: 'you' | 'others' | 'nobody' | undefined;
  replyTo?: string | null | undefined;
}

export const REPEAT_WINDOW_MS = 7 * 86_400_000;
