// Where a variable, secret or credential is stored, across every project the caller can read
// (ISS-2092 criterion 16; owner ruling 2026-12-25 16:02Z): an agent that searched one project's
// variables concluded "missing" while the credential stood in another project (HP HOME admin, anhome,
// 2026-12-25). This reads names, refs and the descriptions a testing profile gives its credentials,
// over the projects the caller's grants already reach (its token's fence included), and answers names
// and projects only: no value is read here, so none can be answered.

import { secretRefOf } from '@forge/contracts/project-config';
import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { organizationMembers, projectMembers, projects } from '../db/schema.js';
import { type ProjectReader, visibleProjectsWhere } from '../lib/authz.js';
import { listSecretNames, listTestingProfiles } from './service.js';
import { listAllValues } from './variables-store.js';

export type StoredKind = 'variable' | 'secret' | 'testing-actor' | 'testing-service';

/** One thing stored in one project, as a lookup sees it: its name and where, never its value. */
export interface StoredItem {
  kind: StoredKind;
  name: string;
  /** The reference a document names it by (`secret://<scope>/<name>`, a variable's key). */
  ref: string;
  environment: string | null;
  /** What it is for, as its project wrote it: a testing actor's role, a service's access. */
  description: string | null;
}

export interface StoredHit extends StoredItem {
  project: { id: string; slug: string; name: string };
  /** The project the lookup was made from. */
  here: boolean;
  /** The words of the query this item carries; `whole` where it carries every one. */
  matched: string[];
  whole: boolean;
  /** Where its project lists it; its value is read there by whoever that project grants it to. */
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

/** Words that name no stored thing: filler around the name an agent asks for. */
const FILLER = new Set(
  'a an the of for in on at to is are be and or where which what who whose stored kept held our my its it this that some any we i need find look up lookup credential credentials'.split(
    ' ',
  ),
);

/** The words a query asks for: lower-case runs of letters and digits, filler dropped, each once. */
export function termsOf(query: string): string[] {
  const words = query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1 && !FILLER.has(w));
  return [...new Set(words)];
}

/** An item's text as a term is looked for in it: letters and digits only, so HP HOME finds HPHOME. */
const flat = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');

/** The terms an item carries in its name, ref or description. */
export function matchedTerms(terms: readonly string[], item: StoredItem): string[] {
  const hay = flat(`${item.name} ${item.ref} ${item.description ?? ''}`);
  return terms.filter((t) => hay.includes(t));
}

/** An item is a hit where it carries at least half the terms; one term is a hit alone. */
const enough = (terms: readonly string[], matched: readonly string[]) =>
  matched.length > 0 && matched.length >= Math.ceil(terms.length / 2);

/** What one project stores, by name: its variables, its secrets and its testing profiles' credentials. */
export async function storedIn(projectId: string): Promise<StoredItem[]> {
  const [variables, secrets, profiles] = await Promise.all([
    listAllValues(projectId),
    listSecretNames(projectId),
    listTestingProfiles(projectId),
  ]);
  const items: StoredItem[] = variables.map((v) => ({
    kind: v.key.startsWith('secret://') ? 'secret' : 'variable',
    name: v.key,
    ref: v.key.startsWith('secret://')
      ? v.key
      : `${v.key}${v.environment ? `@${v.environment}` : ''}`,
    environment: v.environment,
    description: `${v.type} variable${v.protected ? ', protected' : ''}`,
  }));
  const named = new Set(items.map((i) => i.ref));
  for (const s of secrets) {
    if (!named.has(s.ref)) items.push(secretItem(s.scope, s.name));
  }
  for (const p of profiles) items.push(...profileItems(p.profileId, p.document));
  return items;
}

const secretItem = (scope: string, name: string): StoredItem => ({
  kind: 'secret',
  name: `${scope}/${name}`,
  ref: secretRefOf(scope, name),
  environment: null,
  description: null,
});

type ProfileDocument = Awaited<ReturnType<typeof listTestingProfiles>>[number]['document'];

function profileItems(profile: string, document: ProfileDocument): StoredItem[] {
  return [
    ...Object.entries(document.actors).map(([actor, a]) => ({
      kind: 'testing-actor' as const,
      name: `${profile}/${actor}`,
      ref: a.credential,
      environment: null,
      description: `testing profile ${profile} actor, role ${a.role}`,
    })),
    ...Object.entries(document.services).map(([service, s]) => ({
      kind: 'testing-service' as const,
      name: `${profile}/${service}`,
      ref: s.credential,
      environment: null,
      description: `testing profile ${profile} service, ${s.access}`,
    })),
  ];
}

/** The projects `reader` can read, by its grants and its token's fence: what the lookup may search. */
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

/** The lookup: every readable project's stored names, the hits ranked, at most FOUND_MAX answered. */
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
