#!/usr/bin/env node
// ISS-2140: forge-dev's compose app is stopped before its replacement is healthy, so web and API
// answer 503/502 for the gap. The workflow cannot close that gap (Coolify's stop order is an
// application setting), but it can read it: this samples /api/health every second while it waits
// for the pushed commit, and names the longest run of non-200 answers instead of leaving the
// outage to be found by a person.
//
//   node scripts/deploy-gap-probe.mjs <healthUrl> <versionUrl> <sha> <waitMinutes> [--strict]
//
// Exit 1 when the commit is never served, or (with --strict) when any sample was not 200.

/** Longest run of non-200 samples: `{ samples, failed, longest, firstFailAt }` (seconds are sample indexes). */
export function gapOf(samples) {
  let longest = 0;
  let run = 0;
  let firstFailAt = null;
  let failed = 0;
  samples.forEach((status, at) => {
    if (status === 200) {
      run = 0;
      return;
    }
    failed += 1;
    run += 1;
    if (firstFailAt === null) firstFailAt = at;
    if (run > longest) longest = run;
  });
  return { samples: samples.length, failed, longest, firstFailAt };
}

/** The line that names an outage, or null when every sample was 200. */
export function gapMessage(gap, healthUrl) {
  if (gap.failed === 0) return null;
  return `DEPLOY_GAP: ${healthUrl} did not answer 200 in ${gap.failed} of ${gap.samples} one-second samples, the longest run ${gap.longest} s (first at sample ${gap.firstFailAt}): the old container stopped before the new one read healthy (ISS-2140)`;
}

async function status(url) {
  try {
    const r = await fetch(url, {
      headers: { 'user-agent': 'curl/8.5.0' },
      signal: AbortSignal.timeout(2000),
    });
    return r.status;
  } catch {
    return 0;
  }
}

async function served(versionUrl) {
  try {
    const r = await fetch(versionUrl, {
      headers: { 'user-agent': 'curl/8.5.0' },
      signal: AbortSignal.timeout(2000),
    });
    return r.ok ? ((await r.json()).sourceCommit ?? '') : '';
  } catch {
    return '';
  }
}

async function main() {
  const [healthUrl, versionUrl, sha, minutes] = process.argv.slice(2);
  const strict = process.argv.includes('--strict');
  if (!healthUrl || !versionUrl || !sha || !Number(minutes)) {
    console.error(
      'usage: deploy-gap-probe.mjs <healthUrl> <versionUrl> <sha> <waitMinutes> [--strict]',
    );
    process.exit(2);
  }
  const deadline = Date.now() + Number(minutes) * 60_000;
  const samples = [];
  let last = '';
  while (Date.now() < deadline) {
    samples.push(await status(healthUrl));
    if (samples.length % 5 === 0) last = await served(versionUrl);
    if (last === sha) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  const gap = gapOf(samples);
  console.log(JSON.stringify({ sha, served: last === sha, ...gap }));
  const msg = gapMessage(gap, healthUrl);
  if (msg) console.log(`::${strict ? 'error' : 'warning'}::${msg}`);
  if (last !== sha) {
    console.log(
      `::error::forge-dev still serves ${last || 'nothing readable'} after ${minutes} minutes, not ${sha}. Read the deployment in Coolify.`,
    );
    process.exit(1);
  }
  if (strict && msg) process.exit(1);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
