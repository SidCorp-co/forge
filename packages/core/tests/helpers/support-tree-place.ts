import type { Turn } from './support-session-box.js';

type Act = (args: Record<string, unknown>) => Promise<Record<string, unknown>>;

export async function placeHandedMessages(turn: Turn, act: Act): Promise<void> {
  for (const line of turn.text.split('\n').filter((l) => l.startsWith('{"thread":'))) {
    const head = JSON.parse(line) as { thread: string; tree?: { message: string } };
    if (!head.tree) continue;
    await act({
      action: 'tree',
      thread: head.thread,
      door: 'place',
      payload: {
        message: head.tree.message,
        acts: [{ act: 'open', kind: 'fact', statement: 'A person wrote in the room' }],
      },
    });
  }
}
