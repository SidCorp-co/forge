// A pipeline run's door to the project's declared production reads (ISS-707). A run read production
// through whatever credential its box held; it now names a read its project declares, and the read
// runs by the one declared-read path a room takes (`declared-read.ts`): on any online box of the
// project, with its credential a project secret handed to that process alone. Each read is kept on
// each of the run's issues as an `ops.read` activity: the run, the token's holder, the read, its arguments,
// its exit, and what it printed, cut of every secret and scrubbed, as a room's read is kept by session
// and turn. A run that is not live in this project, and a read the project does not declare, are
// refused by name with nothing asked of a box.

import type { SupportRead, SupportReadResult } from '@forge/contracts/support';
import { scrubLogText } from '@forge/observability';
import type { Hono } from 'hono';
import { z } from 'zod';
import { db } from '../db/client.js';
import { runWorkInProject } from '../devices/index.js';
import { listActiveBindingsForProjectProvider } from '../integrations/index.js';
import type { RocketChatBindingConfig } from '../integrations/rocketchat/index.js';
import { supportApiSecretsOf } from '../integrations/support-api/index.js';
import { recordActivityTx, resolveActor } from '../issues/index.js';
import { refused } from '../lib/refusal.js';
import type { AuthVars } from '../middleware/auth.js';
import { invalid, noQuery, strictBody, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import { projectReadBox, runDeclaredRead } from './declared-read.js';
import type { ReadArgs } from './ops-read-args.js';
import { no, type Outcome } from './outcome.js';
import { ownerSecretsOf } from './owner-credential.js';
import { mountReadProposalRoutes } from './read-proposals.js';
import { readWayOn } from './read-way-on.js';

const readParam = zValidator(
  'param',
  z.object({ id: z.uuid(), name: z.string().min(1).max(40) }),
  invalid('invalid path: a project uuid and a declared read name'),
);

const readBody = z.strictObject({
  run: z.uuid(),
  args: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
});

/** How much of each stream an audit row keeps. */
const AUDIT_CHARS = 8_000;

/** Every read the project declares: each on a grant of one of its channel bindings, by name. */
async function declaredReadsOf(projectId: string): Promise<SupportRead[]> {
  const out = new Map<string, SupportRead>();
  for (const { binding } of await listActiveBindingsForProjectProvider(projectId, 'rocketchat')) {
    const config = binding.config as RocketChatBindingConfig | null;
    for (const block of [config?.masterVoice, config?.support]) {
      for (const read of block?.grants?.reads ?? [])
        if (!out.has(read.name)) out.set(read.name, read);
    }
  }
  return [...out.values()];
}

async function scrubbedForProject(projectId: string, text: string): Promise<string> {
  const [apis, owner] = await Promise.all([
    supportApiSecretsOf(projectId).catch(() => []),
    ownerSecretsOf(projectId).catch(() => []),
  ]);
  return scrubLogText(text, [...apis, ...owner]);
}

/** The project's declared read `name`, run as a room's is. */
async function runNamedRead(
  projectId: string,
  name: string,
  args: ReadArgs,
): Promise<Outcome<SupportReadResult>> {
  const declared = await declaredReadsOf(projectId);
  const read = declared.find((r) => r.name === name);
  if (!read) {
    return no(
      'SUPPORT_READ_UNDECLARED',
      '/name',
      `this project declares no read ${name}; it declares ${declared.map((r) => r.name).join(', ') || 'none'}. Nothing ran.${await readWayOn(projectId, name)}`,
    );
  }
  return runDeclaredRead({
    projectId,
    read,
    args,
    box: () => projectReadBox(projectId),
    scrub: (text) => scrubbedForProject(projectId, text),
  });
}

const cut = (text: string) => (text.length > AUDIT_CHARS ? text.slice(0, AUDIT_CHARS) : text);

/** `POST /:id/ops-reads/:name { run, args? }`, and the proposals of a read no binding declares. */
export function mountRunReadRoutes(routes: Hono<{ Variables: AuthVars }>): void {
  mountReadProposalRoutes(routes);
  routes.post(
    '/:id/ops-reads/:name',
    readParam,
    requiresOnParam('project.write', 'id'),
    noQuery,
    strictBody(readBody, '{ run: the uuid of your running run, args?: { <parameter>: value } }'),
    async (c) => {
      const { id, name } = c.req.valid('param');
      const { run, args } = c.req.valid('json');
      const work = await runWorkInProject(id, run);
      if (work.kind === 'refused') {
        const detail = `${work.detail}; a read is asked for the run you are, while it runs. Nothing ran.`;
        return refused(
          c,
          [{ code: 'PIPELINE_RUN_NOT_FOUND', path: '/run', detail }],
          'SUPPORT_REFUSED',
        );
      }
      const out = await runNamedRead(id, name, args ?? {});
      const payload = {
        run: work.runId,
        name,
        args: args ?? {},
        ...(out.ok
          ? {
              exitCode: out.value.exitCode,
              timedOut: out.value.timedOut,
              durationMs: out.value.durationMs,
              stdout: cut(out.value.stdout),
              stderr: cut(out.value.stderr),
            }
          : { refusals: out.refusals }),
      };
      // kept on each issue of the run whether it ran or was refused: who asked, what came back
      for (const issueId of work.issueIds) {
        await recordActivityTx(db, {
          issueId,
          actor: resolveActor(c),
          action: 'ops.read',
          payload,
        });
      }
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json({ read: out.value });
    },
  );
}
