import { JUDGING_JOB_TYPES, SELF_JOB } from '@forge/contracts/project-config';
import { taughtBody } from '../../knowledge/index.js';
import type { ProjectDocument, TestingProfile } from '../../project-config/index.js';
import { environmentsOf } from '../../project-config/index.js';

/** Every environment's address, each line naming the environment and its tier. */
export function renderTestUrls(document: ProjectDocument | null): string | undefined {
  if (!document) return undefined;
  const lines: string[] = [];
  for (const { name, declaration } of environmentsOf(document)) {
    if (declaration.url) lines.push(`- ${name} (${declaration.tier}): ${declaration.url}`);
    for (const [service, url] of Object.entries(declaration.services ?? {})) {
      lines.push(`- ${name} (${declaration.tier}) ${service}: ${url}`);
    }
  }
  return lines.length > 0 ? lines.join('\n') : undefined;
}

/** Where each environment's testers get in: the profile it names, and never a credential. */
export async function renderTestCreds(
  projectId: string,
  document: ProjectDocument | null,
): Promise<string | undefined> {
  if (!document) return undefined;
  const lines = environmentsOf(document).flatMap(({ name, declaration }) =>
    declaration.testing
      ? [
          `- ${name}: testing profile \`${declaration.testing}\` — its actors and services name \`secret://\` references or \`var://KEY\` stored variables, never values; read it with \`GET /api/projects/${projectId}/testing-profiles/${declaration.testing}\`.`,
        ]
      : [],
  );
  if (lines.length === 0) return undefined;
  const [acting, variables] = await Promise.all([
    taughtBody(
      'prompt-test-creds-acting',
      {
        judgingJobs: JUDGING_JOB_TYPES.join(', '),
        secretsRoute: `GET /api/jobs/${SELF_JOB}/testing-profiles/<profile>/secrets`,
        selfJob: SELF_JOB,
      },
      projectId,
    ),
    taughtBody('prompt-test-creds-variables', { projectId, selfJob: SELF_JOB }, projectId),
  ]);
  return [...lines, acting, variables].join('\n');
}

/** What each named testing profile says its environment does NOT have. */
export function renderTestNotes(
  document: ProjectDocument | null,
  profiles: ReadonlyMap<string, TestingProfile>,
): string | undefined {
  if (!document) return undefined;
  const lines: string[] = [];
  for (const { name, declaration } of environmentsOf(document)) {
    const profile = declaration.testing ? profiles.get(declaration.testing) : undefined;
    for (const limit of profile?.limits ?? []) lines.push(`- ${name}: ${limit.note}`);
  }
  return lines.length > 0 ? lines.join('\n') : undefined;
}
