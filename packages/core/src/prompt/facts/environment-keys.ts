import { JUDGING_JOB_TYPES, SELF_JOB } from '@forge/contracts/project-config';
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
export function renderTestCreds(
  projectId: string,
  document: ProjectDocument | null,
): string | undefined {
  if (!document) return undefined;
  const lines = environmentsOf(document).flatMap(({ name, declaration }) =>
    declaration.testing
      ? [
          `- ${name}: testing profile \`${declaration.testing}\` — its actors and services name \`secret://\` references or \`var://KEY\` stored variables, never values; read it with \`GET /api/projects/${projectId}/testing-profiles/${declaration.testing}\`.`,
        ]
      : [],
  );
  if (lines.length === 0) return undefined;
  const route = `GET /api/jobs/${SELF_JOB}/testing-profiles/<profile>/secrets`;
  lines.push(
    `- To act as an actor, a ${JUDGING_JOB_TYPES.join(', ')} job on a box runs \`forge-runner judge-login <profile> <actor> --run <run>\`: it signs in itself at the deployment judged and writes only a session (a header file for \`curl -H @<file>\` and a Playwright storage state), printing their paths; the password never reaches the job, so never open, print or measure either file, and a sign-in it cannot make is refused by name, never worked around by reading the value. To run a command with the session or with a service's credential, \`forge-runner judge-exec <profile> --actor <actor> -- <command>\` (or \`--service <service>\`) puts it in the command's environment (\`FORGE_SECRET\`, \`FORGE_SESSION_HEADER\`) and takes it out of what the command prints, writing no file. The value is read at \`${route}?actor=<actor>\` (or \`?service=<service>\`, or \`?ref=<secret ref>\`), which answers it whole; a read naming none is refused. A job sends its credential (\`Authorization: Bearer $FORGE_PAT\`). The route answers only the job that credential runs, and only for the profile of the environment deploying the branch its issue's merge mark landed on; every other caller and profile is refused by name. A run a master declared reads under its box's credential, not \`$FORGE_PAT\`: \`forge-runner api jobs/${SELF_JOB}/testing-profiles/<profile>/secrets?actor=<actor>\` from inside its own checkout goes out on that credential with the run's id in place of \`${SELF_JOB}\`; from anywhere else, send the run id itself. Each read is audited and each value scrubbed from this job's output. Never write a credential into a comment, a commit or a prompt.`,
  );
  lines.push(
    `- The project's environment variables are listed by name at \`GET /api/projects/${projectId}/variables\`; a run receives the values effective on the environment it targets with \`GET /api/jobs/${SELF_JOB}/variables/<environment>\` (optionally \`?key=KEY\`, repeated), under the credential above. A change a run needs is proposed with \`POST /api/projects/${projectId}/variables/proposals\` and takes effect when a holder of env.manage approves it (the project's master writes it itself where the tier lets an agent configure). A key under \`withheld\` is protected, and \`withheldWhy\` names which run reads it and the ruling this run lacks: land an issue on that branch, or ask the project admin it names once, in plain words, naming the act and the environment.`,
  );
  return lines.join('\n');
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
