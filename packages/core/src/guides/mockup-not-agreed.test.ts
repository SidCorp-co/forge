import { describe, expect, it } from 'vitest';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { getGuide } from './registry.js';
import { servedGuideBody } from './served.js';

// at load: a describe reads its guide served while the suite is collected
provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });

const prose = (slug: string) => {
  const guide = getGuide(slug);
  return (guide ? servedGuideBody(guide) : '').split(/\s+/).join(' ');
};

describe('a behaviour a mockup draws and no criterion states is not yet agreed (ISS-1511)', () => {
  // sid-growth L-1 (FB-893): a confirm box, a preview column and a filter read off a mockup were
  // built as agreed when no requirement criterion stated them
  it('the mockups guide sends it to the requirement as a revision first, built to once agreed', () => {
    expect(prose('mockups')).toContain(
      'so the person tries it, not code. What they accept is what a requirement criterion states: a behaviour the mockup draws that no criterion states is not yet agreed, so it goes to the requirement as a revision first and is built to only once agreed.',
    );
  });

  it('the mockups guide no longer says the person agrees on the mockup', () => {
    expect(prose('mockups')).not.toContain('so the person agrees on it');
  });

  it('the issue-writing guide takes a design element no criterion states to the requirement first', async () => {
    const guide = getGuide('writing-an-issue');
    const body = (guide ? servedGuideBody(guide) : '').split(/\s+/).join(' ');
    expect(body).toContain(
      'takes to the requirement first any element no requirement criterion states',
    );
  });
});
