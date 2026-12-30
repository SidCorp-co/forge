// ISS-2096 c23, c30, c31 (FB-1722, FB-1802, L-448): only a named Forge step is filed, once; a replaced
// draft is no error. The step judge is the test's own answer, as the model would give it.
//
// @direct-test-of packages/core/src/steward/lessons-checks.ts
// @direct-test-of packages/core/src/steward/lessons-step.ts
// @direct-test-of packages/core/src/lessons/owed-checks.ts

import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { Doc } from '../helpers/ecosystem-world.js';
import { createTestProject, rows } from '../helpers/factories.js';
import {
  approve,
  correction,
  openLessonsWorld,
  ownProject,
  pass,
  proposal,
  w,
} from '../helpers/lessons-world.js';

openLessonsWorld();

type Said = [source: string, reason: string];
type Reading = { errors: string[]; step: string | null; reason: string };

const forgeHome = async () => {
  const home = (await createTestProject(w.ownerId)).id;
  await rows(sql`
    INSERT INTO instance_settings (id, forge_home_project_id, revision, updated_by)
    VALUES (1, ${home}, 1, ${w.ownerId})
    ON CONFLICT (id) DO UPDATE SET forge_home_project_id = EXCLUDED.forge_home_project_id`);
  return home;
};

async function approvedIn(project: string, sentence: string, said: Said[]) {
  const ids: string[] = [];
  for (const [source, reason] of said) ids.push(await correction(reason, { project, source }));
  await pass({ project, proposals: [proposal(sentence, ids)], review: () => approve() });
  const [row] = await rows<{ id: string; number: number }>(
    sql`SELECT id, number FROM lessons WHERE project_id = ${project} AND sentence = ${sentence}`,
  );
  if (!row) throw new Error(`no lesson reads "${sentence}"`);
  return { ...row, said: ids };
}

const routedOf = async (lessonId: string) =>
  rows<{ title: string; body: string; where_seen: string | null }>(sql`
    SELECT f.title, f.body, f.where_seen FROM feedback f JOIN lessons l ON l.routed_feedback_id = f.id
     WHERE l.id = ${lessonId}`);

const reading =
  (step: string | null, asked: number[] = [], notErrors: string[] = []) =>
  (owed: Doc): Reading => {
    asked.push(owed.number as number);
    const counted = (owed.corrections as { id: string }[]).map((c) => c.id);
    return {
      errors: counted.filter((id) => !notErrors.includes(id)),
      step,
      reason: step
        ? 'The corrections name a Forge step at fault.'
        : "They correct an agent's own judgement.",
    };
  };

