// The permission kernel's ports, filled at boot from the modules above it (`permissions/ports.ts`):
// where a project sits (projects), which accounts are agents (auth), and a project's gate profile
// (project-config), which says what its master holds beyond its role (`permissions/master-acts.ts`),
// the master session and job a call's seat is read from (`permissions/caller-seat.ts`), and the
// projects a box is bound to (runners), which its credential's fence reaches (`permissions/agent-fence.ts`).

import { agentAccountsAmong } from './auth/index.js';
import { masterPaneOf, runNamedByCall } from './devices/index.js';
import { readJob } from './jobs/index.js';
import { providePermissionsPorts } from './permissions/index.js';
import { readGateProfile } from './project-config/index.js';
import { projectOrgIdSql } from './projects/index.js';
import { deviceProjectIds } from './runners/index.js';

export function providePermissionPorts(): void {
  providePermissionsPorts({
    projectOrgIdSql,
    agentAccountsAmong,
    gateProfileOf: readGateProfile,
    masterPaneOf,
    runNamedByCall,
    jobOf: readJob,
    deviceProjectIds,
  });
}
