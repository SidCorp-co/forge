// The rows behind a project's environment variables (REQ-80): the variable, its value in the one
// secret store (`project_secrets` under the reserved scope), the proposals agents make and the audit.
// Every write here runs inside the caller's transaction, so a value and the row naming it land
// together or not at all. An entry asked for and holding no value yet (ISS-2411) is read by no value
// read here: `variables-requests.ts` reads it, and the first value written at its key takes it over.

import type { VariableEventAct } from '@forge/contracts/variables';
import { and, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import { projectSecrets } from '../db/schema-project-config.js';
import {
  NAMED_SECRET_KEY_PREFIX,
  projectVariableEvents,
  projectVariableProposals,
  projectVariables,
  VARIABLE_SECRET_SCOPE,
} from '../db/schema-project-variables.js';
import { emitEvents } from '../outbox/index.js';

type EntryRow = typeof projectVariables.$inferSelect;
/** An entry holding a value: every read here answers these alone. */
export type VariableRow = EntryRow & { fingerprint: string };
export type ProposalRow = typeof projectVariableProposals.$inferSelect;
export type EventRow = typeof projectVariableEvents.$inferSelect;

const held = isNotNull(projectVariables.fingerprint);
const heldRows = (rows: EntryRow[]) => rows as VariableRow[];

/** The name a value is stored under: one per variable or proposal, never reused. */
export const valueNameOf = (kind: 'v' | 'p', id: string) => `${kind}-${id.replaceAll('-', '')}`;

export async function listVariables(projectId: string, tx: Tx = db): Promise<VariableRow[]> {
  const rows = await tx
    .select()
    .from(projectVariables)
    .where(
      and(
        eq(projectVariables.projectId, projectId),
        eq(projectVariables.secretScope, VARIABLE_SECRET_SCOPE),
        held,
      ),
    )
    .orderBy(projectVariables.key, projectVariables.environment);
  return heldRows(rows);
}

export async function listAllValues(projectId: string, tx: Tx = db): Promise<VariableRow[]> {
  const rows = await tx
    .select()
    .from(projectVariables)
    .where(and(eq(projectVariables.projectId, projectId), held))
    .orderBy(projectVariables.key, projectVariables.environment);
  return heldRows(rows);
}

export async function sensitiveStored(projectId: string): Promise<{ name: string; enc: Buffer }[]> {
  return db
    .select({ name: projectVariables.key, enc: projectSecrets.valueEnc })
    .from(projectVariables)
    .innerJoin(
      projectSecrets,
      and(
        eq(projectSecrets.projectId, projectVariables.projectId),
        eq(projectSecrets.scope, projectVariables.secretScope),
        eq(projectSecrets.name, projectVariables.secretName),
      ),
    )
    .where(and(eq(projectVariables.projectId, projectId), eq(projectVariables.secret, true)));
}

export const namedSecretRefOf = (row: Pick<VariableRow, 'key' | 'secretScope'>): string | null =>
  row.secretScope !== VARIABLE_SECRET_SCOPE && row.key.startsWith(NAMED_SECRET_KEY_PREFIX)
    ? row.key.slice(NAMED_SECRET_KEY_PREFIX.length)
    : null;

export async function holdNamedSecret(
  tx: Tx,
  row: {
    projectId: string;
    scope: string;
    name: string;
    fingerprint: string;
    userId: string | null;
  },
): Promise<void> {
  await tx
    .insert(projectVariables)
    .values({
      projectId: row.projectId,
      key: `${NAMED_SECRET_KEY_PREFIX}${row.scope}/${row.name}`,
      environment: null,
      secret: true,
      protected: false,
      secretScope: row.scope,
      secretName: row.name,
      fingerprint: row.fingerprint,
      createdBy: row.userId,
      updatedBy: row.userId,
    })
    .onConflictDoUpdate({
      target: [
        projectVariables.projectId,
        projectVariables.secretScope,
        projectVariables.secretName,
      ],
      set: {
        fingerprint: row.fingerprint,
        // a requested entry taken over is its first value, not a change of one (ISS-2411)
        version: sql`CASE WHEN ${projectVariables.fingerprint} IS NULL THEN ${projectVariables.version} ELSE ${projectVariables.version} + 1 END`,
        updatedBy: row.userId,
        updatedAt: new Date(),
      },
    });
}

export async function namedSecretRow(
  projectId: string,
  scope: string,
  name: string,
): Promise<VariableRow | null> {
  const [row] = await db
    .select()
    .from(projectVariables)
    .where(
      and(
        eq(projectVariables.projectId, projectId),
        eq(projectVariables.secretScope, scope),
        eq(projectVariables.secretName, name),
        held,
      ),
    )
    .limit(1);
  return (row as VariableRow | undefined) ?? null;
}

export async function releaseNamedSecret(
  tx: Tx,
  projectId: string,
  scope: string,
  name: string,
): Promise<void> {
  await tx
    .delete(projectVariables)
    .where(
      and(
        eq(projectVariables.projectId, projectId),
        eq(projectVariables.secretScope, scope),
        eq(projectVariables.secretName, name),
      ),
    );
}

export const UNRECORDED = 'unrecorded';

export async function healFingerprint(tx: Tx, id: string, fingerprint: string): Promise<void> {
  await tx
    .update(projectVariables)
    .set({ fingerprint })
    .where(and(eq(projectVariables.id, id), eq(projectVariables.fingerprint, UNRECORDED)));
}

export async function variableById(
  tx: Tx,
  projectId: string,
  id: string,
  lock = false,
): Promise<VariableRow | null> {
  const q = tx
    .select()
    .from(projectVariables)
    .where(and(eq(projectVariables.projectId, projectId), eq(projectVariables.id, id), held))
    .limit(1);
  const [row] = lock ? await q.for('update') : await q;
  return (row as VariableRow | undefined) ?? null;
}

export async function variableAt(
  tx: Tx,
  projectId: string,
  key: string,
  environment: string | null,
): Promise<VariableRow | null> {
  const [row] = await tx
    .select()
    .from(projectVariables)
    .where(
      and(
        eq(projectVariables.projectId, projectId),
        eq(projectVariables.key, key),
        environment === null
          ? isNull(projectVariables.environment)
          : eq(projectVariables.environment, environment),
        held,
      ),
    )
    .limit(1)
    .for('update');
  return (row as VariableRow | undefined) ?? null;
}

export async function keysHeld(projectId: string, keys: readonly string[]): Promise<Set<string>> {
  if (keys.length === 0) return new Set();
  const rows = await db
    .select({ key: projectVariables.key })
    .from(projectVariables)
    .where(
      and(
        eq(projectVariables.projectId, projectId),
        inArray(projectVariables.key, [...keys]),
        held,
      ),
    );
  return new Set(rows.map((r) => r.key));
}

/** Write a value into the one store, replacing what the name held. */
export async function putValue(
  tx: Tx,
  projectId: string,
  name: string,
  valueEnc: Buffer,
  scope: string = VARIABLE_SECRET_SCOPE,
) {
  const now = new Date();
  await tx
    .insert(projectSecrets)
    .values({ projectId, scope, name, valueEnc, updatedAt: now })
    .onConflictDoUpdate({
      target: [projectSecrets.projectId, projectSecrets.scope, projectSecrets.name],
      set: { valueEnc, updatedAt: now },
    });
}

export async function dropValue(
  tx: Tx,
  projectId: string,
  name: string,
  scope: string = VARIABLE_SECRET_SCOPE,
): Promise<void> {
  await tx
    .delete(projectSecrets)
    .where(
      and(
        eq(projectSecrets.projectId, projectId),
        eq(projectSecrets.scope, scope),
        eq(projectSecrets.name, name),
      ),
    );
}

/** The encrypted values stored under these names. */
export async function valuesOf(
  projectId: string,
  names: readonly string[],
  tx: Tx = db,
  scope: string = VARIABLE_SECRET_SCOPE,
): Promise<Map<string, Buffer>> {
  if (names.length === 0) return new Map();
  const rows = await tx
    .select({ name: projectSecrets.name, valueEnc: projectSecrets.valueEnc })
    .from(projectSecrets)
    .where(
      and(
        eq(projectSecrets.projectId, projectId),
        eq(projectSecrets.scope, scope),
        inArray(projectSecrets.name, [...names]),
      ),
    );
  return new Map(rows.map((r) => [r.name, r.valueEnc]));
}

/**
 * A new variable's row, its value already stored under `valueNameOf('v', row.id)`. An entry asked for
 * at the same key and scope is taken over in place (ISS-2411): it moves from requested to set, keeping
 * its id and the asks still to hear of it, so a fill never leaves a second row beside the request.
 */
export async function insertVariable(
  tx: Tx,
  row: {
    id: string;
    projectId: string;
    key: string;
    environment: string | null;
    secret: boolean;
    protected: boolean;
    fingerprint: string;
    userId: string | null;
  },
): Promise<VariableRow> {
  const values = {
    secret: row.secret,
    protected: row.protected,
    secretName: valueNameOf('v', row.id),
    fingerprint: row.fingerprint,
    updatedBy: row.userId,
  };
  const [taken] = await tx
    .update(projectVariables)
    .set({ ...values, createdBy: row.userId, updatedAt: new Date() })
    .where(
      and(
        eq(projectVariables.projectId, row.projectId),
        eq(projectVariables.key, row.key),
        row.environment === null
          ? isNull(projectVariables.environment)
          : eq(projectVariables.environment, row.environment),
        isNull(projectVariables.fingerprint),
      ),
    )
    .returning();
  if (taken) return taken as VariableRow;
  const [inserted] = await tx
    .insert(projectVariables)
    .values({
      id: row.id,
      projectId: row.projectId,
      key: row.key,
      environment: row.environment,
      ...values,
      createdBy: row.userId,
    })
    .returning();
  if (!inserted) throw new Error('variables: the insert returned no row');
  return inserted as VariableRow;
}

export async function updateVariable(
  tx: Tx,
  id: string,
  set: {
    secret: boolean;
    protected: boolean;
    fingerprint: string;
    version: number;
    userId: string | null;
  },
): Promise<VariableRow> {
  const [updated] = await tx
    .update(projectVariables)
    .set({
      secret: set.secret,
      protected: set.protected,
      fingerprint: set.fingerprint,
      version: set.version,
      updatedBy: set.userId,
      updatedAt: new Date(),
    })
    .where(eq(projectVariables.id, id))
    .returning();
  if (!updated) throw new Error(`variables: variable ${id} vanished inside its own update`);
  return updated as VariableRow;
}

export async function deleteVariable(tx: Tx, row: VariableRow): Promise<void> {
  await tx.delete(projectVariables).where(eq(projectVariables.id, row.id));
  await dropValue(tx, row.projectId, row.secretName, row.secretScope);
}

export interface EventInput {
  projectId: string;
  variableId: string | null;
  act: VariableEventAct;
  key: string;
  environment: string | null;
  actorId: string | null;
  actorTokenId: string | null;
  agency: 'human' | 'agent' | null;
  oldFingerprint?: string | null;
  newFingerprint?: string | null;
  detail?: Record<string, unknown>;
}

/** The acts that give a slot a value, each told to the threads that asked for it (ISS-1348). */
const FILLING_ACTS: readonly VariableEventAct[] = ['created', 'updated', 'approved'];

/**
 * The slot an audit row names, as a room's secret asks name it: a project secret by its ref, a
 * variable by its scope (`*` for every environment) and key.
 */
export function slotKeyOf(e: Pick<EventInput, 'projectId' | 'key' | 'environment'>): string {
  return e.key.startsWith('secret://')
    ? `secret:${e.projectId}:${e.key}`
    : `variable:${e.projectId}:${e.environment ?? '*'}:${e.key}`;
}

export async function insertEvents(tx: Tx, events: readonly EventInput[]): Promise<void> {
  if (events.length === 0) return;
  // a value given to a slot is a fact the asking thread hears, by fingerprint, never the value
  await emitEvents(
    tx,
    events.flatMap((e) =>
      FILLING_ACTS.includes(e.act) && e.newFingerprint
        ? [
            {
              type: 'secret.slotFilled' as const,
              payload: {
                projectId: e.projectId,
                slot: slotKeyOf(e),
                fingerprint: e.newFingerprint,
                via: e.detail?.via === 'presigned' ? ('presigned' as const) : ('page' as const),
                by: e.actorId,
                at: new Date().toISOString(),
              },
            },
          ]
        : [],
    ),
  );
  await tx.insert(projectVariableEvents).values(
    events.map((e) => ({
      projectId: e.projectId,
      variableId: e.variableId,
      act: e.act,
      key: e.key,
      environment: e.environment,
      actorId: e.actorId,
      actorTokenId: e.actorTokenId,
      agency: e.agency,
      oldFingerprint: e.oldFingerprint ?? null,
      newFingerprint: e.newFingerprint ?? null,
      detail: e.detail ?? {},
    })),
  );
}

export async function listEvents(projectId: string, limit: number): Promise<EventRow[]> {
  return db
    .select()
    .from(projectVariableEvents)
    .where(eq(projectVariableEvents.projectId, projectId))
    .orderBy(desc(projectVariableEvents.at), desc(projectVariableEvents.id))
    .limit(limit);
}

export async function insertProposal(
  tx: Tx,
  row: Omit<typeof projectVariableProposals.$inferInsert, 'status'>,
): Promise<ProposalRow> {
  const [inserted] = await tx.insert(projectVariableProposals).values(row).returning();
  if (!inserted) throw new Error('variables: the proposal insert returned no row');
  return inserted;
}

export async function proposalById(
  tx: Tx,
  projectId: string,
  id: string,
): Promise<ProposalRow | null> {
  const [row] = await tx
    .select()
    .from(projectVariableProposals)
    .where(
      and(eq(projectVariableProposals.projectId, projectId), eq(projectVariableProposals.id, id)),
    )
    .limit(1)
    .for('update');
  return row ?? null;
}

export async function listProposals(projectId: string): Promise<ProposalRow[]> {
  return db
    .select()
    .from(projectVariableProposals)
    .where(eq(projectVariableProposals.projectId, projectId))
    .orderBy(desc(projectVariableProposals.createdAt));
}

export async function closeProposal(
  tx: Tx,
  id: string,
  set: { status: 'approved' | 'rejected'; decidedBy: string | null; reason: string | null },
): Promise<ProposalRow> {
  const [row] = await tx
    .update(projectVariableProposals)
    .set({
      status: set.status,
      decidedBy: set.decidedBy,
      decisionReason: set.reason,
      decidedAt: new Date(),
      secretName: null,
    })
    .where(eq(projectVariableProposals.id, id))
    .returning();
  if (!row) throw new Error(`variables: proposal ${id} vanished inside its own decision`);
  return row;
}
