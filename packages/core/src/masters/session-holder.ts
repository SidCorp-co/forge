// The project a managed session's `--holder` names.

import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { projects } from '../db/schema.js';

export async function holderProject(
  slug: string,
): Promise<{ projectId: string | null; unnamed?: string }> {
  const [row] = await db
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.slug, slug))
    .limit(1);
  return row
    ? { projectId: row.id }
    : { projectId: null, unnamed: `the holder \`${slug}\` is no project's slug` };
}
