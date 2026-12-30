/**
 * Feedback triage answers its checklist (REQ-34 BC-1, BC-2, BC-6; Feedback lifecycle r14
 * triage-check, Feedback triage r16 check and decide), and loop close reads "is the problem gone?"
 * from the record for a person (r14 loop-check). Through the app's own routes against real Postgres:
 * a triage missing an answer is refused naming each question and recorded as refused; a bug against a
 * criterion is triaged with its three answers; a suggestion's accept meets the same check; and past
 * its window an item is verified by nothing but a person: the record that reads it gone, where its
 * criterion passes on the running build with nothing filed against it since, is written on it for a
 * holder of feedback.approve to answer from (the owner's ruling of 2026-10-14).
 *
 * @direct-test-of packages/core/src/feedback/triage.ts
 * @direct-test-of packages/core/src/feedback/loop-check.ts
 * @direct-test-of packages/core/src/feedback/checklist-routes.ts
 * @direct-test-of packages/core/src/feedback/triage-checklist.ts
 * @direct-test-of packages/core/src/suggestions/propose.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { api, userToken } from '../helpers/api.js';
import type { Doc } from '../helpers/ecosystem-world.js';
import {
  createTestFeedback,
  createTestIssue,
  createTestProject,
  createTestUser,
  truncateAll,
} from '../helpers/factories.js';
import { plantLiveBuild } from '../helpers/live-build.js';
import { agreedRequirement as agreedRequirementIn } from '../helpers/loop-close.js';
import { declareControls } from '../helpers/project-controls.js';

const LIVE = '9999999999999999999999999999999999999999';
const FIXED = '3333333333333333333333333333333333333333';
/** A commit production does not hold; its own sha, since the ancestry answers are cached by commit. */
const UNSHIPPED = '4444444444444444444444444444444444444444';

let projectId: string;
let ownerId: string;
let token: string;
let unplant: (() => void) | null = null;

beforeEach(async () => {
  await truncateAll();
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  token = await userToken(ownerId);
});

afterEach(() => {
  unplant?.();
  unplant = null;
});

const on = (method: 'GET' | 'POST', path: string, body?: unknown) =>
  api(token, method, `/api/projects/${projectId}${path}`, body);

async function ok(r: Promise<{ status: number; body: Doc }>, status?: number): Promise<Doc> {
  const res = await r;
  if (status === undefined) expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  else expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body;
}

async function refused(r: Promise<{ status: number; body: Doc }>): Promise<Doc[]> {
  const res = await r;
  expect(res.status, JSON.stringify(res.body)).toBeGreaterThanOrEqual(400);
  return res.body.error.refusals as Doc[];
}

const agreedRequirement = () => agreedRequirementIn(token, projectId, ownerId);

async function fileBug(title: string, target: Doc = { screen: 'The board' }): Promise<string> {
  return (await ok(on('POST', '/feedback', { kind: 'bug', title, ...target }), 201)).feedback
    .key as string;
}

const statusOf = async (fb: string) => (await ok(on('GET', `/feedback/${fb}`))).feedback.status;

