// ISS-2222 c2 (ISS-2289 c16): a door report naming a REST door by the name its map and card give it
// (`integration.change_requests`, the change-request open) was refused DOOR_REPORT_UNKNOWN_DOOR,
// since only MCP action ids were read; it is filed on that route, and a name no door holds is still
// refused by name.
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
    expect(reportedDoor('feedback.submit')).toMatchObject({ ok: true, door: { id: 'feedback.submit' } });
    expect(reportedDoor('integration.no_such_door')).toMatchObject({
      code: 'DOOR_REPORT_UNKNOWN_DOOR',
    });
  });
});
