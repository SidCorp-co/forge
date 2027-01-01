// A named secret written through the one variables route (ISS-2411): POST with its
// `secret://<scope>/<name>` key where none is held, PUT by its variable id where one is, and its
// sign-in keys merged by PATCH on that id. The id is read from the store, as GET …/variables lists it.

import { namedSecretRow } from '../../src/project-config/variables-store.js';
import { type ApiResponse, api } from './api.js';

export type NamedSecretCall = {
  method: 'POST' | 'PUT';
  path: string;
  body: Record<string, unknown>;
};

/** The call that writes `secret://<scope>/<name>` now: POST where none is held, PUT by id where one is. */
export async function namedSecretCall(
  projectId: string,
  scope: string,
  name: string,
  value: string,
  more: Record<string, unknown> = {},
): Promise<NamedSecretCall> {
  const held = await namedSecretRow(projectId, scope, name);
  return held
    ? {
        method: 'PUT',
        path: `/api/projects/${projectId}/variables/${held.id}`,
        body: { baseVersion: held.version, value, ...more },
      }
    : {
        method: 'POST',
        path: `/api/projects/${projectId}/variables`,
        body: {
          key: `secret://${scope}/${name}`,
          value,
          environment: null,
          secret: true,
          protected: false,
          ...more,
        },
      };
}

export async function writeNamedSecret(
  token: string | null,
  projectId: string,
  scope: string,
  name: string,
  value: string,
  more: Record<string, unknown> = {},
): Promise<ApiResponse> {
  const call = await namedSecretCall(projectId, scope, name, value, more);
  return api(token, call.method, call.path, call.body);
}

/** The path that merges sign-in keys into `secret://<scope>/<name>`, by its variable id. */
export async function namedSecretMergePath(
  projectId: string,
  scope: string,
  name: string,
): Promise<string> {
  const held = await namedSecretRow(projectId, scope, name);
  return `/api/projects/${projectId}/variables/${held?.id ?? '00000000-0000-4000-8000-000000000000'}`;
}

export async function mergeNamedSecret(
  token: string | null,
  projectId: string,
  scope: string,
  name: string,
  body: unknown,
): Promise<ApiResponse> {
  return api(token, 'PATCH', await namedSecretMergePath(projectId, scope, name), body);
}
