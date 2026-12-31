// @direct-test-of packages/core/drizzle/migrations/0966_the_guides_name_the_fields_read_judge_exec_series_below_and_the_accepted_missed_close.sql
// ISS-2095 c61, c15 and ISS-2276 c22-c26: what the judging, monitoring, landing and lifecycle guides teach.
import { MONITORING_RULE_KINDS } from '@forge/contracts/monitoring';
import { describe, expect, it } from 'vitest';
import { seededTeaching } from '../knowledge/teaching-seed.fixture.js';

const flat = (s: string): string => s.split(/\s+/).join(' ');
const body = (slug: string): string => {
  const entry = seededTeaching().get(slug);
  if (!entry) throw new Error(`the seed holds no text ${slug}`);
  return flat(entry.body);
};

describe('the judging guide names the fields read and judge-exec (ISS-2095 c61)', () => {
  const qa = body('guide-qa');

  it('asks first what a secret holds, with fields=true, which answers no value', () => {
    expect(qa).toContain('secrets?actor=<actor>&fields=true');
    expect(qa).toContain('answers the name and length of each of its fields, and no value');
  });

  it('names judge-login and judge-exec ahead of reading the value', () => {
    expect(qa).toContain('`forge-runner judge-exec <profile> --actor <actor> -- <command>`');
    expect(qa.indexOf('judge-exec')).toBeLessThan(qa.indexOf('Read the value itself only'));
  });
});

describe('the monitoring guide lists every rule kind core takes (ISS-2095 c15)', () => {
  it('names each kind, series_below and the memory and CPU kinds included', () => {
    const monitoring = body('guide-monitoring');
    for (const kind of MONITORING_RULE_KINDS) expect(monitoring, kind).toContain(`\`${kind}\``);
  });
});

describe('the landing guide and the statuses page teach the accepted-missed close (ISS-2276 c22-c26)', () => {
  for (const slug of ['guide-issue-flow-land', 'guide-pipeline-and-issue-lifecycle-statuses']) {
    it(`${slug} names the entry, its reason and the refusal without one`, () => {
      const text = body(slug);
      expect(text).toContain('"to": "accepted_missed", "reason": "<why the miss is accepted>"');
      expect(text).toContain('"timingPassedAt": "<ISO time');
      expect(text).toContain('CLOSE_ACCEPTED_MISSED_REASON_REQUIRED');
      expect(text).toContain('accepted-missed, never met');
    });
  }
});
