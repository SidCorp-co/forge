// What stands in a thread when an agent posts to it (ISS-2111, planted case 3): the decisions in force, the
// asks a person has not answered and the points still waiting on someone, handed back with the post's
// result. A post is never refused for ignoring them: an ask that re-asks what a decision settled is refused
// by the tree (`TREE_ASK_DECIDED`), and a free-text post is taught to read them first (guides `room-reply`).

import { receiverStateOf } from '../conversations/index.js';
import type { OpsOutcome } from './ops-types.js';
import { threadConversation } from './thread-conversation.js';

export async function withStanding(
  roomId: string,
  thread: string,
  out: OpsOutcome<unknown>,
): Promise<OpsOutcome<unknown>> {
  if (!out.ok) return out;
  const conversation = await threadConversation(roomId, thread);
  if (!conversation) return out;
  const state = await receiverStateOf(conversation);
  const waits = state.points.filter(
    (p) => p.kind === 'wait' && (p.state === 'open' || p.state === 'waiting'),
  );
  if (state.decisions.length + state.openAsks.length + waits.length === 0) return out;
  const value = out.value && typeof out.value === 'object' ? out.value : {};
  return {
    ok: true,
    value: {
      ...value,
      standing: {
        read: 'what stands in this thread: read it before your next post, and do not ask again what a decision settled',
        decisions: state.decisions,
        openAsks: state.openAsks,
        waits,
      },
    },
  };
}
