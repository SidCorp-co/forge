// @direct-test-of packages/core/src/masters/owed-stale.ts
// ISS-2283 c119 (FB-1715): Sidcorp Mail ISS-70's master followed the line and was refused
// QUESTION_REFUSED, then QUESTION_AGENT_DECIDES; each call the line shows now meets the door's checks.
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
const { citedCaseMessages } = await import('../issues/case-ask-cited.js');
const { reasonedOf } = await import('../issues/record-events/decision-read.js');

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

  // REQ-133 BC-4 (ISS-2379 c4): what only a person owns is theirs on any project, not on strict alone
  it.each(['standard', 'yolo', 'strict'] as const)(
    'on a %s project it shows the serious question and leaves a routine one to the master',
    async (p) => {
      profile.now = p;
      const line = lineFor(p);
      expect(line).toContain('anything else is yours to decide');
      expect(bodyAfter(line, 'questions')).toMatchObject({ serious: true });
      await expect(
        owedBlockerOf({ projectId: PROJECT, blockerKind: 'human', askedByAgent: true }),
      ).rejects.toThrow(/^QUESTION_AGENT_DECIDES:/);
      await expect(
        owedBlockerOf({
          projectId: PROJECT,
          blockerKind: 'human',
          serious: true,
          askedByAgent: true,
        }),
      ).resolves.toBe('human');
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
        }),
      ).toBeNull();
    },
  );

  it('the case-message ask it shows is a decision whose citation the rule reads (ISS-2282 c51)', () => {
    const line = lineFor('standard');
    const marker = "api issues/<id>/events -X POST -d '";
    const second = line.indexOf(marker, line.indexOf(marker) + 1);
    expect(second, 'a second recorded-ask form').toBeGreaterThan(0);
    const raw = line.slice(second + marker.length);
    const CASE = '853a8d5a-1b2c-4d3e-8f40-5a6b7c8d9e0f';
    const decision = JSON.parse(
      raw.slice(0, raw.indexOf("'")).replaceAll('<case id>', CASE).replaceAll('<n>', '3'),
    ) as { kind: string; fields: { key: string; value: string }[] };
    expect(decision.kind).toBe('decision');
    for (const f of decision.fields)
      expect(DECISION_RECORD_FIELDS as readonly string[]).toContain(f.key);
    const why = decision.fields.find((f) => f.key === 'why')?.value ?? '';
    expect(citedCaseMessages(why)).toEqual([{ caseRef: CASE, seq: 3 }]);
  });

  it('the outside ask it shows records the three named parts, and the issue leaves the line (ISS-2282 c52)', () => {
    const line = lineFor('standard');
    const marker = "api issues/<id>/events -X POST -d '";
    const third = line.indexOf(marker, line.indexOf(marker, line.indexOf(marker) + 1) + 1);
    expect(third, 'a third recorded-ask form').toBeGreaterThan(0);
    const raw = line.slice(third + marker.length);
    const decision = fill(JSON.parse(raw.slice(0, raw.indexOf("'")))) as {
      fields: { key: string; value: string }[];
    };
    for (const f of decision.fields)
      expect(DECISION_RECORD_FIELDS as readonly string[]).toContain(f.key);
    const read = reasonedOf({
      id: 'e',
      issueId: ISSUE,
      at: now,
      actorType: 'user',
      actorId: 'u',
      payload: { fields: decision.fields },
    });
    expect(read?.askedOutside).toMatchObject({ by: 'Hoa' });
    const later = new Date(now.getTime() + 13 * 3_600_000);
    expect(
      unaskedWaitOf({ latest: { ...parked, at: now }, questions: [], people: [], now: later }),
    ).not.toBeNull();
    expect(
      unaskedWaitOf({ latest: read ?? parked, questions: [], people: [], now: later }),
    ).toBeNull();
  });

  it('the serious question it shows passes the option and owing checks', async () => {
    const body = fill(bodyAfter(lineFor('standard'), 'questions')) as {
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
