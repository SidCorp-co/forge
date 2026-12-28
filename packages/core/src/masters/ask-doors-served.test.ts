// @direct-test-of packages/core/src/masters/owed-stale.ts
// @direct-test-of packages/core/src/masters/owed-room-asks.ts

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { openCaseRequestSchema } from '@forge/contracts/cases';
import { supportMasterPostRequestSchema } from '@forge/contracts/support-channel';
import { describe, expect, it } from 'vitest';
import { roomAsksLine } from './owed-room-asks.js';
import { unaskedWaitLine } from './owed-stale.js';

// the routes core serves, as the generated contract lists them
const contract = JSON.parse(
  readFileSync(resolve(import.meta.dirname, '../../contracts/forge-api.openapi.json'), 'utf8'),
) as { paths: Record<string, Record<string, unknown>> };
const routes = Object.entries(contract.paths).flatMap(([path, ops]) =>
  Object.keys(ops).map(
    (m) => new RegExp(`^${m.toUpperCase()} ${path.replace(/\{[^}]+\}/g, '[^/]+')}$`),
  ),
);
const servedDoor = (door: string) => routes.some((r) => r.test(door.replace(/<[^>]+>/g, 'x')));

/** Every `forge-runner api <path> -X <METHOD>` a line names, as `METHOD /api/<path>`. */
const doorsNamed = (line: string) =>
  [...line.matchAll(/forge-runner api '?([^\s'`]+)'?(?: -X ([A-Z]+))?/g)].map(
    (m) => `${m[2] ?? 'GET'} /api/${(m[1] ?? '').split('?')[0]}`,
  );
const bodyOf = (line: string, door: string) => {
  const at = line.indexOf(`api ${door} -X POST -d '`);
  const from = line.indexOf("'", at) + 1;
  return JSON.parse(line.slice(from, line.indexOf("'", from)));
};

// sidchat ISS-671: a wait on a team member, two hours old, nobody asked; and one room message past 2 hours
const unasked = unaskedWaitLine([
  {
    projectId: 'p',
    issueId: 'i-671',
    key: 'ISS-671',
    status: 'open',
    who: 'Lucy',
    since: '2026-12-27T10:00:00Z',
    hours: 2,
    stage: 'master',
    rule: 'person-wait-unasked',
  },
] as never);
const overdue = roomAsksLine([
  {
    id: 'm1',
    rid: 'r1',
    thread: 't1',
    question: 'is the export ready?',
    sinceMs: 3 * 3_600_000,
    heard: { author: 'lucy', messageId: 'x1', edit: false, overdue: true },
  },
]);

describe('FB-1645: what a brief tells a master to put to a person names a door Forge serves', () => {
  it.each([
    ['the unasked wait on a team member', unasked],
    ['the room message past 2 hours', overdue],
  ])('%s names no removed route, and every door it names is served', (_what, line) => {
    expect(line).not.toMatch(/master-ask/i);
    const named = doorsNamed(line);
    expect(named.length).toBeGreaterThan(0);
    expect(named.filter((d) => !servedDoor(d))).toEqual([]);
  });

  it('the unasked wait asks on the issue, so it is no longer listed, and reaches a team member in the room', () => {
    expect(doorsNamed(unasked)).toEqual(
      expect.arrayContaining([
        'POST /api/questions',
        'POST /api/projects/<projectId>/support/master-posts',
      ]),
    );
    const settles = unasked.slice(unasked.indexOf('"answers"'), unasked.indexOf('}`') + 1);
    const post = supportMasterPostRequestSchema.safeParse({
      ...bodyOf(unasked, 'projects/<projectId>/support/master-posts'),
      ...JSON.parse(
        `{${settles.replace('<its id>', '00000000-0000-4000-8000-000000000001').replace('<their message>', '00000000-0000-4000-8000-000000000002')}}`,
      ),
    });
    expect(post.success).toBe(true);
    expect(bodyOf(unasked, 'questions')).toMatchObject({
      issueId: '<id>',
      recommendedOptionId: 'a',
    });
  });

  it('the overdue message puts the blocker to the owner in a case the door takes as written', () => {
    const body = bodyOf(overdue, 'projects/<projectId>/cases');
    expect(openCaseRequestSchema.safeParse(body).success).toBe(true);
    expect(body).toMatchObject({ as: 'master', waitOn: { role: 'owner' } });
  });
});
