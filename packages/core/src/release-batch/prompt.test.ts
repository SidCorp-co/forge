// @direct-test-of packages/core/src/knowledge/taught-body.ts
// @direct-test-of packages/core/drizzle/migrations/0926_the_release_and_steward_prompts_are_taught_from_knowledge.sql
import { afterEach, describe, expect, it } from 'vitest';
import { provideTeachingReader } from '../knowledge/teaching.js';
import { seededReader, seededTeaching } from '../knowledge/teaching-seed.fixture.js';
import type { ReleasePath } from '../project-config/index.js';
import { getStatePrompt } from '../prompt/state-prompts/index.js';
import { FINISH_ACCOUNT_KEY, finishBodySchema } from './finish-body.js';
import type { ReleasePlan } from './plan.js';
import { buildReleaseBatchPrompt } from './prompt.js';

// ISS-955 (FB-492): a release run is told the commit each roster issue landed at, and that the head it
// cuts must hold every one, so it no longer tags a commit older than an issue it then closes.

const MARK = 'a'.repeat(40);
const path = { defaultBranch: 'dev', production: null, crossing: null } as unknown as ReleasePath;
const plan: ReleasePlan = {
  channels: [],
  externalSites: [],
  releaseRunnerLabel: null,
  procedure: null,
};

const prompt = (marks: (string | null)[]) =>
  buildReleaseBatchPrompt({
    runId: 'run-1',
    projectId: 'project-1',
    defaultBranch: 'dev',
    path,
    plan,
    releaseRunnerPreferenceMet: true,
    issues: marks.map((markedCommit, n) => ({
      id: `issue-${n}`,
      displayId: `ISS-${n + 1}`,
      title: `Issue ${n + 1}`,
      markedCommit,
    })),
  });

describe('the release prompt names each roster issue’s marked commit (ISS-955)', () => {
  it('puts the marked commit on the issue’s roster line', async () => {
    const text = await prompt([MARK]);
    const line = text.split('\n').find((l) => l.startsWith('- ISS-1'));
    expect(line).toContain(`marked at \`${MARK}\``);
  });

  it('tells the run to cut from a head that holds every marked commit, or abort naming the issue', async () => {
    const text = await prompt([MARK, null]);
    expect(text).toContain('git merge-base --is-ancestor <commit> <head>');
    expect(text).toContain('abort naming that issue');
    expect(text.split('\n').find((l) => l.startsWith('- ISS-2'))).toContain('no commit marked');
  });

  it('says nothing of ancestry where no roster issue has a marked commit', async () => {
    const text = await prompt([null, null]);
    expect(text).not.toContain('merge-base');
  });
});

