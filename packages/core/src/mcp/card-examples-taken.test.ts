// @direct-test-of packages/core/src/mcp/cards.ts
// @direct-test-of packages/core/src/issues/cards.ts
// @direct-test-of packages/core/src/feedback/cards.ts
// @direct-test-of packages/core/src/boxes/tool.ts
// @direct-test-of packages/core/src/product-door/questions-tool.ts
// ISS-2286: an example a card teaches is one its door takes, and describe asks no argument the door does not.

import { readFileSync } from 'node:fs';
import { doorReportRequestSchema } from '@forge/contracts/door-use';
import { referenceSearchQuerySchema } from '@forge/contracts/references';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { describe, expect, it } from 'vitest';
import { channelBodySchemas } from '../ecosystem/channel-schema.js';
import { FORGE_RECORD_FIELD_BUDGET, overBudget } from '../messaging/forge-record.js';
import { AFFORDANCE_CARDS } from '../prompt/index.js';
import { actionCatalog } from './action-catalog.js';
import { servedDoorCatalog } from './door-catalog.js';
import { mcpTools } from './server.js';
import { REST_TWINS } from './twins.js';

const UUID = '11111111-1111-4111-8111-111111111111';
const filled = (v: unknown): unknown =>
  typeof v === 'string'
    ? /^<[^>]+>$/.test(v)
      ? UUID
      : v
    : Array.isArray(v)
      ? v.map(filled)
      : v && typeof v === 'object'
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, filled(x)]))
        : v;

const ajv = new Ajv2020({ strict: false, allErrors: true });
(addFormats as unknown as (a: Ajv2020) => void)(ajv);
const judge = (schema: object, value: unknown): string | null => {
  const validate = ajv.compile(schema);
  return validate(value) ? null : ajv.errorsText(validate.errors);
};

/**
 * Cards whose REST twin takes none of their MCP example's path keys (`projectId` and the like) and that
 * carry no `restExample` yet: the twin's caller reads an example it refuses. Debt 5781f5af, owned by
 * each card's door; an entry leaves as its card gains a `restExample`, and the test refuses a stale one.
 */
const MCP_EXAMPLE_ON_REST = new Set([
  'bot.open',
  'bot.send',
  'cases.join',
  'cases.open',
  'cases.say',
  'channel.draft',
  'channel.edit',
  'channel.hold',
  'channel.release',
  'channel.supersede',
  'channel.withdraw',
  'config.gates_write',
  'design.design_decide',
  'design.design_withdraw',
  'design.mockup_accept',
  'design.mockup_comment',
  'design.mockup_propose',
  'design.mockup_return',
  'design.mockup_withdraw',
  'design.suggestion_accept',
  'design.suggestion_create',
  'design.suggestion_reject',
  'design.suggestion_revise',
  'design.suggestion_withdraw',
  'ecosystem.context',
  'ecosystem.contract_version_decide',
  'ecosystem.contract_version_publish',
  'feedback.reopen',
  'feedback.reply',
  'feedback.verify',
  'module.place',
  'module.relate',
  'project_feedback.attach',
  'project_feedback.clarify',
  'project_feedback.detach',
  'references.add',
  'references.propose',
  'references.remove',
  'references.update',
  'releases.name',
  'requirements.link_design',
  'requirements.propose',
  'requirements.revise',
  'requirements.similar',
  'requirements.trace_criterion',
  'requirements.withdraw',
]);

const actions = actionCatalog(mcpTools({ principal: { userId: 'cards-test' } } as never));
const entry = (id: string) => {
  const found = actions.get(id);
  if (!found) throw new Error(`no action ${id}`);
  return found;
};

