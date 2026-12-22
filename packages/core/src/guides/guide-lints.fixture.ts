import { readFileSync } from 'node:fs';

export const contract = JSON.parse(
  readFileSync(new URL('../../contracts/forge-api.openapi.json', import.meta.url), 'utf8'),
) as { paths: Record<string, Record<string, unknown>> };

export type Paths = Record<string, Record<string, unknown>>;
export interface Cited {
  method: string;
  path: string;
}

export const CITED = /\b(GET|POST|PUT|PATCH|DELETE)\s+(\/api\/[^\s`'"(),;|]+)/g;
const isParam = (segment: string) => /^[:<{]/.test(segment);

export function citedRoutes(body: string): Cited[] {
  return [...body.matchAll(CITED)].map(([, method, raw]) => ({
    method: method ?? '',
    path: (raw ?? '')
      .split('?')[0]
      ?.replace(/[.:]+$/, '')
      .replace(/\.md$/, '') as string,
  }));
}

export function mounted({ method, path }: Cited, paths: Paths): boolean {
  const cited = path.split('/');
  return Object.entries(paths).some(([served, methods]) => {
    const parts = served.split('/');
    return (
      parts.length === cited.length &&
      method.toLowerCase() in methods &&
      parts.every((part, i) =>
        isParam(part) ? true : !isParam(cited[i] ?? '') && part === cited[i],
      )
    );
  });
}

export function unmountedRoutes(body: string, paths: Paths): string[] {
  return citedRoutes(body)
    .filter((c) => !mounted(c, paths))
    .map((c) => `${c.method} ${c.path}`);
}

export function pluginCommands(body: string): string[] {
  return [...body.matchAll(/`(forge [a-z][^`]*)`/g)].map(([, command]) => command ?? '');
}

export const issueKeys = (body: string): string[] =>
  [...body.matchAll(/\bISS-\d+\b/g)]
    .filter((m) => !/such as \\?`$/.test(body.slice(Math.max(0, (m.index ?? 0) - 10), m.index)))
    .map((m) => m[0]);
