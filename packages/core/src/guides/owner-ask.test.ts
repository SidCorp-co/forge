// @direct-test-of packages/runner/crates/runner-workspace/assets/forge-master-skill.md
// @direct-test-of packages/core/src/guides/owner-ask.ts
// @direct-test-of packages/core/src/guides/registry.ts
// @direct-test-of packages/core/src/guides/product-role-guide.ts
// @direct-test-of packages/core/src/guides/dispatch-guide.ts
// @direct-test-of packages/core/src/prompt/facts/registry.ts
// @direct-test-of packages/core/src/guides/issue-guides.ts
// @direct-test-of packages/core/src/guides/master-guide.ts
// @direct-test-of packages/core/src/guides/feedback-guide.ts
// @direct-test-of packages/core/src/questions/routes.ts
// @direct-test-of packages/core/src/steward/door-decide.ts
// @direct-test-of packages/core/src/release-batch/prompt.ts
// @direct-test-of packages/core/src/prompt/state-prompts/release-batch.ts
// The texts that list what a person is asked (REQ-133, ISS-1966) list the same cases as the org rule
// decision-authority; a text served with a shorter or different list goes red here naming itself.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { composeLayers } from '../assistant/prompt/layer.js';
import { METHOD_LAYERS } from '../assistant/prompt/layers.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { listFacts, renderFact } from '../prompt/facts/registry.js';
import { provideAssistantMethod } from './assistant-method-guide.js';
import { OWNER_ASK_LIST } from './owner-ask.js';
import { listGuides } from './registry.js';
import { guideRoutes } from './routes.js';

provideAssistantMethod(composeLayers(METHOD_LAYERS));
provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });

const flat = (text: string) => text.replace(/\s+/g, ' ');

async function served(slug: string): Promise<string> {
  const res = await guideRoutes.request(`/guides/${slug}.md`);
  expect(res.status, `guide ${slug} is not served`).toBe(200);
  return flat(await res.text());
}

/** The names of the texts that do not carry the one list. */
function drifted(texts: Record<string, string>): string[] {
  return Object.entries(texts)
    .filter(([, text]) => !text.includes(OWNER_ASK_LIST))
    .map(([name]) => name);
}

describe('every text that lists what a person is asked lists the same cases', () => {
  it('agent-setup, product-role, dispatch and the run instructions carry the one list', async () => {
    const texts = {
      'guides/agent-setup': await served('agent-setup'),
      'guides/product-role': await served('product-role'),
      'guides/dispatch': await served('dispatch'),
      'facts/pipeline-rules': flat(renderFact('pipeline-rules') ?? ''),
    };
    expect(drifted(texts)).toEqual([]);
  });

  it('goes red naming the file when a text lists the cases shorter', () => {
    expect(
      drifted({
        'guides/dispatch': 'He is asked only for money, an irreversible production risk, a grant.',
        'guides/product-role': `a person is asked only for ${OWNER_ASK_LIST}.`,
      }),
    ).toEqual(['guides/dispatch']);
  });
});

/** A "real money" sentence that is not an ask list: said after the owner already ruled. */
const AFTER_RULED = /ask(?:ed)? (?:him )?again only for/i;

/** The sentences of a text that list the cases ("real money") without the one list. */
function shortLists(text: string): string[] {
  return flat(text)
    .split(/(?<=[.;!?])\s+/)
    .filter((sentence) => /real money/i.test(sentence))
    .filter((sentence) => !AFTER_RULED.test(sentence) && !sentence.includes(OWNER_ASK_LIST));
}

const report = (found: Record<string, string[]>) =>
  Object.entries(found).flatMap(([name, sentences]) => sentences.map((s) => `${name}: ${s}`));

describe('no served text carries a shorter list of what a person is asked', () => {
  it('shortLists names the sentence of a list that lacks the rest', () => {
    expect(
      shortLists('Ask only for money. A person owns irreversible, real money, credentials.'),
    ).toEqual(['A person owns irreversible, real money, credentials.']);
    expect(
      shortLists(`He is asked for ${OWNER_ASK_LIST}. Ask him again only for real money.`),
    ).toEqual([]);
  });

  it('every guide and every fact that says "real money" carries the full list', async () => {
    const found: Record<string, string[]> = {};
    for (const { slug } of listGuides()) found[`guides/${slug}`] = shortLists(await served(slug));
    for (const fact of listFacts())
      found[`facts/${fact.id}`] = shortLists(renderFact(fact.id) ?? '');
    expect(report(found)).toEqual([]);
  });

  it('no source text of core lists the cases shorter, except where the owner already ruled', () => {
    const root = join(import.meta.dirname, '..');
    // Not served as an ask list: a comment on the data, a regex, the stored revisions of an agreement
    // (appended, never edited), and what an agent is told after a ruling.
    const exempt = new Set([
      'db/schema-questions.ts',
      'questions/owed.ts',
      'questions/cards.ts',
      'agreements/forge-defaults.ts',
      'support/reply-audit/hard-shape.ts',
      'development/needs-you-rule-recommended.ts',
    ]);
    const found: Record<string, string[]> = {};
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        const path = join(dir, entry);
        if (statSync(path).isDirectory()) walk(path);
        else if (path.endsWith('.ts') && !path.endsWith('.test.ts')) {
          const rel = path.slice(root.length + 1);
          if (exempt.has(rel)) continue;
          const text = readFileSync(path, 'utf8');
          const bad = [...text.matchAll(/real money/gi)]
            .filter((m) => {
              const near = text.slice(Math.max(0, m.index - 300), m.index + 300);
              return (
                !near.includes('OWNER_ASK_LIST') && !AFTER_RULED.test(near.replace(/\s+/g, ' '))
              );
            })
            .map((m) => flat(text.slice(Math.max(0, m.index - 80), m.index + 60)));
          if (bad.length) found[rel] = bad;
        }
      }
    };
    walk(root);
    expect(report(found)).toEqual([]);
  });

  it('the master skill asks a person for the same cases', () => {
    const skill = flat(
      readFileSync(
        join(
          import.meta.dirname,
          '../../../runner/crates/runner-workspace/assets/forge-master-skill.md',
        ),
        'utf8',
      ),
    );
    for (const case_ of [
      'cannot be undone',
      'real money',
      'credentials',
      'a new expectation no requirement holds yet (never a screen or wording choice)',
      'their own account or device',
      'a write in production',
    ])
      expect(skill, `forge-master-skill.md lacks "${case_}" in what a person is asked`).toContain(
        case_,
      );
  });
});
