// ISS-1490: a steward question offers only options its own answer door takes, whoever answers. An
// agent's answer is screened as the agent's own words, so the comment a merge writes on the live
// issue ("Merged from ISS-n ...") read as a claim that the draft was merged and the
// status-matches-the-row screen refused it (MESSAGE_REFUSED) while the question stayed open. Core now
// words the comment for what is true of a draft, and this file answers every option a steward
// question offers, on every kind of item it is asked about, as an agent through the real answer path.
//
// @direct-test-of packages/core/src/steward/decision-merge.ts
// @direct-test-of packages/core/src/steward/decision-act.ts
// @direct-test-of packages/core/src/steward/decision-subjects.ts

import {
  STEWARD_DECISION_OPTION_IDS as IDS,
  stewardLinkOptionId,
  stewardMergeOptionId,
} from '@forge/contracts/steward';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';
import { STEWARD_DECISIONS_TAKEN } from '../../src/steward/decision-act.js';
import { closeWorld, ok } from '../helpers/ecosystem-world.js';
import { completeIssueReadyRecord, createTestFeedback, rows } from '../helpers/factories.js';
import {
  agreedRequirement,
  answer,
  as,
  diagnose,
  draftRequirement,
  fbId,
  issueAt,
  questionOn,
  type Subject,
  startStewardDecideWorld,
  stuck,
  world,
} from '../helpers/steward-decide-world.js';

vi.mock('../../src/integrations/llm/chat.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/integrations/llm/chat.js')>()),
  openChat: (await import('../helpers/scripted-chat.js')).scriptedOpenChat,
}));

