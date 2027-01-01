import { hostOf, parseRepository } from '@forge/contracts/git-repository';
import {
  type BindingWithConnection,
  decryptConnectionSecrets,
  effectiveConfig,
  findBindingWithConnectionById,
  forgeReads,
  getIntegration,
  grantHolds,
  holdersToAsk,
  listBindingsForProject,
  listIntegrations,
  notGrantedMessage,
} from '../index.js';
import { sourceDoorFor } from './access.js';
import { SourceHostUnavailable } from './errors.js';
import type { SourceHost, SourceHostFactory } from './types.js';

/** `kernel` reads and merges for Forge itself; `agent` is an agent's verb and needs the grant. */
type SourceHostPurpose = 'kernel' | 'agent';

/** The host name `source.git.repository` is served from, or null where none is declared or it is a local path. */
export function hostOfRepository(repository: string | null): string | null {
  return repository ? hostOf(repository) : null;
}

function factoryOf(provider: string): SourceHostFactory | undefined {
  return getIntegration(provider)?.sourceHost;
}

/**
 * A change request as its host writes it: `!12` on a host of merge requests, `#12` on one of pull
 * requests. A host no provider serves has no way to write it, and is said so rather than guessed.
 */
export function changeRequestLabelOf(host: string, number: number): string {
  const sigil = factoryOf(host)?.sigil;
  if (!sigil) {
    throw new Error(
      `no registered provider serves \`${host}\` as a source host, so its change request ${number} cannot be written as that host writes it`,
    );
  }
  return `${sigil}${number}`;
}

/** Every provider a project's repository can live on, for a refusal that names them. */
function hostProviders(): string[] {
  return listIntegrations()
    .filter((d) => d.sourceHost !== undefined)
    .map((d) => d.provider);
}

function buildFrom(pair: BindingWithConnection, purpose: SourceHostPurpose = 'agent'): SourceHost {
  const factory = factoryOf(pair.binding.provider);
  if (!factory) {
    throw new SourceHostUnavailable(
      'no_binding',
      `binding ${pair.binding.id} is a \`${pair.binding.provider}\` binding, and \`${pair.binding.provider}\` is not a host a repository lives on — the source hosts are ${hostProviders().join(', ')}`,
      pair.binding.id,
    );
  }
  return factory.build({
    bindingId: pair.binding.id,
    config: effectiveConfig(pair),
    secrets: decryptConnectionSecrets(pair.connection),
    ...(purpose === 'kernel' ? { background: true } : {}),
  });
}

/**
 * The host a project's repository is read and written through, or the refusal naming why not.
 *
 * Candidates are the project's bindings of every provider declaring `sourceHost`, oldest first.
 * Where the project document declares a repository, only a binding serving that repository's host
 * is a candidate: a GitHub binding on a project whose repository is on gitlab.com is refused as
 * `host_mismatch`, never read as if it reached that repository. A `kernel` read takes only active
 * bindings, so a project with none answers `no_binding`; an
 * `agent` verb tells a switched-off binding and an ungranted one apart.
 */
