/**
 * ISS-1034 — `forge_memory.note`: remember something a person said in the room.
 *
 * The model brings the text; core stamps everything that says where it came
 * from — the project, the room, the person who spoke and the handle that
 * listened — so a note is always attributable, and where it is read (the record it names, else the
 * project Dashboard) shows who wrote it.
 * It is written with that person's own authority: the turn's principal IS the
 * speaker (ISS-17), and the role checked is the one `POST /api/memory` takes.
 */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { loadProjectAccess } from '../../lib/authz.js';
import type { ContextScopedMcpToolFactory } from '../../lib/tool.js';
import { runMemoryWrite } from '../../memory/index.js';
import { onResolved, requireDeclared } from '../../permissions/index.js';
import { NOTE_TEXT_MAX } from './memory-note-gate.js';

export { NOTE_TEXT_MAX };

const input = z
  .object({
    text: z
      .string()
      .trim()
      .min(1)
      .max(NOTE_TEXT_MAX)
      .describe("What to remember, in the person's words or yours; one fact or decision per note."),
    title: z.string().trim().min(1).max(200).optional().describe('A short label for the note.'),
  })
  .strict();

const DESCRIPTION = [
  'Remember something from this conversation for the project — a fact, a decision, a preference the',
  'person stated — when they ask you to remember it or it is plainly worth keeping.',
  'Give the text and, if useful, a title; where it came from and who said it is stamped for you.',
  'A note is one fact, stated as the fact rather than as the request to remember it or as what the person asked you, kept because they asked or because it settles how the project works, and kept once: what the project already holds needs no second note unless its value changed.',
  'A note that breaks one of these is still written, and the result names the rule first so you can tell the person or correct it.',
  "Name another project's issue key with that project's slug, `<slug> ISS-n`: a bare key is read as this project's.",
  "A note naming a requirement, workflow or issue is listed on that record's page, and one naming none on the project's Dashboard, where a person with write access corrects or retires it with a reason.",
].join(' ');

export const forgeMemoryNoteTool: ContextScopedMcpToolFactory = (ctx) => ({
  name: 'forge_memory.note',
  reach: 'project',
  route: '/api/memory',
  grant: 'knowledge:write',
  permission: onResolved('project.write', 'the project the chat turn is bound to'),
  description: DESCRIPTION,
  inputSchema: z.toJSONSchema(input) as Record<string, unknown>,
  handler: async (raw: Record<string, unknown>) => {
    const args = input.parse(raw);
    const turn = ctx.turn;
    const projectId = ctx.boundProjectId;
    if (!projectId || !turn?.conversationId) {
      throw new Error(
        'forge_memory.note stamps the project and the room it was written in, and this turn names no room',
      );
    }
    if (!turn.speakerUserId || turn.speakerUserId !== ctx.principal.userId) {
      throw new Error(
        'forge_memory.note is written as the linked person who spoke, and this turn does not run as them — nothing may be remembered on their behalf. They can link their account first.',
      );
    }
    requireDeclared(await loadProjectAccess(projectId, ctx.principal.userId));
    const sourceRef = `conversation:${turn.conversationId}:${randomUUID()}`;
    const result = await runMemoryWrite(
      {
        projectId,
        source: 'note',
        sourceRef,
        textContent: args.title ? `${args.title}\n\n${args.text}` : args.text,
        metadata: {
          conversationId: turn.conversationId,
          authorUserId: ctx.principal.userId,
          handleUserId: turn.handleUserId,
          ...(args.title ? { title: args.title } : {}),
        },
      },
      { writtenBy: ctx.principal.userId },
    );
    return {
      id: result.id,
      sourceRef,
      degraded: result.degraded,
      ...(result.unavailable ? { unavailable: result.unavailable } : {}),
      landedOn: result.landedOn ?? null,
    };
  },
});
