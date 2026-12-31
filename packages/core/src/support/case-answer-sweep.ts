// A master's answer given before ISS-1606 went live never reached its asking thread (ISS-1609, REQ-120):
// the case's last move is the master's (a say that left it open, a wait on the agent, a resolve), and no turn followed. This sweep
// finds each such case and hands its answer on by the one hand-over a live answer takes
// (`case-answer.ts:tellCaseAnswer`: the recorded `message_in` plus `deliverWaiting`). It is once per
// case by that hand-over's own id (`case-answer:<case>:<seq>`), so a second sweep, a redelivered event
// or another core hands it nowhere (a voiced room's master having taken it is entered the same way, so a rollback to the room agent hands none of those), and a case the live path already handed is not handed again. A case
// whose agent said in that case after the answer is left alone (an act about another case in the thread is not),
// and so is one whose last master move waits on another seat, which the agent has nothing to act on. Core posts nothing;
// the agent speaks in its own words. Nothing of a case or its words is logged.

import { and, asc, eq, gt, inArray, ne, or, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { caseMessages, cases } from '../db/schema-cases.js';
import { supportActions } from '../db/schema-support.js';
import { logger } from '../lib/logger.js';
import { askingThread, tellCaseAnswer } from './case-answer.js';

/** The most cases one sweep hands on; the rest wait for the next one. */
const SWEEP_LIMIT = 100;

/**
 * Whether the room's session said in this case after the time. Only a `case_say` on this very case
 * shows the agent took the answer up: a reply, a read or any act in the thread may be about another
 * case, and no act of a plain reply names the case it answers. A second delivery the guard misses is
 * a no-op by the hand-over id.
 */
async function agentSaidInCaseSince(caseId: string, since: Date): Promise<boolean> {
  const [row] = await db
    .select({ id: supportActions.id })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.kind, 'operation'),
        eq(supportActions.tool, 'case_say'),
        eq(supportActions.actorKind, 'session'),
        sql`${supportActions.output} ->> 'case' = ${caseId}`,
        gt(supportActions.createdAt, since),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/** One sweep: answers how many stranded answers were handed to their asking thread. */
export async function sweepStrandedAnswers(): Promise<number> {
  const stranded = await db
    .select({ caseId: cases.id, seq: caseMessages.seq, at: caseMessages.createdAt })
    .from(cases)
    .innerJoin(
      caseMessages,
      and(eq(caseMessages.caseId, cases.id), eq(caseMessages.seq, cases.lastSeq)),
    )
    .where(
      and(
        // a master's say to a waiting agent leaves the case open and waiting on no one; only a master
        // move that waits on another seat is not the agent's to act on
        or(ne(cases.state, 'waiting'), eq(cases.waitingOnRole, 'room_agent')),
        inArray(caseMessages.authorRole, ['master', 'peer_master', 'admin_agent']),
        ne(caseMessages.move, 'withdrawn'),
        sql`NOT EXISTS (SELECT 1 FROM support_actions a WHERE a.external_id = 'case-answer:' || ${cases.id}::text || ':' || ${caseMessages.seq}::text AND a.kind IN ('message_in', 'operation'))`,
      ),
    )
    .orderBy(asc(caseMessages.createdAt))
    .limit(SWEEP_LIMIT);
  let handed = 0;
  for (const c of stranded) {
    try {
      const asked = await askingThread(c.caseId);
      if (!asked || (await agentSaidInCaseSince(c.caseId, c.at))) continue;
      if (await tellCaseAnswer({ caseId: c.caseId, seq: c.seq })) handed += 1;
    } catch (err) {
      logger.error({ err, caseId: c.caseId }, 'support: a stranded case answer was not handed on');
    }
  }
  if (handed > 0) logger.info({ handed }, 'support: stranded case answers handed to their threads');
  return handed;
}
