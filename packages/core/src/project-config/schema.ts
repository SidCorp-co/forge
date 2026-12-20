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
import { REQUIREMENT_READINESS_GATES } from '@forge/contracts/requirements';
import { opsProgramSchema, scriptOpsSecretsSchema } from '@forge/contracts/script-sandbox';
import { stewardPolicySchema } from '@forge/contracts/steward-runtime';
import { supportApiBindingConfigSchema } from '@forge/contracts/support';
import { rocketchatBindingTargetShape } from '@forge/contracts/support-channel';
import {
  agentDenySchema,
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
import {
  actingSecretsSchema,
  productionReadFaults,
  productionReadSchema,
} from './acting-secrets-schema.js';
import { routesFaults } from './environment-routes.js';
import { releaseRuleSchema } from './release-rule-schema.js';
import { surfacesSchema } from './surfaces-schema.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SLUG = /^[a-z][a-z0-9-]{0,62}$/;
export const SHORT_NAME = /^[a-z][a-z0-9-]{0,31}$/;
const GIT_REF = /^(?!\/)(?!.*\/\/)(?!.*\.\.)(?!.*@\{)[A-Za-z0-9._/-]+(?<!\/)(?<!\.lock)$/;

/** A project's one-line description: what the system is, as the Workflows overview leads with it. */
const PROJECT_DESCRIPTION_MAX = 280;

export const uuid = () => z.string().regex(UUID);
export const slug = () => z.string().regex(SLUG);
const gitRef = () => z.string().min(1).max(200).regex(GIT_REF);

/** `host.tld/owner/repo`, `user@host.tld:owner/repo[.git]`, or an absolute path with no whitespace and no `.`/`..` segment. */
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

// a deliverable that lives only on the provider: no repository holds it, so a git project
// has nothing to send there — `rules.ts:checkGitlessBindings` refuses the pairing by name.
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

// a path prefix a service answers on the environment: `/api`, `/version`, `/static/`
const routePrefix = () =>
  z
    .string()
    .max(200)
    .regex(/^\/[^\s?#]*$/, 'a path prefix starting with `/` (no query or fragment)');
const routeList = () => unique(z.array(routePrefix()).min(1).max(20));

/** A forge-ops compose target Forge writes an environment's variables into (REQ-80 BC-10). */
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
    // the door outside Forge that deploys this environment (`forge-ops`, a CI pipeline): a release
    // lands here by the agent's record of that deploy (ISS-851)
    target: z
      .string()
      .min(1)
      .max(120)
      .regex(/^\S(?:.*\S)?$/, 'a name with no leading or trailing space')
      .optional(),
    // REQ-80 BC-10: a forge-ops compose target whose env file Forge writes the environment's
    // effective variables into, server-side, through the project's box: the forge-ops CLI there, the
    // target as forge-ops names it, and the forge-ops credential as project secrets (as ISS-707's)
    forgeOps: forgeOpsTargetSchema.optional(),
  }),
]);

const verificationSchema = z.strictObject({
  runtime: z.array(runtimeProbeSchema).min(1).max(3),
});

/** How many sites production may name beside its own, so a production is at most ten sites. */
export const PRODUCTION_SITES_MAX = 9;

