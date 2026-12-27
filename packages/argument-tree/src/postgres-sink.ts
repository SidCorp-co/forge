// A thin wrapper over core's tree functions handed in, because the package never imports core.

import type {
  ArchiveRequest,
  PlaceRequest,
  PlaceView,
  RecordDecisionRequest,
  ReserveAskRequest,
  SentAskRequest,
  SettleAskRequest,
  TreeAskView,
  TreeBranchView,
  TreeDecisionView,
  TreeNodesView,
  TreeNodeView,
  TreePrecedentsView,
  UnplacedView,
} from '@forge/contracts/conversation-tree';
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

export interface PostgresTreeService {
  channelOf(conversationId: string): Promise<TreeViewer | null>;
  placeMessage(actor: string, conversationId: string, req: PlaceRequest): Promise<TreeOutcome<PlaceView>>;
  reserveAsk(actor: string, conversationId: string, req: ReserveAskRequest): Promise<TreeOutcome<TreeAskView>>;
  markAskSent(conversationId: string, askId: string, req: SentAskRequest): Promise<TreeOutcome<TreeAskView>>;
  settleAsk(conversationId: string, askId: string, req: SettleAskRequest): Promise<TreeOutcome<TreeAskView>>;
  recordDecision(
    actor: string,
    conversationId: string,
    req: RecordDecisionRequest,
  ): Promise<TreeOutcome<DecisionRecorded>>;
  markArchive(conversationId: string, nodeId: string, req: ArchiveRequest): Promise<TreeOutcome<TreeNodeView>>;
  readNodePage(viewer: TreeViewer, q: NodesQuery): Promise<TreeNodesView>;
  readOpenAsks(viewer: TreeViewer): Promise<TreeAskView[]>;
  readEffectiveDecisions(viewer: TreeViewer): Promise<TreeDecisionView[]>;
  readUnplaced(viewer: TreeViewer): Promise<UnplacedView>;
  readBranch(
    viewer: TreeViewer,
    by: BranchBy,
    opts: { archived?: 'include' | undefined },
  ): Promise<TreeOutcome<TreeBranchView>>;
  readPrecedents(viewer: TreeViewer, q: PrecedentsQuery): Promise<TreeOutcome<TreePrecedentsView>>;
}

export function createPostgresSink(service: PostgresTreeService): TreePort {
  const viewing = async <T>(
    call: TreeCall,
    read: (viewer: TreeViewer) => Promise<TreeOutcome<T>>,
  ): Promise<TreeOutcome<T>> => {
    const viewer = await service.channelOf(call.conversation);
    if (!viewer) {
      return refuse('TREE_NODE_UNKNOWN', '/conversation', `conversation ${call.conversation} does not exist`);
    }
    return read(viewer);
  };
  const listed = <T>(call: TreeCall, read: (viewer: TreeViewer) => Promise<T>) =>
    viewing(call, async (v) => ({ ok: true as const, value: await read(v) }));
  return {
    place: (c, req) => service.placeMessage(c.actor, c.conversation, req),
    reserveAsk: (c, req) => service.reserveAsk(c.actor, c.conversation, req),
    markAskSent: (c, id, req) => service.markAskSent(c.conversation, id, req),
    settleAsk: (c, id, req) => service.settleAsk(c.conversation, id, req),
    recordDecision: (c, req) => service.recordDecision(c.actor, c.conversation, req),
    markArchive: (c, node, req) => service.markArchive(c.conversation, node, req),
    readNodes: (c, q) => listed(c, (v) => service.readNodePage(v, q)),
    readOpenAsks: (c) => listed(c, (v) => service.readOpenAsks(v)),
    readDecisions: (c) => listed(c, (v) => service.readEffectiveDecisions(v)),
    readUnplaced: (c) => listed(c, (v) => service.readUnplaced(v)),
    readBranch: (c, by, opts = {}) => viewing(c, (v) => service.readBranch(v, by, opts)),
    readPrecedents: (c, q) => viewing(c, (v) => service.readPrecedents(v, q)),
  };
}
