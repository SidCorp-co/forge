import { REASON_PARAGRAPH_MAX } from '@forge/contracts/comments';
import { refusePrivateHostPort } from '@forge/contracts/public-url';
import { z } from 'zod';
import { RELEASE_CHANNEL_KEYS, releaseChannelFields } from '../index.js';

const sentryTargetSchema = z.object({
  label: z.string().min(1).max(120),
  organizationSlug: z.string().min(1).max(200).optional(),
  projectSlug: z.string().min(1).max(200).optional(),
  environment: z.string().min(1).max(120).optional(),
  notes: z.string().max(REASON_PARAGRAPH_MAX).optional(),
});

export const SENTRY_TARGET_OLD_SHAPE =
  'a top-level `organizationSlug` or `projectSlug` is the Sentry config shape ISS-526 retired; name each Sentry project as an entry of `targets`, as { label, organizationSlug, projectSlug }.';

export const sentryConfigBase = z.object({
  host: z.string().min(1).max(255).superRefine(refusePrivateHostPort),
  targets: z.array(sentryTargetSchema).max(50).optional(),
  organizationSlug: z.never({ error: SENTRY_TARGET_OLD_SHAPE }).optional(),
  projectSlug: z.never({ error: SENTRY_TARGET_OLD_SHAPE }).optional(),
  ...releaseChannelFields,
});

export const sentrySecretsSchema = z.object({
  authToken: z.string().min(8).max(2000),
});

export const SENTRY_BINDING_CONFIG_KEYS = RELEASE_CHANNEL_KEYS;
