import type { OutboxEventPayload } from '@forge/contracts/outbox-events';
import type { ProjectPermission } from '@forge/contracts/permissions';
import type { Said } from '@forge/contracts/said';
import type { z } from 'zod';
import type { Tx } from '../db/client.js';
import type { BindingRole } from '../db/schema.js';
import { type EgressSurface, isEgressSurface } from '../lib/data-egress.js';
import type { BindingTargetRefusal, VerifyBindingTargetArgs } from './binding-target-types.js';
import type { TargetedDeployAdapter } from './deploy/index.js';
import type { GitCredentialMint } from './git-credential-types.js';
import type { SourceHostFactory } from './source-host/index.js';

export type IntegrationProvider =
  | 'coolify'
  | 'epodsystem'
  | 'sentry'
  | 'rocketchat'
  | 'github'
  | 'gitlab'
  | 'google'
  | 'agent'
  | 'autoflow'
  | 'widget'
  | 'support-api'
  | 'prometheus';

export const INTEGRATION_PROVIDERS = [
  'coolify',
  'epodsystem',
  'sentry',
  'rocketchat',
  'github',
  'gitlab',
  'google',
  'agent',
  'autoflow',
  'widget',
  'support-api',
  'prometheus',
] as const satisfies readonly IntegrationProvider[];

const _providersExhaustive: IntegrationProvider =
  null as unknown as (typeof INTEGRATION_PROVIDERS)[number];
void _providersExhaustive;

export interface AdapterContext<
  TConfig extends Record<string, unknown> = Record<string, unknown>,
  TSecrets extends Record<string, unknown> = Record<string, unknown>,
> {
  connectionId: string;
  bindingId: string;
  projectId: string;
  provider: IntegrationProvider;
  role: BindingRole;
  config: TConfig;
  secrets: TSecrets;
  integrationSecret: string | null;
}

/** `needs_reauth`: the provider does not recognise the credential (401); `needs_scope`: it recognises it and refuses the route (403), so re-entering it changes nothing. */
export type HealthStatus = 'ok' | 'degraded' | 'error' | 'needs_reauth' | 'needs_scope';

export interface HealthCheckResult {
  status: HealthStatus;
  message?: string;
  says?: { message: Said };
  diagnostics?: Record<string, unknown>;
}

export interface OutboundDispatchInput<TPayload = unknown> {
  eventName: string;
  payload: TPayload;
  requestId?: string;
  runId?: string | null;
  onDeployOutcome?: (outcome: DeployDispatchOutcome) => Promise<void>;
}

export interface DeployTargetDispatch {
  deliveryId: string;
  targetLabel: string;
  deploymentUuid: string | null;
  status: 'pending' | 'failed';
  detail?: string;
}

export interface DeployDispatchOutcome {
  runId: string | null;
  bindingId: string;
  requestId?: string;
  targets: DeployTargetDispatch[];
}

export class NonRetryableDispatchError extends Error {
  constructor(
    message: string,
    readonly reason: string,
  ) {
    super(message);
    this.name = 'NonRetryableDispatchError';
  }
}

export interface OutboundDispatchResult {
  deliveryId: string;
  externalId?: string;
  durationMs: number;
}

export interface InboundDispatchInput {
  headers: Record<string, string | undefined>;
  rawBody: string;
  payload: unknown;
  emitFacts: (tx: Tx, facts: readonly InboundFact[]) => Promise<void>;
}

type InboundFactType = 'source.pushed' | 'source.reviewed';
export type InboundFact = {
  [T in InboundFactType]: { type: T; payload: OutboxEventPayload<T> };
}[InboundFactType];

export interface InboundDispatchResult {
  deliveryId: string;
  actions: number;
  refusal?: string;
}

