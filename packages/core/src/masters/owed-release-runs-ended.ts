import { agrees } from '../lib/plural.js';
import type { ReleaseRunEndedOwed } from './ports.js';

const named = (r: ReleaseRunEndedOwed) =>
  `${r.version} (run ${r.runId}, ${r.code} at ${r.endedAt}${r.step ? `, at step ${r.step}` : ''}: ${r.detail})`;

/** ISS-2249 c2: told in the first pass after the run ended, never again. */
export function releaseRunsEndedLine(ended: readonly ReleaseRunEndedOwed[] | undefined): string {
  if (!ended || ended.length === 0) return '';
  const list = ended.map(named).join('; ');
  const head = ` Since your last pass ${ended.length} release run${agrees(ended.length, '', 's')} ended unshipped with no person's abort: ${list}.`;
  return `${head} Read each release (\`forge-runner api projects/<projectId>/releases/<version>\`), then cut it again or record why it waits.`;
}
