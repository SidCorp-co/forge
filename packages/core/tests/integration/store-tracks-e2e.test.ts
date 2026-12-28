import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { servedCheckoutOrientation } from '../../src/prompt/checkout-orientation.js';
import { api, userToken } from '../helpers/api.js';
import { createTestRelease, createTestUser, rows } from '../helpers/factories.js';
import { AgentWorld } from '../helpers/support-agent-world.js';
import { code } from '../helpers/support-channel.js';

// @direct-test-of packages/core/src/store-tracks/routes.ts
// @direct-test-of packages/core/src/store-tracks/store.ts
// @direct-test-of packages/core/src/store-tracks/judge.ts
// @direct-test-of packages/core/src/support/store-track-act.ts
// @direct-test-of packages/core/src/support/ops-reads.ts
// @direct-test-of packages/core/src/support/system-read.ts
// @direct-test-of packages/core/src/support/release-record-asked.ts
// @direct-test-of packages/core/src/capabilities/holdings.ts
// @direct-test-of packages/core/src/capability-ports.ts
// ISS-2341 (FB-1700): one door for master and room agent, no server release touched, both read the record.

const w = new AgentWorld();
let owner = '';

beforeAll(async () => {
  await w.openAgent();
  owner = await userToken(w.ownerId);
  await createTestRelease(w.projectId, '1.0.1', [], new Date('2026-12-10T00:00:00Z'));
}, 120_000);

afterAll(() => w.stop());

const ORVIO = {
  app: 'Orvio',
  store: 'play',
  track: 'production',
  version: '1.0.2',
  build: '6',
  rollout: 100,
  since: '2026-12-14T23:13:00+07:00',
  note: 'promoted in the Play Console by the owner',
};

const path = () => `/api/projects/${w.projectId}/store-tracks`;
const tracks = async () =>
  ((await api(owner, 'GET', path())).body as { tracks: Record<string, unknown>[] }).tracks;
const releaseLine = () =>
  rows(sql`SELECT id, release_version, status, release_released_at, kind FROM pipeline_runs
           WHERE project_id = ${w.projectId}::uuid ORDER BY id`);
const attempts = () =>
  rows(sql`SELECT a.* FROM release_attempts a JOIN pipeline_runs r ON r.id = a.run_id
           WHERE r.project_id = ${w.projectId}::uuid ORDER BY a.id`);

describe('a store track, written by a master through its door (ISS-2341)', () => {
  it('records a release made outside Forge and leaves every server release as it was', async () => {
    const [line, tried] = [await releaseLine(), await attempts()];
    const put = await api(owner, 'PUT', path(), ORVIO);
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(put.body).toMatchObject({
      state: { app: 'Orvio', store: 'play', track: 'production', version: '1.0.2', public: true },
      replaced: null,
      releases: 'untouched',
    });
    expect(await releaseLine()).toEqual(line);
    expect(await attempts()).toEqual(tried);
    const versions = line.map((r) => (r as { release_version: string | null }).release_version);
    expect(versions.filter(Boolean)).toEqual(['1.0.1']);
    expect(await tracks()).toMatchObject([
      { app: 'Orvio', version: '1.0.2', build: '6', rollout: 100, writtenVia: 'rest' },
    ]);
  });

  it('replaces the state of the same app and track, matched without regard to case', async () => {
    const put = await api(owner, 'PUT', path(), { ...ORVIO, app: 'orvio', rollout: 50 });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(put.body).toMatchObject({
      state: { app: 'Orvio', rollout: 50 },
      replaced: { rollout: 100 },
    });
    await api(owner, 'PUT', path(), ORVIO);
    expect(await tracks()).toHaveLength(1);
  });

  it('refuses a write naming no app, an unknown store or a track its store lacks, by name, writing nothing', async () => {
    const before = await tracks();
    for (const [body, refusal] of [
      [{ ...ORVIO, app: undefined, version: '9.9.9' }, 'STORE_TRACK_APP_MISSING'],
      [{ ...ORVIO, store: 'huawei', version: '9.9.9' }, 'STORE_TRACK_STORE_UNKNOWN'],
      [{ ...ORVIO, track: 'testflight', version: '9.9.9' }, 'STORE_TRACK_TRACK_UNKNOWN'],
    ] as const) {
      const res = await api(owner, 'PUT', path(), body);
      expect(res.status, JSON.stringify(res.body)).toBe(400);
      const text = JSON.stringify(res.body);
      expect(text).toContain(refusal);
      expect(text).toContain('play | app_store');
      expect(text).toContain('testflight | release');
    }
    expect(await tracks()).toEqual(before);
  });

  it('holds a stranger to the project gates', async () => {
    const stranger = await userToken((await createTestUser({ verified: true })).id);
    expect((await api(stranger, 'PUT', path(), ORVIO)).status).toBeGreaterThanOrEqual(403);
    expect((await api(stranger, 'GET', path())).status).toBeGreaterThanOrEqual(403);
  });

  it("is served in the master's orientation as public, with the teaching to read it before asking a promotion", async () => {
    const text = await servedCheckoutOrientation(w.projectId, 'orvio');
    expect(text).toContain('Orvio play production 1.0.2 (6) 100% since 2026-12-14');
    expect(text).toContain('unlisted is unknown, never unreleased; read before asking a promotion');
    expect(text).toContain('GET projects/:id/store-tracks');
  });
});

