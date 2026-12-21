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
