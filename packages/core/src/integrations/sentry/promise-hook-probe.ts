// ISS-2301: Node 22's AsyncLocalStorage tags every promise via its promiseInitHook; Node 24 does not.
import { AsyncLocalStorage } from 'node:async_hooks';
import { pathToFileURL } from 'node:url';
import * as Sentry from '@sentry/node';

export async function promiseHookFootprint(): Promise<string[]> {
  Sentry.init({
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
