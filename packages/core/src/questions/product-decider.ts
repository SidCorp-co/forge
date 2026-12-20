// The project's product decider (REQ-136, ISS-1978): the one member who decides what the product should
// do where no requirement settles it. A project names them in its document (`productDecider`); a
// master's product question (`product: true`) is then asked of them alone (`askedOfUserId`), so
// Needs you, the waits list, the reminders and the owner-wait hand-over name them as owing the answer
// and no other member (`needs-you-read.ts`, ISS-1863). The owner's release approval is not theirs.

import { namedHolders } from '../permissions/index.js';
import { readProjectDocument } from '../project-config/index.js';
import { refuseQuestion } from './write.js';

/** The account the project's document names as its product decider, or null where it names none. */
export async function productDeciderOf(projectId: string): Promise<string | null> {
  return (await readProjectDocument(projectId))?.document.productDecider?.userId ?? null;
}

/**
 * The product decider of the project, refused by name where none is named, or where the one named
 * holds no `project.write` there: nobody could be asked, so the question would wait on a person who
 * never sees it. Nothing is written on a refusal.
 */
export async function requireProductDecider(projectId: string): Promise<string> {
  const userId = await productDeciderOf(projectId);
  if (!userId) {
    throw refuseQuestion(
      'QUESTION_PRODUCT_DECIDER_UNNAMED',
      'this project names no product decider, so a product question has nobody to be asked of: the project owner names one with `productDecider: { userId }` in the project document (GET then PUT /api/projects/<id>/config). Nothing was written',
      '/product',
    );
  }
  if (!(await namedHolders('project.write', projectId)).some((h) => h.id === userId)) {
    throw refuseQuestion(
      'QUESTION_PRODUCT_DECIDER_NOT_MEMBER',
      `the project's product decider ${userId} holds no project.write on it, so nobody there could be asked: the project owner names a member in \`productDecider\` of the project document. Nothing was written`,
      '/product',
    );
  }
  return userId;
}
