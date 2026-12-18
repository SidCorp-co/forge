// What a user-visible outcome must carry to be understood (ISS-1571, VISION: state-never-lies): its
// state AND the reason for it, on the surface a person or the master reads. Three recorded cases,
// each a place an outcome once read without its cause. `judgeExplained` takes the tree as `read(path)`
// (text or null) so a planted fault can be judged without touching the tree.

/** A check-constraint failure must print the constraint's name where the write is tested past the door. */
export const CONSTRAINT_CASES = [
  {
    constraint: 'boxes_held_chk',
    call: 'closeBox(',
    test: 'packages/core/tests/integration/boxes-e2e.test.ts',
    owner: 'packages/core/src/boxes/service.ts',
  },
];

/** A run lent past its project's slots names why on the run read. */
export const LENT = {
  writer: 'packages/core/src/devices/run-slots-read.ts',
  reader: 'packages/core/src/runs/facts.ts',
  contract: 'packages/contracts/src/run-standing.ts',
  key: 'RUN_LENT_METADATA_KEY',
};

/** An issue a release held names it and the reason on the release page. */
export const HELD = {
  contract: 'packages/contracts/src/releases.ts',
  read: 'packages/core/src/release-batch/release-held.ts',
  page: 'packages/web-v2/src/features/releases/components/release-held.tsx',
};

const indexed = (text) => new RegExp(`\\[\\s*${LENT.key}\\s*\\]`).test(text);
const fault = (rule, where, why) => ({ rule, where, why });

export function judgeExplained(read) {
  const faults = [];
  const need = (rule, path) => {
    const text = read(path);
    if (text === null)
      faults.push(fault(rule, path, 'is not there, so the explanation it carried is gone'));
    return text;
  };

  for (const c of CONSTRAINT_CASES) {
    const rule = 'EXPLAIN_CONSTRAINT_UNNAMED';
    need(rule, c.owner);
    const t = need(rule, c.test);
    if (t === null) continue;
    if (!t.includes(c.constraint) || !t.includes(c.call)) {
      faults.push(
        fault(
          rule,
          c.test,
          `has no case that calls ${c.call}…) past the door and names ${c.constraint}: a red there would read the door's 500 and lose Postgres's constraint name`,
        ),
      );
    }
  }

  {
    const rule = 'EXPLAIN_LENT_UNREAD';
    const w = need(rule, LENT.writer);
    const r = need(rule, LENT.reader);
    const k = need(rule, LENT.contract);
    if (w !== null && !indexed(w))
      faults.push(fault(rule, LENT.writer, `no longer writes the lend reason under ${LENT.key}`));
    if (r !== null && !indexed(r))
      faults.push(
        fault(
          rule,
          LENT.reader,
          `does not read ${LENT.key}, so a lent run is served with no word of the lend`,
        ),
      );
    if (k !== null && !/\blent:\s*RunLent\b/.test(k))
      faults.push(fault(rule, LENT.contract, 'the served run carries no `lent` field'));
  }

  {
    const rule = 'EXPLAIN_HELD_UNSHOWN';
    const c = need(rule, HELD.contract);
    const s = need(rule, HELD.read);
    const p = need(rule, HELD.page);
    if (c !== null) {
      const m = c.match(/interface ReleaseHeldIssue\s*{([\s\S]*?)\n}/);
      if (!m) faults.push(fault(rule, HELD.contract, 'declares no ReleaseHeldIssue'));
      else if (!/\breason:\s*string/.test(m[1]))
        faults.push(fault(rule, HELD.contract, 'ReleaseHeldIssue carries no `reason`'));
      if (!/\bheld\??:\s*ReleaseHeldIssue\[\]/.test(c))
        faults.push(fault(rule, HELD.contract, 'ReleaseDetail carries no `held` list'));
    }
    if (s !== null && !/\breason:\s*r\.reason/.test(s))
      faults.push(fault(rule, HELD.read, 'serves a held issue without the refusal that held it'));
    if (p !== null && !(/\.held\b/.test(p) && /\.reason\b/.test(p))) {
      faults.push(
        fault(rule, HELD.page, 'the release page does not render each held issue with its reason'),
      );
    }
  }
  return faults;
}
