// The stand-in for a room's receiver session (ISS-2089): what its turn text holds, and what it does.

import { sql } from 'drizzle-orm';
import { expect } from 'vitest';
import { rows } from './factories.js';

export async function untilReceived(): Promise<void> {
  const waiting = async () =>
    (
      await rows<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM support_actions WHERE output->'receiver'->>'state' IN ('pending', 'receiving')`,
      )
    )[0]?.n;
  await expect.poll(waiting, { timeout: 30_000 }).toBe(0);
}

export interface ReceiverTurn {
  sessionId: string;
  token: string;
  /** The thread of the first message to place, and its conversation. */
  thread: string;
  conversation: string;
  /** The room, its home project and every project the channel is about. */
  room: string;
  /** The room's home project: the one a point names where the channel is about several. */
  home: string;
  projects: { id: string; slug: string }[];
  text: string;
  claudeSessionId: string | null;
  place: { id: string; message: string; thread: string; person: string; text: string }[];
}

export type TreeCall = (
  door: string,
  payload: Record<string, unknown>,
  askId?: string,
  thread?: string,
) => Promise<Record<string, unknown>>;

export function receiverTurnOf(d: Record<string, unknown>, text: string): ReceiverTurn | null {
  const lines = text.split('\n');
  const head = lines.find((l) => l.startsWith('{"receiver":'));
  if (!head) return null;
  const at = (
    JSON.parse(head) as {
      receiver: {
        room: string;
        home: string;
        projects: { id: string; slug: string }[];
        threads: { thread: string; conversation: string }[];
      };
    }
  ).receiver;
  const first = at.threads[0] as { thread: string; conversation: string };
  const place: ReceiverTurn['place'] = [];
  lines.forEach((line, i) => {
    if (!line.startsWith('{"place":')) return;
    const words = lines.slice(i + 2);
    const next = words.findIndex((l) => l.startsWith('{"place":'));
    place.push({
      id: (JSON.parse(line) as { place: string }).place,
      message: (JSON.parse(line) as { message: string }).message,
      thread: (JSON.parse(line) as { thread: string }).thread,
      person: (JSON.parse(lines[i + 1] ?? '{}') as { person?: string }).person ?? '',
      text: (next < 0 ? words : words.slice(0, next)).join('\n'),
    });
  });
  return {
    sessionId: String(d.sessionId),
    token: String(d.forgeToken ?? ''),
    thread: first.thread,
    conversation: first.conversation,
    room: at.room,
    home: at.home,
    projects: at.projects,
    text,
    claudeSessionId: (d.claudeSessionId as string | undefined) ?? null,
    place,
  };
}

export const placeEach = async (turn: ReceiverTurn, tree: TreeCall): Promise<void> => {
  for (const m of turn.place) {
    await tree(
      'place',
      {
        message: m.id,
        acts: [
          {
            act: 'open',
            kind: 'question',
            statement: `The member raises a matter (${m.id})`,
            ...(turn.projects.length > 1 ? { project: turn.home } : {}),
          },
        ],
      },
      undefined,
      m.thread,
    );
  }
};

interface ReceiverBox {
  base: string;
  token: string;
  receiverModel: (turn: ReceiverTurn, tree: TreeCall) => Promise<void>;
  receiverEnd: 'completed' | 'failed';
  call(
    token: string,
    name: string,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>>;
}

export async function playReceiver(box: ReceiverBox, turn: ReceiverTurn): Promise<void> {
  await box.receiverModel(turn, (door, payload, askId, thread) =>
    box.call(turn.token, 'forge_call', {
      action: 'support.tree',
      args: { thread: thread ?? turn.thread, door, payload, ...(askId ? { askId } : {}) },
    }),
  );
  const claudeSessionId = turn.claudeSessionId ?? `claude-receiver-${turn.sessionId.slice(0, 8)}`;
  const res = await fetch(`${box.base}/api/agent-sessions/${turn.sessionId}`, {
    method: 'PATCH',
    headers: { authorization: `Bearer ${box.token}`, 'content-type': 'application/json' },
    body: JSON.stringify(
      box.receiverEnd === 'failed'
        ? { status: 'failed' }
        : { status: 'completed', claudeSessionId },
    ),
  });
  if (!res.ok) throw new Error(`the box could not end the receiver's turn: ${res.status}`);
}

/**
 * A receiver that agrees with the project core chose when it recorded each message (`output.voiced`):
 * it places each on that project, so a test of that choice reads it unchanged through the receiver.
 */
export const placeOnReach = async (turn: ReceiverTurn, tree: TreeCall): Promise<void> => {
  for (const m of turn.place) {
    const [row] = await rows<{ project: string | null }>(
      sql`SELECT output->'voiced'->'projects'->>0 AS project FROM support_actions WHERE kind = 'message_in' AND external_id = ${m.message}`,
    );
    await tree(
      'place',
      {
        message: m.id,
        acts: [
          {
            act: 'open',
            kind: 'question',
            statement: `The member raises a matter (${m.id})`,
            ...(turn.projects.length > 1 ? { project: row?.project ?? turn.home } : {}),
          },
        ],
      },
      undefined,
      m.thread,
    );
  }
};