describe('a triage missing an answer is refused naming the question (criterion 1)', () => {
  it('refuses a route with no answers, one refusal per question, and records the refused move', async () => {
    const fb = await fileBug('The filter resets');
    const refusals = await refused(on('POST', `/feedback/${fb}/triage`, { route: 'issue' }));
    expect(refusals.map((r) => [r.code, r.path])).toEqual([
      ['CHECKLIST_INCOMPLETE', '/answers/criterion'],
      ['CHECKLIST_INCOMPLETE', '/answers/severity'],
      ['CHECKLIST_INCOMPLETE', '/answers/reproduced'],
    ]);
    expect(refusals[0]?.detail).toMatch(/^Which business criterion does it violate, or none\?/);
    expect(await statusOf(fb), 'a refused triage leaves the item new').toBe('new');
    const kept = (await db.execute(sql`
      SELECT gate, from_status, to_status FROM kernel_refused_moves
       WHERE entity = 'feedback' AND gate = 'feedback_triage'
    `)) as unknown as Doc[];
    expect(kept).toEqual([{ gate: 'feedback_triage', from_status: 'new', to_status: 'triaged' }]);
  });

  // REQ-66 BC-5 (ISS-695): the triage records the attempt, never a bare yes or no (planted from the
  // record: three triages of forge-dev answered `reproduced` "yes" and two "no")
  it('refuses a reproduction that names no attempt, and takes what was tried and seen', async () => {
    const fb = await fileBug('The filter resets on reload');
    for (const bare of ['yes', 'no', 'Not reproduced.']) {
      const refusals = await refused(
        on('POST', `/feedback/${fb}/triage`, {
          route: 'issue',
          answers: { criterion: 'none', severity: 'low', reproduced: bare },
        }),
      );
      expect(refusals.map((r) => [r.code, r.path])).toEqual([
        ['FEEDBACK_REPRODUCTION_EMPTY', '/answers/reproduced'],
      ]);
      expect(refusals[0]?.detail).toContain('what was tried');
    }
    expect(await statusOf(fb)).toBe('new');
    const out = (
      await ok(
        on('POST', `/feedback/${fb}/triage`, {
          route: 'issue',
          answers: {
            criterion: 'none',
            severity: 'low',
            reproduced:
              'Could not reproduce: reloaded the board ten times on dev.309, filter kept.',
          },
        }),
      )
    ).feedback;
    expect(out.status).toBe('triaged');
  });

  it('names the route as a question when neither the triage nor the short form gives one', async () => {
    const fb = await fileBug('The filter resets again');
    const refusals = await refused(
      on('POST', `/feedback/${fb}/triage`, {
        answers: { criterion: 'none', severity: 'low', reproduced: 'Seen once on dev.220.' },
      }),
    );
    expect(refusals.map((r) => r.path)).toEqual(['/answers/route']);
  });

  it('routes once every answer of the full form is given, recording each answer with its source', async () => {
    const fb = await fileBug('The export drops the last row');
    const out = (
      await ok(
        on('POST', `/feedback/${fb}/triage`, {
          route: 'issue',
          answers: {
            criterion: 'none',
            severity: 'high',
            reproduced: 'Exported 3 rows, got 2, on dev.220.',
          },
        }),
      )
    ).feedback;
    expect(out).toMatchObject({ status: 'triaged', severity: 'high' });
    const [move] = (await db.execute(sql`
      SELECT checklist, checklist_answers FROM kernel_transitions
       WHERE entity = 'feedback' AND to_status = 'triaged'
    `)) as unknown as Doc[];
    expect(move?.checklist).toBe('feedback_triage');
    expect(move?.checklist_answers).toEqual([
      { question: 'kind', value: 'bug', provenance: 'given', source: 'record:kind' },
      {
        question: 'requirement',
        value: 'None',
        provenance: 'given',
        source: 'record:requirementId',
      },
      { question: 'criterion', value: 'none', provenance: 'given', source: 'mover' },
      { question: 'severity', value: 'high', provenance: 'given', source: 'mover' },
      {
        question: 'reproduced',
        value: 'Exported 3 rows, got 2, on dev.220.',
        provenance: 'given',
        source: 'mover',
      },
      { question: 'route', value: 'issue', provenance: 'given', source: 'mover' },
    ]);
  });

  it('refuses a criterion that is not one, by name, before anything is written', async () => {
    const fb = await fileBug('The board forgets its sort');
    const refusals = await refused(
      on('POST', `/feedback/${fb}/triage`, {
        route: 'issue',
        answers: {
          criterion: 'REQ-77 BC-1',
          severity: 'low',
          reproduced: 'Seen twice on the test build.',
        },
      }),
    );
    expect(refusals[0]).toMatchObject({
      code: 'FEEDBACK_CRITERION_INVALID',
      path: '/answers/criterion',
    });
    expect(await statusOf(fb)).toBe('new');
  });

  it('names a criterion of a requirement with no accepted revision as waiting on the accept, not as missing', async () => {
    const draft = (
      await ok(
        on('POST', '/requirements', {
          title: 'Sorting is kept',
          reason: 'the board forgets it',
          criteria: [{ body: 'The board keeps its sort across a reload.' }],
        }),
        201,
      )
    ).key as string;
    const fb = await fileBug('The board forgets its sort, again');
    const [refusal] = await refused(
      on('POST', `/feedback/${fb}/triage`, {
        route: 'issue',
        answers: {
          criterion: `${draft} BC-1`,
          severity: 'low',
          reproduced: 'Seen twice on the test build.',
        },
      }),
    );
    expect(refusal).toMatchObject({
      code: 'FEEDBACK_CRITERION_INVALID',
      path: '/answers/criterion',
    });
    expect(refusal?.detail).toContain(
      `${draft} BC-1 is written on ${draft}, which has no accepted revision`,
    );
    expect(
      refusal?.detail,
      'the criterion exists; saying it does not sends the triager to look for another',
    ).not.toContain('is not a criterion');
    expect(await statusOf(fb)).toBe('new');
  });

  it('serves the checklist the triage is judged by, as the form, the agent input and where it stands', async () => {
    const fb = await fileBug('The board is slow');
    const [read] = (await ok(on('GET', `/feedback/${fb}/checklist`))).checklists as Doc[];
    if (!read) throw new Error('the checklist route served no checklist');
    expect(read.id).toBe('feedback_triage');
    expect((read.form.fields as Doc[]).map((f) => f.name)).toEqual([
      'kind',
      'requirement',
      'criterion',
      'severity',
      'reproduced',
      'route',
    ]);
    expect(Object.keys(read.input.properties).sort()).toEqual([
      'criterion',
      'reproduced',
      'severity',
    ]);
    expect((read.now.gaps as Doc[]).map((g) => g.question)).toEqual([
      'criterion',
      'severity',
      'reproduced',
      'route',
    ]);
  });
});

