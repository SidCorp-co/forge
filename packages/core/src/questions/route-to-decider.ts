// Re-route an open question already asked to the project's product decider (REQ-136 BC-10, ISS-1978):
// `POST /api/questions/:id/product-decider`, by a holder of `project.admin`. It names the decider
// (`askedOfUserId`) as the one who owes the answer, so Needs you, the waits list and the reminders
// name them from then on, and puts the question to them where they read it. The question keeps its
// rounds and its history; only a question a person already owes (`human`) and that is still open is
// re-routed, and one that is not is refused by name, never re-typed to fit.

import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { agentQuestions } from '../db/schema-questions.js';
import { notFound } from '../middleware/route-errors.js';
import { permissionFactsOf, requireHeld } from '../permissions/index.js';
import { type DeciderDelivery, deliverToDecider } from './ports.js';
import { representativeOf } from './product-decider.js';
import { refuseQuestion } from './write.js';

export async function routeToProductDeciderAs(args: {
  questionId: string;
  userId: string;
}): Promise<{
  id: string;
  askedOf: string;
  previouslyAskedOf: string | null;
  delivery: DeciderDelivery;
}> {
  const [row] = await db
    .select()
    .from(agentQuestions)
    .where(eq(agentQuestions.id, args.questionId))
    .limit(1);
  if (!row) throw notFound(`no question ${args.questionId}`);
  const facts = await permissionFactsOf(args.userId, row.projectId);
  if (facts.role === null) throw notFound(`no question ${args.questionId}`);
  requireHeld(facts, 'project.admin', "routing a question to the project's product decider");
  if (row.status !== 'open') {
    throw refuseQuestion(
      'QUESTION_NOT_OPEN',
      `this question is ${row.status}: only an open question is routed to the product decider`,
    );
  }
  if (row.blockerKind !== 'human') {
    throw refuseQuestion(
      'QUESTION_SHAPE_INVALID',
      `this question is owed by \`${row.blockerKind}\`, not by a person, so it is no product question to re-route: void it (POST /api/questions/${row.id}/void) and ask it again with \`product: true\``,
      '/blockerKind',
    );
  }
  const decider = (await representativeOf(row.projectId)).userId;
  await db
    .update(agentQuestions)
    .set({ askedOfUserId: decider, askedAsProduct: true, updatedAt: new Date() })
    .where(eq(agentQuestions.id, row.id));
  const delivery = await deliverToDecider({
    projectId: row.projectId,
    questionId: row.id,
    deciderId: decider,
  });
  return { id: row.id, askedOf: decider, previouslyAskedOf: row.askedOfUserId, delivery };
}
