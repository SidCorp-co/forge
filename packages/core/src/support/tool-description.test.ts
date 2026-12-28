import { capabilityCardSchema } from '@forge/contracts/capability-cards';
import { SUPPORT_ACTIONS } from '@forge/contracts/support';
import { OPERATIONS_ACTIONS } from '@forge/contracts/support-operations';
import { describe, expect, it } from 'vitest';
import { SUPPORT_ACT_CARDS, type SupportAction } from './act-cards.js';
import { forgeSupportTool, SUPPORT_ACT_REQUESTS } from './tool.js';
import { supportActEntries, UNCARDED_ENTRIES } from './tool-description.js';

const ACTIONS: SupportAction[] = [...new Set([...SUPPORT_ACTIONS, ...OPERATIONS_ACTIONS])];
const tool = forgeSupportTool({
  principal: { userId: 'u', tokenId: 't', projectIds: ['p'], boundProjectId: null },
} as never);

describe("forge_support's description is rendered from the room acts' cards (ISS-1251)", () => {
  it("gives each carded act its card's purpose, and no entry of its own beside the card", () => {
    for (const act of ACTIONS) {
      const body = SUPPORT_ACT_CARDS[act];
      const entry = tool.actionEntries?.[act] ?? '';
      if (body) {
        expect(UNCARDED_ENTRIES[act], `${act} has a card`).toBeUndefined();
        expect(entry).toContain(`}: ${capabilityCardSchema.parse(body).purpose}`);
      } else {
        expect(entry, `${act} has no card`).toContain(`}: ${UNCARDED_ENTRIES[act]}`);
      }
    }
  });

  it('refuses by name an act holding a card and an entry, and one holding neither', () => {
    expect(() => supportActEntries(['decide'], ['tools {}'])).toThrow(
      'forge_support lists no shape for decide',
    );
    // every act with a card has its own entry deleted, so the act the cards builder cards next
    // goes red here until its hand-written entry is gone
    const both = Object.keys(UNCARDED_ENTRIES).filter((a) => a in SUPPORT_ACT_CARDS);
    expect(both).toEqual([]);
  });

  it('reads each entry alone, so a word naming another act is no entry of it', () => {
    expect(tool.actionEntries?.asker?.startsWith('asker { thread, message }: ')).toBe(true);
  });

  it('is a map of the acts, under half the hand-written 27 KB it replaced', () => {
    // ISS-1526 traded 300 characters of this ceiling (14_000 to 14_300) for the render act's entry, a
    // signature and one purpose line, because the map stood at its cap; it ends when an entry the
    // cards cover is trimmed back so the map fits 14_000 again. ISS-1545 trades 200 more (to 14_500)
    // for the two workflow acts' entries, each a signature and a one-line purpose, the map standing at
    // 14_479 beside the edit act ISS-1535 landed; the cost is a map 3.5% longer on every turn; it ends
    // with the same trim. ISS-1536 added the three case acts' entries and removed ask_master, ask_owner's bare form,
    // raise_owed and in_flight with theirs, so the map stands at 14_435 and the ceiling goes back to 14_500
    // ISS-1575 trades 150 more (to 14_650) for the sheet act's entry, a signature and a one-line purpose; the
    // cost is a map 1% longer on every turn, for the act that reads a sheet a person linked; it ends with a trim
    // ISS-1678 trades 200 more (to 14_850) for the master_ask act's entry, a signature and a one-line purpose; the
    // cost is a map 1.4% longer on every turn, for the one act that asks a master a fact without a case; it ends with a trim
    // ISS-1784 trades 150 more (to 15_000) for the four delegated acts and their fields on keep_moving's one
    // signature; the cost is a map 0.5% longer on every turn, for the acts a standing delegation opens; it ends with a trim
    // ISS-1785 trades 100 more (to 15_100) for the work_order act's entry, a signature and a one-line purpose
    // plus its `work` field; the cost is a map 0.5% longer on every turn, for the act that orders work of the
    // project's hands; it ends with a trim
    // ISS-1847 and ISS-1855 trade 150 more (to 15_250) for the owner-ask and technical-alert cards the room reads;
    // the cost is a map 1% longer on every turn, for the acts that keep an owner's ask from being lost; it ends with a trim
    // ISS-1977 trades 300 more (to 15_550) for the map that stood at 15_500 on dev before it, with ISS-1885's
    // master doors; the cost is a map 2% longer on every turn than 15_250; it ends with a trim of the cards' purposes
    // ISS-1732 trades 60 more (to 15_610) for the draft_check act's entry, a signature and a one-line purpose,
    // plus its `draft` field; the cost is a map 0.4% longer on every turn, for the check a room agent makes of
    // a reply before it posts; it ends with the same trim of the cards' purposes
    // ISS-2016 trades 10 more (to 15_620) for `project?` on move_issue (a key several projects share), ISS-2282 11
    // more (to 15_761) for `withdraw?` on case_say, ISS-2288 41 more (to 15_810) for schedule acts, ISS-2341 130 more (to 15_940) for store_track; same trim
    // ISS-2092 c17 trades 30 more (to 15_970) for `app?, version?` on system and releases, the ask a missing
    // record answers as unknown; the cost is a map 0.2% longer on every turn; it ends with the same trim
    expect(tool.description.length).toBeLessThan(15_970);
  });
});

describe('the route signature offers one Forge door, the driver case, and no second (ISS-1595)', () => {
  it('names technical and product as the targets, with no forge target and no forge note on title', () => {
    // the description is what the agent reads; the to-forge code path stays live, only unsaid here
    const entry = tool.actionEntries?.route ?? '';
    expect(entry).toContain('route { thread, to: technical | product, member?');
    for (const text of [tool.description, entry]) {
      expect(text).not.toMatch(/forge \| technical|to: forge|title\? \(forge\)/);
    }
  });
});

describe('an act that names a message takes the thread a room-ambiguous refusal asks for (ISS-1361)', () => {
  it('lets every act whose request carries `message` carry `thread` too', () => {
    // SUPPORT_ROOM_AMBIGUOUS tells a channel agent to "name the thread you were handed": an act
    // naming a message and refusing `thread` sent the epod agent from that advice to a BAD_REQUEST
    const missing = Object.entries(SUPPORT_ACT_REQUESTS).flatMap(([act, schema]) => {
      const shape = (schema as { shape?: Record<string, unknown> }).shape ?? {};
      return 'message' in shape && !('thread' in shape) ? [act] : [];
    });
    expect(missing).toEqual([]);
  });
});
