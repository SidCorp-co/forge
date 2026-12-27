import { readdirSync, readFileSync } from 'node:fs';
import type { TeachingEntry } from '@forge/contracts/teaching';
import type { ActiveSet, Tier } from './teaching.js';

const DIR = new URL('../../drizzle/migrations/', import.meta.url);
const SEED = /\$teaching_seed\$(.*?)\$teaching_seed\$/gs;

export function seededTeaching(through?: string): ReadonlyMap<string, TeachingEntry> {
  const seeded = new Map<string, TeachingEntry>();
  for (const file of readdirSync(DIR)
    .filter((f) => f.endsWith('.sql') && (!through || f <= `${through}.sql`))
    .sort()) {
    for (const found of readFileSync(new URL(file, DIR), 'utf8').matchAll(SEED)) {
      const entries = JSON.parse(found[1] ?? '{}') as Record<string, TeachingEntry>;
      for (const [slug, entry] of Object.entries(entries)) seeded.set(slug, entry);
    }
  }
  return seeded;
}

export async function seededReader(t: Tier): Promise<ActiveSet> {
  return t.orgId === null && t.projectId === null
    ? { id: 'seed', entries: seededTeaching() }
    : undefined;
}
