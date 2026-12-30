// @direct-test-of packages/core/src/requirements/cards.ts
import { describe, expect, it } from 'vitest';
import { REQUIREMENT_REST_CARDS } from './cards.js';

// FB-1658 (ISS-2276 c53): a judge that sent its declared run read its own run's session back as the
// master's; the requirement verdict door's card names which id reads back as what.
describe('the requirement verdict card', () => {
  it('says the list reads back `run` as the run sent and `runSession` as its session', () => {
    const card = REQUIREMENT_REST_CARDS['POST /api/projects/:id/requirements/:req/verdicts'];
    const practice = card.practice.join(' ');
    expect(practice).toContain('`run` as the run id you sent');
    expect(practice).toContain('`runSession` as that run’s own agent session');
  });
});
