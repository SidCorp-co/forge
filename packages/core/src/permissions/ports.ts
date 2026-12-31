// What the permission kernel needs from modules above it: where a project sits, owned by the
// projects domain, which accounts are agents, owned by auth, a project's gate profile, owned by
// project-config (what its master holds beyond its role, `master-acts.ts`), the master session
// and job a call's seat is read from (`caller-seat.ts`), and the projects a box is bound to, owned
// by runners (a box credential's fence, `agent-fence.ts`). The kernel reads only its
// membership tables (ADR 0008); the composition root fills these at boot (`provideProjectOrg` is
// the pattern).

import type { GateProfile } from '@forge/contracts/gate-profiles';
import type { SQL, SQLWrapper } from 'drizzle-orm';
import type { Tx } from '../db/client.js';
import { portSlot } from '../lib/port-slot.js';

interface PermissionsPorts {
  /** A project's org as a SQL expression over a project id; null where no such project exists. */
  projectOrgIdSql(projectId: SQLWrapper): SQL;
  /** Which of these accounts are agent accounts, read on the executor given. */
  agentAccountsAmong(userIds: readonly string[], executor?: Tx): Promise<Set<string>>;
  /** The project's gate profile (`project-config:readGateProfile`). */
  gateProfileOf(projectId: string): Promise<GateProfile>;
  /** The live master pane of a project on a box: its session, open runs and seat speech, or null (`devices`). */
  masterPaneOf(args: { deviceId: string; projectId: string }): Promise<{
    sessionId: string;
    openRuns: string[];
    speaksSeats: boolean;
  } | null>;
  /** Every project a box is bound to as a runner, read on the executor given (`runners`). */
  deviceProjectIds(deviceId: string, executor?: Tx): Promise<string[]>;
  /** The open run a call's `x-forge-run` names on its box, or why none (`devices`, ISS-2410). */
  runNamedByCall(
    caller: {
      deviceId: string | null;
      boundProjectId: string | null;
      projectIds: readonly string[] | null;
    },
    asked: string,
  ): Promise<
    | { ok: true; run: { sessionId: string; runId: string; boxRunId: string | null } }
    | { ok: false; why: string }
  >;
  /** The job a call names, or null where none has that id (`jobs`). */
  jobOf(jobId: string): Promise<{ type: string; projectId: string; status: string } | null>;
}

const slot = portSlot<PermissionsPorts>('permissions', 'providePermissionsPorts');
export const providePermissionsPorts = slot.provide;
export const permissionsPort = slot.port;
