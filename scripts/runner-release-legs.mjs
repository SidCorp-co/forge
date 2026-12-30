#!/usr/bin/env node
/**
 * Which `forge-runner` build legs a runner release publishes (ISS-2337, debt 2300e023). A leg
 * GitHub gave no machine runs no step, so its start marker is absent; one that started and left
 * no binary ran and broke, and nothing is published. Linux is required always.
 *
 * A leg with no machine is published around only through the named switch
 * `linux_only_when_unacquired`, and only on a dev pre-release (`X.Y.Z-dev.N`): its notes name the
 * missing platform. A stable release requires every platform and is refused naming the missing leg.
 *
 * --dist <dir> --version <v> --prerelease <true|false> --linux-only-when-unacquired <true|false>
 * [--output <file>]: appends `note` to the step's `$GITHUB_OUTPUT`, or exits 1 on a refusal.
 */
import { appendFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { runsDirectly } from './lib/entrypoint.mjs';

export const LINUX = 'x86_64-unknown-linux-gnu';
export const TARGETS = [LINUX, 'aarch64-apple-darwin'];
export const SWITCH = 'linux_only_when_unacquired';

const isDev = (version) => /^\d+\.\d+\.\d+-dev\.\d+$/.test(version);

/**
 * What a release publishes from the legs that finished: `{ publish: true, note }` or
 * `{ publish: false, error }`. `built` and `started` are the targets with a binary and with a
 * start marker; `switchOn` is the named switch.
 */
export function releaseLegs({ built, started, version, prerelease, switchOn }) {
  const present = TARGETS.filter((t) => built.includes(t));
  const ran = TARGETS.filter((t) => !built.includes(t) && started.includes(t));
  if (ran.length > 0) {
    return {
      publish: false,
      error: `the ${ran.join(', ')} build started and did not finish: nothing is published`,
    };
  }
  const unacquired = TARGETS.filter((t) => !built.includes(t));
  if (unacquired.includes(LINUX)) {
    return {
      publish: false,
      error: `no ${LINUX} build: this release has no Linux runner, nothing is published`,
    };
  }
  if (unacquired.length === 0) {
    return { publish: true, note: `Binaries present: ${present.join(', ')} (every platform).` };
  }
  const missing = unacquired.join(', ');
  if (!prerelease || !isDev(version)) {
    return {
      publish: false,
      error: `${version} is a stable release and requires every platform: the ${missing} build got no machine, so nothing is published. Run the release again once that leg is acquired.`,
    };
  }
  if (!switchOn) {
    return {
      publish: false,
      error: `the ${missing} build got no machine, and ${SWITCH} is off: nothing is published. A dev pre-release goes out with Linux alone only when the caller sets ${SWITCH}.`,
    };
  }
  return {
    publish: true,
    note: `Binaries present: ${present.join(', ')}. Missing: ${missing}: GitHub gave that build no machine, and this dev pre-release was published with Linux alone under ${SWITCH}, so a box of that platform is not offered it.`,
  };
}

function arg(argv, name) {
  const at = argv.indexOf(`--${name}`);
  return at >= 0 ? argv[at + 1] : undefined;
}

function main(argv) {
  const dist = arg(argv, 'dist') ?? 'dist';
  const has = (prefix) => TARGETS.filter((t) => existsSync(join(dist, `${prefix}${t}`)));
  const out = releaseLegs({
    built: has('forge-runner-'),
    started: has('started-'),
    version: arg(argv, 'version') ?? '',
    prerelease: arg(argv, 'prerelease') === 'true',
    switchOn: arg(argv, 'linux-only-when-unacquired') === 'true',
  });
  if (!out.publish) {
    console.log(`::error::${out.error}`);
    process.exit(1);
  }
  console.log(out.note);
  const file = arg(argv, 'output');
  if (file) appendFileSync(file, `note<<NOTE_EOF\n${out.note}\nNOTE_EOF\n`);
}

if (runsDirectly(import.meta.url)) main(process.argv.slice(2));
