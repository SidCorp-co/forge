// `rooms.setup` (ISS-2327, ISS-2373), the MCP twin of `POST /api/projects/:id/support/room-setups`.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';
import {
  ROOM_SETUP_SHAPE,
  roomSetupRequestSchema,
  roomSetupRequestShape,
} from '@forge/contracts/support-channel';
import { z } from 'zod';
import { principalAgency } from '../issues/index.js';
import {
  type ContextScopedMcpToolFactory,
  refusedAnswer,
  sourceOf,
  zodToMcpSchema,
} from '../lib/tool.js';
import { onArg } from '../permissions/index.js';
import { setUpRoom } from './room-setup.js';

const inputSchema = z.strictObject({
  action: z.enum(['setup']),
  projectId: z.uuid(),
  ...roomSetupRequestShape,
});

const DESCRIPTION = [
  `setup ${ROOM_SETUP_SHAPE}: set up one Rocket.Chat group whose messages this project's master answers, and prove it.`,
  'It creates the private group with the bot, binds it through the bindings door, has the bot write a test line that core must receive, route to this project and acknowledge (the line is removed before anyone joins), then adds `people`.',
  'An existing group (`rid`) that already holds people is written no test line: it is bound and reads `unproven` until the first message a member writes there reaches the project, which proves it. `proof.by` names the proof taken: `round_trip` or `first_message`.',
  'The answer is `working`, `unproven` with the step that proves it, or `set_up_not_answered` with why where the project has no master placed. A step that fails is refused ROOM_SETUP_* naming the step and what was made before it; finish that room by sending its `rid` in place of `name`.',
  'It takes project.admin, or the project’s master outside strict. `connectionId` is needed only where the project has no binding its master voices yet.',
].join(' ');

const CARDS = {
  setup: {
    purpose:
      'Sets up a chat room for this project in one call and proves a message in it reaches the project.',
    situations: [
      {
        when: 'a person asks for a new chat room about this project',
        do: 'call rooms.setup with the group name, the people’s chat usernames and who reads it; report the state the answer gives, and its why',
        watch:
          'call the room working only where the state is working; set_up_not_answered means nobody answers it until a master is placed',
      },
      {
        when: 'a person added the bot to a group that already holds people and wants it heard',
        do: 'call rooms.setup with its rid in place of name; an unproven answer is proven by the first message a member writes there, so ask that person to write there once',
        watch: 'an unproven room is not working: never say it is until its proof shows',
      },
      {
        when: 'a setup was refused part way',
        do: 'fix what the refusal names and call rooms.setup again with the rid it named in place of name',
      },
    ],
    practice: [
      'Never set a room up by hand in steps: a bound group that was never proven reads well and hears nothing.',
    ],
    example: {
      projectId: '<project uuid>',
      name: 'shop-support',
      people: ['alice'],
      readers: 'users',
    },
    restExample: { name: 'shop-support', people: ['alice'], readers: 'users' },
    redFlag: 'Telling a person a room is ready before its setup answered working.',
    family: 'setup',
    audience: ['master'],
    scenarios: ['a room set up in five hand steps that still went unanswered: ISS-2327'],
  },
} satisfies Record<string, CapabilityCardBody>;

export const forgeRoomsTool: ContextScopedMcpToolFactory = (ctx) => ({
  name: 'forge_rooms',
  reach: 'project',
  route: '/api/projects',
  grant: { byAction: { setup: 'projects:write' } },
  permission: { byAction: { setup: onArg('project.read') } },
  description: DESCRIPTION,
  inputSchema: zodToMcpSchema(inputSchema),
  cards: CARDS,
  source: sourceOf(import.meta.url),
  handler: async (args) => {
    const { action: _action, projectId, ...request } = inputSchema.parse(args);
    const input = roomSetupRequestSchema.safeParse(request);
    if (!input.success) {
      return refusedAnswer(
        input.error.issues.map((i) => ({
          code: 'BAD_REQUEST',
          path: `/${i.path.join('/')}`,
          detail: `${i.message}; rooms.setup takes ${ROOM_SETUP_SHAPE}`,
        })),
        'BAD_REQUEST',
      );
    }
    return setUpRoom(
      { userId: ctx.principal.userId, agency: principalAgency(ctx.principal) },
      projectId,
      input.data,
    );
  },
});