// ISS-1077 — a further site production serves (webmail.lighthuman.vn beside mail.sidcorp.co): its own
// binding, trigger, origin and runtime verification. The environment's own deployment is its first
// site, named by the environment (`promotion-path.ts:sitesOf`); every site holds a binding, or is
// deployed outside Forge with a runtime verification of its own (ISS-1139, `deployment-rules.ts:checkSites`,
// PRODUCTION_SITE_UNVERIFIED).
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
    // which paths each declared service answers; the environment's `url` answers every other one.
    // A kept request probe is replayed on the origin that answers its path (ISS-470).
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
    // what the system is, in one line a person reads first (owner, 2026-10-04): the Workflows
    // overview leads with it instead of a design's summary, which records how the design was drawn.
    // Absent is undescribed; nothing else is read in its place.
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
      z.strictObject({ type: z.literal('github-check'), name: z.string().min(1).max(100) }),
      z.strictObject({ type: z.literal('gitlab-pipeline'), name: z.string().min(1).max(100) }),
      z.strictObject({ type: z.literal('none') }),
    ]),
    // `required`: a merge mark is refused MERGE_CHECK_MISSING until a passing merge check is
    // recorded at the commit marked (Issue to release r20 `rule-merge`, ISS-472). Absent: a check
    // is owed only by an issue that introduces an approved new pattern.
    mergeCheck: z.literal('required').optional(),
  }),
  environments: sized(z.record(slug(), environmentSchema), { max: 10 }),
  promotions: unique(
    z
      .array(
        z.strictObject({
          from: gitRef(),
          to: gitRef(),
          via: z.enum(['merge', 'cherry-pick']),
        }),
      )
      .max(5),
  ),
  // plan approval held as a project rule: `required` makes the kernel refuse a move into
  // `approved` by an actor without plans.approve (`issues/transition-guards.ts:planGuard`, refusal
  // PERMISSION_FORBIDDEN); absent is not required, and a run's own plan checkpoint is enough.
  plan: z
    .strictObject({
      approval: z.strictObject({ required: z.boolean() }),
    })
    .optional(),
  release: releaseRuleSchema.optional(),
  // which surface each changed path of a git landing touches (`surfaces-schema.ts`); absent, a
  // landing's paths are shown unclassified
  surfaces: surfacesSchema.optional(),
  // what the release asks of an issue (owner ruling on dev, 2026-10-04): `verdictsRequired: false`
  // lets the release hold pass without a passing verdict per criterion
  // (`issues/criteria-verdicts.ts:unearnedCriteriaReports`). Absent is `true`. `awaiting_release`
  // asks no verdict either way (REQ-45 BC-2).
  delivery: deliveryPolicySchema.optional(),
  // `designApprover` is retired (ADR 0007): ISS-159 until:no stored project document carries
  // it — still parsed so a stored document reads, refused on write (`rules.ts:checkRetiredApprovers`),
  // never read. `templates` are the project's own diagram templates
  // (policy over the kernel's built-ins, `@forge/contracts/workflow-templates`): complete ones, or
  // extensions that add to a built-in; absent is none.
  workflows: z
    .strictObject({
      designApprover: z.enum(DESIGN_APPROVERS).optional(),
      templates: z.array(projectWorkflowTemplateSchema).max(TEMPLATE_LIMITS.templates).optional(),
      // When a marked node is due a rewrite rather than a patch (REQ-17 BC-25, policy): absent values
      // read as `REWRITE_THRESHOLD_DEFAULTS` and are reported as defaults on the health read.
      rewriteThreshold: rewriteThresholdSchema.optional(),
    })
    .optional(),
  // `contracts.approver` is retired the same way and under the same amnesty as
  // `workflows.designApprover` above.
  contracts: z
    .strictObject({
      approver: z.enum(DESIGN_APPROVERS).optional(),
    })
    .optional(),
  // what of this project's content may leave for an embedding or LLM provider (decision Q8,
  // owner ruling 2026-10-03): `redact` scrubs on write and lets only redacted text out, `no_egress`
  // scrubs on write and lets nothing out. One guard reads it (`lib/data-egress.ts`). Absent is `off`.
  sensitiveData: z.enum(SENSITIVE_DATA_LEVELS).optional(),
  // whether the assistant may run a short computation over this project's data in an isolated
  // sandbox (REQ-32 C1, `reports/compute.ts`), and which sandboxes may take it. Absent is off: a
  // project turns execution on with `enabled: true`. `zdrOnly` (a zero-retention obligation) admits
  // only a sandbox declaring itself ZDR-eligible; a sandbox whose data leaves to a third party runs
  // only where `thirdParty: true` (unset or false admits only one whose data stays with Forge or on
  // the team's runner). A request no admitted sandbox can serve is refused by name, never routed on.
  compute: z
    .strictObject({
      enabled: z.boolean(),
      zdrOnly: z.boolean().optional(),
      thirdParty: z.boolean().optional(),
    })
    .optional(),
  // `readinessGate` is retired (REQ-34 r2, ISS-453): the requirement-ready checklist the kernel
  // judges on every agree replaced it. Still parsed so a stored document reads, refused on write
  // (`rules.ts:checkRetiredReadinessGate`), never read; ISS-453 until: no stored project document
  // carries it.
  requirements: z
    .strictObject({
      readinessGate: z.enum(REQUIREMENT_READINESS_GATES).optional(),
    })
    .optional(),
  // which steps wait on a person (REQ-34 r2 BC-25), as the gate profile resolves them (`person-gates`)
  approvals: approvalsSchema.optional(),
  // REQ-76 gate profile, absent = standard; written only through PUT /api/projects/:id/gates
  gates: gatesConfigSchema.optional(),
  // how long a resolved feedback item waits for anyone to confirm the fix before Forge verifies it
  // itself (owner, 2026-10-07): whole days, `FEEDBACK_VERIFY_WINDOW.defaultDays` where absent. A
  // value outside the bounds is refused naming the field, never clamped.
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
  // how a run's live preview starts (REQ-39 BC-11): the dev command, its port or `{port}`, the
  // directory and the idle close. Absent, core reads it from the repository's package.json each time
  // a preview opens (`@forge/contracts/preview:detectPreviewSettings`); `environment` naming a
  // production-tier environment is refused when a preview opens (BC-13).
  preview: previewSettingsSchema.optional(),
  // which changed files may take the fast lane after a preview is approved, the full-gate areas a
  // project adds to the built-in ones, and the deploy targets a web-only deploy fans out to (REQ-39
  // BC-7, BC-8; `@forge/contracts/fast-lane:classifyLane`). Absent, every change is full lane.
  fastLane: fastLaneSettingsSchema.optional(),
  // whether the steward acts at this project's handoffs (REQ-48); absent is on. Its `budget` is
  // retired (ISS-1255): refused on write (`rules.ts:checkRetiredStewardBudget`), never read, and
  // migration 0664 stripped every stored one.
  steward: stewardPolicySchema.optional(),
  // the language agents write this project's prose in (owner, 2026-10-04): a BCP-47 tag,
  // absent is `en`. Policy over the kernel: no write is refused for its language, only a tag that
  // is not one (`rules.ts:checkContentLanguage`, CONTENT_LANGUAGE_INVALID). Code, identifiers,
  // commits, PR text, machine-read fields and Forge's UI chrome are English whatever it says.
  contentLanguage: z.string().min(1).max(CONTENT_LANGUAGE_LIMITS.tagMax).optional(),
  // terms the prose keeps in English beyond the built-in technical ones
  // (`@forge/contracts/content-language:TECHNICAL_TERMS_KEPT_IN_ENGLISH`); absent is none.
  keepTermsInEnglish: unique(keepTermsInEnglishSchema).optional(),
  // the prefixes of codes this project's people read as their own, such as a store's order numbers
  // (`RIV` for RIV-68493): a room's screen never reads one as a Forge issue key, even where it is a
  // Forge prefix (ISS-1107, `messaging/internal-codes.ts:keyPrefixesOf`). Absent is none.
  userFacingCodes: unique(
    z
      .array(z.string().regex(/^[A-Z][A-Z0-9]{0,9}$/, 'a code prefix in upper case, such as RIV'))
      .min(1)
      .max(20),
  ).optional(),
  // the one channel every room agent of the project raises a permission or approval it needs, a
  // technical finding and an ask of the owner in, and nowhere else (ISS-1243, `support/technical-channel.ts`).
  // Absent is the project's own thread of the operations room its organization shares (ISS-1271),
  // and none where it binds none: never the owner's direct message, nor a named one beside that room (ISS-1623).
  technicalChannel: technicalChannelSchema.optional(),
  productDecider: productDeciderSchema.optional(),
  // the morning post in that channel listing every wait of the project open 12 hours or more, until
  // each is settled (ISS-1343, `support/wait-reminder.ts`). Absent is on at 08:00 Asia/Ho_Chi_Minh.
  waitReminder: waitReminderSchema.optional(),
  // the acts with serious consequence the project keeps from its room agents, refused by name and
  // raised in the technical channel (ISS-1243, `support/act-deny.ts`). Absent is all four; [] is none.
  agentDeny: agentDenySchema.optional(),
  // the secrets the project's master or its declared runs act with, each naming its readers
  // (REQ-88, `acting-secrets-schema.ts`); read at `acting-secret-door.ts`. Absent is none.
  actingSecrets: actingSecretsSchema.optional(),
  // which acting secret reads production, and as which role (ISS-1780): a master reads it before
  // asking anyone for read access. The secret must be one of `actingSecrets` the master reads. Absent is none.
  productionRead: productionReadSchema.optional(),
  execution: z.strictObject({
    plugin: z.strictObject({
      source: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),
      ref: z.string().regex(/^[0-9a-f]{40}$/),
    }),
  }),
});

