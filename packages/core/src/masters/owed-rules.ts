import { agrees } from '../lib/plural.js';
import type { RuleFindingOwed } from './ports.js';

/**
 * The rules the daily run found with no spec card (ISS-1539, REQ-117 BC-1): each is the owner's to
 * card or retire. Observed, never refused: the rule stays in force while it has none.
 */
export function ruleFindingsLine(rules: readonly RuleFindingOwed[] | undefined): string {
  if (!rules || rules.length === 0) return '';
  const named = rules.map((r) => `${r.slug} since ${r.firstSeen}`);
  return ` The daily check found ${rules.length} rule${agrees(rules.length, '', 's')} with no spec card (${named.join('; ')}): only a prompt line or a memory holds ${agrees(rules.length, 'it', 'them')}. Write each one's card (violation, sensor, level, threshold, red test, owner) on its rule entry (\`forge-runner api projects/<projectId>/knowledge/<slug> -X PUT\` with \`ruleCard\`), or archive a rule nobody holds; the rule stays in force meanwhile. The card's shape, and who cards an organization's rule: GET /api/guides/memory-and-knowledge.md.`;
}
