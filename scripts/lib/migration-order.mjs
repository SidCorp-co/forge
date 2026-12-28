/**
 * Whether one tree's migrations can be applied alongside every other open branch's: a property of
 * the SET, not of any one journal. Origin and rules: `scripts/README.md`.
 */

const DAY = 86_400_000;

/** @typedef {{ idx: number, when: number, tag: string }} Entry */
/** @typedef {{ branch: string, entries: Entry[] }} Branch */

/** The highest `when` in `entries`, or `-Infinity` where there are none. */
export function floorOf(entries) {
  return entries.reduce((max, e) => (e.when > max ? e.when : max), Number.NEGATIVE_INFINITY);
}

/**
 * A drizzle journal read from `text`: `{ doc }`, or `{ problem }` naming `where` and what is wrong.
 */
export function readJournal(text, where) {
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (err) {
    return { problem: `the journal at ${where} is not readable JSON: ${err.message}` };
  }
  if (!Array.isArray(doc?.entries)) {
    return { problem: `the journal at ${where} carries no \`entries\` array` };
  }
  for (const e of doc.entries) {
    if (typeof e?.idx !== 'number' || typeof e?.when !== 'number' || typeof e?.tag !== 'string') {
      return {
        problem: `the journal at ${where} holds an entry without idx, when and tag: ${JSON.stringify(e)}`,
      };
    }
  }
  return { doc };
}

/** The entries of `branch` that the base branch does not already carry, in index order. */
export function newEntries(branch, base) {
  const landed = new Set(base.map((e) => e.tag));
  return branch.filter((e) => !landed.has(e.tag)).sort((a, b) => a.idx - b.idx);
}

/** The `when` range a branch occupies, as `[lowest, highest]`. */
function rangeOf(entries) {
  return [Math.min(...entries.map((e) => e.when)), Math.max(...entries.map((e) => e.when))];
}

/** The same journal entry: a branch cut from another holds it unchanged. */
function sameEntry(a, b) {
  return a.tag === b.tag && a.idx === b.idx && a.when === b.when;
}

function name(entry) {
  return `${entry.tag} (idx ${entry.idx}, when ${entry.when})`;
}

/**
 * Refusals against this tree's own entries, never filtered by the floor: a below-floor entry of
 * ours is the damage this check exists to refuse, so dropping it before measuring would be the
 * check deleting its own subject.
 */
function floorRefusals(self, floor, nextWhen, baseRef) {
  return self.entries
    .filter((e) => e.when <= floor)
    .map((e) => ({
      rule: 'below-floor',
      message:
        `${name(e)} on ${self.branch} does not clear ${baseRef}, whose highest when is ${floor}.\n` +
        '  drizzle reads that number once and applies only entries above it, so this migration\n' +
        `  would be skipped silently and for ever. Take when ${nextWhen}.`,
    }));
}

/** Refusals between two branches' live entries. Used both ways, so nothing here says "yours". */
export function betweenBranches(self, sibling) {
  const refusals = [];
  const shared = [];
  for (const mine of self.entries) {
    for (const theirs of sibling.entries) {
      // a branch stacked on another carries the other's entry itself: one migration, landing once
      if (sameEntry(mine, theirs)) continue;
      if (mine.when === theirs.when) {
        shared.push([mine, theirs]);
        refusals.push({
          rule: 'duplicate-when',
          message:
            `${self.branch} and ${sibling.branch} both hold when ${mine.when} — ` +
            `${mine.tag} and ${theirs.tag}.\n` +
            '  Whichever merges second is below the high-water the first one set, and is skipped.',
        });
      }
      if (mine.idx === theirs.idx) {
        refusals.push({
          rule: 'duplicate-idx',
          message:
            `${self.branch} and ${sibling.branch} both hold index ${mine.idx} — ` +
            `${mine.tag} and ${theirs.tag}.`,
        });
      }
      const inverted =
        (mine.idx > theirs.idx && mine.when < theirs.when) ||
        (mine.idx < theirs.idx && mine.when > theirs.when);
      if (inverted) {
        refusals.push({
          rule: 'inverted',
          message:
            `${name(mine)} on ${self.branch} and ${name(theirs)} on ${sibling.branch} disagree:\n` +
            '  one sits above the other by index and below it by when, so the merged journal is\n' +
            '  not monotonic and the lower when is skipped whichever branch lands first.',
        });
      }
    }
  }

  const mineOwn = self.entries.filter((m) => !sibling.entries.some((t) => sameEntry(m, t)));
  const theirOwn = sibling.entries.filter((t) => !self.entries.some((m) => sameEntry(m, t)));
  if (mineOwn.length === 0 || theirOwn.length === 0) return refusals;
  const [mineLow, mineHigh] = rangeOf(mineOwn);
  const [theirLow, theirHigh] = rangeOf(theirOwn);
  const overlaps = mineLow <= theirHigh && theirLow <= mineHigh;
  // `duplicate-when` already named a shared `when`; reporting the straddle too double-charges it.
  const onlyShared = shared.length > 0 && mineLow === mineHigh && theirLow === theirHigh;
  if (overlaps && !onlyShared) {
    refusals.push({
      rule: 'interleaved',
      message:
        `${self.branch} occupies when ${mineLow}..${mineHigh} and ${sibling.branch} occupies ` +
        `${theirLow}..${theirHigh}, which straddle.\n` +
        `    ${self.branch}: ${self.entries.map(name).join(', ')}\n` +
        `    ${sibling.branch}: ${sibling.entries.map(name).join(', ')}\n` +
        '  A branch merges whole, so whichever lands first raises the high-water past the\n' +
        "  other's remainder. No order of these two branches applies both.",
    });
  }
  return refusals;
}

