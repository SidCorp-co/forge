// ONE contract suite for every sink: ids and times are normalised so stores that mint their own agree.

import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  createToolset,
  type LocalMessage,
  type LocalPerson,
  type LocalRoom,
  type TreeCall,
  type TreeOutcome,
  type TreePort,
  TREE_TOOL_DOORS,
  type TreeToolDoor,
} from '../src/index.js';

const id = (prefix: number, n: number) =>
  `${prefix.toString(16).padStart(8, '0')}-0000-4000-8000-${n.toString().padStart(12, '0')}`;
export const ROOM = id(2, 1);
export const DIRECT = id(2, 2);
export const PROJECT = id(3, 1);
export const ANN = id(4, 1); // a person with an account
export const m = (n: number) => id(1, n);
export const a = (n: number) => id(5, n); // an assistant reply
const UNKNOWN = id(9, 9);
const expected = (file: string) => fileURLToPath(new URL(`./expected/${file}`, import.meta.url));

export interface World {
  rooms: LocalRoom[];
  people: LocalPerson[];
  messages: LocalMessage[];
}

const text: Record<number, string> = {
  1: 'Can we ship the refund fix today?',
  2: 'Yes, but only after the invoice export is checked, ping me then',
  3: 'Waiting on legal for the wording of the refund policy',
  4: 'my login is password: hunter2hunter2 use it for staging',
  5: 'I decided: refunds above 500 need a second approval',
  6: 'Bob here, what about the refund policy for gift cards?',
  7: 'something wholly unrelated to anything here',
  8: 'Ship the invoice export checked today',
  9: 'What is the refund approval limit?',
};

// what a message plainly means, in English and Vietnamese, and the kinds a reader must give it
export const MEANING: readonly [number, string, string[]][] = [
  [30, 'I decided: refunds above 500 need a second approval', ['ruling']],
  [31, 'Tôi quyết định: hoàn tiền trên 500 phải có người duyệt lần hai', ['ruling']],
  [32, 'tell me who approves refunds', ['question']],
  [33, 'cho tôi hỏi ai duyệt hoàn tiền', ['question']],
  [34, 'tài khoản staging, mật khẩu là kho12345', ['secret']],
  [35, 'Also, the gift cards need the same check', ['follow-up']],
  [36, 'Please route this to the billing team', ['routing-hint']],
  [37, 'Chuyển cho bộ phận kế toán xử lý giúp', ['routing-hint']],
  [38, 'The weather is nice today', []],
];

export const world = (): World => ({
  rooms: [
    { id: ROOM, shape: 'group', adapter: 'rocketchat', scope: [PROJECT] },
    { id: DIRECT, shape: 'direct', adapter: 'rocketchat', scope: [PROJECT] },
  ],
  people: [
    { conversation: ROOM, participantId: 'ann', userId: ANN, externalKey: null, label: 'Ann' },
    { conversation: DIRECT, participantId: 'ann-dm', userId: ANN, externalKey: null, label: 'Ann' },
  ],
  messages: [
    ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({
      id: m(n),
      conversation: ROOM,
      seq: n,
      role: 'user' as const,
      content: text[n] ?? '',
      ...(n === 5 || n === 2 ? { authorUserId: ANN, authorLabel: 'Ann' } : {}),
      ...(n === 6 ? { authorKey: 'rc-bob', authorLabel: 'Bob' } : {}),
    })),
    ...MEANING.map(([n, content]) => ({ id: m(n), conversation: ROOM, seq: n - 10, role: 'user' as const, content })),
    { id: a(1), conversation: ROOM, seq: 10, role: 'assistant' as const, content: 'Is the export checked?' },
    { id: m(20), conversation: DIRECT, seq: 1, role: 'user' as const, content: 'private note about the export', authorUserId: ANN },
  ],
});

export function normalise(value: unknown): unknown {
  const seen = new Map<string, string>();
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') {
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) {
        if (v === ROOM || v === DIRECT || v === PROJECT || v === ANN || v.startsWith('00000001-') || v.startsWith('00000005-')) return v;
        if (!seen.has(v)) seen.set(v, `#${seen.size + 1}`);
        return seen.get(v);
      }
      if (/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(v)) return 'T';
      return v.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, (u) => String(walk(u)));
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value);
}

const must = <T>(o: TreeOutcome<T>): T => {
  if (!o.ok) throw new Error(`refused: ${o.refusals.map((r) => `${r.code} ${r.path}`).join(', ')}`);
  return o.value;
};
const codes = (o: TreeOutcome<unknown>) => (o.ok ? ['ok'] : o.refusals.map((r) => `${r.code} ${r.path}`));

