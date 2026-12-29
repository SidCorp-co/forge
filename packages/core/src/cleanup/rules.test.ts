/**
 * @direct-test-of packages/core/src/issues/cleanup-landing-port.ts
 */
import type { CleanupReportRequest } from '@forge/contracts/cleanup';
import { describe, expect, it } from 'vitest';
import {
  cleanupBrief,
  debtWarnings,
  overlapWarnings,
  repeatsAmong,
  reportOwed,
  reportRefusals,
  wherePaths,
  windowOffWords,
} from './rules.js';

const impact = (rating: 'low' | 'medium' | 'high') =>
  ({ type: 'data', rating, reason: `rated ${rating}` }) as const;
const D1 = '11111111-1111-4111-8111-111111111111';
const D2 = '22222222-2222-4222-8222-222222222222';
const report = (over: Partial<CleanupReportRequest> = {}): CleanupReportRequest => ({
  base: { branch: 'dev', sha: 'c'.repeat(40) },
  result: 'green',
  cleared: [],
  remains: [],
  ...over,
});
const N0 = '0a0a0a0a-0000-4000-8000-000000000000';
const N1 = '1b1b1b1b-0000-4000-8000-000000000001';
const recorded = (...ids: string[]) => ({ projectId: 'p1', ids });
const open = [
  {
    id: D1,
    kind: 'red' as const,
    where: 'packages/core/src/a.ts',
    rating: 'high' as const,
    carried: false,
  },
  {
    id: D2,
    kind: 'debt' as const,
    where: 'scripts/gate.mjs',
    rating: 'medium' as const,
    carried: true,
  },
];

describe('debt an agent records (REQ-79 BC-3)', () => {
  it('takes every red, and names back a red rated high: it holds its issue (ISS-1251: warned, never refused)', () => {
    const red = (rating: 'low' | 'medium' | 'high') => ({
      kind: 'red' as const,
      check: 'verify',
      where: 'scripts',
      detail: 'copy budget over',
      impact: impact(rating),
    });
    expect(debtWarnings([red('low'), red('medium')])).toEqual([]);
    const warned = debtWarnings([red('medium'), red('high')]);
    expect(warned.map((w) => [w.code, w.path])).toEqual([
      ['RED_RATED_HIGH', '/items/1/impact/rating'],
    ]);
    expect(warned[0]?.detail).toContain('is fixed in it');
  });

  it('names no debt or simplification rated high: only a red holds its issue', () => {
    expect(
      debtWarnings([{ kind: 'debt', where: 'x', detail: 'y', impact: impact('high') }]),
    ).toEqual([]);
  });
});

const item = (where: string) => ({
  kind: 'debt' as const,
  where,
  detail: 'drifts',
  impact: impact('low'),
});

