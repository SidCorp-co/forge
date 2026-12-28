// @direct-test-of packages/core/drizzle/migrations/0883_a_store_or_deploy_state_no_record_proves_is_taught_as_unknown_never_unreleased.sql
// @direct-test-of packages/core/src/support/store-track-cards.ts
// @direct-test-of packages/core/src/support/system-cards.ts
// @direct-test-of packages/core/src/support/work-cards.ts
// ISS-2092 c17 (FB-1699): Orvio 1.0.2 was public on Google Play with no release row, and the room voice read the
// missing row as unreleased. The room agent's and the master's guides, and the system and releases cards a room
// agent reads, say a store or deploy state only from a live read naming where it was read, and a state no Forge
// record proves as unknown, never unreleased.

import { describe, expect, it } from 'vitest';
import { FORGE_MASTER_GUIDE, ROOM_AGENT_GUIDE } from '../../tests/helpers/room-agent-guide.fixture.js';
import { SYSTEM_ACT_CARDS } from '../support/system-cards.js';
import { WORK_ACT_CARDS } from '../support/work-cards.js';

const flat = (text: string) => text.split(/\s+/).join(' ');

describe('a store or deploy state no record proves is taught as unknown (ISS-2092 c17)', () => {
  it('room agent guide: a live read, named, and a missing row is unknown, never unreleased', () => {
    const prose = flat(ROOM_AGENT_GUIDE.body);
    expect(prose).toContain(
      'An app store or deploy state (a mobile build on a store track, what an environment serves) is said only from a live read of this turn',
    );
    expect(prose).toContain('the served version (support.deployment), or the person who holds it, and you name where you read it');
    expect(prose).toContain(
      'is said as unknown, never as unreleased: a release made outside Forge leaves no row, so a missing row proves nothing.',
    );
  });

  it('master guide: the releases page teaches the same, and records what it learns as a store track', () => {
    const prose = flat(FORGE_MASTER_GUIDE.body);
    expect(prose).toContain('**A store or deploy state is said from a live read, and a missing record is unknown.**');
    expect(prose).toContain(
      'A state no Forge record proves (no release row, no store track) is said as unknown, never as unreleased',
    );
    expect(prose).toContain('and say where you read it');
    expect(prose).toContain('record it (`PUT projects/<projectId>/store-tracks`)');
  });

  it('system and releases cards carry the situation of a state nothing records', () => {
    for (const card of [SYSTEM_ACT_CARDS.system, WORK_ACT_CARDS.releases]) {
      const line = flat(card.situations.map((s) => `${s.when} ${s.do} ${s.watch ?? ''}`).join(' '));
      expect(line).toContain('you would say an app, build or deploy is unreleased, not out or not live');
      expect(line).toContain('where none does, it is unknown, never unreleased');
      expect(line).toContain('name where you read it');
      expect(line).toContain('a missing row proves nothing');
    }
  });
});
