// A decider's direct reply to a product question was recorded as their message in the thread a channel
// agent was handed it in (ISS-1978). That agent is retired (ISS-2027): a question is no longer handed to
// a room, so there is no thread to record the reply in, and the message is not taken as an answer here.

export interface DirectMessage {
  id: string;
  rid: string;
  text: string;
  userId: string;
  username?: string | undefined;
  displayName?: string | undefined;
  ts?: string | undefined;
}

export async function takeDeciderDmReply(_m: DirectMessage): Promise<boolean> {
  return false;
}
