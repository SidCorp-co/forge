// The items a project's product debt counts (ISS-2336): each group listed from the very condition its
// figure is counted by (`product-debt-read.ts`), oldest first, paged with the read for the rest.

import { feedbackKey } from '@forge/contracts/feedback';
import {
  PRODUCT_DEBT_DESIGN_CLEARED_BY,
  PRODUCT_DEBT_GROUPS,
  type ProductDebtDesign,
  type ProductDebtGroup,
  type ProductDebtGroupName,
  type ProductDebtItem,
  type ProductDebtList,
  type ProductDebtTouch,
  productDebtPath,
} from '@forge/contracts/product-debt';
import { requirementKey } from '@forge/contracts/requirements';
import { asc, type SQL, sql } from 'drizzle-orm';
import type { AnyPgColumn, PgTable } from 'drizzle-orm/pg-core';
import { db } from '../db/client.js';
import { feedback } from '../db/schema-feedback.js';
import { issues } from '../db/schema-issues.js';
import { requirements } from '../db/schema-requirements.js';
import { productDebtOf } from './product-debt.js';
import { feedbackClearsOf } from './product-debt-clear.js';
import {
  draftRequirements,
  readProductDebtFacts,
  staleTouches,
  unlinkedFeedback,
  unlinkedIssues,
} from './product-debt-read.js';

export interface ProductDebtPage {
  group?: ProductDebtGroupName;
  offset: number;
  limit: number;
}

const iso = (d: Date | string): string => new Date(d).toISOString();

function paged<T extends ProductDebtItem>(
  projectId: string,
  group: ProductDebtGroupName,
  count: number,
  items: T[],
  page: ProductDebtPage,
): ProductDebtGroup<T> {
  const after = page.offset + items.length;
  return {
    count,
    items,
    more:
      after < count
        ? {
            remaining: count - after,
            next: `${productDebtPath(projectId)}?group=${group}&offset=${after}&limit=${page.limit}`,
          }
        : null,
  };
}

/** One group's page of rows, oldest first, from its count's own condition. */
function rowsOf(
  t: {
    id: AnyPgColumn;
    seq: AnyPgColumn;
    title: AnyPgColumn;
    createdAt: AnyPgColumn;
    table: PgTable;
  },
  where: SQL,
  page: ProductDebtPage,
) {
  return db
    .select({ id: t.id, seq: t.seq, title: t.title, at: t.createdAt })
    .from(t.table)
    .where(where)
    .orderBy(asc(t.createdAt), asc(t.id))
    .offset(page.offset)
    .limit(page.limit) as unknown as Promise<
    Array<{ id: string; seq: number; title: string; at: Date }>
  >;
}

const FEEDBACK_ROW = {
  table: feedback,
  id: feedback.id,
  seq: feedback.fbSeq,
  title: feedback.title,
  createdAt: feedback.createdAt,
};
const ISSUE_ROW = {
  table: issues,
  id: issues.id,
  seq: issues.issSeq,
  title: issues.title,
  createdAt: issues.createdAt,
};
const REQUIREMENT_ROW = {
  table: requirements,
  id: requirements.id,
  seq: requirements.reqSeq,
  title: requirements.title,
  createdAt: requirements.createdAt,
};

async function designsPage(projectId: string, page: ProductDebtPage): Promise<ProductDebtDesign[]> {
  const designs = (await db.execute(sql`
    SELECT w.id, w.flow, coalesce(w.document->>'title', w.flow) AS title, w.updated_at
    FROM project_workflows w
    WHERE w.id IN (SELECT s.workflow_id FROM (${staleTouches(projectId)}) s)
    ORDER BY w.updated_at, w.id
    OFFSET ${page.offset} LIMIT ${page.limit}
  `)) as unknown as Array<{ id: string; flow: string; title: string; updated_at: string }>;
  if (designs.length === 0) return [];
  const ids = designs.map((d) => d.id);
  const touches = (await db.execute(sql`
    SELECT s.workflow_id, s.issue_id, s.via, s.linked_at, s.merged_at,
           'ISS-' || i.iss_seq AS key, i.title, r.req_seq -- ISS-992:canonical
    FROM (${staleTouches(projectId)}) s
    JOIN issues i ON i.id = s.issue_id
    LEFT JOIN requirements r ON r.id = s.requirement_id
    WHERE s.workflow_id IN (${sql.join(
      ids.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})
    ORDER BY s.merged_at, i.iss_seq
  `)) as unknown as Array<{
    workflow_id: string;
    issue_id: string;
    via: ProductDebtTouch['via'];
    linked_at: string;
    merged_at: string;
    key: string;
    title: string;
    req_seq: number | null;
  }>;
  return designs.map((d) => ({
    id: d.id,
    key: d.flow,
    title: d.title,
    at: iso(d.updated_at),
    touchedBy: touches
      .filter((t) => t.workflow_id === d.id)
      .map((t) => ({
        id: t.issue_id,
        key: t.key,
        title: t.title,
        via: t.via,
        requirement: t.req_seq === null ? null : requirementKey(Number(t.req_seq)),
        linkedAt: iso(t.linked_at),
        landedAt: iso(t.merged_at),
      })),
  }));
}

/** The list, every group's first page, or one group's page where `group` names it. */
export async function readProductDebtList(
  projectId: string,
  page: ProductDebtPage,
  now: Date = new Date(),
): Promise<ProductDebtList> {
  const facts = await readProductDebtFacts(projectId);
  const wanted = new Set<ProductDebtGroupName>(page.group ? [page.group] : PRODUCT_DEBT_GROUPS);
  const at = page.group ? page : { ...page, offset: 0 };
  const groups: ProductDebtList['groups'] = {};
  const keyed =
    (key: (seq: number) => string) =>
    (r: { id: string; seq: number; title: string; at: Date }): ProductDebtItem => ({
      id: r.id,
      key: key(r.seq),
      title: r.title,
      at: iso(r.at),
    });
  if (wanted.has('feedback')) {
    const rows = await rowsOf(FEEDBACK_ROW, unlinkedFeedback(projectId), at);
    const clearOf = await feedbackClearsOf(
      projectId,
      rows.map((r) => r.id),
    );
    groups.feedback = paged(
      projectId,
      'feedback',
      facts.feedbackUnlinked,
      rows.map((r) => ({ ...keyed(feedbackKey)(r), clear: clearOf(r.id) })),
      at,
    );
  }
  if (wanted.has('issues')) {
    const rows = await rowsOf(ISSUE_ROW, unlinkedIssues(projectId), at);
    groups.issues = paged(
      projectId,
      'issues',
      facts.issuesUnlinked,
      rows.map(keyed((s) => `ISS-${s}`)),
      at,
    );
  }
  if (wanted.has('requirements')) {
    const rows = await rowsOf(REQUIREMENT_ROW, draftRequirements(projectId), at);
    groups.requirements = paged(
      projectId,
      'requirements',
      facts.requirementsDraft,
      rows.map(keyed(requirementKey)),
      at,
    );
  }
  if (wanted.has('designs')) {
    groups.designs = {
      ...paged(
        projectId,
        'designs',
        facts.workflowsNotUpdated,
        await designsPage(projectId, at),
        at,
      ),
      clearedBy: PRODUCT_DEBT_DESIGN_CLEARED_BY,
    };
  }
  return { asOf: now.toISOString(), total: productDebtOf(facts).total, groups };
}
