// @direct-test-of packages/core/drizzle/migrations/0796_a_secret_sent_in_chat_is_taught_at_the_room_path_the_code_serves.sql
// @direct-test-of packages/core/drizzle/migrations/0998_a_persons_word_in_a_room_approves_a_tier_act.sql
import { describe, expect, it } from 'vitest';
import {
  FORGE_MASTER_GUIDE,
  ROOM_AGENT_GUIDE,
} from '../../tests/helpers/room-agent-guide.fixture.js';

const flat = (s: string) => s.split(/\s+/).join(' ');
const room = flat(ROOM_AGENT_GUIDE.body);
const master = flat(FORGE_MASTER_GUIDE.body);

describe('a secret sent in chat is taught at the path the code serves', () => {
  it('neither guide names an address that answers 404', () => {
    for (const [who, prose] of [
      ['room agent', room],
      ['master', master],
    ] as const) {
      for (const gone of [
        'kept-secrets',
        'acting-secrets/kept',
        'secret://kept',
        'Secret kept',
        'kept in the project',
      ]) {
        expect(prose, `${who} guide still says ${gone}`).not.toContain(gone);
      }
    }
  });

  it('the room agent hands the message to the master and never the value, and says who may store it', () => {
    for (const said of [
      'Forge keeps no copy of the value',
      'support.case_say, waitOn master',
      'naming the thread, the message and the name the person gave it, never the value',
      '/secrets/room/<name>',
      "secret://room/<name> in the project document's actingSecrets",
      '/acting-secrets/room/<name>',
      'the master asks the person named for their word in the room and records it, never a page',
    ]) {
      expect(room, said).toContain(said);
    }
  });

  it('the master stores, declares and reads at the room scope', () => {
    for (const said of [
      'Forge keeps no copy of it',
      'projects/<projectId>/secrets/room/<name> -X PUT',
      "`secret://room/<name>` in the project document's `actingSecrets`",
      'projects/<projectId>/acting-secrets/room/<name>',
      "record the person's word from the room at `support/tier-approvals`",
    ]) {
      expect(master, said).toContain(said);
    }
  });
});
