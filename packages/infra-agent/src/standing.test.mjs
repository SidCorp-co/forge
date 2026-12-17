// @direct-test-of packages/infra-agent/src/standing.mjs
// @direct-test-of packages/infra-agent/src/agent.mjs

import { describe, expect, it } from 'vitest';
import { createAgent } from './agent.mjs';
import { parseConfig } from './config.mjs';
import { withStanding } from './standing.mjs';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const held = { name: 'hub-dev', kind: 'docker', environment: 'dev', targets: ['hub-api'] };

describe('standing full rights are held only on a one-project machine (REQ-132 BC-6)', () => {
  it('holds the flag when core declares it for a machine of one project', () => {
    expect(withStanding(held, { standingFullRights: true, projects: 1 }).standingFullRights).toBe(true);
  });

  it('never holds it on a shared machine, and logs the refusal by name', () => {
    const lines = [];
    const out = withStanding(held, { standingFullRights: true, projects: 2 }, (l) => lines.push(l));
    expect(out.standingFullRights).toBe(false);
    expect(lines).toEqual([expect.stringContaining('AGENT_STANDING_SHARED')]);
  });

  it('holds nothing without the flag, or from a core that sends no machine', () => {
    expect(withStanding(held, { standingFullRights: false, projects: 1 }).standingFullRights).toBe(false);
    expect(withStanding(held, undefined).standingFullRights).toBe(false);
    expect(withStanding(held, { projects: 1 }).standingFullRights).toBe(false);
  });

  it('refuses a shared machine through the agent loop and still runs the command', async () => {
    const command = { id: '22222222-2222-4222-8222-222222222222', server: 'hub-dev', environment: 'dev', action: 'status', params: { target: 'hub-api' } };
    const fetch = async (url, init = {}) => {
      const path = new URL(url).pathname;
      if (path.includes('/access-grants')) return new Response(JSON.stringify({ grants: [] }));
      if (path.includes('/session-lines')) return new Response(JSON.stringify({ lines: [] }));
      if ((init.method ?? 'GET') === 'GET') return new Response(JSON.stringify({ commands: [command] }));
      if (path.endsWith('/claim')) {
        return new Response(JSON.stringify({ command, signature: 'ab'.repeat(32), machine: { standingFullRights: true, projects: 2 } }));
      }
      return new Response(JSON.stringify({ ok: true }));
    };
    const lines = [];
    const config = parseConfig({ coreUrl: 'https://core.test', projects: [{ id: PROJECT, tokenEnv: 'T', servers: { 'hub-dev': { kind: 'docker', environment: 'dev', targets: ['hub-api'] } } }] });
    const run = async () => ({ code: 0, stdout: '[]', stderr: '' });
    const done = await createAgent(config, { env: { T: 'tok' }, fetch, log: (l) => lines.push(l), run }).tick();
    expect(done[0]).toMatchObject({ id: command.id, reported: true });
    expect(lines.some((l) => l.startsWith('AGENT_STANDING_SHARED'))).toBe(true);
  });
});
