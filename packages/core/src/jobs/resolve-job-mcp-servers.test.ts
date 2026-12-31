// REQ-163 (ISS-2387): the servers a box is handed carry the box in each relay ticket, so the relay
// can name the acting master to the provider; a session resolved for no box names none.

import { describe, expect, it, vi } from 'vitest';

const applyGrantedMcpServers = vi.fn(async () => ({ map: null, produced: [] }));
vi.mock('./ports.js', () => ({
  jobsPorts: () => ({ mcpServers: { applyGrantedMcpServers } }),
}));

const { resolveSessionMcpServers } = await import('./resolve-job-mcp-servers.js');

describe('resolveSessionMcpServers', () => {
  it('hands the box it resolves for to the relay tickets it signs', async () => {
    await resolveSessionMcpServers('p1', 'device-1');
    expect(applyGrantedMcpServers).toHaveBeenLastCalledWith('p1', 'device-1');
  });

  it('names no box where none asked', async () => {
    await resolveSessionMcpServers('p1');
    expect(applyGrantedMcpServers).toHaveBeenLastCalledWith('p1', undefined);
  });
});
