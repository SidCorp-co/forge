// ISS-607 (REQ-48 BC-5): the steward asks whoever can take the act an item waits on. ISS-1058: who
// owes a release approval is the one rule's (`who-owes.ts:whoOwes`): where the project requires one,
// it is asked of the release holders by name, never of the master, whatever the master's account
// holds; where it requires none, the rule gives it the master. On the standing it reads now an item is
// asked once, whichever run asks about it: a reasoned decision recorded on the item on that standing,
// before the ask or after, answers it, the master is owed it no more, and nobody is asked again
// until the standing moves; a moved standing asks again.
// Driven through the real app, outbox and steward runtime on a throwaway Postgres, the gateway a
// scripted provider and the standing read a scripted one, as steward-runtime-e2e does.
//
// @direct-test-of packages/core/src/steward/door-wake.ts
// @direct-test-of packages/core/src/steward/asks.ts
// @direct-test-of packages/core/src/steward/ask-addressee.ts
// @direct-test-of packages/core/src/issues/record-events/decision-read.ts
// @direct-test-of packages/core/src/issues/record-events/decision-until.ts
// @direct-test-of packages/core/src/issues/record-events/routes.ts
// @direct-test-of packages/core/src/steward-ports.ts
// @direct-test-of packages/core/src/devices/workspace-credential.ts
//
// The master's account is the one its pane writes under (ISS-590 round 2): a box a person admin
// paired, its pane writing as the project's agent, is not asked to approve as that person.

import { type ItemStanding, STEWARD_DEBOUNCE_MS } from '@forge/contracts/steward';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  closeWorld,
  ok,
  type Reply,
  requester,
  settleOutbox,
  startQueue,
  testEnv,
} from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  createTestFeedback,
  createTestIssue,
  createTestProject,
  createTestUser,
  rows,
} from '../helpers/factories.js';
import { pairTestBox } from '../helpers/paired-box.js';
import { requireReleaseApproval } from '../helpers/project-controls.js';
import { releaseWait } from '../helpers/release-wait.js';
import { resetScript, script } from '../helpers/scripted-chat.js';

vi.mock('../../src/integrations/llm/chat.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/integrations/llm/chat.js')>()),
  openChat: (await import('../helpers/scripted-chat.js')).scriptedOpenChat,
}));

type Steward = typeof import('../../src/steward/dispatch.js') &
  typeof import('../../src/steward/sweep.js');

let steward: Steward;
let say: (who: 'owner', method: string, path: string, body?: unknown) => Promise<Reply>;
let projectId = '';
let ownerId = '';
let masterId = '';
let deviceId = '';
let standings: ItemStanding[] = [];
let clock = Date.now();

interface ActRead {
  door: string;
  did: string;
  master_ask: string | null;
}
const actsOn = (issueId: string) =>
  rows<ActRead>(sql`
    SELECT a.door, a.did, a.master_ask FROM steward_acts a
      JOIN steward_runs r ON r.id = a.run_id
     WHERE r.subject_id = ${issueId} ORDER BY a.at, a.id`);

const askedOf = (issueId: string) =>
  rows<{ user_id: string }>(sql`
    SELECT dd.user_id FROM notifications n
      JOIN notification_delivery_members dm ON dm.notification_id = n.id
      JOIN notification_deliveries dd ON dd.id = dm.delivery_id
     WHERE n.type = 'steward_ask' AND n.issue_id = ${issueId}`);

/** One steward run on the item's standing now, its turn asking about the item. */
async function askRun(issue: { key: string }, emitFirst: 'sweep' | 'event' = 'sweep') {
  clock += STEWARD_DEBOUNCE_MS * 10;
  if (emitFirst === 'sweep') {
    await steward.sweepStandings(new Date(clock));
  } else {
    // a stuck event on a basis already diagnosed: the repeat a failed run's retry makes
    const { db } = await import('../../src/db/client.js');
    const { emitEvent } = await import('../../src/outbox/index.js');
    const row = standings[0] as ItemStanding;
    await db.transaction((tx) =>
      emitEvent(tx, 'standing.stuck', {
        projectId,
        subject: row.subject,
        basis: row.basis,
        code: 'overdue',
      }),
    );
  }
  await settleOutbox();
  resetScript();
  script.steps = [
    {
      tool: {
        name: 'steward_wake_master',
        args: { about: issue.key, ask: `Approve the release that carries ${issue.key}.` },
      },
    },
    { text: 'Asked who owes the approval.' },
  ];
  clock += STEWARD_DEBOUNCE_MS + 30_000;
  await steward.dispatchStewardRuns(new Date(clock));
}

