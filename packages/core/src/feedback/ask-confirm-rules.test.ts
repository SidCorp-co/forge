import { describe, expect, it } from 'vitest';
import { clarificationRefusal } from './rules.js';
import { reproductionRefusal } from './triage-checklist.js';
import { agentEvidenceRefusal } from './verb-rules.js';

// REQ-66 r3 BC-4 (ISS-904): the agent asks the reporter the questions it needs; only a routed item
// is past asking
describe('a clarification is refused by the item’s phase, never by a count', () => {
  it('asks on an untriaged item, whatever is already open', () => {
    expect(clarificationRefusal('new')).toBeNull();
    expect(clarificationRefusal('reopened')).toBeNull();
  });

  it('refuses once the item is routed, naming why', () => {
    expect(clarificationRefusal('triaged')).toMatchObject({
      code: 'FEEDBACK_CLARIFICATION_CLOSED',
    });
  });
});

// REQ-66 BC-8: an agent confirms or reopens with what it ran and saw; a person's own verify needs no note
describe('an agent settles a shipped fix with its evidence', () => {
  it('refuses an agent’s bare verify and reopen, on the field the REST door takes', () => {
    expect(agentEvidenceRefusal('agent', 'verified', undefined)).toMatchObject({
      code: 'FEEDBACK_EVIDENCE_REQUIRED',
      path: '/note',
    });
    expect(agentEvidenceRefusal('agent', 'reopened', '   ')).toMatchObject({ path: '/reason' });
  });

  it('takes an agent’s with evidence, and a person’s without', () => {
    expect(agentEvidenceRefusal('agent', 'verified', 'Ran the export: 3 rows of 3.')).toBeNull();
    expect(agentEvidenceRefusal('human', 'verified', undefined)).toBeNull();
  });
});

// REQ-66 BC-5: the triage records the attempt, never a bare yes or no
describe('a reproduction answer names its attempt', () => {
  it.each(['yes', 'no', 'Not reproduced.', 'I did not try', 'Nobody tried it yet.'])(
    'refuses "%s"',
    (bare) => {
      expect(reproductionRefusal({ reproduced: bare })).toMatchObject({
        code: 'FEEDBACK_REPRODUCTION_EMPTY',
        path: '/answers/reproduced',
      });
    },
  );

  it('takes what was tried and seen, and leaves a missing answer to the checklist', () => {
    expect(
      reproductionRefusal({ reproduced: 'Saved twice on dev.220, both cards gone.' }),
    ).toBeNull();
    expect(reproductionRefusal({ reproduced: 'curl /health →HTTP500' })).toBeNull();
    expect(reproductionRefusal({ reproduced: 'Reload clears it.' })).toBeNull();
    expect(reproductionRefusal({})).toBeNull();
    expect(reproductionRefusal(undefined)).toBeNull();
  });
});

describe('a reproduction answer is judged by whether it names an attempt, not by a phrase in it', () => {
  const FB1807 =
    "Reproduced on forge-dev, 2026-12-30. (1) Asked for a box with mode ios on the live service (POST boxes): refused 409 BOX_MODE_UNAVAILABLE, 'no box serves ios yet: iOS needs a Mac or a device cloud no runner reports (the owner put iOS out of scope on 2026-11-17)'. Nothing was written. (2) Read the code on dev at 0dbe3c44: the refusal holds for every project and device. Not tried: installing SidPeak's simulator build on a Mac; this run had no Mac to use.\nCause: a left-out capability, not a fault. packages/contracts/src/boxes.ts:BOX_UNSERVED_MODES lists ios, packages/core/src/boxes/rules.ts:modeFault refuses it before any device is read, and packages/runner/crates/runner-box/src/modes.rs:ios always reports it as not served, on a Mac too.";

  it("takes FB-1807's original answer, whose limit says what was not tried", () => {
    expect(reproductionRefusal({ reproduced: FB1807 })).toBeNull();
    expect(
      reproductionRefusal({
        reproduced:
          'Called POST /feedback/FB-1/triage: 409 as reported. The web form was not tried.',
      }),
    ).toBeNull();
    expect(
      reproductionRefusal({
        reproduced: 'Ran curl on the export, got 3 of 3 rows, but did not try the CSV download.',
      }),
    ).toBeNull();
  });

  it('takes a full attempt that quotes a product message saying "not attempted"', () => {
    expect(
      reproductionRefusal({
        reproduced:
          'Paid with the test card on staging: the order page read "Payment not attempted" and no charge was made.',
      }),
    ).toBeNull();
  });

  it('refuses an answer saying only "not tried", quoting the words it matched', () => {
    for (const bare of ['not tried', 'Not tried.', 'Not reproduced, not tried yet.']) {
      const refused = reproductionRefusal({ reproduced: bare });
      expect(refused, bare).toMatchObject({ code: 'FEEDBACK_REPRODUCTION_EMPTY' });
      expect(refused?.detail, bare).toMatch(/^It says "not tried"/i);
    }
    expect(
      reproductionRefusal({ reproduced: 'I did not try it on staging yet' })?.detail,
    ).toContain('"did not try"');
  });

  it('refuses a reason given for not trying, which names no attempt (ISS-2096 c35)', () => {
    for (const why of [
      'Not tried yet, no access to staging.',
      'Not tried yet, waiting on the staging key from the owner.',
      'Not tried. No access to staging this week.',
      'Did not try it because the staging box is down.',
    ]) {
      const refused = reproductionRefusal({ reproduced: why });
      expect(refused, why).toMatchObject({ code: 'FEEDBACK_REPRODUCTION_EMPTY' });
      expect(refused?.detail, why).toMatch(/^It says "(?:not tried|did not try)"/i);
    }
  });

  it('still takes an attempt said beside what was not tried, after or before it', () => {
    for (const tried of [
      'Did not try staging, but ran it locally and saw the 500 on save.',
      'Not tried on staging. Ran it locally: the save returns 500.',
    ]) {
      expect(reproductionRefusal({ reproduced: tried }), tried).toBeNull();
    }
  });
});
