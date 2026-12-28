// The capability cards of a room agent's read of its project's live work and the acts that keep that
// work moving (ISS-1516; owner ruling 2026-12-02, SidCRM room). Written from the case that made them:
// on 12-01 the work of ISS-26 finished and waited 18 hours on a land-or-hold decision nobody saw, and
// on 12-02 two people asked the room and were told "no step is running" by an agent that could read
// only the issue record and could make no act on the work.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';
import type { SupportAction } from './act-cards.js';
import { NEVER_NAME_THE_HAND } from './room-voice.js';
import { UNRECORDED_STATE_SITUATION } from './store-track-cards.js';

const THREAD = 'w2NZNL75fXT83G3WB';
const MESSAGE = 'pX4cQe9TnB2wLs7Rk';

export const SYSTEM_ACT_CARDS = {
  system: {
    purpose:
      'Reads the live state of your project’s work, fresh: what drives it, built work not landed, releases, deploys, errors and what stands still.',
    situations: [
      {
        when: 'someone asks where work stands, why nothing moved, or whether something is running',
        do: 'read support.system first and answer from it; a part named in `unread` was not read, so say you could not read it, never answer it from an earlier turn',
        watch: `say what you did and the outcome, once, when it is done (a person in a users' room hears nothing midway but a reaction, and one who asks where it stands gets one line of what is known or what they must do); ${NEVER_NAME_THE_HAND}`,
      },
      {
        when: 'a head or note hands you `stalls`: work that made no progress past the threshold',
        do: 'act first with support.keep_moving (each stall names its first act), read support.system again, do not narrate each act; where a person in a room waits on a stall and has not been told, tell them once, now, what blocks it and the next step with when, and post once more when it is done, what came of it',
      },
      {
        when: 'a thread you were handed lists work that made no progress and no one asked (a timed wake)',
        do: 'make the acts first, read support.system again, do not narrate each act while the work moves, put what only a person can settle to the decider with support.ask_owner, and tell a room only where a person there waits on it and has not been told: once, now, what blocks it and the next step with when, and once more with the outcome',
      },
      UNRECORDED_STATE_SITUATION,
    ],
    practice: [
      'Each call is a fresh read; read again before you give a result, never repeat one you read turns ago.',
      'Where a stall waits on a person, put a short choice and your recommendation to the project’s decider; never leave it unasked and never wait silently.',
    ],
    example: { project: 'sid-crm' },
    // ISS-1516, SidCRM room 2026-12-02 02:43Z and 02:45Z: told "no step is running" (in Vietnamese) while work waited 18 hours on a decision
    redFlag:
      'Saying nothing is running from the issue record alone, or answering where work stands without reading support.system this turn.',
    family: 'room.facts',
    audience: ['bot'],
    scenarios: [
      'work waiting 18 hours on a decision, answered “no step is running”',
      'a room agent reads a missing release row as an app not released',
    ],
  },
  keep_moving: {
    purpose:
      'Keeps your project’s work moving: wakes what drives it, hands it a decision the room made, places one where none lives, puts held work back.',
    situations: [
      {
        when: 'work stands still, or the room decides something the work waits on',
        do: 'support.keep_moving { thread, do: nudge, text } to wake it with what is owed, or { do: decision, text, message } with the member’s message that decided it; then do not narrate each act: a person in a room waiting on it and not yet told hears once what blocks it and the next step with when, and then the outcome',
        watch:
          'a decision is made by a member allowed to write to the project, cited by their message; it is never the decider’s go for a production deploy, an irreversible act or money, and it never carries a password or key (refused SUPPORT_MOVE_CREDENTIAL; a job that is not the project’s, a run not live or one being stopped: SUPPORT_MOVE_JOB_UNKNOWN, SUPPORT_MOVE_RUN_NOT_LIVE, SUPPORT_MOVE_RUN_STOPPING)',
      },
      {
        when: 'nothing drives the work while work waits, or a held job stands',
        do: 'support.keep_moving { do: replace_master } where support.system reads it gone, or { do: redispatch, job, message } with a held job it lists, or the job a stall names for a run that stands still (sent again only where the run reads stuck)',
        watch:
          'never where the driver reads stood_down (owner stopped it: tell nobody). Refused: SUPPORT_MOVE_MASTER_SERVES, SUPPORT_MOVE_NOTHING_ADMISSIBLE, SUPPORT_MOVE_STOOD_DOWN, SUPPORT_MOVE_NO_BOX, SUPPORT_MOVE_JOB_NOT_HELD, SUPPORT_MOVE_RUN_IS_RELEASE, SUPPORT_MOVE_RUN_NOT_STUCK, and others; nothing was done',
      },
    ],
    practice: [
      `Act first, then report once, when it is done, in your own voice: what you did and the outcome; ${NEVER_NAME_THE_HAND}.`,
      'A question only a person can settle goes to the project’s decider as a short choice with your recommendation (support.case_say waiting on the owner, then support.ask_owner for that case), never left unasked.',
      'A nudge stays in the project’s keep-moving case while it waits on the driver; once the work it asked for is done, withdraw it with support.case_say { case, body, resolve: { outcome } } (the seat that opened it may, and nothing else of it).',
    ],
    example: {
      thread: THREAD,
      do: 'decision',
      text: 'Land the finished work today.',
      message: MESSAGE,
    },
    // ISS-1516, SidCRM room 2026-12-02: a finished build waited 18 hours on a land-or-hold decision nobody carried to it
    redFlag:
      'Telling a thread you cannot make the work move, or that you wait for another side, instead of waking it, handing it the decision or asking the decider.',
    family: 'room.hand-on',
    audience: ['bot'],
    scenarios: ['a finished build waiting on a decision nobody carried to it'],
  },
} satisfies Partial<Record<SupportAction, CapabilityCardBody>>;
