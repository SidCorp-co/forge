#!/usr/bin/env node

// The test-result cache's operator door (REQ-140 BC-7); scripts/README.md says what each command is for.

import { VITEST_COLLECTIONS } from './lib/direct-tests.mjs';
import { dieAs, ROOT } from './lib/gate.mjs';
import {
  cacheabilityOf,
  generateWriterKey,
  inputsOf,
  newContext,
  readCacheManifest,
  recordRedNightly,
} from './lib/test-cache.mjs';

const die = dieAs('test-cache');
const [command, ...rest] = process.argv.slice(2);

try {
  if (command === 'keygen') {
    const { publicKey, privateKey } = generateWriterKey();
    console.log(
      `public key, for .forge/test-cache.json trustedWriters: { "id": "<name>", "publicKey": "${publicKey}" }`,
    );
    console.log(
      `private key, the CI secret FORGE_TEST_CACHE_SIGNING_KEY (never committed): ${privateKey}`,
    );
  } else if (command === 'explain') {
    const file = rest[0];
    if (!file) die('explain takes a test file');
    const collection = VITEST_COLLECTIONS.find((c) => c.test.test(file));
    if (!collection) die(`${file} is in no test collection`);
    const gate = cacheabilityOf(collection);
    console.log(
      `${file} (${collection.name}): ${gate.cacheable ? 'cacheable' : `not cacheable, ${gate.why}`}`,
    );
    if (gate.cacheable) {
      const manifest = readCacheManifest(ROOT);
      const inputs = inputsOf(ROOT, { collection, file }, newContext(ROOT, manifest));
      if (inputs.refusal) console.log(inputs.refusal);
      else {
        for (const [kind, digest] of Object.entries(inputs.parts))
          console.log(`  ${kind.padEnd(10)} ${digest.slice(0, 16)}`);
        console.log(`  key        ${inputs.key}`);
      }
    }
  } else if (command === 'record-nightly') {
    const [commit, ...failed] = rest;
    if (!/^[0-9a-f]{40}$/.test(commit ?? ''))
      die(
        'record-nightly takes the whole commit sha the nightly ran on, then each test file it named red',
      );
    recordRedNightly(ROOT, process.env, { commit, failed });
    console.log(
      `test-cache: the nightly at ${commit.slice(0, 12)} names ${failed.length} test file(s) red`,
    );
  } else {
    die(
      'usage: test-cache.mjs keygen | explain <test file> | record-nightly <commit> <failed test file>...',
    );
  }
} catch (err) {
  console.error(`test-cache: ${err.message}`);
  process.exit(1);
}
