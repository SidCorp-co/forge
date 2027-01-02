// @direct-test-of packages/core/src/guides/
// @direct-test-of packages/core/drizzle/migrations/0902_the_release_flow_guide_shows_the_version_a_batch_cuts.sql
// @direct-test-of packages/core/drizzle/migrations/0957_the_release_flow_guide_teaches_when_a_landed_release_is_promoted.sql
// @direct-test-of packages/core/drizzle/migrations/0904_a_sensitive_value_takes_no_approval_step.sql
// @direct-test-of packages/core/drizzle/migrations/0989_the_master_access_guide_teaches_the_secret_flag_and_named_secrets.sql
// @direct-test-of packages/core/src/project-config/cards.ts
// What a reader holding only REST learns from the guides core serves with no credential: how to
// judge an issue (ISS-612), and the whole shape of a design write and its trace (ISS-579). Each
// guide is read as the public route serves it, so a guide left out of the registry goes red here.

import { WORKFLOW_LIMITS, WORKFLOW_V2_SCHEMA_ID } from '@forge/contracts/workflows';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { servedWhole } from '../../tests/helpers/room-agent-guide.fixture.js';
import { seededTeaching } from '../knowledge/teaching-seed.fixture.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { supportBrief } from '../support/prompt.js';
import { guideRoutes } from './routes.js';

// a served guide renders the cards of the doors it acts through (ISS-1251)
provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });

async function served(slug: string): Promise<string> {
  return (await servedWhole((path) => guideRoutes.request(path), slug)).replace(/\s+/g, ' ');
}

const between = (text: string, from: string, to: string) => {
  const start = text.indexOf(from);
  expect(start, `no section ${from}`).toBeGreaterThanOrEqual(0);
  const end = text.indexOf(to, start + from.length);
  return text.slice(start, end < 0 ? undefined : end);
};

describe('the judging guide a REST-only judge reads (ISS-612)', () => {
  it('is listed in the public index under its slug', async () => {
    const res = await guideRoutes.request('/guides');
    const { guides } = (await res.json()) as { guides: { slug: string; title: string }[] };
    expect(guides.find((g) => g.slug === 'qa')?.title).toMatch(/judg/i);
  });

  it('names the REST reads for what is owed, where to start, and the verdict history', async () => {
    const qa = await served('qa');
    for (const read of [
      '`GET /api/projects/:id/policy`',
      '`GET /api/projects/:id/issues?status=awaiting_release`',
      '`GET /api/issues/:id/criteria`',
      '`GET /api/issues/:id/design`',
      '`GET /api/issues/:id/review`',
      '`GET /api/issues/:id/judged-build`',
      '`GET /api/projects/:id/config`',
      '`latest`',
      '`GET /api/issues/:id/events?kind=verdict`',
      '`retired`',
      '`POST /api/issues/:id/verdicts`',
    ]) {
      expect(qa, `the qa guide no longer names ${read}`).toContain(read);
    }
  });

  it('judges a screen at narrow and desktop widths, panels open and folded, whatever width its criterion names (ISS-1152)', async () => {
    const qa = await served('qa');
    const exercising = between(qa, '### Exercising a criterion', '###');
    expect(exercising).toContain('not only the one its criterion names');
    expect(exercising).toContain('1280x800 and 1440x900');
    expect(exercising).toContain('both open and folded');
    expect(exercising).toContain('fails the verdict with a capture at that width');
  });

  // ISS-1212 (FB-614, epod L-16): a design a person gave is judged element by element, and filed so.
  it('judges a criterion drawn from a design element by element, and an issue names each element', async () => {
    const qa = await served('qa');
    expect(between(qa, '### Exercising a criterion', '###')).toContain(
      'A criterion drawn from a design a person gave is judged element by element',
    );
    expect(await served('writing-an-issue')).toContain(
      'An issue drawn from a design a person gave names each element they asked for as its own criterion',
    );
  });

  it('judges a design issue on its newest approved revision, never on content only proposed', async () => {
    const qa = await served('qa');
    const design = between(qa, '### A design issue', '###');
    expect(design).toContain("`identity: { kind: 'design', workflow, revision }`");
    expect(design).toContain('the newest approved revision');
    expect(design).toContain('`approvedRevision`');
    expect(design).toContain('does not satisfy the criterion');
    expect(design).toContain('VERDICT_DESIGN_UNAPPROVED');
    expect(design).toContain('`GET /api/projects/:id/workflows/:workflow/design`');
  });
});

