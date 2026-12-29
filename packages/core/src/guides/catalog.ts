// Every guide Forge serves, by its line in the capability index and the doors its method acts through.
// Its title, summary and text are teaching texts (REQ-140 BC-1): `knowledge/teaching-slugs.ts` names
// them and the pages a long one is read in.

import type { GuideMeta } from './types.js';

export const GUIDES: readonly GuideMeta[] = [
  {
    slug: 'project-settings-and-test-credentials',
    index: {
      gives: 'repo paths, branches, preview URLs, test logins',
      when: 'you need a setting or a login',
    },
  },
  {
    slug: 'issue-dependencies',
    index: { gives: 'blocks edges that gate dispatch', when: 'one issue must wait on another' },
    doors: ['POST /api/issues/:id/dependencies'],
  },
  {
    slug: 'memory-and-knowledge',
    index: {
      gives: 'memory vs knowledge, recall first',
      when: 'you learn something or start work',
    },
  },
  {
    slug: 'google-sheets',
    index: { gives: 'reading a linked Sheet with no key', when: 'a person linked a Google Sheet' },
  },
  {
    slug: 'deploy-safety',
    index: {
      gives: 'deploy tiers, once-only and polling rules',
      when: 'you are about to deploy or poll one',
    },
  },
  {
    slug: 'what-is-an-issue',
    index: {
      gives: 'what is an issue, where a finding goes',
      when: 'you would file, close or park an issue',
    },
  },
  {
    slug: 'writing-an-issue',
    index: { gives: 'how an issue body is written', when: 'you are drafting an issue' },
  },
  {
    slug: 'pipeline-and-issue-lifecycle',
    index: {
      gives: 'the ten statuses and their guards',
      when: 'you move an issue or read its status',
    },
    doors: [
      'POST /api/issues/:id/transition',
      'POST /api/questions',
      'POST /api/issues/:id/dependencies',
      'POST /api/issues/:id/merge',
    ],
  },
  {
    slug: 'attachments-and-uploads',
    index: { gives: 'multipart upload, reading attachments', when: 'you attach or read a file' },
  },
  {
    slug: 'agent-setup',
    index: {
      gives: 'role starts, the Product to Delivery loop',
      when: 'you are new to this repo or role',
    },
  },
  {
    slug: 'module-taxonomy-migration',
    index: {
      gives: 'module labels from an old convention',
      when: 'a project tags modules by comment',
    },
  },
  {
    slug: 'conformance-and-verify',
    index: { gives: 'verify exit codes, where a red goes', when: 'you run verify or meet a red' },
  },
  {
    slug: 'answering-as-the-assistant',
    index: { gives: 'how the chat assistant works a request', when: 'you answer a person in chat' },
  },
  {
    slug: 'records-and-comments',
    index: { gives: 'comment vs structured record', when: 'you write a comment or a record' },
  },
  {
    slug: 'ecosystem-inbox',
    index: {
      gives: 'channel documents, interface and contract writes',
      when: 'a channel document or builder run waits',
    },
    doors: [
      'ecosystem.interface_write',
      'ecosystem.contract_version_publish',
      'ecosystem.contract_version_decide',
    ],
  },
  {
    slug: 'workflow-design',
    index: { gives: 'drawing a workflow-v2 design', when: 'a flow does not exist yet' },
    doors: ['POST /api/issues/:id/transition'],
  },
  {
    slug: 'workflow-templates',
    index: {
      gives: 'diagram templates for a design',
      when: 'you pick a template or a refusal names one',
    },
  },
  {
    slug: 'requirement-lifecycle',
    index: { gives: 'REQ revisions, criteria, baselines', when: 'you write or move a requirement' },
    doors: ['POST /api/projects/:id/requirements/:req/issues'],
  },
  {
    slug: 'mockups',
    index: {
      gives: 'mockups MK-n, comments, approval',
      when: 'a screen is better shown than told',
    },
  },
  {
    slug: 'release-tags',
    index: {
      gives: 'the v<version> tag on a release',
      when: 'a build or release reads its version',
    },
  },
  {
    slug: 'release-flow',
    index: {
      gives: 'one release job, landed to verified live',
      when: 'you run or repair a release job',
    },
  },
  {
    slug: 'script-schedules',
    index: {
      gives: 'scheduled read-only business checks',
      when: 'you need a check no standard tool does',
    },
  },
  {
    slug: 'monitoring',
    index: {
      gives: 'Prometheus connection, targets, rules',
      when: 'you need production monitoring',
    },
  },
  {
    slug: 'boxes',
    index: {
      gives: 'a watchable browser, android or desktop',
      when: 'you build or judge a screen',
    },
    doors: [
      'POST /api/projects/:id/boxes',
      'POST /api/boxes/:id/acts',
      'POST /api/boxes/:id/attach',
      'POST /api/boxes/:id/sign-in',
      'POST /api/boxes/:id/spans',
      'POST /api/boxes/:id/recording',
      'POST /api/boxes/:id/close',
    ],
  },
  {
    slug: 'fast-delivery',
    index: {
      gives: 'land-when-green, debt that never waits',
      when: 'you decide how much to check before landing',
    },
  },
  {
    slug: 'cleanup-audit',
    index: { gives: 'the Audit stage over what landed', when: 'you run the cleanup window' },
  },
  {
    slug: 'suggestions',
    index: {
      gives: 'what you write instead of a decided edit',
      when: 'you may not change a requirement or item',
    },
  },
  {
    slug: 'feedback-triage',
    index: {
      gives: 'FB-n phases, routing, decline, reopen',
      when: 'you file or triage product feedback',
    },
  },
  {
    slug: 'runs-and-masters',
    index: { gives: 'how a run reads, queued to stuck', when: 'you ask where a run stands' },
  },
  {
    slug: 'issue-flow',
    index: { gives: 'one issue or batch, take to close', when: 'you build and land an issue' },
    doors: [
      'POST /api/questions',
      'POST /api/issues/:id/transition',
      'POST /api/issues/:id/merge',
      'POST /api/issues/:id/dependencies',
      'POST /api/issues/:id/merge-check',
      'POST /api/projects/:projectId/integrations/source/change-requests',
      'POST /api/projects/:id/self-audits',
    ],
  },
  {
    slug: 'dispatch',
    index: {
      gives: 'one wave: triage, batch, brief, fold',
      when: 'you dispatch runs in a master pass',
    },
  },
  {
    slug: 'qa',
    index: {
      gives: 'judging an issue someone else built',
      when: 'you judge criteria on a running build',
    },
  },
  {
    slug: 'link-chat-account',
    index: { gives: 'linking a Rocket.Chat account', when: 'a person asks to link chat' },
  },
  {
    slug: 'room-agent',
    index: { gives: 'a room agent acts, by situation', when: 'you answer a person in a room' },
    doors: [
      'support.decide',
      'support.thread',
      'support.search',
      'support.asker',
      'support.member',
      'support.rule',
      'support.reply',
      'support.silent',
      'support.react',
      'support.edit',
      'support.image',
      'support.file_text',
      'support.attach_file',
      'support.sheet',
      'support.data_read',
      'support.holds',
      'support.look',
      'support.render',
      'support.secret_link',
      'support.route',
      'support.run',
      'support.read',
      'support.propose_fix',
      'support.agree',
      'support.record',
      'support.releases',
      'support.release_decision',
      'support.case_say',
      'support.case_read',
      'support.case_wait',
      'support.system',
      'support.keep_moving',
      'support.workflow',
      'support.workflow_edit',
      'support.deployment',
      'support.issues',
      'support.ask_owner',
      'support.technical',
      'support.owner_forge_act',
      'support.audit',
    ],
  },
  {
    slug: 'room-reply',
    index: {
      gives: "a room post's shape: outcome, ask, picture",
      when: 'you post or ask in a room',
    },
  },
  {
    slug: 'room-receiver',
    index: {
      gives: 'placing messages',
      when: 'you are one',
    },
  },
  {
    slug: 'channel-tree',
    index: {
      gives: 'a room’s tree: branch, precedents, archive',
      when: 'you answer a person in a room',
    },
    doors: [
      'POST /api/conversations/:id/tree/place',
      'POST /api/conversations/:id/tree/asks',
      'POST /api/conversations/:id/tree/asks/:askId/sent',
      'POST /api/conversations/:id/tree/asks/:askId/settle',
      'POST /api/conversations/:id/tree/decisions',
      'POST /api/conversations/:id/tree/nodes/:node/archive',
    ],
  },
  {
    slug: 'product-role',
    index: { gives: 'what a product owner reads and acts in', when: 'you work as owner, BA or PM' },
  },
  {
    slug: 'forge-master',
    index: { gives: "a master's own acts beside a wave", when: 'you run as a project master' },
    doors: [
      'POST /api/questions',
      'POST /api/issues/:id/transition',
      'POST /api/issues/:id/merge',
      'POST /api/issues/:id/dependencies',
      'POST /api/projects/:projectId/debts',
      'POST /api/projects/:projectId/debts/:debt/evidence',
      'POST /api/projects/:id/capabilities/check',
      'POST /api/projects/:id/channel/drafts',
      'POST /api/projects/:id/channel/handoffs',
      'feedback.submit',
    ],
  },
];
