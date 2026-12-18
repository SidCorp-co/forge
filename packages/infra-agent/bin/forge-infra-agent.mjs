#!/usr/bin/env node
// forge-infra-agent <config.json> [--once]
// Polls core for approved server commands and runs them; --once makes one pass and exits.

import { createAgent } from '../src/agent.mjs';
import { createBroker, listenBroker } from '../src/broker.mjs';
import { assertOneIdentity, loadConfig } from '../src/config.mjs';

const [path, flag] = process.argv.slice(2);
if (!path || (flag && flag !== '--once')) {
  process.stderr.write('usage: forge-infra-agent <config.json> [--once]\n');
  process.exit(2);
}

const config = loadConfig(path);
assertOneIdentity(config);
const agent = createAgent(config, { log: (m) => process.stderr.write(`${new Date().toISOString()} ${m}\n`) });

const log = (m) => process.stderr.write(`${new Date().toISOString()} ${m}\n`);
const broker = config.broker && flag !== '--once' ? listenBroker(config, createBroker(config, { log }), log) : null;

let stopping = false;
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { stopping = true; });

do {
  try {
    const done = await agent.tick();
    for (const d of done) process.stdout.write(`${JSON.stringify(d)}\n`);
  } catch (e) {
    process.stderr.write(`${new Date().toISOString()} pass failed: ${e?.message ?? e}\n`);
    if (flag === '--once') process.exitCode = 1;
  }
  if (flag === '--once' || stopping) break;
  await new Promise((r) => setTimeout(r, config.pollSeconds * 1000));
} while (!stopping);
broker?.close();
