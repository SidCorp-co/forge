import { ROOM_DOCUMENT_CAPS } from '@forge/contracts/support';
import { z } from 'zod';
import { DEFAULT_DATABASE_CONNECTIONS, MIN_DATABASE_CONNECTIONS } from './connection-budget.js';

const EnvSchema = z.object({
  DATABASE_URL: z.url(),
  JWT_SECRET: z.string().min(32),
  DEVICE_TOKEN_PEPPER: z.string().min(32),
  PAT_PEPPER: z.string().min(32).optional(),
  RATE_LIMIT_PAT_READ_MAX: z.coerce.number().int().positive().optional(),
  RATE_LIMIT_PAT_READ_WINDOW_MS: z.coerce.number().int().positive().optional(),
  RATE_LIMIT_PAT_WRITE_MAX: z.coerce.number().int().positive().optional(),
  RATE_LIMIT_PAT_WRITE_WINDOW_MS: z.coerce.number().int().positive().optional(),
  PAT_MAX_PER_USER: z.coerce.number().int().positive().default(20),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().positive().optional(),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  SMTP_FROM: z.string().optional(),
  SMTP_DEBUG: z
    .enum(['true', 'false', '1', '0'], {
      error: (i) =>
        `SMTP_DEBUG must be one of true, false, 1, 0 (or unset); got ${JSON.stringify(i.input)}`,
    })
    .optional()
    .transform((v) => v === 'true' || v === '1'),
  APP_BASE_URL: z.url().default('http://localhost:3000'),
  PUBLIC_API_BASE_URL: z.url().optional(),
  CORS_ORIGINS: z.string().default('http://localhost:3000'),
  AUTH_COOKIE_DOMAIN: z.string().optional(),
  /**
   * The wildcard site live previews are served under (REQ-39): `<label>.<PREVIEW_DOMAIN>`. Another
   * site from Forge's, so no Forge cookie reaches project code. Unset, previews are refused
   * PREVIEW_DOMAIN_UNCONFIGURED. `host:port` (served over http) only in development and test.
   */
  PREVIEW_DOMAIN: z
    .string()
    .regex(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(:[0-9]{2,5})?$/, {
      error:
        'PREVIEW_DOMAIN is a lower-case host of two or more labels, such as preview.example.dev (a port only in development or test)',
    })
    .optional(),
  PORT: z.coerce.number().int().positive().default(8080),
  /**
   * The web build this core serves (packages/web-v2 `dist/`, written by `vite build`), under the
   * base path the build was made for. Unset, core serves no web: the web's dev server proxies here.
   */
  WEB_DIST_DIR: z.string().trim().min(1).optional(),
  /**
   * Set to 1, this core is a throwaway demo (the stack `pnpm preview:demo` starts, REQ-39): its one
   * seeded demo member signs in at `GET /api/auth/demo` with no credential. Refused at boot under
   * NODE_ENV production or staging, so a real deployment can never open that door.
   */
  FORGE_DEMO_MODE: z
    .enum(['1', '0'], {
      error: (i) => `FORGE_DEMO_MODE must be 1 or 0 (or unset); got ${JSON.stringify(i.input)}`,
    })
    .optional()
    .transform((v) => v === '1'),
  /**
   * What this Forge instance calls where it runs (`dev`, `beta`, `production`), and the project that
   * holds its own releases. What's new reads the release of that project whose commit this build is
   * (REQ-40 BC-10); unset, it refuses by name rather than guess an instance's own product.
   */
  FORGE_ENVIRONMENT: z.string().trim().min(1).max(200).optional(),
  FORGE_PRODUCT_PROJECT_ID: z.uuid().optional(),
  NODE_ENV: z.enum(['development', 'test', 'staging', 'production']).default('development'),
  RATE_LIMIT_AUTH_LOCAL_MAX: z.coerce.number().int().positive().optional(),
  RATE_LIMIT_AUTH_LOCAL_WINDOW_MS: z.coerce.number().int().positive().optional(),
  RATE_LIMIT_AUTH_REGISTER_MAX: z.coerce.number().int().positive().optional(),
  RATE_LIMIT_AUTH_REGISTER_WINDOW_MS: z.coerce.number().int().positive().optional(),
  RATE_LIMIT_DEVICE_LOGIN_INIT_MAX: z.coerce.number().int().positive().optional(),
  RATE_LIMIT_DEVICE_LOGIN_INIT_WINDOW_MS: z.coerce.number().int().positive().optional(),
  RATE_LIMIT_DEVICE_LOGIN_APPROVE_MAX: z.coerce.number().int().positive().optional(),
  RATE_LIMIT_DEVICE_LOGIN_APPROVE_WINDOW_MS: z.coerce.number().int().positive().optional(),
  RATE_LIMIT_MEMORY_WRITE_MAX: z.coerce.number().int().positive().optional(),
  RATE_LIMIT_MEMORY_WRITE_WINDOW_MS: z.coerce.number().int().positive().optional(),
  /** How long a collector window may keep collecting before it is due regardless of quiet (ISS-1086). */
  CONVERSATION_WINDOW_HOLD_MS: z.coerce.number().int().positive().optional(),
  /** How long a pool prepare may run before it is refused by name (ISS-1650; under the box's 15 s wait). */
  POOL_PREPARE_BOUND_MS: z.coerce.number().int().positive().max(14_000).optional(),
  RATE_LIMIT_MEMORY_SEARCH_MAX: z.coerce.number().int().positive().optional(),
  RATE_LIMIT_MEMORY_SEARCH_WINDOW_MS: z.coerce.number().int().positive().optional(),
  RATE_LIMIT_KNOWLEDGE_SEARCH_MAX: z.coerce.number().int().positive().optional(),
  RATE_LIMIT_KNOWLEDGE_SEARCH_WINDOW_MS: z.coerce.number().int().positive().optional(),
  RATE_LIMIT_BACKLOG_STREAM_MAX: z.coerce.number().int().positive().optional(),
  RATE_LIMIT_BACKLOG_STREAM_WINDOW_MS: z.coerce.number().int().positive().optional(),
  RATE_LIMIT_SHARE_OPEN_ADDRESS_MAX: z.coerce.number().int().positive().optional(),
  RATE_LIMIT_SHARE_OPEN_ADDRESS_WINDOW_MS: z.coerce.number().int().positive().optional(),
  RATE_LIMIT_MCP_OAUTH_REGISTER_MAX: z.coerce.number().int().positive().optional(),
  RATE_LIMIT_MCP_OAUTH_REGISTER_WINDOW_MS: z.coerce.number().int().positive().optional(),
  RATE_LIMIT_SHARE_OPEN_TOKEN_MAX: z.coerce.number().int().positive().optional(),
  RATE_LIMIT_SHARE_OPEN_TOKEN_WINDOW_MS: z.coerce.number().int().positive().optional(),
  EMBEDDINGS_BASE_URL: z.url().optional(),
  EMBEDDINGS_API_KEY: z.string().min(1).optional(),
  EMBEDDINGS_MODEL: z.string().min(1).default('text-embedding-3-small'),
  EMBEDDINGS_DIM: z.coerce.number().int().positive().default(1536),
  EMBEDDINGS_FALLBACK_MODEL: z.string().min(1).optional(),
  EMBEDDINGS_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
  EMBEDDINGS_RECALL_CORPUS: z.string().min(1).optional(),
  ADMIN_EMAILS: z.string().optional(),
  UPLOADS_DIR: z.string().default('./uploads'),
  // never below what a room takes (`ROOM_DOCUMENT_CAPS`): a master stores the file through this door
  // before it hands it to a room, so a lower default made a 34 MB zip unpostable (ISS-1568)
  UPLOADS_MAX_BYTES: z.coerce.number().int().positive().default(ROOM_DOCUMENT_CAPS.bytes),
  UPLOADS_INLINE_MAX_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .default(5 * 1024 * 1024),
  /** `local` keeps uploads under UPLOADS_DIR; `s3` keeps them in S3_BUCKET under S3_PREFIX (`storageEnvIssues`). */
  STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
  // Read as plain text: their shape is checked only where they are used, by `s3SettingIssues`, so a
  // misshapen S3 setting never stops a container on the local driver (forge-dev, 2026-11-19 13:34Z).
  S3_ENDPOINT: z.string().min(1).optional(),
  S3_REGION: z.string().min(1).optional(),
  S3_BUCKET: z.string().min(1).optional(),
  /** The folder every key lives under in a bucket other apps share, e.g. `forge-dev/`. */
  S3_PREFIX: z.string().min(1).optional(),
  /** `true`, `false`, `1` or `0`. */
  S3_FORCE_PATH_STYLE: z.string().min(1).optional(),
  S3_ACCESS_KEY_ID: z.string().min(1).optional(),
  S3_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  // `main` (unset) or `dev`: which runner release line this core serves boxes (ISS-1358). Plain text
  // here and refused by name only where the release fetch reads it (`runnerReleaseChannel`), so a
  // misspelt value never stops a core from booting.
  RUNNER_RELEASE_CHANNEL: z.string().min(1).optional(),
  LITELLM_API_URL: z.url().optional(),
  LITELLM_API_KEY: z.string().min(1).optional(),
  LITELLM_MODEL: z.string().min(1).default('gpt-4o-mini'),
  LITELLM_FAST_MODEL: z.string().min(1).optional(),
  LITELLM_FAST_REASONING_EFFORT: z
    .enum(['none', 'minimal', 'low', 'medium', 'high'])
    .default('none'),
  /** Reasoning effort for the CHAT turn; unset sends no field, which is what every endpoint accepted before. */
  CHAT_REASONING_EFFORT: z.enum(['none', 'minimal', 'low', 'medium', 'high']).optional(),
  CHAT_CONTEXT_BUDGET_TOKENS: z.coerce.number().int().positive().default(80_000),
  OAUTH_REDIRECT_BASE: z.url().optional(),

  GITHUB_OAUTH_CLIENT_ID: z.string().min(1).optional(),
  GITHUB_OAUTH_CLIENT_SECRET: z.string().min(1).optional(),

  GOOGLE_OIDC_CLIENT_ID: z.string().min(1).optional(),
  GOOGLE_OIDC_CLIENT_SECRET: z.string().min(1).optional(),

  OIDC_LABEL: z.string().min(1).default('Continue with SSO'),
  OIDC_ISSUER_URL: z.url().optional(),
  OIDC_CLIENT_ID: z.string().min(1).optional(),
  OIDC_CLIENT_SECRET: z.string().min(1).optional(),
  OIDC_SCOPES: z.string().min(1).default('openid email profile'),
  FEEDBACK_MAX_PER_JOB: z.coerce.number().int().positive().default(5),
  DATABASE_IDLE_IN_TX_TIMEOUT_MS: z.coerce.number().int().positive().default(30_000),
  DATABASE_STATEMENT_TIMEOUT_MS: z.coerce.number().int().positive().default(60_000),
  /** Every Postgres connection this process may hold, split across its clients by `lib/connection-budget.ts`. */
  DATABASE_CONNECTIONS: z.coerce
    .number()
    .int()
    .min(MIN_DATABASE_CONNECTIONS, {
      error: `DATABASE_CONNECTIONS takes a whole number of at least ${MIN_DATABASE_CONNECTIONS} (default ${DEFAULT_DATABASE_CONNECTIONS}): fewer leaves the query pool no room for a transaction beside a read`,
    })
    .default(DEFAULT_DATABASE_CONNECTIONS),
});

