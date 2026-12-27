// @direct-test-of packages/core/src/support/case-cards.ts
// @direct-test-of packages/core/drizzle/migrations/0768_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql
// @direct-test-of packages/core/src/support/room-cards.ts
// @direct-test-of packages/core/drizzle/migrations/0832_a_reversible_case_with_a_recommendation_is_settled_without_the_owner.sql
// ISS-1484 (REQ-107 BC-3, BC-4; owner ruling 2026-11-28): a case is decided by its impact, against a
// written list of permitted categories, and a decision the owner agrees in the technical group is kept
// as a precedent the agent and master read. The list and the precedents are project knowledge rules:
// what is taught is where each is read and how each is written, in the text each reader acts on.

import {
  SUPPORT_LOW_IMPACT_SLUG,
  SUPPORT_PRECEDENT_PREFIX,
} from '@forge/contracts/support-master-tell';
import { describe, expect, it } from 'vitest';
import {
  DISPATCH_GUIDE,
  guideWithCards,
  ROOM_AGENT_GUIDE,
} from '../../tests/helpers/room-agent-guide.fixture.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { actCard } from './act-cards.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });
const flat = (s: string) => s.split(/\s+/).join(' ');
const AGENT = flat(guideWithCards(ROOM_AGENT_GUIDE));
const MASTER = flat(DISPATCH_GUIDE.body);

describe('a case is decided by its impact, against a written list and the owner’s precedents', () => {
  it('names the list and the precedents by one slug each', () => {
    expect(SUPPORT_LOW_IMPACT_SLUG).toBe('low-impact-cases');
    expect(SUPPORT_PRECEDENT_PREFIX).toBe('precedent-');
  });

  it('teaches the agent: read both first, decide a listed case with the master, bring the rest as options', () => {
    expect(AGENT).toContain(`knowledge:${SUPPORT_LOW_IMPACT_SLUG}`);
    expect(AGENT).toContain(`${SUPPORT_PRECEDENT_PREFIX}<topic>`);
    expect(AGENT).toContain('a case the list names is low impact');
    expect(AGENT).toContain('options and your recommendation');
    expect(AGENT).toContain('rule.write');
    expect(AGENT).toContain('never from your own say-so');
  });

  it('teaches the master: the same list, the same precedents, and never the list grown by itself', () => {
    expect(MASTER).toContain(`\`${SUPPORT_LOW_IMPACT_SLUG}\``);
    expect(MASTER).toContain(`\`${SUPPORT_PRECEDENT_PREFIX}*\``);
    expect(MASTER).toContain('only the owner’s agreement writes either');
  });

  // ISS-2092 c11 (FB: SidGrowth view-only account, mail-vault key rotation): no list is not "ask the owner"
  it('settles a reversible case with a recommendation where there is no list, and keeps the irreversible for him', () => {
    for (const taught of [AGENT, MASTER, actCard('case_read').practice.join(' ')]) {
      expect(taught).toContain('can be undone and has');
      expect(taught).toMatch(/cannot be undone[^.]{0,200}los(e|es) data/);
    }
    expect(AGENT).not.toContain('or one the list does not name, goes to the owner');
    expect(MASTER).not.toContain('any other goes to the owner');
  });

  // ISS-2092 c10 (FB-1223, FB-1068): each correction of a room reply is taught to both who answer
  it('teaches the agent and the master to ground what they answer', () => {
    for (const taught of [AGENT, MASTER]) {
      expect(taught).toContain('where you read none, you say you did not read them');
      expect(taught).toContain('Before you advise a new issue, search the open issues');
      expect(taught).toContain('A count you did not take exactly is worded as inferred');
      expect(taught).toContain('One update is posted once');
      expect(taught).toContain('where this one would refuse it, say where it will land');
    }
  });

  it('hands both to the agent on the card of the act that reads a master’s answer in the case', () => {
    const card = actCard('case_read').practice.join(' ');
    expect(card).toContain(`knowledge:${SUPPORT_LOW_IMPACT_SLUG}`);
    expect(card).toContain(`${SUPPORT_PRECEDENT_PREFIX}`);
  });

  it('puts the owner’s agreement on the ask_owner card', () => {
    expect(actCard('ask_owner').practice.join(' ')).toContain('precedent');
  });
});
