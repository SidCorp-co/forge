// ISS-2427 (REQ-168): the Coolify doors past an existing target, over REST beside deploy and env: an
// application made from a bound one, a bound application's health check and rolling replace, a bound
// database's scheduled backups and their runs, and a restore into a scratch database. Each declares
// `deploys.run` on the project, as the env door does; the tier policy and the production-act record
// are the commands' (`release-batch/coolify-templates.ts`, `release-batch/coolify-backups.ts`).

import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { type AuthVars, restActor } from '../middleware/auth.js';
import { zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import {
  createCoolifyBackup,
  createCoolifyFromTemplate,
  listCoolifyBackupRuns,
  listCoolifyBackups,
  readCoolifyRestore,
  readCoolifySettings,
  restoreCoolifyBackup,
  runCoolifyBackup,
  setCoolifySettings,
} from '../release-batch/index.js';

type Routes = Hono<{ Variables: AuthVars }>;
type Answer = (c: Context, run: () => Promise<unknown>) => Promise<Response>;

const integrationId = z.uuid().optional();
const uuid = z.string().min(1).max(200);
const seconds = (max: number) => z.number().int().min(0).max(max);

const healthCheck = z
  .object({
    enabled: z.boolean().optional(),
    path: z
      .string()
      .regex(/^\/\S{0,499}$/, 'a path inside the app, as /health')
      .optional(),
    port: z.number().int().min(1).max(65_535).optional(),
    host: z.string().min(1).max(253).optional(),
    method: z.enum(['GET', 'HEAD', 'POST']).optional(),
    returnCode: z.number().int().min(100).max(599).optional(),
    scheme: z.enum(['http', 'https']).optional(),
    responseText: z.string().max(500).optional(),
    intervalSeconds: seconds(3600).optional(),
    timeoutSeconds: seconds(3600).optional(),
    retries: z.number().int().min(0).max(100).optional(),
    startPeriodSeconds: seconds(3600).optional(),
  })
  .strict();

const rolling = z
  .object({
    drainSeconds: seconds(600).optional(),
    stopGraceSeconds: z.number().int().min(1).max(3600).optional(),
  })
  .strict();

const domain = z
  .string()
  .regex(/^https?:\/\/[^\s,]+$/, 'a domain is an http or https URL, as https://app.example.com')
  .max(300);

export const templateBodySchema = z
  .object({
    integrationId,
    from: uuid.optional(),
    name: z.string().min(1).max(100),
    label: z.string().min(1).max(100).optional(),
    domains: z.array(domain).min(1).max(10),
    server: z.string().min(1).max(200).optional(),
    healthCheck: healthCheck.optional(),
    rolling: rolling.optional(),
  })
  .strict();

const settingsQuery = z.object({ integrationId, resourceUuid: uuid.optional() }).strict();

const settingsBody = z
  .object({
    integrationId,
    resourceUuid: uuid.optional(),
    healthCheck: healthCheck.optional(),
    rolling: rolling.optional(),
  })
  .strict();

const databaseQuery = z.object({ integrationId, database: uuid }).strict();

const backupBody = z
  .object({
    integrationId,
    database: uuid,
    frequency: z
      .string()
      .min(1)
      .max(100)
      .regex(/^[\w*/,\- ]+$/, 'a cron expression, or hourly, daily, weekly, monthly or yearly'),
    enabled: z.boolean().optional(),
    databasesToBackup: z.string().min(1).max(500).optional(),
    dumpAll: z.boolean().optional(),
    runNow: z.boolean().optional(),
    keepLocally: z
      .object({
        amount: z.number().int().min(0).max(1000).optional(),
        days: z.number().int().min(0).max(3650).optional(),
      })
      .strict()
      .optional(),
    timeoutSeconds: z.number().int().min(60).max(36_000).optional(),
  })
  .strict();

const runBody = z.object({ integrationId, database: uuid }).strict();

const restoreBody = z
  .object({
    integrationId,
    database: uuid,
    backup: uuid,
    run: uuid,
    into: uuid,
    postgresDatabase: z
      .string()
      .regex(/^[A-Za-z0-9._-]{1,63}$/, 'letters, digits, dots, dashes and underscores, at most 63')
      .optional(),
    createDatabase: z.boolean().optional(),
  })
  .strict();

const restoreQuery = z.object({ integrationId, into: uuid }).strict();
const backupParam = z.object({ projectId: z.string(), backup: uuid });
const activityParam = z.object({
  projectId: z.string(),
  activityId: z.coerce.number().int().min(1),
});

const coolifyRun = requiresOnParam('deploys.run', 'projectId');

const actor = (c: Context<{ Variables: AuthVars }>) => ({
  projectId: c.req.param('projectId') as string,
  userId: c.get('userId'),
  agency: restActor(c).agency,
});

/** `answer` is coolify-routes.ts's: Coolify's own refusal named, never its answer body. */
export function registerCoolifyResourceRoutes(routes: Routes, answer: Answer): void {
  routes.post(
    '/:projectId/integrations/coolify/applications/templated',
    coolifyRun,
    zValidator('json', templateBodySchema),
    (c) => answer(c, () => createCoolifyFromTemplate({ ...actor(c), ...c.req.valid('json') })),
  );
  routes.get(
    '/:projectId/integrations/coolify/settings',
    coolifyRun,
    zValidator('query', settingsQuery),
    (c) => answer(c, () => readCoolifySettings({ ...actor(c), ...c.req.valid('query') })),
  );
  routes.patch(
    '/:projectId/integrations/coolify/settings',
    coolifyRun,
    zValidator('json', settingsBody),
    (c) => answer(c, () => setCoolifySettings({ ...actor(c), ...c.req.valid('json') })),
  );
  registerBackupRoutes(routes, answer);
}

function registerBackupRoutes(routes: Routes, answer: Answer): void {
  routes.get(
    '/:projectId/integrations/coolify/backups',
    coolifyRun,
    zValidator('query', databaseQuery),
    (c) => answer(c, () => listCoolifyBackups({ ...actor(c), ...c.req.valid('query') })),
  );
  routes.post(
    '/:projectId/integrations/coolify/backups',
    coolifyRun,
    zValidator('json', backupBody),
    (c) => answer(c, () => createCoolifyBackup({ ...actor(c), ...c.req.valid('json') })),
  );
  routes.post(
    '/:projectId/integrations/coolify/backups/:backup/run',
    coolifyRun,
    zValidator('param', backupParam),
    zValidator('json', runBody),
    (c) =>
      answer(c, () =>
        runCoolifyBackup({
          ...actor(c),
          backup: c.req.valid('param').backup,
          ...c.req.valid('json'),
        }),
      ),
  );
  routes.get(
    '/:projectId/integrations/coolify/backups/:backup/runs',
    coolifyRun,
    zValidator('param', backupParam),
    zValidator('query', databaseQuery),
    (c) =>
      answer(c, () =>
        listCoolifyBackupRuns({
          ...actor(c),
          backup: c.req.valid('param').backup,
          ...c.req.valid('query'),
        }),
      ),
  );
  routes.post(
    '/:projectId/integrations/coolify/restores',
    coolifyRun,
    zValidator('json', restoreBody),
    (c) => answer(c, () => restoreCoolifyBackup({ ...actor(c), ...c.req.valid('json') })),
  );
  routes.get(
    '/:projectId/integrations/coolify/restores/:activityId',
    coolifyRun,
    zValidator('param', activityParam),
    zValidator('query', restoreQuery),
    (c) =>
      answer(c, () =>
        readCoolifyRestore({
          ...actor(c),
          activityId: c.req.valid('param').activityId,
          ...c.req.valid('query'),
        }),
      ),
  );
}
