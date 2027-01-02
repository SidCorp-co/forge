import { describe, expect, it } from 'vitest';
import { blocker } from './blocker-kit.js';
import { NO_RELEASE_GATE_HOLD } from './hold.js';
import { gateViews } from './release-gates.js';
import { releaseOwesOf } from './release-owes.js';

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

// PR #1055 review: catalog-api 0.1.0's banner read "Waiting on you: declare a production environment"
// while its gate, on the same page, read "No release step. This project ships on close; there is no
// release to cut." An issue at the release gate closes only through a release
// (`transition-guards.ts:releaseGuard`), so the gate's own words said what the kernel refuses. With
// no production environment that release is the recorded landing (`recorded-landing.ts`), and the
// gate names that act rather than one the project never asked for.

describe('a project with no production environment, said by its gate', () => {
  const [gate] = gateViews(
    [blocker('NO_RELEASE_GATE')],
    [],
    ['orchestrator'],
    releaseOwesOf(POLICY(false), []),
  );

  it('names what is missing, in the words the banner and the rail use', () => {
    expect(gate?.title).toBe('No production');
    expect(gate?.sentence).toBe("Landing on the working branch is this project's delivery.");
    expect(gate?.owner.act).toBe('record the landing');
  });

  it('never says closing an issue ships it: only a release closes one at the gate', () => {
    for (const said of [
      gate?.title,
      gate?.sentence,
      gate?.detail,
      NO_RELEASE_GATE_HOLD.reason,
      NO_RELEASE_GATE_HOLD.waitingFor,
    ]) {
      expect(said).not.toMatch(
        /ships on close|closing an issue is what ships|or close the issue|no release step/i,
      );
    }
  });
});

// ISS-1388 (FB-798, FB-800): a sidpeak master with a 0.30.0 draft holding only ISS-21, shipped in
// v0.28.0, searched the release for a way to clear it and filed the door that exists as missing.
describe('a draft whose issues an earlier release already shipped, said by its gate', () => {
  const [gate] = gateViews(
    [
      blocker('RELEASE_SHIPPED_IN_OWED', {
        issueIds: ['i21'],
        displayIds: ['ISS-21'],
        versions: ['0.28.0'],
      }),
    ],
    [],
    ['orchestrator'],
    releaseOwesOf(POLICY(false), []),
  );

  it('names shipped-in-records and the version it reads, on its sentence and in the act the standing carries', () => {
    expect(gate?.sentence).toContain('shipped-in-records');
    expect(gate?.sentence).toContain('0.28.0');
    expect(gate?.owner.act).toContain('shipped-in-records');
    expect(gate?.owner.act).toContain('0.28.0');
  });
});

// ISS-2276 c7: draft 0.4.0-dev.1208 named one pair of releases for every issue its gate held
describe('a gate over issues whose landings sit in different releases', () => {
  const [gate] = gateViews(
    [
      blocker('RELEASE_SHIPPED_IN_OWED', {
        issueIds: ['a', 'b'],
        displayIds: ['ISS-2415', 'ISS-2276'],
        versions: ['0.4.0-dev.1206', '0.4.0-dev.1207'],
        owed: [
          { issueId: 'a', displayId: 'ISS-2415', version: '0.4.0-dev.1206' },
          { issueId: 'b', displayId: 'ISS-2276', version: '0.4.0-dev.1207' },
        ],
      }),
    ],
    [],
    ['orchestrator'],
    releaseOwesOf(POLICY(false), []),
  );

  it('names each issue beside the one release holding its landing, on sentence, detail and act', () => {
    const each = 'ISS-2415 on 0.4.0-dev.1206; ISS-2276 on 0.4.0-dev.1207';
    for (const said of [gate?.sentence, gate?.detail, gate?.owner.act]) {
      expect(said).toContain(each);
      expect(said).not.toContain('0.4.0-dev.1206, 0.4.0-dev.1207');
    }
    expect(gate?.owner.act).toContain('shipped-in-records');
    expect(gate?.detail).toContain('shipped-in-records');
    expect(gate?.detail).not.toContain('release-records');
  });
});

describe('the shipped-in-records card says when to use the door (ISS-1388)', () => {
  it('names an issue an earlier release shipped, and a draft holding only such issues', async () => {
    const { RELEASE_REST_CARDS } = await import('./cards.js');
    const card = RELEASE_REST_CARDS['POST /api/projects/:projectId/shipped-in-records'];
    const when = card.situations.map((s) => s.when).join(' ');
    expect(when).toContain('shipped by an earlier release');
    expect(when).toContain('a draft holds only such issues');
  });
});

// ISS-1509 (L-66, autoflow 0.1.0): a project with release.approval.required and no production told its
// master "record the landing" while the issues' standings said "Approve release". With approval
// required the gate waits first on the approver, and the record is offered only after.
describe('a project with no production that requires release approval, said by its gate', () => {
  const required = { ...POLICY(false), releaseApproval: true };
  const [gate] = gateViews(
    [blocker('NO_RELEASE_GATE')],
    [],
    ['orchestrator'],
    releaseOwesOf(required, []),
  );

  it('waits on the approver, never offers the record first', () => {
    expect(gate?.owner.act).not.toBe('record the landing');
    expect(gate?.detail).toContain('requires');
    expect(gate?.detail).toContain('approval');
  });

  it('keeps the record as the master step when no approval is required', () => {
    const [plain] = gateViews(
      [blocker('NO_RELEASE_GATE')],
      [],
      ['orchestrator'],
      releaseOwesOf(POLICY(false), []),
    );
    expect(plain?.owner.act).toBe('record the landing');
  });
});
