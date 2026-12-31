// @direct-test-of packages/core/src/support/master-ledger-cards.ts
// @direct-test-of packages/core/drizzle/migrations/0882_the_master_rooms_guide_names_the_owed_list_and_the_thread_read.sql
// @direct-test-of packages/core/src/support/room-cards.ts
// @direct-test-of packages/core/src/masters/owed-request-slips.ts
// ISS-2288 c49, c117, c130 (ISS-2251, FB-1551, FB-1639): what a master reads names the owed list and the thread read.
import { describe, expect, it } from 'vitest';
import { guideAsRead } from '../../tests/helpers/room-agent-guide.fixture.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { requestSlipsLine } from '../masters/owed-request-slips.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { ROOM_ACT_CARDS } from '../support/room-cards.js';
import { guideRoutes } from './routes.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });

const SETTLES = 'POST /api/projects/:id/support/master-settles';
const THREAD_READ = '/support/master-posts/threads/';
const flat = (t: string) => t.split(/\s+/).join(' ');
const read = async (path: string) => {
  const res = await guideRoutes.request(path);
  expect(res.status, path).toBe(200);
  return flat(await res.text());
};

describe('a master told a result may be owed reaches the owed list (c130)', () => {
  it('the pass line naming late reactions names the owed list with a working call', () => {
    const line = requestSlipsLine([
      {
        id: 'm1',
        rid: 'hrm',
        thread: 't1',
        at: '2026-12-28T08:00:00.000Z',
        slips: ['no-reaction-in-10-min'],
      },
    ]);
    expect(line).toContain(
      "`forge-runner api 'projects/<projectId>/support/master-owed?rid=<room>&thread=<thread>'`",
    );
    expect(line).toContain('one not on it needs no result from it');
  });

  it('the map and the settle card name the owed list, and say what it holds and what is not on it', async () => {
    expect(await read('/guides/doors.md?audience=master')).toContain(
      'what is still owed: `GET /api/projects/:id/support/master-owed`',
    );
    const card = await read(`/guides/doors.md?door=${encodeURIComponent(SETTLES)}`);
    expect(card).toContain(
      '`GET /api/projects/:id/support/master-owed?rid=<room>&thread=<thread>`',
    );
    expect(card).toContain('every message now owed to your project');
    expect(card).toContain('one not on it needs none from you');
    expect(card).toContain('master-posts/threads');
  });

  it('the rooms page names the owed list beside the settle, and the thread read', () => {
    const page = flat(guideAsRead('forge-master')?.body ?? '');
    expect(page).toContain('`GET projects/<projectId>/support/master-owed`');
    expect(page).toContain('one not on it needs no result from you');
    expect(page).toContain(THREAD_READ);
  });
});

describe('nothing owed is not "no answer yet" (c49)', () => {
  it('the settle card teaches reading the thread before carrying a hold on a person', async () => {
    const card = await read(`/guides/doors.md?door=${encodeURIComponent(SETTLES)}`);
    expect(card).toContain('a hold you carry waits on a person in a thread');
    expect(card).toContain('nothing owed is not “no answer yet”');
  });
});

describe('support.thread names the read a master uses (c117)', () => {
  it('says it is the room session’s alone and names the master thread read', () => {
    const card = flat(JSON.stringify(ROOM_ACT_CARDS.thread));
    expect(card).toContain('a project’s master reads a thread');
    expect(card).toContain(`GET /api/projects/:id${THREAD_READ}:thread?rid=<room>`);
  });
  it('names the same read for a bound room’s recent top-level messages and threads (FB-1857)', () => {
    const card = flat(JSON.stringify(ROOM_ACT_CARDS.thread));
    expect(card).toContain(
      'recent top-level messages and threads with the room’s rid as `:thread`',
    );
  });
});
