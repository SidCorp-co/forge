// @direct-test-of ../../../contracts/src/public-url.ts
// ISS-2237: a connection's address is a place core calls with the connection's credential, so a
// loopback, private, link-local, metadata or single-label (container-network) address is refused
// where it is written, on every connection a signed-in person can create.

import { monitoringConnectionConfigSchema } from '@forge/contracts/monitoring';
import { supportApiConnectionConfigSchema } from '@forge/contracts/support';
import { describe, expect, it } from 'vitest';
import { autoflowConnectionConfig } from './autoflow/schemas.js';
import { coolifyConfigSchema, coolifyConnectionConfigSchema } from './deploy/coolify/schemas.js';
import { githubConfigBase } from './github/schemas.js';
import { gitlabConfigBase } from './gitlab/schemas.js';
import { rocketchatConfigBase } from './rocketchat/schemas.js';
import { sentryConfigBase } from './sentry/schemas.js';

const INSIDE = [
  'http://127.0.0.1:19450',
  'http://localhost:8080',
  'http://169.254.169.254/latest/meta-data',
  'http://10.0.0.5:9200',
  'http://192.168.1.10',
  'http://172.17.0.2',
  'http://[::1]:8080',
  'http://[::ffff:7f00:1]',
  'http://2130706433',
  'http://0x7f.0.0.1',
  'http://postgres:5432',
  'http://elasticsearch:9200',
  'http://core.internal',
  'http://metadata.google.internal',
  'http://printer.local',
  'http://user:pw@gitlab.example.com',
];
const PUBLIC = 'https://gitlab.example.com';

const sites: Array<[string, (url: string) => boolean]> = [
  ['gitlab baseUrl', (u) => gitlabConfigBase.safeParse({ baseUrl: u }).success],
  ['github apiBaseUrl', (u) => githubConfigBase.safeParse({ apiBaseUrl: u }).success],
  ['rocketchat serverUrl', (u) => rocketchatConfigBase.safeParse({ serverUrl: u }).success],
  [
    'coolify connection baseUrl',
    (u) => coolifyConnectionConfigSchema.safeParse({ baseUrl: u }).success,
  ],
  [
    'coolify target healthUrl',
    (u) =>
      coolifyConfigSchema.safeParse({
        baseUrl: PUBLIC,
        targets: [{ label: 'a', resourceUuid: 'x', healthUrl: u }],
      }).success,
  ],
  ['autoflow baseUrl', (u) => autoflowConnectionConfig.safeParse({ baseUrl: u }).success],
  [
    'monitoring prometheusUrl',
    (u) => monitoringConnectionConfigSchema.safeParse({ prometheusUrl: u, ruler: 'none' }).success,
  ],
  [
    'monitoring rulerUrl',
    (u) =>
      monitoringConnectionConfigSchema.safeParse({
        prometheusUrl: PUBLIC,
        ruler: 'mimir',
        rulerUrl: u,
      }).success,
  ],
  [
    'support-api baseUrl',
    (u) => supportApiConnectionConfigSchema.safeParse({ baseUrl: u }).success,
  ],
];

describe('a connection address is refused where it is written unless it is public', () => {
  for (const [site, accepts] of sites) {
    it(`${site}: accepts a public host`, () => {
      expect(accepts(site.startsWith('autoflow') ? 'https://flow.example.com' : PUBLIC)).toBe(true);
    });
    for (const inside of INSIDE) {
      it(`${site}: refuses ${inside}`, () => {
        // autoflow takes https only, so its plain-http rows are refused by the scheme already
        expect(accepts(inside)).toBe(false);
      });
    }
  }

  it('sentry host: refuses a host name that is not public, accepts one that is', () => {
    expect(sentryConfigBase.safeParse({ host: 'logs.example.com' }).success).toBe(true);
    for (const host of ['127.0.0.1', 'localhost', 'redis', '10.1.2.3:9000', 'sentry.internal']) {
      expect(sentryConfigBase.safeParse({ host }).success, host).toBe(false);
    }
  });

  it('support-api hosts: refuses a granted host that is not public', () => {
    const base = { baseUrl: PUBLIC };
    expect(
      supportApiConnectionConfigSchema.safeParse({ ...base, hosts: ['api.example.com'] }).success,
    ).toBe(true);
    expect(
      supportApiConnectionConfigSchema.safeParse({ ...base, hosts: ['127.0.0.1:8080'] }).success,
    ).toBe(false);
    expect(
      supportApiConnectionConfigSchema.safeParse({ ...base, hosts: ['postgres'] }).success,
    ).toBe(false);
  });
});
