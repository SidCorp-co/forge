#!/usr/bin/env node
// forge-infra-proxy-rules <config.json>
// Prints the filtering Docker socket proxy's allowlist for the one project the config names, as the
// KEY=value lines of its environment file (README, "Docker through a filtering proxy").

import { loadConfig } from '../src/config.mjs';
import { renderProxyEnv } from '../src/socket-proxy.mjs';

const [path] = process.argv.slice(2);
if (!path) {
  process.stderr.write('usage: forge-infra-proxy-rules <config.json>\n');
  process.exit(2);
}
process.stdout.write(renderProxyEnv(loadConfig(path).projects[0]));