describe('a lesson is knowledge: only a Forge step that still needs changing is filed (c31, L-448)', () => {
  it('files nothing for the lessons behind FB-1728, FB-1779 and FB-1786, and reads each once', async () => {
    await forgeHome();
    const { id: project } = await ownProject();
    const lessons = [
      await approvedIn(
        project,
        'Run the comment-budget check and lint on edited files before the full batch gate.',
        [
          [
            'self_audit',
            "A master's audit of its own output failed: one_gate (the budget checker ran last, after a full gate).",
          ],
          [
            'self_audit',
            "A master's audit of its own output failed: one_gate (the gate went red on my own comment trims).",
          ],
          [
            'self_audit',
            "A master's audit of its own output failed: one_gate (the batch gate ran three times).",
          ],
        ],
      ),
      await approvedIn(
        project,
        'Before recording a verdict, verify every reported count and observation time.',
        [
          [
            'self_audit',
            "A steward's audit of its own output failed: state_true (ten conversations counted where the evidence lists eleven).",
          ],
          [
            'self_audit',
            "A steward's audit of its own output failed: claims_checked (a red case credited to the wrong rule).",
          ],
          [
            'self_audit',
            "A steward's audit of its own output failed: state_true (the observation time was read off the wrong run).",
          ],
        ],
      ),
      await approvedIn(project, 'Before starting work on a request, acknowledge receiving it.', [
        [
          'chat',
          'The assistant should have reported when it received the request to fix the table title.',
        ],
        [
          'self_audit',
          "A steward's audit of its own output failed: read_first (FB-118 was re-read only after code reading).",
        ],
        [
          'self_audit',
          "A steward's audit of its own output failed: read_before_write (the second send went out without a fresh read).",
        ],
      ]),
    ];
    const asked: number[] = [];
    const tally = await pass({ project, step: reading(null, asked) });
    expect(tally).toMatchObject({ checks: 0, knowledge: 3 });
    for (const l of lessons)
      expect(await routedOf(l.id), `L-${l.number} files nothing`).toEqual([]);
    expect(asked.sort()).toEqual(lessons.map((l) => l.number).sort());
    const again = await pass({ project, step: reading(null, asked) });
    expect(again).toMatchObject({ checks: 0, knowledge: 0 });
    expect(asked, 'a lesson read once is not read again until a new correction').toHaveLength(3);
  });

  it('files one item naming the step a lesson names, and a second pass files no other (c31, c23)', async () => {
    await forgeHome();
    const { id: project } = await ownProject();
    const step = 'The feedback triage revise card gives no type for diagnosis.recording.';
    const l = await approvedIn(project, 'Read the revise card before sending a triage revise.', [
      [
        'self_audit',
        'The revise card does not give the type of diagnosis.recording; it was learned from refusals.',
      ],
      ['room', 'The triage revise was refused three times for a field its card never names.'],
      [
        'suggestion_rejected',
        'The revise body guessed diagnosis.recording as text; the card says nothing.',
      ],
      ['verdict_failed', 'Padding is 41px where the mockup says 20px.'],
    ]);
    const asked: number[] = [];
    expect(await pass({ project, step: reading(step, asked) })).toMatchObject({
      checks: 1,
      findings: 1,
    });
    const [routed] = await routedOf(l.id);
    expect(routed?.title).toBe(
      'A Forge step keeps being corrected: Read the revise card before sending a triage revise.',
    );
    expect(routed?.where_seen).toBe(step);
    expect(routed?.body).toContain(step);
    expect(routed?.body, "the judge's finding is no correction of the step").not.toContain('41px');
    expect(await pass({ project, step: reading(step, asked) })).toMatchObject({ checks: 0 });
    expect(asked).toHaveLength(1);
  });

  it('reads a lesson kept as knowledge again once a new correction repeats it', async () => {
    await forgeHome();
    const { id: project } = await ownProject();
    const l = await approvedIn(project, 'Name the door a refusal came from.', [
      ['room', 'The reply named no door (1).'],
      ['room', 'The reply named no door (2).'],
      ['room', 'The reply named no door (3).'],
    ]);
    const asked: number[] = [];
    await pass({ project, step: reading(null, asked) });
    const repeat = await correction('The reply named no door again.', { project, source: 'room' });
    await pass({
      project,
      links: [{ correction: repeat, lesson: l.number }],
      step: reading(null, asked),
    });
    expect(asked).toEqual([l.number, l.number]);
  });
});

describe('a draft turned down only for its newer version is no error of the step (c30, FB-1722)', () => {
  const wrong: Said = [
    'suggestion_rejected',
    'Answering then closing is wrong for the later list: FB-79 would read done; the draft also names ISS-626, a Beta key (ISS-125 on dev).',
  ];
  const audit: Said = [
    'self_audit',
    "A steward's audit of its own output failed: claims_checked (7.7:1 was the hovered button, not the zoomed state).",
  ];
  const step = 'The steward triage step drafts a route without re-reading the item.';

  it('files nothing where the third correction only says a newer version replaces the draft', async () => {
    await forgeHome();
    const { id: project } = await ownProject();
    const replaced: Said = [
      'suggestion_rejected',
      'Replaced by version a353dc5a: this one records no live check; the new one adds the source check, its cause and attachments.',
    ];
    const l = await approvedIn(
      project,
      'Before sending a conclusion, re-read the item it is about.',
      [wrong, replaced, audit],
    );
    const notErrors = [l.said[1] as string];
    expect(await pass({ project, step: reading(step, [], notErrors) })).toMatchObject({
      checks: 0,
      knowledge: 1,
    });
    expect(await routedOf(l.id)).toEqual([]);
  });

  it('still files one where the replacement is named beside an error', async () => {
    await forgeHome();
    const { id: project } = await ownProject();
    const named: Said = [
      'suggestion_rejected',
      'Replaced by version a353dc5a: this one routed the item to the wrong requirement.',
    ];
    const l = await approvedIn(project, 'Before sending a triage, re-read the item it routes.', [
      wrong,
      named,
      audit,
    ]);
    expect(await pass({ project, step: reading(step) })).toMatchObject({ checks: 1 });
    expect(await routedOf(l.id)).toHaveLength(1);
  });
});
