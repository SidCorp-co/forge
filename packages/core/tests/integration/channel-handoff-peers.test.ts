/**
 * ISS-2128 (FB-1265): the peer list and the handoff door answer one rule. forge-plugin listed forge as
 * a peer because forge publishes contracts into their ecosystem, and was refused HANDOFF_NOT_LINKED
 * handing it a finding, since the plugin declared no consumption of forge and the ecosystem shows
 * members to counterparties alone. Here neither side consumes the other.
 *
 * @direct-test-of packages/core/src/ecosystem/peer-rule.ts
 * @direct-test-of packages/core/src/ecosystem/peer-read.ts
 * @direct-test-of packages/core/src/ecosystem/fence-way.ts
 * @direct-test-of packages/core/src/ecosystem/channel-handoff.ts
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type ChannelWorld,
  openChannelWorld,
  type Reply,
  speaker,
} from '../helpers/channel-world.js';
import { closeWorld, forgeInterface, ok, pluginInterface } from '../helpers/ecosystem-world.js';

let w: ChannelWorld;
let say: ReturnType<typeof speaker>;

beforeAll(async () => {
  w = await openChannelWorld();
  say = speaker(w);
  // neither project consumes the other: no counterparty edge, so only publishing lists them
  ok(
    await say('plugin', 'PUT', `/api/projects/${w.project.plugin}/interface`, {
      baseRevision: 1,
      document: { ...pluginInterface(w), consumes: [] },
    }),
  );
  ok(
    await say('platform', 'PUT', `/api/projects/${w.project.forge}/interface`, {
      baseRevision: 2,
      document: { ...forgeInterface(w), consumes: [] },
    }),
  );
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

const peersOf = async (who: 'plugin' | 'platform', project: string) => {
  const r = ok(await say(who, 'GET', `/api/projects/${project}/ecosystems`));
  return (r.memberships as { ecosystem: { id: string }; peers: { project: { id: string } }[] }[])
    .filter((m) => m.ecosystem.id === w.eco)
    .flatMap((m) => m.peers.map((p) => p.project.id));
};

const handFromPlugin = async (to: string) => {
  const issue = ok(
    await say('masterPlugin', 'POST', `/api/projects/${w.project.plugin}/issues`, {
      title: 'The plugin needs a field the API does not return',
      description: 'The drive job reads a field forge-api leaves out.',
    }),
    201,
  );
  return say('masterPlugin', 'POST', `/api/projects/${w.project.plugin}/channel/handoffs`, {
    to,
    item: issue.displayId,
    kind: 'bug',
    title: 'forge-api leaves out the field the drive job reads',
    whereSeen: 'GET /api/issues/:id',
  });
};

const refusedCode = (r: Reply) => r.json.error?.code;

describe('a listed contract publisher takes a handoff without being consumed (ISS-2128)', () => {
  it('lists forge to the plugin, which consumes nothing of it, and the ecosystem shows no edge', async () => {
    expect(await peersOf('plugin', w.project.plugin)).toContain(w.project.forge);
  });

  it('hands the plugin’s finding to forge’s intake and records it on both sides', async () => {
    const r = await handFromPlugin(w.project.forge);
    expect(r.status, JSON.stringify(r.json)).toBe(201);
    expect(r.json.handoff).toMatchObject({
      ecosystem: { id: w.eco },
      from: { project: { id: w.project.plugin } },
      to: { project: { id: w.project.forge } },
      created: true,
    });
    const fb = ok(
      await say(
        'masterForge',
        'GET',
        `/api/projects/${w.project.forge}/feedback/${r.json.handoff.to.feedback.key}`,
      ),
    ).feedback;
    expect(fb.origin).toMatchObject({ project: { id: w.project.plugin } });
  });

  it('every project on a peer list is accepted, and the plugin’s publication lists it to forge too', async () => {
    expect(await peersOf('platform', w.project.forge)).toContain(w.project.plugin);
    for (const peer of await peersOf('plugin', w.project.plugin)) {
      const r = await handFromPlugin(peer);
      expect([201, 200], JSON.stringify(r.json)).toContain(r.status);
    }
  });
});

describe('a fenced write toward a listed publisher points at the handoff door', () => {
  it('names the handoff door, never that the projects are not linked', async () => {
    const r = await say('masterPlugin', 'POST', `/api/projects/${w.project.forge}/issues`, {
      title: 'Written across the fence',
      description: 'The plugin master files straight on forge.',
    });
    expect(r.status, JSON.stringify(r.json)).toBe(403);
    const said = JSON.stringify(r.json);
    expect(said).toContain('PAT_PROJECT_OUTSIDE_FENCE');
    expect(said).toContain(`/api/projects/${w.project.plugin}/channel/handoffs`);
    expect(said).not.toContain('No ecosystem channel carries');
  });
});

describe('a project not listed is still refused by name, saying nothing of whether it exists', () => {
  it('refuses a member that neither publishes nor is shown, a non-member and a nonexistent project alike', async () => {
    expect(await peersOf('plugin', w.project.plugin)).not.toContain(w.project.store);
    const none = randomUUID();
    const refused = {
      hidden: await handFromPlugin(w.project.store),
      outside: await handFromPlugin(w.project.internal),
      absent: await handFromPlugin(none),
    };
    for (const r of Object.values(refused)) {
      expect(r.status, JSON.stringify(r.json)).toBe(422);
      expect(refusedCode(r)).toBe('HANDOFF_NOT_LINKED');
    }
    const norm = (r: Reply, id: string) => String(r.json.detail).replaceAll(id, '<p>');
    expect(norm(refused.hidden, w.project.store)).toBe(norm(refused.absent, none));
    expect(norm(refused.outside, w.project.internal)).toBe(norm(refused.absent, none));
  });
});
