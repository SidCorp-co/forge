// @direct-test-of CLAUDE.md
// @direct-test-of .forge/conformance.json
// @direct-test-of packages/runner/crates/runner-workspace/assets/forge-master-skill.md
// REQ-140 BC-1 (ISS-2431 c3): what a session reads before its first step fits the stated session budget,
// measured in bytes as served. Before (2026-12-21): drive 62 KB issue-flow plus a 17.8 KB CLAUDE.md, master
// 55 KB forge-master plus the same and its 10 KB skill, room-agent 117 KB.
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { provideTeachingReader } from '../knowledge/teaching.js';
import { seededReader } from '../knowledge/teaching-seed.fixture.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { guideRoutes } from './routes.js';

const ROOT = new URL('../../../../', import.meta.url);
const budget = (
  JSON.parse(readFileSync(new URL('.forge/conformance.json', ROOT), 'utf8')) as {
    checkers: Record<string, { sessionBudgetBytes?: number }>;
  }
).checkers['teaching-literals']?.sessionBudgetBytes;
const file = (path: string) => readFileSync(new URL(path, ROOT));
const guide = async (slug: string) =>
  Buffer.from(await (await guideRoutes.request(`/guides/${slug}.md`)).text());

const SESSIONS: ReadonlyArray<[string, () => Promise<Buffer[]>]> = [
  ['a drive run', async () => [file('CLAUDE.md'), await guide('issue-flow')]],
  [
    'a project master',
    async () => [
      file('CLAUDE.md'),
      file('packages/runner/crates/runner-workspace/assets/forge-master-skill.md'),
      await guide('forge-master'),
    ],
  ],
  ['a room agent', async () => [await guide('room-agent')]],
];

beforeAll(() => {
  provideTeachingReader(seededReader);
  provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });
});

describe('a session starts inside the stated session budget', () => {
  it('states the budget in the knowledge axis', () => {
    expect(budget).toBeGreaterThan(0);
  });

  it.each(SESSIONS)('%s reads its start inside the budget', async (session, read) => {
    const bytes = (await read()).reduce((n, b) => n + b.length, 0);
    expect(bytes, `${session} starts on ${bytes} bytes`).toBeLessThanOrEqual(budget ?? 0);
  });
});