/**
 * The pepper every PAT was hashed with while PAT_PEPPER had a built-in default. A PAT hashed under it
 * still verifies and is rehashed under the configured pepper on use; the amnesty ends when no live
 * hash is left unproven (`.forge/conformance.json` $amnesties, credentials/pat.ts:countUnprovenPatPeppers).
 */
export const LEGACY_PAT_PEPPER = 'dev-pat-pepper-replace-in-production-0123456789';

const DEPLOYED_ENVS: ReadonlySet<string> = new Set(['production', 'staging']);

/** The registrable site of a host as previews judge it: its last two labels, or an IP or a
 *  single-label host itself. A public suffix of two labels (co.uk) makes it wider than the browser's,
 *  which refuses more, never less. */
export function siteOf(host: string): string {
  const name = host.toLowerCase().replace(/:\d+$/, '').replace(/^\./, '');
  if (/^[0-9.]+$/.test(name)) return name;
  return name.split('.').slice(-2).join('.');
}

/**
 * Why PREVIEW_DOMAIN cannot serve previews, or null: it shares Forge's site or sits under the
 * session cookie's domain, so project code would ride a Forge session as a same-site request, or it
 * carries a port outside development and test.
 */
export function previewDomainIssue(parsed: Env): string | null {
  const domain = parsed.PREVIEW_DOMAIN;
  if (domain === undefined) return null;
  const host = domain.replace(/:\d+$/, '');
  if (host !== domain && DEPLOYED_ENVS.has(parsed.NODE_ENV)) {
    return `PREVIEW_DOMAIN ${domain} names a port, which is served over http; NODE_ENV=${parsed.NODE_ENV} serves previews only at an https host without one`;
  }
  const cookie = parsed.AUTH_COOKIE_DOMAIN?.toLowerCase().replace(/^\./, '');
  if (cookie && (host === cookie || host.endsWith(`.${cookie}`))) {
    return `PREVIEW_DOMAIN ${domain} sits under AUTH_COOKIE_DOMAIN ${parsed.AUTH_COOKIE_DOMAIN}, so every preview would be sent Forge's session cookie; serve previews from another site`;
  }
  const web = new URL(parsed.APP_BASE_URL).hostname;
  if (siteOf(host) === siteOf(web)) {
    return `PREVIEW_DOMAIN ${domain} is the same site (${siteOf(web)}) as the web origin ${parsed.APP_BASE_URL}, so project code could call Forge as a same-site request with the viewer's session; serve previews from another site`;
  }
  return null;
}

