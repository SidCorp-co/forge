import type { RoomRow } from './store.js';

export const homeOnly = (room: Partial<Pick<RoomRow, 'kind' | 'scope'>>) =>
  room.kind === 'operations' && room.scope === 'project';
