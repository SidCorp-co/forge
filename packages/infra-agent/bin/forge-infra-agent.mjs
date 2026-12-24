#!/usr/bin/env node
// forge-infra-agent <config.json> [--once]
// Polls core for approved server commands and runs them; --once makes one pass and exits.

import { createAgent } from '../src/agent.mjs';
import { assertOneIdentity, loadConfig } from '../src/config.mjs';
import { waitSeconds } from '../src/pace.mjs';

const [path, flag] = process.argv.slice(2);
if (!path || (flag && flag !== '--once')) {
  process.stderr.write('usage: forge-infra-agent <config.json> [--once]\n');
  process.exit(2);
}

const config = loadConfig(path);
assertOneIdentity(config);
const agent = createAgent(config, { log: (m) => process.stderr.write(`${new Date().toISOString()} ${m}\n`) });

let stopping = false;
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { stopping = true; });

let idlePasses = 0;
do {
  const began = Date.now();
  let failed = false;
  try {
    const done = await agent.tick();
    idlePasses = done.length === 0 ? idlePasses + 1 : 0;
    for (const d of done) process.stdout.write(`${JSON.stringify(d)}\n`);
  } catch (e) {
    failed = true;
    process.stderr.write(`${new Date().toISOString()} pass failed: ${e?.message ?? e}\n`);
    if (flag === '--once') process.exitCode = 1;
  }
  if (flag === '--once' || stopping) break;
  const wait = waitSeconds({ pollSeconds: config.pollSeconds, idlePasses, passMs: Date.now() - began, failed });
  await new Promise((r) => setTimeout(r, wait * 1000));
} while (!stopping);
