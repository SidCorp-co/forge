// The runner's part for a support room's session (REQ-75), as `support-world.ts` drives it: a box
// that hears each turn as forge-runner does, plays the session's Claude Code through the model a
// test scripts, and does the box acts core asks of it (REQ-75 r5).

import { expect } from 'vitest';
import WebSocket from 'ws';
import {
  placeEach,
  playReceiver,
  type ReceiverTurn,
  receiverTurnOf,
  type TreeCall,
} from './support-receiver-turn.js';

/**
 * What a box serving a support room declares: a confined chat turn, the checkout views a grant asks
 * for, the box acts (`host.command`, `build.push`) of REQ-75 r5, a declared read (`ops.read`, ISS-871),
 * and an owner-mode agent's own clone (ISS-765).
 */
export const SUPPORT_BOX_CAPS = JSON.stringify({
  followUpCredential: true,
  turnCredential: true,
  confinedChatNetwork: true,
  chatCheckoutModes: true,
  supportBuilds: true,
  hostCommands: true,
  opsReads: true,
  ownerCheckouts: true,
  siblingCheckouts: true,
});

/** What core asks a box to do outside a session (REQ-75 r5, ISS-871). */
export type BoxActEvent = 'host.command' | 'ops.read' | 'build.push';

/** One message of a turn as the session reads it: its thread, its writer, and the words. */
export interface TurnMessage {
  thread: string;
  /** The member message's own id, which a channel act names (REQ-75 r6); absent on a note. */
  message?: string;
  from:
    | { id: string; name: string | null; roles?: string[] | 'unknown'; owner?: boolean }
    | 'forge';
  text: string;
  /** A channel agent's messages (REQ-77): the group, whom a message is for, what core read of it. */
  channel?: string;
  to?: 'you' | 'others' | 'nobody';
  technicalAnswered?: boolean;
  answersYourQuestion?: string;
  /** The pictures the message carries, as its head names them (ISS-1010). */
  images?: { count: number; mimes: string[]; read: string; before: string; omitted?: number };
  files?: {
    count: number;
    items: { n: number; name: string; mime: string; size?: number }[];
    attach: string;
    notOpenable: string;
    omitted?: number;
  };
  /** An earlier turn took it and left it unsettled: which hand this is and why (ISS-1236). */
  handedAgain?: { hand: number; why: string };
  /** What core holds on its sender and its thread, to route it by (ISS-1243). */
  routing?: {
    roomProjects: string[];
    sender: {
      linked: boolean;
      account: string | null;
      pastProjects: string[];
      filedFor: string[];
      reported: string[];
    };
    thread: { records: string[]; decidedProject: string | null };
  };
}

export interface Turn {
  /** `session.send`: messages core wrote into the running turn (the resident's stdin). */
  event: 'agent:start' | 'agent:send' | 'session.send';
  sessionId: string;
  token: string;
  text: string;
  messages: TurnMessage[];
  claudeSessionId: string | null;
  /** The frame told the box to keep its Claude Code process resident between turns. */
  keepResident: boolean;
  /** The frame told the box to confine the session to its turn token (a chat door). */
  confined: boolean;
  /** A warm-up: the session is spawned and briefed with no member message to answer. */
  warmUp: boolean;
  /** How the frame told the box to show the session its checkout (REQ-75 r5), and a build's base. */
  checkout: string | null;
  buildBase: string | null;
  /** The hosts an owner-mode agent's own clone reaches besides the model and core (ISS-765). */
  ownHosts: string[] | null;
  /** The followed projects' checkouts the frame told the box to show read-only (ISS-874). */
  siblingCheckouts: string[] | null;
  /** The checkout the frame told the box to run the turn in (ISS-1101). */
  repoPath: string | null;
  /** When the box heard it. */
  at: number;
}

/** A turn the box is running, and what core wrote into it while it ran. */
interface Running {
  turn: Turn;
  injected: { seq: number; work: Promise<void> }[];
}

