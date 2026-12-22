// A master's read of the project's testing credentials (ISS-1659, REQ-122 BC-56). A master working
// outside a job and outside a declared run, as it does to walk the product in a browser, was refused
// TESTING_SECRETS_NOT_A_JOB_CREDENTIAL with no way forward. It now asks by name: the one actor,
// service or ref of a testing profile, and the environment it reads it on. The grant is the project's
// Forge config: an environment that names the profile (`environments.<name>.testing`) hands it to the
// project's live master, and nothing else does. Each grant is one row of the project's credential
// audit (`project_variable_events`, act `delivered`, as the acting door writes it), committed before
// the value leaves and never holding it, and the value goes to the scrubber for the master's session.
// A caller that is no master of the project, an environment that does not name the profile and an
// environment left unnamed where several could be are refused by name.

import { and, eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { projectVariableEvents } from '../db/schema-project-variables.js';
import type { PatPrincipal } from '../middleware/require-pat.js';
import { projectConfigPorts } from './ports.js';
import { environmentsOf } from './promotion-path.js';
import { readProjectConfig } from './service.js';
import {
  decryptedValues,
  judgedDeployment,
  profileRefs,
  refuse,
  type SecretChoice,
  type TestingSecretsOutcome,
} from './testing-secret-values.js';

/** The project a master reads for: the one its credential is bound to or fenced to, else the one it names. */
export function masterProjectOf(principal: PatPrincipal, named: string | null): string | null {
  const fence = principal.boundProjectId
    ? [principal.boundProjectId]
    : principal.projectIds && principal.projectIds.length > 0
      ? principal.projectIds
      : null;
  if (named === null) return fence?.length === 1 ? (fence[0] ?? null) : null;
  return fence && !fence.includes(named) ? null : named;
}

/**
 * The master's read, or null where the call is no master of a project it reaches: the caller keeps
 * its own refusal then. Its environment is the one the call names, else the one environment the
 * project's config names the profile on.
 */
export async function resolveForMaster(args: {
  principal: PatPrincipal & { deviceId: string };
  profileId: string;
  asked: SecretChoice | null;
  environment: string | null;
  project: string | null;
  run?: string | null;
}): Promise<TestingSecretsOutcome | null> {
  const { principal, profileId } = args;
  const projectId = masterProjectOf(principal, args.project);
  if (!projectId) return null;
  const session = await projectConfigPorts().liveMasterSessionOf({
    deviceId: principal.deviceId,
    projectId,
  });
  if (!session) return null;

  const project = await readProjectConfig(projectId);
  if (!project) {
    return refuse(
      422,
      'TESTING_SECRETS_NO_PROJECT_DOCUMENT',
      `project ${projectId} declares no project document, so no environment names a testing profile.`,
    );
  }
  const declared = environmentsOf(project.document);
  const naming = declared.filter((e) => e.declaration.testing === profileId);
  let environment: string;
  if (args.environment !== null) {
    const found = declared.find((e) => e.name === args.environment);
    if (!found) {
      return refuse(
        422,
        'TESTING_ENVIRONMENT_UNDECLARED',
        `the project declares no environment \`${args.environment}\`; it declares ${declared.map((e) => e.name).join(', ') || 'none'}. Nothing was read.`,
        { named: args.environment },
      );
    }
    if (found.declaration.testing !== profileId) {
      return refuse(
        422,
        'TESTING_PROFILE_NOT_NAMED',
        `environment \`${found.name}\`, which the master named, names ${found.declaration.testing ? `testing profile \`${found.declaration.testing}\`` : 'no testing profile'}, not \`${profileId}\`. Project config grants a profile to the environments that name it (\`environments.<name>.testing\`): ${naming.length > 0 ? `\`${profileId}\` is named by ${naming.map((e) => e.name).join(', ')}` : `no environment names \`${profileId}\`; a project admin names it in the project document (PUT /api/projects/${projectId}/config)`}. Nothing was read.`,
        { named: found.name, naming: naming.map((e) => e.name) },
      );
    }
    environment = found.name;
  } else if (naming.length === 1) {
    environment = naming[0]?.name as string;
  } else {
    return refuse(
      422,
      'TESTING_SECRETS_ENVIRONMENT_AMBIGUOUS',
      naming.length === 0
        ? `no environment of project ${projectId} names testing profile \`${profileId}\`, so project config grants it to nobody; a project admin names it on the environment it judges (\`environments.<name>.testing\`, PUT /api/projects/${projectId}/config). Nothing was read.`
        : `testing profile \`${profileId}\` is named by ${naming.map((e) => e.name).join(', ')}, and a master reads it on one: pass environment=<name>. Nothing was read.`,
      { naming: naming.map((e) => e.name) },
    );
  }

  const refs = await profileRefs(
    projectId,
    profileId,
    `environment \`${environment}\` names`,
    args.asked,
  );
  if (!refs.ok) return refs;
  const values = await decryptedValues(projectId, profileId, refs.wanted, environment);
  if (!values.ok) return values;

  await db.insert(projectVariableEvents).values(
    refs.wanted.map((ref) => ({
      projectId,
      variableId: null,
      act: 'delivered' as const,
      key: ref,
      environment,
      actorId: principal.userId,
      actorTokenId: principal.tokenId,
      agency: principal.agency,
      detail: {
        testingRead: {
          reader: 'master',
          box: principal.deviceId,
          session,
          ...(args.run ? { run: args.run } : {}),
          profile: profileId,
          environment,
        },
      },
    })),
  );
  projectConfigPorts().rememberHandedOut(
    session,
    values.secrets.map((s) => s.value),
  );
  return {
    ok: true,
    resolved: {
      jobId: null,
      master: { session },
      environment,
      profileId,
      secrets: values.secrets,
      deployment: judgedDeployment(project.document, environment),
    },
  };
}

const TESTING_READ = and(
  eq(projectVariableEvents.act, 'delivered'),
  sql`${projectVariableEvents.detail} ? 'testingRead'`,
);

/** The refs each master session read at this door, by project: what the scrubber takes back out, after a restart too. */
export async function projectTestingSecretRefsOfSession(
  sessionId: string,
): Promise<Array<{ projectId: string; refs: string[] }>> {
  const rows = await db
    .select({ projectId: projectVariableEvents.projectId, key: projectVariableEvents.key })
    .from(projectVariableEvents)
    .where(
      and(
        TESTING_READ,
        sql`${projectVariableEvents.detail} -> 'testingRead' ->> 'session' = ${sessionId}`,
      ),
    );
  const byProject = new Map<string, Set<string>>();
  for (const r of rows) {
    const refs = byProject.get(r.projectId) ?? new Set<string>();
    refs.add(r.key);
    byProject.set(r.projectId, refs);
  }
  return [...byProject].map(([projectId, refs]) => ({ projectId, refs: [...refs] }));
}
