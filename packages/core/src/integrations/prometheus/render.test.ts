// ISS-1462: a probe's latency is a rule kind, `probe_slower_than`, and each wrong shape of it is
// refused by name.
import {
  type MonitoringConfig,
  monitoringConfigFaults,
  monitoringConfigSchema,
  monitoringRefusalCode,
} from '@forge/contracts/monitoring';
import { describe, expect, it } from 'vitest';
import { renderRuleGroup } from './render.js';

const site = { name: 'site', url: 'https://www.example.test/' };
const slow = {
  name: 'site-slow',
  kind: 'probe_slower_than',
  target: 'site',
  threshold: 10,
  for: '2m',
  severity: 'high',
};

function parse(config: object): MonitoringConfig {
  const parsed = monitoringConfigSchema.safeParse(config);
  expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
  return parsed.data as MonitoringConfig;
}

describe('probe_slower_than', () => {
  it('renders PromQL over probe_duration_seconds scoped to the project and its probe', () => {
    const config = parse({ probe: [site], rules: [slow] });
    expect(monitoringConfigFaults(config)).toEqual([]);
    const group = renderRuleGroup('acme', config);
    expect(group?.rules[0]?.expr).toBe(
      'probe_duration_seconds{forge_project="acme",forge_target="site"} > 10',
    );
  });

  it.each([
    ['no threshold', { ...slow, threshold: undefined }, 'SCHEMA_VIOLATION', '/rules/0/threshold'],
    ['a zero threshold', { ...slow, threshold: 0 }, 'SCHEMA_VIOLATION', '/rules/0/threshold'],
    ['a negative threshold', { ...slow, threshold: -3 }, 'SCHEMA_VIOLATION', '/rules/0/threshold'],
    [
      'a scrape target',
      { ...slow, target: 'api' },
      'MONITORING_RULE_TARGET_UNKNOWN',
      '/rules/0/target',
    ],
    [
      'the agent target',
      { ...slow, target: 'agent' },
      'MONITORING_RULE_TARGET_UNKNOWN',
      '/rules/0/target',
    ],
  ])('refuses %s by name', (_what, rule, code, path) => {
    const config = parse({
      scrape: [{ name: 'api', url: 'https://api.example.test/metrics' }],
      agent: { enabled: true },
      probe: [site],
      rules: [rule],
    });
    const faults = monitoringConfigFaults(config);
    expect(faults).toHaveLength(1);
    expect(faults[0]).toMatchObject({ code, path });
    expect(faults[0]?.detail).toContain('probe_slower_than');
  });

  it('a non-positive threshold says what is valid', () => {
    const config = parse({ probe: [site], rules: [{ ...slow, threshold: 0 }] });
    expect(monitoringConfigFaults(config)[0]?.detail).toContain('greater than 0');
  });

  it('series_above still refuses a probe target', () => {
    const config = parse({
      probe: [site],
      rules: [
        {
          name: 'q',
          kind: 'series_above',
          target: 'site',
          metric: 'probe_duration_seconds',
          threshold: 10,
          for: '2m',
          severity: 'low',
        },
      ],
    });
    expect(monitoringConfigFaults(config)).toMatchObject([
      { code: 'MONITORING_RULE_TARGET_UNKNOWN', path: '/rules/0/target' },
    ]);
  });
});

describe('host memory and CPU pressure (FB-1535)', () => {
  const rule = (kind: string, threshold: number) => ({
    name: kind.replaceAll('_', '-'),
    kind,
    target: 'agent',
    threshold,
    for: '5m',
    severity: 'high',
  });

  it.each([
    [
      'memory_available_below',
      'node_memory_MemAvailable_bytes{forge_project="acme"} / node_memory_MemTotal_bytes{forge_project="acme"} < 0.1',
    ],
    [
      'cpu_pressure_above',
      'rate(node_pressure_cpu_waiting_seconds_total{forge_project="acme"}[5m]) > 0.1',
    ],
  ])('%s renders PromQL scoped to the project', (kind, expr) => {
    const config = parse({ agent: { enabled: true }, rules: [rule(kind, 0.1)] });
    expect(monitoringConfigFaults(config)).toEqual([]);
    expect(renderRuleGroup('acme', config)?.rules[0]?.expr).toBe(expr);
  });

  it.each(['memory_available_below', 'cpu_pressure_above'])(
    '%s refuses a threshold outside 0..1',
    (kind) => {
      const faults = monitoringConfigFaults(
        parse({ agent: { enabled: true }, rules: [rule(kind, 1.5)] }),
      );
      expect(faults[0]).toMatchObject({ code: 'SCHEMA_VIOLATION', path: '/rules/0/threshold' });
    },
  );

  it('an unknown kind is still refused MONITORING_RULE_KIND_UNKNOWN', () => {
    const parsed = monitoringConfigSchema.safeParse({ rules: [rule('memory_used_above', 0.9)] });
    expect(parsed.success).toBe(false);
    const issue = parsed.error?.issues[0];
    expect(issue && monitoringRefusalCode({ ...issue, path: ['target', ...issue.path] })).toBe(
      'MONITORING_RULE_KIND_UNKNOWN',
    );
  });
});

describe('a falling gauge (ISS-2095 c15)', () => {
  const series = (kind: string, metric: string, threshold: number) => ({
    name: `${kind.replaceAll('_', '-')}-${metric.replaceAll('_', '-')}`,
    kind,
    target: 'agent',
    metric,
    threshold,
    for: '2m',
    severity: 'high',
  });

  it('fires when a container-up series falls to 0, and series_above renders exactly as before', () => {
    const config = parse({
      agent: { enabled: true },
      rules: [
        series('series_below', 'container_up', 1),
        series('series_above', 'queue_depth', 100),
      ],
    });
    expect(monitoringConfigFaults(config)).toEqual([]);
    expect(renderRuleGroup('epod', config)?.rules.map((r) => r.expr)).toEqual([
      'container_up{forge_project="epod"} < 1',
      'queue_depth{forge_project="epod"} > 100',
    ]);
  });

  it('refuses series_below with no metric, naming the field', () => {
    const config = parse({
      agent: { enabled: true },
      rules: [{ ...series('series_below', 'container_up', 1), metric: undefined }],
    });
    expect(monitoringConfigFaults(config)).toMatchObject([{ path: '/rules/0/metric' }]);
  });
});
