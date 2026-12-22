// ISS-1833 (FB-1126, a live judge reopened it): a BA is sent to product-role, which named neither staging-only
// work nor the `on_hold` park, and the room-agent guide pointed at the issue-flow guide for parks that live
// in pipeline-and-issue-lifecycle.
//
// @direct-test-of packages/core/src/guides/room-agent-guide.ts
// @direct-test-of packages/core/src/guides/product-role-guide.ts

import { describe, expect, it } from 'vitest';
import { ROOM_AGENT_GUIDE } from '../../tests/helpers/room-agent-guide.fixture.js';
import { PRODUCT_ROLE_GUIDE } from './product-role-guide.js';

describe('where staging-only work is taught', () => {
  it('the product-role guide names the on_hold park and where its section lives', () => {
    expect(PRODUCT_ROLE_GUIDE.body).toContain('staging only');
    expect(PRODUCT_ROLE_GUIDE.body).toContain('`on_hold`');
    expect(PRODUCT_ROLE_GUIDE.body).toContain('pipeline-and-issue-lifecycle');
  });

  it('the room-agent guide points at the guide that holds the parks, never the issue-flow guide', () => {
    expect(ROOM_AGENT_GUIDE.body).toContain('the pipeline-and-issue-lifecycle guide, the parks');
    expect(ROOM_AGENT_GUIDE.body).not.toContain('the issue-flow guide, the parks');
  });
});
