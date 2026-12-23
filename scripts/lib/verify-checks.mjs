// The checks verify runs and the parity proof it runs last: data only, imported by verify.mjs and by
// conformance-audit.mjs, which reads the same objects rather than verify's source text.

export const CHECKS = [
  {
    axis: 'language',
    label: 'source-language',
    cmd: ['node', 'scripts/check-source-language.mjs', '--all'],
    scanned: /across (\d+) files/,
  },
  {
    axis: 'language',
    label: 'copy-budget',
    cmd: ['node', 'scripts/check-copy-budget.mjs'],
    scanned: /^copy-budget: (\d+) string\(s\)/m,
    unit: 'copy strings',
  },
  {
    axis: 'record',
    label: 'release-record',
    cmd: ['node', 'scripts/check-release-record.mjs'],
    scanned: /^release-record: (\d+) entr/m,
    unit: 'release entries',
  },
  {
    axis: 'behaviour',
    label: 'test-signal',
    cmd: ['node', 'scripts/check-test-signal.mjs', '--all'],
    scanned: /^test-signal: (\d+) test file/m,
  },
  {
    axis: 'form',
    label: 'comment-budget',
    cmd: ['node', 'scripts/check-comment-budget.mjs'],
    scanned: /^comment-budget: (\d+) file\(s\) read/m,
    unit: 'code files',
  },
  {
    axis: 'behaviour',
    label: 'test-reachability',
    cmd: ['node', 'scripts/check-test-reachability.mjs'],
    scanned: /^test-reachability: (\d+) tracked test file/m,
    needs: ['deps'],
    unit: 'test files',
  },
  {
    axis: 'behaviour',
    label: 'outside-reads',
    cmd: ['node', 'scripts/check-outside-reads.mjs'],
    scanned: /^outside-reads: (\d+) test file\(s\) read/m,
    needs: ['deps'],
    unit: 'test files',
  },
  {
    axis: 'behaviour',
    label: 'explained-outcomes',
    cmd: ['node', 'scripts/check-explained-outcomes.mjs'],
    scanned: /^explained-outcomes: (\d+) case\(s\) read/m,
    unit: 'cases',
  },
  {
    axis: 'behaviour',
    label: 'whole-tree-gates',
    cmd: ['node', 'scripts/check-whole-tree-gates.mjs'],
    scanned: /^whole-tree-gates: (\d+) test file\(s\) read/m,
    unit: 'test files',
  },
  {
    axis: 'knowledge',
    label: 'pat-surface',
    cmd: ['node', 'scripts/check-pat-surface.mjs'],
    needs: ['deps', 'observability-build', 'contracts-build'],
    scanned:
      /^pat-surface: \d+ resource\(s\) · \d+ permission group\(s\) · \d+ covered prefix\(es\) · \d+ router file\(s\) · (\d+) route/m,
    unit: 'PAT-reachable routes',
  },
  {
    axis: 'knowledge',
    label: 'api-contracts',
    cmd: ['node', 'scripts/check-api-contracts.mjs'],
    scanned: /^api-contracts: (\d+) route\(s\)/m,
    needs: ['deps', 'observability-build', 'contracts-build'],
    unit: 'routes',
  },
  {
    axis: 'knowledge',
    label: 'retired-model',
    cmd: ['node', 'scripts/check-retired-model.mjs'],
    scanned: /^check-retired-model: (\d+) files scanned/m,
    unit: 'files',
  },
  {
    axis: 'knowledge',
    label: 'status-tuples',
    cmd: ['node', 'scripts/check-status-tuples.mjs', '--all'],
    scanned: /^status-tuples: (\d+) file\(s\) scanned/m,
    unit: 'files',
  },
  {
    axis: 'knowledge',
    label: 'doc-citations',
    cmd: ['node', 'scripts/check-doc-citations.mjs', '--all'],
    scanned: /^doc-citations: (\d+) document\(s\) scanned/m,
    carries: /^doc-citations worklist: (.+)$/m,
    unit: 'documents',
  },
  {
    axis: 'knowledge',
    label: 'pattern-catalog',
    cmd: ['node', 'scripts/check-pattern-catalog.mjs'],
    scanned: /^pattern-catalog: (\d+) entr\(y\/ies\) scanned/m,
    unit: 'catalog entries',
  },
  {
    axis: 'knowledge',
    label: 'teaching-literals',
    cmd: ['node', 'scripts/check-teaching-literals.mjs'],
    scanned: /^teaching-literals: (\d+) file\(s\) read/m,
    needs: ['deps'],
    unit: 'files',
  },
  {
    axis: 'knowledge',
    label: 'honest-costs',
    cmd: ['node', 'scripts/check-honest-costs.mjs'],
    scanned: /^honest-costs: (\d+) document/m,
    unit: 'documents',
  },
  {
    axis: 'relations',
    label: 'archmap',
    cmd: ['./.forge/archmap/archmap', 'check'],
    exclusive: 'archmap',
    scanned: /archmap · (\d+) files/,
    needs: ['deps', 'archmap-resolver', 'observability-build', 'contracts-build'],
  },
  {
    axis: 'relations',
    label: 'module-boundaries',
    cmd: ['node', 'scripts/check-module-boundaries.mjs'],
    scanned: /^module-boundaries: (\d+) file\(s\) cruised/m,
    needs: ['deps'],
    // `notCheap` with only an install needed: over a minute alone (scripts/README.md, *verify.mjs*)
    notCheap: true,
  },
  {
    axis: 'relations',
    label: 'module-shape',
    cmd: ['node', 'scripts/check-module-shape.mjs'],
    scanned: /^module-shape: (\d+) file\(s\) linted/m,
    needs: ['deps'],
    notCheap: true,
  },
  {
    axis: 'relations',
    label: 'root-dependencies',
    cmd: ['node', 'scripts/check-root-dependencies.mjs'],
    scanned: /^root-dependencies: (\d+) file\(s\) read/m,
    needs: ['deps'],
    unit: 'files',
  },
  {
    axis: 'relations',
    label: 'consumer types',
    cmd: ['node', 'scripts/tc-changed.mjs', '--consumers'],
    scanned: /^tc-changed: (\d+) consumer package\(s\)/m,
    needs: ['deps'],
    unit: 'consumer packages',
    // 0 is the ordinary reading: a change no other package imports has no consumer to check.
    scopeMayBeEmpty: true,
  },
  {
    axis: 'relations',
    label: 'hand-kept-inventories',
    cmd: ['node', 'scripts/check-hand-kept-inventories.mjs'],
    scanned: /^hand-kept-inventories: (\d+) file\(s\) read/m,
    needs: ['deps'],
    unit: 'files',
  },
  {
    axis: 'form',
    label: 'core lint',
    cmd: ['pnpm', '--filter', '@forge/core', 'lint'],
    scanned: /Checked (\d+)/,
    needs: ['deps'],
  },
  {
    axis: 'form',
    label: 'observability lint',
    cmd: ['pnpm', '--filter', '@forge/observability', 'lint'],
    scanned: /Checked (\d+)/,
    needs: ['deps'],
  },
  {
    axis: 'form',
    label: 'web lint',
    cmd: ['pnpm', '--filter', 'web-v2', 'lint'],
    scanned: /Checked (\d+)/,
    needs: ['deps'],
    notCheap: true,
  },
  {
    axis: 'form',
    label: 'provider-literals',
    cmd: ['node', 'scripts/check-provider-literals.mjs', '--all'],
    scanned: /^provider-literals: (\d+) file\(s\) scanned/m,
    unit: 'files',
  },
  {
    axis: 'form',
    label: 'integration-declarations',
    cmd: ['node', 'scripts/check-integration-declarations.mjs', '--all'],
    scanned: /^integration-declarations: (\d+) provider\(s\) declared/m,
    needs: ['deps', 'contracts-build'],
    unit: 'providers',
  },
  {
    axis: 'form',
    label: 'outbox-consumers',
    cmd: ['node', 'scripts/check-outbox-consumers.mjs'],
    scanned: /^outbox-consumers: (\d+) event type\(s\) declared/m,
    needs: ['deps'],
    unit: 'event types',
  },
  {
    axis: 'relations',
    label: 'merged-at-writers',
    cmd: ['node', 'scripts/check-merged-at-writers.mjs', '--all'],
    scanned: /^merged-at-writers: (\d+) file\(s\) scanned/m,
  },
  {
    axis: 'relations',
    label: 'single-agent-loop',
    cmd: ['node', 'scripts/check-single-agent-loop.mjs', '--all'],
    scanned: /^single-agent-loop: (\d+) file\(s\) scanned/m,
  },
  {
    axis: 'relations',
    label: 'run-slots',
    cmd: ['node', 'scripts/check-run-slots.mjs', '--all'],
    scanned: /^run-slots: (\d+) file\(s\) scanned/m,
  },
  {
    axis: 'form',
    label: 'lazy-module-init',
    cmd: ['node', 'scripts/check-lazy-module-init.mjs', '--all'],
    scanned: /^lazy-module-init: (\d+) file\(s\) scanned/m,
    needs: ['deps'],
  },
  {
    axis: 'form',
    label: 'scripts lint',
    cmd: ['pnpm', 'exec', 'biome', 'check', 'scripts'],
    scanned: /^Checked (\d+) files/m,
    needs: ['deps'],
  },
  {
    axis: 'runner',
    label: 'cargo gates',
    cmd: ['node', 'scripts/check-runner-gates.mjs'],
    scanned: /^runner-gates: (\d+) crate file\(s\) in scope/m,
    unit: 'crate files',
    scopeMayBeEmpty: true,
    // cargo fmt and clippy where packages/runner changed: minutes, not seconds, so not the cheap run
    notCheap: true,
  },
  {
    axis: 'meta',
    label: 'lockfile-transport',
    cmd: ['node', 'scripts/check-lockfile-transport.mjs'],
    scanned: /^lockfile-transport: (\d+) resolution\(s\), none over SSH/m,
    unit: 'resolutions',
  },
  {
    axis: 'meta',
    label: 'migration-order',
    cmd: ['node', 'scripts/check-migration-order.mjs'],
    scanned: /^migration-order: (\d+) migration\(s\) landing/m,
    unit: 'migrations landing',
    // 0 is the ordinary reading: most trees land no migration, and the checker says so rather
    // than reading a set it has nothing to compare against.
    scopeMayBeEmpty: true,
  },
  {
    axis: 'meta',
    label: 'conformance levels',
    cmd: ['node', 'scripts/conformance-status.mjs'],
    // run once every other check has exited, reading their exit statuses instead of re-running the
    // twenty probes they share (scripts/conformance-status.mjs:VERIFY_RESULTS)
    readsResults: true,
    scanned: /^conformance-status: (\d+) axes measured/m,
    unit: 'axes',
  },
  {
    axis: 'meta',
    label: 'conformance audit',
    cmd: ['node', 'scripts/conformance-audit.mjs'],
    exclusive: 'archmap',
    // R7 resolves the relations graph, which needs the builds; and it audits the gate, not the tree
    notCheap: true,
    scanned: /^conformance-audit: (\d+) rules evaluated/m,
    unit: 'rules',
  },
];

const INSTALLED = 'deps';

const isCheap = (c) =>
  (c.needs ?? []).every((n) => n === INSTALLED) && !c.readsResults && !c.notCheap;

/**
 * The checks `pnpm verify --cheap` runs before a push (ISS-2028): the same list, filtered to the ones
 * that need at most an install and are quick. One list, so a check added to CHECKS is in the cheap
 * run unless it declares why not: a build it needs, another check's result it reads, or `notCheap`.
 */
export const cheapChecks = (checks = CHECKS) => checks.filter(isCheap);

export const leftToTheFullGate = (checks = CHECKS) => checks.filter((c) => !isCheap(c));

/** The seconds each form of verify states for itself on this box; a run over its own says so. */
export const BUDGET_SECONDS = { cheap: 120, full: 600 };

/** The parity proof verify runs last; its scan proof is declared like any check's. */
export const CI_PARITY = {
  label: 'ci-parity',
  scanned: /^ci-parity: (\d+) CI step\(s\) declared/m,
  unit: 'CI steps',
};
