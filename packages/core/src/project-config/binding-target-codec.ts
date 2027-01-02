import type { StoredBinding } from './binding-store.js';
import { isRecord } from './documents.js';
import { type BindingDocument, bindingDocumentSchema } from './schema.js';

type Target = BindingDocument['target'];

interface Encoded {
  provider: string;
  label: string;
  config: Record<string, unknown>;
}

// contract -> packages/core/src/integrations/provider-schemas.ts — each provider's binding-tier
// config keys (`bindingConfigKeys`) other than the release channel's, which the target names alike.
const FIELDS: Readonly<Record<string, readonly string[]>> = {
  coolify: ['targets', 'databases'],
  shopify: ['store', 'themeRole'],
  epodsystem: [],
  autoflow: ['shop', 'path'],
  github: ['installationId', 'owner', 'repo'],
  gitlab: ['projectPath', 'projectId'],
  sentry: [],
  google: ['defaultSpreadsheetId'],
  rocketchat: ['rids', 'support', 'operations', 'agent', 'outsideRids', 'masterVoice'],
  'support-api': ['tools', 'ownerSignIn'],
  agent: [],
  prometheus: ['scrape', 'probe', 'agent', 'rules'],
  widget: [
    'siteKey',
    'allowedOrigins',
    'identity',
    'title',
    'greeting',
    'greetings',
    'accent',
    'limits',
  ],
};

const RELEASE_RUNNER_LABEL = 'releaseRunnerLabel';

function pick(source: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of keys) if (source[key] !== undefined) out[key] = source[key];
  return out;
}

export function encodeTarget(target: Target): Encoded {
  const { provider, label, releaseRunnerLabel, ...rest } = target;
  // a field the target schema takes and FIELDS does not name would be dropped on write, in silence
  const unmapped =
    provider === 'coolify'
      ? []
      : Object.keys(rest).filter((k) => !(FIELDS[provider] ?? []).includes(k));
  if (unmapped.length > 0) {
    throw new Error(
      `binding-target-codec: the ${provider} target's ${unmapped.join(', ')} has no entry in FIELDS, so writing it would drop it; name it there`,
    );
  }
  const config =
    target.provider === 'coolify'
      ? {
          targets: target.applications.map((a) => ({
            id: a.id ?? a.label,
            label: a.label,
            resourceUuid: a.resourceUuid,
            ...(a.healthUrl ? { healthUrl: a.healthUrl } : {}),
          })),
          ...(target.databases ? { databases: target.databases } : {}),
        }
      : pick(rest as Record<string, unknown>, FIELDS[provider] ?? []);
  return {
    provider,
    label: label ?? '',
    config: releaseRunnerLabel ? { ...config, [RELEASE_RUNNER_LABEL]: releaseRunnerLabel } : config,
  };
}

type Decoded = { ok: true; target: Target } | { ok: false; reason: string; wouldDrop: boolean };

function applicationsOf(targets: unknown): unknown {
  if (!Array.isArray(targets)) return targets;
  return targets.map((t) =>
    isRecord(t)
      ? {
          ...(typeof t.id === 'string' && t.id !== t.label ? { id: t.id } : {}),
          label: t.label,
          resourceUuid: t.resourceUuid,
          ...(t.healthUrl === undefined ? {} : { healthUrl: t.healthUrl }),
        }
      : t,
  );
}

export function decodeTarget(row: Pick<StoredBinding, 'provider' | 'config' | 'label'>): Decoded {
  const config = isRecord(row.config) ? row.config : {};
  const fields = FIELDS[row.provider];
  if (!fields) {
    return {
      ok: false,
      reason: `binding-v1 defines no target for provider "${row.provider}"`,
      wouldDrop: true,
    };
  }
  if ('rollback' in config) {
    return {
      ok: false,
      reason: `this ${row.provider} binding still holds a \`rollback\`, which no longer exists: a release is never undone, a broken deploy is repaired forward (ISS-1682). The stored text is kept for the read-only export (ISS-16)`,
      wouldDrop: true,
    };
  }
  const unheld = Object.keys(config).filter(
    (k) => k !== RELEASE_RUNNER_LABEL && !fields.includes(k),
  );
  if (unheld.length > 0) {
    return {
      ok: false,
      reason: `this ${row.provider} binding also holds ${unheld.map((k) => `\`${k}\``).join(', ')}, which a binding document has no field for; writing it back as a document would drop ${unheld.length === 1 ? 'it' : 'them'}`,
      wouldDrop: true,
    };
  }
  const candidate = {
    provider: row.provider,
    ...(row.provider === 'coolify'
      ? {
          applications: applicationsOf(config.targets),
          ...(config.databases === undefined ? {} : { databases: config.databases }),
        }
      : pick(config, fields)),
    ...(row.label ? { label: row.label } : {}),
    ...(config[RELEASE_RUNNER_LABEL] === undefined
      ? {}
      : { releaseRunnerLabel: config[RELEASE_RUNNER_LABEL] }),
  };
  const parsed = bindingDocumentSchema.shape.target.safeParse(candidate);
  if (!parsed.success) {
    const said = parsed.error.issues
      .map((i) => `${i.path.join('.') || 'target'}: ${i.message}`)
      .join('; ');
    return {
      ok: false,
      reason: `this ${row.provider} binding is not a binding-v1 target (${said})`,
      wouldDrop: false,
    };
  }
  return { ok: true, target: parsed.data };
}
