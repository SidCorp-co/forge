// scratch, never committed: records every statement shape a test file sends
import { appendFileSync } from 'node:fs';
import { beforeAll } from 'vitest';

const OUT = '/home/dev/forge/projects/forge-core-dev/.claude/worktrees/b-perf27/.claude/scratch/census.tsv';
const WANT = new Set((process.env.CENSUS_WANT ?? '').split(',').filter(Boolean));
beforeAll(async () => {
  const { db } = await import('../../src/db/client.js');
  const { fingerprintOf } = await import('../../src/db/statement-shapes.js');
  const client = (db as unknown as { $client: { unsafe: (...a: unknown[]) => unknown } }).$client;
  const unsafe = client.unsafe;
  const seen = new Set<string>();
  client.unsafe = (...args: unknown[]) => {
    const text = String(args[0]);
    const fp = fingerprintOf(text);
    if (!seen.has(fp)) {
      seen.add(fp);
      if (WANT.size === 0 || WANT.has(fp)) {
        const site = (new Error().stack ?? '').split('\n').filter((l) => l.includes('/src/') && !l.includes('/src/db/')).slice(0, 4).map((l) => l.trim()).join(' < ');
        appendFileSync(OUT, `${fp}\t${site}\t${text.replace(/\s+/g, ' ')}\n`);
      }
    }
    return unsafe(...args);
  };
});