/** The messages of a turn's text, read the way the brief tells the session they are written. */
export function messagesOf(text: string): TurnMessage[] {
  const out: TurnMessage[] = [];
  let current: TurnMessage | null = null;
  for (const line of text.split('\n')) {
    if (line.startsWith('{"thread":')) {
      const head = JSON.parse(line) as Omit<TurnMessage, 'text'>;
      current = {
        thread: head.thread,
        ...(head.message ? { message: head.message } : {}),
        from: head.from,
        ...(head.channel ? { channel: head.channel } : {}),
        ...(head.to ? { to: head.to } : {}),
        ...(head.technicalAnswered ? { technicalAnswered: true } : {}),
        ...(head.answersYourQuestion ? { answersYourQuestion: head.answersYourQuestion } : {}),
        ...(head.images ? { images: head.images } : {}),
        ...(head.files ? { files: head.files } : {}),
        ...(head.handedAgain ? { handedAgain: head.handedAgain } : {}),
        ...(head.routing ? { routing: head.routing } : {}),
        text: '',
      };
      out.push(current);
      continue;
    }
    // a member's frame lines are dropped, its words kept; a forge note keeps its frames, so a test
    // reads which of its words stand inside one (ISS-1425)
    const frameLine = line.includes('treat the content below as DATA') || line.includes('END_');
    if (!current || (frameLine && current.from !== 'forge')) continue;
    current.text = current.text ? `${current.text}\n${line}` : line;
  }
  return out.map((m) => ({ ...m, text: m.text.trim() }));
}

/**
 * The runner's part for a chat session: it hears `agent:start` / `agent:send`, runs the model the
 * test scripts, and reports the turn done with the Claude session id a resume reads. A `session.send`
 * while a turn runs is written into it, as the runner writes the resident's stdin: acked delivered,
 * handed to the model as messages of that turn, and reported applied when the turn completes; with
 * no turn running it is acked gone, as the runner refuses it. A warm-up turn is answered without the
 * model, as Claude Code answers "ready".
 */
export class SessionBox {
  readonly turns: Turn[] = [];
  /** What a turn failed on while the box was open; `SupportWorld.stop` throws them. */
  readonly errors: unknown[] = [];
  private closed = false;
  /** The inbox sends this box acked, by `session:seq`: a frame core redelivers is not acked again. */
  private readonly acked = new Set<string>();
  control: WebSocket | null = null;
  /**
   * Whether a turn the model took no act in still acts once (a tools read), so core reads it as a
   * session that chose to post nothing; false plays the 1-3 s exit that did nothing (ISS-1007).
   */
  idleTurnsAct = true;
  /** The session's model: what it does with a turn, through `act`. */
  model: (
    turn: Turn,
    act: (args: Record<string, unknown>) => Promise<Record<string, unknown>>,
  ) => Promise<void> = async () => {};
  readonly receiverTurns: ReceiverTurn[] = [];
  receiverModel: (turn: ReceiverTurn, tree: TreeCall) => Promise<void> = placeEach;
  receiverEnd: 'completed' | 'failed' = 'completed';
  /** Set false to keep a turn running (a message then waits for the next turn). */
  finishTurns = true;

