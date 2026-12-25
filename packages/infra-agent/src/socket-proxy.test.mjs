// @direct-test-of packages/infra-agent/src/socket-proxy.mjs
// @direct-test-of packages/infra-agent/src/config.mjs
// @direct-test-of packages/infra-agent/src/docker.mjs
//
// ISS-1875 (REQ-132): the filtering Docker socket proxy's allowlist, the one-project agent, and the docker
// adapters speaking to the proxy socket. The matcher under test is the one that renders the proxy's own
// regexes, read back from the rendered text; the proxy binary is bought and not tested here.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { assertOneIdentity, parseConfig } from './config.mjs';
import { dockerActions } from './docker.mjs';
import { proxyAllows, proxyRulesOf, renderProxyEnv } from './socket-proxy.mjs';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const APP = 'abcd1234efgh5678ijkl9012';
const SOCK = 'unix:///run/forge-docker-proxy/catalog/docker.sock';
const ID = 'a'.repeat(64);

const cfg = (over = {}) => parseConfig({
  coreUrl: 'https://core.test',
  dockerHost: SOCK,
  projects: [{
    id: PROJECT,
    tokenEnv: 'FORGE_INFRA_TOKEN_CATALOG',
    servers: {
      shared: { kind: 'docker', environment: 'prod', targets: ['catalog-api', 'sso.api'] },
      sso: { kind: 'coolify', environment: 'prod', targets: [APP], url: 'https://c.test', tokenEnv: 'COOLIFY_TOKEN_SSO', shell: {} },
      cluster: { kind: 'k8s', environment: 'prod', mode: 'in_cluster', namespace: 'catalog', targets: ['deployment/w'] },
    },
  }],
  ...over,
});

const envText = renderProxyEnv(cfg().projects[0]);
const allows = (method, path) => proxyAllows(envText, method, path);

describe('the socket proxy allows what the agent sends, on the project\'s own containers', () => {
  it('lets container list and inspect, image list, exec create and start through', () => {
    expect(allows('GET', '/v1.45/containers/json')).toBe(true);
    expect(allows('GET', '/containers/catalog-api/json')).toBe(true);
    expect(allows('GET', '/v1.41/images/json')).toBe(true);
    expect(allows('POST', '/v1.45/containers/catalog-api/exec')).toBe(true);
    expect(allows('POST', `/v1.45/exec/${ID}/start`)).toBe(true);
    expect(allows('GET', `/exec/${ID}/json`)).toBe(true);
    expect(allows('GET', '/v1.45/containers/catalog-api/logs')).toBe(true);
    expect(allows('GET', `/containers/${APP}-20261217T010203/logs`)).toBe(true);
  });

  it('matches a Coolify application by its uuid and stamp, and a name with a dot exactly', () => {
    expect(allows('POST', `/containers/${APP}-20261217T010203/exec`)).toBe(true);
    expect(allows('POST', `/containers/web-${APP}-20261217T010203/exec`)).toBe(true);
    expect(allows('POST', '/containers/sso.api/exec')).toBe(true);
    expect(allows('POST', '/containers/ssoXapi/exec')).toBe(false);
  });
});

describe('a Coolify application with a custom container name is allowed by the exact name its machine declares', () => {
  const custom = (names) => {
    const c = cfg();
    c.projects[0].servers.sso.shell = { containerNames: names };
    return (m, p) => proxyAllows(renderProxyEnv(c.projects[0]), m, p);
  };
  it('lets the declared name through and nothing that merely contains it', () => {
    const a = custom(['gwork-anhome-stg-bot']);
    expect(a('POST', '/containers/gwork-anhome-stg-bot/exec')).toBe(true);
    expect(a('GET', '/containers/gwork-anhome-stg-bot/logs')).toBe(true);
    for (const n of ['gwork-anhome-stg-bot-2', 'xgwork-anhome-stg-bot', 'gwork-anhome-stg-bo']) expect(a('POST', `/containers/${n}/exec`)).toBe(false);
    expect(allows('POST', '/containers/gwork-anhome-stg-bot/exec')).toBe(false);
  });
  it('a name that is not exact is refused by the config, by name', () => {
    const raw = { coreUrl: 'https://core.test', dockerHost: SOCK, projects: [{ id: PROJECT, tokenEnv: 'FORGE_INFRA_TOKEN_CATALOG', servers: { sso: { kind: 'coolify', environment: 'prod', targets: [APP], url: 'https://c.test', tokenEnv: 'COOLIFY_TOKEN_SSO', shell: { containerNames: ['bad/name'] } } } }] };
    expect(() => parseConfig(raw)).toThrow(/shell\.containerNames/);
  });
});

