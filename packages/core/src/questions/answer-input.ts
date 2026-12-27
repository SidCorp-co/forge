// The body an answer to a question is: read by every door that takes one, REST's answer route and the
// MCP door's `forge_questions answer` and `forge_requirements answer`, so a wrong answer is refused
// alike at each.

import { WAITS_ON_PARTIES, type WaitsOnParty } from '@forge/contracts/questions';
import { z } from 'zod';
import type { GivenAnswer } from './answer.js';

const answerFields = z.object({
  optionId: z.string({ error: 'optionId must be a string' }).optional(),
  text: z.string({ error: 'text must be a string' }).optional(),
  round: z
    .number({ error: 'round is required, as an integer' })
    .int({ error: 'round is required, as an integer' }),
  note: z
    .string({ error: 'note must be a string' })
    .max(1000, { error: 'note is at most 1000 characters' })
    .optional(),
  source: z
    .strictObject(
      { decision: z.uuid({ error: 'source.decision must be the id of a recorded room decision' }) },
      { error: 'source is { decision }: the id of the recorded room decision the answer carries' },
    )
    .optional(),
  stillWaits: z
    .object(
      {
        reason: z
          .string({ error: 'stillWaits.reason must be a string' })
          .max(1000, { error: 'stillWaits.reason is at most 1000 characters' }),
        blockedBy: z
          .string({ error: 'stillWaits.blockedBy must be an issue key or id' })
          .max(200)
          .optional(),
        waitsOn: z
          .enum(WAITS_ON_PARTIES, {
            error: 'stillWaits.waitsOn is one of owner, ba, master, peer, person',
          })
          .optional(),
      },
      {
        error:
          'stillWaits is { reason, blockedBy?, waitsOn? }: what the issue still waits on after this answer',
      },
    )
    .strict()
    .optional(),
});

export const ANSWER_SHAPE =
  "{ round, optionId | text, note?, source?, stillWaits? }: round is the round being answered, as an integer, and the answer is optionId (one of the question's options), text (a free answer), or both where the option chosen takes text (`takesText`). source { decision } cites the recorded room decision of the person who owns a question that is a person's (`GET /api/projects/:id/support/room-decisions?attachTo=ISS-n` lists them); stillWaits { reason, blockedBy?, waitsOn? } beside an answer keeps the park parked; sent alone, as { round, stillWaits: { reason } }, nothing is answered, the question stays open and its comments so far are not counted again; waitsOn (owner, ba, person, peer, master) says whom it waits on";

const filled = (v: unknown) => typeof v === 'string' && v.trim().length > 0;
const isBody = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

// the one-answer rule reads the body even where a field of it failed, so one 400 names every fault
export const answerBody = answerFields
  .strict()
  .refine((b) => filled(b.optionId) || filled(b.text) || b.stillWaits !== undefined, {
    path: ['optionId'],
    message:
      'the answer is required: send optionId or text, or `stillWaits` alone, which answers nothing and leaves the question open',
    when: (p) => isBody(p.value),
  });

export type AnswerBody = z.infer<typeof answerBody>;

/** The answer a valid body gives, with what it carries beside it, as `answerAs` takes them. */
export function givenAnswerOf(body: AnswerBody): {
  answer: GivenAnswer;
  round: number;
  note?: string;
  stillWaits?: {
    reason: string;
    blockedBy?: string | undefined;
    waitsOn?: WaitsOnParty | undefined;
  };
} {
  return {
    // an option and its words travel together; whether the option takes words is the question's to say (answer.ts)
    answer: filled(body.optionId)
      ? {
          kind: 'option',
          optionId: body.optionId as string,
          ...(filled(body.text) ? { text: body.text as string } : {}),
        }
      : filled(body.text)
        ? { kind: 'text', text: body.text as string }
        : { kind: 'keep' },
    round: body.round,
    ...(body.note === undefined ? {} : { note: body.note }),
    ...(body.stillWaits === undefined ? {} : { stillWaits: body.stillWaits }),
  };
}
