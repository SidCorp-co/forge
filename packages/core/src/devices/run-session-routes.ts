/**
 * The device-facing half of a RUN SESSION: open one, close it, and write the two
 * records a box owes about a run it could not finish cleanly.
 *
 * Split out of `pool-routes.ts`, which had grown four unrelated route families. These
 * four share one subject and one device scoping rule: a box speaks for its own run
 * sessions and nobody else's, so every one of them answers 404 rather than writing
 * against a session another box opened.
 */

import {
  RUN_VERDICT_SHAPE,
  type RunVerdict,
  runVerdictRequestSchema,
} from '@forge/contracts/run-verdict';
import { Hono } from 'hono';
import { z } from 'zod';
import { readRunIssues } from '../issues/index.js';
import { utf16String } from '../lib/utf16-string.js';
import { type DeviceVars, requireDevice } from '../middleware/require-device.js';
import { strictBody, zValidator } from '../middleware/zod-validator.js';
import { requiresNoPermission } from '../permissions/index.js';
import { gateConditionSchema } from './gate-report.js';
import { notFound, sessionParamsSchema } from './route-errors.js';
import {
  heldWorktreeSchema,
  resumeChoiceSchema,
  runCheckpointSchema,
  writeHeldWorktreeReport,
  writeResumeChoice,
  writeRunEvidence,
} from './run-evidence.js';
import { closeRunSession, openRunSession, preflightRunSession } from './run-session.js';
import { resumeRunSession } from './run-session-resume.js';
import { refuseDeclarationWithoutSlot } from './run-slots-read.js';
import { refreshBoxSlotsLater } from './run-slots-work.js';
import { runVerdict } from './run-verdict.js';
import { answerSuspectedZombie, noteWorkSign } from './silent-run-reaper.js';
import { progressOf, workSignOf } from './silent-run-verdict.js';

const DEVICE_OWN = requiresNoPermission(
  'a paired box’s device credential admits it; each read and write is selected by that device, which the service holds to the projects, sessions and requests it serves',
);

export const deviceRunSessionRoutes = new Hono<{ Variables: DeviceVars }>();

const runRoleSchema = z
  .string()
  .regex(
    /^[a-z][a-z0-9-]*(:[a-z][a-z0-9-]*)?$/,
    'a role is a shipped role name such as `qa` or `forge:qa`',
  )
  .max(60);

/**
 * A run over shipped requirements carries their keys instead of an issue (ISS-735, ISS-2094);
 * `requirement` is an installed runner's one key (`run-requirement.ts:requirementSubject`).
 */
const requirementKeySchema = z
  .string()
  .regex(/^REQ-[1-9][0-9]{0,9}$/i, 'a requirement key such as `REQ-76`');
const requirementSchema = requirementKeySchema.optional();
const requirementsSchema = z.array(requirementKeySchema).min(1).max(32).optional();

const runNameSchema = z.string().optional();

const requestSchema = utf16String(120).min(1).optional();

const requirementsOf = (body: {
  requirement?: string | undefined;
  requirements?: string[] | undefined;
  request?: string | undefined;
}) => ({
  ...(body.requirement ? { requirement: body.requirement } : {}),
  ...(body.requirements ? { requirements: body.requirements } : {}),
  ...(body.request ? { request: body.request } : {}),
});

const runSessionBodySchema = z.object({
  projectId: z.string().uuid(),
  runId: z.string().uuid(),
  issueKeys: z.array(z.string().min(1)).max(16),
  requirement: requirementSchema,
  requirements: requirementsSchema,
  request: requestSchema,
  name: utf16String(60).min(1),
  runName: runNameSchema,
  // Validated here rather than absorbed: a run is kernel, and a gate condition
  // this route cannot read is a contract break the box is told about by name
  // rather than a field quietly dropped. The heartbeat is the other way round,
  // and for its own stated reason (ISS-1192).
  gate: gateConditionSchema.optional(),
  /** The role the run is dispatched as (`run declare --role`): `qa` and `reviewer` judge, any other builds. */
  role: runRoleSchema.optional(),
});

