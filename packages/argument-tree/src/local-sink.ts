// The local sink: the same doors as core's tree on a SQLite file of the agent's own box. It restates
// the operations of tree-service.ts, tree-ledgers.ts and tree-read.ts over `DocStore`, calling the
// pure rules (`rules.ts`) and raising core's refusal codes with core's wording, so a refusal reads
// the same whichever store is configured. The room, its people and its messages are not Forge's
// conversation tables here: the host (the agent) admits them through `addRoom`, `addPerson` and
// `addMessage`, and the sink keeps the rest.

import {
  type ArchiveRequest,
  type PlaceRequest,
  type PlaceView,
  type RecordDecisionRequest,
  type ReserveAskRequest,
  type SentAskRequest,
  type SettleAskRequest,
  TREE_LIMITS,
  type TreeAskState,
  type TreeAskView,
  type TreeBranchView,
  type TreeDecisionBasis,
  type TreeDecisionView,
  type TreeFields,
  type TreeNodeKind,
  type TreeNodeState,
  type TreeNodesView,
  type TreeNodeView,
  type TreePlaceAct,
  type TreePlaceActRequest,
  type TreePrecedentsView,
  type TreeRefusal,
  type TreeVisibility,
  type UnplacedView,
} from '@forge/contracts/conversation-tree';
import { randomUUID } from 'node:crypto';
import { DocStore } from './doc-store.js';
import {
  type BranchBy,
  type DecisionRecorded,
  type NodesQuery,
  type PrecedentsQuery,
  refuse,
  type TreeCall,
  type TreeOutcome,
  type TreePort,
  type TreeViewer,
} from './port.js';
import {
  fieldsRefusal,
  fingerprintOf,
  isArchived,
  isEnded,
  keyOf,
  mayReplaceDecision,
  namesPerson,
  personKeyOf,
  projectRefusalDetail,
  type PrecedentMatch,
  precedentMatchOf,
  precedentRank,
  replacementRefusal,
  rootSubjectRefusal,
  statementCopiesRefusal,
  visibilityOfShape,
} from './rules.js';

/** What the host tells the sink about a room (core: the `conversations` row and its handles). */
export interface LocalRoom {
  id: string;
  /** `direct` rooms are private to themselves; any other shape is a group. */
  shape: string;
  adapter: string;
  /** The projects the room is about. */
  scope: string[];
  /** For a room about several projects, the one its thread is placed under (core: the latest window). */
  placed?: string | null;
  /** Other threads of the same chat room, whose points `place` and `branch` may name. */
  siblings?: string[];
}

export interface LocalPerson {
  conversation: string;
  participantId: string;
  userId: string | null;
  externalKey: string | null;
  label: string | null;
}

export interface LocalMessage {
  id: string;
  conversation: string;
  seq: number;
  role: 'user' | 'assistant';
  content: string;
  authorUserId?: string | null;
  authorKey?: string | null;
  authorLabel?: string | null;
  createdAt?: string;
}

export interface LocalSinkOptions {
  /** A file path, or `:memory:`. */
  path: string;
  /** Whether a user administers a project (core: `can(actor, 'project.admin', project)`). */
  isProjectAdmin?: (userId: string, projectId: string) => boolean;
  now?: () => Date;
  newId?: () => string;
}

export interface LocalSink extends TreePort {
  addRoom(room: LocalRoom): void;
  addPerson(person: LocalPerson): void;
  addMessage(message: LocalMessage): void;
  close(): void;
}

interface NodeDoc {
  id: string;
  conversationId: string;
  projectId: string | null;
  kind: TreeNodeKind;
  state: TreeNodeState;
  statement: string;
  fields: TreeFields;
  parentId: string | null;
  visibility: TreeVisibility;
  bornMessageId: string;
  lastTouchedAt: string;
  closedAt: string | null;
  archiveMarkedAt: string | null;
  createdAt: string;
}
interface PlacementDoc {
  id: string;
  conversationId: string;
  messageId: string;
  revision: number;
  ord: number;
  act: TreePlaceAct;
  nodeId: string;
  fingerprint: string;
}
interface AskDoc {
  id: string;
  conversationId: string;
  projectId: string;
  personKey: string;
  personLabel: string | null;
  subject: string;
  subjectKey: string;
  statement: string;
  nodeId: string | null;
  state: TreeAskState;
  visibility: TreeVisibility;
  reservedAt: string;
  sentAt: string | null;
  settledAt: string | null;
}
interface DecisionDoc {
  id: string;
  conversationId: string;
  projectId: string;
  scope: string;
  scopeKey: string;
  subject: string;
  subjectKey: string;
  kind: string | null;
  kindKey: string | null;
  statement: string;
  conditions: string | null;
  basis: TreeDecisionBasis;
  decidedByKey: string;
  decidedByLabel: string | null;
  decidedByUserId: string | null;
  evidence: string[];
  sourceMessageId: string | null;
  saidAt: string | null;
  nodeId: string | null;
  state: 'effective' | 'superseded';
  visibility: TreeVisibility;
  supersededBy: string | null;
  createdAt: string;
}

const OUTSTANDING: readonly TreeAskState[] = ['reserved', 'sent'];
const ABORTED = Symbol('treeAbort');

const treeAbort = (refusals: TreeRefusal[]): Error =>
  Object.assign(new Error(refusals.map((r) => r.code).join(',')), { [ABORTED]: refusals });
const abort = (code: TreeRefusal['code'], path: string, detail: string): never => {
  throw treeAbort([{ code, path, detail }]);
};
const abortedRefusals = (err: unknown): TreeRefusal[] | null =>
  err instanceof Error ? ((err as { [ABORTED]?: TreeRefusal[] })[ABORTED] ?? null) : null;

