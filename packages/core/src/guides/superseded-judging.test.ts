// @direct-test-of packages/core/drizzle/migrations/0926_the_release_and_steward_prompts_are_taught_from_knowledge.sql
import { describe, expect, it } from 'vitest';
import { DISPATCH_GUIDE, QA_GUIDE } from '../../tests/helpers/room-agent-guide.fixture.js';
import { actPrompt } from '../steward/prompts.js';

// @direct-test-of packages/core/drizzle/migrations/0768_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql
// @direct-test-of packages/core/src/steward/prompts.ts
// @direct-test-of packages/core/drizzle/migrations/0822_the_builder_master_and_judge_guides_teach_only_calls_their_doors_accept.sql
//
// ISS-1241 (REQ-48 BC-18, agenfold FB-646): a follow-through judge saw a later landed issue had
// changed a criterion on purpose, wrote so in its own reason, and still recorded a fail, which
// reopened the closed issue. ISS-1240 gave the supersede route and told only the builder. The judge,
// the steward's follow-through and the master each now read what to do, and each sentence is held here.

const flat = (s: string): string => s.split(/\s+/).join(' ');

const NO_REGRESSION =
  'A criterion that no longer holds because a later landed issue changed it on purpose is no regression: record it `skipped`, naming that issue and its criterion, never `fail`';

describe('a criterion a later issue changed on purpose is skipped by its judge and superseded by the master', () => {
  it('the qa guide has the judge skip it naming the later issue, never fail it', () => {
    expect(flat(QA_GUIDE.body)).toContain(NO_REGRESSION);
  });

  it("the steward's follow-through says the same and wakes the master, where it judges a running build", async () => {
    const followthrough = flat(await actPrompt('release_followthrough'));
    expect(followthrough).toContain(NO_REGRESSION);
    expect(followthrough).toContain('wake the master to supersede it');
  });

  it('the dispatch guide has the master supersede it', () => {
    expect(flat(DISPATCH_GUIDE.body)).toContain(
      'A criterion a judge skipped because a later landed issue changed it on purpose is yours to supersede (a skip alone closes nothing; the close wants a pass, a supersede or an `unmet` placement), so no re-judge reopens its issue: `POST /api/issues/:id/criteria/:n/supersede`',
    );
  });
});

// ISS-1807 (ISS-2285 c25): a judge wrote a fail on an issue waiting at release, meaning only to record
// it, and the issue reopened under its dispatcher; the judging guide now says so before the write.
describe('the judging guide says what a fail and a short move before a judge writes one', () => {
  const qa = flat(QA_GUIDE.body);

  it('says a fail reopens at once, awaiting_release included, and when to ask first', () => {
    expect(qa).toContain(
      'A `fail` you record sends an issue past its build back to `reopen` by itself, at once, one at `awaiting_release` included',
    );
    expect(qa).toContain('Write a `fail` the moment a demonstrated harm (rule 4) is seen.');
    expect(qa).toContain(
      'Where your brief tells you to keep issues where they stand, ask your dispatcher before writing it',
    );
  });

  it('offers a short as the record that moves nothing only where it does not reopen', () => {
    expect(qa).toContain(
      'a `short` on an issue at `awaiting_release` records what you saw and moves nothing, holding that release; a `short` on a `closed` issue reopens it as a fail does',
    );
  });
});
