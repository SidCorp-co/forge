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

/** What an edit that adds a question or a decision is told (ISS-1709): the post is already edited, the flag only teaches. */
export const EDIT_NEW_ASK_FLAG =
  'Your edit added a question or a choice to a post the person has already seen. An edit notifies nobody, so they will not know it is there (a client answered such an edit fifteen hours late): send the question as a NEW message, and keep an edit for a typo.';

const choiceMarks = (t: string) => (t.match(/(?:^|[\s(])\(?[a-d]\)\s/gi) ?? []).length;

/** Whether `after` asks something `before` did not: more question marks, or more lettered options. */
export function editAddsAsk(before: string | null, after: string): boolean {
  const was = before ?? '';
  const marks = (t: string) => (t.match(/\?/g) ?? []).length;
  return marks(after) > marks(was) || choiceMarks(after) > choiceMarks(was);
}
