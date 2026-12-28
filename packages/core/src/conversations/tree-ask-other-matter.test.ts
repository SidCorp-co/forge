// @direct-test-of packages/core/src/conversations/tree-ask-point.ts
// @direct-test-of packages/core/src/conversations/cards.ts
// @direct-test-of packages/core/src/support/rest-cards.ts
import { TREE_ASK_OTHER_MATTER } from '@forge/contracts/conversation-tree';
import { describe, expect, it } from 'vitest';
import { SUPPORT_REST_CARDS } from '../support/rest-cards.js';
import { CONVERSATION_TREE_REST_CARDS } from './cards.js';
import { outstandingDetail } from './tree-ask-point.js';

const earlier = (projectId: string) =>
  ({
    id: 'a1',
    conversationId: 'c1',
    projectId,
    subject: 'which mockup column order',
    statement: 'Which order, 1a or 1b?',
    state: 'sent',
    sentAt: new Date('2026-12-28T10:00:00Z'),
    reservedAt: new Date('2026-12-28T09:59:00Z'),
    visibility: 'shared',
  }) as never;

describe('ISS-2288 c53 (FB-1418): the refusal and both ask cards state one rule for a different matter', () => {
  it('names the call that asks about a different matter in the refusal, the tree ask card and the master-posts card', () => {
    expect(outstandingDetail(earlier('p1'), 'Bob', 'c1', 'p1')).toContain(TREE_ASK_OTHER_MATTER);
    for (const card of [
      CONVERSATION_TREE_REST_CARDS['POST /api/conversations/:id/tree/asks'],
      SUPPORT_REST_CARDS['POST /api/projects/:id/support/master-posts'],
    ]) {
      expect(card.situations.map((s) => s.do).join('\n')).toContain(TREE_ASK_OTHER_MATTER);
    }
  });

  it('says an ask is held in this project only when it is', () => {
    expect(outstandingDetail(earlier('p1'), 'Bob', 'c1', 'p1')).toContain('in this project');
    const other = outstandingDetail(earlier('p2'), 'Bob', 'c1', 'p1');
    expect(other).not.toContain('this project');
    expect(other).toContain('by another project');
  });
});