export function createLocalSink(opts: LocalSinkOptions): LocalSink {
  const store = new DocStore(opts.path);
  const now = opts.now ?? (() => new Date());
  const newId = opts.newId ?? randomUUID;
  const isAdmin = opts.isProjectAdmin ?? (() => false);
  const at = () => now().toISOString();
  const date = (iso: string) => new Date(iso);

  const run = <T>(fn: () => TreeOutcome<T>): TreeOutcome<T> => {
    try {
      return store.transaction(fn);
    } catch (err) {
      const refusals = abortedRefusals(err);
      if (refusals) return { ok: false, refusals };
      throw err;
    }
  };
  const ok = <T>(value: T): TreeOutcome<T> => ({ ok: true, value });

  const messages = () => store.all<LocalMessage>('message');

  function viewerOf(conversation: string): TreeViewer | null {
    const room = store.get<LocalRoom>('room', conversation);
    if (!room) return null;
    return {
      id: room.id,
      shape: room.shape,
      adapter: room.adapter,
      visibility: visibilityOfShape(room.shape),
      scope: [...room.scope].sort(),
      placed: room.scope.length === 1 ? (room.scope[0] ?? null) : (room.placed ?? null),
      siblings: [...(room.siblings ?? [])].sort(),
    };
  }
  const messageOf = (conversation: string, id: string): LocalMessage | null => {
    const m = store.get<LocalMessage>('message', id);
    return m && m.conversation === conversation ? m : null;
  };

  // ---- views ---------------------------------------------------------------------------------
  const nodeView = (n: NodeDoc): TreeNodeView => ({
    id: n.id,
    conversation: n.conversationId,
    project: n.projectId,
    kind: n.kind,
    state: n.state,
    statement: n.statement,
    fields: n.fields,
    parent: n.parentId,
    visibility: n.visibility,
    bornMessage: n.bornMessageId,
    lastTouchedAt: n.lastTouchedAt,
    createdAt: n.createdAt,
    archiveMarkedAt: n.archiveMarkedAt,
    archived: archivedNow(n),
  });
  const archivedNow = (n: NodeDoc): boolean =>
    isArchived(
      {
        state: n.state,
        archiveMarkedAt: n.archiveMarkedAt ? date(n.archiveMarkedAt) : null,
        lastTouchedAt: date(n.lastTouchedAt),
      },
      now(),
    );
  const askView = (a: AskDoc): TreeAskView => ({
    id: a.id,
    conversation: a.conversationId,
    project: a.projectId,
    person: a.personKey,
    personLabel: a.personLabel,
    subject: a.subject,
    statement: a.statement,
    node: a.nodeId,
    state: a.state,
    visibility: a.visibility,
    reservedAt: a.reservedAt,
    sentAt: a.sentAt,
    settledAt: a.settledAt,
  });
  const decisionView = (d: DecisionDoc): TreeDecisionView => ({
    id: d.id,
    conversation: d.conversationId,
    project: d.projectId,
    scope: d.scope,
    subject: d.subject,
    statement: d.statement,
    conditions: d.conditions,
    decidedBy: d.decidedByKey,
    decidedByLabel: d.decidedByLabel,
    kind: d.kind,
    basis: d.basis,
    evidence: d.evidence,
    node: d.nodeId,
    state: d.state,
    visibility: d.visibility,
    supersededBy: d.supersededBy,
    decidedAt: d.saidAt ?? d.createdAt,
    recordedAt: d.createdAt,
    sourceMessage: d.sourceMessageId ?? null,
    saidAt: d.saidAt ?? null,
  });

  // ---- people, scope, visibility -------------------------------------------------------------
  interface RoomPerson {
    participantId: string;
    userId: string | null;
    externalKey: string | null;
    label: string | null;
    key: string;
  }
  function peopleOf(viewer: TreeViewer): RoomPerson[] {
    const listed = store
      .all<LocalPerson>('person')
      .filter((p) => p.conversation === viewer.id)
      .map((p) => ({ participantId: p.participantId, userId: p.userId, externalKey: p.externalKey, label: p.label }));
    const known = new Set(listed.map((p) => p.externalKey));
    const writers = new Map<string, LocalMessage>();
    for (const m of messages()) {
      if (m.conversation !== viewer.id || m.role !== 'user' || m.authorUserId || !m.authorKey) continue;
      const held = writers.get(m.authorKey);
      if (!held || m.seq > held.seq) writers.set(m.authorKey, m);
    }
    const all = [...listed];
    for (const [key, m] of [...writers].sort(([a], [b]) => (a < b ? -1 : 1))) {
      if (!known.has(key)) all.push({ participantId: key, userId: null, externalKey: key, label: m.authorLabel ?? null });
    }
    return all.flatMap((p) => {
      const key = personKeyOf({ userId: p.userId, externalKey: p.externalKey, adapter: viewer.adapter });
      return key ? [{ ...p, key }] : [];
    });
  }
  function resolvePerson(viewer: TreeViewer, named: string, path: string): { person: RoomPerson } | { refusal: TreeRefusal } {
    const people = peopleOf(viewer);
    const found = people.find((p) => namesPerson(p, named));
    if (found) return { person: found };
    const held = people.map((p) => `${p.label ?? 'unnamed'} (${p.key})`).join(', ');
    return {
      refusal: {
        code: 'TREE_PERSON_UNKNOWN',
        path,
        detail: `${named} is no live person of this room: name one by participant id, user id, external key or the printed key (\`user:<id>\`, \`ext:<adapter>:<id>\`) the decisions read shows; the room holds ${held || 'no people it records'}`,
      },
    };
  }
  function projectOf(viewer: TreeViewer, named: string | undefined, path: string): { project: string } | { refusal: TreeRefusal } {
    if (named) {
      if (viewer.scope.includes(named)) return { project: named };
      return {
        refusal: {
          code: 'TREE_PROJECT_INVALID',
          path,
          detail: projectRefusalDetail(viewer.scope, named, viewer.placed),
        },
      };
    }
    const [only] = viewer.scope;
    if (viewer.scope.length === 1 && only) return { project: only };
    return {
      refusal: {
        code: 'TREE_PROJECT_INVALID',
        path,
        detail: projectRefusalDetail(viewer.scope, undefined, viewer.placed),
      },
    };
  }
  const visibleIn = (
    viewer: TreeViewer,
    row: { conversationId: string; visibility: TreeVisibility },
    projectWide: boolean,
  ): boolean =>
    row.conversationId === viewer.id ||
    (viewer.shape !== 'direct' && row.visibility === 'group' && projectWide);
  const askWide = (a: AskDoc) => a.personKey.startsWith('user:');
  const decisionWide = (d: DecisionDoc) => d.decidedByUserId !== null;
  const when = (iso: string | null) => iso ?? 'unknown time';

  const nodes = () => store.all<NodeDoc>('node');
  const asks = () => store.all<AskDoc>('ask');
  const decisions = () => store.all<DecisionDoc>('decision');
  const placements = () => store.all<PlacementDoc>('placement');

  function nodeIn(viewer: TreeViewer, nodeId: string, path: string, siblings: boolean): NodeDoc {
    const n = store.get<NodeDoc>('node', nodeId);
    const rooms = siblings ? [viewer.id, ...viewer.siblings] : [viewer.id];
    if (!n || !rooms.includes(n.conversationId)) {
      return abort(
        'TREE_NODE_UNKNOWN',
        path,
        siblings
          ? `node ${nodeId} is no point of this room's tree or of another thread of its chat room: read the points with GET /api/conversations/${viewer.id}/tree/nodes (?across=room lists the other threads') and send one of those ids`
          : `node ${nodeId} is no point of this room's tree: read its points with GET /api/conversations/${viewer.id}/tree/nodes`,
      );
    }
    return n;
  }
  function holdsDecision(node: NodeDoc, path: string, what: string): void {
    if (node.state !== 'decided') return;
    const d = decisions().find((x) => x.nodeId === node.id && x.state === 'effective');
    abort(
      'TREE_DECISION_HOLDS',
      path,
      d
        ? `node ${node.id} stands on decision ${d.id}, made by ${d.decidedByLabel ?? d.decidedByKey} at ${d.saidAt ?? d.createdAt}; ${what} would contradict it. A later message does not replace a decision: only a new decision of ${d.decidedByLabel ?? d.decidedByKey} or a project administrator does, with POST /api/conversations/${node.conversationId}/tree/decisions on the same subject`
        : `node ${node.id} is decided; ${what} is refused`,
    );
  }
  function assertOpen(node: NodeDoc, path: string, what: string): void {
    if (node.state === 'closed' || node.state === 'dropped') {
      abort(
        'TREE_NODE_CLOSED',
        path,
        `node ${node.id} is ${node.state} (${node.closedAt ?? 'earlier'}): ${what} is refused. Open a new point, or attach this message as a detail of the closed one`,
      );
    }
  }
  function isAncestorOrSelf(target: string, from: string): boolean {
    const seen = new Set<string>();
    let cur: string | null = from;
    while (cur && !seen.has(cur)) {
      if (cur === target) return true;
      seen.add(cur);
      cur = store.get<NodeDoc>('node', cur)?.parentId ?? null;
    }
    return false;
  }
  const putNode = (n: NodeDoc) => store.put('node', n.id, n);
  const raise = (...r: (TreeRefusal | null)[]) => {
    const found = r.filter((x): x is TreeRefusal => x !== null);
    if (found.length > 0) throw treeAbort(found);
  };

  // ---- place ---------------------------------------------------------------------------------
  function applyAct(viewer: TreeViewer, message: LocalMessage, act: TreePlaceActRequest, path: string): NodeDoc {
    const t = at();
    switch (act.act) {
      case 'open': {
        raise(
          statementCopiesRefusal(act.statement, message.content, `${path}/statement`),
          fieldsRefusal(act.fields, message.content, `${path}/fields`),
        );
        let project: string | null = null;
        if (act.project) {
          const p = projectOf(viewer, act.project, `${path}/project`);
          if ('refusal' in p) throw treeAbort([p.refusal]);
          project = p.project;
        } else if (viewer.scope.length === 1) {
          project = viewer.scope[0] ?? null;
        }
        const row: NodeDoc = {
          id: newId(),
          conversationId: viewer.id,
          projectId: project,
          kind: act.kind,
          state: 'open',
          statement: act.statement,
          fields: act.fields ?? {},
          parentId: null,
          visibility: viewer.visibility,
          bornMessageId: message.id,
          lastTouchedAt: t,
          closedAt: null,
          archiveMarkedAt: null,
          createdAt: t,
        };
        putNode(row);
        assertRootSubject(viewer, row, null, `${path}/fields`);
        return row;
      }
      case 'attach': {
        raise(
          statementCopiesRefusal(act.statement, message.content, `${path}/statement`),
          fieldsRefusal(act.fields, message.content, `${path}/fields`),
        );
        const parent = nodeIn(viewer, act.node, `${path}/node`, true);
        const row: NodeDoc = {
          id: newId(),
          conversationId: viewer.id,
          projectId: parent.projectId,
          kind: act.kind,
          state: 'open',
          statement: act.statement,
          fields: act.fields ?? {},
          parentId: parent.id,
          visibility: viewer.visibility,
          bornMessageId: message.id,
          lastTouchedAt: t,
          closedAt: null,
          archiveMarkedAt: null,
          createdAt: t,
        };
        putNode(row);
        putNode({ ...parent, lastTouchedAt: t });
        return row;
      }
      case 'update': {
        raise(
          act.statement === undefined ? null : statementCopiesRefusal(act.statement, message.content, `${path}/statement`),
          fieldsRefusal(act.fields, message.content, `${path}/fields`),
        );
        const node = nodeIn(viewer, act.node, `${path}/node`, true);
        assertOpen(node, `${path}/node`, 'an update');
        holdsDecision(node, `${path}/node`, 'an update');
        const row: NodeDoc = {
          ...node,
          ...(act.kind ? { kind: act.kind } : {}),
          ...(act.statement ? { statement: act.statement } : {}),
          ...(act.fields ? { fields: { ...node.fields, ...act.fields } } : {}),
          lastTouchedAt: t,
        };
        putNode(row);
        assertRootSubject(viewer, row, node, `${path}/fields`);
        return row;
      }
      case 'close': {
        const node = nodeIn(viewer, act.node, `${path}/node`, true);
        assertOpen(node, `${path}/node`, 'closing it again');
        holdsDecision(node, `${path}/node`, 'closing it');
        const row: NodeDoc = { ...node, state: act.state, closedAt: t, lastTouchedAt: t };
        putNode(row);
        return row;
      }
      case 'reparent': {
        const node = nodeIn(viewer, act.node, `${path}/node`, true);
        if (act.parent !== null) {
          const parent = nodeIn(viewer, act.parent, `${path}/parent`, true);
          if (isAncestorOrSelf(node.id, parent.id)) {
            abort(
              'TREE_PARENT_CYCLE',
              `${path}/parent`,
              `node ${parent.id} is node ${node.id} or sits beneath it: a point cannot become a detail of its own detail. Name a point outside its branch, or null to make it a root`,
            );
          }
        }
        const row: NodeDoc = { ...node, parentId: act.parent, lastTouchedAt: t };
        putNode(row);
        if (node.parentId !== null) assertRootSubject(viewer, row, null, `${path}/parent`);
        return row;
      }
    }
  }

  function assertRootSubject(viewer: TreeViewer, node: NodeDoc, before: NodeDoc | null, path: string): void {
    if (node.parentId !== null || (node.state !== 'open' && node.state !== 'waiting')) return;
    const rooms = [viewer.id, ...viewer.siblings];
    const roots = nodes().filter(
      (n) => rooms.includes(n.conversationId) && (n.state === 'open' || n.state === 'waiting') && n.parentId === null,
    );
    const refusal = rootSubjectRefusal(node, before, roots, path);
    if (refusal) throw treeAbort([refusal]);
  }

  const unknownRoom = (conversation: string, code: TreeRefusal['code']) =>
    refuse(code, '/conversation', `conversation ${conversation} does not exist`);

  const place = (call: TreeCall, req: PlaceRequest): TreeOutcome<PlaceView> =>
    run<PlaceView>(() => {
      const viewer = viewerOf(call.conversation);
      if (!viewer) return unknownRoom(call.conversation, 'TREE_MESSAGE_UNKNOWN');
      const message = messageOf(call.conversation, req.message);
      if (message?.role !== 'user') {
        return refuse(
          'TREE_MESSAGE_UNKNOWN',
          '/message',
          `${req.message} is no inbound message of this room: send the transcript id of a message a person wrote here (the \`message\` of what you were handed), never the chat server's own id`,
        );
      }
      const fingerprint = fingerprintOf(req.acts);
      const held = placements()
        .filter((p) => p.conversationId === viewer.id && p.messageId === message.id && p.revision === req.revision)
        .sort((a, b) => a.ord - b.ord);
      if (held.length > 0) {
        if (held.every((h) => h.fingerprint === fingerprint)) {
          return ok({
            message: message.id,
            revision: req.revision,
            already: true,
            placed: held.flatMap((h) => {
              const n = store.get<NodeDoc>('node', h.nodeId);
              return n ? [{ act: h.act, node: nodeView(n) }] : [];
            }),
          });
        }
        return refuse(
          'TREE_PLACEMENT_REVISION_TAKEN',
          '/revision',
          `revision ${req.revision} of message ${message.id} was placed already as ${held.map((h) => `${h.act} on ${h.nodeId}`).join(', ')}, and this request says otherwise. Place the message again as revision ${req.revision + 1}, or send the same acts to read this one back`,
        );
      }
      const placed: { act: TreePlaceAct; node: NodeDoc }[] = [];
      for (const [ord, act] of req.acts.entries()) {
        const node = applyAct(viewer, message, act, `/acts/${ord}`);
        placed.push({ act: act.act, node });
        const id = newId();
        store.put('placement', id, {
          id,
          conversationId: viewer.id,
          messageId: message.id,
          revision: req.revision,
          ord,
          act: act.act,
          nodeId: node.id,
          fingerprint,
        } satisfies PlacementDoc);
      }
      return ok({
        message: message.id,
        revision: req.revision,
        already: false,
        placed: placed.map((p) => ({ act: p.act, node: nodeView(p.node) })),
      });
    });

  // ---- asks ----------------------------------------------------------------------------------
  function outstandingDetail(earlier: AskDoc, label: string | null, conversationId: string): string {
    const here = earlier.conversationId === conversationId;
    return `${label ?? 'this person'} holds an outstanding ask on "${earlier.subject}" in this project: ask ${earlier.id}, ${earlier.state === 'sent' ? `sent at ${when(earlier.sentAt)}` : `reserved at ${when(earlier.reservedAt)} and not yet sent`}, in ${here ? 'this room' : earlier.visibility === 'private' ? 'a one-to-one room' : 'another room of this project'}${here ? ` (${earlier.statement})` : ''}. Do not ask again: wait for the answer. If the earlier question is dead, settle it first with POST /api/conversations/${earlier.conversationId}/tree/asks/${earlier.id}/settle`;
  }
  const NO_POINT_HINT =
    '. An ask naming no `node` is checked against every ask this person holds in this room; to ask something else of them now, name the point it belongs to in `node`';

  const askIn = (conversation: string, askId: string): AskDoc => {
    const a = store.get<AskDoc>('ask', askId);
    if (!a || a.conversationId !== conversation) {
      return abort(
        'TREE_ASK_UNKNOWN',
        '/askId',
        `ask ${askId} was reserved in no room of this id: read this room's asks with GET /api/conversations/${conversation}/tree/asks`,
      );
    }
    return a;
  };

  const reserveAsk = (call: TreeCall, req: ReserveAskRequest): TreeOutcome<TreeAskView> =>
    run(() => {
      const viewer = viewerOf(call.conversation);
      if (!viewer) return unknownRoom(call.conversation, 'TREE_ASK_UNKNOWN');
      const project = projectOf(viewer, req.project, '/project');
      if ('refusal' in project) return { ok: false, refusals: [project.refusal] };
      const who = resolvePerson(viewer, req.person, '/person');
      if ('refusal' in who) return { ok: false, refusals: [who.refusal] };
      const subjectKey = keyOf(req.subject);
      const settledBy = decisions().find(
        (d) =>
          d.projectId === project.project &&
          d.state === 'effective' &&
          (d.subjectKey === subjectKey || (req.node ? d.nodeId === req.node : false)),
      );
      if (settledBy) {
        return refuse(
          'TREE_ASK_DECIDED',
          req.node && settledBy.nodeId === req.node ? '/node' : '/subject',
          `decision ${settledBy.id} already settles this: ${settledBy.decidedByLabel ?? settledBy.decidedByKey} decided "${settledBy.statement}" (${settledBy.subject}) on ${settledBy.saidAt ?? settledBy.createdAt}; act on it and ask nothing again. Only a person who disagrees replaces it, with POST /api/conversations/${call.conversation}/tree/decisions on the same subject`,
        );
      }
      const mine = asks().filter((a) => OUTSTANDING.includes(a.state) && a.personKey === who.person.key);
      if (req.node) {
        nodeIn(viewer, req.node, '/node', false);
        const onPoint = mine.find((a) => a.nodeId === req.node);
        if (onPoint) return refuse('TREE_ASK_OUTSTANDING', '/node', outstandingDetail(onPoint, who.person.label, call.conversation));
      }
      let nodeId = req.node ?? null;
      let bornOf: string | null = null;
      if (!nodeId) {
        const inRoom = mine.find((a) => a.conversationId === call.conversation);
        if (inRoom) {
          return refuse('TREE_ASK_OUTSTANDING', '/person', `${outstandingDetail(inRoom, who.person.label, call.conversation)}${NO_POINT_HINT}`);
        }
        const latest = messages()
          .filter((m) => m.conversation === call.conversation)
          .sort((a, b) => b.seq - a.seq)[0];
        bornOf = latest?.id ?? null;
      }
      const earlier = mine.find((a) => a.projectId === project.project && a.subjectKey === subjectKey);
      if (earlier) return refuse('TREE_ASK_OUTSTANDING', '/subject', outstandingDetail(earlier, who.person.label, call.conversation));
      const t = at();
      if (!nodeId && bornOf) {
        const point: NodeDoc = {
          id: newId(),
          conversationId: viewer.id,
          projectId: project.project,
          kind: 'wait',
          state: 'open',
          statement: req.subject,
          fields: {},
          parentId: null,
          visibility: viewer.visibility,
          bornMessageId: bornOf,
          lastTouchedAt: t,
          closedAt: null,
          archiveMarkedAt: null,
          createdAt: t,
        };
        putNode(point);
        nodeId = point.id;
      }
      const row: AskDoc = {
        id: newId(),
        conversationId: call.conversation,
        projectId: project.project,
        personKey: who.person.key,
        personLabel: who.person.label,
        subject: req.subject,
        subjectKey,
        statement: req.statement,
        nodeId,
        state: 'reserved',
        visibility: viewer.visibility,
        reservedAt: t,
        sentAt: null,
        settledAt: null,
      };
      store.put('ask', row.id, row);
      const waiting = nodeId ? store.get<NodeDoc>('node', nodeId) : null;
      if (waiting?.state === 'open') putNode({ ...waiting, state: 'waiting', lastTouchedAt: t });
      return ok(askView(row));
    });

  const markAskSent = (call: TreeCall, askId: string, req: SentAskRequest): TreeOutcome<TreeAskView> =>
    run(() => {
      const ask = askIn(call.conversation, askId);
      if (ask.state === 'sent') return ok(askView(ask));
      if (ask.state !== 'reserved') {
        return refuse(
          'TREE_ASK_SETTLED',
          '/askId',
          `ask ${ask.id} is ${ask.state} (${when(ask.settledAt)}) and was not sent: reserve a new slot to ask again`,
        );
      }
      if (req.message) {
        const m = messageOf(call.conversation, req.message);
        if (m?.role !== 'assistant') {
          return refuse(
            'TREE_MESSAGE_UNKNOWN',
            '/message',
            `${req.message} is no reply of yours in this room: name the transcript message that carried the question, or leave \`message\` out`,
          );
        }
      }
      const row: AskDoc = { ...ask, state: 'sent', sentAt: at() };
      store.put('ask', row.id, row);
      return ok(askView(row));
    });

  const settleAsk = (call: TreeCall, askId: string, req: SettleAskRequest): TreeOutcome<TreeAskView> =>
    run(() => {
      const ask = askIn(call.conversation, askId);
      if (ask.state !== 'reserved' && ask.state !== 'sent') {
        return refuse('TREE_ASK_SETTLED', '/askId', `ask ${ask.id} was settled as ${ask.state} at ${when(ask.settledAt)}`);
      }
      if (req.message && !messageOf(call.conversation, req.message)) {
        return refuse(
          'TREE_MESSAGE_UNKNOWN',
          '/message',
          `${req.message} is no message of this room: name the transcript message that answered, or leave \`message\` out`,
        );
      }
      const t = at();
      const row: AskDoc = { ...ask, state: req.state, settledAt: t };
      store.put('ask', row.id, row);
      const waiting = ask.nodeId ? store.get<NodeDoc>('node', ask.nodeId) : null;
      if (waiting?.state === 'waiting') putNode({ ...waiting, state: 'open', lastTouchedAt: t });
      return ok(askView(row));
    });

  // ---- decisions -----------------------------------------------------------------------------
  const recordDecision = (call: TreeCall, req: RecordDecisionRequest): TreeOutcome<DecisionRecorded> =>
    run<DecisionRecorded>(() => {
      const viewer = viewerOf(call.conversation);
      if (!viewer) return unknownRoom(call.conversation, 'TREE_NODE_UNKNOWN');
      const project = projectOf(viewer, req.project, '/project');
      if ('refusal' in project) return { ok: false, refusals: [project.refusal] };
      const who = resolvePerson(viewer, req.decidedBy, '/decidedBy');
      if ('refusal' in who) return { ok: false, refusals: [who.refusal] };
      const person = who.person;
      const evidence = [...new Set(req.evidence)];
      let source: { id: string; saidAt: string } | null = null;
      for (const [i, id] of evidence.entries()) {
        const m = messageOf(call.conversation, id);
        const byPerson =
          m &&
          m.role === 'user' &&
          ((m.authorUserId && m.authorUserId === person.userId) || (person.externalKey && m.authorKey === person.externalKey));
        if (!m || !byPerson) {
          return refuse(
            'TREE_DECISION_EVIDENCE_INVALID',
            `/evidence/${i}`,
            `${id} is ${m ? `a message ${m.role === 'user' ? 'another person wrote' : `of the ${m.role}`}` : 'no message of this room'}: a decision stands on the transcript messages the person who decided wrote, so name those of ${person.label ?? person.key}`,
          );
        }
        const copied = statementCopiesRefusal(req.statement, m.content, '/statement');
        if (copied) return { ok: false, refusals: [copied] };
        const saidAt = m.createdAt ?? '';
        if (!source || saidAt > source.saidAt) source = { id: m.id, saidAt };
      }
      if (!source) {
        return refuse(
          'TREE_DECISION_SOURCE_MISSING',
          '/evidence',
          `a decision of ${person.label ?? person.key} names the message they said it in: send its transcript id in \`evidence\` (GET /api/conversations/${call.conversation}/tree/message?externalId=<chat id> resolves a chat id). Its time is read from that message, never from when you record it`,
        );
      }
      const ruling = req.basis === 'stated' ? source : null;
      const node = req.node ? nodeIn(viewer, req.node, '/node', false) : null;
      const scope = req.scope ?? 'project';
      const scopeKey = keyOf(scope);
      const subjectKey = keyOf(req.subject);
      const standing = decisions().find(
        (d) => d.projectId === project.project && d.scopeKey === scopeKey && d.subjectKey === subjectKey && d.state === 'effective',
      );
      if (!standing) {
        const wrong = replacementRefusal(null, req);
        if (wrong) return { ok: false, refusals: [wrong] };
      }
      if (standing) {
        const same =
          standing.decidedByKey === person.key &&
          fingerprintOf([standing.statement, [...standing.evidence].sort()]) ===
            fingerprintOf([req.statement, [...evidence].sort()]);
        if (same) return ok({ ...decisionView(standing), already: true, replaced: null });
        const wrong = replacementRefusal(standing, req);
        if (wrong) return { ok: false, refusals: [wrong] };
        const admin = person.userId !== null && isAdmin(person.userId, project.project);
        if (!mayReplaceDecision({ standingDecidedByKey: standing.decidedByKey, newDecidedByKey: person.key, newDeciderIsProjectAdmin: admin })) {
          const own = standing.conversationId === call.conversation;
          return refuse(
            'TREE_DECISION_NOT_YOURS',
            '/decidedBy',
            `"${standing.subject}" was decided by ${standing.decidedByLabel ?? standing.decidedByKey} at ${when(standing.saidAt ?? standing.createdAt)}${own ? `: ${standing.statement}` : ''} (decision ${standing.id}), and ${person.label ?? person.key} is neither them nor an administrator of the project, so this does not replace it. The decision holds; a message that contradicts it is not a new decision. Ask the person who decided, or the project's owner`,
          );
        }
      }
      const t = at();
      const nodeId = node?.id ?? standing?.nodeId ?? null;
      const row: DecisionDoc = {
        id: newId(),
        conversationId: call.conversation,
        projectId: project.project,
        scope,
        scopeKey,
        subject: req.subject,
        subjectKey,
        kind: req.kind ?? null,
        kindKey: req.kind ? keyOf(req.kind) : null,
        statement: req.statement,
        conditions: req.conditions ?? null,
        basis: req.basis,
        decidedByKey: person.key,
        decidedByLabel: person.label,
        decidedByUserId: person.userId,
        evidence,
        sourceMessageId: ruling?.id ?? null,
        saidAt: ruling?.saidAt ?? null,
        nodeId,
        state: 'effective',
        visibility: viewer.visibility,
        supersededBy: null,
        createdAt: t,
      };
      if (standing) store.put('decision', standing.id, { ...standing, state: 'superseded', supersededBy: row.id });
      store.put('decision', row.id, row);
      if (standing?.nodeId && standing.nodeId !== nodeId) {
        const old = store.get<NodeDoc>('node', standing.nodeId);
        if (old) putNode({ ...old, state: 'closed', closedAt: t, lastTouchedAt: t });
      }
      const decided = nodeId ? store.get<NodeDoc>('node', nodeId) : null;
      if (decided) putNode({ ...decided, state: 'decided', lastTouchedAt: t });
      return ok({ ...decisionView(row), already: false, replaced: standing?.id ?? null });
    });

  const markArchive = (call: TreeCall, nodeId: string, req: ArchiveRequest): TreeOutcome<TreeNodeView> =>
    run(() => {
      const viewer = viewerOf(call.conversation);
      if (!viewer) return unknownRoom(call.conversation, 'TREE_NODE_UNKNOWN');
      const node = nodeIn(viewer, nodeId, '/node', false);
      if (req.marked) {
        if (!isEnded(node.state)) {
          return refuse(
            'TREE_ARCHIVE_NOT_CLOSED',
            '/node',
            `point ${node.id} is ${node.state}: only a closed or dropped point takes an archive marker. Close it with a place act first (its decision, if any, stands whatever becomes of the point)`,
          );
        }
        const waiting = asks().find((a) => a.nodeId === node.id && OUTSTANDING.includes(a.state));
        if (waiting) {
          return refuse(
            'TREE_ARCHIVE_ASK_WAITING',
            '/node',
            `ask ${waiting.id} (${waiting.state}, reserved ${when(waiting.reservedAt)}) still waits on a person at point ${node.id}: it is never archived while an ask waits. Settle the ask first if it is dead`,
          );
        }
      }
      const row: NodeDoc = { ...node, archiveMarkedAt: req.marked ? (node.archiveMarkedAt ?? at()) : null };
      putNode(row);
      return ok(nodeView(row));
    });

  // ---- reads ---------------------------------------------------------------------------------
  const withViewer = <T>(call: TreeCall, read: (v: TreeViewer) => TreeOutcome<T>): TreeOutcome<T> => {
    const viewer = viewerOf(call.conversation);
    return viewer ? read(viewer) : unknownRoom(call.conversation, 'TREE_NODE_UNKNOWN');
  };
  const inScope = (viewer: TreeViewer, projectId: string) => viewer.scope.includes(projectId);

  const openAsksOf = (v: TreeViewer): TreeAskView[] =>
    asks()
      .filter((a) => OUTSTANDING.includes(a.state) && inScope(v, a.projectId) && visibleIn(v, a, askWide(a)))
      .sort((a, b) => (a.reservedAt < b.reservedAt ? -1 : a.reservedAt > b.reservedAt ? 1 : 0))
      .slice(0, TREE_LIMITS.listMax)
      .map(askView);
  const effectiveOf = (v: TreeViewer): DecisionDoc[] =>
    decisions().filter((d) => d.state === 'effective' && inScope(v, d.projectId) && visibleIn(v, d, decisionWide(d)));

  const readNodes = (call: TreeCall, q: NodesQuery): TreeOutcome<TreeNodesView> =>
    withViewer(call, (v) => {
      const states: readonly TreeNodeState[] = q.states && q.states.length > 0 ? q.states : ['open', 'waiting'];
      const rooms = q.across === 'room' ? [v.id, ...v.siblings] : [v.id];
      const rows = nodes()
        .filter((n) => rooms.includes(n.conversationId) && states.includes(n.state))
        .filter((n) => (q.archived === 'include' ? true : q.archived === 'only' ? archivedNow(n) : !archivedNow(n)))
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
      const after = q.after ? nodes().find((n) => n.id === q.after && rooms.includes(n.conversationId)) : null;
      const rest =
        after === null
          ? rows
          : after === undefined
            ? []
            : rows.filter((n) => (n.createdAt.localeCompare(after.createdAt) || n.id.localeCompare(after.id)) > 0);
      const page = rest.slice(0, TREE_LIMITS.listMax).map(nodeView);
      const capped = rest.length > page.length;
      return ok({ nodes: page, capped, next: capped ? (page.at(-1)?.id ?? null) : null });
    });

  const readUnplaced = (call: TreeCall): TreeOutcome<UnplacedView> =>
    withViewer(call, (v) => {
      const placed = new Set(placements().map((p) => p.messageId));
      const rows = messages()
        .filter((m) => m.conversation === v.id && m.role === 'user' && !placed.has(m.id))
        .sort((a, b) => a.seq - b.seq)
        .slice(0, TREE_LIMITS.listMax);
      return ok({
        conversation: v.id,
        messages: rows.map((m) => ({ id: m.id, seq: m.seq, at: m.createdAt ?? '' })),
        limit: TREE_LIMITS.listMax,
        capped: rows.length >= TREE_LIMITS.listMax,
      });
    });

  const readBranch = (call: TreeCall, by: BranchBy, o: { archived?: 'include' | undefined } = {}): TreeOutcome<TreeBranchView> =>
    withViewer(call, (v) => {
      let message: { id: string; seq: number; content: string } | null = null;
      let nodeId: string | null = null;
      if ('message' in by) {
        const m = messageOf(v.id, by.message);
        if (!m || m.role !== 'user') {
          return refuse(
            'TREE_MESSAGE_UNKNOWN',
            '/message',
            `${by.message} is no inbound message of this room: send the transcript id of a message a person wrote here`,
          );
        }
        message = { id: m.id, seq: m.seq, content: m.content };
        const mine = placements().filter((p) => p.conversationId === v.id && p.messageId === m.id);
        mine.sort((a, b) => b.revision - a.revision || a.ord - b.ord);
        nodeId = mine[0]?.nodeId ?? null;
      } else {
        const n = store.get<NodeDoc>('node', by.node);
        if (!n || ![v.id, ...v.siblings].includes(n.conversationId)) {
          return refuse(
            'TREE_NODE_UNKNOWN',
            '/node',
            `${by.node} is no point of this room's tree or of another thread of its chat room: list its points with GET /api/conversations/${v.id}/tree/nodes`,
          );
        }
        nodeId = n.id;
      }
      const openAsks = openAsksOf(v);
      const effective = effectiveOf(v)
        .slice(0, TREE_LIMITS.listMax)
        .map(decisionView);
      const msg = message ? { ...message, placed: nodeId !== null } : null;
      if (!nodeId) {
        return ok({ message: msg, path: [], details: [], archivedLeftOut: 0, openAsks, decisions: effective });
      }
      const ids: string[] = [];
      for (let cur: string | null = nodeId; cur && !ids.includes(cur); ) {
        ids.unshift(cur);
        cur = store.get<NodeDoc>('node', cur)?.parentId ?? null;
      }
      const path = ids.flatMap((id) => {
        const n = store.get<NodeDoc>('node', id);
        return n ? [nodeView(n)] : [];
      });
      const details = nodes()
        .filter((n) => n.parentId === nodeId && n.closedAt === null)
        .slice(0, TREE_LIMITS.listMax)
        .map(nodeView);
      const shown = o.archived === 'include' ? details : details.filter((d) => !d.archived);
      return ok({ message: msg, path, details: shown, archivedLeftOut: details.length - shown.length, openAsks, decisions: effective });
    });

  const readPrecedents = (call: TreeCall, q: PrecedentsQuery): TreeOutcome<TreePrecedentsView> =>
    withViewer(call, (v) => {
      let personKey: string | undefined;
      if (q.person !== undefined) {
        const who = resolvePerson(v, q.person, '/person');
        if ('refusal' in who) return { ok: false, refusals: [who.refusal] };
        personKey = who.person.key;
      }
      if (q.project !== undefined && !v.scope.includes(q.project)) {
        return refuse(
          'TREE_PROJECT_INVALID',
          '/project',
          projectRefusalDetail(v.scope, q.project, v.placed),
        );
      }
      const scope = q.project ? [q.project] : v.scope;
      const rows = decisions()
        .filter((d) => d.state === 'effective' && scope.includes(d.projectId) && visibleIn(v, d, decisionWide(d)))
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
        .slice(0, 500);
      const hits = rows.flatMap((row) => {
        const matchedOn: PrecedentMatch[] = precedentMatchOf(row, { kind: q.kind, subject: q.subject, personKey });
        return matchedOn.length > 0 ? [{ row, matchedOn }] : [];
      });
      hits.sort((a, b) => precedentRank(b.matchedOn) - precedentRank(a.matchedOn));
      return ok({
        precedents: hits.slice(0, TREE_LIMITS.precedentsMax).map((h) => ({ ...decisionView(h.row), matchedOn: h.matchedOn })),
        alsoRead:
          "the owner's agreed precedents are the project's knowledge rules whose slug starts `precedent-`, and the cases it settles on its own are listed in `low-impact-cases`: search them with the person's words and the case's before you conclude none covers it",
      });
    });

  return {
    place: async (c, r) => place(c, r),
    reserveAsk: async (c, r) => reserveAsk(c, r),
    markAskSent: async (c, id, r) => markAskSent(c, id, r),
    settleAsk: async (c, id, r) => settleAsk(c, id, r),
    recordDecision: async (c, r) => recordDecision(c, r),
    markArchive: async (c, id, r) => markArchive(c, id, r),
    readNodes: async (c, q) => readNodes(c, q),
    readOpenAsks: async (c) => withViewer(c, (v) => ok(openAsksOf(v))),
    readDecisions: async (c) => withViewer(c, (v) => ok(effectiveOf(v).slice(0, TREE_LIMITS.listMax).map(decisionView))),
    readUnplaced: async (c) => readUnplaced(c),
    readBranch: async (c, by, o) => readBranch(c, by, o),
    readPrecedents: async (c, q) => readPrecedents(c, q),
    addRoom: (room) => store.put('room', room.id, room),
    addPerson: (p) => store.put('person', `${p.conversation}:${p.participantId}`, p),
    addMessage: (m) => store.put('message', m.id, { createdAt: at(), ...m }),
    close: () => store.close(),
  };
}
