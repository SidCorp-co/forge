import type { TaughtGuide } from './types.js';

export const CONFORMANCE_GUIDE: TaughtGuide = {
  slug: 'conformance-and-verify',
  audience: 'agent',
  title: 'Conformance gates & `pnpm verify`',
  index: { gives: 'verify exit codes, where a red goes', when: 'you run verify or meet a red' },
  summary:
    'Where verify sits in a blast-radius verification (narrow checks beside the fix, verify on the integrated batch), what each exit code obliges you to do — especially exit 2, which is never a pass — and where a red you did not cause goes.',
  version: 2,
  taught: true,
};
