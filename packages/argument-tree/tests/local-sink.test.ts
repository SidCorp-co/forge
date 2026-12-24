// @direct-test-of packages/argument-tree/src/local-sink.ts
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { m, ROOM, runContract, world } from './contract.js';
import { localOver } from './local-over.js';

runContract('local sink (SQLite)', async (w) => {
  const sink = localOver(w);
  return { port: sink, close: () => sink.close() };
});

it('the local sink keeps its tree in the file: a second open reads what the first wrote', () => {
  const dir = mkdtempSync(join(tmpdir(), 'argtree-'));
  const path = join(dir, 'tree.sqlite');
  const w = world();
  const first = localOver(w, path);
  return first
    .place(
      { conversation: ROOM, actor: 'a' },
      { message: m(1), revision: 1, acts: [{ act: 'open', kind: 'question', statement: 'Whether the refund fix ships today' }] },
    )
    .then(async () => {
      first.close();
      const second = localOver({ rooms: [], people: [], messages: [] }, path);
      const nodes = await second.readNodes({ conversation: ROOM, actor: 'a' }, {});
      expect(nodes.ok && nodes.value.map((n) => n.statement)).toEqual(['Whether the refund fix ships today']);
      second.close();
    });
});
