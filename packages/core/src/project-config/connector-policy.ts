import { z } from 'zod';

/**
 * Which MCP connectors a session on a runner box carries, as the project declares it
 * (`execution.connectors`, REQ-142). The project's policy replaces the runner's whole; the runner
 * holds its own default and reads this at every pane placement, so a change here reaches the next
 * placed pane with no core release. Core can check the SHAPE only: which connector names exist is
 * a fact of each box (the claude.ai connectors its account exposes, the plugins installed on it),
 * and the runner refuses a name its box does not know, by name, before it writes anything. The
 * shape rules below are the same ones `runner-platform/src/connector_policy.rs:check_shape` holds.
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

/**
 * The claude.ai connectors the owner's lists name (REQ-142 BC-4), the one set core can know: the
 * account's own list is served to each box over the network, so core cannot read a box's. A test
 * holds this equal to `runner-platform/src/connector_policy.rs:owner_named`.
 */
export const OWNER_NAMED_CONNECTORS: readonly string[] = [
  'claude.ai SidHub Task',
  'claude.ai Gmail',
  'claude.ai Google Drive',
  'claude.ai Google Docs',
  'claude.ai Google Sheets',
  'claude.ai Figma',
  'claude.ai Shopify',
  'claude.ai WordPress.com',
  'claude.ai HyperFrames by HeyGen',
  'claude.ai ElevenLabs',
  'claude.ai Higgsfield AI',
  'claude.ai Asana',
  'claude.ai Atlassian',
  'claude.ai Box',
  'claude.ai Canva',
  'claude.ai DodgePrint',
  'claude.ai HubSpot',
  'claude.ai Intercom',
  'claude.ai Linear',
  'claude.ai Notion',
  'claude.ai Slack',
  'claude.ai Supabase',
  'claude.ai monday.com',
  'claude.ai Claude Data',
  'claude.ai Claude Docs',
  'claude.ai Claude Dashboards',
  'claude.ai Meetings',
];

export const CONNECTOR_NAME_UNKNOWN = 'CONNECTOR_NAME_UNKNOWN';

export interface ConnectorNameWarning {
  code: typeof CONNECTOR_NAME_UNKNOWN;
  path: string;
  detail: string;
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

/**
 * A name the policy carries that matches no connector core knows. A warning and never a refusal:
 * core knows only the owner's named connectors, a box may know more (plugin servers, connectors
 * its account added), and the runner refuses a name its own box does not know, by name, before it
 * writes. So a pattern, a `plugin:` name and a name matching a known one by glob stay quiet; the
 * rest are named with the nearest known name, so a misspelling reads as one at the write that holds it.
 */
export function connectorNameWarnings(policy: ConnectorPolicy | undefined): ConnectorNameWarning[] {
  if (!policy) return [];
  const out: ConnectorNameWarning[] = [];
  for (const list of ['allow', 'deny'] as const) {
    (policy[list] ?? []).forEach((name, i) => {
      if (name.startsWith('plugin:')) return;
      if (OWNER_NAMED_CONNECTORS.some((k) => globMatches(name, k))) return;
      if (name.includes('*')) return;
      const lower = name.toLowerCase();
      const ranked = OWNER_NAMED_CONNECTORS.map((k) => ({
        k,
        d: k.toLowerCase() === lower ? 0 : editDistance(lower, k.toLowerCase()),
      })).sort((x, y) => x.d - y.d)[0];
      const near =
        ranked && ranked.d <= Math.max(2, Math.floor(name.length / 6))
          ? ranked.d === 0
            ? ` It differs from \`${ranked.k}\` only by case, and names are matched exactly.`
            : ` Did you mean \`${ranked.k}\`?`
          : '';
      out.push({
        code: CONNECTOR_NAME_UNKNOWN,
        path: `/execution/connectors/${list}/${i}`,
        detail: `${JSON.stringify(name)} matches no connector Forge knows (a claude.ai connector is \`claude.ai <Name>\`, a plugin's is \`plugin:<plugin>:<server>\`).${near} The write is held as sent; a runner box refuses a name it does not know, by name, before it writes, and until then the connector stays on.`,
      });
    });
  }
  return out;
}
