// @direct-test-of packages/core/drizzle/migrations/1016_the_onboarding_jobs_method_is_taught_from_knowledge.sql
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type ActiveSet,
  forgetTeaching,
  provideTeachingReader,
  type Tier,
} from '../knowledge/teaching.js';
import { seededReader, seededTeaching } from '../knowledge/teaching-seed.fixture.js';
import { analysePrompt, revisePrompt } from './prompt.js';

beforeEach(() => {
  forgetTeaching();
  provideTeachingReader(seededReader);
});
afterEach(() => provideTeachingReader(null));

// An onboarding job's last act (marking done) ends the job and closes
// its session, so nothing the prompt leaves "for when you stop" ever runs: a worktree it says to
// remove then outlives the job. The prompt names the removal before that act.

const ctx = {
  projectId: 'p1',
  projectName: 'Shop',
  onboardingId: 'o1',
  conversationId: 'c1',
  sensitiveData: false,
  repository: 'github.com/acme/shop',
  defaultBranch: 'main',
  roundsSent: 0,
};

const BEFORE_LAST_ACT =
  'remove it before your last act (mark done), which ends the job and closes this session';

describe('the onboarding prompt', () => {
  const phase = (p: 'analyse' | 'revise') =>
    p === 'analyse' ? analysePrompt(ctx) : revisePrompt({ ...ctx, batchId: 'b1' });

  it.each(['analyse', 'revise'] as const)(
    '%s: removes the landed-tree worktree before the act that closes the session',
    async (p) => {
      const prompt = await phase(p);
      expect(prompt).toContain(
        'git worktree add --detach .claude/worktrees/onboarding-o1 origin/main',
      );
      expect(prompt).toContain(BEFORE_LAST_ACT);
      expect(prompt).not.toContain('remove it when you stop');
    },
  );

  it('names no worktree to remove where the project declares no repository', async () => {
    const prompt = await analysePrompt({ ...ctx, repository: null });
    expect(prompt).not.toContain('git worktree add');
    expect(prompt).not.toContain(BEFORE_LAST_ACT);
  });

  // REQ-10 r7: the job says what the kernel holds — assumptions, the recommended questions it
  // needs, recommendations as suggestions, and done without waiting for answers
  it.each(['analyse', 'revise'] as const)(
    '%s: asks the questions it needs, records assumptions and never waits',
    async (p) => {
      const prompt = await phase(p);
      expect(prompt).toContain(
        'group assumption, control choice, inferredDefault the option the code suggests',
      );
      expect(prompt).toContain('the questions you need, each a choice');
      expect(prompt).not.toMatch(/at most \d+ (items of group question|questions|rounds)/);
      expect(prompt).not.toContain('ONBOARDING_QUESTIONS_OVER_CAP');
      expect(prompt).toContain('ONBOARDING_RECOMMENDATION_IS_A_SUGGESTION');
      expect(prompt).toContain('P/onboarding/done -X POST');
      expect(prompt).not.toMatch(/a recommendation is always accept_reject/);
    },
  );

  it('analyse: marks done after the questionnaire, without waiting for the answers', async () => {
    const prompt = await analysePrompt(ctx);
    expect(prompt.indexOf('P/onboarding/questionnaires -X POST: the assumptions')).toBeLessThan(
      prompt.indexOf('7. P/onboarding/done -X POST'),
    );
    expect(prompt).toContain('Do not wait for answers');
  });

  // an observation is written only on a design with an approved revision and a requirement
  // (`workflows/rooted.ts:rootGapsOf`); the designs this job proposes have neither, so the write is
  // always refused WORKFLOW_OBSERVATION_UNROOTED and is never ordered here
  it('orders no observation write on the designs it has just proposed', async () => {
    expect(await analysePrompt(ctx)).not.toMatch(/observations -X POST/);
  });
});

// REQ-140 BC-1 (ISS-2431 c1): the method is taught text, so a knowledge write changes it with no release
describe('the onboarding method is a taught text', () => {
  it('is seeded by its migration, and each phase fills every placeholder', async () => {
    expect(
      seededTeaching('1016_the_onboarding_jobs_method_is_taught_from_knowledge').get(
        'onboarding-analyse',
      )?.body,
    ).toBeTruthy();
    for (const p of ['analyse', 'revise'] as const) {
      const prompt =
        p === 'analyse'
          ? await analysePrompt({ ...ctx, reason: 'r', request: 'q' })
          : await revisePrompt({ ...ctx, batchId: 'b1' });
      expect(prompt).not.toMatch(/\{[a-z_]+\}/);
    }
  });

  it("reads the project's own text over the platform's, so a project changes its method by a knowledge write", async () => {
    const own = 'OUR OWN FINDINGS: draw the checkout first.';
    provideTeachingReader(
      async (t: Tier): Promise<ActiveSet> =>
        t.projectId === 'p1'
          ? {
              id: 'own',
              entries: new Map([
                [
                  'onboarding-findings',
                  {
                    slug: 'onboarding-findings',
                    title: 't',
                    body: own,
                    version: 1,
                    doors: [],
                    locked: false,
                  },
                ],
              ]),
            }
          : seededReader(t),
    );
    forgetTeaching();
    const prompt = await analysePrompt(ctx);
    expect(prompt).toContain(own);
    expect(prompt).not.toContain('What the hand-run trials found');
  });
});
