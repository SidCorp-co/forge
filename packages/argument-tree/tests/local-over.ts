import { createLocalSink } from '../src/index.js';
import type { World } from './contract.js';

export function localOver(w: World, path = ':memory:', create = createLocalSink) {
  let n = 0;
  let t = Date.parse('2026-12-24T00:00:00Z');
  const sink = create({
    path,
    now: () => new Date((t += 1000)),
    newId: () => `ffffffff-0000-4000-8000-${String(++n).padStart(12, '0')}`,
  });
  for (const r of w.rooms) sink.addRoom(r);
  for (const p of w.people) sink.addPerson(p);
  for (const x of w.messages) sink.addMessage({ ...x, createdAt: '2026-12-24T00:00:00.000Z' });
  return sink;
}

