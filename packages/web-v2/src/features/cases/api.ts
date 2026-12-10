// The case doors (ISS-1536, REQ-110), addressed through the contracts' `CASE_ROUTES`. Core owns the
// record and every refusal; a refused say reaches the screen as core's own code and detail.

import { CASE_ROUTES, CASE_STATES, type CaseState, type CaseSummary, type CaseView, type SayCaseRequest } from "@forge/contracts/cases";
import { apiClient } from "@/lib/api/client";
import { routeOf } from "@/lib/api/route-of";

class CaseRecordRefused extends Error {
  constructor(where: string, what: string) {
    super(`${where} answered a case this build cannot read: ${what}`);
    this.name = "CaseRecordRefused";
  }
}

function readCase(where: string, body: unknown): CaseView {
  const c = body as CaseView | null;
  if (!c || typeof c.id !== "string") throw new CaseRecordRefused(where, "case id missing");
  if (!(CASE_STATES as readonly string[]).includes(c.state)) throw new CaseRecordRefused(where, `state ${String(c.state)}`);
  return c;
}

export const casesApi = {
  ofProject: async (projectId: string, states?: readonly CaseState[]): Promise<CaseSummary[]> => {
    const query = states?.length ? `?${states.map((s) => `state=${s}`).join("&")}` : "";
    const body = await apiClient<{ cases: CaseSummary[] }>(`${routeOf(CASE_ROUTES.ofProject, { id: projectId })}${query}`);
    return body.cases;
  },

  one: async (caseId: string): Promise<CaseView> => readCase("GET case", await apiClient<unknown>(routeOf(CASE_ROUTES.get, { caseId }))),

  say: async (caseId: string, request: SayCaseRequest): Promise<CaseView> =>
    readCase("POST message", await apiClient<unknown>(routeOf(CASE_ROUTES.messages, { caseId }), { method: "POST", body: JSON.stringify(request) })),
};