describe('the socket proxy refuses everything else (REQ-132 BC-2)', () => {
  it('refuses an exec on a container that is not one of the project\'s targets', () => {
    for (const name of ['coolify-proxy', 'coolify', 'other-api', 'catalog-api-evil', 'xcatalog-api', `${APP}x`, `evil-${APP}`]) {
      expect(allows('POST', `/containers/${name}/exec`), name).toBe(false);
    }
    expect(allows('POST', '/containers/catalog-api/../coolify-proxy/exec')).toBe(false);
    expect(allows('POST', '/containers/catalog-api%2f..%2fcoolify/exec')).toBe(false);
  });

  it('refuses a container run or create, a start, a volume operation and a build', () => {
    expect(allows('POST', '/v1.45/containers/create')).toBe(false);
    expect(allows('POST', '/containers/catalog-api/start')).toBe(false);
    expect(allows('POST', '/containers/catalog-api/kill')).toBe(false);
    expect(allows('DELETE', '/containers/catalog-api')).toBe(false);
    expect(allows('POST', '/volumes/create')).toBe(false);
    expect(allows('GET', '/volumes')).toBe(false);
    expect(allows('DELETE', '/volumes/data')).toBe(false);
    expect(allows('POST', '/build')).toBe(false);
    expect(allows('POST', '/images/create')).toBe(false);
    expect(allows('GET', '/containers/coolify-proxy/json')).toBe(false);
    expect(allows('GET', '/containers/catalog-api/archive')).toBe(false);
    expect(allows('GET', '/containers/coolify-proxy/logs')).toBe(false);
    expect(allows('POST', '/containers/catalog-api/logs')).toBe(false);
    expect(allows('PUT', '/containers/catalog-api/exec')).toBe(false);
  });

  it('the allowlist is a full-path match, so a suffix or prefix does not pass', () => {
    expect(allows('GET', '/containers/json/../create')).toBe(false);
    expect(allows('POST', `/x/exec/${ID}/start`)).toBe(false);
    expect(allows('POST', `/exec/${ID}/start/more`)).toBe(false);
  });

  it('refuses a target no regex can hold exactly, and a project with nothing to allow', () => {
    const bad = cfg().projects[0];
    bad.servers.shared = { ...bad.servers.shared, targets: ['a|b'] };
    expect(() => proxyRulesOf(bad)).toThrow(/not a container name/);
    expect(() => proxyRulesOf({ servers: { c: { kind: 'k8s', targets: ['deployment/w'] } } })).toThrow(/nothing to allow/);
  });

  it('carries no backslash and no dollar sign beyond the anchor, so systemd passes it unchanged', () => {
    for (const re of Object.values(proxyRulesOf(cfg().projects[0]))) {
      expect(re).not.toMatch(/\\/);
      expect(re.slice(0, -1)).not.toContain('$');
      expect(re).not.toContain('%');
    }
  });

  it('the shipped example env is the one the example config renders', () => {
    const example = parseConfig(JSON.parse(readFileSync(new URL('../deploy/config.example.json', import.meta.url), 'utf8')));
    expect(readFileSync(new URL('../deploy/docker-proxy.env.example', import.meta.url), 'utf8')).toBe(renderProxyEnv(example.projects[0]));
  });
});

describe('the docker adapters speak to the proxy socket, never the root socket', () => {
  const ctxOf = (server) => {
    const calls = [];
    return { calls, ctx: { server, params: { target: 'catalog-api', command: ['id'] }, env: {}, run: async (file, args, opts) => { calls.push({ file, args, host: opts?.env?.DOCKER_HOST }); return { code: 0, stdout: 'ok', stderr: '' }; } } };
  };

  it('gives a docker machine and a Coolify shell the config\'s dockerHost', async () => {
    const { docker, sso } = (() => { const c = cfg().projects[0].servers; return { docker: c.shared, sso: c.sso }; })();
    expect(docker.host).toBe(SOCK);
    expect(sso.shell.dockerHost).toBe(SOCK);
    const { ctx, calls } = ctxOf(docker);
    expect((await dockerActions.exec(ctx)).ok).toBe(true);
    expect(calls[0]).toMatchObject({ file: 'docker', args: ['exec', 'catalog-api', 'id'], host: SOCK });
  });

  it('keeps a machine\'s own host, and refuses a dockerHost that is not a unix socket path', () => {
    const own = parseConfig({ coreUrl: 'https://c.test', dockerHost: SOCK, projects: [{ id: PROJECT, tokenEnv: 'T', servers: { d: { kind: 'docker', environment: 'dev', targets: ['a'], host: 'unix:///other.sock' } } }] });
    expect(own.projects[0].servers.d.host).toBe('unix:///other.sock');
    for (const bad of ['tcp://0.0.0.0:2375', '/var/run/docker.sock', 5]) expect(() => cfg({ dockerHost: bad })).toThrow(/dockerHost/);
  });
});

