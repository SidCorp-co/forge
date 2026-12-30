import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { artifactContext, type TracedDesignRow, unpinnedBuild } from './run-context.js';

const document: unknown = JSON.parse(
  readFileSync(
    new URL('../../tests/fixtures/workflows/post-discharge.design.json', import.meta.url),
    'utf8',
  ),
);

const approvedAt3 = (reason: string | null): TracedDesignRow => ({
  workflowId: '9b1f2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d',
  flow: 'post-discharge',
  designStatus: 'approved',
  workflowRevision: 3,
  approvedRevision: 3,
  revisionRow: { document, decision: 'approve', reason },
});

describe('the approved design a build job is given carries its approval note', () => {
  it('quotes the note, every line of it, in the design heading', () => {
    const [given] = artifactContext([
      approvedAt3('The SLA step is still owed in rev 4.\nThe manual triage deviation is accepted.'),
    ]);
    expect(given?.text).toContain(
      'Its approver approved revision 3 with this note, the conditions the approval was given under:\n> The SLA step is still owed in rev 4.\n> The manual triage deviation is accepted.',
    );
  });

  it('says nothing of a note when the approval carried none, or only whitespace', () => {
    for (const reason of [null, '   ']) {
      const [given] = artifactContext([approvedAt3(reason)]);
      expect(given?.text).toContain('`post-discharge` at approved revision 3');
      expect(given?.text).not.toContain('with this note');
    }
  });
});

const pinnedAt = (pin: number, currentApproved: number | null): TracedDesignRow => ({
  ...approvedAt3(null),
  workflowRevision: 4,
  approvedRevision: pin,
  pinnedBy: { key: 'REQ-1', currentApproved, issueId: 'i-1' },
});

describe('a job on a requirement is given the pinned design revision, never the latest approved (ISS-150)', () => {
  it('gives the pinned revision, headed as pinned, while the workflow stands at a newer one', () => {
    const [given] = artifactContext([pinnedAt(3, 3)]);
    expect(given?.revision).toBe(3);
    expect(given?.text).toContain("at revision 3, pinned by REQ-1's latest baseline");
  });

  it('refuses REQUIREMENT_REVISION_NOT_CURRENT, naming the pin and the current one, once a later revision is approved', () => {
    expect(() => artifactContext([pinnedAt(3, 4)])).toThrow(/REQUIREMENT_REVISION_NOT_CURRENT/);
    expect(() => artifactContext([pinnedAt(3, 4)])).toThrow(
      /pins revision 3.*approved at revision 4/,
    );
  });

  it('names a built workflow the baseline does not pin, whichever of several it is', () => {
    const built = [
      { id: 'w-a', flow: 'a' },
      { id: 'w-b', flow: 'b' },
    ];
    expect(unpinnedBuild(built, ['w-a'])).toEqual({ id: 'w-b', flow: 'b' });
    expect(unpinnedBuild(built, ['w-a', 'w-b'])).toBeNull();
  });
});

describe('a build is given the steps its issue builds, not the whole design (ISS-2286 c55)', () => {
  it('gives the two named steps and every edge touching them, and names the other six', () => {
    const [given] = artifactContext([{ ...approvedAt3(null), builds: ['case', 'call-task'] }]);
    expect(given?.stepsGiven).toBe(2);
    expect(given?.outside).toEqual([
      'his',
      'discharged',
      'context',
      'followup-rule',
      'call',
      'outcome',
    ]);
    // followup-rule → case, case → call-task, call-task → call
    expect(given?.edgesGiven).toBe(3);
    expect(given?.text).toContain('This issue builds 2 of its 8 steps');
    expect(given?.text).not.toMatch(/^- `his` ·/m);
  });

  it('gives the whole design where the link names no step, or a step the revision does not hold', () => {
    for (const builds of [null, [], ['case', 'no-such-step']]) {
      const [given] = artifactContext([{ ...approvedAt3(null), builds }]);
      expect(given?.stepsGiven).toBe(8);
      expect(given?.outside).toEqual([]);
    }
  });
});