describe('the design-write shape the workflow-design guide gives (ISS-579)', () => {
  it('traces a criterion onto steps with the route, the workflow it names and the nodes it takes', async () => {
    for (const slug of ['workflow-design', 'requirement-lifecycle']) {
      const text = await served(slug);
      expect(text).toContain('PUT /api/projects/:id/requirements/:req/criteria/:code/steps');
      expect(text, slug).toContain("the design's flow name or its uuid");
      expect(text, slug).toContain('the step ids of its newest revision');
      expect(text, slug).toContain('REQUIREMENT_DESIGN_UNLINKED');
      expect(text, slug).toContain('WORKFLOW_NODE_UNKNOWN');
    }
  });

  it('gives the whole create body and the fields its document carries', async () => {
    const design = await served('workflow-design');
    expect(design).toContain(
      '`POST /api/projects/:id/workflows` `{ baseRevision: null, document }`',
    );
    for (const field of [
      `\`$schema: "${WORKFLOW_V2_SCHEMA_ID}"\``,
      '`version: 2`',
      '`project`',
      '`flow`',
      '`kind`',
      '`title`',
      '`summary`',
      '`steps`',
      '`template`',
      '`writtenBy`',
    ]) {
      expect(design, `the create body no longer names ${field}`).toContain(field);
    }
  });

  // ISS-1185: a create over MCP sent no writtenBy and was refused; the server fills it now
  it('says what writtenBy holds and that the server fills it, and the stamps, when left out', async () => {
    const design = await served('workflow-design');
    expect(design).toContain('`writtenBy: { runId?, sessionId?, sha? }`');
    expect(design).toContain('left out, the server fills `{}`');
    expect(design).toContain('a create sent with them drops them');
  });

  it('lists every size cap a design is refused over, at the value core enforces', async () => {
    const caps = between(await served('workflow-design'), '### What a design may hold', '###');
    for (const [key, max] of Object.entries(WORKFLOW_LIMITS)) {
      expect(caps, `the caps no longer list ${key} at ${max}`).toContain(`(\`${key}\`) | ${max} |`);
    }
  });

  it('gives the whole park body that waits on a design decision, need text optional', async () => {
    const design = await served('workflow-design');
    // the park is taught once, on the transition card served beneath the guide (ISS-1251)
    expect(design).toContain(
      '`{"toStatus":"needs_info","waitingKind":"needs_decision","reason":"<why>","awaitsDesign":{"workflowId":"<id>","revision":2}}`',
    );
    expect(design).toContain('`needs` may be left out');
    expect(design).toContain('# `POST /api/issues/:id/transition`');
  });
});

describe('where a dispatcher puts the standing rules (ISS-816)', () => {
  it('sends them beside a plugin-gated brief, never below a prompt sent unchanged', async () => {
    const step = between(
      await served('dispatch'),
      '2. `forge-runner run brief <run id>`',
      '3. A `wave`',
    );
    expect(step).toContain(
      "With no other brief gate in the pane, the project's standing rules are added below it.",
    );
    expect(step).toContain('never go in or below that prompt');
    expect(step).toContain(
      'one comment on each issue the run takes (`POST /api/issues/:id/comments`)',
    );
    expect(step).toContain('the one-line `next` of the lease you hand over');
    const brief = between(await served('dispatch'), '- **The brief**', '### 6.');
    expect(brief).not.toContain("and the project's standing rules a run cannot read");
  });
});