// ISS-1077: a production of several sites tells the run each site, its origin and probe, and that its
// finish names every one; a production of one site reads as it always has.
describe('the release prompt over production sites (ISS-1077)', () => {
  const channel = (site: string, bindingId: string, url: string | null) => ({
    environment: 'live',
    site,
    url,
    bindingId,
    provider: 'coolify',
    label: '',
    instructions: null,
    releaseRunnerLabel: null,
    verify: url ? { probes: [{ url: `${url}/version`, commitPath: 'version' }] } : null,
    verifySource: url ? ('environment' as const) : ('none' as const),
  });
  const over = (channels: ReleasePlan['channels']) =>
    buildReleaseBatchPrompt({
      runId: 'run-1',
      projectId: 'project-1',
      defaultBranch: 'dev',
      path,
      plan: { ...plan, channels },
      releaseRunnerPreferenceMet: true,
      issues: [],
    });

  it('names each site on its channel line and asks the finish for every one', async () => {
    const text = await over([
      channel('live', 'b-mail', 'https://mail.example.test'),
      channel('webmail', 'b-webmail', 'https://webmail.example.test'),
    ]);
    expect(text).toContain(
      '- coolify, binding b-webmail: site `webmail`, https://webmail.example.test, verified by https://webmail.example.test/version',
    );
    expect(text).toContain('Production is 2 sites: `live`, `webmail`');
    expect(text).toContain('{"sites":[{"name":"<site>","serves":"<version or commit>"}]}');
    expect(text).toContain('RELEASE_SITE_NOT_SHIPPED');
  });

  // ISS-1139: a further site deployed outside Forge is named, its door deploys it, its record ships it
  it('names a site deployed outside Forge, the door that deploys it, and that the finish records it', async () => {
    const text = await buildReleaseBatchPrompt({
      runId: 'run-1',
      projectId: 'project-1',
      defaultBranch: 'dev',
      path,
      plan: {
        ...plan,
        channels: [channel('live', 'b-cnw', 'https://cnw.example.test')],
        externalSites: [{ site: 'lsm', url: 'https://lsm.example.test' }],
      },
      releaseRunnerPreferenceMet: true,
      issues: [],
    });
    expect(text).toContain('Production is 2 sites: `live`, `lsm`');
    expect(text).toContain('`lsm` is deployed outside Forge: no binding here deploys it');
    expect(text).toContain('name it in `sites` like any other');
  });

  it('says nothing of sites where production is one', async () => {
    const text = await over([channel('live', 'b-mail', 'https://mail.example.test')]);
    expect(text).toContain('- coolify, binding b-mail\n');
    expect(text).not.toContain('sites');
  });

  it('points a dead deploy at the running container log of its Coolify binding (ISS-2319)', async () => {
    const text = await over([channel('web', 'binding-web', null)]);
    expect(text).toContain('projects/project-1/integrations/coolify/runtime-logs?integrationId=');
    expect(await over([])).not.toContain('runtime-logs');
  });
});

// ISS-1334 (FB-744): the brief asked the run to say things "in what you record", a place no door
// took, so the run sent `summary` to finish, was refused, and commented on every roster issue. Each
// thing the brief asks the run to say names the key a release-batch door takes it in.
const accountBrief = await buildReleaseBatchPrompt({
  runId: 'run-1',
  projectId: 'project-1',
  defaultBranch: 'dev',
  path,
  plan: {
    ...plan,
    releaseRunnerLabel: 'release-box',
    channels: [
      {
        environment: 'live',
        site: 'live',
        url: null,
        bindingId: 'b-live',
        provider: 'coolify',
        label: '',
        instructions: null,
        releaseRunnerLabel: null,
        verify: null,
        verifySource: 'none',
      },
    ],
  },
  releaseRunnerPreferenceMet: false,
  issues: [],
});

describe('the release brief names the door that takes each thing it asks the run to say (ISS-1334)', () => {
  const brief = accountBrief;
  const sentences = brief.split(/(?<=\.)\s+/);

  it('asks for nothing "in what you record", the place no door takes', () => {
    expect(brief).not.toMatch(/in what you record/i);
  });

  it('names `note` on `finish` wherever it asks for the run’s account, a key finish takes', () => {
    const asks = sentences.filter((s) => /\bsay\b|\byour account\b/i.test(s));
    expect(asks.length).toBeGreaterThanOrEqual(3);
    // each ask names its door's key: the account on finish, or what an abort carried on abort
    for (const ask of asks) {
      expect(ask.includes(`\`${FINISH_ACCOUNT_KEY}\``) || ask.includes('"carried"'), ask).toBe(
        true,
      );
    }
    expect(Object.keys(finishBodySchema.shape)).toContain(FINISH_ACCOUNT_KEY);
    expect(brief).toContain(
      'whether the preference was honoured in your account, `note` on `finish`',
    );
    expect(brief).toContain('what you took from each in your account, `note` on `finish`');
  });
});

// ISS-1351 (FB-764): a release job cancelled under its run went on to push its release commit, and a
// failed attempt's session pushed while the next attempt held the run. The brief has the run read its
// run and its own job right before each push, tag and deploy, and stop on one it no longer holds.
const heldBrief = await prompt([MARK]);

