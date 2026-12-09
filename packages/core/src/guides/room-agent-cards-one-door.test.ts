// @direct-test-of packages/core/src/support/work-cards.ts
// @direct-test-of packages/core/src/support/room-cards.ts
// @direct-test-of packages/core/src/support/channel-read.ts
// ISS-1592 (two judges reading the served room-agent guide): the support.releases card told the
// agent to answer a release question from `holds` (what it waits for, each issue not ready), a
// midway state the guide's one-outcome rule refuses in a users' room; the support.route card sent a
// Forge problem to Forge in its purpose and worked example while its situation line sent a Forge
// gap to the driver's case. Each sentence is pinned on the SERVED guide text, not the card object.
// ISS-1595: the guide is read as `GET /api/guides/room-agent.md` serves it, whitespace collapsed to
// one space as every served-guide test reads it, so a worked example reverted to `"to": "forge"` reads
// with its space and a guard written without one never goes red.
import { describe, expect, it } from 'vitest';
import { cardText, doorCatalog, provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { guideRoutes } from './routes.js';
import { doorNamed } from './served.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });

async function servedRoomAgent(): Promise<string> {
  const res = await guideRoutes.request('/guides/room-agent.md');
  expect(res.status, 'the room-agent guide is not served').toBe(200);
  return (await res.text()).replace(/\s+/g, ' ');
}

const served = await servedRoomAgent();

describe('the served room-agent guide teaches one outcome and one Forge door (ISS-1592)', () => {
  it('a release question is read from holds and told only as live, not live yet, or when', () => {
    expect(served).toContain(
      "read support.releases' `holds` for what the release waits for; tell the person only live, not live yet, or when, never a wait time or a count of issues or criteria, and in a users' room a reaction until that outcome, and one line of what is known where they ask",
    );
    expect(served).not.toContain('what it waits for and since when');
  });

  it('a question whether one issue is fixed, done or live is told as the releases card tells it', () => {
    expect(served).toContain(
      'tell the person only live, not live yet, or when, in your own words; merged and awaiting release is not live yet, never its status or what it waits on, and in a users’ room a reaction until that outcome, and one line of what is known where they ask',
    );
    expect(served).not.toContain('its status now, what its notes say works and what it waits on');
    expect(served).not.toContain('merged and waiting for a release');
  });

  it('a feedback or release-decision reply is not a midway state', () => {
    // support.feedback is an ops read, served in no room-agent door list: its card is read as the
    // door catalog renders it into a guide, whitespace collapsed the same way
    const door = doorNamed(doorCatalog(), 'support.feedback');
    if (!door) throw new Error('no support.feedback door');
    expect(cardText(door, 3).replace(/\s+/g, ' ')).toContain(
      'read support.feedback { project, key } and, once it has an outcome, tell them that in plain words; a reaction until then, and one line of what is known where they ask',
    );
    expect(served).not.toContain('what the release waits for now');
    expect(served).toContain(
      'then your next reply gives what follows: live, not live yet, or when',
    );
  });

  it('the route card sends only a technical act or a business rule, and a Forge gap goes to the driver case', () => {
    expect(served).toContain(
      'Sends a need where it belongs: a technical act to one Technical member, a business rule to one Product member.',
    );
    expect(served).not.toContain('a Forge problem to Forge');
    expect(served).not.toMatch(/["']?to["']?\s*:\s*["']forge["']/);
    expect(served).toContain('support.case_say { title, body, thread, waitOn: { role: master } }');
  });
});
