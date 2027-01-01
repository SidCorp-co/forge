/**
 * What the intake assistant is told (REQ-34 BC-4, BC-11..BC-16): who it drafts for, the answer shape,
 * and the record it may draw on, each record under the ref a link or a source names it by. The words are
 * taught texts; this file fills them.
 */

import {
  type ContentLanguageContext,
  type ContentLanguageView,
  contentLanguageBlock,
} from '@forge/contracts/content-language';
import {
  FEEDBACK_KINDS,
  FEEDBACK_ROUTES,
  FEEDBACK_SEVERITIES,
  FEEDBACK_TRIAGE_SHAPE,
} from '@forge/contracts/feedback';
import {
  INTAKE_FIELDS,
  INTAKE_LIMITS,
  type IntakeItemKind,
  VALUE_BLOCKS,
} from '@forge/contracts/intake-drafts';
import { taughtBody } from '../knowledge/index.js';
import type { IntakeItem, IntakeRecord } from './reads.js';

const FIELD_MEANING: Record<IntakeItemKind, Record<string, string>> = {
  requirement: {
    summary: 'one line: what the requirement gives whom',
    goal: 'the problem, the value, and how it is measured',
    persona: 'one person or role it serves, one fill each',
    in_scope: 'one thing it covers, one fill each',
    out_of_scope: 'one thing it leaves out, one fill each',
    criterion: 'one business criterion a person can check, one fill each',
  },
  feedback: {
    kind: `what the item is: ${FEEDBACK_KINDS.join(', ')}`,
    severity: FEEDBACK_SEVERITIES.join(', '),
    requirement: 'the requirement it is about (REQ-n), or none',
    criterion: 'the criterion it says is broken (BC-n of that requirement), or none',
    reproduced:
      'how the record shows it reproduced and what was seen, or what was tried and why it was not',
    route: `where it goes: ${FEEDBACK_ROUTES.join(', ')}`,
  },
};

/**
 * The system prompt, taught from knowledge (ISS-2286 c20): `intake-system-prompt` with its kind's triage line,
 * the project's own text first, each `{placeholder}` filled from the contracts core enforces.
 */
export async function intakeSystemPrompt(
  kind: IntakeItemKind,
  language: ContentLanguageView,
  projectId?: string,
  context: ContentLanguageContext = 'artifact',
): Promise<string> {
  const fields = INTAKE_FIELDS[kind]
    .map((f) => `  - ${f}: ${FIELD_MEANING[kind][f] ?? f}`)
    .join('\n');
  const triage = await taughtBody(
    `intake-triage-${kind}`,
    { triage_shape: FEEDBACK_TRIAGE_SHAPE },
    projectId,
  );
  return taughtBody(
    'intake-system-prompt',
    {
      what: kind === 'requirement' ? 'requirement was created' : 'feedback item was filed',
      fields,
      options_min: String(INTAKE_LIMITS.optionsMin),
      options_max: String(INTAKE_LIMITS.optionsMax),
      blocks: VALUE_BLOCKS.map((b) => `"${b}"`).join(' | '),
      line: String(INTAKE_LIMITS.line),
      triage,
      language: contentLanguageBlock(language, context),
    },
    projectId,
  );
}

export function intakeUserMessage(
  item: IntakeItem,
  record: {
    requirements: IntakeRecord[];
    workflows: IntakeRecord[];
    feedback: IntakeRecord[];
    releases: IntakeRecord[];
  },
  touched: readonly string[] = [],
): string {
  const section = (title: string, rows: IntakeRecord[]) => [
    `${title}:`,
    ...(rows.length ? rows.flatMap((r) => r.lines) : ['  (none)']),
  ];
  return [
    `The ${item.kind} ${item.key}:`,
    ...item.lines.map((l) => `  ${l}`),
    '',
    ...section('Requirements', record.requirements),
    '',
    ...section('Workflow designs', record.workflows),
    '',
    ...section('Feedback', record.feedback),
    '',
    ...section('Releases', record.releases),
    '',
    `Workflows the item's words touch (link each as affected_workflow, or name it in notAffected): ${touched.length ? touched.join(', ') : '(none)'}`,
  ].join('\n');
}