describe('one agent holds one project\'s identity (REQ-132 BC-4)', () => {
  const two = () => ({
    coreUrl: 'https://core.test',
    projects: [
      { id: PROJECT, tokenEnv: 'FORGE_INFRA_TOKEN_CATALOG', servers: { a: { kind: 'docker', environment: 'dev', targets: ['a'] } } },
      { id: OTHER, tokenEnv: 'FORGE_INFRA_TOKEN_SSO', servers: { b: { kind: 'docker', environment: 'dev', targets: ['b'] } } },
    ],
  });

  it('refuses a config naming two projects, by name, with both tokens', () => {
    expect(() => parseConfig(two())).toThrow(/AGENT_ONE_PROJECT_ONLY.*FORGE_INFRA_TOKEN_CATALOG, FORGE_INFRA_TOKEN_SSO/);
  });

  it('refuses an environment that also holds another project\'s token', () => {
    const c = cfg();
    expect(() => assertOneIdentity(c, { FORGE_INFRA_TOKEN_CATALOG: 'x', FORGE_INFRA_TOKEN_SSO: 'y' })).toThrow(/AGENT_ONE_PROJECT_ONLY.*FORGE_INFRA_TOKEN_SSO/);
    expect(() => assertOneIdentity(c, { FORGE_INFRA_TOKEN_CATALOG: 'x', COOLIFY_TOKEN_SSO: 'y' })).not.toThrow();
  });
});

describe('the cluster agent manifest runs in the cluster as the project\'s own service account (REQ-132 BC-3)', () => {
  const yaml = readFileSync(new URL('../deploy/k8s/forge-infra-agent.yaml', import.meta.url), 'utf8');
  const block = /config\.json: \|\n((?: {4}.*\n)+)/.exec(yaml)?.[1] ?? '';
  const filled = block.replace(/<project uuid>/, PROJECT).replace(/<core host>/, 'core.test').replaceAll(/<[a-z ]+>/g, 'catalog');

  it('its config is an in_cluster machine that the agent accepts and that holds no kubeconfig', () => {
    const c = parseConfig(JSON.parse(filled));
    expect(Object.values(c.projects[0].servers)[0]).toMatchObject({ kind: 'k8s', mode: 'in_cluster' });
    expect(block).not.toMatch(/kubeconfig/);
    expect(yaml).not.toMatch(/hostPath|kubeconfig:/);
  });

  it('runs under hub-catalog and a kubeconfig in that config is refused', () => {
    expect(yaml).toMatch(/serviceAccountName: hub-catalog/);
    const bad = JSON.parse(filled);
    Object.values(bad.projects[0].servers)[0].kubeconfig = '/etc/forge-infra/catalog.kubeconfig';
    expect(() => parseConfig(bad)).toThrow(/in_cluster machine reaches the API with the pod/);
  });
});

describe('the systemd units', () => {
  const unit = (name) => readFileSync(new URL(`../deploy/${name}`, import.meta.url), 'utf8');
  it('start node through env, never a fixed path', () => {
    for (const f of ['forge-infra-agent@.service', 'forge-infra-agent-k8s@.service']) expect(unit(f)).toMatch(/^ExecStart=\/usr\/bin\/env node /m);
  });
  it('give only the docker unit a proxy group, so a k8s-only host starts', () => {
    expect(unit('forge-infra-agent@.service')).toMatch(/^SupplementaryGroups=forge-dp-%i$/m);
    expect(unit('forge-infra-agent-k8s@.service')).not.toMatch(/^SupplementaryGroups=|forge-docker-proxy@/m);
  });
});
