// The credentials module's ports, filled at boot from the modules above it (`credentials/ports.ts`):
// the outbox a token change is written to, the session a box credential's act was made in
// (run-context), and the seat and run a call names, read by the permission kernel.

import { provideCredentialsPorts } from './credentials/ports.js';
import { db } from './db/client.js';
import { emitEvent } from './outbox/index.js';
import { callerSeatOf, runNamedByCall } from './permissions/index.js';
import { sessionOfAct } from './run-context-ports.js';

export function provideCredentialPorts(): void {
  provideCredentialsPorts({
    tokenChanged: (change) => emitEvent(db, 'credential.tokenChanged', change),
    actSessionOf: sessionOfAct,
    callerSeatOf,
    runNamedByCall,
  });
}
