import { describe, expect, it } from 'vitest';
import { SUPPORT_REST_CARDS } from './rest-cards.js';

// ISS-1568 c2 (judge k923): the card says master-posts holds only until a member writes in
describe('the master-posts card', () => {
  const card = JSON.stringify(SUPPORT_REST_CARDS['POST /api/projects/:id/support/master-posts']);
  it('names the operations-room thread as refused once a member wrote in, and master-tells as the way', () => {
    expect(card).toContain('your project’s own thread of an operations room included');
    expect(card).toContain(
      'master-posts is a team-only report that holds only until a member writes in',
    );
    expect(card).toContain('master-tells is how anything a member reads is told');
  });
});
