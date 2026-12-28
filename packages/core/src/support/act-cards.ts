// The room acts' capability cards (ISS-1251), one per act a room agent actually uses, declared on
// forge_support (`tool.ts`) so forge_find and forge_describe answer them, and rendered into each room
// brief's map (`room-conduct.ts`): a map line is its act's lead situation, so the card is the one
// text that teaches the act. Every act carries one: an act with little recorded use is taught from
// the rule or refusal it was built around (`ops-cards.ts`).

import {
  type CapabilityCardBody,
  type CapabilityCardFields,
  capabilityCardSchema,
} from '@forge/contracts/capability-cards';
import type { SUPPORT_ACTIONS } from '@forge/contracts/support';
import type { OperationsAction } from '@forge/contracts/support-operations';
import { CASE_ACT_CARDS } from './case-cards.js';
import { DATA_READ_ACT_CARDS } from './data-read-cards.js';
import { DRAFT_ACT_CARDS } from './draft-cards.js';
import { EDIT_ACT_CARDS } from './edit-cards.js';
import { FILE_ACT_CARDS } from './file-cards.js';
import { HOLDS_ACT_CARDS } from './holds-cards.js';
import { KEEP_ACT_CARDS } from './keep-cards.js';
import { LOOK_ACT_CARDS } from './look-cards.js';
import { OPS_ACT_CARDS } from './ops-cards.js';
import { REACT_ACT_CARDS } from './react-cards.js';
import { REFERENCE_ACT_CARDS } from './reference-cards.js';
import { RENDER_ACT_CARDS } from './render-cards.js';
import { ROOM_ACT_CARDS } from './room-cards.js';
import { SECRET_ACT_CARDS } from './secret-cards.js';
import { SHEET_ACT_CARDS } from './sheet-cards.js';
import { STORE_TRACK_ACT_CARDS } from './store-track-cards.js';
import { SYSTEM_ACT_CARDS } from './system-cards.js';
import { TERM_ACT_CARDS } from './term-cards.js';
import { TREE_ACT_CARDS } from './tree-cards.js';
import { WORK_ACT_CARDS } from './work-cards.js';
import { WORKFLOW_ACT_CARDS } from './workflow-cards.js';

/** An act of forge_support: a support group's, a channel agent's, or an operations room's. */
export type SupportAction = (typeof SUPPORT_ACTIONS)[number] | OperationsAction;

export const SUPPORT_ACT_CARDS: Readonly<Partial<Record<SupportAction, CapabilityCardBody>>> = {
  ...ROOM_ACT_CARDS,
  ...WORK_ACT_CARDS,
  ...REFERENCE_ACT_CARDS,
  ...TERM_ACT_CARDS,
  ...KEEP_ACT_CARDS,
  ...CASE_ACT_CARDS,
  ...EDIT_ACT_CARDS,
  ...WORKFLOW_ACT_CARDS,
  ...SECRET_ACT_CARDS,
  ...LOOK_ACT_CARDS,
  ...REACT_ACT_CARDS,
  ...RENDER_ACT_CARDS,
  ...FILE_ACT_CARDS,
  ...SHEET_ACT_CARDS,
  ...DATA_READ_ACT_CARDS,
  ...DRAFT_ACT_CARDS,
  ...HOLDS_ACT_CARDS,
  ...STORE_TRACK_ACT_CARDS,
  ...TREE_ACT_CARDS,
  ...SYSTEM_ACT_CARDS,
  ...OPS_ACT_CARDS,
};

/** The door a room act is served as, and its card is keyed by: `support.member`. */
export const actDoor = (act: SupportAction): string => `support.${act}`;

/** An act's card, judged whole; an act the brief names with no card is a build error, by name. */
export function actCard(act: SupportAction): CapabilityCardFields {
  const body = SUPPORT_ACT_CARDS[act];
  if (!body) {
    throw new Error(
      `support: the room brief maps ${actDoor(act)}, which carries no card (support/act-cards.ts)`,
    );
  }
  return capabilityCardSchema.parse(body);
}

const sentence = (s: string) => s.replace(/[.;]$/, '');

/**
 * The map line of an act: its card's lead situation, "- When <when>: <do>", with what to watch for
 * in it where the card says. The rest of the card is Tier 1, read with forge_describe.
 */
export function mapLine(act: SupportAction): string {
  const [lead] = actCard(act).situations;
  if (!lead) throw new Error(`support: ${actDoor(act)}'s card holds no situation`);
  return `- When ${sentence(lead.when)}: ${sentence(lead.do)}${lead.watch ? `; ${sentence(lead.watch)}` : ''}.`;
}