/** What the schema cannot say alone: the settings a deployed core refuses to boot without. */
export function deployedEnvIssues(parsed: Env): string[] {
  if (!DEPLOYED_ENVS.has(parsed.NODE_ENV)) return [];
  if (parsed.FORGE_DEMO_MODE) {
    return [
      `  - FORGE_DEMO_MODE: is 1 while NODE_ENV=${parsed.NODE_ENV}; demo mode signs a member in with no credential, so a deployed core refuses to boot with it. Unset it, or run the demo stack under NODE_ENV=development`,
    ];
  }
  if (parsed.PAT_PEPPER === undefined) {
    return [
      `  - PAT_PEPPER: required when NODE_ENV=${parsed.NODE_ENV}; set a random value of at least 32 characters (openssl rand -hex 32). It has no built-in default.`,
    ];
  }
  if (parsed.PAT_PEPPER === LEGACY_PAT_PEPPER) {
    return [
      `  - PAT_PEPPER: is the retired built-in default, which is public in the source; set a random value of at least 32 characters.`,
    ];
  }
  return [];
}

/** Every setting the s3 driver reads, in the order a refusal names them. */
export const S3_SETTINGS = [
  'S3_ENDPOINT',
  'S3_REGION',
  'S3_BUCKET',
  'S3_PREFIX',
  'S3_FORCE_PATH_STYLE',
  'S3_ACCESS_KEY_ID',
  'S3_SECRET_ACCESS_KEY',
] as const;

