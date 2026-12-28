// ISS-2289 c88: a POST to a design's `approve` is told the call that approves or returns a design.
import { describe, expect, it } from 'vitest';
import { unservedRefusal } from './nearest-routes.js';

const P = '/api/projects/7c1b3a52-0d1e-4c55-9d42-3f0c2b8e9a10';
const DECISION = 'POST /api/projects/{id}/workflows/{workflow}/design/decision';

describe('the not-found answer names the nearest served calls', () => {
  it('planted: POST …/design/approve lists the design decision call', () => {
    const said = unservedRefusal('POST', `${P}/workflows/checkout-flow/design/approve`);
    expect(said.details?.nearest).toContain(DECISION);
    expect(said.message).toContain(DECISION);
  });

  it('a return or reject asked as a path is sent there too', () => {
    for (const word of ['return', 'reject']) {
      expect(
        unservedRefusal('POST', `${P}/workflows/checkout-flow/design/${word}`).details?.nearest,
      ).toContain(DECISION);
    }
  });

  it('a path outside /api lists nothing', () => {
    expect(unservedRefusal('GET', '/nowhere/design/approve').details).toBeUndefined();
  });
});
