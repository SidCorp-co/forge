// @direct-test-of packages/infra-agent/src/config.mjs
// @direct-test-of packages/infra-agent/src/params.mjs
// @direct-test-of packages/infra-agent/src/docker.mjs
// @direct-test-of packages/infra-agent/src/compose-service.mjs

// ISS-2419, planted from order d3b9f02d: sidchat-stg on ePOD's sidcorpproxy-epod (scope crm-prod), refused on 0.4.0-dev.1198.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAgent } from './agent.mjs';
import { withAddedServices } from './compose-service.mjs';
import { parseConfig } from './config.mjs';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const SIDCHAT = ['sidchat-stg-rocketchat-1', 'sidchat-stg-edge-1', 'sidchat-stg-official-official-1'];

let envDir;
beforeEach(() => {
  envDir = mkdtempSync(join(tmpdir(), 'forge-infra-svcscope-'));
});
afterEach(() => {
  rmSync(envDir, { recursive: true, force: true });
});

const epodMachine = (sidchat = { targets: SIDCHAT, scope: { composeProject: 'sidchat-stg' } }, over = {}) => ({
  kind: 'docker',
  environment: 'prod',
  targets: ['crm-go-backend', ...SIDCHAT],
  scope: { composeProject: 'crm-prod' },
  envDir,
  services: { epodsystem: { targets: ['crm-go-backend'] }, 'sidchat-stg': sidchat },
  ...over,
});
const configOf = (machine) => parseConfig({ coreUrl: 'https://core.test', projects: [{ id: PROJECT, tokenEnv: 'T', servers: { 'sidcorpproxy-epod': machine } }] });

