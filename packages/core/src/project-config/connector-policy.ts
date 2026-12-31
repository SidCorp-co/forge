import { z } from 'zod';
import { projectConfigPorts } from './ports.js';

/**
 * Which MCP connectors a session on a runner box carries, as the project declares it
 * (`execution.connectors`, REQ-142). The project's policy replaces the runner's whole; the runner
 * holds its own default and reads this at every pane placement, so a change here reaches the next
 * placed pane with no core release. Which connector names exist is a fact of each box (the
 * claude.ai connectors its account exposes, the plugins installed on it), which each bound box
 * reports (`connectorNameCheck`). The shape rules below are the same ones
 * `runner-platform/src/connector_policy.rs:check_shape` holds.
 */
const NAME_MAX = 200;
const ENTRIES_MAX = 200;
/** Servers the runner places in every pane itself; a policy may not switch them off. */
const RESERVED_SERVER = 'forge';

/** `*` matches any run of characters; every other character is literal. */
function globMatches(pattern: string, name: string): boolean {
  const re = new RegExp(`^${pattern.split('*').map(escapeRegExp).join('.*')}$`);
  return re.test(name);
}

function escapeRegExp(s: string): string {
  return s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
}

const entry = z
  .string()
  .min(1, 'a connector name is not empty')
  .max(NAME_MAX, `a connector name is at most ${NAME_MAX} characters`)
  .refine((s) => s.trim() === s, 'a connector name has no leading or trailing space')
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the point is to refuse them
  .refine((s) => !/[\u0000-\u001f\u007f]/.test(s), 'a connector name has no control characters');

const unique = <T extends z.ZodType<string[]>>(list: T) =>
  list
    .refine((l) => l.length <= ENTRIES_MAX, `at most ${ENTRIES_MAX} entries`)
    .refine((l) => new Set(l).size === l.length, 'a name appears twice');

const names = unique(z.array(entry));

const denied = z.array(
  entry.refine(
    (s) => !globMatches(s, RESERVED_SERVER),
    `this entry would switch off \`${RESERVED_SERVER}\`, the server the runner places in every pane`,
  ),
);

export const connectorPolicySchema = z
  .strictObject({
    /** Only connectors matching one of these stay on; everything else the box knows goes off. */
    allow: names.optional(),
    /** Connectors matching one of these go off. `[]` turns every connector on. */
    deny: unique(denied).optional(),
  })
  .superRefine((policy, ctx) => {
    if (policy.allow === undefined && policy.deny === undefined) {
      ctx.addIssue({
        code: 'custom',
        message:
          'the policy names neither `allow` nor `deny`; give one of them (`deny: []` turns every connector on)',
      });
    }
    const both = policy.allow?.find((a) => policy.deny?.includes(a));
    if (both !== undefined) {
      ctx.addIssue({
        code: 'custom',
        message: `${JSON.stringify(both)} is in both \`allow\` and \`deny\``,
      });
    }
  });

export type ConnectorPolicy = z.infer<typeof connectorPolicySchema>;

export const CONNECTOR_NAME_UNKNOWN = 'CONNECTOR_NAME_UNKNOWN';
export const CONNECTOR_REPORT_MISSING = 'CONNECTOR_REPORT_MISSING';

interface ConnectorFinding<C extends string> {
  code: C;
  path: string;
  detail: string;
}

/** What each bound box last reported (`devices/connector-reports.ts:connectorReportsOf`). */
export interface BoxConnectors {
  box: string;
  names: readonly string[] | null;
}

function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(
        (prev[j] as number) + 1,
        (cur[j - 1] as number) + 1,
        (prev[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = cur;
  }
  return prev[b.length] as number;
}

function nearestOf(name: string, known: readonly string[]): string {
  const lower = name.toLowerCase();
  const ranked = known
    .map((k) => ({ k, d: k.toLowerCase() === lower ? 0 : editDistance(lower, k.toLowerCase()) }))
    .sort((x, y) => x.d - y.d)[0];
  if (!ranked || ranked.d > Math.max(2, Math.floor(name.length / 6))) return '';
  return ranked.d === 0
    ? ` It differs from \`${ranked.k}\` only by case, and names are matched exactly.`
    : ` Did you mean \`${ranked.k}\`?`;
}

const KNOWN_SHOWN = 60;

function knownSaid(known: readonly string[]): string {
  if (!known.length) return 'the bound boxes reported no connector';
  const shown = known.slice(0, KNOWN_SHOWN).map((k) => `\`${k}\``);
  const more = known.length > KNOWN_SHOWN ? ` and ${known.length - KNOWN_SHOWN} more` : '';
  return `known: ${shown.join(', ')}${more}`;
}

/**
 * Each bound box reports the exact connector names it knows on its heartbeat (ISS-2114). A name or
 * pattern any box reported a match for is known. Once every bound box has reported, one none matches
 * refuses the whole write, as the runner's own `check_known` does; while a box has not, the name
 * cannot be judged, so the write keeps it and says which report is missing.
 */
export function connectorNameCheck(
  policy: ConnectorPolicy | undefined,
  boxes: readonly BoxConnectors[],
): {
  refusals: ConnectorFinding<typeof CONNECTOR_NAME_UNKNOWN>[];
  warnings: ConnectorFinding<typeof CONNECTOR_REPORT_MISSING>[];
} {
  const out = {
    refusals: [] as ConnectorFinding<typeof CONNECTOR_NAME_UNKNOWN>[],
    warnings: [] as ConnectorFinding<typeof CONNECTOR_REPORT_MISSING>[],
  };
  if (!policy) return out;
  const known = [...new Set(boxes.flatMap((b) => b.names ?? []))].sort();
  const silent = boxes.filter((b) => b.names === null).map((b) => `\`${b.box}\``);
  for (const list of ['allow', 'deny'] as const) {
    (policy[list] ?? []).forEach((name, i) => {
      if (known.some((k) => globMatches(name, k))) return;
      const path = `/execution/connectors/${list}/${i}`;
      const near = nearestOf(name, known);
      if (boxes.length && !silent.length) {
        out.refusals.push({
          code: CONNECTOR_NAME_UNKNOWN,
          path,
          detail: `${JSON.stringify(name)} matches no connector any box bound to this project reported (${knownSaid(known)}).${near} Nothing was saved; send the policy again with the name as a box reports it (\`forge-runner connectors\` on the box lists them).`,
        });
        return;
      }
      const why = boxes.length
        ? `${silent.join(', ')} ${silent.length === 1 ? 'has' : 'have'} not reported ${silent.length === 1 ? 'its' : 'their'} connector names yet (a runner reports them on its heartbeat once it runs a build that does), and no box that did reported a match`
        : 'no box is bound to this project, so no box has reported the connector names it knows';
      out.warnings.push({
        code: CONNECTOR_REPORT_MISSING,
        path,
        detail: `${JSON.stringify(name)} could not be checked: ${why}.${near} The write is held as sent; a box refuses a name it does not know before it writes, and until then the connector stays on.`,
      });
    });
  }
  return out;
}

/** The check of one write, reading the boxes' reports once for both its refusals and its warnings. */
export function connectorChecker(projectId: string) {
  let reported: Promise<readonly BoxConnectors[]> | undefined;
  return async (document: { execution: { connectors?: ConnectorPolicy | undefined } }) => {
    reported ??= projectConfigPorts().connectorReportsOf(projectId);
    return connectorNameCheck(document.execution.connectors, await reported);
  };
}