export type AgentPath =
  | { readonly kind: 'none' }
  | { readonly kind: 'core-mediated'; readonly routes: readonly string[] }
  | {
      readonly kind: 'permission';
      readonly routes: readonly string[];
      readonly permission: ProjectPermission;
    }
  | {
      readonly kind: 'direct-mcp';
      readonly routes: readonly string[];
      readonly serverName: string;
      readonly justification: string;
      readonly egressSurface: EgressSurface;
      readonly previewSecrets: Record<string, unknown>;
      freshSecrets?(input: {
        connectionId: string;
        config: Record<string, unknown>;
        secrets: Record<string, unknown>;
      }): Promise<Record<string, unknown> | null>;
      buildEntry(
        config: Record<string, unknown>,
        secrets: Record<string, unknown>,
      ): Record<string, unknown> | null;
    };

export type AgentPathKind = AgentPath['kind'];

const CORE_MEDIATED_BY_DEFAULT: AgentPath = { kind: 'core-mediated', routes: [] };

export interface IntegrationCapabilities {
  onlyRole?: BindingRole;
  canDispatch: boolean;
  canReceiveWebhook: boolean;
  /** GitHub calls on every push, Sentry only on an error: a quiet Sentry binding is healthy, so this is declared, never inferred from `canReceiveWebhook`. */
  inboundUnprompted: boolean;
  /** Must equal `providerCanDeploy(provider)`: a screen offering a deploy role the create schema refuses is an affordance defect. */
  canDeploy: boolean;
  liveConfirmGate: boolean;
  hasDeliveryLog: boolean;
  multiBinding: boolean;
  webhookHeader?: string;
  webhookSignatureHeader?: string;
  webhookVerification?: 'hmac-sha256' | 'shared-token';
  agentPath: AgentPath;
}

interface IntegrationSchemas {
  connectionConfig: z.ZodTypeAny;
  /** zod refuses `.partial()` on an object carrying refinements, so each provider declares its own patch schema. */
  connectionPatchConfig: z.ZodTypeAny;
  bindingConfig: z.ZodTypeAny;
  patchConfig: z.ZodTypeAny;
  secrets: z.ZodTypeAny;
  patchSecrets: z.ZodTypeAny;
  primaryCredentialField: string | null;
  previousCredentialField: string | null;
  /** Everything not listed is written only as part of a rotation, so a PATCH naming one field of a credential set is not mistaken for a credential change. */
  independentSecretFields: readonly string[];
  bindingConfigKeys: readonly string[];
  bindingOnlyConfigKeys?: readonly string[];
}

interface IntegrationPresentation {
  label: string;
  alwaysEnvironmentKeyed: boolean;
  neverCheckedDetail: Said;
  cardMeta?: (config: Record<string, unknown>) => Record<string, unknown>;
  bindingIdentity?: (config: Record<string, unknown>) => string | null;
  reportedIdentities?: (
    bindings: readonly ReportedIdentityBinding[],
  ) => Promise<ReadonlyMap<string, string>>;
}

export interface ReportedIdentityBinding {
  id: string;
  config: Record<string, unknown>;
  connection: IntegrationConnectionLike & { id: string };
}

interface IntegrationConnectionLike {
  secretsEnc: Buffer | null;
}

export interface IntegrationUsage {
  hint?: string;
  guideSlug?: string;
  renderExtra?: (config: Record<string, unknown>) => string | null;
}

export type {
  AlongsideBinding,
  BindingTargetRefusal,
  VerifyBindingTargetArgs,
} from './binding-target-types.js';

export interface StorefrontTargetArgs {
  connectionId: string;
  config: Record<string, unknown>;
  readSecrets(): Record<string, unknown>;
}

/** One step of a platform workflow run, as a watch reads it: `text` is what the step logged. */
export interface WorkflowRunStep {
  readonly seq: number;
  readonly node: string;
  readonly status: string;
  readonly text: string;
}

/** One run of a platform workflow, newest first in a read, with its steps. */
export interface WorkflowRun {
  readonly id: string;
  readonly startedAt: string;
  readonly status: string;
  readonly steps: readonly WorkflowRunStep[];
}

export type WorkflowRunLogRead<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: string };

