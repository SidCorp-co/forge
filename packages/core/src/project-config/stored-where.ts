// ISS-2092: where a variable, secret or testing credential is stored across the projects the caller reads, names only.
import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { organizationMembers, projectMembers, projects } from '../db/schema.js';
import { type ProjectReader, visibleProjectsWhere } from '../lib/authz.js';
import { listSecretNames, listTestingProfiles } from './service.js';
import { listAllValues, namedSecretRefOf } from './variables-store.js';

export type StoredKind = 'variable' | 'secret' | 'testing-actor' | 'testing-service';

/** A `scheme://path` ref, given split: the secret scrubber reads a whole `secret:` ref as a credential. */
export interface StoredRef {
  scheme: string;
  path: string;
}

export interface StoredItem {
  kind: StoredKind;
  name: string;
  ref: StoredRef;
  environment: string | null;
  description: string | null;
}

export interface StoredHit extends StoredItem {
  project: { id: string; slug: string; name: string };
  here: boolean;
  matched: string[];
  whole: boolean;
  listAt: string;
}

export interface StoredWhereAnswer {
  query: string;
  terms: string[];
  searched: { projects: number; fenced: boolean };
  found: StoredHit[];
  returned: number;
  more: number;
  says: string;
}

const FOUND_MAX = 50;

const FILLER = new Set(
  'a an the of for in on at to is are be and or where which what who whose stored kept held our my its it this that some any we i need find look up lookup credential credentials'.split(
    ' ',
  ),
);

export function termsOf(query: string): string[] {
  const words = query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1 && !FILLER.has(w));
  return [...new Set(words)];
}

const flat = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');

export function matchedTerms(terms: readonly string[], item: StoredItem): string[] {
  const hay = flat(`${item.name} ${item.ref.path} ${item.description ?? ''}`);
  return terms.filter((t) => hay.includes(t));
}

const enough = (terms: readonly string[], matched: readonly string[]) =>
  matched.length > 0 && matched.length >= Math.ceil(terms.length / 2);

export async function storedIn(projectId: string): Promise<StoredItem[]> {
  const [variables, secrets, profiles] = await Promise.all([
    listAllValues(projectId),
    listSecretNames(projectId),
    listTestingProfiles(projectId),
  ]);
  const items: StoredItem[] = variables.map((v) => {
    const secret = namedSecretRefOf(v);
    return {
      kind: secret ? 'secret' : 'variable',
      name: secret ?? v.key,
      ref: secret ? { scheme: 'secret', path: secret } : { scheme: 'var', path: v.key },
      environment: v.environment,
      description: `${v.secret ? 'secret' : 'plain'} variable${v.protected ? ', protected' : ''}`,
    };
  });
  const named = new Set(items.filter((i) => i.kind === 'secret').map((i) => i.name));
  for (const s of secrets) {
    if (!named.has(`${s.scope}/${s.name}`)) items.push(secretItem(s.scope, s.name));
  }
  // a testing slot declared before its value is owed, not stored (ISS-2095 c62)
  const valued = new Set(secrets.map((s) => s.ref));
  for (const p of profiles) {
    items.push(
      ...profileItems(p.profileId, p.document).filter(
        (i) => i.ref.scheme !== 'secret' || valued.has(`secret://${i.ref.path}`),
      ),
    );
  }
  return items;
}

const secretItem = (scope: string, name: string): StoredItem => ({
  kind: 'secret',
  name: `${scope}/${name}`,
  ref: { scheme: 'secret', path: `${scope}/${name}` },
  environment: null,
  description: null,
});

function refOf(uri: string): StoredRef {
  const m = /^([a-z][a-z0-9+.-]*):\/\/(.+)$/.exec(uri);
  return m?.[1] && m[2] ? { scheme: m[1], path: m[2] } : { scheme: 'var', path: uri };
}

type ProfileDocument = Awaited<ReturnType<typeof listTestingProfiles>>[number]['document'];

