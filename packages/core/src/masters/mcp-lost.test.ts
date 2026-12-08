import { describe, expect, it } from 'vitest';
import { type MasterJudged, masterVerdict } from './verdict.js';

// ISS-1689: a pane alive whose forge server dropped is restarted by supervision, once.
const alive = (mcpLost: MasterJudged['mcpLost']): MasterJudged =>
  ({
    restarting: null,
    terminal: true,
    standing: 'proceed',
    pane: 'alive',
    capability: 'current',
    serversReadable: true,
    work: { admissible: 1, owed: 0, liveChecks: 0, waits: [], poolWaits: false, jobPanes: 0 },
    conversation: { id: 'c', transcript: 'present', elsewhere: 'none' },
    placement: null,
    holding: { kind: 'nothing' },
    turn: { kind: 'ended' },
    idle: {
      noWorkForSeconds: 0,
      pane: { doing: 'idle', lastEvent: 'stop', lastEventAgoSeconds: 0 },
      children: { total: 0, unfinished: [], lastClosedAgoSeconds: null },
    },
    limit: { refusal: null, hooks: 'unheard', turnStartedAgoMs: null },
    nudge: { digest: 'd', last: null, since: 'unreported', added: null },
    mcpLost,
  }) as unknown as MasterJudged;

const lost = { detail: 'MCP server "forge" is not connected', agoMs: 4000 };
const online = { runnerStatus: 'online', exclusive: false, passOpen: false, archivedAt: null };

describe('a pane alive with its forge server down (ISS-1689)', () => {
  it('is ended and placed again, once', () => {
    expect(masterVerdict(alive(lost), online)).toMatchObject({
      act: 'replace',
      reason: 'mcp_disconnected',
    });
  });

  it('is left standing where its replacement lost the server too', () => {
    expect(masterVerdict(alive(lost), { ...online, mcpRestarted: true })).toMatchObject({
      act: 'leave',
      reason: 'mcp_disconnected',
    });
  });

  it('a connected pane is kept and driven', () => {
    expect(masterVerdict(alive(null), online)).toMatchObject({ act: 'keep' });
  });
});
