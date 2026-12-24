import { scriptDoorsSchema } from '@forge/contracts/script-sandbox';
import { beforeEach, describe, expect, it } from 'vitest';
import { provideSchedulesPorts, type ServerReadAnswer } from './ports.js';
import { doorsRefusals, openOpsCaller, storedDoorsOf } from './script-ops.js';

/** @direct-test-of packages/core/src/schedules/script-ops.ts */

// ISS-1225 c6: a script schedule declares server reads like it declares ops names. epod's schedule
// d056ae64 reads health_frontend and health_backend on sidcorpproxy-epod: green returns the read, red
// (no declaration, a write action, a refused read) is refused by name and reaches no door.

const asked: { ownerId: string | null; name: string; action: string }[] = [];
let answer: ServerReadAnswer = {
  ok: true,
  server: 'sidcorpproxy-epod',
  action: 'read',
  result: 'status: ok',
  finishedAt: '2026-12-24T10:00:00.000Z',
};

beforeEach(() => {
  asked.length = 0;
  provideSchedulesPorts({
    readServer: async (a: { ownerId: string | null; read: { name: string; action: string } }) => {
      asked.push({ ownerId: a.ownerId, name: a.read.name, action: a.read.action });
      return answer;
    },
  } as never);
});

const health = (name: string) => ({
  name,
  server: 'sidcorpproxy-epod',
  action: 'read' as const,
  params: { name },
});

describe('what a schedule may save under ops', () => {
  it('takes server reads alone: no forge-ops program, no credential', () => {
    const ok = scriptDoorsSchema.safeParse({
      servers: [health('health_frontend'), health('health_backend')],
    });
    expect(ok.success).toBe(true);
  });

  it('refuses a write action by name: restart is not in the set a script declares', () => {
    const bad = scriptDoorsSchema.safeParse({
      servers: [{ name: 'bounce', server: 'sidcorpproxy-epod', action: 'restart' }],
    });
    expect(bad.success).toBe(false);
  });

  it('refuses forge-ops calls with no program, and program or secrets with no calls', () => {
    const call = { name: 'st', tool: 'status', args: { target: 't' } };
    const secrets = [{ env: 'FORGE_OPS_TOKEN', secret: 'secret://ops/forge-ops-token' }];
    expect(scriptDoorsSchema.safeParse({ calls: [call], secrets }).success).toBe(false);
    expect(
      scriptDoorsSchema.safeParse({
        program: '/home/dev/.local/bin/forge-ops',
        calls: [call],
      }).success,
    ).toBe(false);
    expect(
      scriptDoorsSchema.safeParse({
        program: '/home/dev/.local/bin/forge-ops',
        servers: [health('h')],
      }).success,
    ).toBe(false);
  });

  it('refuses a name held twice across the two kinds, and an ops that declares nothing', () => {
    expect(
      scriptDoorsSchema.safeParse({
        program: '/home/dev/.local/bin/forge-ops',
        secrets: [{ env: 'FORGE_OPS_TOKEN', secret: 'secret://ops/forge-ops-token' }],
        calls: [{ name: 'dup', tool: 'status', args: { target: 't' } }],
        servers: [health('dup')],
      }).success,
    ).toBe(false);
    expect(scriptDoorsSchema.safeParse({}).success).toBe(false);
  });

  it('reads a stored declaration back in its two halves, and refuses a stored write action by name', () => {
    const stored = storedDoorsOf({ servers: [health('h')] });
    expect(stored).toMatchObject({ ok: true, ops: null });
    const refusals = doorsRefusals(null, [
      { name: 'bounce', server: 'sidcorpproxy-epod', action: 'restart' as never },
    ]);
    expect(refusals[0]?.code).toBe('SCRIPT_SERVER_READ_REFUSED');
    expect(storedDoorsOf('x')).toMatchObject({ ok: false });
  });
});

describe('ctx.ops.<name>() for a declared server read', () => {
  const open = () =>
    openOpsCaller({
      projectId: 'p',
      decl: null,
      servers: [health('health_frontend'), health('health_backend')],
      ownerId: 'owner-1',
    });

  it('names every declared read, and runs one as the schedule owner (green)', async () => {
    const ops = open();
    expect(ops.names).toEqual(['health_frontend', 'health_backend']);
    const out = await ops.call('health_frontend', null);
    expect(out).toMatchObject({ ok: true, body: { exitCode: 0, stdout: 'status: ok' } });
    expect(asked).toEqual([{ ownerId: 'owner-1', name: 'health_frontend', action: 'read' }]);
    expect(ops.calls()[0]).toMatchObject({
      name: 'health_frontend',
      outcome: 'answered',
      door: 'servers.read',
    });
  });

  it('refuses an undeclared name by name and asks the door nothing (red)', async () => {
    const out = await open().call('health_worker', null);
    expect(out).toMatchObject({ ok: false, code: 'SCRIPT_OPS_UNDECLARED' });
    expect((out as { message: string }).message).toContain('health_frontend, health_backend');
    expect(asked).toEqual([]);
  });

  it('refuses arguments from the script: the machine and action are the declaration’s', async () => {
    const out = await open().call('health_backend', { server: 'other' });
    expect(out).toMatchObject({ ok: false, code: 'SCRIPT_OPS_UNDECLARED' });
    expect(asked).toEqual([]);
  });

  it('carries the door’s refusal by name, recorded refused, and a failed read recorded failed', async () => {
    answer = {
      ok: false,
      code: 'SCRIPT_SERVER_READ_REFUSED',
      why: 'read on sidcorpproxy-epod: the schedule’s owner holds no servers.read',
    };
    const ops = open();
    const refused = await ops.call('health_frontend', null);
    expect(refused).toMatchObject({ ok: false, code: 'SCRIPT_SERVER_READ_REFUSED' });
    expect((refused as { message: string }).message).toContain('holds no servers.read');
    answer = { ok: false, code: 'SCRIPT_SERVER_READ_FAILED', why: 'the agent did not answer' };
    await ops.call('health_backend', null);
    expect(ops.calls().map((c) => c.outcome)).toEqual(['refused', 'failed']);
  });
});
