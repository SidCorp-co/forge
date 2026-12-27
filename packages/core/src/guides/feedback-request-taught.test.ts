// @direct-test-of packages/core/drizzle/migrations/0829_the_feedback_guides_teach_a_resend_key_and_that_a_request_is_agreed_before_it_is_built.sql
// @direct-test-of packages/core/src/feedback/cards.ts
// @direct-test-of packages/core/src/guides/served.ts
// ISS-2096 c7, c9, c27: the triaging agent is taught that a request is agreed before it is built.
import { describe, expect, it } from 'vitest';
import { FEEDBACK_REST_CARDS } from '../feedback/cards.js';
import { seededTeaching } from '../knowledge/teaching-seed.fixture.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { guideRoutes } from './routes.js';

const flat = (s: string) => s.split(/\s+/).join(' ');
const page = (slug: string) => flat(seededTeaching().get(slug)?.body ?? '');
const triage = FEEDBACK_REST_CARDS['POST /api/projects/:id/feedback/:fb/triage'];

describe('a request or idea becomes a draft requirement, a bug an issue (ISS-2096 c7, c9)', () => {
  it('the routing page says which route each takes and that no issue is filed before agreement', () => {
    const p = page('guide-feedback-triage-routing');
    expect(p).toContain(
      'A `change_request` or `idea` asking for what no agreed requirement holds takes `new_requirement`',
    );
    expect(p).toContain('File no issue for it');
    expect(p).toContain('A `bug` takes `issue`.');
  });

  it('the triage card teaches the same where the act is called', () => {
    const said = triage.situations.map((s) => `${s.when} -> ${s.do}`).join('\n');
    expect(said).toMatch(/change_request or an idea.*-> route new_requirement.*file no issue/);
    expect(said).toMatch(/a bug breaking it routes issue/);
  });

  it('the filing page teaches the resend key', () => {
    expect(page('guide-feedback-triage')).toContain('FEEDBACK_SUBMIT_KEY_REUSED');
  });
});

describe('the door map’s feedback.triage opens the triage card (ISS-2096 c27)', () => {
  it('answers the card with its checklist answers and routes', async () => {
    provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });
    const res = await guideRoutes.request('/guides/doors.md?door=feedback.triage');
    expect(res.status).toBe(200);
    const card = await res.text();
    expect(card).toContain('# `POST /api/projects/:id/feedback/:fb/triage`');
    for (const said of ['criterion', 'severity', 'reproduced', 'new_requirement', 'duplicate']) {
      expect(card, said).toContain(said);
    }
  });
});
