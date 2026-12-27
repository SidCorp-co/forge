import {
  type ServerParityTarget,
  type ServerView,
  serverParityRequestSchema,
} from '@forge/contracts/servers';
import { describe, expect, it } from 'vitest';
import { parityOf } from './parity.js';

const machine = (
  name: string,
  kind: ServerView['kind'],
  services: string[],
  environment: ServerView['environment'] = 'prod',
): ServerView => ({
  id: name,
  projectId: 'p',
  projectSlug: 'forge',
  services: services.map((s) => ({
    id: s,
    name: s,
    projectId: s,
    projectSlug: s.endsWith('frontend') ? 'fe' : 'api',
    environment: null,
    actions: [],
  })),
  name,
  approvers: [],
  role: 'x',
  kind,
  mode: kind === 'k8s' ? 'direct_key' : null,
  environment,
  tier: environment === 'prod' ? 'production' : environment === 'stg' ? 'staging' : 'development',
  holder: null,
  standingFullRights: false,
  agentSeenAt: null,
  agentHeld: false,
  actions: [],
  createdAt: '',
  updatedAt: '',
});
const target = (over: Partial<ServerParityTarget> = {}): ServerParityTarget => ({
  name: 'hub-cnw',
  kind: 'k8s',
  commands: { shell: true, restart: false, env: false, deploy: 'yes' },
  ...over,
});

describe('parity with the tool Forge replaces', () => {
  it('carries a target by the service of its name and its -frontend one, with no gap', () => {
    const [row] = parityOf(
      [target()],
      [machine('rke2', 'k8s', ['hub-cnw', 'hub-cnw-frontend', 'hub-lsm'])],
    );
    expect(row?.covered.map((c) => c.service)).toEqual(['hub-cnw', 'hub-cnw-frontend']);
    expect(row?.gaps).toEqual([]);
  });

  it('names a target no declared service carries', () => {
    const [row] = parityOf(
      [target({ name: 'stg-hub-api' })],
      [machine('rke2', 'k8s', ['hub-cnw'])],
    );
    expect(row?.covered).toEqual([]);
    expect(row?.gaps[0]).toContain('no declared service carries target stg-hub-api');
  });

  it('names a kind mismatch and a verb the machine kind lacks', () => {
    const [row] = parityOf(
      [target({ commands: { restart: true } })],
      [machine('h', 'host', ['hub-cnw'])],
    );
    expect(row?.gaps.join(' ')).toContain('a host machine, but target hub-cnw is a k8s one');
  });

  it('reads a docker machine as covering env and a versioned deploy', () => {
    const [row] = parityOf(
      [
        target({
          name: 'epodsystem',
          kind: 'docker',
          commands: { shell: true, restart: true, env: true, deploy: 'versioned' },
        }),
      ],
      [machine('epod', 'docker', ['epodsystem'])],
    );
    expect(row?.covered.map((c) => c.service)).toEqual(['epodsystem']);
    expect(row?.gaps).toEqual([]);
  });

  it('does not take a service whose name only starts with the target', () => {
    const [row] = parityOf([target()], [machine('rke2', 'k8s', ['hub-cnw-api', 'hub-cnw2'])]);
    expect(row?.covered).toEqual([]);
  });
});

describe('a script deploy and named reads are carried only where Forge runs them (ISS-1960)', () => {
  const epod = (commands: ServerParityTarget['commands']) =>
    target({ name: 'epodsystem', kind: 'docker', commands });

  it('carries a script deploy and named reads on a docker machine, with no gap', () => {
    for (const deploy of ['script', 'script_versioned'] as const) {
      const [row] = parityOf(
        [epod({ deploy, named: ['migrate-status', 'app-env'] })],
        [machine('epod', 'docker', ['epodsystem'])],
      );
      expect(row?.gaps).toEqual([]);
    }
  });

  it('names a script deploy and named reads on a machine that runs neither', () => {
    const [row] = parityOf(
      [epod({ deploy: 'script', named: ['migrate-status'] })],
      [machine('c', 'coolify', ['epodsystem'])],
    );
    expect(row?.gaps.join(' ')).toContain('deploys through a host script, which a coolify machine');
    expect(row?.gaps.join(' ')).toContain('named reads (migrate-status), which a coolify machine');
  });

  it('takes the new fields at the door and refuses a stray one', () => {
    const ok = serverParityRequestSchema.safeParse({
      targets: [
        { name: 'epodsystem', kind: 'docker', commands: { deploy: 'script', named: ['x'] } },
      ],
    });
    expect(ok.success).toBe(true);
    const bad = serverParityRequestSchema.safeParse({
      targets: [{ name: 'epodsystem', kind: 'docker', commands: { deploy: 'sh', named: ['X Y'] } }],
    });
    expect(bad.success).toBe(false);
  });
});
