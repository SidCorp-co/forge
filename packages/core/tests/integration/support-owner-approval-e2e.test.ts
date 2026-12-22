import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // the product API's credential and the owner's are sealed in the integration vault
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { api } from '../helpers/api.js';
import { rows } from '../helpers/factories.js';
import { AgentWorld } from '../helpers/support-agent-world.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';

// @direct-test-of packages/core/src/support/owner-approval.ts
// @direct-test-of packages/core/src/support/owner-act.ts
//
// ISS-1014 c2 (design support-owner-acts, step approval-gate, REQ-85 BC-6): an act the product gates
// on a person's approval, here approving a key code, still passes it when the room makes it as the
// owner. The room asks him in his thread and runs it only on his plain agreement, which it cites;
// nobody else's word, and no word of his written before he was asked, stands for it.

const w = new AgentWorld();
let chat: StandInRocketChat;

/** The product: it approves a key code for whoever its credential is, and records every call. */
class Product {
  base = '';
  readonly calls: { url: string; body: string }[] = [];
  private server!: Server;

  async start(): Promise<void> {
    this.server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      this.calls.push({ url: req.url ?? '', body: Buffer.concat(chunks).toString('utf8') });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ approved: true }));
    });
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', () => r()));
    this.base = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/api`;
  }

  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((r) => this.server.close(() => r()));
  }
}

const product = new Product();

beforeAll(async () => {
  await w.openAgent();
  chat = w.stand;
  await product.start();
}, 120_000);

afterAll(async () => {
  await product.close();
  await w.stop();
});

describe('ISS-1014 c2: an act the product gates on approval waits for the owner’s cited agreement', () => {
  it('refuses approval on a tool that is not an owner act, when it is bound', async () => {
    const bound = await api(w.owner, 'POST', '/api/integration-connections', {
      provider: 'support-api',
      displayName: 'Other',
      config: { baseUrl: product.base },
      secrets: { headers: { 'X-Api-Key': 'k' } },
      bindings: [
        {
          projectId: w.projectId,
          role: 'service',
          target: {
            provider: 'support-api',
            label: 'other',
            tools: [
              {
                name: 'read_it',
                kind: 'diagnose',
                approval: true,
                method: 'GET',
                path: '/it',
                summary: 'read it',
              },
            ],
          },
        },
      ],
    });
    expect(bound.status, JSON.stringify(bound.body)).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(bound.body)).toContain('approval gates an owner act');
  });
});
