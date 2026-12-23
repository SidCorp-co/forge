// @direct-test-of packages/core/drizzle/migrations/0768_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql
// @direct-test-of packages/core/src/support/system-cards.ts
// @direct-test-of packages/core/src/support/keep-moving.ts
// @direct-test-of packages/core/src/support/stall.ts
// @direct-test-of packages/contracts/src/support-system.ts
// ISS-1516 (owner ruling 2026-12-02, SidCRM room): a room agent that could read only the issue record
// told two people "no step is running" while a finished build waited 18 hours on a decision. The guide
// and the two cards teach it to read the live work, act first and report once as one team, and the act
// refuses by name what must stay behind a decider: no deploy, no spend, no credential.
import {
  SUPPORT_KEEP_MOVING_DOS,
  supportKeepMovingRequestSchema,
  supportSystemRequestSchema,
} from '@forge/contracts/support-system';
import { describe, expect, it } from 'vitest';
import { guideAsRead, guideWithCards } from '../../tests/helpers/room-agent-guide.fixture.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { NOT_A_GO } from '../support/keep-moving.js';
import { STALL_FIRST, STALL_KINDS } from '../support/stall.js';
import { SYSTEM_ACT_CARDS } from '../support/system-cards.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });
const guide = guideAsRead('room-agent');
const prose = (guide ? guideWithCards(guide) : '').split(/\s+/).join(' ');

describe('the room agent is taught to read the live work, act first and speak as one team (ISS-1516)', () => {
  it('guide: reads support.system, acts with support.keep_moving, asks the decider, and says state, act and next result', () => {
    for (const said of [
      'what support.system reads of the live work this turn',
      'act first with support.keep_moving',
      "put what only a person can settle to the project's decider as a short choice with your recommendation in a case waiting on the owner (support.case_say)",
      "then say once, when it is done, what you did and the outcome, in the one voice above (a person in a users' room hears nothing midway but a reaction, and one who asks where it stands gets one line of what is known or what they must do)",
      'speak as one team: never name a master, a run, a tool or a hand-off as the cause or as who is late, never blame, apologise once at most',
      '### `support.system`',
      '### `support.keep_moving`',
    ])
      expect(prose, said).toContain(said);
  });

  it('cards: system names unread parts and the stall; keep_moving names its refusals and its boundary', () => {
    const system = JSON.stringify(SYSTEM_ACT_CARDS.system);
    expect(system).toContain('a part named in `unread` was not read');
    expect(system).toContain('never answer it from an earlier turn');
    expect(system).toContain('`stalls`');
    const move = JSON.stringify(SYSTEM_ACT_CARDS.keep_moving);
    for (const said of [
      'SUPPORT_MOVE_CREDENTIAL',
      'SUPPORT_MOVE_MASTER_SERVES',
      'SUPPORT_MOVE_NOTHING_ADMISSIBLE',
      'SUPPORT_MOVE_STOOD_DOWN',
      'SUPPORT_MOVE_NO_BOX',
      'SUPPORT_MOVE_JOB_NOT_HELD',
      'SUPPORT_MOVE_RUN_IS_RELEASE',
      'SUPPORT_MOVE_RUN_NOT_STUCK',
      'never the decider’s go for a production deploy, an irreversible act or money',
      'support.case_say waiting on the owner, then support.ask_owner for that case',
    ]) {
      expect(move, said).toContain(said);
    }
  });

  it('guide and card: a stood-down project is told to nobody and never given replace_master (ISS-1639)', () => {
    for (const said of [
      'the driver of the work reads `stood_down` in support.system',
      'tell nobody in a room about it, raise no alarm, and never call support.keep_moving { do: replace_master } for it',
    ])
      expect(prose, said).toContain(said);
    expect(JSON.stringify(SYSTEM_ACT_CARDS.keep_moving)).toContain(
      'never where the driver reads stood_down',
    );
    expect(STALL_FIRST.stood_down).toContain('refused by name while it is stood down');
  });

  it('every kind of stall names the first act to make', () => {
    for (const kind of STALL_KINDS) expect(STALL_FIRST[kind].length, kind).toBeGreaterThan(20);
  });
});

describe('the keep_moving act reaches nothing a decider holds (ISS-1516, criterion 6)', () => {
  it('takes the four acts, and no dispatch, land, release, production deploy, spend or irreversible one; any other is refused by name', () => {
    // ISS-2027: the standing delegation that opened dispatch, land, release_cut and deploy went with the
    // `roomSession` block it lived on; a master voicing a room holds those through its own permissions
    expect([...SUPPORT_KEEP_MOVING_DOS]).toEqual([
      'nudge',
      'decision',
      'replace_master',
      'redispatch',
    ]);
    const base = { thread: 'w2NZNL75fXT83G3WB', text: 'ship it', message: 'pX4cQe9TnB2wLs7Rk' };
    for (const bad of [
      'deploy_production',
      'spend',
      'delete',
      'reset_password',
      'dispatch',
      'land',
      'release_cut',
      'deploy',
    ]) {
      expect(supportKeepMovingRequestSchema.safeParse({ ...base, do: bad }).success, bad).toBe(
        false,
      );
    }
  });

  it('refuses a decision with no deciding message, a redispatch with no job, and a nudge with no words', () => {
    const t = { thread: 'w2NZNL75fXT83G3WB' };
    const refused = (v: object) => supportKeepMovingRequestSchema.safeParse({ ...t, ...v });
    expect(refused({ do: 'decision', text: 'land it' }).success).toBe(false);
    expect(refused({ do: 'redispatch', message: 'pX4cQe9TnB2wLs7Rk' }).success).toBe(false);
    expect(refused({ do: 'nudge' }).success).toBe(false);
    expect(refused({ do: 'replace_master' }).success).toBe(true);
    expect(supportSystemRequestSchema.safeParse({ thread: 'x' }).success).toBe(false);
  });

  it('every decision it hands on says it is not the decider’s go and carries no credential', () => {
    expect(NOT_A_GO).toContain(
      'not the decider’s go for a production deploy, an irreversible act or any spend',
    );
    expect(NOT_A_GO).toContain('holds no credential');
  });
});
