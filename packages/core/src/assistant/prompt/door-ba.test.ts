import { REQUIREMENT_REFUSAL_CODES } from '@forge/contracts/requirements';
import { describe, expect, it } from 'vitest';
import { baDoorPersona } from '../door-persona.js';

const BA_DOOR = await baDoorPersona('Acme', 'REQ-17', 'Lan');

// The BA door drafts the revision a person agrees, so it is where a draft learns that an open
// question left blocking refuses the agree, by the name the agree is refused with.
describe('the BA door drafts what a revision leaves unsettled', () => {
  it('names open questions, assumptions and the refusal a blocking question earns', () => {
    for (const word of ['spec.openQuestions', 'spec.assumptions', 'CHECKLIST_INCOMPLETE']) {
      expect(BA_DOOR).toContain(word);
    }
    expect(REQUIREMENT_REFUSAL_CODES).toContain('CHECKLIST_INCOMPLETE');
  });
});

// ISS-1702: the agree's ready checklist reads these lines out of the goal and the personas off the spec.
describe('the BA door drafts the lines the agree reads (ISS-2286)', () => {
  it('writes Problem, Value and Measured by into the goal, and the personas, before returning', () => {
    expect(BA_DOOR).toContain(
      "Before you return a revision, write the goal's `Problem:`, `Value:` and `Measured by:` lines into `spec.goal` and name its personas in `spec.personas`",
    );
  });
});
