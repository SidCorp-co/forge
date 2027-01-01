// The signature core puts on a command (ISS-1847, REQ-126): the infra agent runs a command core
// signed, and reports it under that signature, so a result for a command that was never claimed, or
// for another one, is refused. The key is derived from the core's own secret with a fixed label;
// no new secret is stored, and none is written to a row.

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export type SignedCommand = {
  id: string;
  projectId: string;
  serverName: string;
  environment: string;
  action: string;
  params: Record<string, unknown>;
};

export const signedOf = (row: SignedCommand): SignedCommand => {
  const { id, projectId, serverName, environment, action, params } = row;
  return { id, projectId, serverName, environment, action, params };
};

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a < b ? -1 : 1,
    );
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export function signCommand(secret: string, command: SignedCommand): string {
  const key = createHmac('sha256', secret).update('forge/servers/command-signature/v1').digest();
  const paramsHash = createHash('sha256').update(canonical(command.params)).digest('hex');
  return createHmac('sha256', key)
    .update(
      [
        command.id,
        command.projectId,
        command.serverName,
        command.environment,
        command.action,
        paramsHash,
      ].join('\n'),
    )
    .digest('hex');
}

export function signatureMatches(expected: string, provided: string): boolean {
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(provided, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}
