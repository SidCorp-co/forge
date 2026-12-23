// The stand-in for a room's receiver session (ISS-2089): what its turn text holds, and what it does.

/** One turn of a room's receiver, as its session reads it. */
export interface ReceiverTurn {
  sessionId: string;
  token: string;
  thread: string;
  conversation: string;
  text: string;
  claudeSessionId: string | null;
  /** The transcript ids it is to place, each with who wrote it and the words. */
  place: { id: string; person: string; text: string }[];
}

export type TreeCall = (
  door: string,
  payload: Record<string, unknown>,
  askId?: string,
) => Promise<Record<string, unknown>>;

export function receiverTurnOf(d: Record<string, unknown>, text: string): ReceiverTurn | null {
  const lines = text.split('\n');
  const head = lines.find((l) => l.startsWith('{"receiver":'));
  if (!head) return null;
  const at = (JSON.parse(head) as { receiver: { thread: string; conversation: string } }).receiver;
  const place: ReceiverTurn['place'] = [];
  lines.forEach((line, i) => {
    if (!line.startsWith('{"place":')) return;
    const words = lines.slice(i + 2);
    const next = words.findIndex((l) => l.startsWith('{"place":'));
    place.push({
      id: (JSON.parse(line) as { place: string }).place,
      person: (JSON.parse(lines[i + 1] ?? '{}') as { person?: string }).person ?? '',
      text: (next < 0 ? words : words.slice(0, next)).join('\n'),
    });
  });
  return {
    sessionId: String(d.sessionId),
    token: String(d.forgeToken ?? ''),
    ...at,
    text,
    claudeSessionId: (d.claudeSessionId as string | undefined) ?? null,
    place,
  };
}

export const placeEach = async (turn: ReceiverTurn, tree: TreeCall): Promise<void> => {
  for (const m of turn.place) {
    await tree('place', {
      message: m.id,
      acts: [{ act: 'open', kind: 'question', statement: `The member raises a matter (${m.id})` }],
    });
  }
};

interface ReceiverBox {
  base: string;
  token: string;
  receiverModel: (turn: ReceiverTurn, tree: TreeCall) => Promise<void>;
  receiverEnd: 'completed' | 'failed';
  tool(token: string, args: Record<string, unknown>): Promise<Record<string, unknown>>;
}

/** The model's acts under the turn's token, then the turn's end as the runner reports it. */
export async function playReceiver(box: ReceiverBox, turn: ReceiverTurn): Promise<void> {
  await box.receiverModel(turn, (door, payload, askId) =>
    box.tool(turn.token, {
      action: 'tree',
      thread: turn.thread,
      door,
      payload,
      ...(askId ? { askId } : {}),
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
