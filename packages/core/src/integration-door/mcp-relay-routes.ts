// `/api/mcp-relay/:bindingId` (REQ-21 BC-2): the one door an agent's storefront MCP calls take. The
// relay ticket in its Authorization header is the credential, minted by core for this binding when
// the run's MCP config was resolved (`integrations/mcp-relay.ts`). Core adds the provider's own
// credential on the way out and streams the provider's answer back, so the agent never holds it.
// MCP's streamable HTTP transport: POST carries JSON-RPC, GET opens the server's stream, DELETE
// ends the session; each is passed through with the session headers the transport names.

import type { IntegrationRefusalCode } from '@forge/contracts/integrations';
import { Hono } from 'hono';
import {
  actingHeaders,
  actingMasterOf,
  holdersToAsk,
  MCP_RELAY_BODY_MAX_BYTES,
  readRelayTicket,
  relayedBinding,
  relayToUpstream,
  relayUpstreamOf,
} from '../integrations/index.js';
import { refuser } from '../lib/refusal.js';
import { noQuery, rawBody } from '../middleware/zod-validator.js';
import { requiresOwnCredential, runNamedByCall } from '../permissions/index.js';

const refuse = refuser<IntegrationRefusalCode>('INTEGRATION_REFUSED');

export const mcpRelayRoutes = new Hono();

// the relayed body is the agent's MCP message, passed on as sent: declared, never parsed here
const relayedMessage = rawBody(
  'application/json',
  'A JSON-RPC 2.0 message for the bound MCP server, relayed as sent; GET and DELETE carry none.',
  { required: false },
);

// no sign-in sits in front: the ticket, read and matched to the binding below, is the whole gate
const TICKET_ADMITS = requiresOwnCredential(
  'the relay ticket core minted into the run’s MCP config for this binding admits the call; a missing, expired or other binding’s ticket is refused INTEGRATION_RELAY_FORBIDDEN',
);

mcpRelayRoutes.on(
  ['GET', 'POST', 'DELETE'],
  '/:bindingId',
  TICKET_ADMITS,
  relayedMessage,
  noQuery,
  async (c) => {
    const bearer = /^Bearer\s+(.+)$/i.exec(c.req.header('authorization') ?? '')?.[1];
    const grant = bearer ? await readRelayTicket(bearer) : null;
    if (!grant || grant.bindingId !== c.req.param('bindingId')) {
      throw refuse(
        'INTEGRATION_RELAY_FORBIDDEN',
        "this relay is opened only by the relay ticket Forge put in the run's MCP config for this binding; it is missing, expired or for another binding, so nothing was relayed. A new pane or run of the project is handed a fresh one, and only for a binding a project admin has granted to agents (Settings → Integrations, beside the integration)",
        '/headers/authorization',
      );
    }
    const run = c.req.header('x-forge-run')?.trim();
    if (run) {
      const box = { deviceId: grant.deviceId ?? null, boundProjectId: grant.projectId };
      await runNamedByCall({ ...box, projectIds: [grant.projectId] }, run);
    }
    const pair = await relayedBinding(grant);
    if (!pair) {
      throw refuse(
        'INTEGRATION_RELAY_FORBIDDEN',
        `binding ${grant.bindingId} is no longer this project's, active and granted to agents, so nothing is relayed. Agent access is set with PUT /api/projects/${grant.projectId}/bindings/${grant.bindingId}. ${await holdersToAsk(grant.projectId)}`,
      );
    }
    const upstream = await relayUpstreamOf(pair);
    if (!upstream) {
      throw refuse(
        'INTEGRATION_RELAY_NO_CREDENTIAL',
        `the ${pair.binding.provider} connection holds no usable credential (its health on Settings → Integrations names why), so nothing was sent`,
      );
    }
    const method = c.req.method;
    const body = method === 'POST' ? await c.req.arrayBuffer() : undefined;
    if (body && body.byteLength > MCP_RELAY_BODY_MAX_BYTES) {
      throw refuse(
        'INTEGRATION_RELAY_BODY_TOO_LARGE',
        `the message is ${body.byteLength} bytes and the relay carries at most ${MCP_RELAY_BODY_MAX_BYTES} bytes in one call, so nothing was sent to ${pair.binding.provider}; send the payload in parts the provider's tool takes, or a smaller one`,
        '/body',
      );
    }
    return relayToUpstream(upstream, {
      method,
      header: (name) => c.req.header(name),
      paramHeaders: Array.from(c.req.raw.headers.entries()).filter(([name]) =>
        name.startsWith('mcp-param-'),
      ),
      ...(body ? { body } : {}),
      signal: c.req.raw.signal,
      acting: actingHeaders(grant, run, await actingMasterOf(grant)),
    });
  },
);