/** The s3 settings `parsed` leaves unset, named; the values are never read out. */
function missingS3Settings(parsed: Pick<Env, (typeof S3_SETTINGS)[number]>): string[] {
  return S3_SETTINGS.filter((name) => parsed[name] === undefined);
}

const PATH_STYLE = ['true', 'false', '1', '0'];

/**
 * A value pasted with the quotes a store wraps it in (Coolify's `real_value`, forge-dev 2026-11-19):
 * the quotes reach the driver as part of the endpoint or key and every request fails.
 */
function quoted(value: string | undefined): boolean {
  if (value === undefined || value.length < 2) return false;
  const first = value[0];
  return (first === "'" || first === '"') && value.endsWith(first);
}

/**
 * Each s3 setting `parsed` leaves unset or misshapen, one line per setting, naming it and never
 * printing what an endpoint or a key holds. The driver and the upload migration read through this.
 */
export function s3SettingIssues(parsed: Pick<Env, (typeof S3_SETTINGS)[number]>): string[] {
  const missing = missingS3Settings(parsed).map(
    (name) => `  - ${name}: required when STORAGE_DRIVER=s3; it is unset`,
  );
  const shaped: string[] = S3_SETTINGS.filter((name) => quoted(parsed[name])).map(
    (name) =>
      `  - ${name}: its value is wrapped in quote characters, which are taken as part of it; set it without them`,
  );
  if (
    parsed.S3_ENDPOINT !== undefined &&
    !quoted(parsed.S3_ENDPOINT) &&
    !URL.canParse(parsed.S3_ENDPOINT)
  ) {
    shaped.push(
      '  - S3_ENDPOINT: Invalid URL; set it with its scheme, such as https://s3.example.com',
    );
  }
  const prefix = parsed.S3_PREFIX;
  if (prefix !== undefined && (prefix.startsWith('/') || prefix.split('/').includes('..'))) {
    shaped.push(
      "  - S3_PREFIX: S3_PREFIX is a folder inside the bucket such as 'forge-dev/': no leading '/', no '..'",
    );
  }
  const style = parsed.S3_FORCE_PATH_STYLE;
  if (style !== undefined && !PATH_STYLE.includes(style)) {
    shaped.push(
      `  - S3_FORCE_PATH_STYLE: S3_FORCE_PATH_STYLE must be one of true, false, 1, 0; got ${JSON.stringify(style)}`,
    );
  }
  return [...missing, ...shaped];
}

