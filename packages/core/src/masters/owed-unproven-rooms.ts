/** A room this master voices that is bound and not yet proven (ISS-2373): said on every pass, never counted as work. */
export interface UnprovenRoomOwed {
  rid: string;
  bindingId: string;
}

let reader: ((projectId: string) => Promise<UnprovenRoomOwed[]>) | null = null;
export function provideUnprovenRooms(read: typeof reader): void {
  reader = read;
}
export const readUnprovenRooms = async (projectId: string): Promise<UnprovenRoomOwed[]> =>
  (await reader?.(projectId)) ?? [];

/** Each bound room nothing has yet shown to reach you, with the one step that proves it. */
export function unprovenRoomsLine(rooms: readonly UnprovenRoomOwed[] | undefined): string {
  if (!rooms || rooms.length === 0) return '';
  const named = rooms.map((r) => `${r.rid} (binding ${r.bindingId})`).join(', ');
  return ` ${rooms.length === 1 ? 'Room' : 'Rooms'} ${named} ${rooms.length === 1 ? 'is' : 'are'} bound and unproven: no message written there has reached you yet, so never call ${rooms.length === 1 ? 'it' : 'them'} working. The one step that proves a room: a member writes any message in it (no test line is written where people read); ask the person who wanted it to write there once. Its proof then shows on the room (\`forge-runner api projects/<id>/support/rooms\`, no ROOM_UNPROVEN cause) and it leaves this line.`;
}
