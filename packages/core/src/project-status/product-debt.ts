import type { StatusProductDebt } from '@forge/contracts/project-status';
import { debtLine, readProductDebt } from '../support/index.js';

/** The project's product debt as the status says it (ISS-1544, REQ-115 BC-2); undefined at zero. The count is the daily run's own (`support/product-debt-read.ts`), never a second one. */
export async function productDebtOf(
  projectId: string,
  now: Date,
): Promise<StatusProductDebt | undefined> {
  const debt = await readProductDebt(projectId);
  if (debt.total === 0) return undefined;
  return { asOf: now.toISOString(), ...debt, detail: debtLine(debt) };
}