/**
 * STORAGE_DRIVER=s3 with a setting missing or misshapen would boot and fail on the first upload, so
 * it is refused at boot naming each one (ISS-1364, replacing ISS-190's refusal of s3 itself). The
 * local driver reads none of them, so nothing an S3 setting holds stops it from booting.
 */
export function storageEnvIssues(parsed: Env): string[] {
  if (parsed.STORAGE_DRIVER !== 's3') return [];
  return s3SettingIssues(parsed);
}

/** A runner release line a core serves boxes from. */
export type RunnerReleaseChannel = 'main' | 'dev';

/**
 * The runner release line `raw` names: `main` where it is unset, else `main` or `dev` as given. Any
 * other value is refused by name, by the release fetch that reads it, never at boot.
 */
export function runnerReleaseChannel(raw: string | undefined): RunnerReleaseChannel {
  if (raw === undefined || raw === 'main') return 'main';
  if (raw === 'dev') return 'dev';
  throw new Error(
    `RUNNER_RELEASE_CHANNEL is "${raw}"; it takes main or dev, or is left unset for main`,
  );
}

const RETIRED_ENV_VARS: Record<string, string> = {
  RATE_LIMIT_PAT_MAX: 'RATE_LIMIT_PAT_READ_MAX and RATE_LIMIT_PAT_WRITE_MAX',
  RATE_LIMIT_PAT_WINDOW_MS: 'RATE_LIMIT_PAT_READ_WINDOW_MS and RATE_LIMIT_PAT_WRITE_WINDOW_MS',
};

export type Env = z.infer<typeof EnvSchema>;

function loadEnv(): Env {
  const cleanedEnv = Object.fromEntries(
    Object.entries(process.env).map(([k, v]) => [k, v === '' ? undefined : v]),
  );

  const retired = Object.entries(RETIRED_ENV_VARS).filter(
    ([name]) => cleanedEnv[name] !== undefined,
  );
  if (retired.length > 0) {
    const lines = retired.map(
      ([name, replacement]) => `  - ${name} is retired; set ${replacement}`,
    );
    throw new Error(
      `[@forge/core] Retired environment variable(s) set:\n${lines.join('\n')}\n` +
        'The per-token PAT rate limit is two buckets now, one for reads and one for writes ' +
        '(ISS-961), so the old single value has no meaning to carry over.',
    );
  }

  const parsed = EnvSchema.safeParse(cleanedEnv);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('\n');
    throw new Error(`[@forge/core] Invalid environment:\n${issues}`);
  }
  const preview = previewDomainIssue(parsed.data);
  const deployed = [
    ...(preview === null ? [] : [`  - PREVIEW_DOMAIN: ${preview}.`]),
    ...deployedEnvIssues(parsed.data),
    ...storageEnvIssues(parsed.data),
  ];
  if (deployed.length > 0) {
    throw new Error(`[@forge/core] Invalid environment:\n${deployed.join('\n')}`);
  }

  return parsed.data;
}

let loaded: Env | undefined;

function currentEnv(): Env {
  loaded ??= loadEnv();
  return loaded;
}

export const env: Env = new Proxy({} as Env, {
  get: (_target, prop) => currentEnv()[prop as keyof Env],
  has: (_target, prop) => prop in currentEnv(),
  ownKeys: () => Reflect.ownKeys(currentEnv()),
  getOwnPropertyDescriptor: (_target, prop) => {
    const descriptor = Reflect.getOwnPropertyDescriptor(currentEnv(), prop);
    return descriptor === undefined ? undefined : { ...descriptor, configurable: true };
  },
});
