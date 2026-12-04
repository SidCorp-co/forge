// What a room agent's edit of its own post is kept under on the room's record, and the window the agent
// is taught to edit within (ISS-1535, ISS-1588). Kept apart from `reply-edit.ts` so the record readers
// and the capability card read them without pulling in the edit door.

/** The `tool` the edit is kept under on the room's record. */
export const EDIT_TOOL = 'edit';

/**
 * The window after its own post inside which an edit corrects it, as taught (ISS-1588): an edit
 * notifies nobody and keeps the post's old time, so past this window, or for facts the post never
 * carried, the agent posts anew. Taught by the edit card and counted (`reply-metrics.ts`), never refused.
 */
export const SUPPORT_EDIT_WINDOW_MINUTES = 10;
