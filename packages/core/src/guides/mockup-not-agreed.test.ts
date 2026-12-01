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
      'A behaviour a mockup draws that no requirement criterion states is not yet agreed: it goes to the requirement as a revision first, and is built to only once agreed.',
    );
  });

  it('the product role guide carries the same rule where it meets a mockup', () => {
    expect(prose('product-role')).toContain(
      'A behaviour a mockup draws that no criterion states goes to the requirement as a revision before anyone builds it.',
    );
  });
});