describe('the release brief reads the run it holds before every push and deploy (ISS-1351)', () => {
  const text = heldBrief;

  it('names the run state and the job read to make right before each push, tag and deploy', () => {
    expect(text).toContain('Right before every push, tag and deploy, read');
    expect(text).toContain('/release-batches/run-1/state');
    expect(text).toContain('forge-runner api jobs/<the job id the dispatch header names>');
  });

  it('names what says the run is no longer this job’s, and that it then stops acting', () => {
    expect(text).toContain('`cancellationRequested` is true');
    expect(text).toContain('push, tag and deploy nothing more, call no `finish` or `abort`');
  });

  // ISS-1411 (FB-819): a runner that marks a job failed within a minute while its session runs made
  // "anything but `dispatched`" stop every attempt at its first push, and agenfold's 0.307.0 shipped
  // nothing on attempt 8. A job read failed alone is not a run taken away; a cancel is.
  it('stops on a cancel, never on a job read failed alone', () => {
    expect(text).toContain('your job’s `status` reads `cancelled`');
    expect(text).not.toContain('anything but `dispatched`');
    expect(text).toContain('A job read `failed` alone is not that');
  });
});

// ISS-1652: roster-judgement refuses ROSTER_RELEASE_NOT_SHIPPED until finish stamps the release
// shipped, and finish ends the session, so the brief must not tell the release run to judge.
describe('the release prompt does not send the run to a door that refuses it (ISS-1652)', () => {
  it('names who judges the roster and when, never the release run after deploy', async () => {
    const text = await prompt([MARK]);
    expect(text).not.toMatch(/After it is live, judge the whole roster/);
    expect(text).toContain('ROSTER_RELEASE_NOT_SHIPPED');
    expect(text).toMatch(/live judge judges the whole roster once[^.]*after the finish/);
  });
});

describe('what a release run is told is read from knowledge (REQ-140 BC-1)', () => {
  afterEach(() => provideTeachingReader(seededReader));
  const planted = () => {
    const entries = new Map(
      [...seededTeaching()].map(([slug, e]) => [
        slug,
        slug.startsWith('release-batch-') ? { ...e, body: `PLANTED-${slug} ${e.body}` } : e,
      ]),
    );
    provideTeachingReader(async (t) => (t.orgId === null ? { id: 'planted', entries } : undefined));
  };
  const site = (name: string): ReleasePlan['channels'][number] => ({
    environment: 'live',
    site: name,
    url: null,
    bindingId: `b-${name}`,
    provider: 'coolify',
    label: '',
    instructions: null,
    releaseRunnerLabel: null,
    verify: null,
    verifySource: 'none',
  });
  const brief = (externalSites: ReleasePlan['externalSites']) =>
    buildReleaseBatchPrompt({
      runId: 'run-1',
      projectId: 'project-1',
      defaultBranch: 'dev',
      path,
      plan: { ...plan, releaseRunnerLabel: 'box', channels: [site('live')], externalSites },
      releaseRunnerPreferenceMet: false,
      cleanup: { run: 'r-1', branch: 'cleanup/a', head: 'h-1' },
      issues: [{ id: 'i-1', displayId: 'ISS-1', title: 'One', markedCommit: MARK }],
    });

  it('serves the brief and the state block as written in knowledge, with no core change', async () => {
    planted();
    const told = [
      await brief([{ site: 'lsm', url: null }]),
      await brief([
        { site: 'lsm', url: null },
        { site: 'cms', url: null },
      ]),
      await prompt([null]),
      await getStatePrompt('release_batch'),
    ].join('\n');
    const slugs = [...seededTeaching().keys()].filter((s) => s.startsWith('release-batch-'));
    expect(slugs.length).toBeGreaterThan(10);
    expect(slugs.filter((s) => !told.includes(`PLANTED-${s} `))).toEqual([]);
  });

  it('fills every placeholder it names from the run, never leaving one for the agent', async () => {
    const told = `${await brief([{ site: 'lsm', url: null }])}\n${await getStatePrompt('release_batch')}`;
    expect(told).not.toMatch(
      /\{(path|projectId|runId|accountKey|header|skill|ownerAsks|logHint|run|head|branch|count|names|outside|sites)\}/,
    );
    expect(told).toContain('`forge-runner api projects/project-1/release-batches/run-1[/...]`');
    expect(told).toContain('Cleanup run `r-1` reported `h-1` on `cleanup/a`');
  });
});
