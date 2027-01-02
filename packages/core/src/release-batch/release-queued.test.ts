// JU-8: hop's 0.3.0 draft read 'Stuck · Release gate · a release is running' while 0.2.0 ran
// normally. A draft held by nothing but the release already running is queued behind it, named by
// that release's version; any other reason beside it keeps the gated turn.
// @direct-test-of packages/core/src/release-batch/release-partly-shipped.ts

import { describe, expect, it } from 'vitest';
import { blocker } from './blocker-kit.js';
import { gateViews } from './release-gates.js';
import { releaseOwesOf } from './release-owes.js';
import { turnOf } from './release-view.js';

const POLICY = (strict: boolean) => ({
  strict,
  gates: {
    agree: false,
    revisions: false,
    breakdown: false,
    admit: false,
    accept: false,
    designs: false,
    triage: true,
  },
  releaseApproval: false,
});

// `masterCuts` true reads a project that turned no person's gate on, false a strict one (ISS-1058)
const draftTurn = (
  blockers: ReturnType<typeof blocker>[],
  masterCuts = false,
  over: Partial<Parameters<typeof turnOf>[0]> = {},
) =>
  turnOf({
    state: 'draft',
    version: '0.3.0',
    projectId: 'p1',
    runId: null,
    merges: null,
    landedOn: null,
    required: false,
    approval: null,
    approvers: [],
    admins: ['Ada'],
    owes: releaseOwesOf(POLICY(!masterCuts), []),
    viewer: { userId: 'u', agency: 'human', isAdmin: true, mayApprove: true },
    gates: gateViews(blockers, [], ['Ada'], releaseOwesOf(POLICY(!masterCuts), [])),
    inFlight: null,
    testing: null,
    ...over,
  });

describe('a draft while another release runs', () => {
  it('is queued behind the running release, not stuck', () => {
    const turn = draftTurn([blocker('BATCH_IN_FLIGHT', { runId: 'r1', version: '0.2.0' })]);
    expect(turn.attentionGroup).toBe('queued');
    expect(turn.waitingOn).toMatchObject({
      kind: 'system',
      who: 'Release run',
      act: 'queued behind 0.2.0',
      rule: 'the release already running finishes before 0.3.0 can be cut',
    });
  });

  it('keeps the gated turn where another reason holds it too', () => {
    const turn = draftTurn([
      blocker('NO_RUNNER_ONLINE'),
      blocker('BATCH_IN_FLIGHT', { runId: 'r1', version: '0.2.0' }),
    ]);
    // the admin's act is no decision, so it waits on them off Needs you (REQ-48 BC-11), not queued
    expect(turn.attentionGroup).toBe('waiting');
    expect(turn.waitingOn.kind).toBe('you');
    expect(turn.waitingOn.act).toBe('bring a runner online and 1 more');
  });

  it('names no version where the running release carries none', () => {
    const turn = draftTurn([blocker('BATCH_IN_FLIGHT', { runId: 'r1', version: null })]);
    expect(turn.attentionGroup).toBe('queued');
    expect(turn.waitingOn.act).toBe('a release is running');
  });
});

// ISS-1043: the page said "an admin cuts the version" while Needs you, REQ-79 r6 BC-11, the steward
// and a room's release read left the cut to the master. The page is now the one answer they all read.
describe('a draft no gate holds', () => {
  it("waits on the project's master to cut it where the master takes the cut, even for an admin viewing", () => {
    const turn = draftTurn([], true);
    expect(turn.attentionGroup).toBe('waiting');
    expect(turn.waitingOn).toMatchObject({
      kind: 'agent',
      who: 'Master',
      act: 'cut 0.3.0',
      // the door named: the master guessed a cut route of the release's own (ISS-1232)
      rule: 'merged issues wait at the release gate; the master cuts with POST /api/projects/p1/release-batches',
    });
  });

  it("is an admin's decision where the master does not take the cut", () => {
    const turn = draftTurn([]);
    expect(turn.attentionGroup).toBe('needs_you');
    expect(turn.waitingOn).toMatchObject({
      kind: 'you',
      act: 'cut 0.3.0',
      rule: 'merged issues wait at the release gate; an admin cuts the version',
    });
  });

  it('keeps a gate before the cut, whoever cuts', () => {
    const turn = draftTurn([blocker('NO_RUNNER_ONLINE')], true);
    expect(turn.waitingOn.act).toBe('bring a runner online');
  });
});

