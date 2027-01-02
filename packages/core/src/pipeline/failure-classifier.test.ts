import { describe, expect, it } from 'vitest';
import { classifyFailure } from './failure-classifier.js';

// ISS-1101: the runner's words for a turn that could not start used to read `unclassified`, so a
// room handed the same failed session every turn after it for 13 hours.
describe('a turn the runner could not start', () => {
  it('in a checkout that is not on its box is a workspace preflight failure no retry clears', () => {
    const said =
      'chat turn for epod refused: checkout /srv/epod-webauto does not exist; the binding names /srv/epodsystem-core';
    expect(classifyFailure({ error: said })).toMatchObject({
      cause: 'workspace_preflight_failed',
      action: 'terminal',
    });
  });

  it('in a working directory that is gone is a workspace preflight failure', () => {
    const said =
      'failed to start chat turn: cannot start claude: its working directory /srv/gone does not exist (No such file or directory (os error 2))';
    expect(classifyFailure({ error: said }).cause).toBe('workspace_preflight_failed');
  });

  it('with no program to run is named so, never as the checkout', () => {
    const said =
      'failed to start chat turn: cannot start claude in /srv/repo: the program was not found (No such file or directory (os error 2))';
    expect(classifyFailure({ error: said }).cause).toBe('runner_unsupported_type');
  });

  it('as the runner used to word every one of them stays unclassified', () => {
    const said =
      'failed to start chat turn: failed to spawn claude: No such file or directory (os error 2)';
    expect(classifyFailure({ error: said }).cause).toBe('unclassified');
  });
});

// ISS-1665 (ISS-1717 criterion 8): a room session that lost its forge server mid-session ended its
// turn as `[MCP_DISCONNECTED]`, which read `unclassified`, so the operations room was never told it
// the way it is told a usage limit.
describe('a room turn whose forge server dropped mid-session', () => {
  it('is filed under its own cause, never unclassified (rule: forge-disconnected-is-named)', () => {
    const said =
      '[MCP_DISCONNECTED] the session lost its forge server mid-session, so its turn could not act: closed';
    expect(classifyFailure({ error: said }).cause).toBe('agent_forge_disconnected');
  });
});

// ISS-1763: a model's own usage limit read `unclassified`, so no one was told the rooms were silent.
describe('a turn that hit its model usage limit', () => {
  const said = "You've reached your Fable limit. Switch to another model to continue.";

  it('is a provider usage limit naming the model, never unclassified', () => {
    const out = classifyFailure({ error: said });
    expect(out.cause).toBe('provider_usage_limit');
    expect(out.reason).toContain('Fable');
    expect(out.meta).toMatchObject({ limitedModel: 'Fable' });
  });

  it('reads the same inside a longer transcript blob and with the "have" wording', () => {
    const blob = `[turn started]\nYou have reached your Fable limit. Switch to another model to continue.\n[exit 1]`;
    expect(classifyFailure({ error: blob }).cause).toBe('provider_usage_limit');
  });

  it('is not triggered by an agent merely discussing limits', () => {
    expect(classifyFailure({ error: 'we reached your limit of patience' }).cause).not.toBe(
      'provider_usage_limit',
    );
  });
});

describe('ISS-2288 c184: a turn the CLI refused for the subscription', () => {
  it('is a disabled subscription, never unclassified', () => {
    const said =
      "Claude Code can't use your Claude subscription, usually because your organization's payment is past due, its plan has ended, or you don't have a seat that includes Claude Code";
    expect(classifyFailure({ error: said }).cause).toBe('provider_subscription_disabled');
    expect(classifyFailure({ error: 'API error: oauth_org_not_allowed' }).cause).toBe(
      'provider_subscription_disabled',
    );
  });
});