/**
 * Judge one tree's new migrations against the open set. Siblings at or below the base branch's
 * floor are STRANDED: counted against nobody. `baseRef` names that branch in the refusal. `held`
 * (`readLocalSet`) raises `next` alone and never a verdict.
 * @param {{ base: Entry[], baseRef: string, self: Branch, siblings: Branch[], held?: Branch[] }} set
 */
export function checkSet({ base, baseRef, self, siblings, held = [] }) {
  const floor = floorOf(base);
  const stranded = [];
  const live = [];
  for (const sibling of siblings) {
    const below = sibling.entries.filter((e) => e.when <= floor);
    const above = sibling.entries.filter((e) => e.when > floor);
    if (below.length > 0) stranded.push({ branch: sibling.branch, entries: below, floor });
    if (above.length > 0) live.push({ branch: sibling.branch, entries: above });
  }

  const everything = [
    ...base,
    ...self.entries,
    ...live.flatMap((b) => b.entries),
    ...held.flatMap((b) => b.entries),
  ];
  const next = {
    when: floorOf(everything) + DAY,
    idx: everything.reduce((max, e) => (e.idx > max ? e.idx : max), -1) + 1,
  };

  const refusals = floorRefusals(self, floor, next.when, baseRef);
  if (self.entries.length > 0) {
    for (const sibling of live) refusals.push(...betweenBranches(self, sibling));
  }

  // What such a pair costs is the claim: a set holding one has no whole merge order, so none is
  // printed.
  const betweenSiblings = [];
  for (let i = 0; i < live.length; i++) {
    for (let j = i + 1; j < live.length; j++) {
      betweenSiblings.push(...betweenBranches(live[i], live[j]));
    }
  }

  const landing = self.entries.length > 0 ? [self, ...live] : live;
  const ordered = landing
    .map((b) => ({ branch: b.branch, entries: [...b.entries].sort((x, y) => x.when - y.when) }))
    .sort((a, b) => a.entries[0].when - b.entries[0].when);
  const order = betweenSiblings.length > 0 ? [] : ordered;
  const ahead = order.findIndex((b) => b.branch === self.branch);
  const strandedByUs = ahead > 0 ? order.slice(0, ahead) : [];

  return { floor, refusals, betweenSiblings, stranded, order, next, strandedByUs };
}

/**
 * Every open remote branch's entries above the base's journal; `null` where the remote could not be
 * read, a `hole` where one branch's ancestry, tree or journal would not — an unknown, never an absence, which
 * is why absence is read off `ls-tree` and not `cat-file -e`. `afterFetch` re-reads the base.
 * `baseRef` is the ref skipped as the base itself, and the one a branch already landed is judged
 * against.
 */
