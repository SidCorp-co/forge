// an agent-facing reference names a public guide, never one project's design, which
// another project's agent cannot read (ISS-90)
const GUIDE_SLUGS = [
  'project-settings-and-test-credentials',
  'issue-dependencies',
  'memory-and-knowledge',
  'deploy-safety',
  'google-sheets',
  'what-is-an-issue',
  'writing-an-issue',
  'pipeline-and-issue-lifecycle',
  'attachments-and-uploads',
  'agent-setup',
  'module-taxonomy-migration',
  'conformance-and-verify',
  'answering-as-the-assistant',
  'records-and-comments',
  'ecosystem-inbox',
  'workflow-design',
  'workflow-templates',
  'requirement-lifecycle',
  'suggestions',
  'feedback-triage',
  'runs-and-masters',
  'issue-flow',
  'dispatch',
  'qa',
  'mockups',
  'release-tags',
  'release-flow',
  'fast-delivery',
  'cleanup-audit',
  'link-chat-account',
  'script-schedules',
  'monitoring',
  'product-role',
  'room-agent',
  'room-reply',
  'channel-tree',
  'room-receiver',
  'forge-master',
  'boxes',
] as const;

export type GuideSlug = (typeof GUIDE_SLUGS)[number];

export const guideRef = (slug: GuideSlug): string => `GET /api/guides/${slug}.md`;

/** The same pointer as a box's pane sends it, through `forge-runner api`. */
export const guideCall = (slug: GuideSlug): string => `forge-runner api guides/${slug}.md`;
