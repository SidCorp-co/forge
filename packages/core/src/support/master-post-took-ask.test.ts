// @direct-test-of packages/contracts/src/support-channel.ts
import { supportMasterPostRequestSchema } from '@forge/contracts/support-channel';
import { describe, expect, it } from 'vitest';
import { FORGE_MASTER_GUIDE as masterGuide } from '../guides/master-guide.js';

describe('master-posts tookAsk (ISS-1871)', () => {
  it('accepts tookAsk: true and refuses any other value', () => {
    expect(supportMasterPostRequestSchema.safeParse({ text: 'I will', tookAsk: true }).success).toBe(true);
    expect(supportMasterPostRequestSchema.safeParse({ text: 'I will', tookAsk: false }).success).toBe(false);
  });
  it('the master guide names master-posts as the door', () => {
    expect(JSON.stringify(masterGuide)).toContain('tookAsk');
    expect(JSON.stringify(masterGuide)).toContain('support/master-posts');
  });
});