describe('the index an agent reads first (llms.txt)', () => {
  it('links the API contract and the MCP tool list at /api, from either mount', async () => {
    const atApi = new Hono().route('/api', guideRoutes);
    for (const [routes, path] of [
      [guideRoutes, '/llms.txt'],
      [atApi, '/api/llms.txt'],
    ] as const) {
      const text = await (await routes.request(`http://forge.test${path}`)).text();
      expect(text, path).toContain('(http://forge.test/api/openapi.json)');
      expect(text, path).toContain('(http://forge.test/api/mcp-tools.json)');
    }
  });
});

describe('the chat-link guide a channel agent reads (ISS-878)', () => {
  it('is served and names the real act, the real refusals and the person-only rule', async () => {
    const guide = await served('link-chat-account');
    for (const part of [
      '`support.link { thread, member }`',
      '`POST /api/projects/:id/speaker-links`',
      '`SPEAKER_NOT_THE_TARGET`',
      '`SPEAKER_ADDRESS_DIFFERS`',
      '`SPEAKER_EMAIL_ABSENT`',
      '`SPEAKER_ALREADY_LINKED`',
      'An administrator cannot confirm it for them',
      'Known gap',
    ]) {
      expect(guide, `the link guide no longer says ${part}`).toContain(part);
    }
  });

  it('names the admin naming as the way with no address, and never has the owner asked (ISS-976)', async () => {
    const guide = await served('link-chat-account');
    for (const part of [
      '`POST /api/projects/:id/speaker-links/named { source, externalId, userId, reason }`',
      '`DELETE /api/projects/:id/speaker-links/named/:namingId { reason }`',
      'never ask him to link anything',
      'post nothing yet, and speak once when it takes effect',
      '`SPEAKER_NAMED_NOT_A_MEMBER`',
      // ISS-1210: an instance admin's naming holds in every project
      '`POST /api/speaker-links/named { readThrough, source, externalId, userId, reason }`',
      '`DELETE /api/speaker-links/named/:namingId { reason }`',
    ]) {
      expect(guide, `the link guide no longer says ${part}`).toContain(part);
    }
    expect(guide).not.toContain('They set one on the chat account');
    expect(guide).not.toContain('noted and waits');
  });

  it('is named by the support brief by its slug, as one pointer', () => {
    const brief = supportBrief({ projectName: 'P', product: null, tools: [] });
    expect(brief).toContain('GET /api/guides/link-chat-account.md');
    expect(brief).not.toContain('Known gap');
  });
});

