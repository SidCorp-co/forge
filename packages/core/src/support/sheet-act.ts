// A room agent's read of a Google Sheet a person linked (ISS-1575; owner 2026-12-04: "Babo must be able
// to read Google Sheets; we have a service account"). In SidCRM's room a member linked the Feedback CRM
// sheet and asked for it to be read, and the agent answered that it could not open it and asked her to
// paste each row into the chat. The read goes through the room's own project's Google binding
// (`integrations/google`), so the service account's key never reaches the session, and it is read-only:
// the account's scope cannot write. A sheet the account has not been shared with is refused by name,
// the refusal carrying the address to share it with, which is what the agent tells the person in one
// line, never a request to paste rows. Nothing refuses a reply for lacking a read: the act is a tool,
// taught by its card and the room guide.

import type { GoogleSheetRead } from '@forge/contracts/integrations';
import type { SupportSheetRequest } from '@forge/contracts/support-sheet';
import { readProjectSheet } from '../integrations/google/index.js';
import { RefusalError } from '../lib/refusal.js';
import { knownThread, no, type Outcome, threadUnknown } from './outcome.js';
import { insertAction, type RoomRow } from './store.js';

export type SheetActInput = { action: 'sheet' } & SupportSheetRequest;

/** `sheet`: read one tab and range of a Google Sheet through the room's project's Google binding. */
export async function sheetAct(
  room: RoomRow,
  input: SheetActInput,
): Promise<Outcome<GoogleSheetRead>> {
  const conversationId = await knownThread(room, input.thread);
  if (!conversationId) return threadUnknown(input.thread);
  let read: GoogleSheetRead;
  try {
    read = await readProjectSheet({
      projectId: room.projectId,
      link: input.link,
      spreadsheetId: input.spreadsheetId,
      tab: input.tab,
      range: input.range,
      rows: input.rows,
    });
  } catch (err) {
    if (!(err instanceof RefusalError)) throw err;
    // the Google code and its words ride in the one refusal: the agent switches on the code
    return no(
      'SUPPORT_SHEET_NOT_READ',
      '/link',
      err.refusals.map((r) => `${r.code}: ${r.detail}`).join('; '),
    );
  }
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId,
    thread: input.thread,
    kind: 'operation',
    actorKind: 'session',
    tool: 'sheet',
    // which sheet and range, never its cells
    input: { spreadsheetId: read.spreadsheetId, range: read.range },
    output: { rows: read.rowCount, truncated: read.truncated !== null },
  });
  return { ok: true, value: read };
}
