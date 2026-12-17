// Standing full rights of a machine (ISS-1877, REQ-132 BC-6). Core says at each claim whether the
// machine declares the flag and how many projects it carries. The agent holds the flag only where the
// machine carries one project: a shared machine's agent never holds it, whatever core sent.
// Core approves nothing from the flag, so holding it widens no guard here; it is the one place a
// later wide action reads it from.

/** `server` with `standingFullRights` set from the claim's `machine`, logging a refusal by name for a shared one. */
export function withStanding(server, machine, log = () => {}) {
  const declared = machine?.standingFullRights === true;
  if (declared && machine.projects !== 1) {
    log(`AGENT_STANDING_SHARED: ${server.name} carries ${machine.projects} projects; standing rights ignored`);
  }
  return { ...server, standingFullRights: declared && machine.projects === 1 };
}
