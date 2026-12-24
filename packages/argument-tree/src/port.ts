// The ONE storage port of the argument tree (ISS-2141, REQ-144 BC-5). Every operation is one door of
// core's conversation tree (`packages/core/src/conversations/tree-{service,ledgers,read}.ts`), with
// the same request shapes (`@forge/contracts/conversation-tree`), the same views and the same
// refusal codes. Which store answers is configuration: `createPostgresSink` or `createLocalSink`.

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
  TreeNodeState,
  TreeNodeView,
  TreePrecedentsView,
  TreeRefusal,
  TreeVisibility,
  UnplacedView,
} from '@forge/contracts/conversation-tree';

export type TreeOutcome<T> = { ok: true; value: T } | { ok: false; refusals: TreeRefusal[] };

/** Who calls, and for which conversation (a room or thread) the tree is read and written. */
export interface TreeCall {
  conversation: string;
  /** The acting principal's id: recorded as who placed, reserved or recorded. */
  actor: string;
}

/** The room a call is about: the same facts core's `Channel` holds (structurally assignable). */
export interface TreeViewer {
  id: string;
  shape: string;
  adapter: string;
  visibility: TreeVisibility;
  scope: string[];
  siblings: string[];
}

export type DecisionRecorded = TreeDecisionView & { already: boolean; replaced: string | null };

export interface NodesQuery {
  states?: readonly TreeNodeState[] | undefined;
  archived?: 'include' | 'only' | undefined;
  across?: 'room' | undefined;
}

export type BranchBy = { message: string } | { node: string };

export interface PrecedentsQuery {
  kind?: string | undefined;
  subject?: string | undefined;
  person?: string | undefined;
  project?: string | undefined;
}

export interface TreePort {
  place(call: TreeCall, req: PlaceRequest): Promise<TreeOutcome<PlaceView>>;
  reserveAsk(call: TreeCall, req: ReserveAskRequest): Promise<TreeOutcome<TreeAskView>>;
  markAskSent(call: TreeCall, askId: string, req: SentAskRequest): Promise<TreeOutcome<TreeAskView>>;
  settleAsk(call: TreeCall, askId: string, req: SettleAskRequest): Promise<TreeOutcome<TreeAskView>>;
  recordDecision(call: TreeCall, req: RecordDecisionRequest): Promise<TreeOutcome<DecisionRecorded>>;
  markArchive(call: TreeCall, nodeId: string, req: ArchiveRequest): Promise<TreeOutcome<TreeNodeView>>;
  readNodes(call: TreeCall, q: NodesQuery): Promise<TreeOutcome<TreeNodeView[]>>;
  readOpenAsks(call: TreeCall): Promise<TreeOutcome<TreeAskView[]>>;
  readDecisions(call: TreeCall): Promise<TreeOutcome<TreeDecisionView[]>>;
  readUnplaced(call: TreeCall): Promise<TreeOutcome<UnplacedView>>;
  readBranch(
    call: TreeCall,
    by: BranchBy,
    opts?: { archived?: 'include' | undefined },
  ): Promise<TreeOutcome<TreeBranchView>>;
  readPrecedents(call: TreeCall, q: PrecedentsQuery): Promise<TreeOutcome<TreePrecedentsView>>;
}

export const refuse = (code: TreeRefusal['code'], path: string, detail: string): TreeOutcome<never> => ({
  ok: false,
  refusals: [{ code, path, detail }],
});
