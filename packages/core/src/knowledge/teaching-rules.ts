import { TEACHING_TEXT_MAX_BYTES, type TeachingEntry } from '@forge/contracts/teaching';
import { readTierPolicy, TIER_POLICY_SLUG } from '@forge/contracts/tiers';
import { RefusalError, refuser } from '../lib/refusal.js';

export const refuse =
  refuser<import('@forge/contracts/teaching').TeachingRefusalCode>('TEACHING_REFUSED');

export type TeachingSet = ReadonlyMap<string, TeachingEntry>;

export interface TeachingLayer {
  scope: 'platform' | 'org' | 'project';
  entries: TeachingSet;
}

export interface TeachingChecks {
  required: readonly string[];
  doorExists: (id: string) => boolean;
}

export function effectiveTeaching(
  layers: readonly TeachingLayer[],
): Map<string, TeachingEntry & { from: TeachingLayer['scope'] }> {
  const out = new Map<string, TeachingEntry & { from: TeachingLayer['scope'] }>();
  for (const layer of layers) {
    for (const [slug, entry] of layer.entries) {
      const held = out.get(slug);
      if (held?.locked) continue;
      out.set(slug, { ...entry, from: layer.scope });
    }
  }
  return out;
}

export function lockedBelow(layers: readonly TeachingLayer[], slug: string): TeachingLayer | null {
  return layers.find((l) => l.entries.get(slug)?.locked) ?? null;
}

/** A text core parses rather than hands an agent: its body is read whole before the set activates. */
function checkParsedBody(slug: string, entry: TeachingEntry): void {
  if (slug !== TIER_POLICY_SLUG) return;
  const read = readTierPolicy(entry.body);
  if (read.ok) return;
  throw new RefusalError(
    read.problems.map((p) => ({ ...p, detail: `${p.detail}. The active policy stays` })),
    'TEACHING_REFUSED',
  );
}

export function validateTeaching(layers: readonly TeachingLayer[], checks: TeachingChecks): void {
  const merged = effectiveTeaching(layers);
  const missing = checks.required.filter((slug) => !merged.has(slug));
  if (missing.length > 0) {
    throw refuse(
      'TEACHING_REQUIRED_MISSING',
      `the set would leave ${missing.map((s) => `\`${s}\``).join(', ')} with no text: core reads each of them, so a set without one is never activated. Write the text first; the active set stays`,
      '/slug',
    );
  }
  for (const layer of layers) {
    for (const [slug, entry] of layer.entries) {
      const bytes = Buffer.byteLength(entry.body, 'utf8');
      if (bytes > TEACHING_TEXT_MAX_BYTES) {
        throw refuse(
          'TEACHING_TEXT_OVER_BUDGET',
          `\`${slug}\` is ${bytes} bytes and a session reads at most ${TEACHING_TEXT_MAX_BYTES} of one text: keep the method short and move the detail to a reference read at the step that needs it. The active set stays`,
          '/body',
        );
      }
      checkParsedBody(slug, entry);
      const unknown = entry.doors.filter((d) => !checks.doorExists(d));
      if (unknown.length > 0) {
        throw refuse(
          'TEACHING_DOOR_UNKNOWN',
          `\`${slug}\` teaches ${unknown.map((d) => `\`${d}\``).join(', ')}, which this build serves no door as: name a door as \`guides/doors.md\` lists it. The active set stays`,
          '/doors',
        );
      }
    }
  }
}