describe('a bug against an existing criterion is triaged with only its three answers (criterion 2)', () => {
  it('takes the issue route on the criterion’s requirement, and names the criterion on the item', async () => {
    const req = await agreedRequirement();
    const fb = await fileBug('A reload clears my filter');
    const out = (
      await ok(
        on('POST', `/feedback/${fb}/triage`, {
          answers: {
            criterion: `${req} BC-1`,
            severity: 'high',
            reproduced: 'Reload on dev.220 clears it.',
          },
        }),
      )
    ).feedback;
    expect(out.status).toBe('triaged');
    expect(out.route).toMatchObject({ route: 'issue' });
    const [issue] = (await db.execute(sql`
      SELECT i.requirement_id, r.req_seq FROM feedback_route_issues fr
        JOIN issues i ON i.id = fr.issue_id JOIN requirements r ON r.id = i.requirement_id
        JOIN feedback f ON f.id = fr.feedback_id
       WHERE f.project_id = ${projectId} AND f.fb_seq = ${Number(fb.slice(3))}
    `)) as unknown as Doc[];
    expect(`REQ-${issue?.req_seq}`, 'the filed issue delivers the criterion’s requirement').toBe(
      req,
    );
    const [named] = (await db.execute(sql`
      SELECT c.code FROM feedback f JOIN requirement_criteria c ON c.id = f.violated_criterion_id
       WHERE f.project_id = ${projectId} AND f.fb_seq = ${Number(fb.slice(3))}
    `)) as unknown as Doc[];
    expect(named?.code).toBe('BC-1');
    const [move] = (await db.execute(sql`
      SELECT t.checklist_answers FROM kernel_transitions t JOIN feedback f ON f.id = t.entity_id
       WHERE t.entity = 'feedback' AND t.to_status = 'triaged'
         AND f.project_id = ${projectId} AND f.fb_seq = ${Number(fb.slice(3))}
    `)) as unknown as Doc[];
    expect(
      ((move?.checklist_answers ?? []) as Doc[]).find((a) => a.question === 'route'),
      'the triager sent no route: the short form gave it, and it is recorded as derived by that rule',
    ).toEqual({
      question: 'route',
      value: 'issue',
      provenance: 'given',
      source: 'derived:short-form',
    });
  });

  it('refuses another route for it by name, and a criterion of another requirement', async () => {
    const req = await agreedRequirement();
    const fb = await fileBug('A reload clears my filter, again');
    const three = {
      criterion: `${req} BC-1`,
      severity: 'high',
      reproduced: 'Reload on dev.220 clears it.',
    };
    const [wrong] = await refused(
      on('POST', `/feedback/${fb}/triage`, {
        route: 'new_requirement',
        title: 'Filters',
        answers: three,
      }),
    );
    expect(wrong).toMatchObject({ code: 'FEEDBACK_ROUTE_TARGET_MISMATCH', path: '/route' });

    const other = await agreedRequirement();
    const about = await fileBug('The filter is lost', { requirement: other });
    const [misfit] = await refused(on('POST', `/feedback/${about}/triage`, { answers: three }));
    expect(misfit).toMatchObject({ code: 'FEEDBACK_CRITERION_INVALID' });
    expect(misfit?.detail).toContain(`is about ${other}`);
  });
});

