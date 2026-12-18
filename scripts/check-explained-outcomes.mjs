#!/usr/bin/env node
// An outcome a person reads carries its state AND the reason for it (ISS-1571, VISION:
// state-never-lies). Three recorded cases: a database constraint's name, why a run was lent, and why a
// release held an issue. The verdict is `lib/explained-outcomes.mjs`; this reads the tree and exits.
//
//   node scripts/check-explained-outcomes.mjs
//
// Exit 0 every case explained · 1 a refusal · 2 could not run.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { judgeExplained } from './lib/explained-outcomes.mjs';
import { ROOT } from './lib/gate.mjs';

const read = (path) => {
  const abs = join(ROOT, path);
  return existsSync(abs) ? readFileSync(abs, 'utf8') : null;
};
const faults = judgeExplained(read);
if (faults.length === 0) {
  console.log('explained-outcomes: 3 case(s) read, each outcome carries its reason');
  process.exit(0);
}
console.error(`explained-outcomes: ${faults.length} refusal(s):\n`);
for (const f of faults) console.error(`  ${f.rule} ${f.where}: ${f.why}`);
console.error(
  '\nAn outcome shown without the reason a person needs to understand it breaks VISION: state-never-lies;\n' +
    'put the reason on the read surface the case names (scripts/lib/explained-outcomes.mjs).',
);
process.exit(1);
