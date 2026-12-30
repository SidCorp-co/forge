/**
 * ISS-1823: a landed release whose work a later release production's branch took already shipped
 * reads done, in the shapes the line does not place (no line, or a live release stamped before it).
 *
 * @direct-test-of packages/core/src/release-batch/served-through.ts
 * @direct-test-of packages/core/src/release-batch/release-view.ts
 */
import { describe, expect, it } from 'vitest';
import type { ReleaseFacts } from './release-facts.js';
import { releaseOwesOf } from './release-owes.js';
import { turnOf } from './release-view.js';
import { laterCarrierOf } from './served-through.js';

const at = (day: number) => new Date(Date.UTC(2026, 10, day));
const issue = (id: string, mergedAt: Date | null, target: string | null, status = 'open') =>
  [id, { status, merged: { at: mergedAt, target } }] as const;

const facts = (
  releases: Array<{ version: string; at: Date; issueIds: string[] }>,
  issues: Array<ReturnType<typeof issue>> = [],
): Pick<ReleaseFacts, 'production' | 'issues'> =>
  ({
    production: { deploysFrom: 'main', releases },
    issues: new Map(issues),
  }) as unknown as Pick<ReleaseFacts, 'production' | 'issues'>;

const landed = { version: '0.2.0', releasedAt: at(2), issueIds: ['i1', 'i2'] };

describe('laterCarrierOf', () => {
  it('names the highest later release naming every issue of the landed one (forge-plugin shape)', () => {
    const f = facts([
      { version: '0.3.0', at: at(5), issueIds: ['i1'] },
      { version: '0.4.0', at: at(9), issueIds: ['i2'] },
    ]);
    expect(laterCarrierOf(landed, f)).toBe('0.4.0');
  });

  it('reads an issue merged on production branch before a later release stamped as carried (MR-promoted shape)', () => {
    const f = facts(
      [{ version: '0.3.0', at: at(5), issueIds: [] }],
      [issue('i1', at(3), 'main'), issue('i2', at(4), 'main')],
    );
    expect(laterCarrierOf(landed, f)).toBe('0.3.0');
  });

  it('reads a closed issue landed before a later shipped release as carried, off production branch too (ISS-2279 c46)', () => {
    const closed = (when: number) =>
      facts(
        [{ version: '0.3.0', at: at(5), issueIds: [] }],
        [
          issue('i1', at(when), 'release/stg', 'closed'),
          issue('i2', at(when), 'release/stg', 'closed'),
        ],
      );
    expect(laterCarrierOf(landed, closed(3))).toBe('0.3.0');
    // landed after the later release stamped: it cannot carry it
    expect(laterCarrierOf(landed, closed(8))).toBeNull();
  });

  it('is null where no later release exists', () => {
    expect(laterCarrierOf(landed, facts([]))).toBeNull();
    // stamped earlier, or at a lower version, is no later release
    expect(
      laterCarrierOf(landed, facts([{ version: '0.1.0', at: at(9), issueIds: ['i1', 'i2'] }])),
    ).toBeNull();
    expect(
      laterCarrierOf(landed, facts([{ version: '0.3.0', at: at(1), issueIds: ['i1', 'i2'] }])),
    ).toBeNull();
  });

  it('is null where one issue is neither named nor merged on production branch', () => {
    const f = facts(
      [{ version: '0.3.0', at: at(5), issueIds: ['i1'] }],
      [issue('i2', at(3), 'release/stg')],
    );
    expect(laterCarrierOf(landed, f)).toBeNull();
    // merged on production branch only after every later release stamped
    expect(
      laterCarrierOf(
        landed,
        facts([{ version: '0.3.0', at: at(5), issueIds: ['i1'] }], [issue('i2', at(8), 'main')]),
      ),
    ).toBeNull();
  });

  it('is null with no roster, no production read or an unparsable version', () => {
    expect(
      laterCarrierOf(
        { ...landed, issueIds: [] },
        facts([{ version: '0.3.0', at: at(5), issueIds: [] }]),
      ),
    ).toBeNull();
    expect(laterCarrierOf(landed, { production: null, issues: new Map() })).toBeNull();
    expect(laterCarrierOf({ ...landed, version: 'x' }, facts([]))).toBeNull();
  });
});

describe('a landed release read through turnOf with servedBy', () => {
  const POLICY = {
    strict: false,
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
  };
  const turn = (servedBy: string | null, required: boolean) =>
    turnOf({
      state: 'landed',
      version: '0.2.0',
      projectId: 'p1',
      runId: 'r1',
      merges: null,
      landedOn: 'dev',
      servedBy,
      released: null,
      required,
      production: true,
      approval: null,
      approvers: [{ id: 'u', name: 'Bea', kind: 'human' }],
      admins: ['Ada'],
      owes: releaseOwesOf(POLICY, []),
      viewer: null,
      gates: [],
      inFlight: null,
      testing: null,
    });

  it('reads done naming the carrier, required or not, with no line placing it', () => {
    for (const required of [true, false]) {
      const t = turn('0.40.0', required);
      expect(t.attentionGroup).toBe('done');
      expect(t.waitingOn.rule).toContain('0.40.0');
    }
  });

  it('still waits where no later release carries it', () => {
    expect(turn(null, true).attentionGroup).not.toBe('done');
    expect(turn(null, false).attentionGroup).not.toBe('done');
  });
});