export const ROOM_UNKNOWN = 'TREE_ROOM_UNKNOWN /conversation';
export const UNKNOWN_ROOM = UNKNOWN;
/** One well-formed call per door, so only the room is wrong. */
export const UNKNOWN_ROOM_CALLS: Record<TreeToolDoor, { payload?: unknown; askId?: string; node?: string }> = {
  analyse: { payload: { message: m(1) } },
  place: { payload: { message: m(1), acts: [{ act: 'open', kind: 'question', statement: 'Whether the refund fix ships today' }] } },
  ask: { payload: { person: ANN, subject: 'gift card policy', statement: 'How do gift cards refund?' } },
  sent: { payload: {}, askId: UNKNOWN },
  settle: { payload: { state: 'withdrawn' }, askId: UNKNOWN },
  decision: { payload: { decidedBy: ANN, subject: 'refund approval limit', statement: 'Refunds above five hundred need a second approver', evidence: [m(5)] } },
  branch: { payload: { message: m(1) } },
  precedents: { payload: { kind: 'approval rule' } },
  nodes: { payload: {} },
  asks: {},
  decisions: {},
  unplaced: {},
  archive: { payload: { marked: true }, node: UNKNOWN },
};

export type Factory = (w: World) => Promise<{ port: TreePort; close: () => void; tools?: ReturnType<typeof createToolset> }>;