export const projectDocumentSchema = projectDocumentObject.superRefine(productionReadFaults);

export type ProjectDocument = z.infer<typeof projectDocumentSchema>;
export type EnvironmentDeclaration = ProjectDocument['environments'][string];
export type SiteDeclaration = NonNullable<EnvironmentDeclaration['sites']>[number];

/** The roles a binding takes: the stored column's list (`db/release-axes.ts:bindingRoles`). */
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

const BINDING_TARGETS = [
  targetOf('coolify', {
    applications: z
      .array(coolifyApplication)
      .min(1)
      .max(20)
      .refine((apps) => new Set(apps.map((a) => a.label)).size === apps.length, {
        message: 'two applications share a label; a label names one application in this binding',
      }),
  }),
  targetOf('shopify', {
    store: z.string().regex(/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/),
    themeRole: z.enum(['main', 'unpublished']).optional(),
  }),
  targetOf('epodsystem', {}),
  targetOf('autoflow', { shop: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/) }),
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
  // what a project's monitoring binding watches (ISS-1225); its rules are checked against its
  // connection's ruler by `integrations/prometheus`
  targetOf('prometheus', monitoringConfigSchema.shape),
  // the site key is minted on bind (widget/site-key.ts): a document omits it or sends back its own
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

/** The providers whose deployment record an environment's state reads (`environment-state-schema.ts`). */
export const deploymentProviderSchema = z.enum(['coolify', 'shopify', 'epodsystem', 'autoflow']);
