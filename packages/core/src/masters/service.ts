import { MASTER_SESSION_KIND } from '@forge/contracts/agent-sessions';
import type {
  MasterOpenPass,
  MasterOutdated,
  MasterPane,
  MasterPaneFacts,
  MasterPassFacts,
  MasterPassSettleResponse,
  MasterPassTrigger,
  MasterRefusal,
  MasterSessionResponse,
  MasterVerb,
} from '@forge/contracts/master-standing';
import type {
  MasterFacts,
  MasterPassModel,
  MasterVerdictAnswer,
} from '@forge/contracts/master-verdict';
import { ORG_ACTIVITY_LANE_MINUTES } from '@forge/contracts/org-activity';
import { sayEn } from '@forge/contracts/said';
import type { SessionStop } from '@forge/contracts/session-stops';
import { scrubSecretsDeep } from '@forge/observability';
import { and, eq, notInArray, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { mergeSessionMetadata, pushProjectNow } from '../agent-sessions/index.js';
import { db, type Tx } from '../db/client.js';
import { withReadMemo } from '../db/read-memo.js';
import {
  agentSessions,
  devices,
  projects,
  runners,
  terminalAgentSessionStatuses,
} from '../db/schema.js';
import {
  assertDeviceBoundToProject,
  ensureMasterSession,
  refreshBoxSlotsLater,
  setMaxJobPanes,
  setMaxSubagents,
  standingFailureSession,
} from '../devices/index.js';
import { lockXact } from '../lib/advisory-lock.js';
import { isExclusive } from '../runners/index.js';
import { noteMasterHealth } from './health.js';
import { limitNudge } from './limit-nudge.js';
import { PENDING_DIGEST, readMasterWorkForVerdict } from './owed-cache.js';
import { judgedWorkOf } from './owed-compose.js';
import { passEnd } from './pass-end.js';
import { passesQuiet, stampPassRead, withInterval } from './pass-read.js';
import { openPassOf, PASS_COLUMNS, readClosedPass, readOpenPass, storedOutdated } from './read.js';
import {
  passAlreadyOpenRefusal,
  passNotOpenRefusal,
  projectArchivedRefusal,
  sessionEndedRefusal,
  slotsUndeclaredRefusal,
} from './rules.js';
import {
  alertStops,
  DEFAULT_ALERT_AFTER_MS,
  recordStanding,
  type SessionRef,
} from './session-stops.js';
import { recordStandDown } from './stand-down.js';
import { paneFromFacts, storedPane } from './state.js';
import { recordPassCost } from './token-meter.js';
import { judged, limitHeld, masterVerdict, type OutdatedHold, outdatedHold } from './verdict.js';
import { rememberWorkLines } from './work-lines-seen.js';

type Refused = { ok: false; refusals: MasterRefusal[] };

type MasterSessionOutcome = { ok: true; session: MasterSessionResponse } | Refused;
type OpenPassOutcome = { ok: true; pass: MasterOpenPass } | Refused;
type SettlePassOutcome = { ok: true; settled: MasterPassSettleResponse } | Refused;

const rowsOf = <T>(r: unknown) => [...(r as Iterable<T>)];

export async function declareMasterSession(args: {
  deviceId: string;
  projectId: string;
  name: string;
  maxJobPanes: number | undefined;
  /** Undefined from a runner before ISS-1245, which leaves what the box last declared standing. */
  maxSubagents?: number | undefined;
}): Promise<MasterSessionOutcome> {
  const [device] = await db
    .select({
      agentVersion: devices.agentVersion,
      maxJobPanes: devices.maxJobPanes,
      maxSubagents: devices.maxSubagents,
    })
    .from(devices)
    .where(eq(devices.id, args.deviceId))
    .limit(1);
  if (!device) throw new Error(`declareMasterSession: device ${args.deviceId} has no row`);
  await assertDeviceBoundToProject(args.deviceId, args.projectId);
  const refusal = slotsUndeclaredRefusal({
    maxJobPanes: args.maxJobPanes,
    agentVersion: device.agentVersion,
  });
  if (refusal) return { ok: false, refusals: [refusal] };
  if (args.maxJobPanes !== undefined && args.maxJobPanes !== device.maxJobPanes) {
    await setMaxJobPanes(args.deviceId, args.maxJobPanes);
  }
  if (args.maxSubagents !== undefined && args.maxSubagents !== device.maxSubagents) {
    await setMaxSubagents(args.deviceId, args.maxSubagents);
    refreshBoxSlotsLater(args.deviceId);
  }
  const session = await ensureMasterSession(args);
  if (session.created) await pushProjectNow(db, args.projectId, 'master');
  return {
    ok: true,
    session: { ...session, maxJobPanes: args.maxJobPanes ?? device.maxJobPanes },
  };
}

async function lockMasterPasses(tx: Tx, sessionId: string): Promise<void> {
  await lockXact(tx, 'masterPass', sessionId);
}

async function ownedMaster(
  tx: Tx,
  deviceId: string,
  sessionId: string,
): Promise<{ id: string; projectId: string; status: string }> {
  const [row] = await tx
    .select({
      id: agentSessions.id,
      projectId: agentSessions.projectId,
      deviceId: agentSessions.deviceId,
      kind: agentSessions.kind,
      status: agentSessions.status,
    })
    .from(agentSessions)
    .where(eq(agentSessions.id, sessionId))
    .limit(1);
  if (!row || row.kind !== MASTER_SESSION_KIND || row.deviceId !== deviceId) {
    throw new HTTPException(404, {
      message: `master session ${sessionId} not found on this device: name the sessionId POST /api/devices/me/master-session answered`,
      cause: { code: 'NOT_FOUND' },
    });
  }
  return row;
}

export async function openMasterPass(args: {
  deviceId: string;
  sessionId: string;
  verb: MasterVerb;
  issueKey: string | null;
  trigger: MasterPassTrigger;
  model: MasterPassModel | null;
}): Promise<OpenPassOutcome> {
  return db.transaction(async (tx) => {
    await lockMasterPasses(tx, args.sessionId);
    const master = await ownedMaster(tx, args.deviceId, args.sessionId);
    const ended = sessionEndedRefusal(
      master.status,
      (terminalAgentSessionStatuses as readonly string[]).includes(master.status),
    );
    if (ended) return { ok: false, refusals: [ended] };
    const [project] = await tx
      .select({ archivedAt: projects.archivedAt })
      .from(projects)
      .where(eq(projects.id, master.projectId))
      .limit(1);
    const archived = projectArchivedRefusal(project?.archivedAt ?? null);
    if (archived) return { ok: false, refusals: [archived] };
    const open = passAlreadyOpenRefusal(await readOpenPass(tx, master.id));
    if (open) return { ok: false, refusals: [open] };
    const [row] = rowsOf<Parameters<typeof openPassOf>[0]>(
      await tx.execute(sql`
        INSERT INTO master_passes (project_id, master_session_id, verb, issue_key, trigger, model)
        VALUES (${master.projectId}, ${master.id}, ${args.verb}, ${args.issueKey}, ${args.trigger}, ${args.model})
        RETURNING ${PASS_COLUMNS}`),
    );
    if (!row) throw new Error('openMasterPass: the insert returned no row');
    await pushProjectNow(tx, master.projectId, 'master');
    return { ok: true, pass: openPassOf(row) };
  });
}

/**
 * Judge one open pass from the box's facts and close it where it ended (`pass-end.ts:passEnd`). A
 * pass core no longer holds open is refused by name, which the box reads as its record to drop.
 */
export async function settleMasterPass(args: {
  deviceId: string;
  sessionId: string;
  passId: string;
  facts: MasterPassFacts;
}): Promise<SettlePassOutcome> {
  return db.transaction(async (tx) => {
    await lockMasterPasses(tx, args.sessionId);
    const master = await ownedMaster(tx, args.deviceId, args.sessionId);
    const open = await readOpenPass(tx, master.id);
    if (!open || open.id !== args.passId) {
      const named = await readClosedPass(tx, { sessionId: master.id, passId: args.passId });
      return { ok: false, refusals: [passNotOpenRefusal({ passId: args.passId, named, open })] };
    }
    const hooks = args.facts.hooks;
    // a settle carries the pane's hooks too: a box that sends no beat facts is read as of its last pass
    if (hooks)
      await keepPane(tx, master, { ...hooks, writtenAgoMs: args.facts.writtenAgoMs }, 'pass');
    const end = passEnd(args.facts);
    if (!end) {
      return {
        ok: true,
        settled: { pass: open, because: 'its turn has not ended and its master is not quiet' },
      };
    }
    const { dispatched } = args.facts;
    const [row] = rowsOf<{ id: string }>(
      await tx.execute(sql`
        UPDATE master_passes
           SET ended_at = GREATEST(now(), started_at),
               dispatched = ${sql`ARRAY[${sql.join(
                 dispatched.map((d) => sql`${d}`),
                 sql`, `,
               )}]::text[]`},
               skipped = '[]'::jsonb,
               parked = ARRAY[]::text[],
               refusal = ${end.refused ? JSON.stringify(scrubSecretsDeep(end.refused)) : null}::jsonb,
               close_reason = ${end.reason}
         WHERE id = ${args.passId} AND master_session_id = ${master.id} AND ended_at IS NULL
        RETURNING id`),
    );
    // read back through the pass read, so a settle answers the recovery mark the board reads
    const closed = row && (await readClosedPass(tx, { sessionId: master.id, passId: row.id }));
    if (!closed)
      throw new Error(`settleMasterPass: pass ${args.passId} was read open and closed nothing`);
    await recordPassCost(tx, args.passId, args.facts.record.tokens);
    await pushProjectNow(tx, master.projectId, 'master');
    return { ok: true, settled: { pass: closed, because: end.because } };
  });
}

/**
 * Keep what the pane's hooks said on its master session, and tell the project's pages where `doing`
 * moved: the beat comes every half minute, and a page re-reads only when there is something to see.
 * A report older than the one held (a settle racing a beat) changes nothing. Answers whether doing moved.
 */
async function keepPane(
  tx: Tx,
  master: { id: string; projectId: string },
  facts: MasterPaneFacts,
  source: MasterPane['source'],
  now: Date = new Date(),
): Promise<boolean> {
  const [row] = await tx
    .select({ metadata: agentSessions.metadata })
    .from(agentSessions)
    .where(eq(agentSessions.id, master.id))
    .for('update')
    .limit(1);
  const held = storedPane((row?.metadata as Record<string, unknown> | null)?.pane);
  // a box that beats is read live: its settles carry the same live hooks, so they keep the beat's word
  const pane = paneFromFacts(facts, held?.source === 'beat' ? 'beat' : source, now);
  if (held && new Date(held.lastEventAt) > new Date(pane.lastEventAt)) return false;
  await mergeSessionMetadata(master.id, { pane }, tx);
  const changed = held?.doing !== pane.doing;
  if (changed) await pushProjectNow(tx, master.projectId, 'master');
  return changed;
}

/** What the pane's hooks say now, on the master's beat, whether or not a pass is open (ISS-951). */
export async function recordMasterPane(args: {
  deviceId: string;
  sessionId: string;
  pane: MasterPaneFacts;
}): Promise<{ changed: boolean }> {
  return db.transaction(async (tx) => {
    const master = await ownedMaster(tx, args.deviceId, args.sessionId);
    return { changed: await keepPane(tx, master, args.pane, 'beat') };
  });
}

/**
 * Record the dialog the runner read on its master's pane, or clear it with `null`. A fact the box saw,
 * kept on the master session so `masters/standing` reads waiting_person while it stands.
 */
/** How many dialog spans a master session keeps, newest last: a lane's two hours, and a bound. */
const DIALOG_SPANS_KEPT = 50;

/**
 * The dialogs a master's pane stopped on, as spans its timeline lane draws (ISS-951 round 3, MK-10 C):
 * a dialog seen opens a span unless one is open, its clearing closes it. Spans ended before the lane's
 * reach are dropped, and at most {@link DIALOG_SPANS_KEPT} are kept.
 */
export function dialogSpans(held: unknown, open: boolean, now: Date): MasterDialogSpan[] {
  const parsed = z.array(dialogSpanSchema).safeParse(held);
  const spans = parsed.success ? parsed.data : [];
  const last = spans.at(-1);
  const at = now.toISOString();
  if (open && !(last && last.to === null)) spans.push({ from: at, to: null });
  if (!open && last && last.to === null) last.to = at;
  const reach = now.getTime() - ORG_ACTIVITY_LANE_MINUTES * 60_000;
  return spans.filter((s) => s.to === null || Date.parse(s.to) >= reach).slice(-DIALOG_SPANS_KEPT);
}

const dialogSpanSchema = z.object({ from: z.string(), to: z.string().nullable() });
export type MasterDialogSpan = z.infer<typeof dialogSpanSchema>;

export async function recordMasterDialog(args: {
  deviceId: string;
  sessionId: string;
  dialog: { text: string; source: 'pane' | 'hooks' } | null;
  stop?: SessionStop | null | undefined;
  now?: Date;
}): Promise<void> {
  const now = args.now ?? new Date();
  const ref = { deviceId: args.deviceId, name: `master:${args.sessionId}` };
  await db.transaction(async (tx) => {
    await ownedMaster(tx, args.deviceId, args.sessionId);
    const paneDialog = args.dialog
      ? { ...scrubSecretsDeep(args.dialog), seenAt: now.toISOString() }
      : null;
    const [held] = await tx
      .select({ spans: sql<unknown>`${agentSessions.metadata} -> 'paneDialogs'` })
      .from(agentSessions)
      .where(eq(agentSessions.id, args.sessionId))
      .for('update');
    const paneDialogs = dialogSpans(held?.spans, args.dialog !== null, now);
    await mergeSessionMetadata(args.sessionId, { paneDialog, paneDialogs }, tx);
    if (args.stop !== undefined) await recordStanding(tx, ref, args.stop, now);
  });
  if (args.stop !== undefined) await alertMasterStop(ref, args.sessionId, now);
}

async function alertMasterStop(ref: SessionRef, sessionId: string, now: Date) {
  const [master] = await db
    .select({ projectId: agentSessions.projectId, slug: projects.slug })
    .from(agentSessions)
    .innerJoin(projects, eq(projects.id, agentSessions.projectId))
    .where(eq(agentSessions.id, sessionId))
    .limit(1);
  const to = master && {
    projectId: master.projectId,
    alertAfterMs: DEFAULT_ALERT_AFTER_MS,
    isMaster: true,
    label: `The master of ${master.slug}`,
    attach: 'claude agents',
  };
  await alertStops(ref, to ?? null, now);
}

/**
 * Core's verdict on one project's resident master on the box sweeping `runnerId`: the box's facts,
 * the work core reads the project owes its master, its runner row's status, whether its live
 * master has a pass open, and whether the project is archived (ADR 0009, What core takes over:
 * Placement and Retirement).
 */
export async function judgeMaster(args: {
  deviceId: string;
  projectId: string;
  runnerId: string;
  facts: MasterFacts;
}): Promise<MasterVerdictAnswer> {
  await assertDeviceBoundToProject(args.deviceId, args.projectId);
  const [runner] = await db
    .select({
      status: runners.status,
      capabilities: runners.capabilities,
      archivedAt: projects.archivedAt,
    })
    .from(runners)
    .innerJoin(projects, eq(projects.id, runners.projectId))
    .where(
      and(
        eq(runners.id, args.runnerId),
        eq(runners.deviceId, args.deviceId),
        eq(runners.projectId, args.projectId),
      ),
    )
    .limit(1);
  if (!runner) {
    throw new HTTPException(404, {
      message: `runner ${args.runnerId} is not this device's runner for project ${args.projectId}: name the runner row GET /api/devices/me/runners answered for it`,
      cause: { code: 'NOT_FOUND' },
    });
  }
  const [master] = await db
    .select({
      id: agentSessions.id,
      outdated: sql<unknown>`${agentSessions.metadata} -> 'outdated'`,
    })
    .from(agentSessions)
    .where(
      and(
        eq(agentSessions.deviceId, args.deviceId),
        eq(agentSessions.projectId, args.projectId),
        eq(agentSessions.kind, MASTER_SESSION_KIND),
        notInArray(agentSessions.status, [...terminalAgentSessionStatuses]),
      ),
    )
    .limit(1);
  const lostBefore =
    master && args.facts.mcpLost
      ? await standingFailureSession({
          projectId: args.projectId,
          deviceId: args.deviceId,
          kind: 'mcp_disconnected',
        })
      : null;
  // a loss standing from an earlier session means that pane was already ended for it (ISS-1689)
  const mcpRestarted =
    !!lostBefore?.stands && !!lostBefore.sessionId && lostBefore.sessionId !== master?.id;
  const passOpen = master ? (await readOpenPass(db, master.id)) !== null : false;
  // one reading of the project for the whole verdict: the releases the acts and the live checks are
  // read from, and every other fact two owed reads share, are each one statement under the memo
  const read = await withReadMemo(() =>
    readMasterWorkForVerdict(
      args.deviceId,
      args.projectId,
      args.facts.nudge.last?.digest ?? null,
      args.facts.nudge.since === 'no_turn' || limitHeld(args.facts.limit),
    ),
  );
  const { work, lines } = read;
  const composed = work.digest !== PENDING_DIGEST;
  if (master && passOpen && composed) await stampPassRead(master.id, work.digest);
  const passes = composed
    ? await passesQuiet(args.projectId, { lines, quiet: read.quietLines ?? new Set() })
    : undefined;

  // only a verdict records what it composed, and how long ago the digest was first composed is its retry age (ISS-1632)
  const heldSeconds =
    work.digest === PENDING_DIGEST
      ? 0
      : await rememberWorkLines(args.projectId, work.digest, lines);
  // a nudge queued behind a capped pane is read when the cap lifts: it names where to read what is owed, not the work as of now (ISS-1688)
  const toType = limitHeld(args.facts.limit)
    ? { ...work, nudge: limitNudge(args.projectId) }
    : withInterval(work, passes);
  const facts = judged(args.facts, { ...judgedWorkOf(read, passes), heldSeconds });
  const judgedVerdict = masterVerdict(facts, {
    runnerStatus: runner.status,
    exclusive: isExclusive(runner.capabilities),
    passOpen,
    mcpRestarted,
    model: work.model,
    paneModel: master ? await readPaneModel(master.id) : null,
    archivedAt: runner.archivedAt?.toISOString() ?? null,
  });
  // an empty delta is no line to type: a nudge with nothing to say starts no turn (ISS-1632)
  const quiet =
    judgedVerdict.act === 'keep' && judgedVerdict.nudge && toType.nudge === ''
      ? { ...judgedVerdict, nudge: false }
      : judgedVerdict;
  const verdict = quiet;
  if (master && verdict.act === 'keep') {
    await recordOutdated(master.id, master.outdated, outdatedHold(facts));
  }
  await recordStandDown({
    deviceId: args.deviceId,
    projectId: args.projectId,
    standing: facts.standing,
    standDown: facts.standDown,
  });
  await noteMasterHealth({
    deviceId: args.deviceId,
    projectId: args.projectId,
    masterId: master?.id ?? null,
    facts,
    record: {
      runnerStatus: runner.status,
      exclusive: isExclusive(runner.capabilities),
      archivedAt: runner.archivedAt?.toISOString() ?? null,
      mcpRestarted,
    },
  });
  return { verdict, work: toType };
}

/** The tier the live pane was placed on: the model its newest pass recorded, null before one has. */
async function readPaneModel(sessionId: string): Promise<MasterPassModel | null> {
  const [row] = rowsOf<{ model: string | null }>(
    await db.execute(sql`
      SELECT model FROM master_passes
       WHERE master_session_id = ${sessionId} AND model IS NOT NULL
       ORDER BY started_at DESC LIMIT 1`),
  );
  return row?.model === 'small' || row?.model === 'large' ? row.model : null;
}

/**
 * What the master standing serves about a kept pane's being outdated, written only when it changed;
 * `since` holds from the first verdict that judged it outdated until one judges it current.
 */
async function recordOutdated(
  sessionId: string,
  stored: unknown,
  hold: OutdatedHold | null,
): Promise<void> {
  const was = storedOutdated(stored);
  if (hold === null) {
    if (stored !== null && stored !== undefined) {
      await mergeSessionMetadata(sessionId, { outdated: null });
    }
    return;
  }
  const now: MasterOutdated = {
    since: was?.since ?? new Date().toISOString(),
    why: sayEn(hold.why),
    heldBy: hold.heldBy.map(sayEn),
    draining: hold.drain,
    says: { why: hold.why, heldBy: hold.heldBy },
  };
  if (was && JSON.stringify(was) === JSON.stringify(now)) return;
  await mergeSessionMetadata(sessionId, { outdated: scrubSecretsDeep(now) });
}
