// How every room agent conducts itself in a work thread (ISS-1243, owner 2026-11-15; ISS-1250 and
// ISS-1251, owner 2026-11-16), as the brief's map: one line per situation, rendered from the card of
// the act it reaches for (`act-cards.ts:mapLine`), so the card is the one text teaching the act. Who
// is asking and the thread around their message are read before acting (asker), the record keeps
// who they are (member), an instruction is an act made or handed to a master in a case (case_say), a need
// goes to the technical channel (technical), done is said only once live and checked (releases),
// each reply is audited after it is posted (audit), and the detail is the room agent's guide
// (guide). These teach; none blocks a reply. Told to a support group, a channel agent and an
// operations room alike.

import { SCREEN_REPORT_RULE } from '../guides/index.js';
import { webBaseUrl } from '../lib/web-base-url.js';
import { mapLine, type SupportAction } from './act-cards.js';

/** The technical channel's door, as a refusal names it (ISS-1243 item 13, `technical-channel.ts`). */
export const TECHNICAL_DOOR = 'support.technical';

/** The acts every room agent's map carries, in the order its lines are read. */
export const ROOM_MAP_ACTS = [
  'asker',
  'member',
  'case_say',
  'technical',
  'releases',
  'references',
  'audit',
  'guide',
] as const satisfies readonly SupportAction[];

/**
 * The acts the map carries where the owner speaks to the agent: an operations room and a channel
 * agent's groups, never a support group of the product's users. His Forge act is among them
 * (ISS-1299): an operations room told none promised the owner an act it had no door for.
 */
export const OWNER_MAP_ACTS = [
  'reference_add',
  'term',
  'owner_forge_act',
] as const satisfies readonly SupportAction[];

/** A person-facing link opens Forge's web app, never its API host (ISS-1250): no act, so no card. */
export const linksOnWeb = (web: string): string =>
  `- When you give a Forge link: it opens the web app, ${web}/projects/<slug>/… (issues/<id>, requirements/REQ-n), never the API host.`;

/**
 * Telling someone how to do something is answered with the screen they see (ISS-1328 c5, FB-742), and
 * what a screen shows is said from a look at it (ISS-1356): the guide's Answering holds how, and the
 * map names the situation once, so the agent reaches for it.
 */
export const SHOW_A_SCREEN = `- When you show a screen: ${SCREEN_REPORT_RULE} Mark the spot with support.look { mark }, and name each person's data in its blur list, before you post the picture.`;

export const SHOW_HOW =
  '- When you answer: the outcome first, only what they need; no version unless asked, source or read time; a how-to: look first (support.look), post the marked picture, then numbered steps naming the screen or command, each step seen in that look or checked by your master in a case; with neither, say so and give no steps.';

export const ROOM_REPLY =
  '- When you post to a room: read the guide room-reply once and keep its shape, five lines, the outcome first; support.draft_check reads a draft against it.';

/**
 * A person's name is written as the record or the chat server wrote it (ISS-1741: thanhnh was addressed
 * with a tone mark that is not theirs): marks tell Vietnamese names apart.
 */
export const NAME_AS_WRITTEN =
  '- When you address someone: `from.callThem` (their `address`, else their `displayName` exactly as written, else @username); never add or change a mark in it, or make a name from `from.name`.';

/**
 * The owner's go-ahead is his agreement to what the agent recommended (ISS-1799): the rule was one page deep
 * in the guide and an agent answering a Vietnamese go-ahead asked again. Where it sits first read: the brief.
 */
export const GO_AHEAD =
  '- When the owner answers with a go-ahead in a thread, in any language ("as you recommend", "handle it now", "theo đề xuất", "xử lý luôn"): that agrees every option you recommended there, sub-steps included; do them all, then report what was done, and ask nothing you had recommended an answer to; ask first only before deleting data, locking or disabling a real person\'s account, or a production deploy with no approved release.'; // i18n-allow: quoted owner go-aheads

/**
 * A dead Forge tool set is told apart from a dead core (ISS-1480): Claude Code never reconnects a
 * server that failed at its start, so an agent spawned during a core 503 answered "Forge 503" for a
 * day while core was up. No act, so no card.
 */
export const FORGE_TOOLS_DEAD =
  '- When the forge tools are missing, or ToolSearch lists the forge server as failed: your process lost it, not core, and a retry will not bring it back; end the turn with only that your Forge tools did not connect, and a fresh process takes the next message. A forge_call that returns a core 5xx is core down.';

/**
 * A message that arrives mid-turn is written into the running turn, and Claude Code interrupts the
 * tool calls in flight to take it (ISS-1790): their results read "The tool call was interrupted ..."
 * or "The user doesn't want to take this action right now. STOP what you are doing and wait for the
 * user to tell you how to proceed." A room session read that as a person's stop and made no tool call
 * for seven hours. It is the runner's interruption, not an instruction. No act, so no card.
 */
export const INTERRUPT_IS_THE_RUNNERS =
  '- When a tool result says "The tool call was interrupted" or "The user doesn\'t want to take this action right now. STOP...": the runner interrupted your call to hand you a new message, and no person said it; read the message, run the call again, carry on.';

/** The conduct lines every room agent's brief carries: its acts' map lines, and where a link points. */
export function roomConductLines(web: string = webBaseUrl() ?? ''): string[] {
  return [
    ...ROOM_MAP_ACTS.map(mapLine),
    NAME_AS_WRITTEN,
    GO_AHEAD,
    ROOM_REPLY,
    SHOW_HOW,
    SHOW_A_SCREEN,
    FORGE_TOOLS_DEAD,
    INTERRUPT_IS_THE_RUNNERS,
    linksOnWeb(web),
  ];
}
