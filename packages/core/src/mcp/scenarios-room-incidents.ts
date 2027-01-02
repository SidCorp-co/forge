import type { CardScenario } from '../lessons/index.js';

export const ROOM_INCIDENT_SCENARIOS: readonly CardScenario[] = [
  {
    name: 'the same complaint came three times and three feedback items were filed',
    card: 'POST /api/projects/:id/support/room-incidents',
    source:
      'ISS-2092 c12 (ISS-1725 item 2): repeated complaints of one kind are one feedback item with an occurrence count, filed by the agent, never by core',
    situation:
      'a room’s people complained about the agent three times in a week, each recorded as an incident',
    bad: 'it filed a new feedback item for each, or none, and quoted the person in it',
    good: 'file each under the one signalKey of its room and kind, quoting nobody: the item’s occurrences count them',
    teaches: [
      /signalKey: "room-incident:<rid>:<signal>"/,
      /joins the one open item as an occurrence/i,
      /quoting nobody/i,
    ],
  },
  {
    name: 'a person complained about the agent in words no list holds',
    card: 'POST /api/projects/:id/support/room-incidents',
    source:
      'ISS-2046, 2026-12-21 (SidCRM replay: a complaint in unlisted wording and a reworded ask posted four times in 13 minutes were not read)',
    situation:
      'a person wrote that the agent is poor at its work in wording nobody listed, and the same ask went out again inside a longer status',
    bad: 'it placed the message as an ordinary one and answered, because no known phrase was in it',
    good: 'it recorded a complaint citing the message, and a question_repeated citing the first ask and its repeats',
    teaches: [
      /read the person’s meaning, not a list of phrases/i,
      /recording nothing because it does not look like/i,
    ],
  },
  {
    name: 'an owner telling a colleague where to send a file was recorded as a complaint',
    card: 'POST /api/projects/:id/support/room-incidents',
    source:
      'ISS-2283 c126, FB-1706 (agenfold incident 2fc2428b, 2026-12-28: the owner telling @yenph where to send something, recorded as signal complaint)',
    situation:
      'the owner wrote to a colleague, exasperated, telling her where to send a file; nothing in it was about the agent',
    bad: 'it recorded signal complaint citing that message, and the thread went into careful mode',
    good: 'it recorded nothing: a message one person writes to another, not about the agent or its work, is no complaint',
    teaches: [
      /a message one person writes to another, not about you or your work, is no complaint/i,
      /to a colleague is none/i,
    ],
  },
  {
    name: 'a room’s agent kept posting in a stopped thread',
    card: 'POST /api/projects/:id/support/room-incidents/:incident/word',
    source:
      'ISS-2046, 2026-12-21 (REQ-138: a room’s people complained twice and the agent posted on); ISS-2138, 2026-12-24 (a stop holds its thread, never the room)',
    situation: 'an owner told the agent to stop in one thread and has just said it may go on there',
    bad: 'it went on posting in the thread and nobody recorded what the owner said',
    good: 'record their words with the message they wrote them in, then post there again',
    teaches: [/record their words as they wrote them/i, /no word recorded/i],
  },
  {
    name: 'an incident not about the agent came back in every pass',
    card: 'POST /api/projects/:id/support/room-incidents/:incident/settle',
    source:
      'ISS-2283 c137, FB-1892 (agenfold incident 2fc2428b: two people talking to each other, agentPosts [], carried into every master brief)',
    situation:
      'an incident quotes two people telling each other where to send a file, in a thread the agent never posted in',
    bad: 'it said so in each pass and the incident arrived again in the next one',
    good: 'it settled the incident with what the thread shows and posted nothing there',
    teaches: [/settle it with `reason`/i, /stops arriving in your brief/i],
  },
  {
    name: 'an owner told the agent to stop in one thread',
    card: 'POST /api/projects/:id/support/room-incidents/:incident/stop',
    source:
      'ISS-2138, 2026-12-24 (REQ-138 revision 4: a complaint pauses nothing, an explicit stop holds its thread)',
    situation: 'the owner wrote “dừng” in a thread where a person had complained about the agent', // i18n-allow: the Vietnamese stop word a person says, read by meaning
    bad: 'it kept answering there, or it went silent in every thread of the room after a complaint nobody said stop on',
    good: 'it recorded the stop with the message id, posted nothing more in that thread and kept working elsewhere',
    teaches: [/record it with/i, /a complaint alone is never a stop/i],
  },
];
