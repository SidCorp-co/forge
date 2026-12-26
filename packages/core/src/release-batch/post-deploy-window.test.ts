// ISS-1682 c3: a ship that breaks health or smoke in its first minutes is a break that files a hotfix,
// never an unread reading. Rehearsed 2026-12-25: production answering 503 eleven minutes after the
// ship, and production serving another build than the one shipped, were each written down as unread.
import { describe, expect, it } from 'vitest';
import { healthOf, smokeOf, weighPostDeploy } from './post-deploy-window.js';

const SHIPPED = 'ab12'.repeat(10);
const OTHER = 'cd34'.repeat(10);

describe('health, read from production’s probe', () => {
  it('reads a server error as a break, so the window files a hotfix', () => {
    const health = healthOf({
      ok: false,
      why: "its production's source probe answered no one commit: GET https://prod.example.test/version answered HTTP 503",
    });
    expect(health.state).toBe('broke');
    expect(
      weighPostDeploy({ health, smoke: { state: 'ok' }, errors: { state: 'ok' } }).broke,
    ).toEqual([expect.stringContaining('HTTP 503')]);
  });

  it('keeps a probe that did not answer, or none declared, unread: Forge may not reach it', () => {
    expect(
      healthOf({ ok: false, why: 'GET https://prod.example.test/version did not answer (timeout)' })
        .state,
    ).toBe('unread');
    expect(
      healthOf({ ok: false, why: 'its production declares no source probe, so nothing reads it' })
        .state,
    ).toBe('unread');
    expect(healthOf({ ok: false, why: 'GET https://x/version answered HTTP 404' }).state).toBe(
      'unread',
    );
    expect(healthOf({ ok: true }).state).toBe('ok');
  });
});

describe('smoke: production serves the shipped build or one holding it', () => {
  it('passes the shipped build, and a later one that descends from it', () => {
    expect(smokeOf(SHIPPED, SHIPPED, null).state).toBe('ok');
    expect(smokeOf(SHIPPED, OTHER, { ok: true, value: true }).state).toBe('ok');
  });

  it('breaks where production serves a build that does not hold the shipped one', () => {
    const smoke = smokeOf(SHIPPED, OTHER, { ok: true, value: false });
    expect(smoke).toEqual({
      state: 'broke',
      detail: expect.stringContaining('does not hold the shipped'),
    });
  });

  it('is unread where the source host cannot say whether it holds it', () => {
    expect(smokeOf(SHIPPED, OTHER, { ok: false, why: 'GitHub answered HTTP 502' }).state).toBe(
      'unread',
    );
    expect(smokeOf(SHIPPED, OTHER, null).state).toBe('unread');
  });
});