export function runContract(name: string, factory: Factory): void {
  describe(`argument-tree contract: ${name}`, () => {
    async function open() {
      const sink = await factory(world());
      const tools = sink.tools ?? createToolset(sink.port);
      const call: TreeCall = { conversation: ROOM, actor: 'agent' };
      const tool = (door: Parameters<typeof tools.call>[1]['door'], payload?: unknown, extra: { askId?: string; node?: string } = {}) =>
        tools.call(call, { door, payload, ...extra });
      return { ...sink, tools, call, tool };
    }

    it('BC-1 analyses a message by what the tree can check, the same on every sink', async () => {
      const { tool, close } = await open();
      must(await tool('place', { message: m(5), acts: [{ act: 'open', kind: 'decision', statement: 'Refunds above five hundred need a second approver', fields: { refund: 500 } }] }));
      const root = (must(await tool('branch', { message: m(5) })) as { path: { id: string }[] }).path[0]?.id;
      must(
        await tool('decision', {
          decidedBy: ANN,
          subject: 'refund approval limit',
          statement: 'Refunds above five hundred need a second approver',
          evidence: [m(5)],
          node: root,
        }),
      );
      must(await tool('place', { message: m(2), acts: [{ act: 'attach', node: root, kind: 'fact', statement: 'Ann conditions shipping on the export check' }] }));
      const kinds = async (n: number) => (must(await tool('analyse', { message: m(n) })) as { kinds: string[] }).kinds;
      expect(await kinds(4)).toEqual(['secret']);
      expect(await kinds(1)).toEqual(['question']);
      expect(await kinds(2)).toEqual(['follow-up']);
      expect(await kinds(6)).toEqual(['question']);
      expect(await kinds(9)).toEqual(['ruling', 'question']);
      expect(await kinds(7)).toEqual([]);
      const secret = must(await tool('analyse', { message: m(4) }));
      expect(JSON.stringify(secret)).not.toContain('hunter2');
      expect((secret as { signals: { secrets: string[] } }).signals.secrets).toEqual(['labelled-secret']);
      expect(codes(await tool('analyse', { message: UNKNOWN }))).toEqual(['TREE_MESSAGE_UNKNOWN /message']);
      must(await tool('place', { message: m(3), acts: [{ act: 'open', kind: 'wait', statement: 'Invoice export checked, ship today' }] }));
      const routed = must(await tool('analyse', { message: m(8) })) as { kinds: string[]; signals: { routeTo: { statement: string }[] } };
      expect(routed.kinds).toContain('routing-hint');
      expect(routed.signals.routeTo.map((r) => r.statement)).toEqual(['Invoice export checked, ship today']);
      close();
    });

    it('BC-1 says what a message is by its meaning, in English and in Vietnamese, the same on every sink', async () => {
      const { tool, close } = await open();
      for (const [n, content, kinds] of MEANING) {
        const got = must(await tool('analyse', { message: m(n) })) as { kinds: string[] };
        expect({ content, kinds: got.kinds }).toEqual({ content, kinds });
      }
      const secret = must(await tool('analyse', { message: m(34) }));
      expect(JSON.stringify(secret)).not.toContain('kho12345');
      close();
    });

    it('BC-2 places by meaning: roots, details, waits, and refusals by name', async () => {
      const { tool, close } = await open();
      const first = must(await tool('place', { message: m(1), acts: [{ act: 'open', kind: 'question', statement: 'Whether the refund fix ships today', fields: { issue: 'ISS-1' } }] })) as { placed: { node: { id: string } }[] };
      const root = first.placed[0]?.node.id as string;
      must(await tool('place', { message: m(2), acts: [{ act: 'attach', node: root, kind: 'proposal', statement: 'Ship once the invoice export is checked' }] }));
      const wait = must(await tool('place', { message: m(3), acts: [{ act: 'open', kind: 'wait', statement: 'Legal owes the refund policy wording' }, { act: 'reparent', node: root, parent: null }] }));
      const { nodes } = must(await tool('nodes', {})) as { nodes: unknown[] };
      await expect(JSON.stringify(normalise(nodes), null, 2)).toMatchFileSnapshot(expected('bc2-nodes.json'));
      await expect(JSON.stringify(normalise(wait), null, 2)).toMatchFileSnapshot(expected('bc2-two-act-placement.json'));
      expect(codes(await tool('place', { message: m(7), acts: [{ act: 'open', kind: 'fact', statement: text[7] }] }))).toEqual(['TREE_STATEMENT_COPIES_MESSAGE /acts/0/statement']);
      expect(codes(await tool('place', { message: m(7), acts: [{ act: 'attach', node: UNKNOWN, kind: 'fact', statement: 'an unrelated aside' }] }))).toEqual(['TREE_NODE_UNKNOWN /acts/0/node']);
      expect(codes(await tool('place', { message: m(1), acts: [{ act: 'open', kind: 'fact', statement: 'a different reading' }] }))).toEqual(['TREE_PLACEMENT_REVISION_TAKEN /revision']);
      expect(codes(await tool('place', { message: a(1), acts: [{ act: 'open', kind: 'fact', statement: 'an assistant message' }] }))).toEqual(['TREE_MESSAGE_UNKNOWN /message']);
      expect(codes(await tool('place', { message: m(7), acts: [{ act: 'reparent', node: root, parent: root }] }))).toEqual(['TREE_PARENT_CYCLE /acts/0/parent']);
      expect(codes(await tool('place', { message: m(7), acts: [{ act: 'open', kind: 'fact', statement: 'the refund fix again', fields: { issue: 'iss-1' } }] }))).toEqual(['TREE_ROOT_SUBJECT_HELD /acts/0/fields']);
      const again = must(await tool('place', { message: m(1), acts: [{ act: 'open', kind: 'question', statement: 'Whether the refund fix ships today', fields: { issue: 'ISS-1' } }] })) as { already: boolean };
      expect(again.already).toBe(true);
      expect((must(await tool('nodes', {})) as { nodes: unknown[] }).nodes.length).toBe(nodes.length);
      const before = JSON.stringify(normalise(must(await tool('nodes', { state: ['open', 'waiting', 'closed'] }))));
      expect(codes(await tool('place', { message: m(7), acts: [{ act: 'open', kind: 'fact', statement: 'a good first act' }, { act: 'close', node: UNKNOWN, state: 'closed' }] }))).toEqual(['TREE_NODE_UNKNOWN /acts/1/node']);
      expect(JSON.stringify(normalise(must(await tool('nodes', { state: ['open', 'waiting', 'closed'] }))))).toBe(before);
      must(await tool('place', { message: m(7), acts: [{ act: 'close', node: root, state: 'closed' }] }));
      expect(codes(await tool('place', { message: m(8), acts: [{ act: 'update', node: root, statement: 'a late rewording of it' }] }))).toEqual(['TREE_NODE_CLOSED /acts/0/node']);
      close();
    });

    it('BC-3 returns a message\'s context: its path, details, standing decisions and open waits', async () => {
      const { tool, close } = await open();
      const root = ((must(await tool('place', { message: m(1), acts: [{ act: 'open', kind: 'question', statement: 'Whether the refund fix ships today' }] })) as { placed: { node: { id: string } }[] }).placed[0]?.node.id) as string;
      must(await tool('place', { message: m(2), acts: [{ act: 'attach', node: root, kind: 'proposal', statement: 'Ship once the invoice export is checked' }] }));
      must(await tool('ask', { person: ANN, subject: 'export checker', statement: 'Who runs the export check?', node: root }));
      must(await tool('decision', { decidedBy: ANN, subject: 'ship gate', statement: 'Nothing ships before the export check', evidence: [m(2)], node: root }));
      const branch = must(await tool('branch', { message: m(2) })) as { path: unknown[]; openAsks: unknown[]; decisions: unknown[]; message: { placed: boolean } };
      expect(branch.message.placed).toBe(true);
      expect(branch.path).toHaveLength(2);
      expect(branch.openAsks).toHaveLength(1);
      expect(branch.decisions).toHaveLength(1);
      await expect(JSON.stringify(normalise(branch), null, 2)).toMatchFileSnapshot(expected('bc3-context.json'));
      expect(codes(await tool('decision', { decidedBy: ANN, subject: 'another gate', statement: 'Nothing ships on a Friday either' }))).toEqual(['TREE_DECISION_SOURCE_MISSING /evidence']);
      const unplaced = must(await tool('branch', { message: m(7) })) as { path: unknown[]; message: { placed: boolean } };
      expect(unplaced.message.placed).toBe(false);
      expect(unplaced.path).toEqual([]);
      expect(codes(await tool('branch', { message: UNKNOWN }))).toEqual(['TREE_MESSAGE_UNKNOWN /message']);
      expect(codes(await tool('branch', { node: UNKNOWN }))).toEqual(['TREE_NODE_UNKNOWN /node']);
      expect(codes(await tool('branch', {}))).toEqual(['SUPPORT_REFUSED /body']);
      expect((must(await tool('unplaced', {})) as { messages: { id: string }[] }).messages.map((x) => x.id)).toEqual([m(3), m(4), m(5), m(6), m(7), m(8), m(9), ...MEANING.map(([n]) => m(n))]);
      close();
    });

    it('BC-4 records and reads decisions and asks: who, on what evidence, what is still owed', async () => {
      const { tool, close } = await open();
      const dec = must(await tool('decision', { decidedBy: ANN, subject: 'refund approval limit', kind: 'approval rule', statement: 'Refunds above five hundred need a second approver', evidence: [m(5)] })) as { id: string; already: boolean };
      expect(dec.already).toBe(false);
      await expect(JSON.stringify(normalise(dec), null, 2)).toMatchFileSnapshot(expected('bc4-decision.json'));
      expect((must(await tool('decision', { decidedBy: ANN, subject: 'refund approval limit', kind: 'approval rule', statement: 'Refunds above five hundred need a second approver', evidence: [m(5)] })) as { already: boolean }).already).toBe(true);
      expect(codes(await tool('decision', { decidedBy: ANN, subject: 'refund approval limit', statement: 'Refunds above a thousand need a second approver', evidence: [m(5)] }))).toEqual(['TREE_DECISION_REPLACES_MISSING /replaces']);
      expect(codes(await tool('decision', { decidedBy: 'rc-bob', subject: 'refund approval limit', statement: 'Refunds need no second approver at all', evidence: [m(6)], replaces: dec.id }))).toEqual(['TREE_DECISION_NOT_YOURS /decidedBy']);
      expect(codes(await tool('decision', { decidedBy: ANN, subject: 'gift card policy', statement: 'Gift cards refund as credit only', evidence: [m(6)] }))).toEqual(['TREE_DECISION_EVIDENCE_INVALID /evidence/0']);
      expect(codes(await tool('decision', { decidedBy: 'nobody', subject: 'gift card policy', statement: 'Gift cards refund as credit only', evidence: [m(5)] })).join()).toContain('TREE_PERSON_UNKNOWN /decidedBy');
      const read = must(await tool('decisions')) as { subject: string; decidedBy: string }[];
      expect(read.map((d) => d.subject)).toEqual(['refund approval limit']);
      expect(codes(await tool('ask', { person: ANN, subject: 'refund approval limit', statement: 'Is the limit still five hundred?' }))).toEqual(['TREE_ASK_DECIDED /subject']);
      const ask = must(await tool('ask', { person: ANN, subject: 'gift card policy', statement: 'How do gift cards refund?' })) as { id: string; state: string };
      expect(ask.state).toBe('reserved');
      expect(codes(await tool('ask', { person: ANN, subject: 'gift card policy', statement: 'How do gift cards refund, again?' }))).toEqual(['TREE_ASK_OUTSTANDING /person']);
      expect((must(await tool('asks')) as unknown[]).length).toBe(1);
      expect((must(await tool('sent', { message: a(1) }, { askId: ask.id })) as { state: string }).state).toBe('sent');
      expect(codes(await tool('sent', { message: m(1) }, { askId: ask.id })).join()).toBe('ok');
      const settled = must(await tool('settle', { state: 'answered', message: m(5) }, { askId: ask.id })) as { state: string };
      expect(settled.state).toBe('answered');
      expect(codes(await tool('settle', { state: 'withdrawn' }, { askId: ask.id }))).toEqual(['TREE_ASK_SETTLED /askId']);
      expect(codes(await tool('settle', { state: 'withdrawn' }, { askId: UNKNOWN }))).toEqual(['TREE_ASK_UNKNOWN /askId']);
      expect((must(await tool('asks')) as unknown[]).length).toBe(0);
      const pre = must(await tool('precedents', { kind: 'Approval rule' })) as { precedents: { subject: string; matchedOn: string[] }[] };
      expect(pre.precedents.map((p) => [p.subject, p.matchedOn])).toEqual([['refund approval limit', ['kind']]]);
      const root = ((must(await tool('place', { message: m(1), acts: [{ act: 'open', kind: 'question', statement: 'Whether the refund fix ships today' }] })) as { placed: { node: { id: string } }[] }).placed[0]?.node.id) as string;
      const ask2 = must(await tool('ask', { person: ANN, subject: 'ship timing', statement: 'When does it ship?', node: root })) as { id: string };
      expect((must(await tool('nodes', { state: 'waiting' })) as { nodes: { id: string }[] }).nodes.length).toBe(1);
      expect(codes(await tool('archive', { marked: true }, { node: root }))).toEqual(['TREE_ARCHIVE_NOT_CLOSED /node']);
      must(await tool('settle', { state: 'expired' }, { askId: ask2.id }));
      expect((must(await tool('nodes', { state: 'waiting' })) as { nodes: unknown[] }).nodes.length).toBe(0);
      must(await tool('decision', { decidedBy: ANN, subject: 'ship timing', statement: 'It ships after the export check', evidence: [m(2)], node: root }));
      expect(codes(await tool('place', { message: m(7), acts: [{ act: 'close', node: root, state: 'closed' }] }))).toEqual(['TREE_DECISION_HOLDS /acts/0/node']);
      expect(codes(await tool('decision', { decidedBy: `user:${ANN}`, subject: 'printed key rule', statement: 'A decision may name its person by the printed key', evidence: [m(2)] }))).toEqual(['ok']);
      close();
    });

    it('BC-5 the doors refuse a body of another shape by name, and a private room is read apart', async () => {
      const { tool, tools, close } = await open();
      expect(codes(await tool('place', { message: 'not-a-uuid', acts: [] })).join()).toContain('SUPPORT_REFUSED /body/message');
      expect(codes(await tool('sent', {}))).toEqual(['SUPPORT_REFUSED /ask']);
      expect(codes(await tool('archive', { marked: true }))).toEqual(['SUPPORT_REFUSED /node']);
      expect(codes(await tool('place', { message: m(1), acts: [{ act: 'open', kind: 'bogus', statement: 'a statement' }] })).join()).toContain('SUPPORT_REFUSED /body/acts/0');
      const dm: TreeCall = { conversation: DIRECT, actor: 'agent' };
      must(await tools.call(dm, { door: 'place', payload: { message: m(20), acts: [{ act: 'open', kind: 'fact', statement: 'Ann has a note on the export' }] } }));
      expect(((must(await tool('nodes', {})) as { nodes: unknown[] }).nodes.length)).toBe(0);
      expect(((must(await tools.call(dm, { door: 'nodes', payload: {} })) as { nodes: unknown[] }).nodes.length)).toBe(1);
      close();
    });

    it('BC-5 a room that does not exist is refused alike at every door', async () => {
      const { tools, close } = await open();
      const gone: TreeCall = { conversation: UNKNOWN, actor: 'agent' };
      const answers: Record<string, string[]> = {};
      for (const [door, input] of Object.entries(UNKNOWN_ROOM_CALLS)) answers[door] = codes(await tools.call(gone, { door, ...input } as never));
      expect(answers).toEqual(Object.fromEntries(TREE_TOOL_DOORS.map((d) => [d, [ROOM_UNKNOWN]])));
      close();
    });
  });
}
