export const GUIDE_TEACHING_PREFIX = 'guide-';

export const guideTeachingSlug = (guideSlug: string): string =>
  `${GUIDE_TEACHING_PREFIX}${guideSlug}`;

export const TAUGHT_GUIDES = [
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
  'room-receiver',
  'room-reply',
  'channel-tree',
  'forge-master',
  'boxes',
] as const;

/** The pages of a guide past the session budget, each read when the work reaches its situation. */
export const TAUGHT_GUIDE_PARTS: Readonly<Record<string, readonly string[]>> = {
  'pipeline-and-issue-lifecycle': [
    'pipeline-and-issue-lifecycle-statuses',
    'pipeline-and-issue-lifecycle-needs-info',
    'pipeline-and-issue-lifecycle-by-hand',
  ],
  'ecosystem-inbox': ['ecosystem-inbox-builder-run', 'ecosystem-inbox-publishing'],
  'workflow-design': ['workflow-design-bases', 'workflow-design-approval'],
  'workflow-templates': [
    'workflow-templates-processes',
    'workflow-templates-screens',
    'workflow-templates-states',
    'workflow-templates-systems',
  ],
  'requirement-lifecycle': [
    'requirement-lifecycle-issues',
    'requirement-lifecycle-delivery',
    'requirement-lifecycle-checks',
  ],
  'feedback-triage': [
    'feedback-triage-intake',
    'feedback-triage-routing',
    'feedback-triage-after-ship',
  ],
  'issue-flow': ['issue-flow-plan', 'issue-flow-build', 'issue-flow-prove', 'issue-flow-land'],
  dispatch: ['dispatch-rooms', 'dispatch-direct'],
  qa: ['qa-held-to'],
  'release-flow': ['release-flow-repair'],
  'room-agent': [
    'room-agent-answering',
    'room-agent-before-you-state',
    'room-agent-secrets-and-channel',
    'room-agent-record',
    'room-agent-consent-and-handover',
  ],
  'forge-master': [
    'forge-master-rooms',
    'forge-master-access',
    'forge-master-releases',
    'forge-master-intake',
  ],
};

const PART_OF = new Map(
  Object.entries(TAUGHT_GUIDE_PARTS).flatMap(([guide, parts]) => parts.map((p) => [p, guide])),
);

export const guideOfPart = (slug: string): string | undefined => PART_OF.get(slug);

export const REQUIRED_TEACHING: readonly string[] = [
  ...TAUGHT_GUIDES.map(guideTeachingSlug),
  ...Object.values(TAUGHT_GUIDE_PARTS).flatMap((parts) => parts.map(guideTeachingSlug)),
];