const composeLabels = (project, service) => ({
  'com.docker.compose.project': project,
  'com.docker.compose.service': service,
  'com.docker.compose.project.working_dir': `/srv/${project}`,
  'com.docker.compose.project.config_files': `/srv/${project}/compose.yml`,
});
const CONTAINERS = {
  'crm-go-backend': composeLabels('crm-prod', 'backend'),
  'sidchat-stg-rocketchat-1': composeLabels('sidchat-stg', 'rocketchat'),
  // listed under the sidchat service on the host, yet the container belongs to ePOD's project
  'sidchat-stg-edge-1': composeLabels('crm-prod', 'edge'),
  'sidchat-stg-official-official-1': composeLabels('sidchat-stg', 'official'),
};
const inspectJson = JSON.stringify([{ State: { Status: 'running', Running: true, StartedAt: 't', Health: null }, RestartCount: 0, Image: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaa', Config: { Image: 'registry.test/x:v1' } }]);

function dockerHost(log) {
  return async (file, args) => {
    log.push([file, ...args]);
    if (args[0] === 'inspect' && args.includes('{{json .Config.Labels}}')) return { code: 0, stdout: JSON.stringify(CONTAINERS[args.at(-1)] ?? {}), stderr: '' };
    if (args[0] === 'inspect') return { code: 0, stdout: inspectJson, stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  };
}

async function order(machine, { service, action = 'status', params }) {
  const reports = [];
  const command = { id: 'd3b9f02d-0000-4000-8000-000000000000', server: 'sidcorpproxy-epod', environment: 'prod', service, action, params };
  const fetch = async (url, init = {}) => {
    const path = new URL(url).pathname;
    if (path.includes('/servers/access-grants')) return new Response(JSON.stringify({ grants: [] }), { status: 200 });
    if (path.includes('/servers/session-lines')) return new Response(JSON.stringify({ lines: [] }), { status: 200 });
    if ((init.method ?? 'GET') === 'GET') return new Response(JSON.stringify({ commands: [command] }), { status: 200 });
    if (path.endsWith('/claim')) return new Response(JSON.stringify({ ok: true, command, signature: 'ab'.repeat(32) }), { status: 200 });
    reports.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  const log = [];
  const agent = createAgent(configOf(machine), { env: { T: 'tok-secret-value' }, fetch, run: dockerHost(log) });
  await agent.tick();
  return { report: reports[0], log };
}

describe('a service scope replaces the machine scope for that service’s orders (ISS-2419 c1)', () => {
  it('runs status on sidchat-stg-rocketchat-1 under the service scope sidchat-stg, on a machine scoped crm-prod', async () => {
    const { report } = await order(epodMachine(), { service: 'sidchat-stg', params: { target: 'sidchat-stg-rocketchat-1' } });
    expect(report.result).not.toContain('AGENT_TARGET_OUT_OF_SCOPE');
    expect(report.ok).toBe(true);
  });

  it('writes set_env of a sidchat-stg container into the override of its own compose project', async () => {
    const { report } = await order(epodMachine(), { service: 'sidchat-stg', action: 'set_env', params: { target: 'sidchat-stg-official-official-1', env: { MODE: 'stg' } } });
    expect(report.ok).toBe(true);
    expect(JSON.parse(readFileSync(join(envDir, 'sidchat-stg-official.override.json'), 'utf8')).services.official.environment).toEqual({ MODE: 'stg' });
  });

  it('gives a service scope on a machine with none the scoped writes, for that service only', async () => {
    const machine = epodMachine(undefined, { scope: undefined });
    const theirs = await order(machine, { service: 'sidchat-stg', action: 'set_env', params: { target: 'sidchat-stg-official-official-1', env: { MODE: 'stg' } } });
    expect(theirs.report.ok).toBe(true);
    const unscoped = await order(machine, { service: 'epodsystem', action: 'set_env', params: { target: 'crm-go-backend', env: { MODE: 'x' } } });
    expect(unscoped.report.result).toContain('AGENT_ACTION_UNSUPPORTED');
  });

  it('makes a service added under a service scope a service of that scope', () => {
    const dir = join(envDir, 'services', 'sidchat-stg-bridge');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'forge-service.json'), JSON.stringify({ service: 'bridge', project: 'sidchat-stg' }));
    const server = withAddedServices(configOf(epodMachine()).projects[0].servers['sidcorpproxy-epod']);
    expect(server.targets).toContain('sidchat-stg-bridge-1');
    expect(server.services.bridge).toEqual({ targets: ['sidchat-stg-bridge-1'], scope: { composeProject: 'sidchat-stg' } });
  });
});

describe('a service with no scope keeps the machine’s (ISS-2419 c2)', () => {
  it('runs ePOD status and set_env on epodsystem exactly as before', async () => {
    const status = await order(epodMachine(), { service: 'epodsystem', params: { target: 'crm-go-backend' } });
    expect(status.report.ok).toBe(true);
    const set = await order(epodMachine(), { service: 'epodsystem', action: 'set_env', params: { target: 'crm-go-backend', env: { LOG: 'debug' } } });
    expect(set.report.ok).toBe(true);
    expect(JSON.parse(readFileSync(join(envDir, 'crm-prod-backend.override.json'), 'utf8')).services.backend.environment).toEqual({ LOG: 'debug' });
  });

  it('still refuses an epodsystem order on a container of another compose project', async () => {
    const machine = epodMachine(undefined, { services: { epodsystem: { targets: ['crm-go-backend', 'sidchat-stg-rocketchat-1'] }, 'sidchat-stg': { targets: SIDCHAT, scope: { composeProject: 'sidchat-stg' } } } });
    const { report, log } = await order(machine, { service: 'epodsystem', params: { target: 'sidchat-stg-rocketchat-1' } });
    expect(report.result).toContain('AGENT_TARGET_OUT_OF_SCOPE');
    expect(report.result).toContain('crm-prod');
    expect(log).toHaveLength(1);
  });
});

describe('a service scope is held to its targets (ISS-2419 c3)', () => {
  it('refuses at load a service scope that matches none of the service’s targets, naming the service and the scope', () => {
    expect(() => configOf(epodMachine({ targets: SIDCHAT, scope: { composeProject: 'sidchat-prod' } }))).toThrow(/services\.sidchat-stg\.scope.*sidchat-prod/);
  });

  it('refuses at load a service scope of the wrong shape or on a machine that is not docker', () => {
    expect(() => configOf(epodMachine({ targets: SIDCHAT, scope: { composeProject: 'sidchat-stg', label: 'forge.project=sidchat' } }))).toThrow(/services\.sidchat-stg\.scope/);
    expect(() => configOf(epodMachine({ targets: SIDCHAT, scope: { composeProject: 'Bad Name' } }))).toThrow(/services\.sidchat-stg\.scope\.composeProject/);
    const host = { kind: 'host', environment: 'prod', targets: ['docker:sidchat-stg-edge-1'], exec: { mode: 'local' }, services: { 'sidchat-stg': { targets: ['docker:sidchat-stg-edge-1'], scope: { composeProject: 'sidchat-stg' } } } };
    expect(() => configOf(host)).toThrow(/services\.sidchat-stg\.scope.*docker/);
  });

  it('still refuses a target of the service that lies outside the service scope, before it acts', async () => {
    const { report, log } = await order(epodMachine(), { service: 'sidchat-stg', params: { target: 'sidchat-stg-edge-1' } });
    expect(report.ok).toBe(false);
    expect(report.result).toContain('AGENT_TARGET_OUT_OF_SCOPE');
    expect(report.result).toContain('compose project sidchat-stg');
    expect(log).toHaveLength(1);
  });
});