describe('a suggestion accept meets the same check (criterion 3)', () => {
  const suggest = async (fb: string, payload: Doc) =>
    (
      await ok(
        on('POST', '/suggestions', {
          kind: 'feedback_triage',
          feedback: fb,
          baseRevision: null,
          payload,
        }),
        201,
      )
    ).suggestion.id as string;

  it('refuses the accept of a proposal with no answers, naming each question, and takes one that answers', async () => {
    const fb = await fileBug('Cards vanish on save');
    const bare = await suggest(fb, { route: 'issue', note: 'the save bug' });
    const refusals = await refused(
      on('POST', `/suggestions/${bare}/accept`, { reason: 'looks right' }),
    );
    expect(refusals.map((r) => r.path)).toEqual([
      '/answers/criterion',
      '/answers/severity',
      '/answers/reproduced',
    ]);
    expect(await statusOf(fb)).toBe('new');

    const answered = await suggest(fb, {
      route: 'issue',
      note: 'the save bug',
      answers: {
        criterion: 'none',
        severity: 'medium',
        reproduced: 'Saved twice on dev.220, both cards gone.',
      },
    });
    await ok(on('POST', `/suggestions/${answered}/accept`, { reason: 'looks right' }));
    expect(await statusOf(fb)).toBe('triaged');
  });

  // ISS-2096 c35 (FB-1808): a proposal whose reproduction its accept would refuse was stored without
  // a word; it is warned when written, and an honest limit beside an attempt is no such answer
  it('warns a proposal whose reproduction names no attempt, quoting the words, and accepts one naming a limit', async () => {
    const fb = await fileBug('Boxes refuse ios');
    const written = await ok(
      on('POST', '/suggestions', {
        kind: 'feedback_triage',
        feedback: fb,
        baseRevision: null,
        payload: {
          route: 'issue',
          note: 'ios boxes',
          answers: { criterion: 'none', severity: 'medium', reproduced: 'Not tried.' },
        },
      }),
      201,
    );
    expect(written.warnings).toEqual([
      expect.objectContaining({
        code: 'FEEDBACK_REPRODUCTION_EMPTY',
        path: '/payload/answers/reproduced',
        detail: expect.stringMatching(/^It says "Not tried"/),
      }),
    ]);
    const [atAccept] = await refused(
      on('POST', `/suggestions/${written.suggestion.id}/accept`, { reason: 'looks right' }),
    );
    expect(atAccept).toMatchObject({ code: 'FEEDBACK_REPRODUCTION_EMPTY' });
    expect(atAccept?.detail).toContain('"Not tried"');

    const honest = await ok(
      on('POST', '/suggestions', {
        kind: 'feedback_triage',
        feedback: fb,
        baseRevision: null,
        payload: {
          route: 'issue',
          note: 'ios boxes, with its limit',
          answers: {
            criterion: 'none',
            severity: 'medium',
            reproduced:
              "Asked for a box with mode ios (POST boxes): refused 409 BOX_MODE_UNAVAILABLE. Not tried: installing SidPeak's simulator build on a Mac; this run had no Mac to use.",
          },
        },
      }),
      201,
    );
    expect(honest.warnings).toBeUndefined();
    await ok(on('POST', `/suggestions/${honest.suggestion.id}/accept`, { reason: 'looks right' }));
    expect(await statusOf(fb)).toBe('triaged');
  });
});

