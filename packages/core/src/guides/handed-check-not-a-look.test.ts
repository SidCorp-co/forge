// @direct-test-of packages/core/src/guides/room-agent-guide.ts
// @direct-test-of packages/core/src/guides/dispatch-guide.ts
// @direct-test-of packages/core/src/support/dated-reads.ts
// @direct-test-of packages/core/src/support/room-cards.ts
// @direct-test-of packages/core/src/support/prompt.ts
// @direct-test-of packages/core/src/support/system-cards.ts
// @direct-test-of packages/core/src/support/stall.ts
// @direct-test-of packages/core/src/support/system-read.ts
// ISS-1518 (FB-897, AdminHub L-65, 2026-12-02): a room agent told a stored row and a code read handed
// into its turn as what a screen shows, and as its own check. The guide, the turn note, the persona,
// the audit card and the master's ask-answer section now say one rule: a handed check tells what its
// reader read, never what a screen lists or allows, and is told dated as what was checked.
// ISS-1519: the one-team rule is worded once (NEVER_NAME_THE_HAND), with no tail beside it.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { earlierReadLine } from '../support/dated-reads.js';
import { agentOpening } from '../support/prompt.js';
import { ROOM_ACT_CARDS } from '../support/room-cards.js';
import { NEVER_NAME_THE_HAND } from '../support/room-voice.js';
import { SYSTEM_ACT_CARDS } from '../support/system-cards.js';
import { DISPATCH_GUIDE } from './dispatch-guide.js';
import { guideAsRead } from '../../tests/helpers/room-agent-guide.fixture.js';
import { servedGuideBody } from './served.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });
const flat = (s: string) => s.split(/\s+/).join(' ');
const guide = guideAsRead('room-agent');
const prose = flat(guide ? servedGuideBody(guide) : '');
const src = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const TAIL = 'never a run, a tool or who is late as the cause';

describe('a handed check is no look, and is never the agent’s own check (ISS-1518)', () => {
  it('guide: a handed check is no look for a screen claim; where it is all there is, say it is stored or coded and not looked at', () => {
    for (const said of [
      'a post, a release note, an earlier turn or a check handed you this turn (a stored row, code on a named branch) is no look, because it tells what its reader read, never what the screen lists or allows',
      'give it as what is stored or coded and say plainly that you did not look at the screen',
    ]) {
      expect(prose, said).toContain(said);
    }
  });

  it('guide: a handed check is told dated as what was checked, never as your own check', () => {
    const said =
      'as what was checked ("the flag was off"), with no clock time to a person, never who made it and never as your own check ("I checked"), and it reaches only what its reader read (a stored row, code on a named branch), never what a screen lists or allows';
    expect(prose).toContain(said);
    expect(prose).not.toMatch(/is the case.s fact/);
  });

  it('turn note: says to state a handed check dated, as what was checked, never as the agent’s own', () => {
    const line = earlierReadLine(
      new Date('2026-12-02T08:00:00Z'),
      new Date('2026-12-02T08:10:00Z'),
    );
    expect(line).toContain(
      'A check handed to you in this turn is said as what was checked, with no clock time to a person, never as your own check; it reaches only what its reader read',
    );
    expect(line).toContain('never what a screen shows');
    expect(line).not.toContain('yours to state');
  });

  it('persona: says the same of a handed check', () => {
    const opening = agentOpening({
      projectName: 'P',
      product: null,
      channels: ['g1'],
      ownerMode: false,
    }).join('\n');
    expect(opening).toContain(
      'A check handed you this turn is said as what was checked, never as your own check, and it tells what its reader read',
    );
    expect(opening).not.toContain('is the case’s fact');
  });

  it('accurate card: fails a screen claim from a handed read with no look, and a handed check told as the agent’s own', () => {
    const audit = JSON.stringify(ROOM_ACT_CARDS.audit.practice);
    expect(audit).toContain('a screen claim from a handed row or code read');
    expect(audit).toContain('a check told as yours (“I checked”)');
  });

  it('master’s case-answer section: names what its read reached and says nothing of a screen unless looked at', () => {
    const body = flat(DISPATCH_GUIDE.body);
    expect(body).toContain(
      'say what you checked and what that read reached (the stored record, or the code and its branch)',
    );
    expect(body).toContain(
      'never say what a screen will list or show unless you looked at that screen on that environment',
    );
  });
});

describe('the one-team rule is said once, and the persona names the live-work acts (ISS-1519)', () => {
  it('system card, stall note and system read carry no tail after the rule', () => {
    for (const file of [
      '../support/system-cards.ts',
      '../support/stall.ts',
      '../support/system-read.ts',
    ]) {
      const text = src(file);
      expect(text, file).not.toContain(TAIL);
      expect(text, file).toContain('NEVER_NAME_THE_HAND');
    }
    expect(src('../support/stall.ts')).not.toContain('blame no one');
    expect(JSON.stringify(SYSTEM_ACT_CARDS)).not.toContain(TAIL);
    expect(JSON.stringify(SYSTEM_ACT_CARDS.system)).toContain(NEVER_NAME_THE_HAND);
  });

  it('persona names support.system, support.keep_moving, stalls and the decider’s short choice', () => {
    const opening = agentOpening({
      projectName: 'P',
      product: null,
      channels: ['g1'],
      ownerMode: false,
    }).join('\n');
    expect(opening).toContain(
      'read support.system (also on `stalls`), act first with support.keep_moving, and put what only a person can settle to the decider as a short choice, in the case waiting on the owner (support.case_say',
    );
  });

  it('the keep_moving card names every refusal the act returns', () => {
    const move = JSON.stringify(SYSTEM_ACT_CARDS.keep_moving);
    const returned = [
      ...src('../support/keep-moving.ts').matchAll(/'(SUPPORT_MOVE_[A-Z_]+)'/g),
    ].map((m) => m[1]);
    expect(returned.length).toBeGreaterThan(4);
    for (const code of returned) expect(move, code).toContain(code);
  });
});
