// @direct-test-of packages/core/src/guides/room-agent-guide.ts
// @direct-test-of packages/core/src/support/reply-card.ts
// @direct-test-of packages/core/src/support/work-cards.ts
// @direct-test-of packages/core/src/support/prompt.ts
// ISS-1508 (L-229): "When revising a rule across served guidance and capability cards, replace superseded
// wording in each applicable surface, preserve its distinct requirements, and test the complete served
// rule." was corrected by hand again and again (ISS-1502: the old sentence stood beside the new one, and
// a trim dropped "served version", "(dated)" and "not done"). A revised rule is registered below with the
// wording it SUPERSEDES and the distinct requirements it must KEEP; the check reads every applicable
// served surface (the guide as served, each card, the opening) and fails naming the rule, the surface and
// the wording left behind or the requirement lost. Revising a rule again means adding its entry here.

import { describe, expect, it } from 'vitest';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { agentOpening } from '../support/prompt.js';
import { REPLY_CARD } from '../support/reply-card.js';
import { ROOM_ACT_CARDS } from '../support/room-cards.js';
import { WORK_ACT_CARDS } from '../support/work-cards.js';
import { guideAsRead } from '../../tests/helpers/room-agent-guide.fixture.js';
import { servedGuideBody } from './served.js';

const flat = (text: string) => text.split(/\s+/).join(' ');

type Surface = { name: string; text: string };
type RevisedRule = {
  id: string;
  // wording the revision replaced: it must be on no surface, wherever it sat
  superseded: string[];
  // each applicable surface and the distinct requirements it must still state in full
  keeps: { surface: string; requirements: string[] }[];
};

/** Every way the served rule is wrong on these surfaces, each naming the rule and the surface. */
function revisedRuleViolations(rule: RevisedRule, surfaces: Surface[]): string[] {
  const out: string[] = [];
  for (const s of surfaces) {
    const text = flat(s.text);
    for (const old of rule.superseded) {
      if (text.includes(old)) {
        out.push(`${rule.id}: superseded wording left on ${s.name}: "${old}"`);
      }
    }
  }
  for (const k of rule.keeps) {
    const surface = surfaces.find((s) => s.name === k.surface);
    if (!surface) {
      out.push(`${rule.id}: applicable surface ${k.surface} is not served`);
      continue;
    }
    const text = flat(surface.text);
    for (const req of k.requirements) {
      if (!text.includes(req)) {
        out.push(`${rule.id}: requirement lost from ${k.surface}: "${req}"`);
      }
    }
  }
  return out;
}

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });
const guide = guideAsRead('room-agent');

const servedRoomSurfaces = (): Surface[] => [
  { name: 'guide room-agent', text: guide ? servedGuideBody(guide) : '' },
  { name: 'card support.reply', text: REPLY_CARD.practice.join(' ') },
  {
    name: 'card support.releases',
    text: WORK_ACT_CARDS.releases.situations.map((s) => s.do).join(' '),
  },
  { name: 'card support.audit', text: ROOM_ACT_CARDS.audit.practice.join(' ') },
  {
    name: 'opening',
    text: agentOpening({
      projectName: 'P',
      product: null,
      channels: ['g1'],
      ownerMode: false,
    }).join(' '),
  },
];

// ISS-1502 (L-189): an act asked for is told as asked, never as running
const ASKED_NOT_RUNNING: RevisedRule = {
  id: 'ISS-1502 asked-act-is-not-running',
  superseded: [
    'say plainly you have not confirmed now',
    'or said plainly not confirmed now',
    'What none of these reached, say plainly is not confirmed now.',
    'running, deployed or on production is said only from',
  ],
  keeps: [
    {
      surface: 'guide room-agent',
      requirements: [
        'an act only asked for (a deploy requested or agreed, a sync sent to stg)',
        'never as "is deploying", "is running" or "is live"',
      ],
    },
    {
      surface: 'card support.reply',
      requirements: [
        'served version',
        'else not confirmed now',
        'an act only asked for (a deploy requested) is said as asked',
        'never “is deploying” or “is live”',
        'Each step names who, never “em”',
      ],
    },
    {
      surface: 'card support.releases',
      requirements: [
        'an act only asked for is said as asked, never running',
        'name each not done or not confirmed',
      ],
    },
    { surface: 'card support.audit', requirements: ['an act only asked for told as running'] },
    {
      surface: 'opening',
      requirements: ['or an act only asked for', 'never “is deploying” or “is live”'],
    },
  ],
};

describe('a revised rule is served whole on every applicable surface (ISS-1508, L-229)', () => {
  it('ISS-1502: the served guide, cards and opening carry the revised rule and none of the old wording', () => {
    expect(revisedRuleViolations(ASKED_NOT_RUNNING, servedRoomSurfaces())).toEqual([]);
  });

  // plant the failing input: each shape L-229 was corrected for must go red naming the rule
  it('goes red naming the rule and surface when the old sentence is left beside the new one', () => {
    const planted = servedRoomSurfaces().map((s) =>
      s.name === 'guide room-agent'
        ? {
            ...s,
            text: `${s.text} If you have not read it, say plainly you have not confirmed now.`,
          }
        : s,
    );
    expect(revisedRuleViolations(ASKED_NOT_RUNNING, planted)).toEqual([
      'ISS-1502 asked-act-is-not-running: superseded wording left on guide room-agent: "say plainly you have not confirmed now"',
    ]);
  });

  it('goes red naming the requirement when a rewrite trims a distinct one away', () => {
    const planted = servedRoomSurfaces().map((s) =>
      s.name === 'card support.reply' ? { ...s, text: s.text.replace('served version, ', '') } : s,
    );
    expect(revisedRuleViolations(ASKED_NOT_RUNNING, planted)).toEqual([
      'ISS-1502 asked-act-is-not-running: requirement lost from card support.reply: "served version"',
    ]);
  });

  it('goes red when an applicable surface is no longer served at all', () => {
    const planted = servedRoomSurfaces().filter((s) => s.name !== 'opening');
    expect(revisedRuleViolations(ASKED_NOT_RUNNING, planted)).toEqual([
      'ISS-1502 asked-act-is-not-running: applicable surface opening is not served',
    ]);
  });
});