describe('a store track, written and read by a room agent (ISS-2341)', () => {
  it('writes through support.store_track, refuses an unknown track by name, and reads it beside the releases', async () => {
    let wrote: Record<string, unknown> = {};
    let wrong: Record<string, unknown> = {};
    let read: Record<string, unknown> = {};
    await w.hear(
      () =>
        w.stand.say(
          w.stand.alice,
          '@babo Orvio POS 1.0.3 build 13 is on Play production since Dec 1',
        ),
      async (_t, act, message) => {
        const { thread } = message();
        const pos = { app: 'Orvio POS', store: 'play', version: '1.0.3', build: '13' };
        wrong = await act({
          action: 'store_track',
          thread,
          ...pos,
          track: 'beta',
          since: '2026-12-01',
        });
        wrote = await act({
          action: 'store_track',
          thread,
          ...pos,
          track: 'production',
          since: '2026-12-01',
        });
        read = await act({ action: 'system' });
        await act({ action: 'reply', thread, text: 'Noted: Orvio POS 1.0.3 is live on Play.' });
      },
    );
    expect(code(wrong)).toBe('STORE_TRACK_TRACK_UNKNOWN');
    expect(wrote.isError, JSON.stringify(wrote)).toBe(false);
    expect(wrote).toMatchObject({
      state: { app: 'Orvio POS', writtenVia: 'room' },
      releases: 'untouched',
    });
    expect(JSON.stringify(read)).toContain('"storeTracks"');
    expect(JSON.stringify(read)).toContain('never call it unreleased or ask for its promotion');
    expect(await tracks()).toHaveLength(2);
  });

  // ISS-2092 c17 (FB-1699): a version no release row and no store track holds is handed as unknown
  it('planted no-row case: support.system asked about Orvio 1.0.9 hands unknown, never unreleased', async () => {
    let none: Record<string, unknown> = {};
    let held: Record<string, unknown> = {};
    await w.hear(
      () => w.stand.say(w.stand.alice, '@babo is Orvio 1.0.9 out?'),
      async (_t, act, message) => {
        none = await act({ action: 'system', app: 'Orvio', version: '1.0.9' });
        held = await act({ action: 'system', app: 'Orvio', version: '1.0.2' });
        await act({ action: 'reply', thread: message().thread, text: 'I will check the store.' });
      },
    );
    const asked = (read: Record<string, unknown>) =>
      (read as { releases?: { asked?: Record<string, unknown> } }).releases?.asked;
    expect(asked(none), JSON.stringify(none)).toMatchObject({ recorded: false, state: 'unknown' });
    expect(String(asked(none)?.say)).toContain('say it is unknown, never unreleased');
    expect(asked(held)).toMatchObject({
      recorded: true,
      storeTracks: [{ app: 'Orvio', track: 'production', version: '1.0.2' }],
    });
  });

  it("carries the store tracks into the room agent's brief", async () => {
    const next = await w.hear(() => w.stand.say(w.stand.bob, '@babo is Orvio 1.0.2 out yet?'));
    const told = `${w.brief()}\n${next.turn.text}`;
    expect(told).toContain('Orvio play production 1.0.2 (6) 100% since 2026-12-14');
    expect(told).toContain('support.system');
  });
});