/** A provider whose workflows log their runs: the codes it holds, and a workflow's runs since a time. */
export interface WorkflowRunLogReader {
  /** The platform's name as a person knows it, for a refusal or a cited row. */
  readonly label: string;
  workflowCodes(args: StorefrontTargetArgs): Promise<WorkflowRunLogRead<string[]>>;
  runsSince(
    args: StorefrontTargetArgs & { workflow: string; since: Date; limit: number },
  ): Promise<WorkflowRunLogRead<WorkflowRun[]>>;
}

export type StorefrontDraftReading = (
  | { readonly kind: 'read'; readonly draftVersion: string; readonly workflowCode: string }
  | { readonly kind: 'missing'; readonly detail: string }
  | { readonly kind: 'unreadable'; readonly detail: string }
) & {
  readonly readAt?: string;
};

export type StorefrontPublishedReading =
  | {
      readonly kind: 'published';
      readonly workflowCode: string;
      readonly version: number;
      readonly publishedAt: string;
      readonly graphVersion: string;
      readonly firstLiveAt: string;
    }
  | { readonly kind: 'unpublished'; readonly workflowCode: string }
  | { readonly kind: 'missing'; readonly detail: string }
  | { readonly kind: 'unreadable'; readonly detail: string };

type Unanswered =
  | { readonly kind: 'missing'; readonly detail: string }
  | { readonly kind: 'unreadable'; readonly detail: string };

export type StorefrontRouteReading =
  | {
      readonly kind: 'published' | 'unpublished';
      readonly method: string;
      readonly path: string;
      readonly workflowCode: string;
    }
  | Unanswered;

export type StorefrontPageReading =
  | {
      readonly kind: 'published';
      readonly handle: string;
      readonly publishedAt: string | null;
      readonly unpublishedChanges: boolean;
    }
  | { readonly kind: 'unpublished'; readonly handle: string }
  | Unanswered;

export type StorefrontThemeReading =
  | {
      readonly kind: 'served';
      readonly themeId: string;
      readonly publishedAt: string | null;
      readonly files: ReadonlyMap<string, string>;
    }
  | { readonly kind: 'unreadable'; readonly detail: string };

export type StorefrontSettingReading =
  | { readonly kind: 'value'; readonly value: string }
  | Unanswered;

export interface StorefrontServedAsk {
  readonly workflowIds: readonly string[];
  readonly routeIds: readonly string[];
  readonly pageIds: readonly string[];
  readonly theme: boolean;
  readonly settingKeys: readonly string[];
}

export interface StorefrontServed {
  readonly workflows: ReadonlyMap<string, StorefrontPublishedReading>;
  readonly routes: ReadonlyMap<string, StorefrontRouteReading>;
  readonly pages: ReadonlyMap<string, StorefrontPageReading>;
  readonly theme: StorefrontThemeReading | null;
  readonly settings: ReadonlyMap<string, StorefrontSettingReading>;
}

export interface IntegrationAdapterMethods<
  TConfig extends Record<string, unknown> = Record<string, unknown>,
  TSecrets extends Record<string, unknown> = Record<string, unknown>,
> {
  /** GitHub signs with the secret created with the App, so a binding that minted its own would fail every signature check. */
  inboundSecretField?: string;
  inboundSecretHome?: string;
  onConnectionChanged?(connectionId: string): void;
  onBindingCreated?(args: {
    projectId: string;
    role: string;
    config: Record<string, unknown>;
  }): Promise<Record<string, unknown>>;
  verifyBindingTarget?(args: VerifyBindingTargetArgs): Promise<BindingTargetRefusal[]>;
  verifyConnection?(args: {
    config: Record<string, unknown>;
    secrets: Record<string, unknown>;
  }): BindingTargetRefusal[];
  settleBindingConfig?(args: {
    bindingId: string;
    config: Record<string, unknown>;
    held: Record<string, unknown> | null;
  }): Promise<
    { ok: true; config: Record<string, unknown> } | { ok: false; refusals: BindingTargetRefusal[] }
  >;
  healthcheck(ctx: AdapterContext<TConfig, TSecrets>): Promise<HealthCheckResult>;
  healthReadsBinding?: true;
  deploymentRecords?(
    ctx: AdapterContext<TConfig, TSecrets>,
    timeoutMs: number,
  ): TargetedDeployAdapter;
  dispatchOutbound?(
    ctx: AdapterContext<TConfig, TSecrets>,
    input: OutboundDispatchInput,
  ): Promise<OutboundDispatchResult>;
  handleInbound(
    ctx: AdapterContext<TConfig, TSecrets>,
    input: InboundDispatchInput,
  ): Promise<InboundDispatchResult>;
}

