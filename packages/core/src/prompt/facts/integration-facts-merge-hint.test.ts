// @direct-test-of packages/core/src/prompt/facts/integration-facts.ts
// @direct-test-of packages/core/src/integrations/gitlab/adapter.ts
// @direct-test-of packages/core/src/integrations/github/adapter.ts
// ISS-1505 / FB-890: a master told "nothing there merges" guessed `…/change-requests/:number/merge`
// and met a bare 404. The facts a master reads name the one door that merges.
import { describe, expect, it } from 'vitest';
import { registerAllIntegrations } from '../../integration-registry.js';
import { type IntegrationRow, renderIntegrations } from './integration-facts.js';

registerAllIntegrations();

const row = (provider: string): IntegrationRow => ({
  provider,
  role: 'source',
  environment: null,
  lastHealthStatus: 'ok',
  agentGranted: true,
});

describe.each(['gitlab', 'github'])('the %s binding facts', (provider) => {
  it('name the merge door and the approved release it is a step of', async () => {
    const text = await renderIntegrations([row(provider)], 'p1');
    expect(text).toContain('POST /api/issues/:id/merge-pull-request { pullRequest }');
    expect(text).toMatch(/release cut naming its issues and approved/);
  });
});
