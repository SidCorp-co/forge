// The only way the agent starts a process: a file and an argument list, never a shell line, with a
// time limit and an output cap (ISS-1847, REQ-126). A named command is an argv built from checked
// parameters; nothing here interprets a string.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';

const KEEP_ENV = ['PATH', 'HOME', 'LANG', 'TMPDIR', 'XDG_RUNTIME_DIR'];

/** The environment a child gets: the few ordinary variables and the ones the machine's config names. */
export function childEnv(extra = {}) {
  const env = {};
  for (const key of KEEP_ENV) if (process.env[key] !== undefined) env[key] = process.env[key];
  return { ...env, ...extra };
}

/** Runs `file args` (in `cwd` where given), collecting at most `maxBytes` of each stream; `stdinPath` feeds a file to its stdin and `stdin` a string (so a value never rides in argv). */
export function runFile(file, args, opts = {}) {
  const { timeoutMs = 60_000, maxBytes = 262_144, env = childEnv(), stdinPath, stdin, cwd } = opts;
  return new Promise((resolve) => {
    const child = spawn(file, args, { env, ...(cwd ? { cwd } : {}), stdio: [stdinPath || stdin !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    const take = (into) => (chunk) => (into() + chunk.toString('utf8')).slice(-maxBytes);
    child.stdout.on('data', (c) => {
      stdout = take(() => stdout)(c);
    });
    child.stderr.on('data', (c) => {
      stderr = take(() => stderr)(c);
    });
    if (stdin !== undefined) {
      child.stdin.on('error', () => {});
      child.stdin.end(stdin);
    }
    if (stdinPath) {
      const src = createReadStream(stdinPath);
      src.on('error', () => child.stdin.end());
      child.stdin.on('error', () => {});
      src.pipe(child.stdin);
    }
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: `${stderr}${e.message}`, timedOut });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr, timedOut });
    });
  });
}

/** Runs `file args` writing its stdout to `path` while counting bytes and hashing them; nothing is held in memory. */
export function runToFile(file, args, path, opts = {}) {
  const { timeoutMs = 600_000, env = childEnv() } = opts;
  return new Promise((resolve) => {
    const child = spawn(file, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    const hash = createHash('sha256');
    const out = createWriteStream(path, { mode: 0o600 });
    let bytes = 0;
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stdout.on('data', (chunk) => {
      bytes += chunk.length;
      hash.update(chunk);
      out.write(chunk);
    });
    child.stderr.on('data', (c) => {
      stderr = (stderr + c.toString('utf8')).slice(-8192);
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      out.end();
      resolve({ code: -1, bytes, sha256: hash.digest('hex'), stderr: `${stderr}${e.message}`, timedOut });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      out.end(() => resolve({ code: code ?? -1, bytes, sha256: hash.digest('hex'), stderr, timedOut }));
    });
  });
}

/** The sha256 and size of a file, read back from disk. */
export function digestOfFile(path) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    let bytes = 0;
    createReadStream(path)
      .on('data', (c) => {
        bytes += c.length;
        hash.update(c);
      })
      .on('error', reject)
      .on('end', () => resolve({ bytes, sha256: hash.digest('hex') }));
  });
}
