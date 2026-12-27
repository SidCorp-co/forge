import { sql } from 'drizzle-orm';
import { createTestProject, rows } from './factories.js';

/**
 * A second project of the organization that may post in the room: named in its binding's
 * `masterVoice.projects`. A waiting message is owed only to such a project (ISS-2288 c106).
 */
export async function voicedSibling(
  w: { ownerId: string; projectId: string },
  roomId: string,
  opts: { id?: string; name?: string } = {},
): Promise<string> {
  const [home] = await rows<{ org_id: string }>(
    sql`SELECT org_id FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  const project = await createTestProject(w.ownerId, { ...opts, orgId: String(home?.org_id) });
  await rows(sql`
    UPDATE integration_bindings b
       SET config = jsonb_set(b.config, '{masterVoice,projects}',
             (b.config->'masterVoice'->'projects') || to_jsonb((SELECT slug FROM projects WHERE id = ${project.id}::uuid)))
      FROM support_rooms r
     WHERE r.id = ${roomId}::uuid AND r.binding_id = b.id`);
  return project.id;
}
