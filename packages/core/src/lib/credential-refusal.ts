/**
 * A host that rejected the credential the tracker holds (HTTP 401 or 403 on a request) says so in the
 * words `credentialRefusalIn` reads back, naming the status and the repository and never the
 * credential, so a reader that carries only text (an ancestry answer's `unread`) still tells a
 * rejected credential from a repository that could not be read (ISS-1757).
 */
export function credentialRefusedText(host: string, repository: string, status: number): string {
  return `credential refused (HTTP ${status}) by ${host} for ${repository}: the access token the tracker holds for this repository was rejected, so nothing was read and no ancestry is known (unknown, not negative); the seat that holds access to ${repository} replaces the credential`;
}

const CREDENTIAL_REFUSED = /credential refused \(HTTP (401|403)\) by (\S+) for (\S+?):/;

/** The credential refusal `text` carries, as its words name it; null where it names none. */
export function credentialRefusalIn(
  text: string,
): { status: number; host: string; repository: string; text: string } | null {
  const found = CREDENTIAL_REFUSED.exec(text);
  if (!found) return null;
  const start = found.index;
  const end = text.indexOf('replaces the credential', start);
  return {
    status: Number(found[1]),
    host: found[2] as string,
    repository: found[3] as string,
    text: end < 0 ? text.slice(start) : text.slice(start, end + 'replaces the credential'.length),
  };
}
