// What a run declared over a requirement rather than an issue is, and when it is refused (ISS-735).

import { RefusalError } from '../lib/refusal.js';
import { devicesPorts } from './ports.js';

export const RUN_SUBJECTS_SAID =
  'a run is declared over at least one issue (`issueKeys`, `--issue`), over the requirements it works or judges (`requirements`, `--requirement REQ-n --role <role>`), or over the room request it answers (`request`, `--request <heard message id>`) for a deliverable that changes no code or config';

/**
 * A run over requirements rather than issues (ISS-735, ISS-2094): it takes no issue, so it holds
 * no lease and moves no step; it must name its role, no issue beside them, and only requirements
 * its project holds. Refused by name otherwise. Answers the keys, none for a run over issues.
 */
export async function requirementSubject(args: {
  projectId: string;
  issueKeys: string[];
  requirement?: string;
  requirements?: string[];
  request?: string;
  role?: string;
}): Promise<string[]> {
  const asked = args.requirements ?? (args.requirement === undefined ? [] : [args.requirement]);
  if (asked.length === 0) {
    if (args.issueKeys.length === 0 && args.request === undefined) {
      throw refused(
        'RUN_SESSION_REFUSED',
        '/issueKeys',
        `${RUN_SUBJECTS_SAID}. Product debt no open issue covers is handed over as the Product debt section of \`forge-runner api guides/room-agent-record.md\` says: stale designs under one design-only issue, links and drafts one run over the requirements it works, naming its role. Nothing was recorded`,
      );
    }
    return [];
  }
  const keys = [...new Set(asked.map((k) => k.toUpperCase()))];
  const named = keys.join(', ');
  if (args.requirement !== undefined && args.requirements !== undefined) {
    throw refused(
      'RUN_REQUIREMENT_MISDECLARED',
      '/requirement',
      'name the requirements once, in `requirements`; `requirement` carries one key from an older box',
    );
  }
  if (args.issueKeys.length > 0 || args.role === undefined) {
    throw refused(
      'RUN_REQUIREMENT_MISDECLARED',
      '/requirements',
      `a run over ${named} takes no issue and names the role that does its work (\`--role\`; \`qa\` or \`reviewer\` to judge them). Declared with role ${args.role ?? 'none'} and ${args.issueKeys.length} issue(s)`,
    );
  }
  const unknown: string[] = [];
  for (const key of keys) {
    if (!(await devicesPorts().requirementIdOf(args.projectId, key))) unknown.push(key);
  }
  if (unknown.length > 0) {
    throw refused(
      'RUN_REQUIREMENT_UNKNOWN',
      '/requirements',
      `this project holds no ${unknown.join(', ')}, so no run can work it. Nothing was recorded`,
    );
  }
  return keys;
}

function refused(code: string, path: string, detail: string): RefusalError {
  return new RefusalError([{ code, path, detail }], 'RUN_SESSION_REFUSED');
}
