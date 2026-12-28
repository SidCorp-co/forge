/**
 * A set_env order names a project's own secret by `secret://<scope>/<name>` (REQ-146 BC-3, FB-1696
 * part 3, epod ISS-521; ISS-2321 c12): core hands the value to the machine's agent beside the claim,
 * audited as delivered, and the value is in no order row, history read, kept report, audit row or log.
 *
 * @direct-test-of packages/core/src/servers/commands.ts
 * @direct-test-of packages/core/src/servers/order-secrets.ts
 * @direct-test-of packages/core/src/servers/order-values.ts
 * @direct-test-of packages/core/src/project-config/variables-machine-door.ts
 */

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
});

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { db } from '../../src/db/client.js';
import { api, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser } from '../helpers/factories.js';

const PLANTED = `planted-db-pw-${randomUUID().slice(0, 12)}`;
const REF = 'secret://epod/db-password';
const tag = randomUUID().slice(0, 6).replace(/[0-9]/g, 'x');
const server = `dev-k8s-${tag}`;
let projectId: string;
let owner: string;
let member: string;

const order = (env: Record<string, string>) =>
  api(member, 'POST', `/api/projects/${projectId}/servers/commands`, {
    server,
    action: 'set_env',
    params: { target: 'deployment/api', env },
  });

/** Everything written to stdout and stderr while `run` runs: the log is searched for the value. */
async function logged(run: () => Promise<void>): Promise<string> {
  const lines: string[] = [];
  const tap = (stream: NodeJS.WriteStream) =>
    vi.spyOn(stream, 'write').mockImplementation(((chunk: unknown) => {
      lines.push(String(chunk));
      return true;
    }) as never);
  tap(process.stdout);
  tap(process.stderr);
  await run();
  vi.restoreAllMocks();
  return lines.join('');
}

afterEach(() => vi.restoreAllMocks());

beforeAll(async () => {
  const ownerUser = await createTestUser({ verified: true });
  const memberUser = await createTestUser({ verified: true });
  projectId = (await createTestProject(ownerUser.id)).id;
  await addProjectMember(projectId, ownerUser.id, 'admin');
  await addProjectMember(projectId, memberUser.id, 'member');
  owner = await userToken(ownerUser.id);
  member = await userToken(memberUser.id);
  const made = await api(owner, 'POST', `/api/projects/${projectId}/servers`, {
    name: server,
    role: 'api',
    kind: 'k8s',
    mode: 'direct_key',
    environment: 'dev',
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const stored = await api(
    owner,
    'PUT',
    `/api/projects/${projectId}/variables/secrets/epod/db-password`,
    {
      value: PLANTED,
    },
  );
  expect(stored.status, JSON.stringify(stored.body)).toBeLessThan(300);
}, 120_000);

describe('a set_env order names a project secret and the machine gets its value at claim (c12)', () => {
  it('hands the value beside the claim, and keeps it out of every record and log', async () => {
    let id = '';
    const log = await logged(async () => {
      const ordered = await order({ DB_PASSWORD: REF, WORKERS: '4' });
      expect(ordered.status, JSON.stringify(ordered.body)).toBe(201);
      id = (ordered.body.command as { id: string }).id;
      const claim = await api(
        member,
        'POST',
        `/api/projects/${projectId}/servers/commands/${id}/claim`,
        {},
      );
      expect(claim.status, JSON.stringify(claim.body)).toBe(200);
      // the signed order holds the reference; the value rides beside it, keyed by that reference
      expect(
        (claim.body.command as { params: { env: Record<string, string> } }).params.env.DB_PASSWORD,
      ).toBe(REF);
      expect(claim.body.values).toEqual({ [REF]: PLANTED });
      expect(JSON.stringify(claim.body.command)).not.toContain(PLANTED);
      // a machine that echoes the value back has it cut before the report is kept
      const report = await api(
        member,
        'POST',
        `/api/projects/${projectId}/servers/commands/${id}/report`,
        {
          signature: claim.body.signature,
          ok: true,
          before: { env: { DB_PASSWORD: PLANTED } },
          after: { note: `set to ${PLANTED}` },
          result: `deployment/api env set: DB_PASSWORD=${PLANTED} WORKERS=4`,
        },
      );
      expect(report.status, JSON.stringify(report.body)).toBe(200);
      expect(JSON.stringify(report.body)).not.toContain(PLANTED);
    });
    expect(log).not.toContain(PLANTED);
    const history = await api(owner, 'GET', `/api/projects/${projectId}/servers/commands`);
    expect(history.status).toBe(200);
    expect(JSON.stringify(history.body)).not.toContain(PLANTED);
    const [row] = (await db.execute(
      sql`SELECT row_to_json(c)::text AS t FROM server_commands c WHERE c.id = ${id}`,
    )) as unknown as { t: string }[];
    expect(row?.t).toContain(REF);
    expect(row?.t).not.toContain(PLANTED);
    const events = (await api(owner, 'GET', `/api/projects/${projectId}/variables/events`))
      .body as {
      events: { act: string; key: string; detail: Record<string, unknown> }[];
    };
    const delivered = events.events.find((e) => e.act === 'delivered' && e.key === REF);
    expect(delivered?.detail).toMatchObject({ machine: { command: id, server } });
    expect(JSON.stringify(events)).not.toContain(PLANTED);
    const [outbox] = (await db.execute(
      sql`SELECT count(*)::int AS n FROM pipeline_outbox WHERE payload::text LIKE ${`%${PLANTED}%`}`,
    )) as unknown as { n: number }[];
    expect(outbox?.n).toBe(0);
  });

  it('refuses by name a reference the project does not hold, and the variables store and owner credential', async () => {
    for (const ref of [
      'secret://epod/missing',
      'secret://var/v-0000',
      'secret://owner-acts/main',
    ]) {
      const res = await order({ DB_PASSWORD: ref });
      expect(res.status, ref).toBe(409);
      expect(JSON.stringify(res.body), ref).toContain('SERVER_COMMAND_SECRET_UNKNOWN');
    }
  });

  it('still takes a secret the machine already holds, handing no value for it', async () => {
    const ordered = await order({ DB_PASSWORD: 'secret://hub-db-pw' });
    expect(ordered.status, JSON.stringify(ordered.body)).toBe(201);
    const id = (ordered.body.command as { id: string }).id;
    const claim = await api(
      member,
      'POST',
      `/api/projects/${projectId}/servers/commands/${id}/claim`,
      {},
    );
    expect(claim.status, JSON.stringify(claim.body)).toBe(200);
    expect(claim.body).not.toHaveProperty('values');
  });
});
