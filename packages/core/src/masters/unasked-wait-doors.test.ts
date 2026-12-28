// @direct-test-of packages/core/src/masters/owed-stale.ts
// ISS-2283 c119 (FB-1715): Sidcorp Mail's master followed the unasked-wait line on its ISS-70 (a
// mailbox check only a team member can make) on 28 December 2026 and was refused QUESTION_REFUSED
// (options binding one call with no fingerprint), then QUESTION_AGENT_DECIDES (a standard project).
// Planted red: the line showed that question on every profile. Each call the line shows is sent
// through the checks a master's call meets, and the issue leaves the line once the ask is recorded.
import { DECISION_RECORD_FIELDS } from '@forge/contracts/record-events';
import { supportMasterPostRequestSchema } from '@forge/contracts/support-channel';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const profile = vi.hoisted(() => ({ now: 'standard' as 'standard' | 'strict' | 'yolo' }));
vi.mock('../project-config/index.js', async (orig) => ({
  ...(await orig<object>()),
  readGateProfile: async () => profile.now,
}));

const { owedBlockerOf } = await import('../questions/owed.js');
const { checkAnswer } = await import('../questions/write.js');
const { unaskedWaitOf } = await import('../issues/unasked-person-wait.js');
const { unaskedWaitLine } = await import('./owed-stale.js');

const since = new Date('2026-12-28T10:20:00Z');
const now = new Date('2026-12-28T12:23:00Z');
const PROJECT = '00000000-0000-4000-8000-0000000000aa';
const ISSUE = '00000000-0000-4000-8000-0000000000bb';
const MESSAGE = 'awJYu3uZRCCJ4XFiz';
const parked = {
  at: since,
  decision: null,
  why: 'waits on Hoa reading the test mail in her own mailbox',
  condition: null,
};

const lineFor = (p: 'standard' | 'strict' | 'yolo') =>
  unaskedWaitLine([
    {
      profile: p,
      issueId: ISSUE,
      key: 'ISS-70',
      status: 'needs_info',
      who: 'Hoa',
      hours: 2,
      since: since.toISOString(),
      rule: 'person-wait-unasked',
    },
  ]);
const bodyAfter = (line: string, door: string) => {
  const at = line.indexOf(`api ${door} -X POST -d '`);
  if (at < 0) return null;
  const from = line.indexOf("'", at) + 1;
  return JSON.parse(line.slice(from, line.indexOf("'", from)));
};
const fill = (v: unknown): unknown =>
  JSON.parse(
    JSON.stringify(v)
      .replaceAll('<id>', ISSUE)
      .replaceAll('<its message id>', MESSAGE)
      .replace(/<[^>]+>/g, 'Hoa'),
  );

describe('the unasked-wait line gives only asks Forge takes, on each gate profile (c119)', () => {
  beforeEach(() => {
    profile.now = 'standard';
  });

  it.each(['standard', 'yolo'] as const)(
    'on a %s project it says the matter is the master’s and shows no question to the person',
    async (p) => {
      profile.now = p;
      const line = lineFor(p);
      expect(line).toContain(`Forge leaves the matter to you on this \`${p}\` project`);
      expect(bodyAfter(line, 'questions')).toBeNull();
      await expect(
        owedBlockerOf({ projectId: PROJECT, blockerKind: 'human', askedByAgent: true }),
      ).rejects.toThrow(/^QUESTION_AGENT_DECIDES:/);
    },
  );

  it.each(['standard', 'yolo', 'strict'] as const)(
    'on a %s project the room ask and the recorded ask are taken, and the issue leaves the line',
    (p) => {
      const line = lineFor(p);
      const post = fill(bodyAfter(line, 'projects/<projectId>/support/master-posts'));
      expect(supportMasterPostRequestSchema.safeParse(post).success).toBe(true);
      const decision = fill(bodyAfter(line, 'issues/<id>/events')) as {
        kind: string;
        contract: number;
        fields: { key: string; value: string }[];
      };
      expect(decision).toMatchObject({ kind: 'decision', contract: 1 });
      for (const f of decision.fields)
        expect(DECISION_RECORD_FIELDS as readonly string[]).toContain(f.key);
      const field = (k: string) => decision.fields.find((f) => f.key === k)?.value ?? '';
      expect(unaskedWaitOf({ latest: parked, questions: [], people: [], now })).not.toBeNull();
      expect(
        unaskedWaitOf({
          latest: { at: now, decision: field('decision'), why: field('why'), condition: null },
          questions: [],
          people: [],
          now: new Date(now.getTime() + 3 * 3_600_000),
          postedAsks: new Set([MESSAGE]),
        }),
      ).toBeNull();
    },
  );

  it('on a strict project the serious question it shows passes the option and owing checks', async () => {
    profile.now = 'strict';
    const body = fill(bodyAfter(lineFor('strict'), 'questions')) as {
      options: Parameters<typeof checkAnswer>[0] extends infer A
        ? A extends { options: infer O }
          ? O
          : never
        : never;
      recommendedOptionId: string;
      serious: boolean;
    };
    expect(() =>
      checkAnswer({
        shape: 'choice',
        options: body.options,
        recommendedOptionId: body.recommendedOptionId,
      }),
    ).not.toThrow();
    await expect(
      owedBlockerOf({
        projectId: PROJECT,
        blockerKind: 'human',
        serious: body.serious,
        askedByAgent: true,
      }),
    ).resolves.toBe('human');
  });
});
