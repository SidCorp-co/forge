// ISS-2222: a door report takes a REST door by the name its map and card give it.
import { describe, expect, it } from 'vitest';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { reportedDoor } from './door-report.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });

describe('a door report names a REST door by its map name (ISS-2222)', () => {
  it('integration.change_requests is the change-request open route', () => {
    const r = reportedDoor('integration.change_requests');
    expect(r).toMatchObject({
      ok: true,
      door: { id: 'POST /api/projects/:projectId/integrations/source/change-requests' },
    });
  });

  it('an MCP action keeps its own id, and a name no door holds is refused by name', () => {
    expect(reportedDoor('feedback.submit')).toMatchObject({
      ok: true,
      door: { id: 'feedback.submit' },
    });
    expect(reportedDoor('integration.no_such_door')).toMatchObject({
      code: 'DOOR_REPORT_UNKNOWN_DOOR',
    });
  });
});

describe('a door report names a served route as a refusal writes it (ISS-2402 c16)', () => {
  it.each([
    'support/master-posts/threads/:thread',
    "forge-runner api 'projects/<projectId>/support/master-posts/threads/abc/images?rid=r'",
    'GET support/master-posts/threads/:thread/files',
    '/api/projects/:id/support/master-posts',
  ])('%s', (ref) => {
    expect(reportedDoor(ref)).toMatchObject({ ok: true });
  });

  it('a path nothing serves is still refused by name', () => {
    expect(reportedDoor('support/no-such-thing')).toMatchObject({
      code: 'DOOR_REPORT_UNKNOWN_DOOR',
    });
  });
});
