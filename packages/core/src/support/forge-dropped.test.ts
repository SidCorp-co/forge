import { beforeEach, describe, expect, it, vi } from 'vitest';

const tell = vi.hoisted(() => vi.fn());
vi.mock('./last-resort.js', () => ({ tellRoomNotice: tell }));

import { tellForgeDropped } from './forge-dropped.js';

const room = { id: 'r', rid: 'rid', projectId: 'p' } as never;

// ISS-1665 (ISS-1717 criterion 8)
describe('a room session whose forge server dropped', () => {
  beforeEach(() => tell.mockReset());

  it('is told to the technical channel under its name even though a retry will answer (rule: forge-drop-is-told)', async () => {
    tell.mockResolvedValue({ posted: true, messageId: 'm', conversationId: '' });
    expect(await tellForgeDropped(room, { failureReason: 'agent_forge_disconnected' })).toBe(true);
    expect(tell).toHaveBeenCalledOnce();
    expect(tell.mock.calls[0]?.[2]).toContain('agent_forge_disconnected');
  });

  it('says nothing for any other end', async () => {
    expect(await tellForgeDropped(room, { failureReason: 'agent_killed' })).toBe(false);
    expect(tell).not.toHaveBeenCalled();
  });
});
