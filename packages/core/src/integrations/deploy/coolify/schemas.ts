/**
 * The shapes a Coolify connection and binding are allowed to hold.
 *
 * ISS-1071 moved them out of `provider-schemas.ts` and beside the provider's client, confirm and
 * health-gate modules. Nothing outside this directory
 * names `coolify` any more: the adapter's declaration carries these, and the generic create and
 * PATCH paths resolve them from the registry.
 */

import { randomUUID } from 'node:crypto';
import { refusePrivateUrl } from '@forge/contracts/public-url';
import { z } from 'zod';
import { RELEASE_CHANNEL_KEYS, releaseChannelFields } from '../../index.js';

const coolifyTargetSchema = z
  .object({
    id: z.string().min(1).max(64).optional(),
    label: z.string().min(1).max(100),
    resourceUuid: z.string().min(1).max(200),
    healthUrl: z.string().url().max(500).superRefine(refusePrivateUrl).optional(),
  })
  .transform((t) => ({
    id: t.id ?? randomUUID(),
    label: t.label,
    resourceUuid: t.resourceUuid,
    ...(t.healthUrl ? { healthUrl: t.healthUrl } : {}),
  }));

/** ISS-2427: a database the binding covers; `scratch` marks the one a restore may write into. */
const coolifyDatabaseSchema = z.object({
  label: z.string().min(1).max(100),
  resourceUuid: z.string().min(1).max(200),
  scratch: z.boolean().optional(),
});

const TARGETS_ON_CONNECTION =
  "a Coolify connection carries no deploy target: the application a project deploys is its binding's (`PUT /api/projects/:id/bindings/:bindingId` with `target.applications`). Send this connection config without `targets`.";

const coolifyBaseUrl = z.string().url().max(500).superRefine(refusePrivateUrl);

/** The owner-scoped credential tier: where Coolify is, and nothing a project deploys to. */
export const coolifyConnectionConfigSchema = z.object({
  baseUrl: coolifyBaseUrl,
  targets: z.never({ error: TARGETS_ON_CONNECTION }).optional(),
  ...releaseChannelFields,
});

export const coolifyConnectionPatchConfigSchema = coolifyConnectionConfigSchema.partial();

export const coolifyConfigSchema = z.object({
  baseUrl: coolifyBaseUrl,
  targets: z
    .array(coolifyTargetSchema)
    .min(1)
    .max(20)
    .superRefine((targets, ctx) => {
      const seen = new Set<string>();
      for (const t of targets) {
        if (seen.has(t.label)) {
          ctx.addIssue({
            code: 'custom',
            message: `two deploy targets are both labelled "${t.label}" — a label names one application and must be unique within this binding`,
          });
          return;
        }
        seen.add(t.label);
      }
    }),
  databases: z.array(coolifyDatabaseSchema).max(20).optional(),
  ...releaseChannelFields,
});

export const coolifySecretsSchema = z.object({
  apiToken: z.string().min(8).max(2000),
});

export const COOLIFY_BINDING_CONFIG_KEYS = [
  'targets',
  'databases',
  ...RELEASE_CHANNEL_KEYS,
] as const;

export const COOLIFY_BINDING_ONLY_CONFIG_KEYS = ['targets', 'databases'] as const;
