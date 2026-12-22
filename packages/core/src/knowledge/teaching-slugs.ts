export const GUIDE_TEACHING_PREFIX = 'guide-';

export const guideTeachingSlug = (guideSlug: string): string =>
  `${GUIDE_TEACHING_PREFIX}${guideSlug}`;

export const TAUGHT_GUIDES = [
  'channel-tree',
  'cleanup-audit',
  'conformance-and-verify',
  'link-chat-account',
  'monitoring',
  'room-agent',
  'room-reply',
] as const;

/**
 * A text passes the session budget (`TEACHING_TEXT_MAX_BYTES`) only below it, so a guide longer than
 * that is read as entries in order: the guide's own, then each continuation here, served as one body.
 */
export const TAUGHT_GUIDE_PARTS: Readonly<Record<string, readonly string[]>> = {
  'room-agent': [
    'room-agent-answering',
    'room-agent-secrets-and-channel',
    'room-agent-consent-and-handover',
  ],
};

export const REQUIRED_TEACHING: readonly string[] = [
  ...TAUGHT_GUIDES.map(guideTeachingSlug),
  ...Object.values(TAUGHT_GUIDE_PARTS).flatMap((parts) => parts.map(guideTeachingSlug)),
];