export async function resolveSourceHost(
  projectId: string,
  purpose: SourceHostPurpose = 'kernel',
): Promise<SourceHost> {
  const declared = await forgeReads().declaredRepository(projectId);
  if (declared && parseRepository(declared).kind === 'local') {
    throw new SourceHostUnavailable(
      'local_repository',
      `the project document declares its repository as the local path ${declared}, which no source host serves: Forge cannot read its commits or files, merge into it, or take its webhooks through a host. Only its default-branch head is read, from a runner's bound checkout; declare the hosted repository (host.tld/owner/repo or git@host.tld:owner/repo) to read the rest`,
      null,
    );
  }
  const all = (await listBindingsForProject(projectId))
    .filter((pair) => factoryOf(pair.binding.provider) !== undefined)
    .sort((a, b) => a.binding.createdAt.getTime() - b.binding.createdAt.getTime());
  const considered =
    purpose === 'kernel' ? all.filter((p) => p.binding.active && p.connection.active) : all;
  if (considered.length === 0) {
    throw new SourceHostUnavailable(
      'no_binding',
      `this project has no active source host binding (${hostProviders().join(' or ')}). ${await sourceDoorFor(projectId)}`,
    );
  }

  const declaredHost = hostOfRepository(declared);
  const onHost = declaredHost
    ? considered.filter(
        (p) => factoryOf(p.binding.provider)?.hostOf(effectiveConfig(p)) === declaredHost,
      )
    : considered;
  if (onHost.length === 0) {
    const bound = considered
      .map(
        (p) =>
          `${p.binding.provider} on ${factoryOf(p.binding.provider)?.hostOf(effectiveConfig(p))}`,
      )
      .join(', ');
    throw new SourceHostUnavailable(
      'host_mismatch',
      `the project document declares a repository on ${declaredHost}, and its source host binding reaches ${bound} — bind the repository's own host, or change \`source.git.repository\`. ${await sourceDoorFor(projectId)}`,
      considered[0]?.binding.id ?? null,
    );
  }

  if (purpose === 'kernel') return buildFrom(onHost[0] as BindingWithConnection, 'kernel');

  const usable = onHost.filter((p) => p.binding.active && p.connection.active);
  const first = usable[0];
  if (!first) {
    const dead = onHost[0] as BindingWithConnection;
    const which = !dead.connection.active
      ? `its ${dead.binding.provider} credential is switched off for every project sharing it`
      : 'the binding is switched off for this project';
    throw new SourceHostUnavailable(
      'binding_disabled',
      `this project's ${dead.binding.provider} binding exists but ${which} — re-enable it: PUT /api/projects/${projectId}/bindings/${dead.binding.id} for the binding, PATCH /api/integration-connections/${dead.connection.id} for the credential. ${await holdersToAsk(projectId)} Nothing was sent to ${dead.binding.provider}.`,
      dead.binding.id,
    );
  }
  if (!grantHolds(getIntegration(first.binding.provider), first.binding)) {
    throw new SourceHostUnavailable(
      'not_granted',
      await notGrantedMessage(projectId, first.binding.provider, first.binding.id),
      first.binding.id,
    );
  }
  return buildFrom(first);
}

/**
 * The host one stored binding serves — the door a stored change request's merge takes, because the
 * row names its own binding and re-resolving by project could pick a different repository.
 */
export async function sourceHostForBinding(
  bindingId: string,
  projectId: string,
): Promise<SourceHost> {
  const pair = await findBindingWithConnectionById(bindingId);
  if (!pair) {
    throw new SourceHostUnavailable(
      'no_binding',
      `the source host binding ${bindingId} this change request was stored under is gone, so it cannot be merged through it: bind the repository again, then ask for the merge of the change request as the new binding stores it, once the host's next event on it has reached Forge. ${await sourceDoorFor(projectId)}`,
      bindingId,
    );
  }
  if (!pair.binding.active) {
    throw new SourceHostUnavailable(
      'no_binding',
      `the source host binding ${bindingId} this change request was stored under is switched off for this project — re-enable it: read it with GET /api/projects/${projectId}/bindings/${bindingId} and write it back active with PUT /api/projects/${projectId}/bindings/${bindingId} { baseRevision, document }. ${await holdersToAsk(projectId)} Nothing was sent to ${pair.binding.provider}.`,
      bindingId,
    );
  }
  if (!pair.connection.active) {
    throw new SourceHostUnavailable(
      'no_connection',
      `the ${pair.binding.provider} connection behind binding ${bindingId} is switched off for every project sharing it — re-enable it with PATCH /api/integration-connections/${pair.connection.id} (org.admin). ${await holdersToAsk(projectId)} Nothing was sent to ${pair.binding.provider}.`,
      bindingId,
    );
  }
  return buildFrom(pair);
}
