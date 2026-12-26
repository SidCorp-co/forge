// @direct-test-of packages/core/src/support/decider-reply.ts

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('a decider answering several questions in one post (ISS-2112)', () => {
  it('core holds no template refusal for the post: the receiver reads it with the questions listed', () => {
    const source = readFileSync(new URL('./decider-reply.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(
      /answered none of them|wait on you in this thread|was not recorded as the answer/,
    );
    expect(source).toMatch(
      /if \(mine\.length > 1\) \{\n\s+logger\.warn\([^)]*\);\n\s+return false;/,
    );
  });
});