beforeAll(async () => {
  await startStewardDecideWorld();
  // the one who answers is an agent: its words are screened against what the tracker holds
  await db.execute(sql`UPDATE users SET kind = 'agent' WHERE id = ${world.ownerId}`);
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

const NOTE = 'Nobody needs it any more.';

describe('a merge answered by an agent on a draft issue', () => {
  it('is recorded, and the comment it writes says what is true of a draft', async () => {
    const draft = await issueAt(811, 'Export calls from the list', 'draft');
    const twin = await issueAt(812, 'Export calls from the list', 'open');
    world.standings = [stuck(draft, 'issues.standing.act.takeOnOrDrop')];
    await diagnose(draft, {
      recommended: 'merge',
      into: twin.key,
      shares: 'the same ask, in the same words.',
      why: 'it asks what the twin asks',
    });
    const q = await questionOn(draft);
    const done = await answer(q?.id ?? '', { optionId: stewardMergeOptionId(twin.key) });
    expect(done.status, JSON.stringify(done.json)).toBe(200);
    const [comment] = await rows<{ body: string }>(
      sql`SELECT body FROM comments WHERE issue_id = ${twin.id} ORDER BY created_at DESC LIMIT 1`,
    );
    expect(comment?.body).toContain(draft.key);
    expect(comment?.body).toContain('Export calls from the list');
    expect((await questionOn(draft))?.status).not.toBe('open');
  });

  it('is recorded where the draft’s own words say another issue is merged or closed', async () => {
    const draft = await issueAt(813, 'Archive old calls', 'draft');
    const twin = await issueAt(814, 'Archive old calls', 'open');
    await db.execute(sql`
      UPDATE issues SET description = ${'Same as ISS-5, which is merged. ISS-6 is closed too.'}
       WHERE id = ${draft.id}`);
    world.standings = [stuck(draft, 'issues.standing.act.takeOnOrDrop')];
    await diagnose(draft, {
      recommended: 'merge',
      into: twin.key,
      shares: 'the same ask, in the same words.',
      why: 'it asks what the twin asks',
    });
    const q = await questionOn(draft);
    const done = await answer(q?.id ?? '', { optionId: stewardMergeOptionId(twin.key) });
    expect(done.status, JSON.stringify(done.json)).toBe(200);
  });
});

/**
 * One item and one question per decision a kind of item takes, asked the way the steward asks it.
 * A decision that no fixture builds is a failure of its own, so a new decision cannot be offered
 * without being answered here.
 */
type Fixture = {
  subject: () => Promise<Subject>;
  act: string;
  option: (s: Subject) => Promise<string> | string;
  ask: (s: Subject) => Record<string, unknown>;
  body?: Record<string, unknown>;
};

let seq = 900;
const next = () => (seq += 1);

const FIXTURES: Record<string, Record<string, Fixture>> = {
  issue: {
    open: {
      subject: async () => {
        const draft = await issueAt(next(), 'Open this one', 'draft');
        await completeIssueReadyRecord(world.projectId, world.ownerId, draft.id, next());
        return draft;
      },
      act: 'issues.standing.act.takeOnOrDrop',
      option: () => IDS.open,
      ask: () => ({ recommended: 'open', why: 'its ready record is complete' }),
    },
    keep: {
      subject: async () => {
        const draft = await issueAt(next(), 'Keep this one', 'draft');
        await completeIssueReadyRecord(world.projectId, world.ownerId, draft.id, next());
        return draft;
      },
      act: 'issues.standing.act.takeOnOrDrop',
      option: () => IDS.keep,
      // a prepared draft is asked open (the one it recommends), keep or drop
      ask: () => ({ recommended: 'open', why: 'its ready record is complete' }),
      body: { note: NOTE },
    },
    drop: {
      subject: () => issueAt(next(), 'Drop this one', 'draft'),
      act: 'issues.standing.act.takeOnOrDrop',
      option: () => IDS.drop,
      ask: () => ({ recommended: 'drop', why: 'nothing asks for it' }),
      body: { note: NOTE },
    },
    link: {
      subject: () => issueAt(next(), 'Link this one', 'draft'),
      act: 'issues.standing.act.takeOnOrDrop',
      option: async () => {
        const req = await agreedRequirement(
          'Link the draft to this',
          { scopeIn: ['Link it'], personas: ['Call centre lead'] },
          [{ body: 'The draft is linked.' }],
        );
        linked.set('issue', req.key);
        return stewardLinkOptionId(req.key, 'BC-1');
      },
      ask: () => ({
        recommended: 'link',
        candidates: [{ requirement: linked.get('issue'), bc: 'BC-1' }],
        why: 'the requirement asks for exactly this',
      }),
    },
    requirement: {
      subject: async () => {
        const draft = await issueAt(next(), 'Start a requirement from this', 'draft');
        await createTestFeedback(world.projectId, world.reporterId, next(), [draft.id]);
        return draft;
      },
      act: 'issues.standing.act.takeOnOrDrop',
      option: () => IDS.requirement,
      ask: () => ({ recommended: 'requirement', why: 'the carried feedback asks for it' }),
    },
    merge: {
      subject: () => issueAt(next(), 'Merge this lonely draft', 'draft'),
      act: 'issues.standing.act.takeOnOrDrop',
      option: async () => {
        const twin = await issueAt(next(), 'Merge this lonely draft', 'open');
        merged.set('issue', twin.key);
        return stewardMergeOptionId(twin.key);
      },
      ask: () => ({
        recommended: 'merge',
        into: merged.get('issue'),
        shares: 'the same ask.',
        why: 'it repeats the twin',
      }),
    },
  },
  requirement: {
    merge: {
      subject: () =>
        draftRequirement('Export the call list as CSV', {
          scopeIn: ['Export the call list'],
          personas: ['Coordinator'],
        }),
      act: 'standing.act.proposeR',
      option: async () => {
        const target = await agreedRequirement(
          'Export the call list',
          { scopeIn: ['Export the call list'], personas: ['Call centre lead'] },
          [{ body: 'The call list exports.' }],
        );
        merged.set('requirement', target.key);
        return stewardMergeOptionId(target.key);
      },
      ask: () => ({
        recommended: 'merge',
        into: merged.get('requirement'),
        shares: 'exporting the call list.',
        why: 'it repeats the export',
      }),
    },
    withdraw: {
      subject: async () => {
        const req = await agreedRequirement(
          `Withdrawn edit ${next()}`,
          { scopeIn: ['Notes per call'], personas: ['Call centre lead'] },
          [{ body: 'Each call keeps its notes.' }],
        );
        ok(
          await as('POST', `/requirements/${req.key}/revisions`, {
            baseRevision: 1,
            reason: 'someone started an edit once',
            criteria: [
              { code: 'BC-1', body: 'Each call keeps its notes.' },
              { body: 'Notes are searchable.' },
            ],
          }),
        );
        return req;
      },
      act: 'standing.act.proposeR',
      option: () => IDS.withdraw,
      ask: () => ({ recommended: 'withdraw', why: 'nobody came back to the edit' }),
      body: { note: NOTE },
    },
    keep: {
      subject: () => draftRequirement(`Keep requirement ${next()}`),
      act: 'standing.act.proposeR',
      option: () => IDS.keep,
      ask: () => ({ recommended: 'keep', why: 'it waits for its own standing' }),
      body: { note: NOTE },
    },
    drop: {
      subject: () => draftRequirement(`Drop requirement ${next()}`),
      act: 'standing.act.proposeR',
      option: () => IDS.drop,
      ask: () => ({ recommended: 'drop', why: 'nothing asks for it' }),
      body: { note: NOTE },
    },
  },
  feedback: {
    verify: {
      subject: () => shippedFix(),
      act: 'standing.act.verifyFix',
      option: () => IDS.verify,
      ask: () => ({ recommended: 'verify', why: 'the fix shipped and it works' }),
      // an agent's verify is refused FEEDBACK_EVIDENCE_REQUIRED without what it saw, by the item's own rule
      body: { note: 'Ran the saved board on the shipped build and it saves.' },
    },
    reopen: {
      subject: () => shippedFix(),
      act: 'standing.act.verifyFix',
      option: () => IDS.reopen,
      ask: () => ({ recommended: 'reopen', why: 'the fix does not answer it' }),
      body: { note: NOTE },
    },
    keep: {
      subject: async () => {
        const key = await createTestFeedback(world.projectId, world.reporterId, next());
        return { kind: 'feedback', id: await fbId(key), key };
      },
      act: 'standing.act.triageIt',
      option: () => IDS.keep,
      ask: () => ({ recommended: 'keep', why: 'it waits for its own standing' }),
      body: { note: NOTE },
    },
    drop: {
      subject: async () => {
        const key = await createTestFeedback(world.projectId, world.reporterId, next());
        return { kind: 'feedback', id: await fbId(key), key };
      },
      act: 'standing.act.triageIt',
      option: () => IDS.drop,
      ask: () => ({ recommended: 'drop', why: 'it is not work' }),
      body: { note: NOTE },
    },
  },
};
const merged = new Map<string, string>();
const linked = new Map<string, string>();

/** A feedback item whose fix shipped and nobody has verified. */
async function shippedFix(): Promise<Subject> {
  const carrier = await issueAt(next(), 'Fix the saved board', 'closed');
  const key = await createTestFeedback(world.projectId, world.reporterId, next(), [carrier.id]);
  return { kind: 'feedback', id: await fbId(key), key };
}

describe('every option a steward question offers is answered by an agent', () => {
  for (const [kind, decisions] of Object.entries(STEWARD_DECISIONS_TAKEN)) {
    for (const decision of decisions) {
      const fixture = FIXTURES[kind]?.[decision];
      if (!fixture) {
        // a decision offered with no fixture is answered nowhere here: it fails by name
        it(`${kind}: ${decision}`, () => {
          throw new Error(`no fixture answers ${decision} on a ${kind}: add one to FIXTURES`);
        });
        continue;
      }
      it(`${kind}: ${decision}`, async () => {
        const subject = await fixture.subject();
        world.standings = [stuck(subject, fixture.act)];
        const optionId = await fixture.option(subject);
        const said = await diagnose(subject, fixture.ask(subject));
        const q = await questionOn(subject);
        expect(q, said).toBeDefined();
        const done = await answer(q?.id ?? '', { optionId, ...fixture.body });
        expect([kind, decision, done.status, done.json.code]).toEqual([
          kind,
          decision,
          200,
          undefined,
        ]);
      });
    }
  }
});
