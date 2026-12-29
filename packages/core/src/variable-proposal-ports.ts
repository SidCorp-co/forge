// What a variable proposal reads and hands outside project-config: the ask it stands on, and the place
// act of an approved value (ISS-2321 c17), filed on the using project's intake for its master.

import type { VariableAskKind } from '@forge/contracts/variables';
import { askingCaseOf } from './cases/index.js';
import { askingMessageOf } from './conversations/index.js';
import { feedbackKeysOf, fileFeedback } from './feedback/index.js';

async function handPlaceAct(input: {
  projectId: string;
  actor: { userId: string; agency: 'human' | 'agent' };
  title: string;
  where: string;
  body: string;
  signalKey: string;
}): Promise<{ ok: true; key: string } | { ok: false; detail: string }> {
  const { projectId, actor, title, where, body, signalKey } = input;
  const filed = await fileFeedback({
    projectId,
    actor,
    request: { kind: 'change_request', title, body, screen: where, signalKey, writtenLang: 'en' },
  });
  if (!filed.ok) return { ok: false, detail: filed.refusals.map((r) => r.detail).join(' ') };
  const key = (await feedbackKeysOf([filed.id])).get(filed.id)?.key;
  return key ? { ok: true, key } : { ok: false, detail: 'the filed item has no key' };
}

export const variableProposalPorts = {
  askOf: (projectId: string, ask: { kind: VariableAskKind; id: string }) =>
    ask.kind === 'case' ? askingCaseOf(projectId, ask.id) : askingMessageOf(projectId, ask.id),
  handPlaceAct,
};
