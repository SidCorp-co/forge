// @direct-test-of packages/core/src/guides/
// @direct-test-of packages/core/src/knowledge/teaching-slugs.ts
// @direct-test-of packages/core/drizzle/migrations/0768_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql
// @direct-test-of packages/core/drizzle/migrations/0927_the_records_guide_names_the_options_and_evidence_a_decision_carries.sql
// @direct-test-of packages/core/drizzle/migrations/0969_the_records_guide_names_who_writes_a_release_record.sql
// ISS-2026 (REQ-140 BC-1): every guide is a teaching text, read a page at a time inside the session
// budget, and what it states of the kernel is what the kernel holds.
import { BOX_LIMITS, BOX_READ_VERBS } from '@forge/contracts/boxes';
import { CLEANUP_REFUSAL_CODES, IMPACT_TYPES } from '@forge/contracts/cleanup';
import { WORK_STEPS } from '@forge/contracts/issue-vocabulary';
import { MOCKUP_KIND_MIMES, MOCKUP_KINDS, MOCKUP_LIMITS } from '@forge/contracts/mockups';
import { PLAIN_DECISION_RULE } from '@forge/contracts/plain-decision';
import { REASON_TEXT_MAX } from '@forge/contracts/reason-text';
import { DECISION_RECORD_FIELDS } from '@forge/contracts/record-events';
import { RELEASE_CLIP_MAX_BYTES, RELEASE_CLIP_MAX_SECONDS } from '@forge/contracts/release-page';
import { RELEASE_TAG_CODES } from '@forge/contracts/releases';
import { BREAKDOWN_SLA_WORKING_DAYS } from '@forge/contracts/requirements';
import { RUN_STUCK_AFTER_MS, SESSION_SILENCE_REAP_MS } from '@forge/contracts/run-standing';
import {
  FORGE_OPS_EXEC_TOOL,
  FORGE_OPS_LOGS_TAIL_MAX,
  FORGE_OPS_READ_TOOLS,
  SCRIPT_FEEDBACK_CAP,
  SCRIPT_FILING_SHAPE,
  SCRIPT_OPS_CALL_CAP,
  SCRIPT_STATE_CAP_BYTES,
} from '@forge/contracts/script-sandbox';
import {
  SUGGESTION_MAX_OPEN_PER_TARGET,
  SUGGESTION_PURGE_PAYLOAD_AFTER_DAYS,
  SUGGESTION_STALE_AFTER_DAYS,
} from '@forge/contracts/suggestions';
import { SUPPORT_MASTER_POST_EDIT_WINDOW_MS } from '@forge/contracts/support';
import { ROLE_RUBRICS } from '@forge/contracts/support-reply-audit';
import { TEACHING_TEXT_MAX_BYTES, type TeachingEntry } from '@forge/contracts/teaching';
import {
  VERDICT_EVIDENCE_ITEM_MAX,
  VERDICT_EVIDENCE_ITEMS_MAX,
} from '@forge/contracts/verdict-identity';
import {
  BUILTIN_WORKFLOW_TEMPLATES,
  TEMPLATE_RULE_MEANING,
} from '@forge/contracts/workflow-templates';
import { afterEach, describe, expect, it } from 'vitest';
import { guideAsRead } from '../../tests/helpers/room-agent-guide.fixture.js';
import { provideTeachingReader } from '../knowledge/teaching.js';
import { seededReader, seededTeaching } from '../knowledge/teaching-seed.fixture.js';
import {
  guideTeachingSlug,
  REQUIRED_TEACHING,
  TAUGHT_GUIDE_PARTS,
  TAUGHT_GUIDES,
} from '../knowledge/teaching-slugs.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { RECORD_DESTINATIONS } from '../messaging/record-screen.js';
import { GUIDES } from './catalog.js';
import { getGuide, guideExists } from './registry.js';
import { guideRoutes } from './routes.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });

const pagesOf = (slug: string) => [slug, ...(TAUGHT_GUIDE_PARTS[slug] ?? [])];
const PAGES = TAUGHT_GUIDES.flatMap(pagesOf);

