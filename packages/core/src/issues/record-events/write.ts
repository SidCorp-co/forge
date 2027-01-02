// The one door every caller-authored record event passes: REST and MCP both write through it, so a
// record is screened the same way whoever sends it (ISS-56).

import {
  AFTER_RELEASE_FIELD,
  ANSWERS_FIELD,
  ASK_RECORD_FIELDS,
  afterReleaseNumbers,
  RECORD_BY_FIELD,
  type RecordEventRefusalCode,
} from '@forge/contracts/record-events';
import { scrubSecretsDeep } from '@forge/observability';
import { and, eq } from 'drizzle-orm';
import { db, type Tx } from '../../db/client.js';
import { agentQuestions } from '../../db/schema-questions.js';
import { refuser } from '../../lib/refusal.js';
import { messageRefused } from '../../messaging/contract.js';
import { recordRefusals } from '../../messaging/record-screen.js';
import { listCriteria } from '../criteria/store.js';
import {
  assertRecordEventDraft,
  type RecordEvent,
  recordOfFields,
  type WriteRecordEventInput,
  writeRecordEvent,
} from './store.js';

interface ScreenedRecordEventInput extends Omit<WriteRecordEventInput, 'commentId' | 'at'> {
  readonly projectId: string;
}

const refuse = refuser<RecordEventRefusalCode>('EVENT_REFUSED');

/**
 * A `judged-after-release` field (ISS-1837) names live criteria of this issue and says why beside it:
 * the release reads the criterion as the approver's to weigh, so a number nothing stands behind, or
 * a mark with no reason, is refused by name where the release would otherwise read it silently.
 */
async function assertAfterRelease(input: ScreenedRecordEventInput, executor: Tx): Promise<void> {
  if (input.kind !== 'decision') return;
  const at = input.fields.findIndex((f) => f.key === AFTER_RELEASE_FIELD);
  if (at < 0) return;
  const pointer = `/fields/${at}/value`;
  const numbers = afterReleaseNumbers(input.fields[at]?.value ?? '');
  if (!numbers) {
    throw refuse(
      'EVENT_AFTER_RELEASE_INVALID',
      `\`${AFTER_RELEASE_FIELD}\` is the criterion numbers judged after the release, positive whole numbers separated by commas (\`2\` or \`2, 3\`), and \`${String(input.fields[at]?.value)}\` is not that. Nothing was written.`,
      pointer,
    );
  }
  if (!input.fields.some((f) => f.key === 'why' && f.value.trim() !== '')) {
    throw refuse(
      'EVENT_AFTER_RELEASE_INVALID',
      `a \`${AFTER_RELEASE_FIELD}\` mark carries a \`why\` beside it: what only production can show of criterion ${numbers.join(', ')}. Nothing was written.`,
      '/fields',
    );
  }
  const live = new Set((await listCriteria(executor, input.issueId)).map((c) => c.n));
  const missing = numbers.filter((n) => !live.has(n));
  if (missing.length > 0) {
    throw refuse(
      'EVENT_AFTER_RELEASE_INVALID',
      `criterion ${missing.join(', ')} is not a live criterion of this issue (it holds ${[...live].sort((a, b) => a - b).join(', ') || 'none'}), so no release could read it judged after the release. Nothing was written.`,
      pointer,
    );
  }
}

function assertAskParts(input: ScreenedRecordEventInput): void {
  if (input.kind !== 'decision') return;
  const given = (key: string) => input.fields.some((f) => f.key === key && f.value.trim() !== '');
  const named = ASK_RECORD_FIELDS.filter((k) => input.fields.some((f) => f.key === k));
  if (named.length === 0) return;
  const missing = ASK_RECORD_FIELDS.filter((k) => !given(k));
  if (missing.length === 0) return;
  throw refuse(
    'EVENT_ASK_INCOMPLETE',
    `an ask made outside the room is recorded with all three of ${ASK_RECORD_FIELDS.map((k) => `\`${k}\``).join(', ')} (who asked, where, when), and ${missing.map((k) => `\`${k}\``).join(', ')} ${missing.length === 1 ? 'is' : 'are'} missing or blank. Nothing was written.`,
    '/fields',
  );
}

async function assertAnswers(input: ScreenedRecordEventInput, executor: Tx): Promise<void> {
  if (input.kind !== 'decision') return;
  const at = input.fields.findIndex((f) => f.key === ANSWERS_FIELD);
  if (at < 0) return;
  const named = input.fields[at]?.value.trim().toLowerCase() ?? '';
  const open = await executor
    .select({ id: agentQuestions.id })
    .from(agentQuestions)
    .where(and(eq(agentQuestions.issueId, input.issueId), eq(agentQuestions.status, 'open')));
  if (named.length >= 8 && open.some((q) => q.id.startsWith(named))) return;
  throw refuse(
    'EVENT_ANSWERS_UNKNOWN',
    `\`${ANSWERS_FIELD}\` names the open question of this issue the decision answers, by its id or first eight characters, and \`${named}\` is none of them (open here: ${open.map((q) => q.id.slice(0, 8)).join(', ') || 'none'}). A decision that only waits on a question leaves \`${ANSWERS_FIELD}\` out. Nothing was written.`,
    `/fields/${at}/value`,
  );
}

const NAMES_THE_MASTER = /^(?:the\s+)?(?:project(?:'s)?\s+|resident\s+)?master$/i;

function assertRecordBy(input: ScreenedRecordEventInput): void {
  if (input.kind !== 'decision') return;
  const at = input.fields.findIndex((f) => f.key === RECORD_BY_FIELD);
  if (at < 0) return;
  if (NAMES_THE_MASTER.test(input.fields[at]?.value.trim() ?? '')) {
    throw refuse(
      'EVENT_RECORD_BY_INVALID',
      `\`${RECORD_BY_FIELD}\` names the person or role who writes the release record instead of the project's master, so naming the master holds nothing. Name who writes it, or withdraw the decision that gave it away. Nothing was written.`,
      `/fields/${at}/value`,
    );
  }
  if (!input.fields.some((f) => f.key === 'why' && f.value.trim() !== '')) {
    throw refuse(
      'EVENT_RECORD_BY_INVALID',
      `a \`${RECORD_BY_FIELD}\` decision carries a \`why\` beside it, the rule that gives them the record: a decision with no \`why\` holds nothing. Nothing was written.`,
      '/fields',
    );
  }
}

/** Check the draft, screen it as the comment door screens a record, store it scrubbed if nothing refused. */
export async function writeScreenedRecordEvent(
  input: ScreenedRecordEventInput,
  executor: Tx = db,
): Promise<RecordEvent> {
  assertRecordEventDraft(input);
  await assertAfterRelease(input, executor);
  assertAskParts(input);
  assertRecordBy(input);
  await assertAnswers(input, executor);
  const record = recordOfFields(input.kind, input.contract, input.fields);
  // a verdict is kernel-only here (`assertRecordEventDraft`), so no record names a criterion
  const refusals = await recordRefusals(input.projectId, record, [], executor);
  if (refusals.length > 0) throw messageRefused('record-event-write', refusals, '/fields');
  const { projectId: _project, ...write } = input;
  return writeRecordEvent({ ...write, fields: scrubSecretsDeep(write.fields) }, executor);
}