deviceRunSessionRoutes.post(
  '/me/run-sessions',
  requireDevice(),
  DEVICE_OWN,
  zValidator('json', runSessionBodySchema),
  async (c) => {
    const body = c.req.valid('json');
    const session = await openRunSession({
      deviceId: c.get('device').id,
      projectId: body.projectId,
      issueKeys: body.issueKeys,
      ...requirementsOf(body),
      name: body.name,
      ...(body.runName === undefined ? {} : { runName: body.runName }),
      boxRunId: body.runId,
      ...(body.gate ? { gate: body.gate } : {}),
      ...(body.role ? { role: body.role } : {}),
    });
    refreshBoxSlotsLater(c.get('device').id);
    return c.json(session);
  },
);

/**
 * A box run whose core session failed while the run stays live on the box, resumed by its master
 * (`forge-runner run resume`, ISS-2396 c24): the open's body, and the failed session the run's row names.
 */
deviceRunSessionRoutes.post(
  '/me/run-sessions/resume',
  requireDevice(),
  DEVICE_OWN,
  zValidator('json', runSessionBodySchema.extend({ failedSessionId: z.string().uuid() })),
  async (c) => {
    const body = c.req.valid('json');
    const device = c.get('device');
    const resumed = await resumeRunSession({
      deviceId: device.id,
      ownerId: device.ownerId,
      projectId: body.projectId,
      issueKeys: body.issueKeys,
      ...requirementsOf(body),
      name: body.name,
      ...(body.runName === undefined ? {} : { runName: body.runName }),
      boxRunId: body.runId,
      failedSessionId: body.failedSessionId,
      ...(body.gate ? { gate: body.gate } : {}),
      ...(body.role ? { role: body.role } : {}),
    });
    refreshBoxSlotsLater(device.id);
    return c.json(resumed);
  },
);

const preflightBodySchema = z.object({
  projectId: z.string().uuid(),
  issueKeys: z.array(z.string().min(1)).max(16),
  requirement: requirementSchema,
  requirements: requirementsSchema,
  request: requestSchema,
  runName: runNameSchema,
  role: runRoleSchema.optional(),
});

/**
 * Would a run over these issues be opened? Answered by the function the open calls, writing
 * nothing: the box asks it when a master declares, so a dispatch on a blocked issue is refused to
 * the master by name instead of to a sweep that cannot tell anyone.
 */
deviceRunSessionRoutes.post(
  '/me/run-sessions/preflight',
  requireDevice(),
  DEVICE_OWN,
  zValidator('json', preflightBodySchema),
  async (c) => {
    const body = c.req.valid('json');
    const issueSeqs = await preflightRunSession({
      deviceId: c.get('device').id,
      projectId: body.projectId,
      issueKeys: body.issueKeys,
      ...requirementsOf(body),
      ...(body.runName === undefined ? {} : { runName: body.runName }),
      ...(body.role ? { role: body.role } : {}),
    });
    // every run holds a subagent slot, a judge's too; the open asks again under the box's lock (ISS-1245).
    // Refused for a slot alone, the master's wait is kept, so the steward yields it the next one (ISS-1266);
    // a critical or high issue may be lent one run past the slots, and the answer says why (ISS-1420)
    const lent = await refuseDeclarationWithoutSlot({
      deviceId: c.get('device').id,
      projectId: body.projectId,
      issueKeys: body.issueKeys,
      issueSeqs,
      ...requirementsOf(body),
      ...(body.role ? { role: body.role } : {}),
    });
    return c.json({ ok: true as const, ...(lent ? { lent } : {}) });
  },
);

const closeBodySchema = z.object({
  outcome: z.enum(['ended', 'killed_idle', 'died']),
  detail: utf16String(500).optional(),
  checkpoint: runCheckpointSchema.optional(),
  /** The ids the run's issue claims were taken under, read off its tree before the box gave it
   *  back; an `ended` close gives back what they hold (ISS-737). */
  claimHolders: z.array(utf16String(120).min(1)).max(16).optional(),
});

