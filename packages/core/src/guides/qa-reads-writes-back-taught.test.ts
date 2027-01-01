// @direct-test-of packages/core/drizzle/migrations/0900_the_judging_guide_reads_its_writes_back_before_it_reports.sql
// @direct-test-of packages/core/drizzle/migrations/0905_the_judging_guide_reads_writes_whole_from_both_doors.sql
// @direct-test-of packages/core/drizzle/migrations/0933_the_judging_guide_reads_requirement_verdicts_back_from_its_standing.sql
// @direct-test-of packages/core/drizzle/migrations/1004_the_judging_guide_names_the_upload_a_verdict_at_a_requirement_cites.sql
// ISS-2351 c1, c2 (FB-1742): a judging run reported verdict ids and files it never wrote. The qa guide
// tells it to read each verdict and attachment back by id in one call before it reports, and names it.
import { describe, expect, it } from 'vitest';
import { seededTeaching } from '../knowledge/teaching-seed.fixture.js';

const flat = (slug: string) => (seededTeaching().get(slug)?.body ?? '').split(/\s+/).join(' ');

describe('the qa guide has a judge read its writes back before it reports (ISS-2351)', () => {
  it('names the one call that reads a run’s verdicts and attachments by run', () => {
    const qa = flat('guide-qa');
    expect(qa).toContain('`GET /api/projects/:id/runs/standing/<your run id>` answers `writes`');
    expect(qa).toContain('every verdict your run recorded');
    expect(qa).toContain(
      'every attachment its verdicts cite or that was uploaded on its issues while it ran',
    );
  });
  it('reports only what the read returned, by id, and says what the close flags', () => {
    const qa = flat('guide-qa');
    expect(qa).toContain(
      'Report each verdict and attachment by the id that read returned, and only those',
    );
    expect(qa).toContain('a verdict id or file the read did not return was not written');
    expect(qa).toContain('`reportUnheld`, a flag for the master, never a refusal');
    expect(qa, 'the done line names the read, not only the verdict').toContain(
      'its verdict, the id the read returned for it',
    );
  });
  // ISS-2364 c2 (FB-1777): gwork's judge printed the head of the standing, saw no writes, and fell back
  it('says writes lead the answer, hold both verdict doors, and are read whole, never from a cut', () => {
    const qa = flat('guide-qa');
    expect(qa).toContain('answers `writes` first, ahead of the run');
    expect(qa).toContain(
      'recorded through `POST /api/issues/:id/verdicts` or a release’s `roster-judgement`',
    );
    expect(qa).toContain('read its `writes` key whole');
    expect(qa).toContain('a cut that shows no `writes` has not read them');
  });
  // ISS-2381 c3 (FB-1822): a requirement judge read writes.verdicts empty and confirmed each requirement's list
  it('reads requirement verdicts back in the same standing, never from each requirement’s list', () => {
    const qa = flat('guide-qa');
    expect(qa).toContain(
      'every verdict it recorded at a requirement through `POST /api/projects/:id/requirements/:req/verdicts` (`id`, `requirement`, `criterion` by its code, `verdict`)',
    );
    expect(qa).toContain('That one read covers both kinds of verdict');
    expect(qa).toContain("never read each requirement's verdict list to confirm your own writes");
  });
  // ISS-2396 c7 (FB-1711): a judge at a requirement had nowhere to put its screenshots
  it('names the upload a verdict at a requirement cites, and the refusal of one it does not keep', () => {
    const qa = flat('guide-qa');
    expect(qa).toContain(
      'upload each file to that note (`POST /api/comments/:commentId/attachments`',
    );
    expect(qa).toContain('refused `REQUIREMENT_VERDICT_EVIDENCE_UNHELD`');
  });
});
