// @direct-test-of packages/core/src/schedules/cards.ts
// ISS-2328 (FB-1624): the card and the guide called creating a schedule the master's act while the
// door asked project.admin of everyone, so a master was sent to a door that refused it.
import { describe, expect, it } from 'vitest';
import { guideAsRead } from '../../tests/helpers/room-agent-guide.fixture.js';
import { SCHEDULE_REST_CARDS } from '../schedules/cards.js';

const flat = (s: string) => s.split(/\s+/).join(' ');
const card = (door: keyof typeof SCHEDULE_REST_CARDS) => {
  const { situations, practice } = SCHEDULE_REST_CARDS[door];
  return flat([...situations.map((s) => `${s.when}: ${s.do}`), ...practice].join(' '));
};

const HOLDERS = 'the admin role, a grant naming it, or an org owner or admin';

describe('who may make a schedule is taught for each kind (ISS-2328)', () => {
  it('the create card: the master makes script schedules outside strict, admin makes the rest', () => {
    const text = card('POST /api/schedules');
    expect(text).toContain(
      'outside strict the project’s master creates a script schedule; under strict it needs project.admin',
    );
    expect(text).toContain(
      'status_report, prompt, daily_review, cleanup and every other kind need project.admin',
    );
    expect(text).toContain(HOLDERS);
  });

  it('the change card: another account’s schedule and a change of kind need project.admin', () => {
    const text = card('PUT /api/schedules/:id');
    expect(text).toContain('a schedule another account owns');
    expect(text).toContain('needs project.admin');
    expect(text).toContain('turning it into another kind asks what creating that kind asks');
    expect(text).toContain(HOLDERS);
  });

  it('guide script-schedules says both cases', () => {
    const text = flat(guideAsRead('script-schedules')?.body ?? '');
    expect(text).toContain("Outside strict the project's master creates it");
    expect(text).toContain('under strict it needs `project.admin`');
    expect(text).toContain(HOLDERS);
    expect(text).toContain('`prompt`, `daily_review`, `cleanup`, `status_report`');
    expect(text).not.toContain("as the project's master: the save");
  });

  it('card and guide: naming project secrets takes project.admin', () => {
    expect(card('POST /api/schedules')).toContain(
      'naming project secrets in ops.secrets, which every ops.calls does, needs project.admin',
    );
    expect(flat(guideAsRead('script-schedules')?.body ?? '')).toContain(
      'Naming project secrets in `ops.secrets`, which every `ops.calls` does, needs `project.admin`',
    );
  });
});
