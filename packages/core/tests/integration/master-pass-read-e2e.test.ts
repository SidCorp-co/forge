import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { resetOwedCache } from '../../src/masters/owed-cache.js';
import {
  closeWorld,
  type Doc,
  ok,
  type Reply,
  requester,
  startQueue,
  testEnv,
} from '../helpers/ecosystem-world.js';
import {
  bindTestRunner,
  createTestDevice,
  createTestProject,
  createTestUser,
} from '../helpers/factories.js';

// @direct-test-of packages/core/src/masters/pass-read.ts
// @direct-test-of packages/core/src/masters/service.ts

// FB-1507 (SidPeak, 2026-12-26: a fresh master about every 65 minutes while what it owed waited on a
// person) and ISS-2223 c2: a pass names the work it read, so placement waits for something new, and a
// run of passes that took no action lengthens the interval before the next wake.

type Who = 'box' | 'owner';
let say: (who: Who, method: string, path: string, body?: unknown) => Promise<Reply>;
let projectId = '';
let runnerId = '';
let sessionId = '';

beforeAll(async () => {
  testEnv();
  const { app } = await import('../../src/index.js');
  await startQueue();
  const { mintPat } = await import('../../src/credentials/pat.js');
  const { signUserToken } = await import('../../src/credentials/jwt.js');
  const ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  const deviceId = await createTestDevice(ownerId);
  runnerId = await bindTestRunner(projectId, deviceId);
  say = requester(app, {
    owner: await signUserToken(ownerId),
    box: (
      await mintPat({
        permissions: ['*'],
        userId: ownerId,
        name: 'box',
        deviceId,
        projectIds: [projectId],
      })
    ).plaintext,
  }) as typeof say;
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

beforeEach(() => resetOwedCache());

function facts(pane: 'absent' | 'alive'): Doc {
  return {
    restarting: null,
    terminal: true,
    standing: 'proceed',
    pane,
    capability: pane === 'alive' ? 'current' : null,
    serversReadable: true,
    work: { poolWaits: false, jobPanes: 0 },
    conversation: { id: 'conv-1', transcript: 'present', elsewhere: 'none' },
    placement: null,
    holding: { kind: 'nothing' },
    turn: { kind: 'ended' },
    idle: {
      noWorkForSeconds: 0,
      pane: null,
      children: { total: 0, unfinished: [], lastClosedAgoSeconds: null },
    },
    limit: { refusal: null, hooks: 'unheard', turnStartedAgoMs: null },
    nudge: { last: null, since: 'unreported' },
  };
}

const verdict = async (pane: 'absent' | 'alive'): Promise<Doc> => {
  resetOwedCache();
  return ok(
    await say('box', 'POST', '/api/devices/me/master-session/verdict', {
      projectId,
      runnerId,
      facts: facts(pane),
    }),
  );
};

let feedbackN = 0;
const feedback = async () =>
  ok(
    await say('owner', 'POST', `/api/projects/${projectId}/feedback`, {
      kind: 'bug',
      severity: 'low',
      title: `The board drops column ${++feedbackN} on resize`,
      screen: 'the board',
    }),
    201,
  );

/** One pass that reads the work (a verdict while it is open) and ends on its turn having done nothing. */
async function idlePass(): Promise<string> {
  const pass = (body: Doc) => say('box', 'POST', '/api/devices/me/master-session/pass', body);
  const opened = ok(await pass({ op: 'open', sessionId, verb: 'dispatch' }), 201).pass;
  await verdict('alive');
  ok(
    await pass({
      op: 'settle',
      sessionId,
      passId: opened.id,
      facts: {
        openedBy: 'this_daemon',
        served: true,
        openedAgoMs: 5_000,
        hooks: { turnsSinceOpen: 1, turnBeganAgoMs: 4_000, doing: 'idle', lastEventAgoMs: 1_000 },
        writtenAgoMs: null,
        dispatched: [],
        record: { worked: true, refusal: null },
      },
    }),
  );
  return opened.id as string;
}

describe('a pass names the work it read, and placement waits for something new', () => {
  it('no master is placed while a finished pass read all that is owed; a new owed item places exactly one', async () => {
    await feedback();
    expect((await verdict('absent')).verdict).toMatchObject({ act: 'place' });
    sessionId = ok(
      await say('box', 'POST', '/api/devices/me/master-session', {
        projectId,
        name: 'forge-master-read',
        maxJobPanes: 1,
      }),
    ).sessionId as string;
    const passId = await idlePass();
    const [row] = (await db.execute(
      sql`SELECT read_digest FROM master_passes WHERE id = ${passId}::uuid`,
    )) as unknown as { read_digest: string | null }[];
    expect(row?.read_digest).toMatch(/^[0-9a-f]{32}$/);

    const after = await verdict('absent');
    expect(after.verdict).toMatchObject({ act: 'withhold', reason: 'read_by_last_pass' });
    await feedback();
    expect((await verdict('absent')).verdict).toMatchObject({ act: 'place' });
  });

  it('three passes in a row that took no action lengthen the interval, said in the verdict and the brief', async () => {
    await idlePass();
    await feedback();
    await idlePass();
    await feedback();
    const held = await verdict('absent');
    expect(held.verdict).toMatchObject({ act: 'withhold', reason: 'quiet_interval' });
    expect(held.verdict.because).toContain('its last 3 passes took no action');
    expect(held.work.owedLine).toContain('Your last 3 passes took no action');
  });
});
