/**
 * ISS-2301: core's runtime image is built on a Node whose AsyncLocalStorage installs no promise hook,
 * and the probe the image runs as it is built tells one that does by name. The probe is planted red
 * by enabling an async init hook, which installs the promise hook a Node 22 AsyncLocalStorage installs.
 */

import { createHook } from 'node:async_hooks';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { promiseHookFootprint, promiseHookRefusal } from './promise-hook-probe.js';

const here = dirname(fileURLToPath(import.meta.url));
const dockerfile = readFileSync(join(here, '..', '..', '..', 'Dockerfile'), 'utf8');

/** The Node major each stage of core's image is built FROM. */
const stageMajors = [...dockerfile.matchAll(/^FROM node:(\d+)[^\s]* AS (\w+)/gm)].map((m) => ({
  stage: m[2],
  major: Number(m[1]),
}));
const runtimeMajor = stageMajors.find((s) => s.stage === 'runtime')?.major;
const thisMajor = Number(process.versions.node.split('.')[0]);

describe('the runtime pays no promise hook', () => {
  it('builds every stage of the image on Node 24 or later, the runtime on the build stage’s Node', () => {
    expect(stageMajors.map((s) => s.stage)).toEqual(['base', 'runtime']);
    expect(runtimeMajor).toBeGreaterThanOrEqual(24);
    expect(new Set(stageMajors.map((s) => s.major)).size).toBe(1);
  });

  it.runIf(thisMajor === runtimeMajor)(
    'reads no promise hook on the image’s Node, Sentry’s context and a store running',
    async () => {
      expect(await promiseHookFootprint()).toEqual([]);
      expect(promiseHookRefusal([], process.version)).toBeNull();
    },
  );

  it('reads the hook, and refuses by name, once something installs it', async () => {
    // an enabled init hook takes the path a Node 22 AsyncLocalStorage takes: Node's promiseInitHook
    const hook = createHook({ init() {} }).enable();
    try {
      const footprint = await promiseHookFootprint();
      expect(footprint).toContain('async_id_symbol');
      expect(promiseHookRefusal(footprint, 'v0')).toMatch(
        /^RUNTIME_PROMISE_HOOK: .*promiseInitHook/,
      );
    } finally {
      hook.disable();
    }
  });
});
