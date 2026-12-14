// REQ-127 BC-4 (ISS-1779): the weekly report counts agent stalls and total waiting time per gate.

import { ReportFrameSchema } from '@forge/contracts/report-queries';
import { describe, expect, it, vi } from 'vitest';
import type { AuditedAct } from '../credentials/refused-acts.js';

const acts = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('../credentials/refused-acts.js', () => ({ actsOfRefusedTokens: acts.read }));

const { foldStalls, gateOfCode, gateStallRows, gateStallsFrame, gateStalls } = await import(
  './gate-stalls.js'
);

const T0 = new Date('2026-12-10T08:00:00.000Z');
const at = (h: number) => new Date(T0.getTime() + h * 3_600_000);
const act = (
  h: number,
  over: Partial<AuditedAct> & Pick<AuditedAct, 'resultCode'>,
): AuditedAct => ({
  tokenId: 't1',
  tool: 'rest',
  action: 'POST /api/issues/i1/merge',
  refusalCode: null,
  at: at(h),
  ...over,
});
const refused = (h: number, code: string, over: Partial<AuditedAct> = {}) =>
  act(h, { resultCode: 'error', refusalCode: code, ...over });

describe('gate-stalls', () => {
  it('names the gate a code belongs to, a kernel rule, or its door; none for any other code', () => {
    expect(gateOfCode('MERGE_CHECK_MISSING')).toBe('merge_check');
    expect(gateOfCode('RELEASE_AWAITING_APPROVAL')).toBe('release_approval');
    expect(gateOfCode('NOT_THE_HOLDER')).toBe('run_holder');
    expect(gateOfCode('CASE_RESOLVED')).toBe('case: CASE_RESOLVED');
    expect(gateOfCode('PAT_NOT_A_DOOR_CODE')).toBeNull();
  });

  it('one stall per gate: first refusal to the success of the same act, repeats counted once', () => {
    const stalls = foldStalls([
      refused(0, 'MERGE_CHECK_MISSING'),
      refused(1, 'MERGE_CHECK_MISSING'),
      act(3, { resultCode: 'ok' }),
    ]);
    expect(stalls).toEqual([
      { gate: 'merge_check', startedAt: at(0), endedAt: at(3), refusals: 2 },
    ]);
  });

  it('a success of another act, or by another token, ends nothing', () => {
    const stalls = foldStalls([
      refused(0, 'MERGE_CHECK_MISSING'),
      act(1, { resultCode: 'ok', action: 'POST /api/issues/i2/merge' }),
      act(2, { resultCode: 'ok', tokenId: 't2' }),
    ]);
    expect(stalls.map((s) => s.endedAt)).toEqual([null]);
  });

  it('totals the wait per gate, open stalls running to now, and counts only stalls begun in the window', () => {
    const now = at(10);
    const stalls = foldStalls([
      refused(-100, 'MERGE_CHECK_MISSING'),
      act(-99, { resultCode: 'ok' }),
      refused(0, 'MERGE_CHECK_MISSING'),
      act(2, { resultCode: 'ok' }),
      refused(4, 'RELEASE_AWAITING_APPROVAL', { action: 'POST /api/x/deploy' }),
      refused(5, 'RELEASE_AWAITING_APPROVAL', { tokenId: 't2', action: 'POST /api/x/deploy' }),
      refused(6, 'NOT_A_GATE_CODE'),
    ]);
    const rows = gateStallRows(stalls, { from: at(-24), until: now }, now);
    expect(rows).toEqual([
      {
        gate: 'release_approval',
        stalls: 2,
        open: 2,
        refusals: 2,
        waitMs: (6 + 5) * 3_600_000,
        longestMs: 6 * 3_600_000,
      },
      {
        gate: 'merge_check',
        stalls: 1,
        open: 0,
        refusals: 1,
        waitMs: 2 * 3_600_000,
        longestMs: 2 * 3_600_000,
      },
    ]);
    const frame = gateStallsFrame(rows);
    expect(ReportFrameSchema.safeParse(frame).success).toBe(true);
    expect(frame.rows[0]).toMatchObject({ gate: 'release_approval', stalls: 2, waitHours: 11 });
  });

  it('runs over a week by default, reading the log from its start', async () => {
    const now = new Date('2026-12-14T00:00:00.000Z');
    acts.read.mockResolvedValue([refused(0, 'MERGE_CHECK_MISSING')]);
    const frame = await gateStalls.run(
      { projectId: 'p', now, viewer: {} as never },
      gateStalls.descriptor.params.parse({}),
    );
    expect(acts.read).toHaveBeenCalledWith('p', new Date('2026-12-07T00:00:00.000Z'));
    expect(frame.rows).toHaveLength(1);
  });
});
