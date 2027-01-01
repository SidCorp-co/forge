import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { mintPat } from '../../src/credentials/pat.js';
import { PAT_GRANT_EPOCH } from '../../src/credentials/pat-permissions.js';
import { api, userToken } from '../helpers/api.js';
import {
  addProjectMember,
  bindTestRunner,
  createTestDevice,
  createTestProject,
  createTestUser,
  rows,
} from '../helpers/factories.js';

// @direct-test-of packages/core/src/masters/session-stops.ts
// @direct-test-of packages/core/src/masters/adopted-sessions.ts
// @direct-test-of packages/core/src/masters/service.ts

let box = '';
let deviceId = '';
let owner = '';
let admin = '';
let projectId = '';
let slug = '';

beforeAll(async () => {
  const user = await createTestUser({ verified: true });
  projectId = (await createTestProject(user.id)).id;
  const [project] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${projectId}`,
  );
  slug = project?.slug ?? '';
  deviceId = await createTestDevice(user.id, { name: 'box' });
  await bindTestRunner(projectId, deviceId);
  box = (
    await mintPat({
      permissions: ['*'],
      userId: user.id,
      name: 'box',
      grantEpoch: PAT_GRANT_EPOCH,
      deviceId,
      projectIds: [projectId],
    })
  ).plaintext;
  owner = await userToken(user.id);
  const orchestrator = await createTestUser({ verified: true });
  await addProjectMember(projectId, orchestrator.id, 'admin');
  admin = await userToken(orchestrator.id);
}, 120_000);

const stop = {
  kind: 'account_switch',
  text: 'This session belongs to another account',
  options: ['Continue', 'Change login'],
};
const session = (name: string, over: Record<string, unknown>) => ({
  name,
  folder: '/home/dev/sal',
  role: 'ops',
  socket: name,
  target: name,
  attachCommand: `tmux -L ${name} attach -t ${name}`,
  state: 'stalled',
  dialog: null,
  pane: null,
  lastActivityAgoMs: null,
  stop,
  ...over,
});
const report = async (s: Record<string, unknown>) => {
  const res = await api(box, 'POST', '/api/devices/me/adopted-sessions', { sessions: [s] });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
};
type Listed = {
  name: string;
  level: string;
  history: { record: string; kind: string; clearedAt: string | null; caseId: string | null }[];
};
const listed = async (name: string) => {
  const res = await api(owner, 'GET', '/api/me/adopted-sessions');
  return (res.body.sessions as Listed[]).find((s) => s.name === name) as Listed;
};
const caseOf = async (id: string) =>
  (await api(owner, 'GET', `/api/cases/${id}`)).body as unknown as {
    state: string;
    waitingOn: { role: string } | null;
    log: { body: string }[];
  };
const episode = (agoMin: number, clearedAt: number | null = null) => {
  const firstSeenAt = Date.now() - agoMin * 60_000;
  return { ...stop, firstSeenAt, clearedAt };
};
const managed = { level: 'managed', holder: '' };

describe('a stop on an adopted session (ISS-2408)', () => {
  it('raises a managed session’s stop past its time to the admin agent, then resolves it on clear', async () => {
    const seen = episode(11);
    const s = { ...managed, holder: slug, episodes: [seen] };
    await report(session('sal', s));
    const [first] = (await listed('sal')).history;
    expect(first).toMatchObject({ record: 'stop', kind: 'account_switch', clearedAt: null });
    const raised = await caseOf(String(first?.caseId));
    expect(raised).toMatchObject({ state: 'waiting', waitingOn: { role: 'admin_agent' } });
    expect(raised.log[0]?.body).toContain('Continue | Change login');
    const needs = await api(admin, 'GET', `/api/projects/${projectId}/needs-you/decisions`);
    expect(JSON.stringify(needs.body)).toContain(`case:${first?.caseId}`);
    await report(
      session('sal', {
        ...s,
        state: 'waiting_prompt',
        stop: null,
        episodes: [{ ...seen, clearedAt: Date.now() }],
      }),
    );
    expect((await caseOf(String(first?.caseId))).state).toBe('resolved');
  });

  it('raises nothing before its time', async () => {
    await report(session('early', { ...managed, holder: slug, episodes: [episode(3)] }));
    expect((await listed('early')).history[0]?.caseId).toBeNull();
  });

  it('records a watch-only session’s window, closed or not, and raises nothing', async () => {
    await report(session('moc', { episodes: [episode(60, Date.now() - 30 * 60_000)] }));
    const s = await listed('moc');
    expect(s.level).toBe('watch');
    expect(s.history[0]).toMatchObject({ kind: 'account_switch', caseId: null });
    expect(s.history[0]?.clearedAt).not.toBeNull();
  });

  it('keeps each act the box took', async () => {
    const acts = [{ act: 'restarted', at: Date.now(), detail: 'resumed conversation abc' }];
    await report(session('roto', { ...managed, holder: slug, acts }));
    expect((await listed('roto')).history[0]?.record).toBe('restarted');
  });
});

describe('a stop on a master pane nobody adopted (ISS-2408 c6)', () => {
  it('is raised to its project’s admin agent once it has stood its time, and clears', async () => {
    const opened = await api(box, 'POST', '/api/devices/me/master-session', {
      projectId,
      name: `forge-master-${slug}`,
      maxJobPanes: 2,
    });
    const sessionId = String(opened.body.sessionId);
    const tell = async (on: typeof stop | null) => {
      const res = await api(box, 'POST', '/api/devices/me/master-session/dialog', {
        sessionId,
        dialog: null,
        stop: on,
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    };
    const held = async () =>
      (
        await rows<{ case_id: string | null; cleared_at: string | null }>(
          sql`SELECT case_id, cleared_at FROM session_stops WHERE session_name = ${`master:${sessionId}`}`,
        )
      )[0];
    const login = { ...stop, kind: 'login_required', text: 'Please run /login', options: [] };
    await tell(login);
    expect((await held())?.case_id).toBeNull();
    await rows(
      sql`UPDATE session_stops SET first_seen_at = first_seen_at - interval '11 minutes'
          WHERE session_name = ${`master:${sessionId}`}`,
    );
    await tell(login);
    const caseId = String((await held())?.case_id);
    expect(await caseOf(caseId)).toMatchObject({ waitingOn: { role: 'admin_agent' } });
    await tell(null);
    expect((await held())?.cleared_at).not.toBeNull();
    expect((await caseOf(caseId)).state).toBe('resolved');

    const ask = (text: string) => ({ kind: 'permission', text, options: ['Yes', 'No'] });
    await tell(ask('Bash command ⏎ rm -f a.txt'));
    await tell(ask('Overwrite file ⏎ b.txt'));
    await tell(ask('Overwrite file ⏎ b.txt'));
    const kept = await rows<{ text: string; cleared_at: string | null }>(
      sql`SELECT text, cleared_at FROM session_stops
          WHERE session_name = ${`master:${sessionId}`} AND kind = 'permission'
          ORDER BY first_seen_at`,
    );
    expect(kept.map((r) => [r.text, r.cleared_at === null])).toEqual([
      ['Bash command ⏎ rm -f a.txt', false],
      ['Overwrite file ⏎ b.txt', true],
    ]);
  });
});