function profileItems(profile: string, document: ProfileDocument): StoredItem[] {
  return [
    ...Object.entries(document.actors).map(([actor, a]) => ({
      kind: 'testing-actor' as const,
      name: `${profile}/${actor}`,
      ref: refOf(a.credential),
      environment: null,
      description: `testing profile ${profile} actor, role ${a.role}`,
    })),
    ...Object.entries(document.services).map(([service, s]) => ({
      kind: 'testing-service' as const,
      name: `${profile}/${service}`,
      ref: refOf(s.credential),
      environment: null,
      description: `testing profile ${profile} service, ${s.access}`,
    })),
  ];
}

export async function readableProjects(reader: ProjectReader) {
  return db
    .selectDistinct({ id: projects.id, slug: projects.slug, name: projects.name })
    .from(projects)
    .leftJoin(
      projectMembers,
      and(eq(projectMembers.projectId, projects.id), eq(projectMembers.userId, reader.userId)),
    )
    .leftJoin(
      organizationMembers,
      and(
        eq(organizationMembers.orgId, projects.orgId),
        eq(organizationMembers.userId, reader.userId),
      ),
    )
    .where(and(...visibleProjectsWhere(projects.id, reader.fence)))
    .orderBy(projects.slug);
}

const rank = (a: StoredHit, b: StoredHit) =>
  Number(b.whole) - Number(a.whole) ||
  b.matched.length - a.matched.length ||
  Number(b.here) - Number(a.here) ||
  a.project.slug.localeCompare(b.project.slug) ||
  a.name.localeCompare(b.name);

export async function storedWhere(
  reader: ProjectReader,
  from: string,
  query: string,
): Promise<StoredWhereAnswer> {
  const terms = termsOf(query);
  const readable = terms.length > 0 ? await readableProjects(reader) : [];
  const held = await Promise.all(readable.map(async (p) => ({ p, items: await storedIn(p.id) })));
  const hits = held
    .flatMap(({ p, items }) => items.map((item) => hitOf(item, p, from, terms)))
    .filter((h): h is StoredHit => h !== null)
    .sort(rank);
  const found = hits.slice(0, FOUND_MAX);
  const searched = { projects: readable.length, fenced: reader.fence !== null };
  return {
    query,
    terms,
    searched,
    found,
    returned: found.length,
    more: hits.length - found.length,
    says: saysOf(terms, found, searched),
  };
}

function hitOf(
  item: StoredItem,
  project: { id: string; slug: string; name: string },
  from: string,
  terms: readonly string[],
): StoredHit | null {
  const matched = matchedTerms(terms, item);
  if (!enough(terms, matched)) return null;
  return {
    ...item,
    project,
    here: project.id === from,
    matched,
    whole: matched.length === terms.length,
    listAt: `GET /api/projects/${project.id}/${item.kind === 'variable' || item.kind === 'secret' ? 'variables' : 'config'}`,
  };
}

const FENCED =
  ' Your token is fenced to the projects it was granted, so a project outside that fence was not searched: a miss here is not "missing" until a person signed in to Forge, whose grants reach further, runs the same lookup.';

function saysOf(
  terms: readonly string[],
  found: readonly StoredHit[],
  searched: StoredWhereAnswer['searched'],
): string {
  const fence = searched.fenced ? FENCED : '';
  if (terms.length === 0) {
    return 'Your words named no stored thing: send the name you look for in a few words (HP HOME admin password, SENTRY token).';
  }
  if (found.length === 0) {
    return `Nothing stored under those words in the ${searched.projects} project${searched.projects === 1 ? '' : 's'} you can read, by name, ref or description. Try its other names before you say it is missing; where none finds it, it is the owner's to supply.${fence}`;
  }
  const elsewhere = found.filter((h) => !h.here).map((h) => h.project.slug);
  return `Found ${found.length} by name across the ${searched.projects} project${searched.projects === 1 ? '' : 's'} you can read${elsewhere.length > 0 ? `, ${new Set(elsewhere).size} of them not the project you asked from` : ''}: names only, never a value. A value is read where its project grants it (its listAt); one held in another project is not missing, so ask for it to be shared there or read with that project's grant.${fence}`;
}