export function readOpenSet({ git, isAncestor, journal, baseRef, isOurs, parse, afterFetch }) {
  if (typeof isAncestor !== 'function')
    throw new TypeError('readOpenSet needs isAncestor, answering true, false or null for unknown');
  const fetched = git([
    'fetch',
    '--no-tags',
    '--prune',
    'origin',
    '+refs/heads/*:refs/remotes/origin/*',
  ]);
  if (fetched === null) return null;
  // A symbolic ref is skipped: `refs/remotes/origin/HEAD` is an alias of a branch read under its own
  // name, and git abbreviates it to `origin`, so a name test for `origin/HEAD` never matched it.
  const refs = git([
    'for-each-ref',
    '--format=%(refname:short)%09%(symref)',
    'refs/remotes/origin',
  ]);
  if (refs === null) return null;
  const base = afterFetch();
  const open = [];
  for (const line of refs.split('\n').filter(Boolean)) {
    const [ref, symref] = line.split('\t');
    if (symref || ref === baseRef || isOurs(ref)) continue;
    const landed = isAncestor(ref, baseRef);
    if (landed === null) return { hole: { ref, kind: 'ancestry' } };
    if (landed) continue;
    const listed = git(['ls-tree', '--name-only', ref, '--', journal]);
    if (listed === null) return { hole: { ref, kind: 'tree' } };
    if (listed === '') continue;
    const text = git(['show', `${ref}:${journal}`]);
    if (text === null) return { hole: { ref, kind: 'journal' } };
    const entries = newEntries(parse(text, `${ref}:${journal}`), base);
    if (entries.length > 0) open.push({ branch: ref, entries });
  }
  return { open };
}

/** The blobs of `--batch` output, by object id: `<oid> blob <size>\n<bytes>\n` each. */
function blobsOf(out) {
  const blobs = new Map();
  let at = 0;
  while (at < out.length) {
    const eol = out.indexOf(10, at);
    if (eol < 0) break;
    const [oid, type, size] = out.subarray(at, eol).toString('utf8').split(' ');
    if (type !== 'blob') {
      at = eol + 1;
      continue;
    }
    const end = eol + 1 + Number(size);
    blobs.set(oid, out.subarray(eol + 1, end).toString('utf8'));
    at = end + 1;
  }
  return blobs;
}

/**
 * Migrations local trees hold above the base that the open set cannot see: each local branch not
 * merged into `baseRef`, and each worktree's journal as it stands on disk, committed or not (debt
 * 2b1fc2bb: two local trees took one number while a third held higher ones unpushed). They raise the
 * next-free number and nothing else: an unpushed tree is no open branch, but a number it holds is not
 * free. `held` names each tree by branch or path; `unread` names one whose journal would not read.
 * `git(args, input?)` answers stdout (a Buffer where `input` is given) or null; `readFile` answers
 * text or null; `self` is this tree's path, already counted.
 */
export function readLocalSet({ git, readFile, journal, baseRef, base, self }) {
  const held = [];
  const unread = [];
  const take = (where, text) => {
    const read = text === null ? { problem: 'unreadable' } : readJournal(text, where);
    if (read.problem) {
      unread.push(where);
      return;
    }
    const entries = newEntries(read.doc.entries, base);
    if (entries.length > 0) held.push({ branch: where, entries });
  };

  const listed = git([
    'for-each-ref',
    `--no-merged=${baseRef}`,
    '--format=%(refname:short)',
    'refs/heads',
  ]);
  if (listed === null) unread.push('local branches');
  const names = (listed ?? '').split('\n').filter(Boolean);
  if (names.length > 0) {
    // Hundreds of local branches share a few dozen journals: one read per distinct blob.
    const checked = git(
      ['cat-file', '--batch-check'],
      names.map((n) => `${n}:${journal}\n`).join(''),
    );
    const oids = checked === null ? null : checked.toString('utf8').split('\n');
    const byOid = new Map();
    for (const [i, n] of names.entries()) {
      const [oid, type] = (oids?.[i] ?? '').split(' ');
      if (oids === null) unread.push(n);
      else if (type === 'blob') byOid.set(oid, [...(byOid.get(oid) ?? []), n]);
    }
    if (byOid.size > 0) {
      const out = git(['cat-file', '--batch'], [...byOid.keys()].map((o) => `${o}\n`).join(''));
      const blobs = out === null ? new Map() : blobsOf(out);
      for (const [oid, [first, ...more]] of byOid)
        take(more.length > 0 ? `${first} (+${more.length})` : first, blobs.get(oid) ?? null);
    }
  }

  const worktrees = git(['worktree', 'list', '--porcelain']);
  if (worktrees === null) unread.push('worktrees');
  for (const block of (worktrees ?? '').split('\n\n')) {
    const fields = new Map(
      block
        .split('\n')
        .filter(Boolean)
        .map((l) => [l.split(' ')[0], l.slice(l.indexOf(' ') + 1)]),
    );
    const path = fields.get('worktree');
    if (!path || path === self || fields.has('bare')) continue;
    const head = fields.get('HEAD');
    const text =
      readFile(`${path}/${journal}`) ?? (head ? git(['show', `${head}:${journal}`]) : null);
    take(path, text);
  }
  return { held, unread };
}