// ISS-1096: sidpeak 0.24.0 read "the release run is working on production" while its production
// deploy waited on a person's confirm, so its job aborted it. The wait is the confirmer's, and the
// approval says beforehand that the confirm will be needed.
describe('a release whose production deploy is kept on request', () => {
  const facts = (over: Partial<Parameters<typeof turnOf>[0]>) =>
    turnOf({
      state: 'in_progress',
      version: '0.24.0',
      projectId: 'p1',
      runId: 'r1',
      merges: null,
      landedOn: null,
      required: true,
      approval: {
        decision: 'approved',
        requestedBy: { id: 'm', name: 'master', kind: 'agent' },
        reason: null,
        decidedBy: { id: 'a', name: 'Ada', kind: 'human' },
      },
      approvers: [{ id: 'a', name: 'Ada', kind: 'human' }],
      admins: ['Bo', 'Ada'],
      owes: releaseOwesOf(POLICY(true), []),
      viewer: { userId: 'm', agency: 'agent', isAdmin: true, mayApprove: true },
      gates: [],
      inFlight: null,
      testing: null,
      prodConfirm: { bindingId: 'b1' },
      confirmsProduction: true,
      ...over,
    });

  it('waits on the approver who may press the confirm, naming the act and its door', () => {
    const turn = facts({});
    expect(turn.attentionGroup).toBe('waiting');
    expect(turn.waitingOn).toMatchObject({
      kind: 'person',
      who: 'Ada',
      act: 'confirm the production deploy of 0.24.0',
    });
    expect(turn.waitingOn.rule).toContain(
      'POST /api/projects/p1/integrations/b1/confirm-prod-deploy',
    );
  });

  it('is stuck naming the permission where nobody holds project.admin', () => {
    const turn = facts({ admins: [] });
    expect(turn.attentionGroup).toBe('stuck');
    expect(turn.waitingOn.kind).toBe('none');
  });

  it('reads as the release run working once nothing waits on a confirm', () => {
    expect(facts({ prodConfirm: null }).waitingOn.who).toBe('Release run');
  });

  it('says on the approval that the confirm will be needed after it', () => {
    const turn = facts({
      state: 'awaiting_approval',
      approval: {
        decision: null,
        requestedBy: { id: 'm', name: 'master', kind: 'agent' },
        reason: null,
      },
      prodConfirm: null,
    });
    expect(turn.waitingOn.effect).toBe(
      "Its production deploy then waits on a project admin's confirm.",
    );
    expect(facts({ state: 'awaiting_approval', confirmsProduction: false }).waitingOn.effect).toBe(
      undefined,
    );
  });
});