describe('a debt whose where names a file an open debt names (ISS-1371)', () => {

  it('reads files and deep paths out of a where, dropping anchors, never prose, versions or a package root', () => {
    expect(
      wherePaths(
        '`./.forge/gatekit/src/cli.mjs:main` against MANIFEST.json, and/or packages/web-v2 (v1.31.1, e.g. ISS-1338) support/x.ts#L12 packages/web-v2/src/features/boxes/',
      ),
    ).toEqual([
      '.forge/gatekit/src/cli.mjs',
      'MANIFEST.json',
      'support/x.ts',
      'packages/web-v2/src/features/boxes',
    ]);
  });

  it('names each open debt sharing a file, by id, kind and where, on the item it overlaps', () => {
    const warned = overlapWarnings(
      [item('scripts/other.mjs'), item('packages/core/src/a.ts:readA and scripts/gate.mjs')],
      open,
      recorded(N0, N1),
    );
    expect(warned.map((w) => [w.code, w.path, w.debt])).toEqual([
      [
        'DEBT_WHERE_OVERLAPS',
        '/items/1/where',
        { id: D1, kind: 'red', where: 'packages/core/src/a.ts' },
      ],
      [
        'DEBT_WHERE_OVERLAPS',
        '/items/1/where',
        { id: D2, kind: 'debt', where: 'scripts/gate.mjs' },
      ],
    ]);
    expect(warned.map((w) => w.repeat)).toEqual([N1, N1]);
  });

  it('matches a shorter path ending the longer at a slash, and a bare file name only itself', () => {
    const one = (where: string) => overlapWarnings([item(where)], open, recorded(N0));
    expect(one('core/src/a.ts').map((w) => w.debt?.id)).toEqual([D1]);
    expect(one('a.ts')).toEqual([]);
    expect(one('packages/core/src/ab.ts')).toEqual([]);
  });

  it('warns on nothing where no file is shared, or nothing is open', () => {
    expect(
      overlapWarnings([item('packages/core'), item('the release page hero')], open, recorded(N0, N1)),
    ).toEqual([]);
    expect(overlapWarnings([item('packages/core/src/a.ts')], [], recorded(N0))).toEqual([]);
  });

  // ISS-2345 (FB-1731): the warning arrived after the repeat was recorded and named no way to undo it,
  // so the next pass filed again; it now opens on the repeat and the open debt, then the one call
  it('opens on the repeat and the open debt, then gives the exact call that carries it there', () => {
    const [w] = overlapWarnings([item('core/src/a.ts')], open, { projectId: 'p1', ids: [N0] });
    expect(w?.detail.startsWith(`Debt ${N0} repeats open debt ${D1} at \`core/src/a.ts\``)).toBe(
      true,
    );
    expect(w?.detail).toContain(`POST /api/projects/p1/debts/${D1}/evidence {"repeat":"${N0}"}`);
    expect(w?.detail).toContain('never refused');
  });
});

// ISS-2345 (FB-1731): orvio's master passes filed its leftover worktrees as debt eleven times, 24/12 to
// 29/12, each as recorded (debts 1d8aec97 … 95d52f0a); the five written as `.claude/worktrees` drew no
// warning, since a two-segment path named no place and a brace list was never read as its folder
describe("orvio's eleven leftover-worktree debts, replayed in order (ISS-2345)", () => {
  const ORVIO = '/home/dev/forge/projects/orvio/.claude/worktrees';
  const ELEVEN = [
    `${ORVIO}: iss-101, iss-126, iss-184-retail-roles, rel-iss223, iss-210, iss-222, iss-270`,
    `${ORVIO}: iss-101, iss-126, iss-184-retail-roles, rel-0.87.0, rel-iss223 (commits not on origin/main), iss-222 (8 uncommitted files)`,
    `${ORVIO}: iss-101, iss-126, iss-184-retail-roles, iss-222 (8 dirty files), judge-mail (1 dirty), rel-0.103.1 (2 dirty), rel-0.87.0, rel-iss223`,
    '.claude/worktrees/ (iss-101, iss-126, iss-184-retail-roles, iss-222, judge-mail, rel-0.103.1, rel-0.87.0, rel-iss223)',
    '.claude/worktrees/{iss-101,iss-126,iss-184-retail-roles,iss-222,judge-mail,rel-0.103.1,rel-0.87.0,rel-iss223}',
    `${ORVIO} (sid-xeon-1-dev)`,
    '.claude/worktrees (iss-101, iss-126, iss-184-retail-roles, iss-222, rel-0.103.1, rel-0.87.0, rel-iss223)',
    `${ORVIO} (sid-xeon-1)`,
    '.claude/worktrees/ of the orvio checkout on sid-xeon-1: iss-101, iss-126, iss-184-retail-roles, iss-222, rel-0.103.1',
    '.claude/worktrees/rel-0.119.0-owner (detached at e4d8fbd6) in the orvio checkout on sid-xeon-1',
    '.claude/worktrees/{iss-101,iss-126,iss-184-retail-roles,iss-222,rel-0.103.1}',
  ];
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const filed = ELEVEN.map((where, n) => ({ id: id(n), kind: 'debt' as const, where }));
  const warnedOn = (where: string, before: typeof filed) =>
    overlapWarnings([item(where)], before, recorded(N0)).map((w) => w.debt?.id);

  it('warns each of the ten repeats of the open debt first filed, whatever form its folder takes', () => {
    const missed = ELEVEN.flatMap((where, n) =>
      n > 0 && warnedOn(where, filed.slice(0, n))[0] !== id(0) ? [n + 1] : [],
    );
    expect(missed).toEqual([]);
    expect(warnedOn(ELEVEN[0] ?? '', [])).toEqual([]);
  });

  it('marks the ten for the Audit as repeats of the first', () => {
    const repeats = repeatsAmong(filed);
    expect([...repeats.keys()]).toEqual(filed.slice(1).map((d) => d.id));
    expect(new Set(repeats.values())).toEqual(new Set([id(0)]));
  });

  it('warns on no other folder, a sibling under the same hidden one, or plain and/or', () => {
    for (const where of [
      '.claude/skills/forge-master',
      `${ORVIO.replace('/.claude/worktrees', '')}/platform/app/admin`,
      '.claude/settings.json',
      'kept and/or dropped worktrees on the box',
      'worktrees iss-101 and iss-126',
    ]) {
      expect([where, warnedOn(where, filed)]).toEqual([where, []]);
    }
    expect(repeatsAmong([{ id: id(0), where: ORVIO }, { id: D1, where: 'and/or' }])).toEqual(
      new Map(),
    );
  });
});

