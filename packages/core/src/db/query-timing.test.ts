import type postgres from 'postgres';
import { describe, expect, it } from 'vitest';
import { newQueryTiming, stopStatementsOn, timeQueries, withQueryTiming } from './query-timing.js';

/** A client whose statements are counted as sent, never run. */
function fakeClient() {
  const sent: string[] = [];
  const query = () => {
    return Object.assign(Promise.resolve<unknown[]>([]), { handle: () => undefined });
  };
  const client = {
    unsafe: (text: string) => {
      sent.push(text);
      return query();
    },
    begin: async (fn: (tx: unknown) => unknown) => {
      sent.push('BEGIN');
      return fn({ unsafe: client.unsafe });
    },
  };
  timeQueries(client as unknown as postgres.Sql);
  return { client, sent };
}

describe('a read whose caller drops it sends no further statement (ISS-2207 c6, ISS-2304)', () => {
  it('refuses every statement and transaction once the signal aborts, naming its reason', async () => {
    const { client, sent } = fakeClient();
    const gone = new AbortController();
    await withQueryTiming(newQueryTiming(), async () => {
      stopStatementsOn(gone.signal);
      await client.unsafe('select 1');
      gone.abort(new Error('caller left'));
      expect(() => client.unsafe('select 2')).toThrow('caller left');
      expect(() => client.begin(async () => undefined)).toThrow('caller left');
    });
    expect(sent).toEqual(['select 1']);
  });

  it('leaves a request that set no signal, and work outside any request, sending as before', async () => {
    const { client, sent } = fakeClient();
    const gone = new AbortController();
    gone.abort();
    await withQueryTiming(newQueryTiming(), async () => {
      await client.unsafe('select 1');
    });
    stopStatementsOn(gone.signal);
    await client.unsafe('select 2');
    expect(sent).toEqual(['select 1', 'select 2']);
  });
});
