/**
 * The functions of this module's argument tree, gathered as the one object `@forge/argument-tree`'s
 * Postgres sink takes (ISS-2141, REQ-144 BC-5). Core's tree code is wrapped, not rewritten: every member
 * is the function already here. The package never imports core, so this is where the sink is configured
 * to Forge's database; the shape is the package's `PostgresTreeService`, checked by the integration test
 * that runs the package's contract suite over it.
 */
import { db } from '../db/client.js';
import { markArchive, markAskSent, recordDecision, reserveAsk, settleAsk } from './tree-ledgers.js';
import {
  channelOf,
  readBranch,
  readEffectiveDecisions,
  readNodePage,
  readOpenAsks,
  readPrecedents,
  readUnplaced,
} from './tree-read.js';
import { placeMessage } from './tree-service.js';

export const argumentTreeService = {
  channelOf: (conversationId: string) => channelOf(db, conversationId),
  placeMessage,
  reserveAsk,
  markAskSent,
  settleAsk,
  recordDecision,
  markArchive,
  readNodePage,
  readOpenAsks,
  readEffectiveDecisions,
  readUnplaced,
  readBranch,
  readPrecedents,
};
