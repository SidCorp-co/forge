import type { ChecklistAnswer, ChecklistRefusal } from '@forge/contracts/checklists';
import { sql } from 'drizzle-orm';
import { check, index, integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { actorAgencies, kernelTransitionEntities } from './schema-vocabulary.js';

export const kernelTransitionActorTypes = ['user', 'system', 'runner', 'sweeper'] as const;

export type KernelTransitionActorType = (typeof kernelTransitionActorTypes)[number];

// Append-only record of every status move on every machine (`@forge/contracts/machines`), written
// by the one kernel transition `lifecycle/transition.ts:transition` in the move's own transaction:
// one row per moved entity. `from_status` is the status the row actually left (read under the row
// lock); `actor_id` is a bare uuid (no FK), so a system actor records NULL. `from_status` and
// `to_status` are history: they carry no CHECK and keep a state a later machine version retired.
export const kernelTransitions = pgTable(
  'kernel_transitions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    entity: text('entity', { enum: kernelTransitionEntities }).notNull(),
    entityId: uuid('entity_id').notNull(),
    fromStatus: text('from_status'),
    toStatus: text('to_status').notNull(),
    /** The version of the machine that judged the move (`StatusMachine.version`); null on a row
     *  recorded before machines were versioned. */
    machineVersion: integer('machine_version'),
    /** Free text of any length; never indexed, as a btree refuses an entry past about 2.7 KB (ISS-2348). */
    reason: text('reason'),
    actorType: text('actor_type', { enum: kernelTransitionActorTypes }).notNull(),
    actorAgency: text('actor_agency', { enum: actorAgencies }).notNull(),
    actorId: uuid('actor_id'),
    /** The credential the move was made with; null for a session or a system actor. */
    actorTokenId: uuid('actor_token_id'),
    /** The person that credential acts for (`personal_access_tokens.on_behalf_of`). */
    actorOnBehalfOf: uuid('actor_on_behalf_of'),
    source: text('source').notNull(),
    /** The checklist that judged a move along an edge naming one, its version, and every answer,
     *  given or assumed; all three null on any other move and on one recorded before checklists. */
    checklist: text('checklist'),
    checklistVersion: integer('checklist_version'),
    checklistAnswers: jsonb('checklist_answers').$type<ChecklistAnswer[]>(),
    /** Every gate the edge taken asked and the move passed (`@forge/contracts/move-gates:edgeGates`),
     *  empty on an edge asking none; null on a row recorded before gates were recorded. */
    gates: text('gates').array(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    entityIdx: index('kernel_transitions_entity_idx').on(t.entity, t.entityId),
    createdAtIdx: index('kernel_transitions_created_at_idx').on(t.createdAt),
    /** An issue's newest move into `closed`, which a release roster asks of each closed issue (0635, ISS-1070 r10). */
    issueClosedIdx: index('kernel_transitions_issue_closed_idx')
      .on(t.entityId, t.createdAt.desc(), t.id.desc())
      .where(sql`${t.entity} = 'issue' AND ${t.toStatus} = 'closed'`),
    checklistChk: check(
      'kernel_transitions_checklist_chk',
      sql`(${t.checklist} IS NULL AND ${t.checklistVersion} IS NULL AND ${t.checklistAnswers} IS NULL) OR (${t.checklist} IS NOT NULL AND ${t.checklistVersion} >= 1 AND jsonb_typeof(${t.checklistAnswers}) = 'array')`,
    ),
    gatesChk: check(
      'kernel_transitions_gates_chk',
      sql`${t.checklist} IS NULL OR ${t.gates} IS NULL OR ${t.checklist} = ANY(${t.gates})`,
    ),
  }),
);

// One row per move a gate refused (REQ-34 BC-8): a checklist, or a move check
// (`@forge/contracts/move-gates:refusingGate`); a refusal by any other guard is no gate's and is not
// kept. Written by the kernel transition on its own connection, so a caller rolling its transaction
// back keeps it; only a move that ran writes one, never a read that evaluates a gate.
export const kernelRefusedMoves = pgTable(
  'kernel_refused_moves',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    entity: text('entity', { enum: kernelTransitionEntities }).notNull(),
    entityId: uuid('entity_id').notNull(),
    fromStatus: text('from_status').notNull(),
    toStatus: text('to_status').notNull(),
    machineVersion: integer('machine_version').notNull(),
    gate: text('gate').notNull(),
    gateVersion: integer('gate_version').notNull(),
    refusals: jsonb('refusals')
      .$type<Array<ChecklistRefusal | { code: string; path: string; detail: string }>>()
      .notNull(),
    actorType: text('actor_type', { enum: kernelTransitionActorTypes }).notNull(),
    actorAgency: text('actor_agency', { enum: actorAgencies }).notNull(),
    actorId: uuid('actor_id'),
    actorTokenId: uuid('actor_token_id'),
    actorOnBehalfOf: uuid('actor_on_behalf_of'),
    source: text('source').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    entityIdx: index('kernel_refused_moves_entity_idx').on(t.entity, t.entityId),
    createdAtIdx: index('kernel_refused_moves_created_at_idx').on(t.createdAt),
    refusalsChk: check(
      'kernel_refused_moves_refusals_chk',
      sql`jsonb_typeof(${t.refusals}) = 'array' AND jsonb_array_length(${t.refusals}) >= 1`,
    ),
  }),
);