/** The grants the master's account holds on the project, as a SQL array. */
const grantMaster = (grants: string) =>
  rows(sql`UPDATE project_members SET grants = ${sql.raw(grants)}
            WHERE project_id = ${projectId} AND user_id = ${masterId} RETURNING user_id`);

const decide = (issueId: string, fields: { key: string; value: string }[]) =>
  say('owner', 'POST', `/api/issues/${issueId}/events`, { kind: 'decision', contract: 1, fields });

beforeAll(async () => {
  testEnv();
  const { app } = await import('../../src/index.js');
  const { provideStewardStandings } = await import('../../src/steward/index.js');
  provideStewardStandings(async (pid) => (pid === projectId ? standings : []));
  await startQueue();
  steward = {
    ...(await import('../../src/steward/dispatch.js')),
    ...(await import('../../src/steward/sweep.js')),
  } as Steward;
  const { signUserToken } = await import('../../src/credentials/jwt.js');
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  // the project's master: a box paired as an agent member, who may not approve, its pane writing as it
  masterId = (await createTestUser({ kind: 'agent' })).id;
  await addProjectMember(projectId, masterId, 'member');
  ({ deviceId } = await pairTestBox(projectId, { pairedBy: masterId, actsAs: masterId }));
  say = requester(app, { owner: await signUserToken(ownerId) });
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

describe('a release approval the project requires is asked of the release holders (c1)', () => {
  let issue: { id: string; key: string };

  // ISS-1058: the master's account holds releases.approve, and the rule still keeps it a person's
  beforeAll(async () => {
    await requireReleaseApproval(projectId, ownerId);
    await grantMaster("ARRAY['releases.approve']");
  });

  it('tells the release holders and asks the master nothing', async () => {
    issue = await createTestIssue(projectId, ownerId, 71, {
      status: 'awaiting_release',
      createdAt: new Date(),
    });
    standings = [releaseWait(issue, 'release-1')];
    await askRun(issue);
    expect(await steward.openStewardAsks(projectId)).toEqual([]);
    const acts = await actsOn(issue.id);
    expect(acts.map((a) => [a.door, a.master_ask])).toEqual([['NOTIFY release holders', null]]);
    expect(acts[0]?.did).toContain(`about ${issue.key}`);
    expect((await askedOf(issue.id)).map((r) => r.user_id)).toEqual([ownerId]);
  });

  it('does not ask the holders again on the same standing', async () => {
    await askRun(issue, 'event');
    expect((await actsOn(issue.id)).map((a) => a.door)).toEqual(['NOTIFY release holders']);
    expect(await askedOf(issue.id)).toHaveLength(1);
    expect(JSON.stringify(script.sent.at(-1))).toContain('Ask nothing until its standing moves');
  });

  it('asks again once the standing moves', async () => {
    standings = [releaseWait(issue, 'release-2')];
    await askRun(issue);
    expect((await actsOn(issue.id)).map((a) => a.door)).toEqual([
      'NOTIFY release holders',
      'NOTIFY release holders',
    ]);
    expect(await askedOf(issue.id)).toHaveLength(2);
    expect(await steward.openStewardAsks(projectId)).toEqual([]);
    standings = [];
  });
});

describe('a decision recorded on an unchanged wait answers the ask until the standing moves (c2)', () => {
  let issue: { id: string; key: string };

  // ISS-1058: a project requiring no approval leaves the approval routine, so the rule gives it the master
  it('asks the master where the project requires no approval (boundary)', async () => {
    await requireReleaseApproval(projectId, ownerId, false);
    issue = await createTestIssue(projectId, ownerId, 72, {
      status: 'awaiting_release',
      createdAt: new Date(),
    });
    standings = [releaseWait(issue, 'approve-1')];
    await askRun(issue);
    const asks = await steward.openStewardAsks(projectId);
    expect(asks.map((a) => a.ask)).toEqual([
      `${issue.key}: Approve the release that carries ${issue.key}.`,
    ]);
    expect(await askedOf(issue.id)).toEqual([]);
  });

  it('keeps the ask where the decision carries no why', async () => {
    ok(
      await decide(issue.id, [
        { key: 'lead', value: 'FB-9 routed to this issue' },
        { key: 'decision', value: 'linked' },
      ]),
      201,
    );
    clock += 60_000;
    await steward.sweepStandings(new Date(clock));
    expect(await steward.openStewardAsks(projectId)).toHaveLength(1);
  });

  it('settles the ask once a person records why it waits', async () => {
    ok(
      await decide(issue.id, [
        { key: 'decision', value: 'waits' },
        { key: 'why', value: 'the release waits on production being declared' },
      ]),
      201,
    );
    clock += 60_000;
    const tally = await steward.sweepStandings(new Date(clock));
    expect(tally.settledAsks).toBe(1);
    expect(await steward.openStewardAsks(projectId)).toEqual([]);
  });

  it('does not ask again on the same standing', async () => {
    await askRun(issue, 'event');
    expect(await steward.openStewardAsks(projectId)).toEqual([]);
    expect((await actsOn(issue.id)).map((a) => a.door)).toEqual(['WAKE master.wake steward']);
    expect(JSON.stringify(script.sent.at(-1))).toContain('a decision answered it');
  });

  it('asks again once the standing moves', async () => {
    standings = [releaseWait(issue, 'approve-2')];
    await askRun(issue);
    expect(await steward.openStewardAsks(projectId)).toHaveLength(1);
    expect((await actsOn(issue.id)).map((a) => a.door)).toEqual([
      'WAKE master.wake steward',
      'WAKE master.wake steward',
    ]);
    standings = [];
  });
});

// A decision's `until` ends it only on a date it names: an ISO 8601 date, or a date-time with its
// zone. Any other text is a condition, which no clock ends: it holds until the standing moves, and
// the write says so. Node reads many sentences as old dates (the first below as 2000-11-30, the
// second as the year 303), which expired a person's decision the moment it was written.
describe("a decision's until ends it only on a date it names (c2)", () => {
  let n = 80;

  /** A fresh issue at a release wait the master is asked about (the project requires no approval above). */
  async function askedWait(basis: string) {
    n += 1;
    const issue = await createTestIssue(projectId, ownerId, n, {
      status: 'awaiting_release',
      createdAt: new Date(),
    });
    standings = [releaseWait(issue, basis)];
    await askRun(issue);
    expect(await openAbout(issue.key)).toHaveLength(1);
    return issue;
  }

  const openAbout = async (key: string) =>
    (await steward.openStewardAsks(projectId)).filter((a) => a.ask.startsWith(`${key}:`));

  const sweep = async () => {
    clock += 60_000;
    return steward.sweepStandings(new Date(clock));
  };

  const reasoned = (until: string) => [
    { key: 'decision', value: 'waits' },
    { key: 'why', value: 'the release waits on production being declared' },
    { key: 'until', value: until },
  ];

  it.each(['the orchestrator declares production for 0.1.0', 'the owner admits or drops ISS-304'])(
    'a prose until (%s) is a condition: it answers the ask, and the write says how it was read',
    async (until) => {
      const issue = await askedWait(`prose-${n}`);
      const wrote = await decide(issue.id, reasoned(until));
      ok(wrote, 201);
      expect((await sweep()).settledAsks).toBe(1);
      expect(await openAbout(issue.key)).toEqual([]);
      const { warnings } = wrote.json as { warnings?: string[] };
      expect(warnings).toEqual([expect.stringContaining('DECISION_UNTIL_CONDITION')]);
      expect(warnings?.[0]).toContain(until);
    },
  );

  it('a condition holds on the same standing, and a moved standing asks again', async () => {
    const issue = await askedWait('prose-held-1');
    ok(await decide(issue.id, reasoned('the owner admits or drops it')), 201);
    expect((await sweep()).settledAsks).toBe(1);
    await askRun(issue, 'event');
    expect(await openAbout(issue.key)).toEqual([]);
    expect(JSON.stringify(script.sent.at(-1))).toContain('a decision answered it');
    standings = [releaseWait(issue, 'prose-held-2')];
    await askRun(issue);
    expect(await openAbout(issue.key)).toHaveLength(1);
  });

  it('an ISO date-time still to come holds, and the write warns of nothing', async () => {
    const issue = await askedWait('iso-future');
    const wrote = await decide(issue.id, reasoned('2999-01-01T09:00:00Z'));
    ok(wrote, 201);
    expect((wrote.json as { warnings?: string[] }).warnings).toBeUndefined();
    expect((await sweep()).settledAsks).toBe(1);
    expect(await openAbout(issue.key)).toEqual([]);
  });

  it('ISS-1434: an until on an issue the admissible list names warns that it takes the issue off it', async () => {
    n += 1;
    const issue = await createTestIssue(projectId, ownerId, n, {
      status: 'open',
      createdAt: new Date(),
    });
    // naming whom it waits on, the hold earns no DECISION_HOLD_NAMES_NO_WAITER beside this warning
    const fields = reasoned('2999-01-01T09:00:00Z').map((f) =>
      f.key === 'why' ? { ...f, value: 'waits on the owner to declare production' } : f,
    );
    const wrote = await decide(issue.id, fields);
    ok(wrote, 201);
    const { warnings } = wrote.json as { warnings?: string[] };
    expect(warnings).toEqual([expect.stringContaining('DECISION_UNTIL_HOLDS_ISSUE')]);
  });

  it('an ISO date already past answers nothing, and the write says it has passed', async () => {
    const issue = await askedWait('iso-past');
    const wrote = await decide(issue.id, reasoned('2020-01-01'));
    ok(wrote, 201);
    expect((await sweep()).settledAsks).toBe(0);
    expect(await openAbout(issue.key)).toHaveLength(1);
    expect((wrote.json as { warnings?: string[] }).warnings).toEqual([
      expect.stringContaining('DECISION_UNTIL_PASSED'),
    ]);
    standings = [];
  });
});

// ISS-607 c2, judge K53 on dev.293: a decision recorded before the steward's first ask on an
// unchanged standing was never read as an answer, and the four asks on ISS-498 made from runs on
// FB-83, FB-85, FB-86 and FB-126 stood after the decision on ISS-498, keyed on each run's item
describe('an ask is keyed on the standing of the item it is about, whichever run asks (c2)', () => {
  const why = [
    { key: 'decision', value: 'waits' },
    { key: 'why', value: 'the release waits on production being declared' },
  ];
  const sweep = async () => {
    clock += 60_000;
    return steward.sweepStandings(new Date(clock));
  };
  const openAbout = async (key: string) =>
    (await steward.openStewardAsks(projectId)).filter((a) => a.ask.startsWith(`${key}:`));
  // a run these leave queued would take the next test's scripted turn as its own
  afterEach(() =>
    rows(sql`
      UPDATE steward_runs SET state = 'skipped', skip_reason = 'subject_ended', ended_at = now()
       WHERE project_id = ${projectId} AND state IN ('queued', 'running') RETURNING id`),
  );

  it('reads a decision recorded before the first ask on the standing as its answer: nothing is asked', async () => {
    const issue = await createTestIssue(projectId, ownerId, 60, {
      status: 'awaiting_release',
      createdAt: new Date(),
    });
    standings = [releaseWait(issue, 'decided-first-1')];
    ok(await decide(issue.id, why), 201);
    await askRun(issue);
    expect(await openAbout(issue.key)).toEqual([]);
    expect(await actsOn(issue.id)).toEqual([]);
    expect(JSON.stringify(script.sent.at(-1))).toContain('a decision answered it');
    // and the same decision answers nothing once the standing moves
    standings = [releaseWait(issue, 'decided-first-2')];
    await askRun(issue);
    expect(await openAbout(issue.key)).toHaveLength(1);
    standings = [];
  });

  it("keys feedback items' runs asking about one issue on the issue: one ask, settled by its decision", async () => {
    const { db } = await import('../../src/db/client.js');
    const { stewardRuns } = await import('../../src/db/schema-steward-runs.js');
    const { runGatewayAct } = await import('../../src/steward/turn.js');
    const { stewardAccountOf } = await import('../../src/steward/account.js');
    const { eq } = await import('drizzle-orm');
    const stewardId = await stewardAccountOf(projectId);
    const issue = await createTestIssue(projectId, ownerId, 61, {
      status: 'awaiting_release',
      createdAt: new Date(),
    });
    standings = [releaseWait(issue, 'iss-498-1')];
    await sweep(); // the ask left on the issue above, whose standing is gone, settles first
    /** A run on feedback item FB-`seq`, its turn asking the master about the issue. */
    const askFrom = async (seq: number) => {
      const fbKey = await createTestFeedback(projectId, ownerId, seq);
      const [fb] = await rows<{ id: string }>(sql`
        SELECT id FROM feedback WHERE project_id = ${projectId} AND fb_seq = ${seq}`);
      const [made] = await rows<{ id: string }>(sql`
        INSERT INTO steward_runs (project_id, subject_kind, subject_id, subject_key, trigger, events,
                                  acts_to_run, state, basis, not_before, started_at)
        VALUES (${projectId}, 'feedback', ${fb?.id}, ${fbKey}, 'feedback.filed', '[]'::jsonb,
                ARRAY['stuck_diagnosis']::text[], 'running', ${`fb-${seq}`}, now(), now())
        RETURNING id`);
      const [run] = await db
        .select()
        .from(stewardRuns)
        .where(eq(stewardRuns.id, made?.id ?? ''));
      if (!run) throw new Error('the feedback run was not written');
      resetScript();
      script.steps = [
        {
          tool: {
            name: 'steward_wake_master',
            args: { about: issue.key, ask: `Approve the release that carries ${issue.key}.` },
          },
        },
        { text: 'Asked.' },
      ];
      await runGatewayAct({ run, act: 'stuck_diagnosis', standing: null, stewardId });
      return JSON.stringify(script.sent.at(-1));
    };
    await askFrom(83);
    const asks = await openAbout(issue.key);
    // the nudge names the issue's own decision door, not the feedback item the run was on
    expect(asks.map((a) => a.subject)).toEqual([{ kind: 'issue', key: issue.key }]);
    expect(await askFrom(85)).toContain('still stands');
    expect(await openAbout(issue.key)).toHaveLength(1);
    ok(await decide(issue.id, why), 201);
    expect((await sweep()).settledAsks).toBe(1);
    expect(await openAbout(issue.key)).toEqual([]);
    expect(await askFrom(86)).toContain('a decision answered it');
    expect(await openAbout(issue.key)).toEqual([]);
    standings = [];
  });

  it('asks once when two runs ask about one item at the same moment; the second is told it stands', async () => {
    const { callStewardDoor } = await import('../../src/steward/doors.js');
    const issue = await createTestIssue(projectId, ownerId, 62, {
      status: 'awaiting_release',
      createdAt: new Date(),
    });
    standings = [releaseWait(issue, 'race-1')];
    // one live run per subject, so the two are feedback items' runs, both asking about the issue
    const runOn = async (seq: number) => {
      const fbKey = await createTestFeedback(projectId, ownerId, seq);
      const [fb] = await rows<{ id: string }>(sql`
        SELECT id FROM feedback WHERE project_id = ${projectId} AND fb_seq = ${seq}`);
      const [made] = await rows<{ id: string }>(sql`
        INSERT INTO steward_runs (project_id, subject_kind, subject_id, subject_key, trigger, events,
                                  acts_to_run, state, basis, not_before, started_at)
        VALUES (${projectId}, 'feedback', ${fb?.id}, ${fbKey}, 'feedback.filed', '[]'::jsonb,
                ARRAY['stuck_diagnosis']::text[], 'running', ${`fb-${seq}`}, now(), now())
        RETURNING id`);
      return {
        runId: made?.id as string,
        subject: { kind: 'feedback', id: fb?.id as string, key: fbKey },
      };
    };
    const runs = [await runOn(87), await runOn(88)];
    const outs = await Promise.all(
      runs.map(({ runId, subject }) =>
        callStewardDoor(
          'steward_wake_master',
          JSON.stringify({
            about: issue.key,
            ask: `Approve the release that carries ${issue.key}.`,
          }),
          {
            projectId,
            runId,
            act: 'stuck_diagnosis',
            subject,
            standing: null,
            token: '',
            refused: [],
            broken: [],
            acts: [],
          },
        ),
      ),
    );
    expect(outs.map((o) => o.ok).sort()).toEqual([false, true]);
    expect(outs.find((o) => !o.ok)?.text).toContain('still stands');
    const asks = await rows<{ id: string }>(sql`
      SELECT id FROM steward_acts WHERE project_id = ${projectId} AND wrote ->> 'ref' = ${issue.key}`);
    expect(asks).toHaveLength(1);
    standings = [];
  });
});

// ISS-590 round 2 read the account the master acts as for a release approval; ISS-1058's rule keeps
// an approval the project requires a person's whatever that account holds, so none is read for it
// (the pane's account still decides a triage: steward-feedback-triage-ask-e2e).
describe('a box whose checkout carries no credential, on an approval the project requires', () => {
  beforeAll(() => requireReleaseApproval(projectId, ownerId));

  it('asks the holders, not the master, naming no unread box for an act the master never takes', async () => {
    await rows(sql`DELETE FROM runners WHERE device_id = ${deviceId} RETURNING id`);
    ({ deviceId } = await pairTestBox(projectId, { pairedBy: ownerId, actsAs: null }));
    const issue = await createTestIssue(projectId, ownerId, 92, {
      status: 'awaiting_release',
      createdAt: new Date(),
    });
    standings = [releaseWait(issue, 'unread-1')];
    await askRun(issue);
    expect(await steward.openStewardAsks(projectId)).toEqual([]);
    const acts = await actsOn(issue.id);
    expect(acts.map((a) => a.door)).toEqual(['NOTIFY release holders']);
    expect(acts[0]?.did).not.toContain('is unread');
    expect((await askedOf(issue.id)).map((r) => r.user_id)).toEqual([ownerId]);
    standings = [];
  });
});