describe('every card example is a call its door takes (ISS-2286)', () => {
  it('over MCP: no args carry `action`, and each example satisfies the input describe answers', () => {
    const wrong: string[] = [];
    for (const e of actions.values()) {
      const example = e.card?.example;
      // an entry with its own example is what describe shows; the card's is then only the guide page's
      if (!example || e.example) continue;
      if ('action' in example) wrong.push(`${e.id}: forge_call refuses args carrying \`action\``);
      const why = judge(e.input, filled(example));
      if (why) wrong.push(`${e.id}: ${why}`);
    }
    expect(wrong).toEqual([]);
  });

  it('over REST: each route’s card body satisfies the published request body', async () => {
    const api = JSON.parse(
      readFileSync(new URL('../../contracts/forge-api.openapi.json', import.meta.url), 'utf8'),
    );
    const served = (await servedDoorCatalog()).doors.filter((d) => d.surface === 'rest');
    const cards = [
      ...served.flatMap((d) => (d.card ? [{ ...d.card, id: d.id }] : [])),
      ...AFFORDANCE_CARDS,
    ];
    const wrong: string[] = [];
    for (const card of cards) {
      const [method = '', path = ''] = card.id.split(' ');
      const body =
        api.paths[path.replace(/:(\w+)/g, '{$1}')]?.[method.toLowerCase()]?.requestBody?.content?.[
          'application/json'
        ]?.schema;
      const shown = card.restExample ?? card.example;
      if (!body || !shown) continue;
      const why = judge({ ...body, components: api.components }, filled(shown));
      if (why) wrong.push(`${card.id}: ${why}`);
    }
    expect([...new Set(wrong)]).toEqual([]);
  });

  it('a card names its REST twin an example that twin takes, its REST example or else its own (ISS-2340, ISS-2375)', () => {
    const api = JSON.parse(
      readFileSync(new URL('../../contracts/forge-api.openapi.json', import.meta.url), 'utf8'),
    );
    const wrong: string[] = [];
    const owed = new Set<string>();
    let boxTwins = 0;
    for (const e of actions.values()) {
      const box = e.id.startsWith('box.');
      const shown = e.card?.restExample ?? e.card?.example;
      if (!shown) continue;
      for (const twin of REST_TWINS[e.id] ?? []) {
        const [method = '', path = ''] = twin.split(' ');
        const body =
          api.paths[path.replace(/:(\w+)/g, '{$1}')]?.[method.toLowerCase()]?.requestBody
            ?.content?.['application/json']?.schema;
        if (!body) continue;
        if (box) boxTwins += 1;
        const why = judge({ ...body, components: api.components }, filled(shown));
        if (why && MCP_EXAMPLE_ON_REST.has(e.id)) owed.add(e.id);
        else if (why) wrong.push(`${e.id} over ${twin}: ${why}`);
      }
    }
    expect(wrong).toEqual([]);
    // an entry whose card its twin now takes leaves the list
    expect([...MCP_EXAMPLE_ON_REST].filter((id) => !owed.has(id))).toEqual([]);
    expect(boxTwins, 'open, act, attach, sign_in, span, record, close and redact').toBe(8);
  });

  it('a card shared with a REST door whose body differs shows that door its own example', async () => {
    const door = (await servedDoorCatalog()).doors.find((d) => d.id === 'design.design_propose');
    expect(door?.card?.restExample).toEqual({ revision: 3, issue: 'ISS-640' });
    expect(door?.card?.example).toHaveProperty('projectId');
  });

  it('a channel card’s body is one its document type takes', () => {
    for (const id of ['channel.draft', 'channel.reply', 'channel.edit']) {
      const example = entry(id).card?.example as {
        type: keyof typeof channelBodySchemas;
        body: unknown;
      };
      const parsed = channelBodySchemas[example.type].safeParse(example.body);
      expect(parsed.error?.issues ?? [], id).toEqual([]);
    }
  });

  it('describe does not require what feedback.door and references.search take without', () => {
    const unplaced = { verdict: 'missing', what: 'no door reads the thing I need' };
    expect(doorReportRequestSchema.safeParse(unplaced).success).toBe(true);
    expect(judge(entry('feedback.door').input, unplaced)).toBeNull();
    expect(referenceSearchQuerySchema.safeParse({}).success).toBe(true);
    expect(judge(entry('references.search').input, { projectId: UUID })).toBeNull();
  });
});

describe('a card says the limit its door refuses on (ISS-2286)', () => {
  const card = async (id: string) =>
    (await servedDoorCatalog()).doors.find((d) => d.id === id)?.card;

  it('a record field’s budget is on the events card', async () => {
    expect(overBudget('x'.repeat(FORGE_RECORD_FIELD_BUDGET + 1))).toBe(1);
    expect((await card('POST /api/issues/:id/events'))?.practice.join(' ')).toContain(
      `at most ${FORGE_RECORD_FIELD_BUDGET} characters`,
    );
  });

  it('a duplicate’s root and checklist answers are on the triage card', async () => {
    const practice = (await card('POST /api/projects/:id/feedback/:fb/triage'))?.practice.join(' ');
    expect(practice).toContain('duplicateOf names a root');
    expect(practice).toContain('FEEDBACK_DUPLICATE_CHAIN');
    expect(practice).toContain('on every route but decline, duplicate included');
  });
});
