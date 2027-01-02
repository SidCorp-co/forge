// whether a profile's actor signs in, as the last check a write or an org set's act kept (ISS-2413 c9)

import { parseSecretRef, secretRefOf } from '@forge/contracts/project-config';
import { and, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/client.js';
import { projectVariableEvents } from '../db/schema-project-variables.js';
import { declaredSharedSecrets } from './org-secrets-store.js';
import type { TestingProfile } from './policy-schema.js';

export const checkSchema = z.object({
  profile: z.string(),
  actor: z.string().optional(),
  service: z.string().optional(),
  environment: z.string().nullable(),
  answer: z.enum(['signs-in', 'refused', 'unconfirmed', 'unprobeable']),
  at: z.string().optional(),
  status: z.number().nullable().optional(),
  code: z.string().nullable().optional(),
  says: z.string(),
});

export type SignInCheck = z.infer<typeof checkSchema>;

export const SERVICE_NOT_PROBED =
  "not probed: a service's credential is used as itself, and nothing signs in with it";

export function whose(c: SignInCheck): string {
  const who = c.actor !== undefined ? `actor \`${c.actor}\`` : `service \`${c.service}\``;
  const where = c.environment === null ? '' : ` at environment \`${c.environment}\``;
  return `testing profile \`${c.profile}\` ${who}${where}`;
}

export interface ActorStanding {
  credential: string;
  /** true: it signed in at every environment tried; false: it cannot be used; null: not known. */
  usable: boolean | null;
  checkedAt: string | null;
  says: string;
  checks: SignInCheck[];
}

export interface ProfileStanding {
  actors: Record<string, ActorStanding>;
  services: Record<string, { credential: string; usable: null; says: string }>;
}

async function lastWrites(projectId: string, refs: string[]) {
  if (refs.length === 0) return new Map<string, { at: Date; detail: Record<string, unknown> }>();
  const rows = await db
    .select({
      key: projectVariableEvents.key,
      at: projectVariableEvents.at,
      detail: projectVariableEvents.detail,
    })
    .from(projectVariableEvents)
    .where(
      and(
        eq(projectVariableEvents.projectId, projectId),
        inArray(projectVariableEvents.key, refs),
        or(
          inArray(projectVariableEvents.act, ['created', 'updated']),
          and(
            eq(projectVariableEvents.act, 'delivered'),
            sql`${projectVariableEvents.detail} ? 'signIn'`,
          ),
        ),
      ),
    )
    .orderBy(desc(projectVariableEvents.at), desc(projectVariableEvents.id));
  const last = new Map<string, { at: Date; detail: Record<string, unknown> }>();
  for (const r of rows) if (!last.has(r.key)) last.set(r.key, { at: r.at, detail: r.detail });
  return last;
}

function againOf(projectId: string, ref: string, shared: boolean, profile: string) {
  const at = parseSecretRef(ref);
  if (!shared || !at)
    return { check: 'write it again to check it', fixed: 'Write the value again once it signs in' };
  const declare = `PUT /api/projects/${projectId}/org-secrets/${at.scope}/${at.name}`;
  const rewrite = `PUT /api/projects/${projectId}/testing-profiles/${profile}`;
  return {
    check: `${ref} is the organization's account set, which no write of this project changes; declare it again at ${declare} (a person's act) or write the profile again at ${rewrite} to check it`,
    fixed: `An org admin writes the set again once it signs in (PUT /api/orgs/<org id>/secrets/${at.scope}/${at.name}), or declare it again at ${declare} once the environment answers; either checks it`,
  };
}

function standingOf(
  profile: string,
  actor: string,
  ref: string,
  write: { at: Date; detail: Record<string, unknown> } | undefined,
  again: { check: string; fixed: string },
): ActorStanding {
  const base = { credential: ref, checkedAt: write?.at.toISOString() ?? null, checks: [] };
  if (!write) {
    return {
      ...base,
      usable: null,
      says: `no sign-in check is recorded for the value stored at ${ref}; ${again.check}`,
    };
  }
  const recorded = z.array(checkSchema).safeParse(write.detail.signIn ?? []);
  if (!recorded.success) {
    return {
      ...base,
      usable: null,
      says: `the check recorded with the write of ${ref} does not read as a sign-in check; ${again.check}`,
    };
  }
  const checks = recorded.data.filter((c) => c.profile === profile && c.actor === actor);
  const at = base.checkedAt;
  if (checks.length === 0) {
    return {
      ...base,
      usable: null,
      says: `${ref} was written at ${at}, when testing profile \`${profile}\` did not name it as actor \`${actor}\`'s credential, so no check of it is recorded; ${again.check}`,
    };
  }
  const failed = checks.filter((c) => c.answer === 'unconfirmed' || c.answer === 'refused');
  if (failed.length > 0) {
    return {
      ...base,
      checks,
      usable: false,
      says: `unusable: the check at ${at} found no sign-in — ${failed.map((c) => `${whose(c)}: ${c.says}`).join('; ')}. ${again.fixed}`,
    };
  }
  const unprobed = checks.filter((c) => c.answer === 'unprobeable');
  if (unprobed.length > 0) {
    return {
      ...base,
      checks,
      usable: null,
      says: `not probed at ${at}: ${unprobed.map((c) => c.says).join('; ')}`,
    };
  }
  return {
    ...base,
    checks,
    usable: true,
    says: `signed in at ${at}: ${checks.map((c) => c.says).join('; ')}`,
  };
}

export async function signInStandings(
  projectId: string,
  profiles: { profileId: string; document: TestingProfile }[],
): Promise<Map<string, ProfileStanding>> {
  const refs = [
    ...new Set(profiles.flatMap((p) => Object.values(p.document.actors).map((a) => a.credential))),
  ];
  const [writes, declared] = await Promise.all([
    lastWrites(projectId, refs),
    refs.length === 0 ? [] : declaredSharedSecrets(projectId),
  ]);
  const shared = new Set(declared.map((d) => secretRefOf(d.scope, d.name)));
  const out = new Map<string, ProfileStanding>();
  for (const { profileId, document } of profiles) {
    const actors: ProfileStanding['actors'] = {};
    for (const [actor, { credential }] of Object.entries(document.actors)) {
      const again = againOf(projectId, credential, shared.has(credential), profileId);
      actors[actor] = standingOf(profileId, actor, credential, writes.get(credential), again);
    }
    const services: ProfileStanding['services'] = {};
    for (const [service, { credential }] of Object.entries(document.services)) {
      services[service] = { credential, usable: null, says: SERVICE_NOT_PROBED };
    }
    out.set(profileId, { actors, services });
  }
  return out;
}