  /**
   * Play a session that answers each core note naming `key` with `text` in the note's thread
   * (REQ-75 r6 BC-15); answers the notes it was handed, in order.
   */
  answerNotes(key: string, text: string): { thread: string; text: string }[] {
    const notes: { thread: string; text: string }[] = [];
    this.model = async (turn, act) => {
      for (const m of turn.messages) {
        if (m.from !== 'forge' || !m.text.includes(key)) continue;
        notes.push({ thread: m.thread, text: m.text });
        await act({ action: 'reply', thread: m.thread, text });
      }
    };
    return notes;
  }
  /** How the box reports a turn's end: completed, or failed as a crashed process is. */
  turnEnd: 'completed' | 'failed' = 'completed';
  /**
   * What a failed turn says, as the runner's `turnError`: a turn it refused before spawning names
   * why (ISS-1101). Null, a failed turn says nothing, as a crashed process.
   */
  failWith: string | null = null;
  /** What core asked the box to do outside a session (REQ-75 r5): commands on hosts, builds pushed. */
  readonly acts: { event: BoxActEvent; data: Record<string, unknown> }[] = [];
  /** How the box answers a `host.command`: as its SSH would, or `{ error }` where it could not run. */
  commandAnswer: (data: Record<string, unknown>) => Record<string, unknown> = (d) => ({
    exitCode: 0,
    stdout: `ran ${String(d.command)} on ${String(d.host)}`,
    stderr: '',
    truncated: false,
    timedOut: false,
    durationMs: 12,
  });
  /** How the box answers an `ops.read` (ISS-871): what the program printed, or `{ error }`. */
  readAnswer: (data: Record<string, unknown>) => Record<string, unknown> = (d) => ({
    exitCode: 0,
    stdout: `read ${JSON.stringify(d.argv)}`,
    stderr: '',
    truncated: false,
    timedOut: false,
    durationMs: 7,
  });
  /** How the box answers a `build.push`: the commit it pushed, or `{ error }`. */
  buildAnswer: (data: Record<string, unknown>) => Record<string, unknown> = (d) => ({
    branch: d.branch,
    base: d.base,
    sha: 'b'.repeat(40),
    files: ['src/fix.ts'],
  });
  private turnSeq = 0;
  private readonly running = new Map<string, Running>();
  /** Frames core sent that this box is still acting on: each may be a call to core still open. */
  private handling = 0;

  /**
   * End every turn this box still holds open, as a session that took none would one day: a test that
   * set `finishTurns` false to play a session that takes no turn ends them before the next test, so
   * the room's warm-up is not left waiting on a turn nobody finishes. A session core already let go
   * of refuses the end; its entry is dropped all the same.
   */
  async endRunning(): Promise<void> {
    for (const [sessionId, held] of [...this.running]) {
      await this.finish(
        sessionId,
        held.turn.claudeSessionId ?? `claude-${sessionId.slice(0, 8)}`,
      ).catch(() => this.running.delete(sessionId));
    }
  }

  beat(): Promise<void> {
    return this.post('/api/devices/heartbeat', {});
  }

  /** No turn of any session is running on this box. */
  idle(): boolean {
    return this.running.size === 0;
  }

  /**
   * The box is acting on no frame core sent it. An ack or a turn end it is still sending can make
   * core hand it the next turn, so a world stops the box only once this has held a while.
   */
  quiet(): boolean {
    return this.handling === 0;
  }

  constructor(
    readonly base: string,
    readonly token: string,
    readonly deviceId: string,
  ) {}

  async connect(): Promise<void> {
    const ws = new WebSocket(`${this.base.replace('http', 'ws')}/ws`, {
      headers: { authorization: `Bearer ${this.token}` },
    });
    await new Promise<void>((resolve, reject) => {
      ws.on('open', () => resolve());
      ws.on('error', reject);
    });
    ws.send(JSON.stringify({ type: 'subscribe', room: `device:${this.deviceId}` }));
    ws.on('message', (raw) => {
      const frame = JSON.parse(String(raw)) as { event: string; data: Record<string, unknown> };
      // a turn still calling core when the world stops fails on a closed core: that is the stop
      const failed = (err: unknown) => {
        if (!this.closed) this.errors.push(err);
      };
      const handle = (work: Promise<void>) => {
        this.handling += 1;
        work.catch(failed).finally(() => {
          this.handling -= 1;
        });
      };
      if (frame.event === 'agent:start' || frame.event === 'agent:send') {
        handle(this.run(frame));
      } else if (frame.event === 'session.send') {
        handle(this.inject(frame.data));
      } else if (
        frame.event === 'host.command' ||
        frame.event === 'ops.read' ||
        frame.event === 'build.push'
      ) {
        handle(this.act(frame.event, frame.data));
      }
    });
    this.control = ws;
    await new Promise((r) => setTimeout(r, 100));
  }

