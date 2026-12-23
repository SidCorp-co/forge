import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { db } from '../../src/db/client.js';
import { backgroundSettled } from '../../src/lib/background.js';
import { DEFAULT_POLICY } from '../../src/project-config/default-policy.js';
import { BOSS_SCHEMA } from '../../src/queue/boss.js';
import { CLAIM_MIN_RUNNER } from '../../src/runners/device-cap.js';

export async function rows<T>(query: ReturnType<typeof sql>): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[];
}

/** Tables whose rows a migration seeds as part of the schema (`schema-outbox.ts:outboxEventTypes`). */
const SEEDED_BY_MIGRATIONS = ['outbox_event_types'];

/**
 * Empties every table the migrations made, keeping the schema, its seeded rows and drizzle's journal.
 * The outbox's seq restarts with it, and a delivery's job id is built from that seq
 * (`outbox/queues.ts:deliveryJobId`), so the outbox jobs an earlier test left go too: kept, they hold
 * the ids the next test's deliveries are given, and those are dropped as duplicates without a word.
 *
 * A file that starts the outbox worker has deliveries running after its test returns: a commit wakes
 * them in-process (`outbox/worker.ts:wakeConsumers`), and a delivery writes inside its own
 * transaction. A TRUNCATE taken across one deadlocks against it (40P01), so the outbox is drained
 * first: deliveries not yet started are dropped, and the ones running are waited out.
 *
 * Work no request waits on (`lib/background.ts`: a PAT request's audit row, last use and `used`
 * push, an embedding, a placement, a release page refresh or naming) writes after its test returned,
 * and a TRUNCATE across it deadlocks the same way: the write holds its own table and waits on the
 * one its foreign key names, which the TRUNCATE took first. So all of it is settled first.
 */
export async function truncateAll(): Promise<void> {
  await backgroundSettled();
  await drainOutbox();
  await db.execute(sql.raw(KEEP_PLATFORM_TEACHING));
  const tables = await truncatedTables();
  if (tables.length > 0) {
    await db.execute(
      sql.raw(`TRUNCATE ${tables.map((t) => t.name).join(', ')} RESTART IDENTITY CASCADE`),
    );
  }
  await db.execute(
    sql.raw('INSERT INTO teaching_snapshots SELECT * FROM seeded.platform_teaching'),
  );
  const [jobs] = await rows<{ present: boolean }>(
    sql`SELECT to_regclass(${`${BOSS_SCHEMA}.job`}) IS NOT NULL AS present`,
  );
  if (jobs?.present)
    await db.execute(sql.raw(`DELETE FROM ${BOSS_SCHEMA}.job WHERE name LIKE 'outbox.%'`));
}

/** The guides are rows the migrations seed, and TRUNCATE cascades onto them, so they are put back. */
const KEEP_PLATFORM_TEACHING = `
  CREATE SCHEMA IF NOT EXISTS seeded;
  CREATE TABLE IF NOT EXISTS seeded.platform_teaching AS SELECT * FROM teaching_snapshots
    WHERE org_id IS NULL AND project_id IS NULL AND state = 'active'`;

/** The tables `truncateAll` empties, in the order it names them, which is the order TRUNCATE locks them. */
export async function truncatedTables(): Promise<{ name: string }[]> {
  return rows<{ name: string }>(sql`
    SELECT format('%I.%I', schemaname, tablename) AS name FROM pg_tables
     WHERE schemaname = 'public' AND tablename NOT IN ${SEEDED_BY_MIGRATIONS}
     ORDER BY tablename
  `);
}

/** How long a running delivery may keep `truncateAll` waiting before it fails, naming the delivery. */
const DRAIN_MS = 30_000;

