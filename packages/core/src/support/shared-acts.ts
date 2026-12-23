// The acts every kind of room takes (REQ-75 r6), split out of `acts.ts` to keep it under its line cap.

import type { SupportActInput } from './acts.js';
import { REFERENCE_ACTS } from './reference-acts.js';

/** The acts both kinds of room take: every bound channel keeps its record (REQ-75 r6). */
export const SHARED_ACTS = new Set<SupportActInput['action']>([
  'reply',
  'silent',
  // every room's agent records which project a message concerns and what it does with it (ISS-1243)
  'decide',
  'thread',
  'channel',
  'member',
  'rule',
  'common_issue',
  'route',
  'announce',
  'ask_owner',
  // a member's picture reads the same in an operations room as in a support group (ISS-1010)
  'image',
  // any room's agent talks a need through with a master and the owner in a case (ISS-1536)
  'case_say',
  'case_read',
  'case_wait',
  // and his answer there to a question he owes, recorded as his by the room he wrote it in (ISS-1347)
  'answer_question',
  'check_result',
  // every room agent raises what it needs in its project's technical channel (ISS-1243)
  'technical',
  // and makes the Forge act a person asks for as them, from their own message (ISS-1299)
  'owner_forge_act',
  // every room agent audits its own reply right after posting it (ISS-1250)
  'audit',
  // and reads who wrote a message and the thread around it (ISS-1250), and its guide (ISS-1251)
  'asker',
  'guide',
  // and reads a project's reference sources first, cites a use, and adds or proposes one (ISS-1252)
  ...REFERENCE_ACTS,
  // and writes a term a person names into the project's glossary (ISS-1256)
  'term',
  // and keeps what it learned of the project, a recurring problem or a user (ISS-1485)
  'keep',
  // and edits its own earlier post in place, a correction never a new post (ISS-1535)
  'edit',
  // and gives a person the link where they enter a credential, never in chat (ISS-1328)
  'secret_link',
  // and looks at a screen of its project's environment before saying what it shows (ISS-1356)
  'look',
  // and reacts to a message of its thread instead of posting that it is on it (ISS-1475)
  'react',
  // and shows a process, numbers or a marked drawing as a rendered picture (ISS-1526)
  'render',
  // and attaches a chat upload to an issue or feedback it reaches (ISS-1512), or reads its text (ISS-1514)
  'attach_file',
  'file_text',
  // and reads a Google Sheet a person linked, through its project's service account, never asking for rows to be pasted (ISS-1575)
  'sheet',
  // and reads a site's status, its orders or the alerts log of its project's own store (ISS-1847)
  'data_read',
  // and asks what Forge holds for its project before it says a resource is missing or asks for one (ISS-1693)
  'holds',
  'tree',
  // and checks a reply's lines and its thread's post budget before it posts (ISS-1732)
  'draft_check',
  // and reads the live state of its project's work, and keeps that work moving (ISS-1516)
  'system',
  'keep_moving',
  // and reads its project's workflow designs with the log of their revisions, and edits one with why (ISS-1545)
  'workflow',
  'workflow_edit',
  // and reads which thread of a shared room is its project's own (ISS-1981)
  'project',
  // and says, reads and waits in a case with its project's master and owner (ISS-1536)
  'case_say',
  'case_read',
  'case_wait',
]);
