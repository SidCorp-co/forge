// REQ-50 r2 BC-6, ISS-1167, ISS-2096 E7: a lesson is knowledge; a process lesson a step keeps erring on is
// routed to Forge once, never one learned from findings. Real Postgres (`../helpers/lessons-world.ts`).
//
// @direct-test-of packages/core/src/lessons/owed-checks.ts
// @direct-test-of packages/core/src/steward/lessons-checks.ts
// @direct-test-of packages/core/src/steward/lessons-pass.ts

import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { Doc } from '../helpers/ecosystem-world.js';
import { createTestProject, rows } from '../helpers/factories.js';
import {
  approve,
  approved,
  correction,
  lesson,
  numberOf,
  openLessonsWorld,
  pass,
  proposal,
  TEST_ANCHOR,
  w,
} from '../helpers/lessons-world.js';

openLessonsWorld();

describe('a lesson is knowledge: only a step that keeps erring reaches Forge (BC-6, ISS-2096 E7)', () => {
  const area = () => ({ scope: 'area', areaId: w.areaA, itemKind: null, about: 'app' });
  const checkOf = async (id: string) =>
    rows<{ id: string }>(sql`
      SELECT id FROM issues WHERE project_id = ${w.projectId} AND detector_key = ${`lesson-check/${id}`}`);
  const routedOf = async (id: string) =>
    rows<{ project_id: string; title: string; body: string }>(sql`
      SELECT f.project_id, f.title, f.body FROM feedback f JOIN lessons l ON l.routed_feedback_id = f.id
       WHERE l.id = ${id}`);
  const forgeHome = async () => {
    const home = (await createTestProject(w.ownerId)).id;
    await rows(sql`
      INSERT INTO instance_settings (id, forge_home_project_id, revision, updated_by)
      VALUES (1, ${home}, 1, ${w.ownerId})
      ON CONFLICT (id) DO UPDATE SET forge_home_project_id = EXCLUDED.forge_home_project_id`);
    return home;
  };
  const approvedFrom = async (sentence: string, said: string[], scope?: Doc) => {
    await pass({
      proposals: [proposal(sentence, said, scope)],
      review: (i) => ((i.lesson as Doc).sentence === sentence ? approve() : null),
    });
    return numberOf(sentence);
  };

  it('files no "Add a check" draft for an app lesson repeated after approval, nor for one of three corrections (c25)', async () => {
    await forgeHome();
    const n = await approved('Show the ward on the wristband.', area());
    const repeat = await correction('The wristband has no ward again.');
    const tally = await pass({ links: [{ correction: repeat, lesson: n }] });
    expect(tally.checks).toBe(0);
    const view = await lesson(n);
    expect(view.corrections, 'the repeat is kept on its lesson').toHaveLength(3);
    expect(view).toMatchObject({ check_issue_id: null, routed_feedback_id: null });
    expect(await checkOf(view.id as string)).toEqual([]);
    const three = await approvedFrom(
      'Name the bed in every handover.',
      [
        await correction('Bed is missing (1)'),
        await correction('Bed is missing (2)'),
        await correction('Bed is missing (3)'),
      ],
      area(),
    );
    expect(await checkOf((await lesson(three)).id as string)).toEqual([]);
  });

  it('routes a process lesson a step keeps erring on to Forge once, named with its project (c23)', async () => {
    const home = await forgeHome();
    const n = await approved('Judge a contract upgrade against its call sites.');
    const repeat = await correction('The upgrade was judged without its call sites again.');
    const step = 'The contract-upgrade judging step reads no call site.';
    const named = (owed: Doc) => ({
      errors: (owed.corrections as Doc[]).map((c) => c.id),
      step: (owed.number as number) === n ? step : null,
      reason: 'The corrections name the judging step.',
    });
    await pass({ links: [{ correction: repeat, lesson: n }], step: named });
    const view = await lesson(n);
    expect(view.check_issue_id, 'no "Add a check" draft in the project').toBeNull();
    const [routed] = await routedOf(view.id as string);
    expect(routed).toMatchObject({
      project_id: home,
      title: 'A Forge step keeps being corrected: Judge a contract upgrade against its call sites.',
    });
    const [own] = await rows<{ slug: string }>(
      sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`,
    );
    expect(routed?.body).toMatch(
      new RegExp(`^${String(own?.slug)} L-${n}'s corrections name a Forge step`),
    );
    expect(routed?.body).toContain(`/api/projects/${w.projectId}/knowledge/lesson-${n}`);
    expect(routed?.body).toContain(step);
    expect((await pass({ step: named })).checks, 'routed once').toBe(0);
  });

  it("routes nothing for a process lesson learned from judges' and reporters' findings, and counts them (c22, c24)", async () => {
    await forgeHome();
    const said = [
      await correction('Padding is 41px where the mockup says 20px.', { source: 'verdict_failed' }),
      await correction('The title is empty on 35 tiles.', { source: 'verdict_failed' }),
      await correction('A lead cannot see designs in My Task.', { source: 'feedback_triaged' }),
      await correction('An https-less site address is correct by design.', {
        source: 'feedback_declined',
      }),
    ];
    const n = await approvedFrom('Compare every criterion on every surface before judging.', said);
    const tally = await pass({});
    expect(tally).toMatchObject({ checks: 0, findings: 3 });
    expect(await routedOf((await lesson(n)).id as string)).toEqual([]);
  });

  it('classifies an unrouted lesson once and then files it by its record: app files nothing', async () => {
    const n = await approved('Show the keep and kill thresholds on the campaign page.');
    const id = (await lesson(n)).id as string;
    await rows(sql`UPDATE lessons SET about = NULL WHERE id = ${id}`);
    const repeat = await correction('The campaign page hides its thresholds again.');
    const waiting = await pass({ links: [{ correction: repeat, lesson: n }] });
    expect(waiting).toMatchObject({ unclassified: 1, checks: 0 });
    const app = { about: 'app', reason: 'The corrections name a screen of the app.' };
    expect(await pass({ classify: app })).toMatchObject({ unclassified: 0, checks: 0 });
    expect(await lesson(n)).toMatchObject({ about: 'app', check_issue_id: null });
    expect(await pass({}), 'an app lesson is not read again').toMatchObject({ unclassified: 0 });
    expect(await checkOf(id)).toEqual([]);
  });
});

