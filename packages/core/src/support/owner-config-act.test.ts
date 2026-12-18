import { describe, expect, it } from 'vitest';
import { projectConfigJsonSchemas } from '../project-config/json-schema.js';
import {
  CONFIG_GROUP_WORDS,
  CONFIG_GROUPS_NOT_SET,
  toldOf,
  wordsOfSetting,
} from './owner-config-act.js';
import { WORK_ACT_CARDS } from './work-cards.js';

// @direct-test-of packages/core/src/support/owner-config-act.ts
//
// ISS-1487 round 2, criterion 3: the plain wording the act hands the agent covered release approval only,
// so every other setting read "one other setting of the project changed" while the card forbids naming it.

const documentGroups = (): string[] =>
  Object.keys(
    (projectConfigJsonSchemas.project as { properties: Record<string, unknown> }).properties,
  );

describe('what the act tells him of each setting it accepts', () => {
  it('has a wording for every group of the project document, so a group added without one goes red', () => {
    const settable = documentGroups().filter(
      (g) => !(CONFIG_GROUPS_NOT_SET as readonly string[]).includes(g),
    );
    expect(settable.length).toBeGreaterThan(20);
    for (const group of settable) {
      expect(CONFIG_GROUP_WORDS[group], `${group} has no plain wording`).toBeTruthy();
    }
    // and the table names no group the document does not have
    for (const group of Object.keys(CONFIG_GROUP_WORDS)) {
      expect(documentGroups(), `${group} is no group of the document`).toContain(group);
    }
  });

  it('says every group in words with no key, revision, id or number', () => {
    for (const [group, words] of Object.entries(CONFIG_GROUP_WORDS)) {
      const told = wordsOfSetting(`${group}.anything`, 'x');
      expect(told, group).toContain(words);
      expect(told, group).not.toMatch(/\d|revision|config|[a-z][A-Z]|\./);
    }
  });

  it('words a boolean setting by its value, and a setting without its own wording by its group', () => {
    expect(wordsOfSetting('plan.approval.required', true)).toContain('now needs approval');
    expect(wordsOfSetting('plan.approval.required', false)).toContain('no longer needs approval');
    expect(toldOf([{ path: 'release.approval.required', was: true, now: false }])).toContain(
      'on their own',
    );
    const told = toldOf([
      { path: 'preview.idleMinutes', was: 5, now: 30 },
      { path: 'preview.port', was: 1, now: 2 },
    ]);
    expect(told).toBe('how a run’s live preview starts was changed.');
    expect(told).not.toMatch(/other setting/);
  });

  it('refuses a setting whose group has no wording, loudly, rather than say nothing of it', () => {
    expect(() => wordsOfSetting('brandNew.value', true)).toThrow(/brandNew.*no plain wording/);
    expect(() => wordsOfSetting('gates.overrides.merge_check', 'off')).toThrow(/gates_write/);
  });

  it('teaches the agent to say what could not change and why on a refusal', () => {
    const card = JSON.stringify(WORK_ACT_CARDS);
    expect(card).toContain('what could not change and why');
    expect(card).not.toContain('tell him in plain words what now holds');
  });
});
