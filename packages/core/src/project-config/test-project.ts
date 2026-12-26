// A test project (a judge's scratch, a demo) is never bound to a room real people read (ISS-2111 c19).

import type { ApiRefusal } from './documents.js';
import { readProjectDocument } from './service.js';

export const TEST_PROJECT_ROOM = 'TEST_PROJECT_ROOM';

export async function isTestProject(projectId: string): Promise<boolean> {
  return (await readProjectDocument(projectId))?.document.testProject === true;
}

export function testProjectRoomRefusal(path: string, what: string): ApiRefusal {
  return {
    code: TEST_PROJECT_ROOM,
    path,
    detail: `this project's document declares testProject: true, so ${what}; a test project's work stays off every room people read. Bind the room to the real project it serves, or take testProject off the document if this project is not a test.`,
  };
}

/** The chat binding a test project is refused: the one provider whose binding is a room people read. */
export async function testProjectBindingRefusal(
  provider: string,
  projectId: string,
): Promise<ApiRefusal | null> {
  if (provider !== 'rocketchat' || !(await isTestProject(projectId))) return null;
  return testProjectRoomRefusal('/target', 'it binds no chat room');
}