afterEach(() => provideTeachingReader(seededReader));

describe('every guide is a teaching text', () => {
  it('core holds a slug, an index line and the doors of each, and requires every page’s text', () => {
    expect(GUIDES.map((g) => g.slug).sort()).toEqual([...TAUGHT_GUIDES].sort());
    for (const guide of GUIDES) {
      expect(Object.keys(guide).filter((k) => !['slug', 'index', 'doors'].includes(k))).toEqual([]);
    }
    for (const page of PAGES) {
      expect(REQUIRED_TEACHING, page).toContain(guideTeachingSlug(page));
      expect(seededTeaching().get(guideTeachingSlug(page)), page).toBeDefined();
      expect(guideExists(page), page).toBe(true);
    }
  });

  it('a text written at the platform tier is what is served, with no core change', async () => {
    const seeded = seededTeaching();
    provideTeachingReader(async (t) =>
      t.orgId === null
        ? {
            id: 'planted',
            entries: new Map(
              [...seeded].map(([slug, e]): [string, TeachingEntry] => [
                slug,
                { ...e, body: `PLANTED-${slug}\n\n${e.body}` },
              ]),
            ),
          }
        : undefined,
    );
    for (const page of PAGES) {
      expect((await getGuide(page))?.body, page).toContain(`PLANTED-${guideTeachingSlug(page)}\n`);
    }
  });

  it('a page names no unfilled placeholder and each guide’s summary is held', () => {
    for (const page of PAGES) {
      const entry = seededTeaching().get(guideTeachingSlug(page));
      expect(entry?.body, page).not.toContain('${');
      if (TAUGHT_GUIDES.some((g) => g === page)) expect(entry?.summary, page).toBeTruthy();
    }
  });
});

describe('a session reads a guide inside its budget, one page at a time (REQ-140 BC-1)', () => {
  it.each(PAGES)('%s is served at its own address inside the budget', async (page) => {
    const res = await guideRoutes.request(`/guides/${page}.md`);
    expect(res.status).toBe(200);
    expect(Buffer.byteLength(await res.text(), 'utf8')).toBeLessThanOrEqual(
      TEACHING_TEXT_MAX_BYTES,
    );
  });

  it.each(Object.entries(TAUGHT_GUIDE_PARTS))(
    '%s names each of its pages, and they name it back',
    async (slug, parts) => {
      const read = async (page: string) => (await guideRoutes.request(`/guides/${page}.md`)).text();
      const first = await read(slug);
      for (const part of parts) {
        expect(first).toContain(`: \`GET /api/guides/${part}.md\``);
        expect(await read(part)).toContain(`\`GET /api/guides/${slug}.md\``);
      }
    },
  );

  it.each(GUIDES.filter((g) => g.doors))(
    '$slug lists every door it acts through on some page',
    async ({ slug, doors }) => {
      const texts = await Promise.all(
        pagesOf(slug).map(async (p) => (await guideRoutes.request(`/guides/${p}.md`)).text()),
      );
      for (const door of doors ?? []) {
        const listed = texts.some((t) =>
          (t.split('\n## The doors this guide acts through')[1] ?? '').includes(`\`${door}\``),
        );
        expect(listed, door).toBe(true);
      }
    },
  );
});

