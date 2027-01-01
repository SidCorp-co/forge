/**
 * Every path that places work on a box applies the one capability rule (ISS-1494): an `exclusive`
 * binding is handed only work that declares what it needs. A derived scan, so a path written after
 * this test cannot skip the rule in silence: a source file that reads `runners` must either be
 * listed here as a placement path that carries the rule, or as a read that places nothing, with why.
 *
 * @direct-test-of packages/core/src/runners/capabilities.ts
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(import.meta.dirname, '..');

/** What a placement path names to say it applies the rule. */
const THE_RULE = [
  'runnerMeetsSql',
  'runnerTakesUndeclaredWorkSql',
  'capsMeetSql',
  'isExclusive',
  'capabilityRefusalFor',
];

/** Files that choose a box for work, or judge a box for it, and carry the rule. */
const PLACEMENT = [
  'admin/alert-job-queries.ts', // the starved-job alert: a job no box may take
  'devices/pool.ts', // the pool a box reads its claimable jobs from
  'jobs/queued-gates.ts', // why a queued or held job waits for a box
  'lib/device-pool.ts', // the box a chat turn, a session or a preview is placed on
  'devices/release-waits.ts',
  'masters/owed-read.ts', // the box a resident master would be placed on
  'masters/service.ts', // the verdict that places a resident master
  'runners/capability-claim.ts', // the claim a box makes of one job
  'runners/select.ts', // the online boxes able to take work declaring what it needs
];

/** Files that read `runners` and place nothing: what each reads it for. */
const PLACES_NOTHING: Record<string, string> = {
  'agent-sessions/chat-runner-health.ts': 'the health of the box a chat is already on',
  'agent-sessions/read.ts': 'a session read joined to its runner row',
  'agent-sessions/session-send.ts': 'the heartbeat of the box a session already stands on',
  'device-presence-sweep.ts':
    'the project a device is bound to, whose room hears its offline notice',
  'devices/admissible.ts': 'the projects a device is bound to, for the issues a master may open',
  'devices/box-devices.ts': 'the devices a Forge Box may be hosted on, which runs no job',
  'devices/connector-reports.ts':
    'the connector names each box bound to a project last reported (ISS-2114); it places nothing',
  'devices/declared-run-of-call.ts': 'whether a device is bound, for a run it declares',
  'devices/device-project.ts': 'whether a device is bound to a project',
  'devices/machine-hold.ts': 'the boxes of a project, for the holds that stand on them',
  'devices/master-limit.ts': 'the limit state of a master on its box',
  'devices/master-outage.ts':
    'whether a project with no master has a box bound, for its outage alert',
  'devices/me-runners.ts': "the runners a device's own credential lists",
  'devices/orientation-revision.ts': 'the orientation a checkout is served',
  'devices/placement-report.ts':
    'the projects a box is bound to, checking its master placement report',
  'devices/plugin-conflicts.ts': 'the plugin pins boxes share',
  'devices/pool-admission.ts': 'whether a device is admitted to a project, before the pool read',
  'devices/read.ts': 'the device and runner lists screens read',
  'devices/review-run.ts': 'a run a person declares on a box they name',
  'devices/stale-epoch-requeue.ts':
    'the ready checkouts of one device whose credential predates the grant epoch, put back in the provision queue',
  'devices/run-ledger.ts': "one box's session registry",
  'devices/run-slots-work.ts':
    'the projects bound to a box, whose slots it works out; no run is placed by it',
  'health/project-health.ts': 'the health reads over a project',
  'health/service.ts': 'the liveness probe',
  'issues/issue-lease-read.ts': "a device's issue lease",
  'jobs/kill-gate.ts': 'the heartbeat of the box a job already ran on',
  'jobs/prepare-claimed-job.ts': 'the checkout of a claimed job, after the claim checked the rule',
  'masters/read.ts': 'whether a standing master has a closed runner, which places none',
  'masters/registered-agents.ts':
    'the projects a box serves, to refuse a registered agent session naming one it does not (ISS-2414); it places nothing',
  'me/pulse-liveness.ts': 'the liveness figures of a workspace',
  'pipeline/idle-issues.ts': 'whether a project has a runner bound',
  'pipeline/one-shot-reap.ts': 'reaping runs nothing will finish',
  'project-config/store.ts': 'whether a project has a runner bound',
  'projects/read.ts': 'a project read joined to its runners',
  'release-batch/channel.ts':
    'the boxes a release prefers, a ranking the pool then applies the rule to',
  'requirements/list-rows.ts': 'whether a runner is bound to a requirement’s project',
  'requirements/standing-rows.ts': 'whether a runner is bound to a requirement’s project',
  'runners/apply-runner-limit.ts': 'the limit stamped on a runner row',
  'runners/checkout-head.ts': "a project's head as a box reads its checkout",
  'runners/ghost-reaper.ts': 'reaping runner rows no device answers for',
  'runners/ineligible.ts': 'why a registered runner is not beating, which places nothing',
  'runners/project-binding.ts': "a project's bindings and their writes",
  'runners/read.ts': 'the runner rows the API lists',
  'runners/release-label.ts': 'the release label a runner carries, a preference the pool applies',
  'runners/runner-events.ts': "a runner's status events",
  'runners/runner-load-read.ts': 'the load a runner reports',
  'runners/service.ts': 'runner rows and their lifecycle',
  'skills/service.ts': 'the devices a skill is installed on',
  'steward/job.ts':
    'the boxes a steward job counts its slot on; the job itself goes through the pool',
  'steward/slot-demand.ts': 'the demand for slots on one box; the jobs go through the pool',
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : sourceFiles(path);
    return name.endsWith('.ts') && !name.endsWith('.test.ts') ? [path] : [];
  });
}

const READS_RUNNERS =
  /(FROM|JOIN)\s+runners\b|\.from\(runners\)|innerJoin\(runners|leftJoin\(runners/;

describe('every path that places work on a box applies the exclusive rule', () => {
  const readers = sourceFiles(SRC)
    .map((file) => relative(SRC, file))
    .filter((file) => READS_RUNNERS.test(readFileSync(join(SRC, file), 'utf8')))
    .sort();

  it('knows every source file that reads the runners table, as placing work or not', () => {
    const known = new Set([...PLACEMENT, ...Object.keys(PLACES_NOTHING)]);
    const unknown = readers.filter((file) => !known.has(file));
    expect(
      unknown,
      `${unknown.join(', ')} read the runners table and are classified nowhere: if it chooses or judges a box for work, apply runnerMeetsSql (or runnerTakesUndeclaredWorkSql where the work declares nothing) and list it under PLACEMENT; if it places nothing, list it under PLACES_NOTHING with what it reads it for`,
    ).toEqual([]);
    const gone = [...PLACEMENT, ...Object.keys(PLACES_NOTHING)].filter(
      (file) => !readers.includes(file),
    );
    expect(gone, `${gone.join(', ')} no longer read the runners table: delete the entry`).toEqual(
      [],
    );
  });

  it('carries the rule in every placement path', () => {
    for (const file of PLACEMENT) {
      const text = readFileSync(join(SRC, file), 'utf8');
      expect(
        THE_RULE.some((name) => text.includes(name)),
        `${file} places work on a box and names none of ${THE_RULE.join(', ')}`,
      ).toBe(true);
    }
  });
});