describe('loop close reads the record for a person (criterion 4)', () => {
  // the window and the record are a strict project's: outside strict the ship is the verify (D5)
  beforeEach(async () => {
    await declareControls(projectId, ownerId, { gates: { profile: 'strict' } });
  });

  /** A bug routed to a closed issue that traces BC-1 of an agreed requirement, naming BC-1 violated. */
  async function resolvedAgainstBc1(seq: number) {
    const req = await agreedRequirement();
    const { id: issueId, key } = await createTestIssue(projectId, ownerId, seq, {
      status: 'closed',
      createdAt: new Date(),
      mergedAt: new Date(),
    });
    await ok(on('POST', `/requirements/${req}/issues`, { issue: `ISS-${seq}` }));
    await ok(
      api(token, 'POST', `/api/issues/${issueId}/criteria/traces`, {
        codes: ['BC-1'],
        deliveredIn: 'packages/app/src/reminders.ts:remind',
      }),
    );
    const fbId = await feedbackIdOf(await createTestFeedback(projectId, ownerId, seq, [issueId]));
    await db.execute(sql`
      UPDATE feedback SET violated_criterion_id = (
        SELECT c.id FROM requirement_criteria c JOIN requirements r ON r.id = c.requirement_id
         WHERE r.project_id = ${projectId} AND r.req_seq = ${Number(req.slice(4))} AND c.code = 'BC-1')
       WHERE id = ${fbId}
    `);
    return { req, issueId, key, fbId, fb: `FB-${seq}` };
  }

  const feedbackIdOf = async (fb: string) =>
    (
      (await db.execute(sql`
      SELECT id FROM feedback WHERE project_id = ${projectId} AND fb_seq = ${Number(fb.slice(3))}
    `)) as unknown as { id: string }[]
    )[0]?.id as string;

  const pass = (issueId: string, sha = FIXED) =>
    ok(
      api(token, 'POST', `/api/issues/${issueId}/verdicts`, {
        criterion: 1,
        verdict: 'pass',
        reason: 'pass on the running build',
        identity: { kind: 'commit', sha },
        evidence: ['shot.png'],
      }),
    );

  /** Seen resolved by one sweep, then aged past its window; the caller runs the sweep that reads the record. */
  async function agedPastWindow(fbId: string) {
    const { sweepResolvedFeedback } = await import('../../src/feedback/index.js');
    await sweepResolvedFeedback();
    await db.execute(
      sql`UPDATE feedback SET resolved_seen_at = now() - interval '8 days' WHERE id = ${fbId}`,
    );
    return sweepResolvedFeedback;
  }

  const pastWindow = async (fbId: string) => (await agedPastWindow(fbId))();

  it('verifies nothing where the violated criterion passes: it writes that reading for a person, who verifies', async () => {
    unplant = plantLiveBuild(LIVE, { [FIXED]: true });
    const { req, issueId, fbId, fb } = await resolvedAgainstBc1(41);
    await pass(issueId);
    const swept = await pastWindow(fbId);
    expect(swept, 'Feedback triage r16: nothing verifies an item by itself').toMatchObject({
      verified: 0,
      held: 1,
      noted: 1,
    });
    const out = (await ok(on('GET', `/feedback/${fb}`))).feedback;
    expect(out.status, 'Feedback triage r16: nothing verifies an item by itself').toBe('triaged');
    expect(out.verifyHeld.why).toMatch(
      new RegExp(
        `^the record reads it gone: ${req} BC-1 passes on the running build, and nothing was filed against it since \\d{4}-\\d{2}-\\d{2}\\.$`,
      ),
    );
    const verified = (await ok(on('POST', `/feedback/${fb}/verify`, {}))).feedback;
    expect(verified.status).toBe('verified');
    expect(verified.verified).toMatchObject({ how: 'person', by: ownerId });
  });

  // REQ-66 BC-8 (ISS-695): the release that ships the fix asks the reporter by itself, and what it
  // shows is the record's evidence, not only the release note's words
  it('asks the reporter to confirm by itself when the fix ships, with the verdict and its clip', async () => {
    unplant = plantLiveBuild(LIVE, { [FIXED]: true });
    const { req, issueId, fbId, fb } = await resolvedAgainstBc1(44);
    const [clip] = (await db.execute(sql`
      INSERT INTO issue_attachments (issue_id, uploader_id, name, path, mime, size)
      VALUES (${issueId}, ${ownerId}, 'bc1.webm', ${`issues/${issueId}/bc1.webm`}, 'video/webm', 10)
      RETURNING id
    `)) as unknown as { id: string }[];
    await ok(
      api(token, 'POST', `/api/issues/${issueId}/verdicts`, {
        criterion: 1,
        verdict: 'pass',
        reason: 'pass on the running build',
        identity: { kind: 'commit', sha: FIXED },
        evidence: ['bc1.webm'],
      }),
    );
    const shown = (await ok(on('GET', `/feedback/${fb}`))).feedback;
    expect(shown.shipEvidence).toMatchObject({
      criterion: `${req} BC-1`,
      verdict: 'passing',
      clip: { name: 'bc1.webm', url: `/api/attachments/${clip?.id}/download` },
    });

    const { consumerOf } = await import('../../src/outbox/consumers.js');
    if (!consumerOf('release.shipped', 'notify-feedback')) {
      const { registerFeedbackNotifications } = await import(
        '../../src/notifications/notify-feedback.js'
      );
      registerFeedbackNotifications();
    }
    await consumerOf('release.shipped', 'notify-feedback')?.handle(
      { projectId, runId: randomUUID(), version: '0.2.0', issueIds: [issueId] },
      { eventId: randomUUID() } as never,
    );
    const [asked] = (await db.execute(sql`
      SELECT body, resolution_key FROM notifications
       WHERE project_id = ${projectId} AND type = 'feedback_shipped'
    `)) as unknown as { body: string; resolution_key: string | null }[];
    expect(asked?.resolution_key, 'the notice is the verify ask, cleared by the verify').toBe(
      `feedback-verify:${fbId}`,
    );
    expect(asked?.body).toContain(`${req} BC-1 · passing`);
    expect(asked?.body).toContain('clip · bc1.webm');
    expect(asked?.body, 'ISS-857: no canned confirm-or-reopen ask').not.toMatch(/confirm|reopen/i);
  });

  it('leaves it resolved for a person where the criterion is not proven on the running build', async () => {
    unplant = plantLiveBuild(LIVE, { [UNSHIPPED]: false });
    const { issueId, fbId, fb } = await resolvedAgainstBc1(42);
    await pass(issueId, UNSHIPPED);
    expect(await pastWindow(fbId)).toMatchObject({ verified: 0, held: 1 });
    expect(await statusOf(fb)).toBe('triaged');
  });

  it('leaves it resolved where feedback about the requirement arrived since, or no criterion was named', async () => {
    unplant = plantLiveBuild(LIVE, { [FIXED]: true });
    const { req, issueId, fbId, fb } = await resolvedAgainstBc1(43);
    await pass(issueId);
    const sweepResolvedFeedback = await agedPastWindow(fbId);
    await fileBug('The filter is gone again', { requirement: req });
    expect(await sweepResolvedFeedback()).toMatchObject({ verified: 0, held: 1 });
    expect(await statusOf(fb)).toBe('triaged');

    const plain = await createTestIssue(projectId, ownerId, 60, {
      status: 'closed',
      createdAt: new Date(),
      mergedAt: new Date(),
    });
    const unnamed = await feedbackIdOf(
      await createTestFeedback(projectId, ownerId, 60, [plain.id]),
    );
    expect((await pastWindow(unnamed)).verified).toBe(0);
    expect(await statusOf('FB-60')).toBe('triaged');
  });
});
