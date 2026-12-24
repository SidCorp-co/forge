// @direct-test-of packages/core/src/servers/order-values.ts
// ISS-2075: a set_env value may be a list of IPv4 addresses or networks, and a malformed list is refused by name.
import { describe, expect, it } from 'vitest';
import { envValueType, orderParamsFault } from './order-shapes.js';

const env = (value: string, key: string) =>
  orderParamsFault('k8s', 'set_env', { target: 'deployment/api', env: { [key]: value } });

describe('a set_env value is an IPv4 / CIDR list (ISS-2075)', () => {
  it('takes an IPv4 / CIDR list, and refuses a malformed one naming the field and the legal shape (ISS-2075)', () => {
    for (const value of [
      '185.100.87.0/24,47.77.203.255',
      '10.0.0.0/8',
      '0.0.0.0/0,255.255.255.255/32',
      Array.from({ length: 40 }, (_, i) => `10.0.0.${i}`).join(','),
    ]) {
      expect(env(value, 'IP_DENYLIST'), value).toBeNull();
      expect(envValueType(value), value).not.toBeNull();
    }
    for (const value of [
      '185.100.87.0/33',
      'a,b',
      '256.1.1.1',
      '1.2.3.4/',
      '1.2.3.4/-1',
      '1.2.3.4,',
      ',1.2.3.4',
      '1.2.3.4,,5.6.7.8',
      '1.2.3.4, 5.6.7.8',
      'example.com,1.2.3.4',
      'admin:Secret123@1.2.3.4',
      '1.2.3.4/24/8',
      Array.from({ length: 60 }, (_, i) => `10.0.0.${i}`).join(','),
    ]) {
      const refusal = env(value, 'IP_DENYLIST');
      expect(refusal?.code, value).toBe('SERVER_COMMAND_PARAM_SHAPE');
      expect(refusal?.path).toBe('/params/env/IP_DENYLIST');
      expect(refusal?.detail, value).toContain('IP_DENYLIST');
      expect(refusal?.detail, value).toContain('prefix from 0 to 32');
      expect(JSON.stringify(refusal), value).not.toContain(value);
    }
  });
});
