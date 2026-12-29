// What a case reads of the server order its approver seat is about (REQ-160 BC-3, ISS-2347): the
// order is the servers domain's, handed in at boot (`support-ports.ts`), so this module loads no
// other domain. Unprovided, every call throws: an approver seat with no reach to its order is a
// break to fail loudly on, never a case that waits on nobody.

/** Where an order stands, as the case's close reads it; `gone` where its row no longer exists. */
export type CaseOrderEnd =
  | { state: 'waiting_approval' }
  | { state: string; approverId: string | null; approverName: string | null }
  | { state: 'gone' };

export interface CaseOrderPort {
  /** The order's machine name where it is `projectId`'s and still waits for approval, else null. */
  waitingOrder(projectId: string, orderId: string): Promise<{ serverName: string } | null>;
  /** Whether `userId` is one of the people who may approve the order (its machine's set). */
  mayApprove(orderId: string, userId: string): Promise<boolean>;
  /** Where each order stands now. */
  endsOf(orderIds: readonly string[]): Promise<Map<string, CaseOrderEnd>>;
  /** Tells the order's approvers that a case now waits on them. */
  tellApprovers(ask: {
    projectId: string;
    orderId: string;
    caseId: string;
    seq: number;
    title: string;
    message: string;
  }): Promise<void>;
}

let port: CaseOrderPort | null = null;

export function provideCaseOrderPort(given: CaseOrderPort): void {
  port = given;
}

export function caseOrders(): CaseOrderPort {
  if (!port) throw new Error('cases: the server order port was never provided at boot');
  return port;
}
