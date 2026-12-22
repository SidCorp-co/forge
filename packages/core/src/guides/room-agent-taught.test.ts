// @direct-test-of packages/core/src/guides/room-agent-guide.ts
// ISS-2026 (REQ-140 BC-1): the room agent's guide is knowledge, not a literal in core, so a change to
// it is a write that takes effect with no release. Each test here goes red if core reads it again.
import { readFileSync } from 'node:fs';
import { TEACHING_TEXT_MAX_BYTES, type TeachingEntry } from '@forge/contracts/teaching';
import { afterEach, describe, expect, it } from 'vitest';
import { provideTeachingReader } from '../knowledge/teaching.js';
import { seededReader, seededTeaching } from '../knowledge/teaching-seed.fixture.js';
import {
  guideTeachingSlug,
  REQUIRED_TEACHING,
  TAUGHT_GUIDE_PARTS,
} from '../knowledge/teaching-slugs.js';
import { getCodeGuide, getGuide } from './registry.js';
import { ROOM_AGENT_GUIDE } from './room-agent-guide.js';
import { SCREEN_REPORT_RULE } from './screen-report-rule.js';

const PARTS = ['room-agent', ...(TAUGHT_GUIDE_PARTS['room-agent'] ?? [])];

afterEach(() => provideTeachingReader(seededReader));

describe('the room agent guide is read from the teaching snapshots', () => {
  it('core carries no text of it: no body, nothing served from code', () => {
    expect('body' in ROOM_AGENT_GUIDE).toBe(false);
    expect(getCodeGuide('room-agent')).toBeUndefined();
    const source = readFileSync(new URL('./room-agent-guide.ts', import.meta.url), 'utf8');
    expect(Buffer.byteLength(source)).toBeLessThan(3000);
  });

  it('each entry is below the session budget and core requires every one', () => {
    for (const part of PARTS) {
      const entry = seededTeaching().get(guideTeachingSlug(part));
      expect(entry, part).toBeDefined();
      expect(Buffer.byteLength(entry?.body ?? '', 'utf8'), part).toBeLessThan(
        TEACHING_TEXT_MAX_BYTES,
      );
      expect(REQUIRED_TEACHING, part).toContain(guideTeachingSlug(part));
    }
  });

  it('serves the entries in order as one body, with the screen-report rule written out', async () => {
    const served = (await getGuide('room-agent'))?.body ?? '';
    const at = [
      '### Reading a message',
      '### An act you do not hold',
      '### A secret you need',
      '### Consent',
    ].map((h) => served.indexOf(h));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(served).toContain(SCREEN_REPORT_RULE);
    expect(served).not.toContain('${');
  });

  it('a text written at the platform tier is what is served, with no core change', async () => {
    const seeded = seededTeaching();
    for (const part of PARTS) {
      const slug = guideTeachingSlug(part);
      const entry = seeded.get(slug) as TeachingEntry;
      const planted = `PLANTED-${part}`;
      provideTeachingReader(async (t) =>
        t.orgId === null && t.projectId === null
          ? {
              id: 'planted',
              entries: new Map(seeded).set(slug, { ...entry, body: `${planted}\n\n${entry.body}` }),
            }
          : undefined,
      );
      expect((await getGuide('room-agent'))?.body, part).toContain(planted);
    }
  });
});