describe('what a cleanup report owes (REQ-79 BC-9)', () => {
  it('names every open debt once, cleared with how or remaining with why', () => {
    const whole = report({
      cleared: [{ debt: D1, how: 'fixed' }],
      remains: [{ debt: D2, why: 'needs a person' }],
    });
    expect(reportRefusals(whole, open)).toEqual([]);
    const short = reportRefusals(report({ cleared: [{ debt: D1, how: 'fixed' }] }), open);
    expect(short.map((r) => r.code)).toEqual(['CLEANUP_REPORT_INCOMPLETE']);
    expect(short[0]?.detail).toContain(D2);
    expect(short[0]?.detail).toContain('scripts/gate.mjs');
  });

  it('refuses a debt that is not open, and one named twice', () => {
    const twice = report({
      result: 'red',
      cleared: [{ debt: D1, how: 'fixed' }],
      remains: [
        { debt: D1, why: 'not fixed' },
        { debt: D2, why: 'later' },
      ],
    });
    expect(reportRefusals(twice, open).map((r) => r.code)).toEqual(['CLEANUP_DEBT_NAMED_TWICE']);
    const stranger = report({
      result: 'red',
      cleared: [{ debt: '33333333-3333-4333-8333-333333333333', how: 'x' }],
      remains: [
        { debt: D1, why: 'a' },
        { debt: D2, why: 'b' },
      ],
    });
    expect(reportRefusals(stranger, open).map((r) => r.code)).toEqual(['CLEANUP_DEBT_UNKNOWN']);
  });
});

const NOTHING_LANDED = { kind: 'none', branch: 'dev', head: 'c'.repeat(40) } as const;

