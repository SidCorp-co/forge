// The Audit stage of Product → Delivery → Release → Audit, as the cleanup run works it (REQ-79
// BC-20, BC-23): a job of its own, apart from delivery. Building a change is the delivery runs' job
// and their guides'; reading what they landed and how it ran, cleaning it, and returning what it
// finds to Product is this one's. The cleanup brief (`cleanup/rules.ts:cleanupBrief`) names the
// range and the debt, and points here instead of carrying the method itself.
//
// Altitude (NT1): what to look for, in what order, and what refuses the report.

import type { TaughtGuide } from './types.js';

export const CLEANUP_AUDIT_GUIDE: TaughtGuide = {
  slug: 'cleanup-audit',
  audience: 'agent',
  title: 'Audit: the cleanup run reads what landed and how it ran',
  index: { gives: 'the Audit stage over what landed', when: 'you run the cleanup window' },
  summary:
    "The Audit stage, worked by the cleanup run in the project's cleanup window: review the range that landed since the last cleanup report for defects, duplicates, code not reused, patterns that no longer fit, workarounds and leftovers, and read how it ran in real use; merge, reuse and simplify; clear the recorded debt and CI red; record what stays as debt, return what changes the product to Product as Feedback, keep each lesson for retrieval; and report once.",
  version: 3,
  taught: true,
};
