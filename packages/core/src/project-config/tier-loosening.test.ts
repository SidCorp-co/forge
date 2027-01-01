// @direct-test-of packages/core/src/project-config/tier-loosening.ts
import type { PolicyTiers } from '@forge/contracts/tiers';
import { describe, expect, it } from 'vitest';
import type { EnvironmentDeclaration } from './schema.js';
import { documentLoosenings, policyLoosenings, policyReadOf } from './tier-loosening.js';

const read = (policy: PolicyTiers, locked = false) => ({ policy, locked });
const holdings = { environments: { dev: 'dev', live: 'production' }, servers: [] };
const paths = (was: PolicyTiers, now: PolicyTiers, over: typeof holdings | null = holdings) =>
  policyLoosenings(read(was), read(now), over).map((l) => l.path);

describe('what a tier policy opens to an agent', () => {
  it('opens nothing when it tightens, restates, or lowers a tier the agent already acts in', () => {
    expect(paths({}, { declared: { 'environment:dev': 'staging' } })).toEqual([]);
    expect(paths({}, { declared: { 'environment:dev': 'sandbox' } })).toEqual([]);
    expect(paths({}, { allows: { production: { read: 'refuse' } } })).toEqual([]);
  });

  it('opens a production resource lowered even where every act there is refused before and after', () => {
    const closed = { read: 'refuse', write: 'refuse', configure: 'refuse' } as const;
    const allows = { sandbox: closed, development: closed, staging: closed, production: closed };
    expect(paths({ allows }, { allows, declared: { 'environment:live': 'sandbox' } })).toEqual([
      '/body/declared/environment:live',
    ]);
  });

  it('opens a secret whose stricter declaration is dropped only as far as it then reads', () => {
    // the starting policy allows every act on every tier (ISS-2418), so a tier dropped opens nothing
    expect(paths({ declared: { 'environment:dev': 'staging' } }, {})).toEqual([]);
    const held = { allows: { staging: { configure: 'approval' as const } } };
    expect(paths({ ...held, declared: { 'environment:dev': 'staging' } }, held)).toEqual([
      '/body/declared/environment:dev',
    ]);
    expect(paths({ declared: { 'secret:key': 'sandbox' } }, {})).toEqual([]);
  });

  it('holds an org text at its worst reading, and its lock', () => {
    const org = { declared: { 'environment:live': 'production' as const } };
    expect(paths(org, {}, null)).toEqual(['/body/declared/environment:live']);
    expect(policyLoosenings(read({}, true), read({}), null).map((l) => l.path)).toEqual([
      '/locked',
    ]);
  });

  it('reads a text that no longer parses as refusing every act', () => {
    const broken = policyReadOf({ body: 'staging may write', locked: false });
    expect(policyLoosenings(broken, read({}), holdings).length).toBeGreaterThan(0);
  });
});

describe('what a project document opens to an agent', () => {
  const binding = '0b7b2f0e-6f0c-4a35-9d0b-3a1f6a2f9d11';
  const on = (tier: EnvironmentDeclaration['tier'], id = binding): EnvironmentDeclaration => ({
    tier,
    deployment: { binding: id, trigger: 'on-request' },
  });
  const external = { mode: 'external' } as const;

  it('keeps a target production already shared with a lower environment where it was', () => {
    const was = { live: on('production'), dev: on('dev') };
    expect(documentLoosenings(was, was, {})).toEqual([]);
  });

  it("names production's target moved to a lower environment, through a further site too", () => {
    const was = { live: on('production') };
    const site = { name: 'shop', deployment: { binding, trigger: 'on-request' as const } };
    const now = {
      live: on('production'),
      dev: { tier: 'dev' as const, deployment: external, sites: [site] },
    };
    expect(documentLoosenings(was, now, {}).map((l) => l.path)).toEqual([
      '/environments/dev/deployment',
    ]);
  });

  it('follows the tier the policy declares, not the document field alone', () => {
    const was = { live: on('production') };
    const now = { live: on('dev') };
    expect(documentLoosenings(was, now, { declared: { 'environment:live': 'staging' } })).toEqual(
      [],
    );
    expect(documentLoosenings(was, now, {})).toHaveLength(1);
  });
});
