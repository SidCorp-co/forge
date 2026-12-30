import { sql } from 'drizzle-orm';
import { rows } from './factories.js';

/**
 * Plants a second live issue carrying `issue`'s requirement, so a drop of `issue` strands nothing
 * (FB-1291), and answers `issue`.
 */
export async function carriedElsewhere<T extends { id: string }>(issue: T): Promise<T> {
  await rows(sql`
    INSERT INTO issues (id, project_id, iss_seq, title, status, created_by_id, requirement_id)
    SELECT gen_random_uuid(), project_id, iss_seq + 1000, 'another carrier', 'open', created_by_id, requirement_id
      FROM issues WHERE id = ${issue.id}`);
  return issue;
}
