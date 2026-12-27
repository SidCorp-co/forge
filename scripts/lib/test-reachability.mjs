import { VITEST_COLLECTIONS } from './direct-tests.mjs';

export const SKIPS_PATH = '.forge/test-skips.json';
export const TEST_FILE_RE = /\.(test|spec)\.(ts|tsx|mts|cts|mjs|cjs|js|jsx)$/;
export const CONFIG_RE = /(^|\/)vitest[^/]*\.config\.(ts|mts|cts|js|mjs)$/;

const SKIP_STATEMENT_RE = /^describe\s*\.\s*(skip|skipIf|todo)\s*\(/;
const SKIP_BINDING_RE =
  /^(?:export\s+)?(?:const|let|var)\s+[\w$]+\s*=\s*[^;]*\?\s*describe\s*:\s*describe\s*\.\s*skip\b/;

/** True when the line skips a whole suite, as opposed to mentioning that syntax. */
export function isSuiteSkip(line) {
  const t = line.trim();
  return SKIP_STATEMENT_RE.test(t) || SKIP_BINDING_RE.test(t);
}

export function judge({
  testFiles,
  collectedPerRunner,
  declaredSkips,
  skipHits,
  unreadable,
  collections = VITEST_COLLECTIONS,
}) {
  for (const [cfg, files] of Object.entries(collectedPerRunner)) {
    if (files === null) return { code: 2, reason: `\`vitest list\` failed for ${cfg}` };
  }
  if (Object.keys(collectedPerRunner).length === 0) {
    return { code: 2, reason: 'found no vitest config — nothing could collect anything' };
  }
  if (declaredSkips === null) return { code: 2, reason: `${SKIPS_PATH} is not readable JSON` };
  if (unreadable?.length) {
    return {
      code: 2,
      reason: `tracked but not on disk, so its skips could not be read: ${unreadable.join(', ')} — stage the deletion (\`git rm\`) or restore the file`,
    };
  }

  const collected = new Set(Object.values(collectedPerRunner).flat());
  const unreachable = testFiles.filter((f) => !collected.has(f));
  const undeclaredSkips = skipHits.filter((f) => collected.has(f) && !declaredSkips[f]);
  // A file the direct selection cannot run is a required test the merge check leaves out (ISS-2292):
  // no collection names it, or the config of the one that does would filter it out unsaid.
  const unselectable = testFiles.filter((f) => {
    if (!collected.has(f)) return false;
    const c = collections.find((each) => each.test.test(f));
    return !c || !collectedPerRunner[`${c.cwd}/${c.config}`]?.includes(f);
  });
  const code = unreachable.length + undeclaredSkips.length + unselectable.length > 0 ? 1 : 0;
  return { code, unreachable, undeclaredSkips, unselectable };
}
