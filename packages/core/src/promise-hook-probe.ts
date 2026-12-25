// ISS-2301: whether the Node core runs on pays a promise hook on every promise. Core keeps about
// fourteen AsyncLocalStorage stores (db/query-timing, db/read-memo, db/client, db/observed-reads,
// mcp/handler, permissions/declared, credentials/pat-scope, lib/step-clock, lib/outbound-timing,
// steward/lessons-pass-report) and @sentry/node keeps OpenTelemetry's context in one more. On Node 22
// the first `run` of any of them installs Node's own promise hooks (node:internal/async_local_storage/
// async_hooks `_enable` → node:internal/async_hooks `updatePromiseHookMode`, whose `promiseInitHook`
// tags every promise created after it with an async id): 12.8 percent of what core allocated on
// forge-dev. From Node 24 AsyncLocalStorage keeps its context in AsyncContextFrame and installs no
// hook. Nothing in core or its dependencies calls `async_hooks.createHook` itself.
//
// The runtime image runs `node dist/promise-hook-probe.js` as it is built (packages/core/Dockerfile), so
// an image whose Node pays the hook is refused by name before it ships.

import { AsyncLocalStorage } from 'node:async_hooks';
import { pathToFileURL } from 'node:url';
import * as Sentry from '@sentry/node';

/**
 * What a promise created inside an AsyncLocalStorage run, with Sentry's context manager installed as
 * core installs it, carries of a promise hook: the names of the symbols the hook set on it, empty
 * where no hook ran.
 */
export async function promiseHookFootprint(): Promise<string[]> {
  Sentry.init({
    // a DSN of no host: no event is sent, the context manager is installed as in production
    dsn: 'https://probe@invalid.invalid/1',
    tracesSampleRate: 0,
    sendDefaultPii: false,
  });
  const store = new AsyncLocalStorage<number>();
  const seen = await store.run(1, () =>
    Sentry.withIsolationScope(async () => Object.getOwnPropertySymbols(Promise.resolve())),
  );
  const after = Object.getOwnPropertySymbols(Promise.resolve());
  return [...new Set([...seen, ...after].map((s) => s.description ?? String(s)))];
}

/** The refusal a runtime that pays the hook is built with, or null where it pays none. */
export function promiseHookRefusal(footprint: readonly string[], node: string): string | null {
  if (footprint.length === 0) return null;
  return (
    `RUNTIME_PROMISE_HOOK: Node ${node} tags every promise with ${footprint.join(', ')} once an ` +
    'AsyncLocalStorage runs (its promise init hook, node:internal/async_hooks promiseInitHook): ' +
    'core runs fourteen of them, and on forge-dev the hook was 12.8 percent of all it allocated. ' +
    'Build the runtime on a Node whose AsyncLocalStorage keeps its context in AsyncContextFrame ' +
    '(24 or later, without --no-async-context-frame).'
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const refusal = promiseHookRefusal(await promiseHookFootprint(), process.version);
  await Sentry.close(0);
  if (refusal) {
    process.stderr.write(`${refusal}\n`);
    process.exit(1);
  }
  process.stdout.write(`promise-hook-probe: Node ${process.version} pays no promise hook\n`);
}
