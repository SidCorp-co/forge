// The deploy script and the named reads a machine's operator listed (ISS-1960, REQ-126 BC-10): the
// host-script deploy and the `ops-mcp` named commands that Forge replaces. An order names one of them
// by its name; the argv is the operator's, from this agent's config, and never comes from the order.
// A deploy script takes at most one order-supplied value, the version, and only as a whole argv word
// written `{version}`. The process is started as a file and an argument list, never a shell line.

import { AgentRefusal, paramsOf } from './params.mjs';
import { tailChars } from './scrub.mjs';

const TABLE_NAME = /^[a-z0-9][a-z0-9_-]{0,59}$/;
export const VERSION_WORD = '{version}';

/** A config's `scripts` / `reads`, validated: `{ "<name>": { "argv": ["/abs/file", ...] } }`; a script may add `"versioned": true`. */
export function commandTableFault(table, label, allowVersioned) {
  if (table === undefined) return null;
  if (table === null || typeof table !== 'object' || Array.isArray(table) || Object.keys(table).length === 0) {
    return [label, `must list its commands as { "<name>": { "argv": ["/absolute/file", "arg", ...] } } (at least one)`];
  }
  for (const [name, c] of Object.entries(table)) {
    const at = `${label}.${name}`;
    if (!TABLE_NAME.test(name)) return [at, 'a command is named by lower-case letters, digits, dash or underscore (up to 60)'];
    const keys = c && typeof c === 'object' && !Array.isArray(c) ? Object.keys(c) : [];
    if (keys.some((k) => k !== 'argv' && !(allowVersioned && k === 'versioned'))) {
      return [at, `takes ${allowVersioned ? '"argv" and "versioned"' : '"argv"'} only`];
    }
    const argv = c?.argv;
    if (!Array.isArray(argv) || argv.length === 0 || argv.length > 40 || !argv.every((w) => typeof w === 'string' && w.length > 0 && w.length <= 500 && !w.includes('\0'))) {
      return [`${at}.argv`, 'must be a list of 1 to 40 non-empty words, the first the absolute path of the file to run'];
    }
    if (!argv[0].startsWith('/')) return [`${at}.argv`, 'must start with the absolute path of the file to run (nothing is looked up on a PATH)'];
    // A read takes no order value, so a brace in its argv is literal text (a docker --format
    // '{{.State.Health.Status}}', a varnishncsa -F '%{Varnish:hitmiss}x'); only a script has a placeholder.
    // `{version}` itself stays refused there: a read never fills it, so it would run as written.
    if (!allowVersioned) {
      if (argv.some((w) => w.includes(VERSION_WORD))) return [`${at}.argv`, `a read takes no ${VERSION_WORD}; only a deploy script is versioned`];
      continue;
    }
    const slots = argv.filter((w) => w.includes('{') || w.includes('}'));
    if (slots.some((w) => w !== VERSION_WORD)) return [`${at}.argv`, `takes no placeholder but the whole word ${VERSION_WORD}`];
    if (slots.length > 0 && !(allowVersioned && c.versioned === true)) {
      return [`${at}.argv`, `names ${VERSION_WORD}, so the command is declared "versioned": true`];
    }
    if (slots.length > 1) return [`${at}.argv`, `names ${VERSION_WORD} once`];
    if (c.versioned !== undefined && typeof c.versioned !== 'boolean') return [`${at}.versioned`, 'must be true or false'];
  }
  return null;
}

const held = (ctx, kind, name) => {
  const table = ctx.server[kind];
  if (!table) {
    throw new AgentRefusal(
      'AGENT_COMMAND_NOT_HELD',
      `${ctx.server.service ?? ctx.server.name} lists no ${kind} in this agent's config, so there is nothing to run for "${name}"`,
    );
  }
  const c = table[name];
  if (!c) {
    throw new AgentRefusal(
      'AGENT_COMMAND_NOT_HELD',
      `"${name}" is not one of the ${kind} this agent was configured to run on ${ctx.server.service ?? ctx.server.name} (${Object.keys(table).join(', ')})`,
    );
  }
  return c;
};

/** A deploy by the operator's script: `script` names it, `version` fills its `{version}` word. */
export async function scriptDeploy(ctx, run) {
  const p = paramsOf('deploy', ctx.params, { script: ['name', true], version: ['version', false] });
  const c = held(ctx, 'scripts', p.script);
  if (c.versioned === true && !p.version) {
    throw new AgentRefusal('AGENT_PARAM_INVALID', `deploy script ${p.script} takes a version; order it with "version"`);
  }
  if (c.versioned !== true && p.version) {
    throw new AgentRefusal('AGENT_PARAM_INVALID', `deploy script ${p.script} takes no version; leave out "version"`);
  }
  const argv = c.argv.map((w) => (w === VERSION_WORD ? p.version : w));
  const r = await run(argv[0], argv.slice(1), { timeoutMs: 900_000 });
  const out = tailChars(`${r.stdout}${r.stderr}`.trim() || '(no output)', 3500);
  const named = `${p.script}${p.version ? ` at ${p.version}` : ''}`;
  return {
    ok: r.code === 0 && !r.timedOut,
    result: r.code === 0 && !r.timedOut ? `deploy script ${named} exited 0: ${out}` : `AGENT_SCRIPT_FAILED: deploy script ${named} exited ${r.code}${r.timedOut ? ' (timed out)' : ''}: ${out}`,
  };
}

/** A named read: runs the operator's argv under `name` and returns what it printed. */
export async function namedRead(ctx, run) {
  const p = paramsOf('read', ctx.params, { name: ['name', true] });
  const c = held(ctx, 'reads', p.name);
  const r = await run(c.argv[0], c.argv.slice(1), { timeoutMs: 60_000 });
  const out = tailChars(`${r.stdout}${r.stderr}`.trim() || '(no output)', 3800);
  return {
    ok: r.code === 0 && !r.timedOut,
    result: r.code === 0 && !r.timedOut ? out : `AGENT_READ_FAILED: ${p.name} exited ${r.code}${r.timedOut ? ' (timed out)' : ''}: ${out}`,
  };
}
