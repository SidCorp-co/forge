// @direct-test-of packages/core/src/issues/delivery-head.ts
import { describe, expect, it, vi } from 'vitest';

const MR_HEAD = '4d2198e9d95a'.padEnd(40, '0');
const CAPTURE = '39587a27d'.padEnd(40, '1');

const port = vi.hoisted(() => ({ heads: null as Map<string, unknown> | null }));
vi.mock('./ports.js', () => ({ deliveryHeadsOf: async () => port.heads }));

import { withDeliveryHeads } from './delivery-head.js';

const row = (id: string) => ({
  id,
  workState: { step: 'build', branch: 'run/work', headSha: CAPTURE },
});

describe('withDeliveryHeads', () => {
  it('serves the merge request head where a run captured another sha', async () => {
    port.heads = new Map([['i1', { sha: MR_HEAD, branch: 'mr/5009', basis: '!5009 is open' }]]);
    const [out] = await withDeliveryHeads('p1', [row('I1')]);
    expect(out?.workState).toMatchObject({
      step: 'build',
      headSha: MR_HEAD,
      branch: 'mr/5009',
      captured: { headSha: CAPTURE, branch: 'run/work' },
    });
  });

  it('leaves the capture as the head on a project that merges no requests', async () => {
    port.heads = null;
    const [out] = await withDeliveryHeads('p1', [row('i1')]);
    expect(out?.workState?.headSha).toBe(CAPTURE);
  });

  it('shows no head, not the capture, where the request has none', async () => {
    port.heads = new Map([['i1', { sha: null, branch: null, basis: 'no request linked' }]]);
    const [out] = await withDeliveryHeads('p1', [row('i1')]);
    expect(out?.workState?.headSha).toBeNull();
  });
});
