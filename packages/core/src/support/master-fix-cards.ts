// ISS-2091: the cards of the doors a master proposes and agrees a declared fix act through.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';

export const MASTER_FIX_REST_CARDS = {
  'POST /api/projects/:id/support/master-fixes': {
    purpose:
      'Proposes a fix act a project of a room you voice declares (a login created, say), asked for by a member in that room; it waits on whoever may agree.',
    situations: [
      {
        when: 'a member of a room you voice asked in a thread for something one of the room’s projects declares as a fix act',
        do: '`GET /api/projects/:id/support/master-fixes?rid=` lists each project’s declared fix acts with their arguments; then send `rid`, `thread`, `tool` (a declared act’s name), `args`, `asker` (their chat account id), `message` (the id of their message asking for it) and, where two projects declare the same act, `project` (its slug)',
        watch:
          'a `tool` no project of the room declares is refused SUPPORT_TOOL_UNDECLARED, listing the declared fix acts: pick from them, never invent an act or do the work by hand; a room you do not voice SUPPORT_FIX_ROOM_NOT_VOICED. Nothing runs yet: it waits on the agreement',
      },
    ],
    practice: [
      'The asker’s own request is no agreement unless they are one who may agree; the answer’s `waitsOn` names who does. Facts for the room’s bot go through master-tells; write nothing to the person yourself.',
    ],
    example: {
      rid: 'GENERAL',
      thread: 'q7XkP2mN9aB4cD8e',
      tool: 'create_login',
      args: { email: 'an@example.com' },
      asker: 'u8Hq2LpR5',
      message: 'm3Xz9KdT7',
    },
    redFlag:
      'Calling an act the project does not declare, or doing by hand the work a declared fix act exists for.',
    family: 'rooms',
    audience: ['master'],
    scenarios: ['a master calling a fix act its project does not declare (ISS-2091)'],
  },
  'POST /api/projects/:id/support/master-fixes/agree': {
    purpose:
      'Cites the answer in which the person who may agree accepted or declined a proposed fix act, so the act runs or is dropped.',
    situations: [
      {
        when: 'the person who may agree answered a proposal you made with master-fixes, in its thread',
        do: 'send `rid`, `thread`, `proposal` (the handle the proposal answered with), `message` (the id of the answer that agrees or declines) and `decision` (`agree` or `decline`, default agree)',
        watch:
          'only an answer of someone the proposal’s `waitsOn` names counts; cite that message, never your own reading of the thread. A room you do not voice is refused SUPPORT_FIX_ROOM_NOT_VOICED',
      },
    ],
    practice: ['Propose first with master-fixes; this call names no act of its own.'],
    example: {
      rid: 'GENERAL',
      thread: 'q7XkP2mN9aB4cD8e',
      proposal: 'K7QW4M',
      message: 'm5Yc1JbE2',
      decision: 'agree',
    },
    redFlag: 'Citing the asker’s own request as the agreement, or agreeing on a guess.',
    family: 'rooms',
    audience: ['master'],
    scenarios: ['a master citing the asker’s own request as a fix act’s agreement (ISS-2091)'],
  },
  'POST /api/projects/:id/support/master-secret-links': {
    purpose:
      'Asks for a credential in a room you voice: a link to its request under Variables & Secrets, or a one-time write address. No value is read back.',
    situations: [
      {
        when: 'work in a room you voice needs a login, key or token that no granted door hands you',
        do: 'send `rid`, `thread`, `why`, `kind` with its slot (variable: environment, key; testing: profile, actor or service; integration: provider), `presign: true` where the value sits in a file or terminal; give the link, or the command, in your post',
        watch:
          'the slot is of your own project; name `project` only for another this room’s binding names and you may write to (else SUPPORT_SECRET_PROJECT_NOT_ALLOWED). A room you do not voice is refused SUPPORT_SECRET_ROOM_NOT_VOICED. Your next pass lists the thread once the slot holds a value',
      },
    ],
    practice: [
      'Never ask anyone to paste a secret into chat, and never pass a person’s value through yourself: they enter it at the link or PUT it to the write address.',
    ],
    example: {
      rid: 'GENERAL',
      thread: 'q7XkP2mN9aB4cD8e',
      why: 'sign in as the testing admin to check the report he asked for',
      kind: 'testing',
      profile: 'staging',
      actor: 'admin',
      presign: true,
    },
    redFlag: 'Asking for the value in chat, or parking to a person what this door asks for.',
    family: 'rooms',
    audience: ['master'],
    scenarios: ['a master needing a test login another agent holds, with no door to ask (FB-1492)'],
  },
} satisfies Record<string, CapabilityCardBody>;
