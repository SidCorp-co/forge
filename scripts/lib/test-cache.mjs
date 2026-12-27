import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
} from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import {
  aliasReader,
  declarationsOf,
  globPatternsOf,
  globReaches,
  knownFiles,
  resolveSpecifier,
  specifiersOf,
} from './direct-tests.mjs';
import { globToRegExp } from './gate.mjs';
import { testReader } from './test-reads.mjs';
import { declaresWholeTree } from './whole-tree-gates.mjs';

export const INPUT_KINDS = [
  'code',
  'tests',
  'helpers',
  'fixtures',
  'lockfile',
  'generation',
  'config',
  'command',
  'toolchain',
  'env',
  'selection',
];

const CODE = /\.(?:[cm]?[jt]sx?)$/;
const HELPER =
  /(?:^|\/)(?:tests?\/helpers|__helpers__|test-utils?)\/|\.(?:fixture|helper)s?\.[cm]?[jt]sx?$/;
const sha = (s) => createHash('sha256').update(s).digest('hex');
const canonical = (v) =>
  Array.isArray(v)
    ? `[${v.map(canonical).join(',')}]`
    : v && typeof v === 'object'
      ? `{${Object.keys(v)
          .sort()
          .map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`)
          .join(',')}}`
      : JSON.stringify(v);

export function readCacheManifest(root) {
  const path = join(root, '.forge/test-cache.json');
  let m;
  try {
    m = JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    throw new Error(`.forge/test-cache.json cannot be read: ${err.message}`);
  }
  for (const key of ['dir', 'lockfile'])
    if (typeof m[key] !== 'string' || m[key] === '')
      throw new Error(`.forge/test-cache.json ${key} is not a path`);
  for (const key of [
    'env',
    'commonInputs',
    'collectionInputs',
    'generationInputs',
    'fixtureExts',
    'trustedWriters',
  ])
    if (!Array.isArray(m[key])) throw new Error(`.forge/test-cache.json ${key} is not a list`);
  if (m.localWriter !== undefined && typeof m.localWriter !== 'boolean')
    throw new Error('.forge/test-cache.json localWriter is not true or false');
  for (const w of m.trustedWriters)
    if (!w?.id || !w?.publicKey)
      throw new Error(
        '.forge/test-cache.json trustedWriters names a writer with no id or publicKey',
      );
  return m;
}

export function cacheabilityOf(collection, { wholeSuite = false } = {}) {
  if (wholeSuite) return { cacheable: false, why: 'a whole-suite run bypasses the cache' };
  if (collection.integration)
    return { cacheable: false, why: 'an integration task is never reused' };
  return { cacheable: true, why: null };
}

export function inputsOf(root, task, ctx) {
  const { manifest, known, aliasesOf, memo } = ctx;
  const bytes = (path) => {
    if (!memo.files.has(path)) {
      let h = 'absent';
      try {
        h = sha(readFileSync(join(root, path)));
      } catch {}
      memo.files.set(path, h);
    }
    return memo.files.get(path);
  };
  const digestOf = (paths) =>
    sha(
      [...new Set(paths)]
        .sort()
        .map((p) => `${p}\0${bytes(p)}`)
        .join('\n'),
    );
  const globbed = (patterns, under = '') => {
    const hit = [];
    for (const pattern of patterns) {
      const re = globToRegExp(under ? `${under}/${pattern}` : pattern);
      for (const p of known) if (re.test(p)) hit.push(p);
    }
    return hit;
  };

  const text = readFileSync(join(root, task.file), 'utf8');
  if (declaresWholeTree(text))
    return {
      refusal: `${task.file} declares @gate-input whole-tree, so its input is the whole tree and no key holds it`,
    };

  const closure = new Set([task.file]);
  const fixtures = new Set();
  const queue = [task.file];
  const under = (dir) => [...known].filter((p) => p.startsWith(dir));
  const read = (p) =>
    known.has(p) && bytes(p) !== 'absent' ? readFileSync(join(root, p), 'utf8') : null;
  const readsBy = testReader({ known, aliasesOf, read });
  while (queue.length) {
    const path = queue.pop();
    const body =
      path === task.file ? text : CODE.test(path) ? readFileSync(join(root, path), 'utf8') : '';
    for (const spec of specifiersOf(body)) {
      const hit = resolveSpecifier(path, spec, { known, aliasesOf });
      if (hit && !closure.has(hit)) {
        closure.add(hit);
        if (CODE.test(hit)) queue.push(hit);
      }
    }
    for (const hit of globReaches(path, globPatternsOf(body), { known, aliasesOf })) {
      if (!closure.has(hit)) {
        closure.add(hit);
        if (CODE.test(hit)) queue.push(hit);
      }
    }
    if (path === task.file || HELPER.test(path)) {
      for (const p of readsBy(path, body)) {
        if (!CODE.test(p)) fixtures.add(p);
        else if (!closure.has(p)) {
          closure.add(p);
          queue.push(p);
        }
      }
    }
    for (const declared of declarationsOf(body)) {
      for (const p of declared.endsWith('/')
        ? under(declared)
        : known.has(declared)
          ? [declared]
          : []) {
        if (CODE.test(p) && !closure.has(p)) {
          closure.add(p);
          queue.push(p);
        } else if (!CODE.test(p)) fixtures.add(p);
      }
    }
  }
  const beside = posix.dirname(task.file);
  for (const p of under(`${beside}/`))
    if (manifest.fixtureExts.some((e) => p.endsWith(e))) fixtures.add(p);
  for (const p of closure) if (!CODE.test(p)) fixtures.add(p);

  const builds = (task.collection.builds ?? []).flatMap((name) =>
    under(`packages/${name.replace('@forge/', '')}/`),
  );
  const code = [];
  const helpers = [];
  for (const p of closure) {
    if (p === task.file || !CODE.test(p)) continue;
    (HELPER.test(p) ? helpers : code).push(p);
  }
  const cwd = task.collection.cwd;
  const parts = {
    code: digestOf([...code, ...builds]),
    tests: digestOf([task.file]),
    helpers: digestOf(helpers),
    fixtures: digestOf([...fixtures]),
    lockfile: digestOf([manifest.lockfile]),
    generation: digestOf(globbed(manifest.generationInputs)),
    config: digestOf([
      ...globbed(manifest.commonInputs),
      ...globbed(manifest.collectionInputs, cwd),
    ]),
    command: sha(
      canonical(['vitest', 'run', '--config', task.collection.config, task.collection.cwd]),
    ),
    toolchain: sha(canonical(ctx.toolchain)),
    env: sha(canonical(Object.fromEntries(manifest.env.map((n) => [n, ctx.env[n] ?? null])))),
    selection: sha(canonical({ collection: task.collection.name, file: task.file })),
  };
  return { parts, key: sha(canonical({ v: 1, parts })) };
}

export function newContext(root, manifest, { env = process.env, toolchain } = {}) {
  const known = knownFiles(root);
  let packageManager = null;
  try {
    packageManager =
      JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).packageManager ?? null;
  } catch {}
  return {
    manifest,
    known,
    aliasesOf: aliasReader(root),
    memo: { files: new Map() },
    env,
    toolchain: toolchain ?? {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      packageManager,
    },
  };
}

export function generateWriterKey() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    privateKey: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
  };
}

const publicOf = (b64) =>
  createPublicKey({ key: Buffer.from(b64, 'base64'), format: 'der', type: 'spki' });
const privateOf = (b64) =>
  createPrivateKey({ key: Buffer.from(b64, 'base64'), format: 'der', type: 'pkcs8' });
const statement = (e) =>
  canonical({
    v: e.v,
    kind: e.kind,
    key: e.key ?? null,
    scope: e.scope ?? null,
    file: e.file ?? null,
    commit: e.commit,
    at: e.at,
    failed: e.failed ?? null,
    keyId: e.keyId,
  });
const signed = (body, privateKey) => ({
  ...body,
  signature: sign(null, Buffer.from(statement(body)), privateOf(privateKey)).toString('base64'),
});

function verified(entry, manifest) {
  const writer = manifest.trustedWriters.find((w) => w.id === entry?.keyId);
  if (!writer) return false;
  try {
    return verify(
      null,
      Buffer.from(statement(entry)),
      publicOf(writer.publicKey),
      Buffer.from(entry.signature, 'base64'),
    );
  } catch {
    return false;
  }
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

export const LOCAL_WRITER_ID = 'local';

// A developer's own machine is its own trust boundary (owner, 2026-12-22: the test cache, where it
// pays, is a local-run rule). The key pair lives beside the entries, never in the repository, so a
// pass is reusable only on the machine whose key signed it.
function localWriterOf(dir) {
  const path = join(dir, 'local-writer.json');
  const held = readJson(path);
  if (held?.publicKey && held?.privateKey) return held;
  const { publicKey, privateKey } = generateWriterKey();
  mkdirSync(dir, { recursive: true });
  writeFileSync(path, `${JSON.stringify({ publicKey, privateKey })}\n`, { mode: 0o600 });
  return { publicKey, privateKey };
}

export function openTestCache(
  root,
  env = process.env,
  { wholeSuite = false, head = null, now = () => Date.now() } = {},
) {
  const declared = readCacheManifest(root);
  const local = declared.localWriter === true && env.CI !== 'true';
  const manifest = declared;
  const dir = join(root, manifest.dir);
  const cache = {
    enabled: false,
    why: null,
    writes: false,
    inherited: [],
    refused: [],
    recorded: [],
    dir,
  };
  if (wholeSuite) return { ...cache, why: 'a whole-suite run bypasses the cache' };
  if (manifest.trustedWriters.length === 0 && !local)
    return {
      ...cache,
      why: 'no trusted writer is declared in .forge/test-cache.json, so no pass can be reused',
    };
  let localWriter = null;
  if (local) {
    localWriter = localWriterOf(dir);
    manifest.trustedWriters = [
      ...manifest.trustedWriters,
      { id: LOCAL_WRITER_ID, publicKey: localWriter.publicKey },
    ];
  }
  cache.enabled = true;
  const ctx = newContext(root, manifest, { env });
  const redNightly = readJson(join(dir, 'red-nightly.json'));
  if (redNightly && !verified(redNightly, manifest))
    return {
      ...cache,
      enabled: false,
      why: 'red-nightly.json is not signed by a trusted writer, so which tests the nightly names is unknown',
    };

  const signingKey = env.FORGE_TEST_CACHE_SIGNING_KEY;
  let writer = null;
  if (signingKey) {
    const id = env.FORGE_TEST_CACHE_KEY_ID;
    const declared = manifest.trustedWriters.find((w) => w.id === id);
    if (!declared)
      throw new Error(
        `FORGE_TEST_CACHE_KEY_ID ${JSON.stringify(id ?? null)} names no writer in .forge/test-cache.json trustedWriters`,
      );
    const derived = createPublicKey(privateOf(signingKey))
      .export({ type: 'spki', format: 'der' })
      .toString('base64');
    if (derived !== declared.publicKey)
      throw new Error(
        `FORGE_TEST_CACHE_SIGNING_KEY is not the private half of writer ${id}'s public key`,
      );
    if (env.CI === 'true') writer = { id, privateKey: signingKey };
  }
  if (!writer && localWriter) writer = { id: LOCAL_WRITER_ID, privateKey: localWriter.privateKey };
  cache.writes = writer !== null;

  const keyed = (task) => inputsOf(root, task, ctx);
  cache.lookup = (task) => {
    const gate = cacheabilityOf(task.collection);
    if (!gate.cacheable) return { hit: false, why: gate.why };
    const inputs = keyed(task);
    if (inputs.refusal) return { hit: false, why: inputs.refusal };
    const entry = readJson(join(dir, `${inputs.key}.json`));
    if (!entry) return { hit: false, why: 'no pass is recorded for these inputs', key: inputs.key };
    if (!verified(entry, manifest)) {
      cache.refused.push({ scope: task.collection.name, file: task.file, key: inputs.key });
      return {
        hit: false,
        why: 'the recorded pass is not signed by a trusted writer',
        key: inputs.key,
      };
    }
    if (
      entry.key !== inputs.key ||
      entry.file !== task.file ||
      entry.scope !== task.collection.name ||
      entry.kind !== 'pass'
    )
      return { hit: false, why: 'the recorded pass is for another task', key: inputs.key };
    if (redNightly?.failed.includes(task.file) && entry.at <= redNightly.at)
      return {
        hit: false,
        why: `the latest nightly (${redNightly.commit.slice(0, 12)}) names this test red`,
        key: inputs.key,
      };
    return { hit: true, key: inputs.key, from: entry.commit };
  };
  cache.record = (task, key) => {
    if (!writer || !head) return false;
    mkdirSync(dir, { recursive: true });
    const entry = signed(
      {
        v: 1,
        kind: 'pass',
        key,
        scope: task.collection.name,
        file: task.file,
        commit: head,
        at: now(),
        keyId: writer.id,
      },
      writer.privateKey,
    );
    writeFileSync(join(dir, `${key}.json`), `${JSON.stringify(entry)}\n`);
    cache.recorded.push({ scope: task.collection.name, file: task.file, key });
    return true;
  };
  cache.key = keyed;
  return cache;
}

