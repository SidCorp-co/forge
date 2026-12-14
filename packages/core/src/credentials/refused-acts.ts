// The writes an agent credential made on a project, as the audit log kept them (ISS-1779, REQ-127
// BC-4): what the gate-stalls report folds into stalls per gate. A read of the log, never a write;
// the table is this module's (`mcpAuditLog`).

import { and, eq, gte, inArray, isNotNull, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { mcpAuditLog } from '../db/schema.js';

/** One act of a token on a project: how it ended and the refusal code it answered with, if any. */
export interface AuditedAct {
  tokenId: string;
  tool: string;
  action: string | null;
  resultCode: string;
  refusalCode: string | null;
  at: Date;
}

/**
 * Every act, oldest first, of each token that was refused at least once on the project since `from`:
 * its refusals and the acts that ended them. A token never refused is left out.
 */
export async function actsOfRefusedTokens(projectId: string, from: Date): Promise<AuditedAct[]> {
  const refused = db
    .select({ tokenId: mcpAuditLog.tokenId })
    .from(mcpAuditLog)
    .where(
      and(
        eq(mcpAuditLog.projectId, projectId),
        gte(mcpAuditLog.createdAt, from),
        isNotNull(mcpAuditLog.refusalCode),
        isNotNull(mcpAuditLog.tokenId),
      ),
    );
  const rows = await db
    .select({
      tokenId: mcpAuditLog.tokenId,
      tool: mcpAuditLog.tool,
      action: mcpAuditLog.action,
      resultCode: mcpAuditLog.resultCode,
      refusalCode: mcpAuditLog.refusalCode,
      at: mcpAuditLog.createdAt,
    })
    .from(mcpAuditLog)
    .where(
      and(
        eq(mcpAuditLog.projectId, projectId),
        gte(mcpAuditLog.createdAt, from),
        inArray(mcpAuditLog.tokenId, refused),
      ),
    )
    .orderBy(mcpAuditLog.createdAt, sql`${mcpAuditLog.id}`);
  return rows.flatMap((r) => (r.tokenId === null ? [] : [{ ...r, tokenId: r.tokenId }]));
}
