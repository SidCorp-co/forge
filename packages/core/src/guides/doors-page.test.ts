// @direct-test-of packages/core/src/guides/served.ts
// FB-1632: the card page is asked for a door by whatever name the asker holds, a route's parameters
// spelled its own way or the group name a map prints, and answers with the card or the group's doors.

import { describe, expect, it } from 'vitest';
import { doorNames, mergedLine, provideDoorCatalog, tier0Map } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { guideRoutes } from './routes.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });

const ask = async (door: string) => {
  const res = await guideRoutes.request(`/guides/doors.md?door=${encodeURIComponent(door)}`);
  return { status: res.status, text: await res.text() };
};

describe('the card page finds a door whatever its route parameters are called (FB-1632)', () => {
  const rest = servedDoorCatalog()
    .doors.filter((d) => d.card)
    .flatMap((d) => [...(d.surface === 'rest' ? [d.id] : []), ...(d.twins ?? [])])
    .filter((id) => id.includes('/:'));

  it('answers each carded route with its parameters renamed with the card of the route', async () => {
    expect(rest).toContain('POST /api/projects/:projectId/release-batches');
    const missed: string[] = [];
    for (const id of rest) {
      const whole = await ask(id);
      const renamed = await ask(id.replace(/\/:[A-Za-z_]+/g, '/:other'));
      if (renamed.status !== 200 || renamed.text !== whole.text) missed.push(id);
    }
    expect(missed).toEqual([]);
  });

  it('answers the release cut under the name the report asked it by', async () => {
    const asked = await ask('POST /api/projects/:id/release-batches');
    expect(asked).toEqual(await ask('POST /api/projects/:projectId/release-batches'));
    expect(asked.status).toBe(200);
  });

  it('answers a route with its parameters filled in with the card', async () => {
    const filled = await ask(
      'POST /api/projects/d1bb4907-74d9-4228-85ff-76121523af7d/release-batches',
    );
    expect(filled).toEqual(await ask('POST /api/projects/:projectId/release-batches'));
    expect(filled.status).toBe(200);
  });
});

describe('every entry of the master map leads to a card (FB-1632)', () => {
  const catalog = servedDoorCatalog();
  const map = tier0Map(catalog.doors, 'master').text;
  const groups = [...map.matchAll(/(?<=→ | · )([a-z_]+)\.\*(?: \((\d+)\))?/g)].map((m) => ({
    name: m[1] as string,
    count: Number(m[2] ?? 1),
  }));

  it('opens each group the map prints and then each door the group lists', async () => {
    expect(groups.map((g) => g.name)).toContain('releases');
    const names = doorNames(catalog.doors);
    for (const { name, count } of groups) {
      const group = await ask(name);
      expect(group.status, `${name}: ${group.text}`).toBe(200);
      expect(await ask(`${name}.*`), name).toEqual(group);
      const listed = [...group.text.matchAll(/^- `([a-z_]+\.[a-z_0-9]+)`.*: when .+$/gm)].map(
        (m) => m[1] as string,
      );
      expect(listed.length, name).toBeGreaterThanOrEqual(count);
      for (const door of listed) {
        const card = await ask(door);
        expect(card.status, `${door}: ${card.text}`).toBe(200);
        const id = catalog.doors.find((d) => names.get(d.id) === door)?.id;
        expect(card.text.startsWith(`# \`${id}\``), door).toBe(true);
      }
    }
  });

  it('ends on a line naming the card page as the way to the acts it merged', () => {
    expect(map.split('\n').at(-1)).toBe(mergedLine);
    expect(mergedLine).toContain('guides/doors.md?door=<tool>');
  });
});
