// @direct-test-of packages/argument-tree/src/postgres-sink.ts
// The fake service proves the adapter's binding, not core's Drizzle code.
import { expect, it } from 'vitest';
import { createPostgresSink, type PostgresTreeService, type TreeOutcome, type TreeViewer } from '../src/index.js';
import { ROOM, runContract } from './contract.js';
import { localOver } from './local-over.js';

runContract('postgres sink (over an in-memory fake of core\'s service)', async (w) => {
  const engine = localOver(w);
  const viewers = new Map<string, TreeViewer>(
    w.rooms.map((r) => [
      r.id,
      { id: r.id, shape: r.shape, adapter: r.adapter, visibility: r.shape === 'direct' ? 'private' : 'group', scope: r.scope, siblings: r.siblings ?? [] },
    ]),
  );
  const call = (conversation: string, actor = 'fake') => ({ conversation, actor });
  const value = <T>(o: TreeOutcome<T>): T => {
    if (!o.ok) throw new Error('fake read refused');
    return o.value;
  };
  const service: PostgresTreeService = {
    channelOf: async (id) => viewers.get(id) ?? null,
    placeMessage: (actor, conv, req) => engine.place(call(conv, actor), req),
    reserveAsk: (actor, conv, req) => engine.reserveAsk(call(conv, actor), req),
    markAskSent: (conv, ask, req) => engine.markAskSent(call(conv), ask, req),
    settleAsk: (conv, ask, req) => engine.settleAsk(call(conv), ask, req),
    recordDecision: (actor, conv, req) => engine.recordDecision(call(conv, actor), req),
    markArchive: (conv, node, req) => engine.markArchive(call(conv), node, req),
    readNodePage: async (v, q) => value(await engine.readNodes(call(v.id), q)),
    readOpenAsks: async (v) => value(await engine.readOpenAsks(call(v.id))),
    readEffectiveDecisions: async (v) => value(await engine.readDecisions(call(v.id))),
    readUnplaced: async (v) => value(await engine.readUnplaced(call(v.id))),
    readBranch: (v, by, o) => engine.readBranch(call(v.id), by, o),
    readPrecedents: (v, q) => engine.readPrecedents(call(v.id), q),
  };
  return { port: createPostgresSink(service), close: () => engine.close() };
});

it('the Postgres sink hands core the call\'s conversation and actor, and nothing else', async () => {
  const seen: unknown[] = [];
  const stub = new Proxy({} as PostgresTreeService, {
    get: (_t, name) => async (...args: unknown[]) => {
      seen.push([name, ...args]);
      return { ok: true, value: {} };
    },
  });
  await createPostgresSink(stub).place({ conversation: ROOM, actor: 'user-7' }, { message: 'm', revision: 1, acts: [] } as never);
  await createPostgresSink(stub).markAskSent({ conversation: ROOM, actor: 'user-7' }, 'ask-1', {});
  expect(seen).toEqual([
    ['channelOf', ROOM],
    ['placeMessage', 'user-7', ROOM, { message: 'm', revision: 1, acts: [] }],
    ['channelOf', ROOM],
    ['markAskSent', ROOM, 'ask-1', {}],
  ]);
});
