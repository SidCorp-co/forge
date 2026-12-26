import type { BindingFacts, ConfigRefusal } from './rules.js';

/** A document declaring testProject on a project still bound to a chat room is refused: the room is unbound first (ISS-2111 c19). */
export function checkTestProjectBound(
  testProject: boolean | undefined,
  bindings: ReadonlyMap<string, Pick<BindingFacts, 'provider'>>,
): ConfigRefusal[] {
  const rooms = [...bindings].filter(([, b]) => b.provider === 'rocketchat').map(([id]) => id);
  if (testProject !== true || rooms.length === 0) return [];
  return [
    {
      code: 'TEST_PROJECT_ROOM',
      path: '/testProject',
      detail: `this document declares testProject: true, and the project is still bound to a chat room people read (binding ${rooms.join(', ')}); a test project is never bound to a real room. Remove that binding first (DELETE /api/projects/:id/bindings/<id>), or leave testProject off if this project is not a test.`,
    },
  ];
}
