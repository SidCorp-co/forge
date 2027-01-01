// @direct-test-of packages/core/drizzle/migrations/0964_the_guides_say_a_release_closes_over_a_skip_and_an_open_question_keeps_an_issue_open.sql
// @direct-test-of packages/core/drizzle/migrations/0991_the_guides_read_a_pass_before_a_reopen_as_the_verdict_door_and_the_close_do.sql
// @direct-test-of packages/core/src/release-batch/cards.ts
// @direct-test-of packages/core/src/issues/criteria/probe-rules.ts
// ISS-2093 c12, c30, c32 (FB-1679, FB-1817; sid-growth ISS-210, Proxy ISS-31): what a close reads.
import { describe, expect, it } from 'vitest';
import { DISPATCH_GUIDE, guideAsRead } from '../../tests/helpers/room-agent-guide.fixture.js';
import { everyCard } from '../mcp/card-ledger.js';

const flat = (s: string): string => s.split(/\s+/).join(' ');
const guide = (slug: string): string => flat(guideAsRead(slug)?.body ?? '');
const card = (id: string): string => {
  const served = everyCard().find((c) => c.id === id);
  if (!served) throw new Error(`no card is served for ${id}`);
  const situations = served.situations.flatMap((s) => [s.when, s.do, s.watch ?? '']);
  return flat([served.purpose, ...situations, ...served.practice].join(' '));
};

describe('the judging guide says what a close reads (ISS-2093 c32)', () => {
  const qa = guide('qa');

  it('drops the sentence that a skip keeps an issue open, from the guide and its held-to page', () => {
    expect(qa).not.toContain('a skip alone never lets the issue close');
    expect(qa).not.toContain('a close wants a `pass` on every live criterion');
    expect(qa).not.toContain('no close passes over it');
    expect(flat(DISPATCH_GUIDE.body)).not.toContain('a skip alone closes nothing');
  });

  it('says what holds a close, and names the reopened case as the one that asks a pass', () => {
    expect(qa).toContain(
      'A skip holds no close: the release that ships an issue closes it, and only a newest verdict of `fail` or `short`, an open question on the issue, or a wait still pending on it keeps it open.',
    );
    expect(qa).toContain(
      'The one case where a close asks a pass is an issue reopened with nothing landed since: it closes once each live criterion holds one, a pass recorded before the reopen included, and a skip over that pass is refused. Once something lands after the reopen, a pass recorded before it is stale: a skip over it is taken, and the close waits on a new verdict.',
    );
    expect(qa).toContain(
      'a release closes the issues it carries over a skip as over an unjudged criterion',
    );
  });

  it('says the roster judgement comes after the ship and an open question, never a decision, keeps an issue open', () => {
    expect(qa).toContain(
      'The judgement comes after the ship: the release has already closed the issues it carried, so a skip in it finds its issue closed and holds nothing',
    );
    expect(qa).toContain(
      "To keep an issue open for a person's check, its holder asks an open question on the issue (`POST /api/questions`) before the release finishes; a decision holds nothing.",
    );
  });

  it('the roster-judgement card says the same', () => {
    const roster = card('POST /api/projects/:projectId/releases/:version/roster-judgement');
    expect(roster).toContain(
      'It comes after the ship: the release has already closed its issues, so a skip finds its issue closed and holds nothing',
    );
    expect(roster).toContain('an issue must stay open for a person’s check');
    expect(roster).toContain(
      'ask an open question on it (POST /api/questions) before the release finishes',
    );
    expect(roster).toContain('a decision holds nothing');
  });
});

describe('what a master reads before recording a release says what the record does (ISS-2093 c30)', () => {
  it('the three-marks passage names every issue closed, an unjudged criterion included, a fail first, and a decision holding nothing', () => {
    const lifecycle = guide('pipeline-and-issue-lifecycle');
    const marks = lifecycle.slice(lifecycle.indexOf('**Three marks, kept apart.**'));
    expect(marks).toContain(
      "A release record (`POST /api/projects/:id/release-records`) or a release run's finish closes every issue it names, one with a criterion nobody judged included",
    );
    expect(marks).toContain(
      'A criterion seen failing on production is first posted as a failing verdict (`POST /api/issues/:id/verdicts`): the release is still recorded, and that issue stays at `awaiting_release`',
    );
    expect(marks).toContain("A decision, or the release's account, holds nothing.");
  });

  it('the release-records card says the same', () => {
    const records = card('POST /api/projects/:projectId/release-records');
    expect(records).toContain(
      'It closes every issue it names, one with a criterion nobody judged included (named under notJudged)',
    );
    expect(records).toContain('a criterion was seen failing on production');
    expect(records).toContain(
      'post it as a fail first (POST /api/issues/:id/verdicts), then record: the release is still recorded, and that issue stays at awaiting_release',
    );
    expect(records).toContain('a decision or the release account holds nothing');
  });
});

describe('the proving and judging guides name the ops reading an observable verdict may rest on (ISS-2093 c12)', () => {
  it('gives its shape, its build, and the refusals around it', () => {
    const prove = guide('issue-flow');
    expect(prove).toContain(
      "`{ kind: 'ops', ops: { reader, readAt, read: 'pod' | 'log', target, answer, build } }`",
    );
    expect(prove).toContain('one of another build is refused `VERDICT_PROBE_OPS_BUILD`');
    expect(prove).toContain('a reading told only in `reason` or `evidence` is prose, not a record');
    expect(prove).toContain('with no probe or ops reading sent and no probe kept is refused');
    expect(guide('qa')).toContain('or the forge-ops reading it rests on');
  });
});

describe('the no-release record card says what holds the issue next, before the call (ISS-2279 c52, FB-1502)', () => {
  const text = card('POST /api/projects/:projectId/shipped-in-records');

  it('names the person’s wait an ended release named as kept, and the next automatic release otherwise', () => {
    expect(text).toContain('keeps a person’s wait an ended release named');
    expect(text).toContain('no automatic or scheduled release cuts it until they act');
    expect(text).toContain('with no such wait the next automatic release takes it');
  });
});
