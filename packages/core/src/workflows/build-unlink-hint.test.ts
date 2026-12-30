import { describe, expect, it } from 'vitest';
import { alreadyLinkedHint } from './build-unlink-hint.js';

describe('the already-linked refusal names its removal door (debt 61157bc3)', () => {
  it('fills both the project and the workflow, so the advised call is copied as is', () => {
    const hint = alreadyLinkedHint('p-1', 'ISS-7', 'w-9', 'site-screens');
    expect(hint).toContain(
      'DELETE /api/projects/p-1/workflows/w-9/builds { issue: "ISS-7", reason }',
    );
    expect(hint).not.toMatch(/:id|:workflow/);
  });
});
