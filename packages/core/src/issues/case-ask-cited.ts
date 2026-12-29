// ISS-2282 c51 (FB-1721): an ask another seat made, recorded in a case message, is cited on the issue's
// decision as `case <id> message <n>`; it counts only where that message exists in a case the issue's
// project has a seat in (the case's own project, or a seat it holds).

import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';

export interface CaseCitation {
  /** The case id as cited: its first eight hex digits or more, lower-cased. */
  caseRef: string;
  seq: number;
}

const CITATION =
  /\bcase\s+([0-9a-f]{8}(?:-?[0-9a-f]{1,4}){0,7})[\s,;:]+(?:message|msg)\s*#?(\d+)\b/gi;

export function citedCaseMessages(words: string): CaseCitation[] {
  return [...words.matchAll(CITATION)].map((m) => ({
    caseRef: String(m[1]).toLowerCase(),
    seq: Number(m[2]),
  }));
}

/** Whether one citation in these words names a message of exactly one case the project has a seat in. */
export async function citesHeldCaseAsk(projectId: string, words: string): Promise<boolean> {
  for (const c of citedCaseMessages(words)) {
    const found = (await db.execute(sql`
      SELECT m.case_id
        FROM case_messages m
        JOIN cases c ON c.id = m.case_id
       WHERE c.id::text LIKE ${`${c.caseRef}%`}
         AND m.seq = ${c.seq}
         AND (c.project_id = ${projectId}::uuid
              OR EXISTS (SELECT 1 FROM case_participants p
                          WHERE p.case_id = c.id AND p.project_id = ${projectId}::uuid))
       LIMIT 2
    `)) as unknown as unknown[];
    if (found.length === 1) return true;
  }
  return false;
}
