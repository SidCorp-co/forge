// The two acts of a project's live work (ISS-1516): the read of its state and the acts that keep it moving.

import { type KeepMovingActInput, keepMoving } from './keep-moving.js';
import type { RoomRow } from './store.js';
import { systemRead } from './system-read.js';

export type SystemActInput = { action: 'system'; project?: string | undefined };

export function liveWorkAct(
  room: RoomRow,
  input: SystemActInput | KeepMovingActInput,
  turn: string | null | undefined,
) {
  if (input.action === 'system') return systemRead(room, { project: input.project });
  const { action: _, ...request } = input;
  return keepMoving(room, request, turn);
}
