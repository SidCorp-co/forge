import { describe, expect, it } from 'vitest';
import {
  PLACEMENT_DETAIL_UNITS,
  PLACEMENT_WIRE_MAX,
  parsePlacementReport,
} from './placement-report.js';

const PROJECT = '7f1d0f0e-0000-4000-8000-000000000001';
const entry = {
  projectId: PROJECT,
  slug: 'sid-growth',
  name: 'forge-master-sid-growth',
  attempts: 6,
  errorKind: 'ArgumentListTooLong',
  at: 1_800_000_000,
  detail: 'start refused',
};

describe('the box names the masters it stopped placing on its heartbeat', () => {
  it('reads a whole picture, an empty list included', () => {
    expect(parsePlacementReport({ stopped: [entry] })).toEqual({
      report: { stopped: [entry], failing: [] },
    });
    expect(parsePlacementReport({ stopped: [] })).toEqual({ report: { stopped: [], failing: [] } });
  });

  it('reads the masters it still retries, with when their failures began', () => {
    const failing = [{ ...entry, attempts: 2, firstAt: 1_799_999_000 }];
    expect(parsePlacementReport({ stopped: [], failing })).toEqual({
      report: { stopped: [], failing },
    });
  });

  it('refuses a project named both stopped and failing', () => {
    const read = parsePlacementReport({ stopped: [entry], failing: [entry] });
    expect((read as { refusal: string }).refusal.startsWith('masterPlacements.failing:')).toBe(
      true,
    );
  });

  it.each([
    [
      'a list past the bound',
      { stopped: Array(PLACEMENT_WIRE_MAX + 1).fill(entry) },
      'masterPlacements.stopped',
    ],
    [
      'a detail past the bound',
      { stopped: [{ ...entry, detail: 'x'.repeat(PLACEMENT_DETAIL_UNITS + 1) }] },
      'masterPlacements.stopped.0.detail',
    ],
    [
      'a project that is no uuid',
      { stopped: [{ ...entry, projectId: 'sid-growth' }] },
      'masterPlacements.stopped.0.projectId',
    ],
    [
      'no attempts',
      { stopped: [{ ...entry, attempts: 0 }] },
      'masterPlacements.stopped.0.attempts',
    ],
    ['a field core does not know', { stopped: [], extra: 1 }, 'masterPlacements'],
    ['the same project twice', { stopped: [entry, entry] }, 'masterPlacements.stopped'],
    ['not an object', 'stopped', 'masterPlacements'],
  ])('%s is refused by name', (_, sent, at) => {
    const read = parsePlacementReport(sent);
    expect('report' in read).toBe(false);
    expect((read as { refusal: string }).refusal.startsWith(`${at}:`)).toBe(true);
  });
});
