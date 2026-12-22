export const GUIDE_TEACHING_PREFIX = 'guide-';

export const guideTeachingSlug = (guideSlug: string): string =>
  `${GUIDE_TEACHING_PREFIX}${guideSlug}`;

export const TAUGHT_GUIDES = [
  'channel-tree',
  'cleanup-audit',
  'conformance-and-verify',
  'link-chat-account',
  'monitoring',
  'room-reply',
] as const;

export const REQUIRED_TEACHING: readonly string[] = TAUGHT_GUIDES.map(guideTeachingSlug);
