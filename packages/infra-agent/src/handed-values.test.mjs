// @direct-test-of packages/infra-agent/src/handed-values.mjs
// @direct-test-of packages/infra-agent/src/agent.mjs
// ISS-2321 c12: a project secret an order names reaches the agent beside the claim; the agent puts it
// in place of its reference for the run and scrubs it from everything it reports.

import { describe, expect, it } from 'vitest';
import { createAgent } from './agent.mjs';
import { parseConfig } from './config.mjs';
import { withHandedValues } from './handed-values.mjs';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const REF = 'secret://epod/db-password';
const HANDED = 'handedvalue-9Xq2k7';

describe('the values core hands beside a claim', () => {
  it('stand in for their references in set_env, leaving every other value and the signed order as they were', () => {
    const signed = { id: 'c', action: 'set_env', params: { target: 'deployment/api', env: { DB_PASSWORD: REF, HOLD: 'secret://hub-pw', WORKERS: '4' } } };
    const { command, secrets } = withHandedValues(signed, { [REF]: HANDED });
    expect(command.params.env).toEqual({ DB_PASSWORD: HANDED, HOLD: 'secret://hub-pw', WORKERS: '4' });
    expect(signed.params.env.DB_PASSWORD).toBe(REF);
    expect(secrets).toEqual([HANDED]);
    expect(withHandedValues(signed, undefined)).toEqual({ command: signed, secrets: [] });
  });

  it('are scrubbed from what the agent reports, though no secret-shaped name carries them', async () => {
    const command = { id: '22222222-2222-4222-8222-222222222222', server: 'hub-dev', environment: 'dev', action: 'logs', params: { target: 'hub-api' } };
    const reports = [];
    const fetch = async (url, init = {}) => {
      const path = new URL(url).pathname;
      if (path.includes('/servers/access-grants')) return new Response(JSON.stringify({ grants: [] }), { status: 200 });
      if (path.includes('/servers/session-lines')) return new Response(JSON.stringify({ lines: [] }), { status: 200 });
      if ((init.method ?? 'GET') === 'GET') return new Response(JSON.stringify({ commands: [command] }), { status: 200 });
      if (path.endsWith('/claim')) {
        return new Response(JSON.stringify({ ok: true, command, signature: 'ab'.repeat(32), values: { [REF]: HANDED } }), { status: 200 });
      }
      reports.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };
    const config = parseConfig({ coreUrl: 'https://core.test', projects: [{ id: PROJECT, tokenEnv: 'T', servers: { 'hub-dev': { kind: 'docker', environment: 'dev', targets: ['hub-api'] } } }] });
    const run = async () => ({ code: 0, stdout: `ready, connected with ${HANDED}`, stderr: '' });
    await createAgent(config, { env: { T: 'tok-secret-value' }, fetch, run }).tick();
    expect(reports[0].result).toContain('ready');
    expect(JSON.stringify(reports)).not.toContain(HANDED);
  });
});
