// @direct-test-of packages/core/drizzle/migrations/0961_the_triage_teaching_says_what_a_diagnosis_is_and_a_governing_text_is_rewritten_from_understanding.sql
// @direct-test-of packages/core/drizzle/migrations/0984_every_guide_handing_a_finding_on_names_a_served_path_and_the_suggestions_guide_says_what_a_diagnosis_is.sql

import { describe, expect, it } from 'vitest';
import { guideAsRead } from '../../tests/helpers/room-agent-guide.fixture.js';
import { seededTeaching } from '../knowledge/teaching-seed.fixture.js';
import { type CatalogDoor, cardText } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';

const prose = (slug: string) => (guideAsRead(slug)?.body ?? '').replace(/\s+/g, ' ');
const flat = (text: string) => text.replace(/\s+/g, ' ').replace(/’/g, "'");

// FB-1827: a steward read that every triage carries a diagnosis, and sent an attachment's id as its recording
describe('the triage pages say what a diagnosis is', () => {
  it.each(['feedback-triage', 'suggestions'])(
    '%s: optional, route issue only, a recording of the item',
    (slug) => {
      const page = prose(slug);
      expect(page).toMatch(/`diagnosis`[^.]*route `issue`/);
      expect(page).toContain('feedback/:fb/recordings');
      expect(page).toMatch(/left out|leave it out/);
      expect(page).toContain('`answers.reproduced`');
    },
  );

  it('names the refusal a proposal meets as its accept does', () => {
    expect(prose('feedback-triage')).toContain(
      'is `FEEDBACK_DIAGNOSIS_INVALID`, when it is proposed as when it is accepted',
    );
    expect(prose('feedback-triage')).toContain("never a command's output or an attachment's id");
  });
});

// ISS-2404 c2: every text read before proposing a triage says all of it; the suggestions guide left out half
describe('each text read before a triage says what a diagnosis takes and where its parts go without one', () => {
  const card = servedDoorCatalog().doors.find(
    (d) => d.card?.id === 'design.suggestion_create',
  ) as CatalogDoor;
  it.each<[string, () => string]>([
    [
      "the steward's triage brief",
      () => seededTeaching().get('steward-act-triage-draft')?.body ?? '',
    ],
    ['the design.suggestion_create card', () => cardText(card)],
    ['the suggestions guide', () => prose('suggestions')],
    ['the triage routing page', () => prose('feedback-triage')],
  ])('%s', (_who, read) => {
    const text = flat(read());
    expect(text).toMatch(/optional,? and rides route `?issue`? only/);
    expect(text).toMatch(/feedback\/(:fb|<key>)\/recordings/);
    expect(text).toMatch(/never a command's output (and never|or) an attachment's id/);
    expect(text).toMatch(
      /answers\.reproduced`?, the cause and( the)? fix in the rationale and the issue/,
    );
  });
});

// ISS-1496: the agreement says a governing text is rewritten from understanding; the texts that speak of it say the same
describe('the shared texts on rewriting a rule or guide', () => {
  it('memory-and-knowledge says a governing text is rewritten from understanding', () => {
    expect(prose('memory-and-knowledge')).toContain(
      'is rewritten from understanding and analysis of the whole text, never by regex, search-replace or mechanical substitution',
    );
  });

  it('the landing step fixes a flagged entry by rewriting it, never by search-replace', () => {
    expect(prose('issue-flow')).toContain(
      'each one flagged for re-check is fixed, rewritten from understanding of the whole entry, never by search-replace',
    );
  });
});