export function recordRedNightly(root, env, { commit, failed, at = Date.now() }) {
  const manifest = readCacheManifest(root);
  const id = env.FORGE_TEST_CACHE_KEY_ID;
  const privateKey = env.FORGE_TEST_CACHE_SIGNING_KEY;
  const declared = manifest.trustedWriters.find((w) => w.id === id);
  if (!privateKey || !declared || env.CI !== 'true')
    throw new Error(
      'only a trusted writer in CI (CI=true, FORGE_TEST_CACHE_KEY_ID and FORGE_TEST_CACHE_SIGNING_KEY) records a nightly',
    );
  const dir = join(root, manifest.dir);
  mkdirSync(dir, { recursive: true });
  const entry = signed({ v: 1, kind: 'red-nightly', commit, at, failed, keyId: id }, privateKey);
  writeFileSync(join(dir, 'red-nightly.json'), `${JSON.stringify(entry)}\n`);
  return entry;
}

export function testResultsOf({ checks, inherited = [], reruns = [] }) {
  const ranFiles = checks
    .filter(
      (c) => (c.name === 'direct-tests' || c.name === 'integration-tests') && c.result === 'pass',
    )
    .flatMap((c) => c.files.map((file) => ({ scope: c.scope, file })));
  const inheritedSet = new Set(inherited.map((i) => `${i.scope}\n${i.file}`));
  const byCheck = new Map(checks.map((c) => [c.id, c]));
  const named = (verdict) =>
    reruns
      .filter((r) => r.verdict === verdict)
      .map((r) => ({ scope: byCheck.get(r.check)?.scope ?? 'unknown', file: r.file }));
  const results = {
    freshPass: ranFiles.filter((f) => !inheritedSet.has(`${f.scope}\n${f.file}`)).length,
    inheritedPass: inherited.map(({ scope, file, key, from }) => ({ scope, file, key, from })),
    baseRed: named('base-red'),
    flaky: named('flaky'),
    notRun: checks
      .filter((c) => c.note?.startsWith('DIRECT_TESTS_NOT_RUN'))
      .flatMap((c) => c.files.map((file) => ({ scope: c.scope, file, why: 'no run reached it' }))),
  };
  const apart =
    results.inheritedPass.length +
    results.baseRed.length +
    results.flaky.length +
    results.notRun.length;
  return apart > 0 ? results : null;
}