describe("a cleanup run's brief (REQ-79 BC-7)", () => {
  // ISS-1050 (REQ-79 BC-20, BC-23): the run reviews what landed since the last report, by the audit
  // guide, and the brief points to it rather than carrying the method itself
  it('names the range that landed since the last report and the audit guide that reviews it', () => {
    const from = 'a'.repeat(40);
    const head = 'b'.repeat(40);
    const brief = cleanupBrief({
      projectId: 'p1',
      fireId: 'f1',
      debts: [],
      landed: { kind: 'landed', branch: 'dev', from, head },
    });
    expect(brief).toContain(`What landed on dev since the last cleanup report: ${from}..${head}`);
    expect(brief).toContain(`git log ${from}..${head}`);
    expect(brief).toContain('GET /api/guides/cleanup-audit.md');
    expect(brief).not.toContain('simplify the code you touch');
    // ISS-1057: the run is the Audit stage, apart from delivery, and what it finds goes back to Product
    expect(brief).toContain(
      'the Audit stage of Product → Delivery → Release → Audit, a job of its own',
    );
    expect(brief).toContain('return to Product what would change the product');
    const first = cleanupBrief({
      projectId: 'p1',
      fireId: 'f1',
      debts: [],
      landed: { kind: 'landed', branch: 'dev', from: null, head },
    });
    expect(first).toContain('no cleanup report yet');
    expect(first).toContain(head);
  });

  it('names the debt, its fire and the report it owes, and asks no report to cover a change', () => {
    const brief = cleanupBrief({
      projectId: 'p1',
      fireId: 'f1',
      debts: [
        {
          id: D1,
          kind: 'red',
          check: 'verify',
          where: 'scripts',
          rating: 'medium',
          issueKey: 'ISS-4',
          detail: 'copy budget over',
          carried: null,
          evidence: [],
        },
      ],
      landed: NOTHING_LANDED,
    });
    expect(brief).toContain(D1);
    // ISS-1057: the audit holds no change, so the brief lists none waiting and asks for no `covers`
    expect(brief).not.toContain('waiting on a green cleanup');
    expect(brief).not.toContain('covers');
    expect(brief).toContain('"f1"');
    expect(brief).toContain('/api/projects/p1/cleanup-reports');
    expect(brief).toContain("never take a delivery run's");
  });

  // ISS-2345: the Audit read a second filing after the warning as one more debt to clear
  it('marks a repeat with the debt it repeats and the call that carries it there', () => {
    const debt = (id: string, repeatOf: string | null) => ({
      id,
      kind: 'debt',
      check: null,
      where: '.claude/worktrees/',
      rating: 'low',
      issueKey: null,
      detail: 'leftover worktrees',
      carried: null,
      evidence: [],
      repeatOf,
    });
    const brief = cleanupBrief({
      projectId: 'p1',
      fireId: 'f1',
      debts: [debt(D2, D1), debt(D1, null)],
      landed: NOTHING_LANDED,
    });
    expect(brief).toContain(
      `- ${D2} [debt, low] .claude/worktrees/\n  REPEAT of ${D1}: filed after the overlap warning named that open debt. Same defect: POST /api/projects/p1/debts/${D1}/evidence {"repeat":"${D2}"}`,
    );
    expect(brief.match(/REPEAT of/g)).toHaveLength(1);
    expect(brief).toContain('A defect an open debt already holds goes onto it as evidence');
  });

  // ISS-814: fire b4557dc7 ended its turn "I'll be notified when it finishes" and never reported
  it('forbids ending the turn to wait on CI, and blocks on a reused run inside it', () => {
    const brief = cleanupBrief({
      projectId: 'p1',
      fireId: 'f1',
      debts: [],
      landed: NOTHING_LANDED,
    });
    expect(brief).toContain('This run is headless');
    expect(brief).toContain('never end your turn waiting on anything');
    expect(brief).toContain('your turn ends only after the report is posted');
    expect(brief).toContain('gh run list --branch <branch> --commit <sha>');
    expect(brief).toContain('gh run watch <run id> --exit-status');
    expect(brief).toContain(
      'red, with that run recorded as debt and left in remains, never nothing',
    );
  });
});

