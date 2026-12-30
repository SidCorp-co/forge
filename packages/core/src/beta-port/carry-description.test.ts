// @direct-test-of packages/core/src/beta-port/carry-description.ts

import { describe, expect, it } from 'vitest';
import type { PeerAnswer } from '../integrations/peer-forge/index.js';
import type { CopyTarget } from './carry.js';
import { carryDescription, type DescriptionDeps } from './carry-description.js';

const FEEDBACK: CopyTarget = { kind: 'feedback', projectId: 'dev-project', itemId: 'fb-item' };
const PORTED = 'The export button does nothing on Safari.';
const EDITED = 'The export button does nothing on Safari 17 and on Firefox.';

const ok = <T>(value: T): PeerAnswer<T> => ({ ok: true, value });

function fakeWorld(state: { beta: PeerAnswer<string | null>; dev: string | null }) {
  const ledger = new Set<string>();
  const notes: string[] = [];
  const deps: DescriptionDeps = {
    readDescription: async () => state.beta,
    copiedRows: async () => new Set(ledger),
    recordCopy: async (copy) => {
      ledger.add(`${copy.kind}:${copy.betaRowId}`);
    },
    devText: async () => state.dev,
    writeNote: async (_target, _uploader, text) => {
      notes.push(text);
      return { ok: true };
    },
  };
  const fire = (listed?: string | null) =>
    carryDescription(deps, {
      betaIssueId: 'beta-issue-750',
      betaKey: 'ISS-750',
      listed,
      target: FEEDBACK,
      uploaderId: 'twin-owner',
    });
  return { deps, ledger, notes, state, fire };
}

describe('carryDescription (ISS-2093 c15)', () => {
  it('copies nothing for the description the port already carried', async () => {
    const world = fakeWorld({
      beta: ok(PORTED),
      dev: `Ported from forge-beta ISS-750\n\n${PORTED}`,
    });

    expect(await world.fire()).toEqual({ carried: false, refused: [] });
    expect(world.notes).toEqual([]);
    expect(world.ledger.size).toBe(1);
  });

  it('carries a description edited on beta after the port to the dev item, once', async () => {
    const world = fakeWorld({
      beta: ok(PORTED),
      dev: `Ported from forge-beta ISS-750\n\n${PORTED}`,
    });
    await world.fire();

    world.state.beta = ok(EDITED);
    expect(await world.fire()).toEqual({ carried: true, refused: [] });
    expect(await world.fire()).toEqual({ carried: false, refused: [] });

    expect(world.notes).toHaveLength(1);
    expect(world.notes[0]).toContain('forge-beta ISS-750');
    expect(world.notes[0]).toContain('description was edited');
    expect(world.notes[0]).toContain(EDITED);
  });

  it('carries an edit made before this fire first read the pair, read from the list row', async () => {
    const world = fakeWorld({
      beta: { ok: false, refusal: { code: 'NOT_CALLED', status: 500, detail: 'list row used' } },
      dev: `Ported from forge-beta ISS-750\n\n${PORTED}`,
    });

    expect(await world.fire(EDITED)).toEqual({ carried: true, refused: [] });
    expect(world.notes[0]).toContain(EDITED);
  });

  it('names a beta read it could not make, records nothing and tries again next fire', async () => {
    const world = fakeWorld({
      beta: { ok: false, refusal: { code: 'PEER_FORGE_UNREACHABLE', status: 503, detail: 'down' } },
      dev: PORTED,
    });

    const out = await world.fire();
    expect(out.carried).toBe(false);
    expect(out.refused).toEqual([
      'ISS-750 description: PEER_FORGE_UNREACHABLE (down); tried again next fire',
    ]);
    expect(world.ledger.size).toBe(0);
  });

  it('says a description emptied on beta was emptied', async () => {
    const world = fakeWorld({ beta: ok(PORTED), dev: PORTED });
    await world.fire();
    world.state.beta = ok(null);

    expect(await world.fire()).toEqual({ carried: true, refused: [] });
    expect(world.notes[0]).toContain('emptied');
  });
});
