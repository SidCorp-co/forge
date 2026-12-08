// The database half of `reply-patterns.ts:ledgerIn` (ISS-1534): whether a reply row carries ledger or
// version text, counted in the database so no reply's words come back. The ledger words count whoever
// asked; a version number counts unless the latest member message before the reply asked which version
// runs, since telling a person the version they asked for is the answer, not the ledger.

import { type SQL, sql } from 'drizzle-orm';
import { supportActions } from '../db/schema-support.js';
import {
  LEDGER_WORDS_PATTERN,
  VERSION_PATTERN,
  VERSION_QUESTION_PATTERN,
} from './reply-patterns.js';

export function ledgerSql(): SQL<boolean> {
  const text = sql`coalesce(${supportActions.input}->>'text', '')`;
  return sql<boolean>`(${text} ~* ${LEDGER_WORDS_PATTERN}
    or (${text} ~* ${VERSION_PATTERN}
      and not coalesce((
        select m.input->>'text' from support_actions m
        where m.room_id = ${supportActions.roomId} and m.thread = ${supportActions.thread}
          and m.kind = 'message_in' and m.actor_kind = 'member'
          and m.created_at <= ${supportActions.createdAt}
        order by m.created_at desc limit 1) ~* ${VERSION_QUESTION_PATTERN}, false)))`;
}

/** The latest member message of the thread before the reply: what a burst is counted per (a person asking four things and answered four times was not spammed). */
export const questionSql = (): SQL<string | null> => sql<string | null>`(
  select m.id::text from support_actions m
  where m.room_id = ${supportActions.roomId} and m.thread = ${supportActions.thread}
    and m.kind = 'message_in' and m.actor_kind = 'member'
    and m.created_at <= ${supportActions.createdAt}
  order by m.created_at desc limit 1)`;
