// ISS-708 c2: a host's own words may echo the credential it was sent; none reaches the refusal.
import { describe, expect, it } from 'vitest';
import { SourceHostCallError } from '../integrations/source-host/index.js';
import { hostCallRefused } from './source-door.js';

describe('a host failure said as HOST_UNAVAILABLE', () => {
  it('carries no credential the host echoed, in its message or in what the host said', () => {
    const planted = 'PRIVATE-TOKEN: planted-secret-0123456789';
    const err = new SourceHostCallError(404, `GET /x returned HTTP 404 (${planted})`, planted);
    const refusal = hostCallRefused(err);
    expect(JSON.stringify(refusal.message)).not.toContain('planted-secret-0123456789');
  });

  it("keeps the host's plain words", () => {
    const err = new SourceHostCallError(404, 'GET /x returned HTTP 404', '404 Project Not Found');
    expect(hostCallRefused(err).message).toContain('404 Project Not Found');
  });
});
