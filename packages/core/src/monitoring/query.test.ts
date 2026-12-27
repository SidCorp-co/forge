import { describe, expect, it } from 'vitest';
import { answerFault, QUERY_LIMITS, readAsk } from './query.js';

const slug = 'forge';
const scoped = 'node_load1{forge_project="forge"}';
const faultOf = (raw: Record<string, string>) => {
  const r = readAsk(raw, slug);
  return r.ok ? null : r.fault.code;
};
const vector = (...metrics: Record<string, string>[]) =>
  JSON.stringify({
    status: 'success',
    data: { resultType: 'vector', result: metrics.map((metric) => ({ metric, value: [1, '1'] })) },
  });

describe('metrics read request', () => {
  it('takes a scoped instant query and a bounded range', () => {
    expect(readAsk({ query: scoped }, slug)).toMatchObject({ ok: true });
    expect(readAsk({ query: scoped, start: '1000', end: '4600', step: '60' }, slug)).toMatchObject({
      ok: true,
    });
  });
  it('refuses a query not naming the project, another project, and stray params', () => {
    expect(faultOf({ query: 'node_load1' })).toBe('MONITORING_QUERY_NOT_SCOPED');
    expect(faultOf({ query: 'node_load1{forge_project="sid-desk"}' })).toBe(
      'MONITORING_QUERY_NOT_SCOPED',
    );
    expect(faultOf({})).toBe('MONITORING_QUERY_PARAM');
    expect(faultOf({ query: scoped, match: 'x' })).toBe('MONITORING_QUERY_PARAM');
    expect(faultOf({ query: scoped, start: '1' })).toBe('MONITORING_QUERY_PARAM');
  });
  it('bounds the window, the step and the point count', () => {
    const wide = QUERY_LIMITS.windowSeconds + 1;
    expect(faultOf({ query: scoped, start: '0', end: String(wide), step: '60' })).toBe(
      'MONITORING_QUERY_WINDOW',
    );
    expect(faultOf({ query: scoped, start: '0', end: '600', step: '1' })).toBe(
      'MONITORING_QUERY_WINDOW',
    );
    expect(faultOf({ query: scoped, start: '600', end: '0', step: '60' })).toBe(
      'MONITORING_QUERY_WINDOW',
    );
    expect(
      faultOf({ query: scoped, start: '0', end: String(QUERY_LIMITS.windowSeconds), step: '15' }),
    ).toBe('MONITORING_QUERY_WINDOW');
  });
});

describe('metrics read answer', () => {
  it('serves the project own series', () => {
    expect(answerFault(vector({ forge_project: 'forge' }), slug)).toBeNull();
  });
  it('refuses another project series, an unlabelled one, a union smuggling one in, and a scalar', () => {
    expect(answerFault(vector({ forge_project: 'sid-desk' }), slug)?.code).toBe(
      'MONITORING_QUERY_FOREIGN_SERIES',
    );
    expect(answerFault(vector({ forge_project: 'forge' }, {}), slug)?.code).toBe(
      'MONITORING_QUERY_FOREIGN_SERIES',
    );
    expect(
      answerFault(JSON.stringify({ data: { resultType: 'scalar', result: [1, '1'] } }), slug)?.code,
    ).toBe('MONITORING_QUERY_NOT_SCOPED');
  });
  it('refuses an answer over the series or byte cap', () => {
    const many = Array.from({ length: QUERY_LIMITS.maxSeries + 1 }, () => ({
      forge_project: 'forge',
    }));
    expect(answerFault(vector(...many), slug)?.code).toBe('MONITORING_QUERY_TOO_LARGE');
    expect(answerFault('x'.repeat(QUERY_LIMITS.maxBytes + 1), slug)?.code).toBe(
      'MONITORING_QUERY_TOO_LARGE',
    );
  });
});

describe('a query keeps the project matcher on every selector (ISS-2239)', () => {
  const mine = 'forge_project="forge"';
  const detailOf = (query: string) => {
    const r = readAsk({ query }, slug);
    return r.ok ? null : r.fault.detail;
  };

  it('refuses the functions that rewrite or borrow labels, naming each, however well scoped', () => {
    for (const [fn, query] of [
      ['label_replace', `label_replace(up{${mine}}, "forge_project", "forge", "job", ".*")`],
      ['label_join', `label_join(up{${mine}}, "forge_project", "", "job")`],
      ['info', `info(up{${mine}}, {k8s_cluster_name=~".+"})`],
    ] as const) {
      expect(faultOf({ query }), fn).toBe('MONITORING_QUERY_NOT_SCOPED');
      expect(detailOf(query), fn).toContain(fn);
    }
  });

  it('refuses a selector without the matcher beside one that has it, in every form', () => {
    for (const query of [
      `up{${mine}} or up{forge_project="sid-desk"}`,
      `up{${mine}} or up`,
      `max_over_time(rate(up{job="x"}[5m])[1h:1m]) + up{${mine}}`,
      `up{${mine}} - up offset 1h`,
      `{__name__=~"node_.*"} or up{${mine}}`,
      `up{forge_project=~"forge"}`,
      `up{forge_project!="forge"}`,
      `up # {${mine}}`,
      `label_count{note='${mine}'}`,
      `up{${mine} or job="x"}`,
      `up{${mine}} or`,
      'vector(1)',
    ]) {
      expect(faultOf({ query }), query).toBe('MONITORING_QUERY_NOT_SCOPED');
    }
  });

  it('answers a plain scoped query in the same forms', () => {
    for (const query of [
      `up{${mine}}`,
      `{__name__=~"node_.*", forge_project='forge'}`,
      `sum by (job) (rate(up{${mine}}[5m] offset 1h)) or up{job="a",forge_project=\`forge\`} @ 5`,
      `max_over_time(rate(up{${mine}}[5m])[1h:1m])`,
    ]) {
      expect(detailOf(query), query).toBeNull();
    }
  });
});