describe('a door is taught on its card, and every page that names it renders that card (ISS-1251)', () => {
  it('serves the method guide with the cards of the doors it acts through beneath it', async () => {
    const flow = await served('issue-flow');
    const doors = between(flow, '## The doors this guide acts through', '\u0000');
    for (const door of ['`POST /api/questions`', '`POST /api/issues/:id/transition`']) {
      expect(doors).toContain(door);
    }
    expect(doors).toContain('QUESTION_ABOUT_SHAPE');
  });

  it('lists every door by the situation that calls for it, and serves one door by name', async () => {
    const all = await guideRoutes.request('/guides/doors.md');
    expect(all.status).toBe(200);
    const page = await all.text();
    expect(page).toContain('## For a run');
    expect(page).toMatch(/- when .+ → `POST \/api\/questions`/);
    const one = await guideRoutes.request(
      `/guides/doors.md?door=${encodeURIComponent('POST /api/forge/feedback/doors')}`,
    );
    expect(one.status).toBe(200);
    const card = await one.text();
    expect(card.startsWith('# `feedback.door`')).toBe(true);
    expect(card).toContain('The same act over REST: `POST /api/forge/feedback/doors`');
  });

  // ISS-1429 reopen (REQ-80 BC-12): the map sent a withheld key to a variable proposal, whose
  // approval turned the key's protection off
  it('sends a withheld protected key to the ask for a ruling, never to a variable proposal', async () => {
    const page = await (await guideRoutes.request('/guides/doors.md')).text();
    const withheld = page.split('\n').filter((l) => /comes back withheld/.test(l));
    expect(withheld.length).toBeGreaterThan(0);
    for (const line of withheld) {
      expect(line).toContain('→ `POST /api/issues/:id/transition`');
      expect(line).not.toContain('variables/proposals');
    }
    const one = async (door: string) =>
      (await guideRoutes.request(`/guides/doors.md?door=${encodeURIComponent(door)}`)).text();
    const proposals = await one('POST /api/projects/:id/variables/proposals');
    expect(proposals).not.toMatch(/withheld/i);
    expect(proposals).toContain('no proposal turns protection off');
    const transition = (await one('POST /api/issues/:id/transition')).replace(/\s+/g, ' ');
    expect(transition).toContain('comes back withheld');
    expect(transition).toContain('a ruling on the act, naming the act and the environment');
  });

  it('teaches writing a sensitive value directly, never asking a person to approve one', async () => {
    const card = async (door: string) =>
      (await guideRoutes.request(`/guides/doors.md?door=${encodeURIComponent(door)}`)).text();
    const retired = /approveUrl|masterWritesSecrets|one tap|`place`|act `request`/;
    for (const door of [
      'POST /api/projects/:id/variables',
      'POST /api/projects/:id/variables/proposals',
      'POST /api/projects/:id/variables/proposals/:proposal/decision',
    ]) {
      expect(await card(door), door).not.toMatch(retired);
    }
    expect(await card('POST /api/projects/:id/variables/proposals')).toContain(
      'VARIABLE_PROPOSAL_SENSITIVE',
    );
    const seeded = seededTeaching();
    for (const slug of ['guide-forge-master-access', 'guide-room-agent-secrets-and-channel']) {
      const body = seeded.get(slug)?.body ?? '';
      expect(body, slug).not.toMatch(/approveUrl|approved in one tap|you propose and a holder/);
      expect(body, slug).toContain('no approval step');
    }
    const access = seeded.get('guide-forge-master-access')?.body ?? '';
    expect(access).not.toMatch(/environment, type, protected/);
    expect(access).toContain('secret: true | false');
    expect(access).toContain('A named secret (`secret://<scope>/<name>`');
  });

  it('refuses a door it does not serve by name, saying how a door is named', async () => {
    const res = await guideRoutes.request(
      `/guides/doors.md?door=${encodeURIComponent('POST /api/nowhere')}`,
    );
    expect(res.status).toBe(404);
    expect(await res.text()).toContain('POST /api/nowhere is no door Forge serves');
  });

  it('says a served route with no card is served, and names the contract to read', async () => {
    const res = await guideRoutes.request(
      `/guides/doors.md?door=${encodeURIComponent('GET /api/projects/:id/automation/fires/:fireId')}`,
    );
    expect(res.status).toBe(404);
    const text = await res.text();
    expect(text).toContain('is a route Forge serves, and it carries no card');
    expect(text).not.toContain('is no door Forge serves');
  });
});

// ISS-1376 (FB-788, gwork L-89): a money figure in a criterion or a suite names its source, and a
// backend following a recorded rule of its own makes the scenario disputed, never failed.
describe('a money golden figure and a suite more than one backend runs (ISS-1376)', () => {
  it('is found from the guide index by its money figures and shared scenario suites', async () => {
    const res = await guideRoutes.request('/guides');
    const { guides } = (await res.json()) as { guides: { slug: string; summary: string }[] };
    const summary = guides.find((g) => g.slug === 'requirement-lifecycle')?.summary ?? '';
    expect(summary).toContain('money figure');
    expect(summary).toContain('shared scenario suite');
  });

  it('names each money figure’s source and never fails a backend on spec text alone', async () => {
    const section = between(
      await served('requirement-lifecycle'),
      '### A money figure, and a suite more than one backend runs',
      '###',
    );
    expect(section).toContain('names its source');
    expect(section).toContain(
      "a case from the business's own data that its owner or accountant confirmed, or an owner decision recorded in Forge",
    );
    expect(section).toContain('A figure taken only from spec text never fails a backend.');
  });

  it('marks a scenario disputed where a backend follows a recorded rule of its own, asking the owner', async () => {
    const section = between(
      await served('requirement-lifecycle'),
      '### A money figure, and a suite more than one backend runs',
      '###',
    );
    expect(section).toContain(
      'that backend follows a recorded business rule of its own, the scenario is marked disputed, not failed',
    );
    expect(section).toContain('a feedback item asks the owner to decide');
    expect(section).toContain('neither side’s rule wins by default');
    expect(section).toContain('the losing side changes its rule');
    expect(section).toContain('is listed as an accepted exception, neither failed nor disputed');
  });
});

