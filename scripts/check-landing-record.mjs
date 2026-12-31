#!/usr/bin/env node
// The pre-push half of `lib/landing-record.mjs`: reads git's ref list on stdin, exit 1 where the
// landing branch would take a commit no merge check passed, 2 where the branch cannot be read.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LANDING_FILE } from './lib/base-branch.mjs';
import { unchecked } from './lib/landing-record.mjs';

const root = process.cwd();
const file = join(root, LANDING_FILE);
// a checkout declaring no landing branch has none to guard
if (!existsSync(file)) process.exit(0);
let branch;
try {
  branch = JSON.parse(readFileSync(file, 'utf8')).base;
} catch (e) {
  console.error(`check-landing-record: ${LANDING_FILE} could not be read (${e.message})`);
  process.exit(2);
}
const refused = unchecked(root, branch, readFileSync(0, 'utf8'));
for (const line of refused) console.error(`[pre-push] FAIL: ${line}`);
process.exit(refused.length ? 1 : 0);
