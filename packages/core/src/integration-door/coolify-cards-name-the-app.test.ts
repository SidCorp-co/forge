// @direct-test-of packages/core/src/integration-door/cards.ts
// ISS-2404 c6 (FB-1881): a call changing a Coolify app is built from its card alone, the app named

import { describe, expect, it } from 'vitest';
import { type CatalogDoor, cardText } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';

const catalog = servedDoorCatalog();
const APP_CHANGING = [
  'PUT /api/projects/:projectId/integrations/coolify/env/:key',
  'DELETE /api/projects/:projectId/integrations/coolify/env/:key',
  'PUT /api/projects/:projectId/integrations/coolify/mounts',
];

const card = (id: string) =>
  cardText(catalog.doors.find((d) => d.id === id) as CatalogDoor)
    .replace(/\s+/g, ' ')
    .replace(/’/g, "'");

describe('each card of a call that changes a Coolify app says how to name the app', () => {
  it.each(APP_CHANGING)('%s', (id) => {
    const text = card(id);
    expect(text).toContain("`integrationId` is the deploy binding's id, never the connection's");
    expect(text).toContain('`resourceUuid` is one application that binding deploys');
    const read = /GET (\/api\/projects\/:projectId\/integrations\/coolify) /.exec(text)?.[1];
    expect(read, 'the card names where both are read').toBeDefined();
    expect(catalog.servedRoute(`GET ${read}`)).toBe(`GET ${read}`);
    expect(text).toContain('`integrations[].id`, `integrations[].targets[].resourceUuid`');
    expect(text).toContain('send `integrationId` where the project holds several bindings');
    expect(text).toContain('`resourceUuid` where the binding deploys several applications');
    expect(text).toContain(
      'refused COOLIFY_INTEGRATION_UNRESOLVED or COOLIFY_TARGET_UNRESOLVED, naming what to send, with nothing written',
    );
  });
});
