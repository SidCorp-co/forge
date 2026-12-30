// @direct-test-of packages/core/src/servers/access-rules.ts
// @direct-test-of packages/core/src/servers/order-shapes.ts
// @direct-test-of packages/core/src/servers/cards.ts
// ISS-2377: a root_session states one reason limit everywhere, takes a role name and a date, and tells
// its grantee, before and after approval, how it is used on that kind of machine.

import { SERVER_ACCESS_LIMITS, SERVER_ACCESS_REQUEST_SHAPE } from '@forge/contracts/servers';
import { describe, expect, it } from 'vitest';
import { agentRootRefusal, ROOT_REASON_RULE, rootSessionUse, scopeFault } from './access-rules.js';
import { SERVERS_REST_CARDS } from './cards.js';
import { NOTE_MAX } from './order-shapes.js';

const reason = (text: string) => scopeFault('root_session', { reason: text });
const limitsNamed = (text: string) =>
  [...text.matchAll(/up to (\d+) characters/g)].map((m) => m[1]);

describe('a root_session reason has one limit, stated alike in shape, refusal and card', () => {
  it('takes a role name and a short date as words of the reason', () => {
    for (const text of [
      'check the crm_app role grants changed on 28/12',
      'role crm_app lost its grants on 28/12/2026, see ISS-521',
    ]) {
      expect(reason(text), text).toEqual({ scope: { reason: text } });
    }
  });

  it('refuses one character over the limit and a value, naming the same number everywhere', () => {
    const limit = String(SERVER_ACCESS_LIMITS.reason);
    expect(SERVER_ACCESS_LIMITS.reason).toBe(NOTE_MAX);
    const over = reason(`free ${'disk '.repeat(60)}`.slice(0, SERVER_ACCESS_LIMITS.reason + 1));
    const token = reason('password is Zq7fakePw41');
    for (const out of [over, token]) {
      const refusal = 'refusal' in out ? out.refusal : null;
      expect(refusal?.code).toBe('SERVER_ACCESS_SCOPE_DENIED');
      expect(refusal?.path).toBe('/scope/reason');
      expect(new Set(limitsNamed(refusal?.detail ?? ''))).toEqual(new Set([limit]));
    }
    expect(JSON.stringify(token)).not.toContain('Zq7fakePw41');
    const card = SERVERS_REST_CARDS['POST /api/projects/:id/servers/access-grants'];
    for (const text of [ROOT_REASON_RULE, SERVER_ACCESS_REQUEST_SHAPE, card.practice.join(' ')]) {
      expect(text).toContain(`up to ${limit} characters`);
      expect(text).not.toMatch(/\b300\b/);
    }
  });
});

describe('a root_session tells its grantee how it is used, by machine kind', () => {
  it('names the session and line doors with what a line does on docker, coolify and k8s', () => {
    for (const kind of ['docker', 'coolify', 'k8s'] as const) {
      const use = rootSessionUse(kind);
      expect(use, kind).toContain('POST /api/projects/<id>/servers/sessions { grantId }');
      expect(use, kind).toContain('POST /api/projects/<id>/servers/session-lines');
      expect(use, kind).toContain('a read-only line runs at once');
      expect(use, kind).toMatch(/never claimed/);
    }
    expect(rootSessionUse('docker')).toContain('waiting for its own approval');
    expect(rootSessionUse('k8s')).toContain('a kubectl line that writes is refused');
    expect(rootSessionUse('host')).toContain('core runs no session line');
  });

  it("refuses an agent's root_session on a host machine by name, naming the commands door", () => {
    const refusal = agentRootRefusal('bastion', 'host', 'prod');
    expect(refusal?.code).toBe('SERVER_ACCESS_KIND_UNSUPPORTED');
    expect(refusal?.detail).toContain('POST /api/projects/<id>/servers/commands');
    expect(refusal?.detail).toContain('restart');
    for (const kind of ['docker', 'coolify', 'k8s'] as const) {
      expect(agentRootRefusal('m', kind, 'prod'), kind).toBeNull();
    }
  });
});