// ISS-842: debt 3d01ab3d, which no diff can clear, read green on four fires and red on cb6546d2
describe('a report green exactly when every debt it leaves is carried (REQ-79 BC-10)', () => {
  const codes = (r: ReturnType<typeof report>) => reportRefusals(r, open).map((x) => x.code);
  const both = [
    { debt: D1, why: 'a' },
    { debt: D2, why: 'b' },
  ];

  it('takes green over only carried debt, and red over a debt nobody carries', () => {
    expect(
      codes(report({ cleared: [{ debt: D1, how: 'x' }], remains: [{ debt: D2, why: 'b' }] })),
    ).toEqual([]);
    expect(codes(report({ result: 'red', remains: both }))).toEqual([]);
  });

  it('refuses green leaving a debt nobody carries, naming it', () => {
    const refused = reportRefusals(report({ remains: both }), open);
    expect(refused.map((r) => [r.code, r.path])).toEqual([['CLEANUP_RESULT_DISAGREES', '/result']]);
    expect(refused[0]?.detail).toContain(D1);
    expect(refused[0]?.detail).not.toContain(D2);
    expect(refused[0]?.detail).toContain('/debts/:debt/carry');
  });

  it('refuses red leaving only carried debt, or none', () => {
    const carriedOnly = report({
      result: 'red',
      cleared: [{ debt: D1, how: 'x' }],
      remains: [{ debt: D2, why: 'b' }],
    });
    expect(codes(carriedOnly)).toEqual(['CLEANUP_RESULT_DISAGREES']);
    const none = report({
      result: 'red',
      cleared: [
        { debt: D1, how: 'x' },
        { debt: D2, how: 'y' },
      ],
    });
    expect(codes(none)).toEqual(['CLEANUP_RESULT_DISAGREES']);
    expect(reportRefusals(none, open)[0]?.detail).toContain('leaves no debt');
  });

  it('prints each carried debt with its price, and says the result is not the run’s call', () => {
    const brief = cleanupBrief({
      projectId: 'p1',
      fireId: 'f1',
      debts: [
        {
          id: D2,
          kind: 'red',
          check: 'Deploy dev',
          where: '.github/workflows',
          rating: 'medium',
          issueKey: null,
          detail: 'the token is empty',
          carried: {
            trades: 'Deploy dev stays red',
            costs: 'hand deploys',
            endsWhen: 'the token is set',
            by: 'Decision Holder',
          },
          evidence: [
            { evidence: 'the hook answers 401', by: 'The Master', at: '2026-10-31T09:00:00.000Z' },
            { evidence: 'still 401 after the rotation', by: null, at: '2026-11-01T09:00:00.000Z' },
          ],
        },
      ],
      landed: NOTHING_LANDED,
    });
    expect(brief).toContain(
      'CARRIED, a priced amnesty by Decision Holder: trades Deploy dev stays red; costs hand deploys; ends when the token is set',
    );
    // ISS-839: the evidence given on it, oldest first, each in its giver's name
    expect(brief).toContain(
      '  evidence from The Master, 2026-10-31: the hook answers 401\n  evidence from someone no longer on Forge, 2026-11-01: still 401 after the rotation',
    );
    expect(brief).toContain('The result is not yours to judge (REQ-79 BC-10)');
    expect(brief).toContain('CLEANUP_RESULT_DISAGREES');
  });
});

describe('what the base owes the audit after a change rated high landed (REQ-79 BC-5)', () => {
  const T = new Date('2026-10-30T10:00:00.000Z');
  const green = {
    id: 'r1',
    result: 'green' as const,
    branch: 'dev',
    sha: 'c'.repeat(40),
    reportedAt: T,
  };

  it('owes a report after a red one, or where none follows the last high landing, and nothing else', () => {
    expect(reportOwed({ ...green, result: 'red' }, null)).toBe('red');
    expect(reportOwed(green, T)).toBe('stale');
    expect(reportOwed(null, T)).toBe('stale');
    expect(reportOwed(green, new Date(T.getTime() - 1000))).toBeNull();
    expect(reportOwed(null, null)).toBeNull();
  });

  it('says where no window is on, and who turns one on, never making one (ISS-1049)', () => {
    const window = {
      scheduleId: 'sched-1',
      cron: '0 18 * * *',
      timeZone: null,
      enabled: true,
      nextRunAt: '2026-10-30T18:00:00.000Z',
    };
    expect(windowOffWords('p-1', window)).toBeNull();
    const none = windowOffWords('p-1', null);
    expect(none).toContain('No cleanup window is on for this project');
    expect(none).toContain('a project admin turns one on');
    expect(none).toContain('projectId: "p-1"');
    const off = windowOffWords('p-1', { ...window, enabled: false });
    expect(off).toContain('is off, so no cleanup run starts here');
    expect(off).toContain('POST /api/schedules/sched-1/run');
    expect(off).not.toContain('/api/projects/:id/schedules');
  });
});
