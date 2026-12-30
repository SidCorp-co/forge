// How each listed feedback item is cleared (ISS-2286 c84, FB-1813): through its issue, or a retarget naming who holds it.

import {
  PRODUCT_DEBT_HANDOVER,
  PRODUCT_DEBT_ISSUE_LINK,
  PRODUCT_DEBT_RETARGET,
  type ProductDebtFeedbackClear,
  type ProductDebtRetargetHolder,
} from '@forge/contracts/product-debt';
import { and, asc, inArray, ne, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { feedback } from '../db/schema-feedback.js';
import { issues } from '../db/schema-issues.js';
import { APPROVE_FEEDBACK, addresseeOfAct, heldStewardOf } from '../steward/index.js';
import { feedbackIssueIds } from './product-debt-read.js';

const RETARGET = { permission: APPROVE_FEEDBACK, what: 'retarget', door: 'feedback retarget' };

export async function retargetHolderOf(projectId: string): Promise<ProductDebtRetargetHolder> {
  const to = await addresseeOfAct(projectId, RETARGET, await heldStewardOf(projectId));
  if (to.to === 'master') return { who: 'master', handover: PRODUCT_DEBT_HANDOVER.master };
  if (to.to === 'nobody') return { who: 'nobody', why: to.why };
  return {
    who: 'people',
    names: to.holders.map((h) => h.name),
    handover: PRODUCT_DEBT_HANDOVER.people,
  };
}

export async function feedbackClearsOf(
  projectId: string,
  ids: readonly string[],
): Promise<(id: string) => ProductDebtFeedbackClear> {
  const rows =
    ids.length === 0
      ? []
      : await db
          .select({ id: feedback.id, seq: issues.issSeq })
          .from(feedback)
          .innerJoin(issues, sql`${issues.id} IN ${feedbackIssueIds}`)
          .where(and(inArray(feedback.id, [...ids]), ne(issues.status, 'dropped')))
          .orderBy(asc(issues.issSeq));
  const keys = new Map<string, string[]>();
  for (const r of rows) keys.set(r.id, [...(keys.get(r.id) ?? []), `ISS-${r.seq}`]);
  const retarget: ProductDebtFeedbackClear | null = ids.some((id) => !keys.has(id))
    ? { by: 'retarget', door: PRODUCT_DEBT_RETARGET, heldBy: await retargetHolderOf(projectId) }
    : null;
  return (id) => {
    const linked = keys.get(id);
    return linked || !retarget
      ? { by: 'issue', issues: linked ?? [], door: PRODUCT_DEBT_ISSUE_LINK }
      : retarget;
  };
}