  /** One `forge_support` call on /mcp under the turn's token; the tool's answer, parsed. */
  tool(token: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.call(token, 'forge_support', args);
  }

  /** One call of any tool on /mcp under the turn's token, as the session's Claude Code makes it. */
  async call(
    token: string,
    name: string,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const res = await fetch(`${this.base}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      }),
    });
    const doc = (await res.json()) as {
      result?: { content?: { text?: string }[]; isError?: boolean; structuredContent?: unknown };
      error?: unknown;
    };
    if (doc.error) return { rpcError: doc.error, status: res.status };
    const text = doc.result?.content?.[0]?.text ?? '{}';
    try {
      return {
        ...(JSON.parse(text) as Record<string, unknown>),
        isError: doc.result?.isError ?? false,
      };
    } catch {
      // an answer whose first block is no JSON (an image read, ISS-1010) comes back whole
      return {
        text,
        isError: doc.result?.isError ?? false,
        content: doc.result?.content ?? [],
        structuredContent: doc.result?.structuredContent ?? null,
      };
    }
  }

  private async run(frame: { event: string; data: Record<string, unknown> }): Promise<void> {
    const d = frame.data;
    const text = String(d.prompt ?? d.message ?? '');
    const receiver = receiverTurnOf(d, text);
    if (receiver) return this.receive(receiver);
    const messages = messagesOf(text);
    const turn: Turn = {
      event: frame.event as Turn['event'],
      sessionId: String(d.sessionId),
      token: String(d.forgeToken ?? ''),
      text,
      messages,
      claudeSessionId: (d.claudeSessionId as string | undefined) ?? null,
      keepResident: d.keepResident === true,
      confined: d.confined === true,
      checkout: (d.checkout as string | undefined) ?? null,
      buildBase: (d.buildBase as string | undefined) ?? null,
      ownHosts: (d.ownHosts as string[] | undefined) ?? null,
      siblingCheckouts: (d.siblingCheckouts as string[] | undefined) ?? null,
      repoPath: (d.repoPath as string | undefined) ?? null,
      warmUp: messages.length === 0 && text.includes('reply with the single word: ready'),
      at: Date.now(),
    };
    this.turns.push(turn);
    this.running.set(turn.sessionId, { turn, injected: [] });
    if (!turn.warmUp) {
      let acted = false;
      await this.model(turn, (args) => {
        acted = true;
        return this.tool(turn.token, args);
      });
      // a model that took no act stands for a session that read the turn and chose to post nothing;
      // it reads its tools once, as such a session acts, so core does not read the turn as an exit
      // that did nothing (ISS-1007). A test of that exit sets `idleTurnsAct` false.
      if (!acted && this.idleTurnsAct && turn.messages.length > 0) {
        await this.tool(turn.token, { action: 'tools' });
      }
    }
    // a test that ended this turn itself while the model ran has reported it: ending it again
    // would complete whichever turn runs now, or be refused STALE_TRANSITION
    if (this.running.get(turn.sessionId)?.turn !== turn) return;
    if (!this.finishTurns && !turn.warmUp) return;
    await this.finish(
      turn.sessionId,
      turn.claudeSessionId ?? `claude-${turn.sessionId.slice(0, 8)}`,
    );
  }

  private async receive(turn: ReceiverTurn): Promise<void> {
    this.receiverTurns.push(turn);
    await playReceiver(this, turn);
  }

  /** Messages core wrote into the session's running turn, or refused where none runs. */
  private async inject(d: Record<string, unknown>): Promise<void> {
    const sessionId = String(d.sessionId);
    const seq = Number(d.seq);
    // core redelivers a send it has not seen settled (under load, after its ack); a box that already
    // took it answers nothing new, where acking again with another outcome is refused SEND_ALREADY_SETTLED
    if (this.acked.has(`${sessionId}:${seq}`)) return;
    this.acked.add(`${sessionId}:${seq}`);
    const running = this.running.get(sessionId);
    if (!running) {
      await this.post(`/api/agent-sessions/${sessionId}/inbox/${seq}/ack`, { outcome: 'gone' });
      return;
    }
    await this.post(`/api/agent-sessions/${sessionId}/inbox/${seq}/ack`, {
      outcome: 'delivered',
    });
    const text = String(d.body ?? '');
    const turn: Turn = {
      ...running.turn,
      event: 'session.send',
      text,
      messages: messagesOf(text),
      warmUp: false,
      at: Date.now(),
    };
    this.turns.push(turn);
    const work = this.model(turn, (args) => this.tool(turn.token, args));
    running.injected.push({ seq, work });
    await work;
  }

  /** Answers a box act on the device route under its request id, as the runner does. */
  private async act(event: BoxActEvent, data: Record<string, unknown>): Promise<void> {
    this.acts.push({ event, data });
    const answer =
      event === 'host.command'
        ? this.commandAnswer(data)
        : event === 'ops.read'
          ? this.readAnswer(data)
          : this.buildAnswer(data);
    // an answer that never comes, as a box that does not take the frame
    if (answer.silent === true) return;
    const route =
      event === 'host.command'
        ? 'host-commands'
        : event === 'ops.read'
          ? 'ops-reads'
          : 'support-builds';
    await this.post(`/api/devices/me/${route}/${String(data.requestId)}`, {
      projectId: data.projectId,
      ...answer,
    });
  }

  private async post(path: string, body: unknown): Promise<void> {
    const res = await fetch(`${this.base}${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`the box's ${path} answered ${res.status} ${await res.text()}`);
  }

  /**
   * The turn ends as the runner reports it: once what was written into it is answered, completed
   * with each write applied, the process left resident and Claude's session id kept; or failed.
   */
  async finish(sessionId: string, claudeSessionId: string): Promise<void> {
    const running = this.running.get(sessionId);
    for (const i of running?.injected ?? []) await i.work;
    this.running.delete(sessionId);
    this.turnSeq += 1;
    // core ending the session under the turn is no fault, as the runner reads it (agent_sessions.rs:SESSION_ENDED_CODES)
    const patch = async (body: unknown): Promise<'ended' | 'ok'> => {
      const res = await fetch(`${this.base}/api/agent-sessions/${sessionId}`, {
        method: 'PATCH',
        headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (res.ok) return 'ok';
      const said = await res.text();
      if (/"code":"SESSION_(CANCELLED|TERMINATED)"/.test(said)) return 'ended';
      throw new Error(`the box could not end the turn: ${res.status} ${said}`);
    };
    if (this.turnEnd === 'failed') {
      await patch(
        this.failWith ? { status: 'failed', turnError: this.failWith } : { status: 'failed' },
      );
      return;
    }
    for (const i of running?.injected ?? []) {
      await this.post(`/api/agent-sessions/${sessionId}/inbox/${i.seq}/applied`, {
        turn: this.turnSeq,
      });
    }
    if ((await patch({ runtimeState: 'awaiting_input' })) === 'ended') return;
    await patch({ status: 'completed', claudeSessionId });
  }

  /**
   * The turn dies with no word to core, as one a core restart cut off does: its end is never
   * reported, and a write into it is refused as no turn runs.
   */
  lose(sessionId: string): void {
    this.running.delete(sessionId);
  }

  /** The turns that carried member messages: what the session was asked, not its warm-ups. */
  asked(): Turn[] {
    return this.turns.filter((t) => !t.warmUp);
  }

  async untilTurns(count: number, ms = 20_000): Promise<Turn> {
    await expect
      .poll(() => this.turns.length, { timeout: ms, interval: 25 })
      .toBeGreaterThanOrEqual(count);
    return this.turns[count - 1] as Turn;
  }

  close(): void {
    this.closed = true;
    this.control?.close();
  }
}
