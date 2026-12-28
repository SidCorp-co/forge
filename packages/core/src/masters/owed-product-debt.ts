import { guideCall } from '../guides/index.js';
import type { ProductDebtOwed } from './ports.js';

/** The product debt of a project whose master voices a room (ISS-2325): the count and where its method is, never the method. */
export function productDebtLine(owed: readonly ProductDebtOwed[] | undefined): string {
  const [debt] = owed ?? [];
  if (!debt) return '';
  return ` Your project's product debt is ${debt.total}, yours to bring to zero and blocking nothing (${debt.figures}); \`forge-runner api projects/<projectId>/product-debt\` lists each item it counts, oldest first: \`${guideCall('room-agent')}\` (Product debt, on its page \`guides/room-agent-record.md\`) is how.`;
}
