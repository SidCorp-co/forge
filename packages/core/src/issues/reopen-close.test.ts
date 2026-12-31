/**
 * One shape per details key (ISS-2389): `details.unmet` is the `{criterion, why}[]` list wherever it
 * is set, so the reopen refusal can name each criterion; the count of `unmet` sent rides `unmetSent`.
 *
 * @direct-test-of packages/core/src/issues/reopen-close.ts
 * @direct-test-of packages/core/src/issues/close-in-scope.ts
 */

import { describe, expect, it } from 'vitest';
import { unmetUnread } from './close-in-scope.js';
import { withPassRoute } from './reopen-close.js';

const back = {
  code: 'REOPEN_NOT_BY_REQUIREMENT_FAIL',
  detail: 'the reopen cites no requirement fail.',
  details: { from: 'reopen', to: 'closed' },
} as const;

const ctxSending = (n: number) =>
  ({
    from: 'reopen',
    to: 'closed',
    facts: {
      closeScope: {
        unmet: Array.from({ length: n }, (_, i) => ({ criterion: i + 1, to: 'requirement' })),
        issues: new Map(),
      },
    },
  }) as never;

describe('UNMET_NOT_APPLICABLE inside the reopen refusal', () => {
  it('carries the count sent as unmetSent, never under unmet', () => {
    const fault = unmetUnread(ctxSending(2), 'it closes on its verdicts');
    expect(fault?.code).toBe('UNMET_NOT_APPLICABLE');
    expect(fault?.details).toEqual({ from: 'reopen', to: 'closed', unmetSent: 2 });
  });

  it('is named by the reopen refusal, its unmet list empty, where the count once threw', () => {
    const passed = unmetUnread(ctxSending(1), 'it closes on its verdicts');
    if (!passed) throw new Error('unmetUnread returned no fault for one entry sent');
    const fault = withPassRoute(back, passed);
    expect(fault.detail).toContain('Send the close without `unmet`');
    expect(fault.details).toEqual({
      from: 'reopen',
      to: 'closed',
      unmet: [],
      passes: 'UNMET_NOT_APPLICABLE',
    });
  });

  it('still names each criterion a live-unmet fault lists', () => {
    const fault = withPassRoute(back, {
      code: 'CLOSE_LIVE_CRITERION_UNMET',
      detail: 'unused',
      details: { unmet: [{ criterion: 2, why: 'it has no verdict since the reopen' }] },
    });
    expect(fault.detail).toContain('today: criterion 2: it has no verdict since the reopen.');
    expect(fault.details).toMatchObject({ unmet: [{ criterion: 2 }] });
  });
});
