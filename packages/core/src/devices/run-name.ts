// The plain-words name a master declares a run with, and when it is refused (ISS-2094 criterion 17).

import { RUN_NAME_MAX, runNameFault } from '@forge/contracts/run-work';
import { RefusalError } from '../lib/refusal.js';

const FAULTS = {
  empty: {
    code: 'RUN_NAME_EMPTY',
    detail: 'the name holds no words',
  },
  too_long: {
    code: 'RUN_NAME_TOO_LONG',
    detail: `the name is longer than ${RUN_NAME_MAX} characters`,
  },
  only_keys: {
    code: 'RUN_NAME_ONLY_KEYS',
    detail: 'the name is only issue keys, which the run already carries',
  },
} as const;

/**
 * The name a run is stored under, trimmed; null where its box sent none, which an older box does for
 * every run and which names it by its work. A name that says nothing is refused by name, as a fault of
 * the request (400), so a box ends the declaration rather than sending the same name every sweep.
 */
export function declaredRunName(name: string | undefined): string | null {
  if (name === undefined) return null;
  const fault = runNameFault(name);
  if (!fault) return name.trim();
  const { code, detail } = FAULTS[fault];
  throw new RefusalError(
    [
      {
        code,
        path: '/runName',
        detail: `${detail}: say what the run does in a few plain words, at most ${RUN_NAME_MAX} characters, such as "Room chat goes through the receiver", or leave the name out and the run reads by its issue's title`,
      },
    ],
    'RUN_SESSION_REFUSED',
  );
}