deviceRunSessionRoutes.post(
  '/me/run-sessions/:sessionId/close',
  requireDevice(),
  DEVICE_OWN,
  zValidator('param', sessionParamsSchema),
  zValidator('json', closeBodySchema),
  async (c) => {
    const { sessionId } = c.req.valid('param');
    const body = c.req.valid('json');
    if (body.checkpoint) {
      await writeRunEvidence({
        deviceId: c.get('device').id,
        sessionId,
        checkpoint: body.checkpoint,
      });
    }
    const closed = await closeRunSession({
      deviceId: c.get('device').id,
      sessionId,
      outcome: body.outcome,
      ...(body.detail === undefined ? {} : { detail: body.detail }),
      ...(body.claimHolders === undefined ? {} : { claimHolders: body.claimHolders }),
    });
    if (closed === null) throw notFound('run session');
    refreshBoxSlotsLater(c.get('device').id);
    return c.json(closed);
  },
);
deviceRunSessionRoutes.post(
  '/me/run-sessions/:sessionId/still-working',
  requireDevice(),
  DEVICE_OWN,
  zValidator('param', sessionParamsSchema),
  async (c) => {
    const { sessionId } = c.req.valid('param');
    const answered = await answerSuspectedZombie({ deviceId: c.get('device').id, sessionId });
    if (!answered) throw notFound('open run session');
    return c.json({ ok: true as const });
  },
);

deviceRunSessionRoutes.post(
  '/me/run-sessions/:sessionId/held-worktree',
  requireDevice(),
  DEVICE_OWN,
  zValidator('param', sessionParamsSchema),
  zValidator('json', heldWorktreeSchema),
  async (c) => {
    const { sessionId } = c.req.valid('param');
    const reported = await writeHeldWorktreeReport({
      deviceId: c.get('device').id,
      sessionId,
      held: c.req.valid('json'),
    });
    if (reported === null) throw notFound('run session');
    return c.json(reported);
  },
);

deviceRunSessionRoutes.post(
  '/me/run-sessions/:sessionId/resume-choice',
  requireDevice(),
  DEVICE_OWN,
  zValidator('param', sessionParamsSchema),
  zValidator('json', resumeChoiceSchema),
  async (c) => {
    const { sessionId } = c.req.valid('param');
    const written = await writeResumeChoice({
      deviceId: c.get('device').id,
      sessionId,
      choice: c.req.valid('json'),
    });
    if (written === null) throw notFound('run session');
    return c.json(written);
  },
);

/**
 * Core's verdict on one run the box ledger still holds open (ADR 0009, What core takes over: Recovery
 * verdict). The box sends the facts only it can read; core reads the run's issues itself, within the
 * projects this box reaches, and answers keep, exit, close or settle.
 */
deviceRunSessionRoutes.post(
  '/me/run-sessions/verdict',
  requireDevice(),
  DEVICE_OWN,
  strictBody(runVerdictRequestSchema, RUN_VERDICT_SHAPE),
  async (c) => {
    const { projectId, runId, facts } = c.req.valid('json');
    const issues =
      facts.process === 'none' && facts.issueKeys.length > 0
        ? await readRunIssues({
            deviceId: c.get('device').id,
            projectId,
            issueKeys: facts.issueKeys,
          })
        : { over: [], rests: [] };
    const verdict = runVerdict(facts, issues);
    const now = new Date();
    const sign = verdict.act === 'keep' && projectId ? workSignOf(facts, now) : null;
    const progress = verdict.act === 'keep' && projectId ? progressOf(facts) : null;
    if ((sign || progress) && projectId)
      await noteWorkSign({
        deviceId: c.get('device').id,
        projectId,
        issueKeys: facts.issueKeys,
        ...(runId ? { boxRunId: runId } : {}),
        sign,
        progress,
        now,
      });
    return c.json(verdict satisfies RunVerdict);
  },
);