/** No outbox delivery starts, and none is still running, when this returns. */
async function drainOutbox(): Promise<void> {
  const [jobs] = await rows<{ present: boolean }>(
    sql`SELECT to_regclass(${`${BOSS_SCHEMA}.job`}) IS NOT NULL AS present`,
  );
  if (!jobs?.present) return;
  const until = Date.now() + DRAIN_MS;
  for (;;) {
    // inside the loop: a delivery that is running may emit, and wake, deliveries of its own
    await db.execute(
      sql.raw(`DELETE FROM ${BOSS_SCHEMA}.job WHERE name LIKE 'outbox.%' AND state <> 'active'`),
    );
    const running = await rows<{ name: string; id: string }>(
      sql.raw(
        `SELECT name, id::text FROM ${BOSS_SCHEMA}.job WHERE name LIKE 'outbox.%' AND state = 'active'`,
      ),
    );
    if (running.length === 0) return;
    if (Date.now() > until) {
      throw new Error(
        `truncateAll: ${running.length} outbox delivery(ies) still running after ${DRAIN_MS}ms, so the tables were not emptied under them: ${running.map((r) => `${r.name} ${r.id}`).join(', ')}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

export interface TestUser {
  id: string;
  email: string;
}

export async function createTestUser(
  opts: { kind?: 'human' | 'agent'; email?: string; verified?: boolean } = {},
): Promise<TestUser> {
  const user = { id: randomUUID(), email: opts.email ?? `user-${randomUUID()}@test.forge.local` };
  const verifiedAt = opts.verified || opts.kind === 'agent' ? new Date().toISOString() : null;
  await db.execute(sql`
    INSERT INTO users (id, email, password_hash, email_verified_at, kind)
    VALUES (${user.id}, ${user.email}, '!test-not-a-real-hash', ${verifiedAt}, ${opts.kind ?? 'human'})
  `);
  return user;
}

export async function seedOrg(ownerId: string): Promise<string> {
  const id = randomUUID();
  await db.execute(sql`
    INSERT INTO organizations (id, slug, name, is_personal, created_by)
    VALUES (${id}, ${`org-${id.slice(0, 8)}`}, ${`Org ${id.slice(0, 8)}`}, false, ${ownerId})
  `);
  await db.execute(sql`
    INSERT INTO organization_members (org_id, user_id, role) VALUES (${id}, ${ownerId}, 'owner')
  `);
  return id;
}

export interface TestProject {
  id: string;
  slug: string;
  orgId: string;
}

/** A project in a fresh org its creator owns, at `DEFAULT_POLICY` revision 1 unless `policy` says. */
/** Hex spelled in the letters g to v, none of them a hex digit. */
const lettersOf = (hex: string) =>
  hex.replace(/[0-9a-f]/g, (c) => 'ghijklmnopqrstuv'.charAt(Number.parseInt(c, 16)));

export async function createTestProject(
  createdBy: string,
  opts: {
    /** A project whose id a setting of the instance names, fixed before the process starts. */
    id?: string;
    orgId?: string;
    agentConfig?: Record<string, unknown>;
    policy?: Record<string, unknown> | null;
    /**
     * The name its people know it by. The default spells the id's first eight hex digits in the
     * letters g to v, so it is unique per project and holds no hex run a room's screen reads as a
     * commit sha (`messaging/internal-codes.ts`).
     */
    name?: string;
  } = {},
): Promise<TestProject> {
  const id = opts.id ?? randomUUID();
  const orgId = opts.orgId ?? (await seedOrg(createdBy));
  const slug = `test-${id.slice(0, 8)}`;
  await db.execute(sql`
    INSERT INTO projects (id, slug, name, org_id, created_by, agent_config)
    VALUES (${id}, ${slug}, ${opts.name ?? `Project ${lettersOf(id.slice(0, 8))}`}, ${orgId}, ${createdBy},
            ${JSON.stringify(opts.agentConfig ?? {})}::jsonb)
  `);
  const policy = opts.policy === undefined ? DEFAULT_POLICY : opts.policy;
  if (policy !== null) {
    await db.execute(sql`
      INSERT INTO project_policies (project_id, revision, document, updated_by)
      VALUES (${id}, 1, ${JSON.stringify(policy)}::jsonb, ${createdBy})
    `);
  }
  return { id, slug, orgId };
}

export async function addProjectMember(
  projectId: string,
  userId: string,
  role: 'owner' | 'admin' | 'member' | 'viewer' = 'member',
): Promise<void> {
  await db.execute(sql`
    INSERT INTO project_members (user_id, project_id, role) VALUES (${userId}, ${projectId}, ${role})
  `);
}

export async function createTestDevice(
  ownerId: string,
  opts: {
    status?: 'online' | 'offline';
    agentVersion?: string;
    name?: string;
    /** The subagents its runner declared it runs at once (ISS-1245); null leaves it undeclared. */
    maxSubagents?: number | null;
  } = {},
): Promise<string> {
  const id = randomUUID();
  // a box sized for the runs a test opens side by side, as a runner since ISS-1245 declares one
  const maxSubagents = opts.maxSubagents === undefined ? 16 : opts.maxSubagents;
  await db.execute(sql`
    INSERT INTO devices (id, owner_id, name, platform, status, agent_version)
    VALUES (${id}, ${ownerId}, ${opts.name ?? `device-${id.slice(0, 8)}`}, 'linux', ${opts.status ?? 'online'},
            ${opts.agentVersion ?? CLAIM_MIN_RUNNER})
  `);
  // its own write, so an undeclared box is the row a database from before ISS-1245 holds
  if (maxSubagents !== null) {
    await db.execute(sql`UPDATE devices SET max_subagents = ${maxSubagents} WHERE id = ${id}`);
  }
  return id;
}

/** Binds `deviceId` to the project as a runner, which a box must be before it opens a run there. */
export async function bindTestRunner(
  projectId: string,
  deviceId: string,
  opts: { status?: 'online' | 'offline' | 'draining' | 'disabled' } = {},
): Promise<string> {
  const id = randomUUID();
  await db.execute(sql`
    INSERT INTO runners (id, project_id, device_id, name, type, status, repo_path, provision_status)
    VALUES (${id}, ${projectId}, ${deviceId}, ${`runner-${id.slice(0, 8)}`}, 'claude-code',
            ${opts.status ?? 'online'}, '/srv/checkout', 'ready')
  `);
  return id;
}

/** A module label of the project, which an issue's design names among the modules it touches. */
export async function createTestModule(projectId: string, name: string): Promise<void> {
  await db.execute(sql`
    INSERT INTO labels (project_id, name, color, kind, slug)
    VALUES (${projectId}, ${name}, '#888888', 'module', ${name})
  `);
}

/**
 * Seeds a status under the kernel's transaction flag (`db/kernel-marker.ts`): for a case whose
 * subject is what a reader does with a row at that status, not how the row got there.
 */
export async function seedIssueStatus(issueId: string, status: string): Promise<void> {
  // a blank id is a test that never captured its issue: say so, not Postgres's uuid syntax error
  if (!issueId) throw new Error(`seedIssueStatus: no issue id given to move to ${status}`);
  const { withKernelMarker } = await import('../../src/db/kernel-marker.js');
  await withKernelMarker(db, (tx) =>
    tx.execute(sql`UPDATE issues SET status = ${status} WHERE id = ${issueId}`),
  );
}

/** A person's preferences row, every column at its default. */
export async function createTestPreferences(userId: string): Promise<void> {
  await db.execute(sql`INSERT INTO user_preferences (user_id) VALUES (${userId})`);
}

export interface TestIssueInput {
  status: string;
  createdAt: Date;
  mergedAt?: Date | null;
  waitingKind?: string;
  priority?: string;
  requirementId?: string | null;
}

/** Issue `ISS-<seq>` in the project, inserted at `status` as it stands, not moved there. */
export async function createTestIssue(
  projectId: string,
  createdBy: string,
  seq: number,
  over: TestIssueInput,
): Promise<{ id: string; key: string }> {
  const id = randomUUID();
  await db.execute(sql`
    INSERT INTO issues (id, project_id, iss_seq, title, status, created_by_id, created_at, merged_at, waiting_kind, priority, requirement_id)
    VALUES (${id}, ${projectId}, ${seq}, ${`issue ${seq}`}, ${over.status}, ${createdBy},
            ${over.createdAt.toISOString()}, ${over.mergedAt?.toISOString() ?? null},
            ${over.waitingKind ?? null}, ${over.priority ?? 'medium'}, ${over.requirementId ?? null})
  `);
  return { id, key: `ISS-${seq}` };
}

/** The `issue.statusChanged` activity row a person's move from `from` to `to` leaves at `at`. */
export async function recordStatusMove(
  issueId: string,
  actorId: string,
  from: string,
  to: string,
  at: Date,
): Promise<void> {
  await db.execute(sql`
    INSERT INTO activity_log (issue_id, actor_type, actor_id, actor_agency, action, payload, created_at)
    VALUES (${issueId}, 'user', ${actorId}, 'human', 'issue.statusChanged',
            ${JSON.stringify({ from, to })}::jsonb, ${at.toISOString()})
  `);
}

/** A run a box declared: its run session started at `start`, its run finished at `end` (null: still open). */
export async function createTestRunSession(
  projectId: string,
  deviceId: string,
  start: Date,
  end: Date | null,
): Promise<string> {
  const runId = randomUUID();
  await db.execute(sql`
    INSERT INTO pipeline_runs (id, project_id, kind, status, created_at, started_at, finished_at, metadata)
    VALUES (${runId}, ${projectId}, 'system', ${end ? 'completed' : 'running'}, ${start.toISOString()},
            ${start.toISOString()}, ${end?.toISOString() ?? null}, '{}'::jsonb)
  `);
  await db.execute(sql`
    INSERT INTO agent_sessions (project_id, device_id, pipeline_run_id, kind, status, started_at, created_at)
    VALUES (${projectId}, ${deviceId}, ${runId}, 'run_session', ${end ? 'completed' : 'running'},
            ${start.toISOString()}, ${start.toISOString()})
  `);
  return runId;
}

/** A completed release run that shipped `issueIds` at `at` as `version`. */
export async function createTestRelease(
  projectId: string,
  version: string,
  issueIds: readonly string[],
  at: Date,
): Promise<void> {
  await db.execute(sql`
    INSERT INTO pipeline_runs (id, project_id, kind, status, started_at, finished_at, release_version, release_released_at, metadata)
    VALUES (${randomUUID()}, ${projectId}, 'system', 'completed', ${at.toISOString()}, ${at.toISOString()},
            ${version}, ${at.toISOString()}, ${JSON.stringify({ issueIds })}::jsonb)
  `);
}

/** Requirement `REQ-<seq>`, at draft. */
export async function createTestRequirement(
  projectId: string,
  seq: number,
  title: string,
): Promise<{ id: string; key: string }> {
  const id = randomUUID();
  await db.execute(sql`
    INSERT INTO requirements (id, project_id, req_seq, title, status)
    VALUES (${id}, ${projectId}, ${seq}, ${title}, 'draft')
  `);
  return { id, key: `REQ-${seq}` };
}

/** Feedback `FB-<seq>` a person reported, untriaged, or triaged onto `carriers` as an issue route. */
export async function createTestFeedback(
  projectId: string,
  reportedBy: string,
  seq: number,
  carriers: readonly string[] = [],
): Promise<string> {
  await db.transaction(async (tx) => {
    const [made] = (await tx.execute(sql`
      INSERT INTO feedback (project_id, fb_seq, kind, title, where_seen, status, route, reported_by, reporter_agency)
      VALUES (${projectId}, ${seq}, 'bug', ${`feedback ${seq}`}, 'The board',
              ${carriers.length ? 'triaged' : 'new'}, ${carriers.length ? 'issue' : null}, ${reportedBy}, 'human')
      RETURNING id
    `)) as unknown as { id: string }[];
    for (const issueId of carriers) {
      await tx.execute(sql`
        INSERT INTO feedback_route_issues (feedback_id, issue_id) VALUES (${made?.id}, ${issueId})
      `);
    }
  });
  return `FB-${seq}`;
}

/**
 * Records every live criterion of `issueId` that has no design class as `code_property`, the
 * review's against the diff, so a close needs no verdict on a running build (ISS-1549: a criterion
 * with no class is read as live). For a test whose subject is the close, not the live judging.
 */
export async function classAsCodeProperty(
  projectId: string,
  recordedBy: string,
  issueId: string,
): Promise<void> {
  await db.execute(sql`
    INSERT INTO issue_designs (issue_id, project_id, revision, modules, contracts, recorded_by)
    VALUES (${issueId}, ${projectId}, 1, '{}', '{}', ${recordedBy})
    ON CONFLICT (issue_id) DO NOTHING`);
  await db.execute(sql`
    INSERT INTO issue_design_criteria (criterion_id, issue_id, criterion_class, proof)
    SELECT id, issue_id, 'code_property', 'read in the diff' FROM issue_criteria
     WHERE issue_id = ${issueId} AND retired_at IS NULL
    ON CONFLICT (criterion_id) DO NOTHING`);
}

/**
 * Completes what issue `issueId`'s own record answers to the issue-ready checklist (Issue lifecycle
 * r12 ready-check): a new requirement `REQ-<reqSeq>` agreed at revision 1 with BC-1, the issue
 * planned against it, and one criterion of the issue traced to BC-1.
 */
export async function completeIssueReadyRecord(
  projectId: string,
  createdBy: string,
  issueId: string,
  reqSeq: number,
): Promise<{ requirementId: string }> {
  const { withKernelMarker } = await import('../../src/db/kernel-marker.js');
  const requirementId = randomUUID();
  await withKernelMarker(db, async (tx) => {
    await tx.execute(sql`
      INSERT INTO requirements (id, project_id, req_seq, title, status)
      VALUES (${requirementId}, ${projectId}, ${reqSeq}, ${`req ${reqSeq}`}, 'draft')
    `);
    await tx.execute(sql`
      INSERT INTO requirement_revisions
        (requirement_id, revision, state, spec, reason, author_id, author_agency, decided_by, decided_at)
      VALUES (${requirementId}, 1, 'current', '{}'::jsonb, 'first cut', ${createdBy}, 'human', ${createdBy}, now())
    `);
    await tx.execute(
      sql`UPDATE requirements SET current_revision = 1, status = 'agreed' WHERE id = ${requirementId}`,
    );
  });
  const [bc] = await rows<{ id: string }>(sql`
    INSERT INTO requirement_criteria (requirement_id, code, body, since_revision)
    VALUES (${requirementId}, 'BC-1', 'it holds', 1) RETURNING id
  `);
  await db.execute(sql`
    UPDATE issues SET requirement_id = ${requirementId}, planned_revision = 1 WHERE id = ${issueId}
  `);
  await db.execute(sql`
    INSERT INTO issue_criteria (issue_id, n, statement, position, requirement_criterion_id)
    VALUES (${issueId}, 1, 'it holds here', 0, ${bc?.id ?? null})
  `);
  return { requirementId };
}

/** Issue `ISS-<seq>` at draft, its issue-ready record completed against `REQ-<reqSeq>`. */
export async function createReadyDraftIssue(
  projectId: string,
  createdBy: string,
  seq: number,
  reqSeq = seq,
): Promise<{ id: string; requirementId: string }> {
  const id = randomUUID();
  await db.execute(sql`
    INSERT INTO issues (id, project_id, iss_seq, title, status, created_by_id)
    VALUES (${id}, ${projectId}, ${seq}, ${`issue ${seq}`}, 'draft', ${createdBy})
  `);
  return { id, ...(await completeIssueReadyRecord(projectId, createdBy, id, reqSeq)) };
}

/**
 * Makes requirement `REQ-<seq>` answer what its own record owes the ready checklist (Requirement
 * lifecycle r15 ready_check), for a suite that agrees it only as setup: every revision whose goal
 * does not say its value gets a goal stating its problem, value and measure on labelled lines and a
 * persona where it names none, and where it links no workflow design, one approved design
 * (`fixtures/workflows/post-discharge.design.json`, flow `ready-<seq>`) is linked; every criterion
 * tracing no step of a linked design is then traced to one. Call it after the
 * revisions it should cover are written and before they are proposed: a revision past draft is
 * frozen (`requirement_revision_guard`). A suite about the checklist itself never calls it.
 */
export async function makeAgreeReady(
  projectId: string,
  seq: number,
  userId: string,
): Promise<void> {
  const { readFileSync } = await import('node:fs');
  const { withKernelMarker } = await import('../../src/db/kernel-marker.js');
  const [req] = await rows<{ id: string; title: string }>(sql`
    SELECT id, title FROM requirements WHERE project_id = ${projectId} AND req_seq = ${seq}
  `);
  if (!req) throw new Error(`makeAgreeReady: project ${projectId} has no REQ-${seq}`);
  await db.execute(sql`
    UPDATE requirement_revisions
       SET spec = spec || jsonb_build_object(
             'goal', 'Problem: ' || coalesce(nullif(spec->>'goal', ''), ${req.title})
                     || E'\nValue: its reader is served.\nMeasured by: its reader confirms it.',
             'personas', CASE WHEN jsonb_typeof(spec->'personas') = 'array'
                                AND jsonb_array_length(spec->'personas') > 0
                              THEN spec->'personas' ELSE '["Project member"]'::jsonb END)
     WHERE requirement_id = ${req.id} AND state = 'draft' AND coalesce(spec->>'goal', '') NOT LIKE '%Value:%'
  `);
  const [linked] = await rows<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM requirement_workflows WHERE requirement_id = ${req.id}
  `);
  if ((linked?.n ?? 0) > 0) return traceEveryCriterion(projectId, req.id, userId);
  const doc = JSON.parse(
    readFileSync(
      new URL('../fixtures/workflows/post-discharge.design.json', import.meta.url),
      'utf8',
    ),
  );
  doc.project = projectId;
  doc.flow = `ready-${seq}`;
  await withKernelMarker(db, async (tx) => {
    const [wf] = (await tx.execute(sql`
      INSERT INTO project_workflows
        (project_id, flow, kind, revision, document, design_status, approved_revision, written_by_user)
      VALUES (${projectId}, ${doc.flow}, 'flow', 1, ${JSON.stringify(doc)}::jsonb, 'approved', 1, ${userId})
      RETURNING id
    `)) as unknown as { id: string }[];
    await tx.execute(sql`
      INSERT INTO project_workflow_designs
        (workflow_id, revision, document, proposed_by_user, decision, decided_by_user, decided_kind, decided_at)
      VALUES (${wf?.id}, 1, ${JSON.stringify(doc)}::jsonb, ${userId}, 'approve', ${userId}, 'person', now())
    `);
    await tx.execute(sql`
      INSERT INTO requirement_workflows (requirement_id, workflow_id, linked_by)
      VALUES (${req.id}, ${wf?.id}, ${userId})
    `);
  });
  await traceEveryCriterion(projectId, req.id, userId);
}

/**
 * Traces every live criterion of the requirement that traces no step of a linked design onto the
 * first step of the first one it links (by flow), so the ready checklist's `traced` question answers
 * (ISS-691). A suite about the trace itself never calls `makeAgreeReady`.
 */
async function traceEveryCriterion(
  projectId: string,
  requirementId: string,
  userId: string,
): Promise<void> {
  await db.execute(sql`
    INSERT INTO requirement_criterion_steps (project_id, requirement_id, code, workflow_id, step_id, created_by)
    SELECT ${projectId}, c.requirement_id, c.code, w.id, w.document->'steps'->0->>'id', ${userId}
      FROM requirement_criteria c
      JOIN LATERAL (
        SELECT pw.id, pw.document FROM requirement_workflows rw
          JOIN project_workflows pw ON pw.id = rw.workflow_id
         WHERE rw.requirement_id = c.requirement_id
         ORDER BY pw.flow LIMIT 1
      ) w ON w.document->'steps'->0->>'id' IS NOT NULL
     WHERE c.requirement_id = ${requirementId}
       AND c.retired_revision IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM requirement_criterion_steps s
           JOIN requirement_workflows rw ON rw.workflow_id = s.workflow_id AND rw.requirement_id = s.requirement_id
          WHERE s.requirement_id = c.requirement_id AND s.code = c.code
       )
  `);
}
