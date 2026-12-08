import type { MasterFacts, MasterPassModel, MasterVerdict } from '@forge/contracts/master-verdict';
import { say, sayEn } from '@forge/contracts/said';

/**
 * A live pane whose `forge` server dropped acts on nothing and never reconnects inside that process
 * (ISS-1639), so it is ended and placed again, once; the replacement losing it too is left standing
 * and told to the owner, since a third pane would only repeat it (ISS-1689). `restarted` is that a
 * pane of an earlier session was already ended for the loss; `nudge` is whether a pass is owed.
 */
export function mcpLostVerdict(
  facts: Pick<MasterFacts, 'pane' | 'mcpLost'>,
  restarted: boolean,
  model: MasterPassModel,
  nudge: boolean,
): MasterVerdict | null {
  if (facts.pane !== 'alive' || !facts.mcpLost) return null;
  const because = (s: ReturnType<typeof say>) => ({ because: sayEn(s), says: { because: s } });
  if (restarted) {
    return {
      act: 'leave',
      reason: 'mcp_disconnected',
      ...because(say('masters.verdict.mcpLostAgain')),
    };
  }
  return {
    act: 'replace',
    reason: 'mcp_disconnected',
    resume: null,
    model,
    nudge,
    ...because(say('masters.verdict.mcpLostReplace')),
  };
}
