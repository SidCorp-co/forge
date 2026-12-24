import { afterEach, beforeEach, vi } from 'vitest';
import { gateClock } from '../../src/release-batch/declared-gate.js';

// a cut waits for a running or unreported check, bounded by the declared timeout (ISS-841 c4); call this at the top
// of a file whose cut meets a pending check, so the wait ends at once and names the seconds it waited
export function skipGateWaits(): void {
  beforeEach(() => {
    let offset = 0;
    vi.spyOn(gateClock, 'now').mockImplementation(() => new Date(Date.now() + offset));
    vi.spyOn(gateClock, 'sleep').mockImplementation(async (ms: number) => {
      offset += ms;
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
}