const code = (s: string) => `\`${s}\``;
const list = (of: readonly string[]) => of.map(code).join(', ');
const EVIDENCE = `${VERDICT_EVIDENCE_ITEM_MAX} characters`;
/** What a guide states of the kernel, as the kernel holds it: a change to one goes red on the text that still says the old one. */
const FACTS: Record<string, readonly string[]> = {
  boxes: [
    `${BOX_LIMITS.agentIdleSeconds / 60} minutes (no act`,
    `after ${BOX_LIMITS.actWaitSeconds}s`,
    `${BOX_LIMITS.holdIdleSeconds}s expires`,
    `${BOX_LIMITS.sessionMaxBytes / 1024 / 1024} MB`,
    `${RELEASE_CLIP_MAX_SECONDS}s keeps its last`,
    ...Object.values(BOX_READ_VERBS).map(list),
  ],
  'fast-delivery': [
    list(IMPACT_TYPES),
    list(CLEANUP_REFUSAL_CODES.filter((c) => c !== 'CLEANUP_REFUSED')),
  ],
  'issue-flow': [
    list(WORK_STEPS),
    PLAIN_DECISION_RULE,
    EVIDENCE,
    `at most ${VERDICT_EVIDENCE_ITEMS_MAX} items`,
    `at most ${RELEASE_CLIP_MAX_SECONDS} seconds and ${RELEASE_CLIP_MAX_BYTES / (1024 * 1024)} MiB`,
    Object.keys(ROLE_RUBRICS.run).join(', '),
  ],
  dispatch: [
    PLAIN_DECISION_RULE,
    Object.keys(ROLE_RUBRICS.master).join(', '),
    `Within ${SUPPORT_MASTER_POST_EDIT_WINDOW_MS / 60_000} minutes of posting`,
  ],
  mockups: [
    ...MOCKUP_KINDS.map(
      (k) =>
        `${code(k)} (${MOCKUP_KIND_MIMES[k].join(', ')}, at most ${Math.round(MOCKUP_LIMITS.bytes[k] / 1024)} KiB)`,
    ),
    `at most ${MOCKUP_LIMITS.captionChars} characters`,
    `at most ${MOCKUP_LIMITS.commentsPerMockup}`,
  ],
  'records-and-comments': [
    ...['verdict', 'review'].map((k) => code(RECORD_DESTINATIONS.get(k) ?? '')),
    `${list(DECISION_RECORD_FIELDS)} and nothing else`,
  ],
  'release-tags': [list(RELEASE_TAG_CODES)],
  'requirement-lifecycle': [EVIDENCE],
  'runs-and-masters': [
    `more than ${RUN_STUCK_AFTER_MS / 60_000} min`,
    `at ${SESSION_SILENCE_REAP_MS / 60_000} min`,
  ],
  'script-schedules': [
    `At most ${SCRIPT_OPS_CALL_CAP} calls a firing`,
    SCRIPT_FILING_SHAPE,
    `At most ${SCRIPT_FEEDBACK_CAP} a firing`,
    `${SCRIPT_STATE_CAP_BYTES} bytes`,
    `${list(FORGE_OPS_READ_TOOLS)}, or ${code(FORGE_OPS_EXEC_TOOL)}`,
    `over ${FORGE_OPS_LOGS_TAIL_MAX}`,
  ],
  suggestions: [
    `at most ${REASON_TEXT_MAX} characters`,
    `At most ${SUGGESTION_MAX_OPEN_PER_TARGET} proposed suggestions`,
    `at the latest ${BREAKDOWN_SLA_WORKING_DAYS} working days`,
    `within ${SUGGESTION_STALE_AFTER_DAYS} days goes`,
    `${SUGGESTION_PURGE_PAYLOAD_AFTER_DAYS} days`,
  ],
  'workflow-templates': BUILTIN_WORKFLOW_TEMPLATES.flatMap((t) => [
    `### ${t.title} — ${code(`${t.id}@${t.version}`)}`,
    t.purpose,
    ...t.nodeTypes.map(
      (n) =>
        `| ${code(n.id)} | ${n.label} | ${n.required.length ? list(n.required) : '—'} | ${n.band ? code(n.band) : '—'} |`,
    ),
    ...t.edgeKinds.map(
      (k) => `| ${code(k.id)}${k.id === t.defaultEdgeKind ? ' (default)' : ''} | ${k.direction} |`,
    ),
    ...t.rules.map((r) => `- ${code(r)}: ${TEMPLATE_RULE_MEANING[r]}.`),
  ]),
};

describe('a taught text states the kernel’s limits and codes as the kernel holds them', () => {
  it.each(Object.entries(FACTS))('%s', (slug, facts) => {
    const text = (guideAsRead(slug)?.body ?? '').replace(/\s+/g, ' ');
    for (const fact of facts) expect(text, slug).toContain(fact.replace(/\s+/g, ' '));
  });
});
