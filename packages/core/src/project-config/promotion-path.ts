import type { DeploymentTrigger, EnvironmentDeclaration, ProjectDocument } from './schema.js';

export type Promotion = ProjectDocument['promotions'][number];

/**
 * How many promotions a landed change may cross to reach the branch production deploys from.
 * The release agent reads the procedure and performs one crossing; a longer chain is declarable
 * but nothing performs the middle of it, so a document declaring one is refused at write
 * (`rules.ts`, PROMOTION_CHAIN_UNSUPPORTED) rather than left to be skipped at the first release.
 */
export const MAX_PERFORMED_CROSSINGS = 1;

function crossingsTo(
  promotions: readonly Promotion[],
  from: string,
  to: string,
): Promotion[] | null {
  const queue: { at: string; trail: Promotion[] }[] = [{ at: from, trail: [] }];
  const seen = new Set([from]);
  while (queue.length > 0) {
    const { at, trail } = queue.shift() as { at: string; trail: Promotion[] };
    if (at === to) return trail;
    for (const p of promotions.filter((q) => q.from === at && !seen.has(q.to))) {
      seen.add(p.to);
      queue.push({ at: p.to, trail: [...trail, p] });
    }
  }
  return null;
}

export interface NamedEnvironment {
  name: string;
  declaration: EnvironmentDeclaration;
}

export function bindingOf(env: NamedEnvironment): string | null {
  return 'binding' in env.declaration.deployment ? env.declaration.deployment.binding : null;
}

export function environmentsOf(document: ProjectDocument): NamedEnvironment[] {
  return Object.entries(document.environments).map(([name, declaration]) => ({
    name,
    declaration,
  }));
}

export function productionOf(document: ProjectDocument): NamedEnvironment | null {
  return environmentsOf(document).find((e) => e.declaration.tier === 'production') ?? null;
}

/**
 * One place an environment serves (ISS-1077): its own deployment is its first site, named by the
 * environment; each of its `sites` is another, with its own binding, trigger, origin and runtime
 * verification. A release deploys, judges and records every one.
 */
export interface EnvironmentSite {
  name: string;
  environment: string;
  deployment: EnvironmentDeclaration['deployment'];
  /** The deploy binding; null where the site is deployed outside Forge. */
  binding: string | null;
  trigger: DeploymentTrigger | null;
  url: string | undefined;
  verification: EnvironmentDeclaration['verification'];
}

function siteOf(
  environment: string,
  name: string,
  decl: Pick<EnvironmentDeclaration, 'deployment' | 'url' | 'verification'>,
): EnvironmentSite {
  const { deployment } = decl;
  return {
    name,
    environment,
    deployment,
    binding: 'binding' in deployment ? deployment.binding : null,
    trigger: 'trigger' in deployment ? deployment.trigger : null,
    url: decl.url,
    verification: decl.verification,
  };
}

/** Every site of an environment, its own deployment first; a single-binding environment is one site. */
export function sitesOf(env: NamedEnvironment): EnvironmentSite[] {
  return [
    siteOf(env.name, env.name, env.declaration),
    ...(env.declaration.sites ?? []).map((s) => siteOf(env.name, s.name, s)),
  ];
}

/** The production environment's sites, or none where it declares no production. */
export function productionSitesOf(document: ProjectDocument): EnvironmentSite[] {
  const production = productionOf(document);
  return production ? sitesOf(production) : [];
}

/**
 * An environment and each of its further sites, every one read as an environment of its own: a site
 * by its name, its own binding, origin and runtime verification (ISS-1077). What a deployed-state
 * read reads, so each site's deployment record is its own application's, never the environment's.
 */
export function deployedPlacesOf(env: NamedEnvironment): NamedEnvironment[] {
  const { sites, ...own } = env.declaration;
  return [
    { name: env.name, declaration: own },
    ...(sites ?? []).map((site) => ({
      name: site.name,
      declaration: {
        tier: own.tier,
        ...(own.deploysFrom === undefined ? {} : { deploysFrom: own.deploysFrom }),
        deployment: site.deployment,
        ...(site.url === undefined ? {} : { url: site.url }),
        ...(site.verification === undefined ? {} : { verification: site.verification }),
      },
    })),
  ];
}

export function defaultBranchOf(document: ProjectDocument | null | undefined): string | null {
  return document?.source.type === 'git' ? document.source.git.defaultBranch : null;
}

const BASE_TARGET = 'base';

/** The branch a merge mark's target names: `base`, as the merge door teaches, is the base branch (ISS-2342). */
export function markedBranchOf(
  document: ProjectDocument | null | undefined,
  target: string,
): string {
  return target === BASE_TARGET ? (defaultBranchOf(document) ?? target) : target;
}

export function markTargetsOf(
  document: ProjectDocument | null | undefined,
  branch: string,
): string[] {
  return [...new Set([branch, BASE_TARGET])].filter((t) => markedBranchOf(document, t) === branch);
}

/**
 * The branches a change request merging OUT of promotes what already landed, never lands new work:
 * the branch work lands on, and the source of each promotion the document declares (adminhub-api
 * !5020, release/stg into release/production, 2026-10-27, read as the landing of every issue it held).
 */
export function promotionSourcesOf(document: ProjectDocument | null | undefined): string[] {
  if (!document) return [];
  const landing = defaultBranchOf(document);
  return [...new Set([...(landing ? [landing] : []), ...document.promotions.map((p) => p.from)])];
}

/** Where work lands and where production deploys from, and the promotions between them. */
interface ReleaseLanding {
  /** `source.git.defaultBranch`, where work lands; null on a project with no git source. */
  defaultBranch: string | null;
  production: NamedEnvironment | null;
  /** The branch production deploys from; undefined where it declares none. */
  target: string | undefined;
  /** The promotions from the landing branch to `target`: empty where either end is undeclared, null where `target` is unreached. */
  crossings: Promotion[] | null;
}

export function releaseLandingOf(document: ProjectDocument): ReleaseLanding {
  const defaultBranch = defaultBranchOf(document);
  const production = productionOf(document);
  const target = production?.declaration.deploysFrom;
  const crossings =
    defaultBranch === null || target === undefined
      ? []
      : crossingsTo(document.promotions, defaultBranch, target);
  return { defaultBranch, production, target, crossings };
}
