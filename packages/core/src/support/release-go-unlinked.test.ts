/**
 * ISS-1489 round 3: where the owner's chat account is linked to no Forge account the door keeps his go
 * and decides nothing (`kept-answers.ts:ownerSetupStep`), so no text the room agent reads about a
 * release go says it was decided in that case. The reply and the card are read together.
 *
 * @direct-test-of packages/core/src/support/kept-answers.ts
 * @direct-test-of packages/core/src/support/work-cards.ts
 */

import { describe, expect, it, vi } from 'vitest';

vi.mock('./setup-step.js', () => ({
  namingStep: async () => 'a project admin (Ann) names his Forge account',
}));

import { ownerSetupStep } from './kept-answers.js';
import { WORK_ACT_CARDS } from './work-cards.js';

/** What claims the go counted for the unlinked owner: the old card line said it was "decided as his". */
const CLAIMS_DECIDED = /(is|and) (kept and )?decided as his/i;

describe('an unlinked owner’s go: the reply says nothing was decided, and no text says it was', () => {
  it('the reply keeps the go as his, decides nothing and forbids saying it counted', async () => {
    const reply = await ownerSetupStep('p1', 'his go on sidpeak 0.22.0');
    expect(reply).toContain('It is kept');
    expect(reply).toContain('Nothing was recorded or decided yet');
    expect(reply).toContain('never say it counted');
    expect(reply).toContain('Ann');
  });

  it('the card tells the agent to read the reply, never says decided for this case', () => {
    const card = JSON.stringify(WORK_ACT_CARDS.release_decision);
    expect(card).not.toMatch(CLAIMS_DECIDED);
    expect(card).toContain('kept, nothing decided yet');
    expect(card).toContain('never that the release is approved or his go counted');
  });

  it('plants the old card text and the guard goes red', () => {
    const old =
      'His chat account is no Forge account, and his go is still recorded at once: it is kept and decided as his.';
    expect(old).toMatch(CLAIMS_DECIDED);
  });
});

describe('a go leaves the production deploy confirm told as no one’s to ask again (ISS-1489)', () => {
  it('both door replies say the go is recorded and never that an admin’s press is owed by the decider', async () => {
    const { LINKED_GO_DEPLOY_WAITS, DECLARED_GO_DEPLOY_WAITS } = await import(
      './release-decide-as.js'
    );
    for (const said of [LINKED_GO_DEPLOY_WAITS, DECLARED_GO_DEPLOY_WAITS]) {
      expect(said).toContain('recorded');
      expect(said).toContain('never asked');
      expect(said).not.toMatch(/does not stand for it|waits on a project admin/);
    }
  });
});
