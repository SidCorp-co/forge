// @direct-test-of packages/core/drizzle/migrations/0768_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql
// @direct-test-of packages/core/src/forge-door/tool.ts
// @direct-test-of packages/contracts/src/card-families.ts
// @direct-test-of packages/runner/crates/runner-workspace/assets/forge-master-skill.md
// ISS-1572 (owner, 2026-12-04): a room agent filed Forge feedback only when an act or tool failed;
// 24 of 34 replies the owner labelled failing in two rooms became no item, and masters filed 12 in a
// week. An agent is made proactive by what it reads as it acts, so the card of the door it files
// through, the room agent's guide, the master's guide and skill, and the family line of its map
// teach the three cases (a complaint or correction, a Forge gap, an improvement or lesson), the one
// matter's one `signalKey`, and the silence toward the room. Core refuses nothing new: the filing
// and its occurrence-on-repeat are the existing `feedback.submit`.
import { readFileSync } from 'node:fs';
import { CARD_FAMILIES } from '@forge/contracts/card-families';
import { describe, expect, it } from 'vitest';
import { guideAsRead, guideWithCards } from '../../tests/helpers/room-agent-guide.fixture.js';
import { doorCatalog, provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { ROOM_ACT_CARDS } from '../support/room-cards.js';
import { doorNamed, doorsPage } from './served.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });

const flat = (text: string) => text.split(/\s+/).join(' ');
const served = (slug: 'room-agent' | 'forge-master') => {
  const guide = guideAsRead(slug);
  if (!guide) throw new Error(`no guide ${slug}`);
  return flat(guideWithCards(guide));
};
const SKILL = flat(
  readFileSync(
    new URL(
      '../../../runner/crates/runner-workspace/assets/forge-master-skill.md',
      import.meta.url,
    ),
    'utf8',
  ),
);
const submit = JSON.stringify(doorNamed(doorCatalog(), 'feedback.submit')?.card ?? null);

describe('an agent files Forge feedback for a complaint, a gap and a lesson, not only a failed tool (ISS-1572)', () => {
  it('the submit card names the three cases, the one signalKey per matter and the silence toward the room', () => {
    for (const said of [
      'complains about your work or corrects it',
      'your own case shows a Forge gap',
      'something worth fixing, improving or keeping for every project',
      'signalKey',
      'adds an occurrence',
      'who wrote it and when',
      'never a quote',
      'never tell the room you filed it and never ask a person to file',
    ]) {
      expect(submit, said).toContain(said);
    }
  });

  it('the room agent guide carries the card and says the same in its own words', () => {
    const guide = served('room-agent');
    expect(guide).toContain('### Feedback to Forge');
    for (const said of [
      'without being asked',
      'One matter, one case',
      'never tell the room you raised anything and never ask a person to file',
    ]) {
      expect(guide, said).toContain(said);
    }
  });

  it('the master guide and skill say the same for a master, through the feedback route', () => {
    const guide = served('forge-master');
    expect(guide).toContain('## Feedback to Forge');
    expect(guide).toContain('### `feedback.submit`');
    expect(SKILL).toContain('complains');
    expect(SKILL).toContain('forge/feedback');
  });

  it('the family line of the map says a complaint or a lesson reaches it too', () => {
    const line = CARD_FAMILIES['forge-feedback'];
    expect(line).toContain('complain');
    expect(line).toContain('improve');
  });
});

// ISS-1587 (FB-930): the room agent's credential holds `projects:write` and no `forge-feedback:write`,
// so `feedback.submit` was refused to its reader. What it reads names the door it holds: a case waiting
// on the project's master (support.case_say), which the master files with feedback.submit.
describe('what a room agent reads names a Forge-gap door its credential holds (ISS-1587)', () => {
  const sourceOf = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');
  const section = (text: string) =>
    text.slice(text.indexOf('### Feedback to Forge')).split('### One voice')[0] ?? '';

  it('the room agent guide section hands a Forge gap on in a case to the master, never feedback.submit', () => {
    const body = section(served('room-agent'));
    expect(body).toContain('support.case_say');
    expect(body).toContain('waitOn: { role: master }');
    expect(body).not.toContain('feedback.submit');
  });

  it('the room brief, the operations brief and the route card name the case, not feedback.submit', () => {
    for (const text of [
      sourceOf('../support/prompt.ts'),
      sourceOf('../support/ops-prompt.ts'),
      JSON.stringify(ROOM_ACT_CARDS.route),
    ]) {
      expect(text).not.toContain('feedback.submit');
      expect(text).toContain('support.case_say');
    }
  });

  it('the doors page "For a bot" lists no Forge-feedback door, and names the case for a Forge gap', () => {
    const page = doorsPage(doorCatalog());
    const bot = page.split('## For a bot')[1]?.split('## For a person')[0] ?? '';
    expect(bot).not.toMatch(/→ `feedback\.(submit|door)`/);
    expect(bot).toMatch(/Forge itself failed you.*`support\.route`/);
    expect(page.split('## For a master')[1]).toContain('`feedback.submit`');
  });

  it('the master guide says a room agent hands it a Forge gap in a case, and it files it', () => {
    expect(served('forge-master')).toContain('A room agent hands you a Forge gap in a case');
  });
});
