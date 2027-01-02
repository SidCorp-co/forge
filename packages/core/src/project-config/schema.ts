import {
  CONTENT_LANGUAGE_LIMITS,
  keepTermsInEnglishSchema,
} from '@forge/contracts/content-language';
import { SENSITIVE_DATA_LEVELS } from '@forge/contracts/data-policy';
import { deliveryPolicySchema } from '@forge/contracts/delivery-policy';
import { fastLaneSettingsSchema } from '@forge/contracts/fast-lane';
import { FEEDBACK_VERIFY_WINDOW } from '@forge/contracts/feedback';
import { gatesConfigSchema } from '@forge/contracts/gate-profiles';
import { monitoringConfigSchema } from '@forge/contracts/monitoring';
import { approvalsSchema } from '@forge/contracts/person-gates';
import { previewSettingsSchema } from '@forge/contracts/preview';
import { SCHEMA_BASE } from '@forge/contracts/project-config';
import { boxLoginsSchema, projectHoldersSchema } from '@forge/contracts/project-holders';
import { REQUIREMENT_READINESS_GATES } from '@forge/contracts/requirements';
import { opsProgramSchema, scriptOpsSecretsSchema } from '@forge/contracts/script-sandbox';
import { securityConfigSchema } from '@forge/contracts/security';
import { SERVER_DECLARED_READ_LIMITS, serverDeclaredReadSchema } from '@forge/contracts/servers';
import { stewardPolicySchema } from '@forge/contracts/steward-runtime';
import { supportApiBindingConfigSchema } from '@forge/contracts/support';
import { rocketchatBindingTargetShape } from '@forge/contracts/support-channel';
import {
  agentDenySchema,
  decisionVenueSchema,
  productDeciderSchema,
  technicalChannelSchema,
  waitReminderSchema,
} from '@forge/contracts/support-technical';
import { widgetBindingConfigSchema } from '@forge/contracts/widget';
import { rewriteThresholdSchema } from '@forge/contracts/workflow-health';
import {
  projectWorkflowTemplateSchema,
  TEMPLATE_LIMITS,
} from '@forge/contracts/workflow-templates';
import { z } from 'zod';
import { agentAccessValues, bindingRoles } from '../db/release-axes.js';
import { servedSchemaUrl } from '../lib/served-schema.js';
import { actingSecretsSchema, retiredProductionReadSchema } from './acting-secrets-schema.js';
import { routesFaults } from './environment-routes.js';
import { executionSchema } from './execution-schema.js';
import { releaseRuleSchema } from './release-rule-schema.js';
import { surfacesSchema } from './surfaces-schema.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SLUG = /^[a-z][a-z0-9-]{0,62}$/;
export const SHORT_NAME = /^[a-z][a-z0-9-]{0,31}$/;
const GIT_REF = /^(?!\/)(?!.*\/\/)(?!.*\.\.)(?!.*@\{)[A-Za-z0-9._/-]+(?<!\/)(?<!\.lock)$/;

const PROJECT_DESCRIPTION_MAX = 280;

export const uuid = () => z.string().regex(UUID);
export const slug = () => z.string().regex(SLUG);
const gitRef = () => z.string().min(1).max(200).regex(GIT_REF);
/** A release branch per version (gwork's `release/<version>`, ISS-2264): one `<version>` in a branch name. */
export const RELEASE_BRANCH_SHAPE = /^(?!\/)[A-Za-z0-9._/-]*<version>[A-Za-z0-9._/-]*$/;
const PROMOTION_REQUEST_FROM =
  'promotions[].requestFrom is the branch name a release request comes from, with `<version>` where the version goes, such as `release/<version>`';
const PROMOTION_FROM_REF =
  'promotions[].from is the branch a promotion leaves from, a branch name; a request from a branch cut per release is declared beside it as `requestFrom: "release/<version>"`';

export const GIT_REPOSITORY =
  /^(?:[a-z0-9.-]+\.[a-z]{2,}\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+|[A-Za-z0-9_.-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}:[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+|(?:\/(?!\.\.?(?:\/|$))[^/\s]+)+\/?)$/;
export const gitRepository = () =>
  z.string().max(500).regex(GIT_REPOSITORY, {
    message:
      'source.git.repository names a repository one of three ways: host.tld/owner/repo (a hosted repository), git@host.tld:owner/repo (an SSH remote), or an absolute local path such as /srv/git/repo.git (no whitespace, no `.` or `..` segment); a URL with a scheme (https://, file://) is not one of them',
  });
export const httpsUrl = () =>
  z
    .string()
    .regex(/^https:\/\//)
    .refine((v) => URL.canParse(v), { message: 'Invalid URI' })
    .meta({ format: 'uri' });

// zod has no uniqueItems: the refine enforces it and the meta makes the emitted schema say it.
export function unique<T extends z.ZodArray<z.ZodType>>(schema: T): T {
  return schema
    .refine((items) => new Set(items.map((i) => JSON.stringify(i))).size === items.length, {
      message: 'Items must be unique',
    })
    .meta({ uniqueItems: true }) as unknown as T;
}

export function sized<T extends z.ZodType<Record<string, unknown>>>(
  schema: T,
  bounds: { min?: number; max?: number },
): T {
  const { min, max } = bounds;
  return schema
    .refine((o) => min === undefined || Object.keys(o).length >= min, {
      message: `Expected at least ${min} properties`,
    })
    .refine((o) => max === undefined || Object.keys(o).length <= max, {
      message: `Expected at most ${max} properties`,
    })
    .meta({
      ...(min === undefined ? {} : { minProperties: min }),
      ...(max === undefined ? {} : { maxProperties: max }),
    }) as unknown as T;
}

export const GATE_WAIT_MAX_SECONDS = 1200;
export const GATE_WAIT_DEFAULT_SECONDS = 900;
const gateWaitSeconds = z.number().int().min(0).max(GATE_WAIT_MAX_SECONDS).optional();

const gitSourceSchema = z.strictObject({
  type: z.literal('git'),
  git: z.strictObject({
    repository: gitRepository(),
    defaultBranch: gitRef(),
    branches: unique(z.array(gitRef()).min(1).max(10)),
  }),
});

const DESIGN_APPROVERS = ['owner', 'master'] as const;

export const STOREFRONT_PROVIDERS = ['epodsystem', 'shopify', 'autoflow'] as const;

// Lives only on the provider: no repository holds it, so a git project has nothing to send there.
export const GITLESS_PROVIDERS: readonly string[] = ['autoflow'];

const storefrontSourceSchema = z.strictObject({
  type: z.literal('storefront'),
  storefront: z.strictObject({
    provider: z.enum(STOREFRONT_PROVIDERS),
    binding: uuid(),
  }),
});

const noSourceSchema = z.strictObject({ type: z.literal('none') });

const runtimeProbeSchema = z.strictObject({
  type: z.literal('http'),
  url: httpsUrl(),
  path: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/),
  identifies: z.enum(['source', 'artifact']),
});

export const DEPLOYMENT_TRIGGERS = ['on-land', 'on-request', 'provider'] as const;
export type DeploymentTrigger = (typeof DEPLOYMENT_TRIGGERS)[number];

const routePrefix = () =>
  z
    .string()
    .max(200)
    .regex(/^\/[^\s?#]*$/, 'a path prefix starting with `/` (no query or fragment)');
const routeList = () => unique(z.array(routePrefix()).min(1).max(20));

export const forgeOpsTargetSchema = z.strictObject({
  program: opsProgramSchema,
  target: z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/, 'the target as forge-ops list_targets names it'),
  secrets: scriptOpsSecretsSchema,
});
export type ForgeOpsTargetDeclaration = z.infer<typeof forgeOpsTargetSchema>;

const deploymentSchema = z.union([
  z.strictObject({ binding: uuid(), trigger: z.enum(DEPLOYMENT_TRIGGERS) }),
  z.strictObject({
    mode: z.literal('external'),
    // The door outside Forge that deploys this environment: a release lands by the agent's record of that deploy.
    target: z
      .string()
      .min(1)
      .max(120)
      .regex(/^\S(?:.*\S)?$/, 'a name with no leading or trailing space')
      .optional(),
    forgeOps: forgeOpsTargetSchema.optional(),
  }),
]);

const verificationSchema = z.strictObject({
  runtime: z.array(runtimeProbeSchema).min(1).max(3),
});

export const PRODUCTION_SITES_MAX = 9;

const siteSchema = z.strictObject({
  name: slug(),
  deployment: deploymentSchema,
  url: httpsUrl().optional(),
  verification: verificationSchema.optional(),
});

export const environmentSchema = z
  .strictObject({
    tier: z.enum(['production', 'staging', 'preview', 'dev']),
    deploysFrom: gitRef().optional(),
    deployment: deploymentSchema,
    services: sized(z.record(slug(), httpsUrl()), { max: 10 }).optional(),
    testing: slug().optional(),
    url: httpsUrl().optional(),
    routes: sized(z.record(slug(), routeList()), { max: 10 }).optional(),
    verification: verificationSchema.optional(),
    sites: z.array(siteSchema).min(1).max(PRODUCTION_SITES_MAX).optional(),
  })
  .superRefine(routesFaults);

const projectDocumentObject = z.strictObject({
  $schema: z.literal(`${SCHEMA_BASE}/project-v1.json`),
  version: z.literal(1),
  project: z.strictObject({
    id: uuid(),
    slug: slug(),
    name: z.string().min(1).max(120),
    description: z
      .string()
      .min(1)
      .max(PROJECT_DESCRIPTION_MAX)
      .regex(/^\S(?:[^\r\n]*\S)?$/, 'one line, with no leading or trailing space')
      .optional(),
  }),
  source: z.discriminatedUnion('type', [gitSourceSchema, storefrontSourceSchema, noSourceSchema]),
  workspace: z.strictObject({
    isolation: z.enum(['worktree', 'branch', 'remote-draft', 'none']),
    setup: z.string().min(1).max(4000).optional(),
  }),
  validation: z.strictObject({
    gate: z.discriminatedUnion('type', [
      z.strictObject({
        type: z.literal('github-check'),
        name: z.string().min(1).max(100),
        timeoutSeconds: gateWaitSeconds,
      }),
      z.strictObject({
        type: z.literal('gitlab-pipeline'),
        name: z.string().min(1).max(100),
        timeoutSeconds: gateWaitSeconds,
      }),
      z.strictObject({ type: z.literal('none') }),
    ]),
    mergeCheck: z.literal('required').optional(),
  }),
  environments: sized(z.record(slug(), environmentSchema), { max: 10 }),
  promotions: unique(
    z
      .array(
        z.strictObject({
          from: z.string().min(1).max(200).regex(GIT_REF, { message: PROMOTION_FROM_REF }),
          to: gitRef(),
          via: z.enum(['merge', 'cherry-pick']),
          requestFrom: z
            .string()
            .max(200)
            .regex(RELEASE_BRANCH_SHAPE, { message: PROMOTION_REQUEST_FROM })
            .optional(),
        }),
      )
      .max(5),
  ),
  plan: z
    .strictObject({
      approval: z.strictObject({ required: z.boolean() }),
    })
    .optional(),
  release: releaseRuleSchema.optional(),
  surfaces: surfacesSchema.optional(),
  delivery: deliveryPolicySchema.optional(),
  // `designApprover` is retired: still parsed so a stored document reads, refused on write, never read.
  workflows: z
    .strictObject({
      designApprover: z.enum(DESIGN_APPROVERS).optional(),
      templates: z.array(projectWorkflowTemplateSchema).max(TEMPLATE_LIMITS.templates).optional(),
      rewriteThreshold: rewriteThresholdSchema.optional(),
    })
    .optional(),
  contracts: z
    .strictObject({
      approver: z.enum(DESIGN_APPROVERS).optional(),
    })
    .optional(),
  sensitiveData: z.enum(SENSITIVE_DATA_LEVELS).optional(),
  compute: z
    .strictObject({
      enabled: z.boolean(),
      zdrOnly: z.boolean().optional(),
      thirdParty: z.boolean().optional(),
    })
    .optional(),
  // `readinessGate` is retired: still parsed so a stored document reads, refused on write.
  requirements: z
    .strictObject({
      readinessGate: z.enum(REQUIREMENT_READINESS_GATES).optional(),
    })
    .optional(),
  approvals: approvalsSchema.optional(),
  gates: gatesConfigSchema.optional(),
  feedback: z
    .strictObject({
      verifyWindowDays: z
        .number()
        .int({ error: 'feedback.verifyWindowDays is a whole number of days' })
        .min(FEEDBACK_VERIFY_WINDOW.minDays, {
          error: `feedback.verifyWindowDays is at least ${FEEDBACK_VERIFY_WINDOW.minDays} day: a window of none would verify every fix the moment it shipped`,
        })
        .max(FEEDBACK_VERIFY_WINDOW.maxDays, {
          error: `feedback.verifyWindowDays is at most ${FEEDBACK_VERIFY_WINDOW.maxDays} days: a longer window is a fix nobody is ever told was verified`,
        })
        .optional(),
    })
    .optional(),
  preview: previewSettingsSchema.optional(),
  fastLane: fastLaneSettingsSchema.optional(),
  // The steward's `budget` is retired: refused on write, never read.
  steward: stewardPolicySchema.optional(),
  contentLanguage: z.string().min(1).max(CONTENT_LANGUAGE_LIMITS.tagMax).optional(),
  keepTermsInEnglish: unique(keepTermsInEnglishSchema).optional(),
  userFacingCodes: unique(
    z
      .array(z.string().regex(/^[A-Z][A-Z0-9]{0,9}$/, 'a code prefix in upper case, such as RIV'))
      .min(1)
      .max(20),
  ).optional(),
  technicalChannel: technicalChannelSchema.optional(),
  testProject: z.boolean().optional(),
  productDecider: productDeciderSchema.optional(),
  holders: projectHoldersSchema.optional(),
  boxLogins: boxLoginsSchema.optional(),
  decisionVenue: decisionVenueSchema.optional(),
  waitReminder: waitReminderSchema.optional(),
  agentDeny: agentDenySchema.optional(),
  actingSecrets: actingSecretsSchema.optional(),
  productionRead: retiredProductionReadSchema.optional(),
  serviceReads: z
    .array(serverDeclaredReadSchema)
    .max(SERVER_DECLARED_READ_LIMITS.reads)
    .refine((rs) => new Set(rs.map((r) => r.name)).size === rs.length, 'a read is named once')
    .optional(),
  security: securityConfigSchema.optional(),
  execution: executionSchema,
});

export const projectDocumentSchema = projectDocumentObject;

export type ProjectDocument = z.infer<typeof projectDocumentSchema>;
export type EnvironmentDeclaration = ProjectDocument['environments'][string];
export type SiteDeclaration = NonNullable<EnvironmentDeclaration['sites']>[number];

export const BINDING_ROLES = bindingRoles;
export type BindingRole = (typeof BINDING_ROLES)[number];
const releaseRunnerLabel = () => z.string().min(1).max(60).optional();
const bindingLabel = () =>
  z
    .string()
    .min(1)
    .max(60)
    .regex(/^[a-z0-9][a-z0-9-]*$/)
    .optional();
const repoFolder = () =>
  z
    .string()
    .max(200)
    .regex(
      /^(?!\/)(?!(?:.*\/)?\.\.?(?:\/|$))[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\/?$/,
      'a folder inside the repository, relative to its root, such as `platform/`',
    );
const targetOf = <P extends string, S extends z.ZodRawShape>(provider: P, shape: S) =>
  z.strictObject({
    provider: z.literal(provider),
    ...shape,
    label: bindingLabel(),
    releaseRunnerLabel: releaseRunnerLabel(),
  });

const coolifyApplication = z.strictObject({
  id: z.string().min(1).max(64).optional(),
  label: z.string().min(1).max(100),
  resourceUuid: z.string().regex(/^[a-z0-9]{20,40}$/),
  healthUrl: httpsUrl().optional(),
});

// ISS-2427: a database the binding covers, which its backup and restore doors take; `scratch` marks
// the one a restore may write into, never a database the project serves from.
const coolifyDatabase = z.strictObject({
  label: z.string().min(1).max(100),
  resourceUuid: z.string().regex(/^[a-z0-9]{20,40}$/),
  scratch: z.boolean().optional(),
});

const BINDING_TARGETS = [
  targetOf('coolify', {
    applications: z
      .array(coolifyApplication)
      .min(1)
      .max(20)
      .refine((apps) => new Set(apps.map((a) => a.label)).size === apps.length, {
        message: 'two applications share a label; a label names one application in this binding',
      }),
    databases: z
      .array(coolifyDatabase)
      .max(20)
      .refine((dbs) => new Set(dbs.map((d) => d.label)).size === dbs.length, {
        message: 'two databases share a label; a label names one database in this binding',
      })
      .optional(),
  }),
  targetOf('shopify', {
    store: z.string().regex(/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/),
    themeRole: z.enum(['main', 'unpublished']).optional(),
  }),
  targetOf('epodsystem', {}),
  targetOf('autoflow', {
    shop: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
    path: repoFolder().optional(),
  }),
  targetOf('github', {
    installationId: z.number().int().positive(),
    owner: z.string().min(1).max(200),
    repo: z.string().min(1).max(200),
  }),
  targetOf('gitlab', {
    projectPath: z
      .string()
      .regex(/^[A-Za-z0-9_.][A-Za-z0-9_.-]*(\/[A-Za-z0-9_.][A-Za-z0-9_.-]*)+$/)
      .max(500)
      .optional(),
    projectId: z.number().int().positive().optional(),
  }),
  targetOf('sentry', {}),
  targetOf('rocketchat', rocketchatBindingTargetShape),
  targetOf('support-api', { ...supportApiBindingConfigSchema.shape }),
  targetOf('google', { defaultSpreadsheetId: z.string().min(1).max(200).optional() }),
  targetOf('agent', {}),
  targetOf('prometheus', monitoringConfigSchema.shape),
  // The site key is minted on bind: a document omits it or sends back its own.
  targetOf('widget', {
    ...widgetBindingConfigSchema.shape,
    siteKey: widgetBindingConfigSchema.shape.siteKey.optional(),
  }),
] as const;

const BINDING_TARGET_PROVIDERS: readonly string[] = BINDING_TARGETS.map(
  (target) => target.shape.provider.value,
);

function providerNamed(input: unknown): string {
  const provider =
    typeof input === 'object' && input !== null
      ? (input as { provider?: unknown }).provider
      : input;
  if (provider === undefined) return 'a target with no provider';
  return `provider ${JSON.stringify(provider)}`;
}
export const bindingDocumentSchema = z.strictObject({
  $schema: z.literal(`${SCHEMA_BASE}/binding-v1.json`),
  version: z.literal(1),
  id: uuid(),
  role: z.enum(BINDING_ROLES),
  connection: uuid(),
  agentAccess: z.enum(agentAccessValues).optional(),
  active: z.boolean().optional(),
  instructions: z.string().min(1).max(4000).optional(),
  target: z.discriminatedUnion('provider', BINDING_TARGETS, {
    error: (issue) =>
      issue.code === 'invalid_union'
        ? `${providerNamed(issue.input)} is not a binding target; target.provider is one of ${BINDING_TARGET_PROVIDERS.join(', ')}, each with the fields ${servedSchemaUrl('binding-v1.json')} names for it.`
        : undefined,
  }),
});

export type BindingDocument = z.infer<typeof bindingDocumentSchema>;

export const deploymentProviderSchema = z.enum(['coolify', 'shopify', 'epodsystem', 'autoflow']);
