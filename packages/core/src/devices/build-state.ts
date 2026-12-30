import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { RunnerBuildComparison, RunnerBuildState } from '../runners/index.js';
import { devicesPorts } from './ports.js';
import { getPublishedRunnerBuild, releaseDir } from './published-build.js';

export type { RunnerBuildComparison };

interface DeviceBuild {
  version: string | null;
  commit: string | null;
}

interface ReferenceBuild {
  /** The newest published release, or null where nothing is published. */
  published: { version: string; commit: string | null } | null;
  /**
   * The newest commit under the runner package on the branch the served channel's releases are
   * cut from (`main`, or `dev` on RUNNER_RELEASE_CHANNEL=dev), or null.
   */
  channelHead: string | null;
  hold: RunnerReleaseHold | null;
}

interface RunnerReleaseHold {
  version: string | null;
  code: string;
  detail: string;
  at: string | null;
}

function parseRecord(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

async function readReleaseHold(): Promise<RunnerReleaseHold | null> {
  const dir = releaseDir();
  if (!dir) return null;
  const raw = await readFile(join(dir, 'REFETCH.json'), 'utf8').catch(() => null);
  if (raw === null) return null;
  const r = parseRecord(raw);
  if (r !== null && typeof r.code === 'string' && typeof r.detail === 'string') {
    return {
      version: typeof r.version === 'string' ? r.version : null,
      code: r.code,
      detail: r.detail,
      at: typeof r.at === 'string' ? r.at : null,
    };
  }
  return {
    version: null,
    code: 'RUNNER_REFETCH_RECORD_UNREADABLE',
    detail: 'REFETCH.json in RUNNER_RELEASE_DIR is not the record the runner refetch writes',
    at: null,
  };
}

/**
 * What keeps the refetch from serving a newer build than `published`, or null. One read for the
 * account device lists and the box's own `/install/latest.json`, so `update --check` says the same.
 */
export async function servedReleaseHold(
  published: ReferenceBuild['published'],
): Promise<RunnerReleaseHold | null> {
  const hold = await readReleaseHold();
  if (hold === null || hold.version === null || published === null) return hold;
  return devicesPorts().cmpVersion(hold.version, published.version) > 0 ? hold : null;
}

function short(sha: string): string {
  return sha.length > 10 ? sha.slice(0, 10) : sha;
}

function judgeRelease(reference: ReferenceBuild): { state: RunnerBuildState; detail: string } {
  const { published, channelHead: head, hold } = reference;
  if (hold !== null) {
    return {
      state: hold.version !== null && published !== null ? 'behind' : 'unknown',
      detail: `${hold.code}: ${hold.detail}`,
    };
  }
  if (published === null) {
    return { state: 'unknown', detail: 'no runner release is published' };
  }
  if (published.commit === null) {
    return { state: 'unknown', detail: `release ${published.version} records no commit` };
  }
  if (head === null) {
    return {
      state: 'unknown',
      detail: 'the runner on the branch its release line is cut from could not be read',
    };
  }
  if (published.commit !== head) {
    return {
      state: 'behind',
      detail: `release ${published.version} carries ${short(published.commit)}, and its release branch holds ${short(head)} — no release carries what landed`,
    };
  }
  return { state: 'current', detail: `release ${published.version} is what landed` };
}

/** This box against the published release. */
function judgeBox(
  device: DeviceBuild,
  published: ReferenceBuild['published'],
): { state: RunnerBuildState; detail: string } {
  if (device.version === null) {
    return { state: 'unknown', detail: 'this box has not reported a runner version' };
  }
  if (published === null) {
    return { state: 'unknown', detail: 'no runner release is published to compare against' };
  }
  const order = devicesPorts().cmpVersion(device.version, published.version);
  if (order < 0) {
    return {
      state: 'behind',
      detail: `runner ${device.version} is behind the published ${published.version}`,
    };
  }
  if (order > 0) {
    return {
      state: 'unknown',
      detail: `runner ${device.version} is ahead of the published ${published.version}`,
    };
  }
  if (device.commit === null) {
    return {
      state: 'unknown',
      detail: `runner ${device.version} matches the published release, but this box did not say which build it is running`,
    };
  }
  if (published.commit === null) {
    return {
      state: 'unknown',
      detail: `runner ${device.version} matches the published release, which records no commit to compare against`,
    };
  }
  if (device.commit !== published.commit) {
    return {
      state: 'behind',
      detail: `runner ${device.version} is built from ${short(device.commit)}, and the published release carries ${short(published.commit)} — this box is not running a published build`,
    };
  }
  return { state: 'current', detail: `runner ${device.version} (${short(device.commit)})` };
}

function compareRunnerBuild(device: DeviceBuild, reference: ReferenceBuild): RunnerBuildComparison {
  const box = judgeBox(device, reference.published);
  const release = judgeRelease(reference);
  const outdated = box.state === 'behind' || release.state === 'behind';
  // The box's own reading leads, because that is what an operator acts on; the
  // release's follows only where it changes the verdict or the box's is clean.
  const detail =
    box.state === 'behind'
      ? reference.hold
        ? `${box.detail}; ${release.detail}`
        : box.detail
      : release.state === 'behind' || reference.hold
        ? `${box.detail}, but ${release.detail}`
        : box.detail;
  return { state: box.state, releaseState: release.state, outdated, detail };
}

interface DeviceRowBuild {
  agentVersion: string | null;
  agentCommit: string | null;
}

/**
 * Annotate each row with the build it is running and what that was compared
 * against. One read of the release and the branch head serves the whole list.
 */
export async function annotateDeviceBuilds<T extends DeviceRowBuild>(rows: T[]) {
  const published = await getPublishedRunnerBuild();
  const head = devicesPorts().channelRunnerHead();
  const hold = await servedReleaseHold(published);
  return rows.map((r) => {
    const build = compareRunnerBuild(
      { version: r.agentVersion, commit: r.agentCommit },
      { published, channelHead: head, hold },
    );
    return {
      ...r,
      latestAgentVersion: published?.version ?? null,
      latestAgentCommit: published?.commit ?? null,
      // The answer's field keeps its name (web reads it); it carries the channel branch's head.
      mainRunnerHead: head,
      agentBuildState: build.state,
      runnerReleaseState: build.releaseState,
      agentBuildDetail: build.detail,
      agentOutdated: build.outdated,
      runnerReleaseHold: hold,
    };
  });
}
