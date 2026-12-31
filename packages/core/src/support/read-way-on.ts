// The way on an undeclared read's refusal gives (ISS-2095 c64): who declares it, and the proposal door.

import { supportReadSchema } from '@forge/contracts/support';
import { listActiveBindingsForProjectProvider } from '../integrations/index.js';
import type { RocketChatBindingConfig } from '../integrations/rocketchat/index.js';
import { granters } from './grants.js';

/** The project's bindings whose grant holds reads: those a proposal may name. */
export async function readBindingsOf(projectId: string) {
  const out: { id: string; block: 'masterVoice' | 'support'; config: RocketChatBindingConfig }[] =
    [];
  for (const { binding } of await listActiveBindingsForProjectProvider(projectId, 'rocketchat')) {
    const config = (binding.config ?? {}) as RocketChatBindingConfig;
    const block = config.masterVoice ? 'masterVoice' : config.support ? 'support' : null;
    if (block) out.push({ id: binding.id, block, config });
  }
  return out;
}

export async function readWayOn(projectId: string, name: string, bindingId?: string) {
  const id = bindingId ?? (await readBindingsOf(projectId))[0]?.id;
  if (!id) {
    return ` This project has no chat binding that can declare one: ${await granters(projectId)}.`;
  }
  const door = `/api/projects/${projectId}/support/read-proposals`;
  // the asked name may be no legal one (`jobs.error`): the body offered must be one the door takes
  const legal = name
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^[^a-z]+/, '')
    .slice(0, 40);
  const offered = supportReadSchema.shape.name.safeParse(legal).success ? legal : 'read-name';
  return ` To declare it, ${await granters(projectId)}; or the project's master proposes it with POST ${door} {"bindingId":"${id}","read":{"name":"${offered}","summary":"<what it reads>","argv":["<absolute path of the program on the box>"]},"reason":"<why it is needed>"}, and it runs once a project admin approves it at POST ${door}/<the proposal's id>/decision {"decision":"approve","reason":"<why>"}.`;
}
