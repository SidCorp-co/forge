// The one write route a named secret (`secret://<scope>/<name>`) is written and merged at (ISS-2411).

/** The call that writes `ref`: POST a new entry, or PUT the stored one by its variable id. */
export function namedSecretWriteDoor(projectId: string, ref: string, variable?: string): string {
  const at = `/api/projects/${projectId}/variables`;
  return variable
    ? `PUT ${at}/${variable} { baseVersion, value }`
    : `POST ${at} {"key":"${ref}","value":…,"environment":null,"secret":true,"protected":false}`;
}

/** The call that merges keys into `ref`'s JSON value, by its variable id (GET …/variables lists it with its ref). */
export function namedSecretMergeDoor(projectId: string, ref: string, variable?: string): string {
  return `PATCH /api/projects/${projectId}/variables/${variable ?? `<the id of ${ref}>`}`;
}