// ISS-1167: whoever drafts a lesson says what it is about; a draft that does not is refused by name
describe('a lesson says what it is about when it is drafted', () => {
  it('proposes no lesson from a group whose answer names no kind, or an unknown one (negative)', async () => {
    const a = [await correction('Missing kind (1)'), await correction('Missing kind (2)')];
    const b = [await correction('Wrong kind (1)'), await correction('Wrong kind (2)')];
    const { about: _none, ...unsaid } = proposal('Say the kind of every lesson.', a);
    const tally = await pass({
      proposals: [unsaid, { ...proposal('Name the screen kind.', b), about: 'screen' }],
    });
    expect(tally).toMatchObject({ proposed: 0, dropped: 2 });
  });

  it('refuses a proposal by name with the valid shape', async () => {
    const said = await correction('An unknown kind.');
    const { proposeLesson } = await import('../../src/lessons/index.js');
    const refused = await proposeLesson({
      projectId: w.projectId,
      actor: { userId: w.stewardId, agency: 'agent' },
      body: {
        sentence: 'Say what a lesson is about.',
        scope: { kind: 'project' },
        about: 'screen' as never,
        anchor: TEST_ANCHOR,
        corrections: [said],
      },
    }).then(
      () => [],
      (err: { refusals?: { code: string; detail?: string }[] }) => err.refusals ?? [],
    );
    expect(refused.map((r) => r.code)).toEqual(['LESSON_ABOUT_INVALID']);
    expect(refused[0]?.detail).toContain('about: app | process');
  });
});
