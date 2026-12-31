// The run a call names by `x-forge-run` is kernel input (ISS-2410): a write naming no declared, open
// run on the caller's box is refused by name, never counted under the box or taken as a run.

import { RUN_CONTEXT_RUN_HEADER, type RunHeaderRefusalCode } from '@forge/contracts/run-context';
import type { NamedRun } from '../credentials/pat-scope.js';
import { refuser } from '../lib/refusal.js';
import type { PatPrincipal } from '../middleware/require-pat.js';
import { permissionsPort } from './ports.js';

const refuse = refuser<RunHeaderRefusalCode>('RUN_HEADER_UNKNOWN');

export async function runNamedByCall(
  caller: Pick<PatPrincipal, 'deviceId' | 'boundProjectId' | 'projectIds'>,
  asked: string,
): Promise<NamedRun> {
  const read = await permissionsPort('runNamedByCall')(
    {
      deviceId: caller.deviceId ?? null,
      boundProjectId: caller.boundProjectId ?? null,
      projectIds: caller.projectIds ?? null,
    },
    asked,
  );
  if (read.ok) return { asked, ...read.run };
  throw refuse(
    'RUN_HEADER_UNKNOWN',
    `${RUN_CONTEXT_RUN_HEADER} names the run a call is made in, and \`${asked.slice(0, 200)}\` is none: ${read.why}. Send the id of an open run this box declared (its session id, core's run id or the box's run id), or leave the header out to act as the box itself: \`forge-runner api\` adds it from $FORGE_RUN, else from the open run declared over the checkout it is called from, and sends none under \`-H 'x-forge-run:'\`.`,
    `/headers/${RUN_CONTEXT_RUN_HEADER}`,
  );
}
