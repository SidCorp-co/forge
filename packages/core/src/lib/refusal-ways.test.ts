// ISS-1779 (REQ-127 BC-1): a refusal of the release, merge, transition or case door answers with the
// act that resolves it and who may take it, the same at the REST and the MCP door (one envelope).

import { describe, expect, it } from 'vitest';
import { refuseApprovalRequired } from '../release-batch/approvals.js';
import { RefusalError, refusalEnvelope, refuser, thrownEnvelope } from './refusal.js';

const WAY = 'Way through:';
const WHO = 'Who may take it:';

function detailOf(code: string, detail = 'the door says no'): string {
  return refusalEnvelope([{ code, path: '', detail }], 'X_REFUSED').error.refusals[0]?.detail ?? '';
}

describe('a refusal names its way through and who may take it', () => {
  it.each([
    ['release', 'RELEASE_AWAITING_APPROVAL'],
    ['merge', 'MERGE_CHECK_MISSING'],
    ['transition', 'NOT_THE_HOLDER'],
    ['case', 'CASE_NOT_YOURS_TO_MOVE'],
  ])('the %s door: %s', (_door, code) => {
    const detail = detailOf(code);
    expect(detail.startsWith('the door says no.')).toBe(true);
    expect(detail).toContain(WAY);
    expect(detail).toContain(WHO);
  });

  it('a missing release approval says how to ask it and who decides, through the thrown envelope', () => {
    const err = refuseApprovalRequired('p1', 'run1', {
      id: 'release_approval',
      mode: 'enforce',
      from: 'profile',
      profile: 'strict',
      key: 'release.approval.required',
    } as never);
    const body = thrownEnvelope(err);
    expect(body.detail).toContain('/release-batches/:runId/approvals');
    expect(body.detail).toContain('releases.approve');
    expect(body.code).toBe('RELEASE_APPROVAL_REQUIRED');
    // the one sentence in the message too, where a client reads either place
    expect(body.message).toContain(WAY);
  });

  // ISS-1509 (sidpeak v0.51.0): a deploy with no approved run behind it went live and only the finish refused
  it('a run-less production deploy is refused by name, saying approval is required before anything is sent', () => {
    const err = refuseApprovalRequired('p1', null, {
      id: 'release_approval',
      mode: 'enforce',
      from: 'profile',
      profile: 'strict',
      key: 'release.approval.required',
    } as never);
    const body = thrownEnvelope(err);
    expect(body.code).toBe('RELEASE_APPROVAL_REQUIRED');
    expect(body.detail).toContain('requires release approval');
    expect(body.detail).toContain('refused before anything is sent');
    expect(body.detail).toContain('pipelineRunId');
  });

  it('says it once, keeps the status, and leaves another door untouched', () => {
    const once = detailOf('MERGE_CHECK_MISSING', `x ${WAY} already said`);
    expect(once.match(/Way through:/g)).toHaveLength(1);
    const e = refusalEnvelope([{ code: 'CASE_RESOLVED', path: '', detail: 'd' }], 'CASE_REFUSED');
    expect(e.status).toBe(409);
    expect(detailOf('PAT_PROJECT_OUTSIDE_FENCE')).toBe('the door says no');
    const refuse = refuser<string>('X_REFUSED');
    expect(refuse('SOME_OTHER_CODE', 'plain')).toBeInstanceOf(RefusalError);
  });
});