describe('the lifecycle guide teaches one landing verb (ISS-1992)', () => {
  it('names the merge mark as the landing and awaiting_release as what follows it, never a second way', async () => {
    const guide = await served('pipeline-and-issue-lifecycle');
    expect(guide).toContain('the mark is the one landing verb');
    expect(guide).toContain('Only a release moves an issue to `awaiting_release`');
    expect(guide).toContain('AWAITING_RELEASE_BY_RELEASE_ONLY');
    // planted: the wording the live judge read, which made the run's own move a landing
    expect(guide).not.toContain('a deliberate move by the run');
    expect(guide).not.toContain('moves the issue to `awaiting_release` itself');
  });
});

describe('the release-flow method is served to a reader with no credential (ISS-2279 c5)', () => {
  it('is listed in the public index and served whole, its later page included', async () => {
    const res = await guideRoutes.request('/guides');
    const { guides } = (await res.json()) as { guides: { slug: string }[] };
    expect(guides.map((g) => g.slug)).toContain('release-flow');
    const page = await guideRoutes.request('/guides/release-flow.md');
    expect(page.status).toBe(200);
    const flow = await served('release-flow');
    expect(flow).toContain('Declare yourself before anything else.');
    expect(flow).toContain('Where it hands over');
    expect(flow).toContain('The account');
  });
});

describe('the release-flow guide teaches when a landed release is promoted, and what instead (ISS-2279 c6)', () => {
  it('compares its contents with later shipments, staging and production, and settles one with nothing left', async () => {
    const flow = between(await served('release-flow'), '### Promoting a landed release', '###');
    expect(flow).toContain('With later shipments.');
    expect(flow).toContain("git log --oneline <production branch>..<the landed release's head>");
    expect(flow).toContain('With production.');
    expect(flow).toContain('{"decision":"supersede","by":"<the later shipped version>"');
    expect(flow).toContain('{"decision":"live"');
    expect(flow).toContain('already reads done through it, with no act owed');
  });
});

describe('the release-flow guide teaches the correction of a partly shipped release (ISS-2276 c21)', () => {
  it('says when to correct a site that never went live and how to declare a separately deployed part', async () => {
    const flow = await served('release-flow');
    expect(flow).toContain(
      'A site that never went live after the release read shipped is corrected',
    );
    expect(flow).toContain('/releases/<version>/site-corrections');
    expect(flow).toContain('`environments.<production>.sites`');
  });
});

describe('the release-flow guide shows how a batch starts and the version it cuts (ISS-2352 c3)', () => {
  it('shows the version argument and says a release run never starts a second batch for its roster', async () => {
    const flow = (await served('release-flow')).replace(/\s+/gu, ' ');
    expect(flow).toContain(
      'forge release-batch start <ISS-nn>... [--version V | --bump patch|minor]',
    );
    expect(flow).toContain('every issue a fix');
    expect(flow).toContain("The answer's `versionChoice` says which step it took and why");
    expect(flow).toContain('A release run never starts a second batch for its own roster.');
    expect(flow).toContain('with `FORGE_RUN` set to the run id your brief names');
  });
});

describe('the release-flow guide names the call a direct-mode master starts a release with (ISS-2435 c2)', () => {
  it('names forge release-batch start sending the pane seat, and the raw call where the plugin is too old to', async () => {
    const flow = await served('release-flow');
    expect(flow).toContain(
      'A direct-mode master starts it from its own pane, with that same call.',
    );
    expect(flow).toContain("names the pane's seat in `x-forge-seat` as `forge-runner api` does");
    expect(flow).toContain(
      '`forge-runner api projects/<id>/release-batches -X POST` with the same body',
    );
  });
});
