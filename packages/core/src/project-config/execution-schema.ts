import { z } from 'zod';
import { connectorPolicySchema } from './connector-policy.js';

/** How the project's work runs: the plugin version its runs load, and which MCP connectors a session carries. */
export const executionSchema = z.strictObject({
  plugin: z.strictObject({
    source: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),
    ref: z.string().regex(/^[0-9a-f]{40}$/),
  }),
  // replaces the runner's own connector policy whole (REQ-142, `connector-policy.ts`); absent: the runner's applies
  connectors: connectorPolicySchema.optional(),
});