// ISS-1645: a draft whose head a shipped release already holds named the master's cut, which the cut
// door refuses RELEASE_HEAD_ALREADY_TAGGED, so the same line stood every pass.
describe('a draft whose head a shipped release already holds', () => {
  it('names no cut the door refuses, and says the way out', () => {
    const turn = draftTurn([], true, { headHeldBy: '0.28.0' });
    expect(turn.attentionGroup).toBe('done');
    expect(turn.waitingOn.kind).toBe('none');
    expect(JSON.stringify(turn.waitingOn)).toContain('shipped-in-records');
    expect(JSON.stringify(turn.waitingOn)).not.toContain('cut 0.3.0');
  });

  const held = (displayId: string, version: string, refused: string | null = null) => ({
    issueId: displayId.toLowerCase(),
    displayId,
    version,
    refused,
  });

  it('names the release whose residue is its whole roster, the shipped-in record, and the master who owes it', () => {
    const turn = draftTurn([], true, {
      headHeldBy: '0.35.0',
      residueHeldBy: [held('ISS-1', '0.34.0')],
    });
    const said = JSON.stringify(turn.waitingOn);
    expect(turn.attentionGroup).toBe('waiting');
    expect(turn.waitingOn.kind).toBe('agent');
    expect(said).toContain('releases.rule.residueHeld');
    expect(said).toContain('standing.who.master');
    expect(said).toContain('0.34.0');
    expect(said).toContain('shipped-in-records');
    expect(said).not.toContain('release-records');
    expect(said).not.toContain('0.35.0');
  });

  // ISS-2276 c7, c34: draft 0.4.0-dev.1208 told all 13 issues "(0.4.0-dev.1206, 0.4.0-dev.1207)"
  it('names each issue beside its own release, never the union of releases on every issue', () => {
    const turn = draftTurn([], true, {
      residueHeldBy: [held('ISS-2415', '0.4.0-dev.1206'), held('ISS-2276', '0.4.0-dev.1207')],
    });
    const said = JSON.stringify(turn.waitingOn);
    expect(said).toContain('releases.rule.residueHeldEach');
    expect(said).toContain('standing.act.recordResidueEach');
    expect(turn.waitingOn.act).toContain('ISS-2415 on 0.4.0-dev.1206; ISS-2276 on 0.4.0-dev.1207');
    expect(said).not.toContain('0.4.0-dev.1206, 0.4.0-dev.1207');
    expect(said).toContain('shipped-in-records');
    expect(said).not.toContain('release-records');
    expect(turn.waitingOn.kind).toBe('agent');
  });

  it('waits on the close refusal, never on a record the door refuses, where the release held the issue', () => {
    const turn = draftTurn([], true, {
      residueHeldBy: [
        held('ISS-2415', '0.4.0-dev.1206', 'CLOSE_CRITERION_UNBUILT'),
        held('ISS-2276', '0.4.0-dev.1207', 'CLOSE_CRITERION_UNPLACED'),
      ],
    });
    const said = JSON.stringify(turn.waitingOn);
    expect(said).toContain('standing.act.settleResidueRefusal');
    expect(said).toContain('releases.rule.residueRefused');
    expect(turn.waitingOn.act).toContain('ISS-2276 on 0.4.0-dev.1207 (CLOSE_CRITERION_UNPLACED)');
    expect(said).not.toContain('standing.act.recordResidue');
  });

  it('records the free issues and names the refused ones apart where only some are held', () => {
    const turn = draftTurn([], true, {
      residueHeldBy: [
        held('ISS-2415', '0.4.0-dev.1206'),
        held('ISS-2276', '0.4.0-dev.1207', 'CLOSE_CRITERION_UNPLACED'),
      ],
    });
    expect(turn.waitingOn.act).toContain('ISS-2415 on 0.4.0-dev.1206');
    expect(turn.waitingOn.act).not.toContain('ISS-2276');
    expect(turn.waitingOn.rule).toContain('ISS-2276 on 0.4.0-dev.1207 (CLOSE_CRITERION_UNPLACED)');
  });

  it('names the no-release record, never a record on that release, where the draft landed after its cut', () => {
    const said = JSON.stringify(
      draftTurn([], true, { headHeldBy: '0.28.0', headHeldLate: true }).waitingOn,
    );
    expect(said).toContain('version: null');
    expect(said).not.toContain('record its shipped work');
  });

  it('keeps the cut for a draft whose head is free', () => {
    const turn = draftTurn([], true, { headHeldBy: null });
    expect(turn.waitingOn.act).toBe('cut 0.3.0');
  });
});

// ISS-1731: a landed release whose promotion request merged read "review and promote" for ever.
describe('a landed release whose promotion merged', () => {
  const landed = (over: Partial<Parameters<typeof turnOf>[0]>) =>
    draftTurn([], true, { state: 'landed', landedOn: 'dev', production: true, ...over });

  it('waits on the record of the deploy, not on a review', () => {
    const turn = landed({ promotedBy: 5020 });
    expect(turn.waitingOn.kind).toBe('agent');
    expect(JSON.stringify(turn.waitingOn)).toContain('release-records');
    expect(JSON.stringify(turn.waitingOn)).not.toContain('reviewAndPromote');
  });

  it('still waits on the promotion where none merged', () => {
    const turn = landed({ promotedBy: null });
    expect(JSON.stringify(turn.waitingOn)).toContain('reviewAndPromote');
  });
});

describe('a shipped release whose record is still open (ISS-2276 c14, c16, c18)', () => {
  const shipped = (over: Partial<Parameters<typeof turnOf>[0]>) =>
    draftTurn([], true, { state: 'shipped', runId: 'r1', ...over });

  it('reads done when nothing is owed', () => {
    expect(shipped({}).attentionGroup).toBe('done');
  });

  it('waits on the judge while its declared post-deploy criteria are unjudged', () => {
    const turn = shipped({ liveOwed: 1 });
    expect(turn.attentionGroup).toBe('waiting');
    expect(JSON.stringify(turn.waitingOn)).toContain('releases.rule.postDeployOwed');
    expect(shipped({ liveOwed: 1, independentJudge: true }).waitingOn.who).toBe(
      'Independent judge',
    );
  });

  it('reads partly shipped naming the missing site and who it waits on', () => {
    const turn = shipped({ missingSites: [{ site: 'web', waitsOn: 'the web team' }] });
    expect(turn.attentionGroup).toBe('waiting');
    expect(turn.waitingOn.who).toBe('the web team');
    expect(turn.waitingOn.rule).toContain('partly shipped: web never went live');
  });
});
