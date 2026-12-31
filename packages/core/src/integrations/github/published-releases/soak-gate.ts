/**
 * REQ-117 BC-7 (ISS-1542): a runner build that touches login or the room sandbox is not served to
 * auto-update until a soak through one token expiry is recorded as a pass. The record is a `SOAK`
 * asset on the build's own GitHub release (JSON), written by whoever ran the soak on a live box.
 * A build that cannot be shown to leave those paths alone counts as touching them.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  changedPathsBetween,
  downloadReleaseAsset,
  type PublicRelease,
} from './public-releases.js';

export const SOAK_ASSET = 'SOAK';

/** Path prefixes whose change puts a runner build behind the soak; the one place they are declared. */
export const SOAK_GATED_PATHS = [
  'packages/runner/crates/forge-runner/src/cmd/login',
  'packages/runner/crates/forge-runner/src/cmd/git_credential',
  'packages/runner/crates/forge-runner/src/cmd/judge_login',
  'packages/runner/crates/runner-agent/src/claude_code/room',
  'packages/runner/crates/runner-agent/src/claude_code/confine',
  'packages/runner/crates/runner-agent/src/room_launch',
  'packages/runner/crates/runner-daemon/src/session_tokens',
  'packages/runner/crates/runner-transport/src/git_credential',
  'packages/runner/crates/runner-workspace/src/bg_session/room',
] as const;

/** The one tree every gated prefix sits under, so the diff reads no more of the repository. */
const GATED_ROOT = 'packages/runner';

/** The paths of `changed` the soak gate covers. */
export function soakGatedPaths(changed: string[]): string[] {
  return changed.filter((p) => SOAK_GATED_PATHS.some((g) => p.startsWith(g)));
}

/** A held build: the code names the rule, the detail says what met it would take. */
export interface SoakHold {
  code:
    | 'RUNNER_SOAK_MISSING'
    | 'RUNNER_SOAK_NOT_PASS'
    | 'RUNNER_SOAK_OTHER_BUILD'
    | 'RUNNER_SOAK_UNREADABLE';
  detail: string;
}

/**
 * The hold on `release` (commit `commit`) when it may not be served over the build in `dir`, or null
 * when it may. Nothing is served yet -> no box is auto-updating from here -> no gate.
 */
export async function assertSoaked(
  repo: string,
  release: PublicRelease,
  version: string,
  commit: string | null,
  dir: string,
): Promise<SoakHold | null> {
  const served = await readFile(join(dir, 'VERSION'), 'utf8')
    .then((s) => s.trim())
    .catch(() => '');
  if (!served) return null;
  const servedCommit = await readFile(join(dir, 'COMMIT'), 'utf8')
    .then((s) => s.trim())
    .catch(() => '');

  let gated: string[] | null = null;
  if (commit && servedCommit) {
    gated = soakGatedPaths(await changedPathsBetween(repo, servedCommit, commit, GATED_ROOT));
    if (gated.length === 0) return null;
  }
  const why = gated
    ? `it changes ${gated.slice(0, 3).join(', ')}${gated.length > 3 ? ` and ${gated.length - 3} more` : ''}`
    : 'the served build or this one has no COMMIT, so what it changes cannot be told';
  const held = `runner ${version} is held from auto-update: ${why}`;

  const asset = release.assets.find((a) => a.name === SOAK_ASSET);
  if (!asset) {
    return {
      code: 'RUNNER_SOAK_MISSING',
      detail: `${held}, and ${release.tag_name} has no ${SOAK_ASSET} asset. Record a soak through one token expiry with zero login failures: upload ${SOAK_ASSET} as {"verdict":"pass","build":"${version}","sha":"<COMMIT>","window":"...","counts":{...}}.`,
    };
  }
  const got = await downloadReleaseAsset(asset.browser_download_url);
  if (!got.ok) throw new Error(`download ${SOAK_ASSET}: ${got.status}`);
  let rec: { verdict?: unknown; build?: unknown; sha?: unknown };
  try {
    rec = JSON.parse(got.bytes.toString('utf8'));
  } catch {
    return { code: 'RUNNER_SOAK_UNREADABLE', detail: `${held}; its ${SOAK_ASSET} is not JSON.` };
  }
  if (rec.verdict !== 'pass') {
    return {
      code: 'RUNNER_SOAK_NOT_PASS',
      detail: `${held}; its ${SOAK_ASSET} verdict is ${JSON.stringify(rec.verdict ?? null)}, not "pass".`,
    };
  }
  if (rec.build !== version || (commit !== null && rec.sha !== commit)) {
    return {
      code: 'RUNNER_SOAK_OTHER_BUILD',
      detail: `${held}; its ${SOAK_ASSET} names build ${String(rec.build)} at ${String(rec.sha)}, not ${version} at ${commit ?? 'no commit'}.`,
    };
  }
  return null;
}