/** A caller holding this calls `dispatchOutbound` without a guard; a bare `IntegrationAdapterMethods` asks `registry.ts:dispatchThrough`. */
export type DispatchingAdapterMethods<
  TConfig extends Record<string, unknown> = Record<string, unknown>,
  TSecrets extends Record<string, unknown> = Record<string, unknown>,
> = IntegrationAdapterMethods<TConfig, TSecrets> &
  Required<Pick<IntegrationAdapterMethods<TConfig, TSecrets>, 'dispatchOutbound'>>;

export interface IntegrationDeclaration<
  TConfig extends Record<string, unknown> = Record<string, unknown>,
  TSecrets extends Record<string, unknown> = Record<string, unknown>,
> {
  readonly provider: IntegrationProvider;
  readonly capabilities: IntegrationCapabilities;
  readonly schemas: IntegrationSchemas;
  readonly usage: IntegrationUsage | null;
  readonly presentation: IntegrationPresentation | null;
  readonly adapter?: IntegrationAdapterMethods<TConfig, TSecrets>;
  readonly storefrontTarget?: (args: StorefrontTargetArgs) => Promise<Record<string, unknown>>;
  readonly storefrontDrafts?: (
    args: StorefrontTargetArgs & { workflowIds: readonly string[] },
  ) => Promise<Map<string, StorefrontDraftReading>>;
  readonly storefrontPublished?: (
    args: StorefrontTargetArgs & { ask: StorefrontServedAsk },
  ) => Promise<StorefrontServed>;
  readonly workflowRunLog?: WorkflowRunLogReader;
  readonly sourceHost?: SourceHostFactory;
  readonly gitCredential?: GitCredentialMint;
}

type IntegrationDeclarationInput<
  TConfig extends Record<string, unknown> = Record<string, unknown>,
  TSecrets extends Record<string, unknown> = Record<string, unknown>,
> = Omit<IntegrationDeclaration<TConfig, TSecrets>, 'capabilities'> & {
  readonly capabilities: Omit<IntegrationCapabilities, 'agentPath'> & {
    readonly agentPath?: AgentPath;
  };
};

export function declareIntegration<
  TConfig extends Record<string, unknown> = Record<string, unknown>,
  TSecrets extends Record<string, unknown> = Record<string, unknown>,
>(
  input: IntegrationDeclarationInput<TConfig, TSecrets>,
): IntegrationDeclaration<TConfig, TSecrets> {
  const path = input.capabilities.agentPath;
  if (path?.kind === 'direct-mcp' && !isEgressSurface(path.egressSurface)) {
    throw new Error(
      `integration declared with an undeclared egress: provider ${input.provider} hands its credential to an agent session (agentPath direct-mcp) and names ${path.egressSurface === undefined ? 'no egress surface' : `egress surface "${String(path.egressSurface)}", which lib/data-egress.ts:EGRESS_SURFACES does not declare`}; set agentPath.egressSurface to 'integration.credential' (REQ-12 BC-22)`,
    );
  }
  return {
    ...input,
    capabilities: {
      ...input.capabilities,
      agentPath: input.capabilities.agentPath ?? CORE_MEDIATED_BY_DEFAULT,
    },
  };
}
