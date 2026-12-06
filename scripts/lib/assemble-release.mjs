#!/usr/bin/env node
// The step of scripts/cut-release.sh that writes a version section: every fragment under
// changelog.d/ becomes a bullet under its `###` section, the section goes above the newest released
// one, and the fragments are deleted so the release commit carries the move in one diff.

import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { FRAGMENT_DIR, fragmentFiles, readFragment, SECTIONS } from './changelog-fragments.mjs';

const RELEASED = /^## \[/m;

/**
 * One fragment as its bullet: an entry that offers a tour closes with it as an HTML comment that
 * renders as nothing. No reader of it remains, since What's new shows the release the instance
 * serves rather than this record.
 */
function bullet(f) {
  return f.tour ? `- ${f.entry} <!-- tour: ${f.tour} -->` : `- ${f.entry}`;
}

/**
 * `record` without its `## [version]` section, and that section's bullets by `###` heading: a version
 * a refused cut left on the branch with no tag, which the next cut takes in (ISS-1649). A line it
 * cannot carry over (prose under a heading, an unknown heading) refuses by name rather than drop it.
 */
function takeSection(record, version) {
  const lines = record.split('\n');
  const start = lines.findIndex((l) => l.startsWith(`## [${version}]`));
  if (start === -1) throw new Error(`the record holds no [${version}] section to take in`);
  const next = lines.findIndex((l, i) => i > start && /^## \[/.test(l));
  const end = next === -1 ? lines.length : next;
  const taken = new Map();
  let heading = null;
  for (const line of lines.slice(start + 1, end)) {
    const h = /^### (.+)$/.exec(line);
    if (h) {
      heading = h[1].trim();
      if (!SECTIONS.includes(heading)) {
        throw new Error(`[${version}] has a section \`${heading}\`, which no release lists`);
      }
    } else if (heading !== null && line.startsWith('- ')) {
      taken.set(heading, [...(taken.get(heading) ?? []), line]);
    } else if (heading !== null && line.trim() !== '') {
      throw new Error(`[${version}] carries a line that is not a bullet under ${heading}: ${line}`);
    }
  }
  return { record: [...lines.slice(0, start), ...lines.slice(end)].join('\n'), taken };
}

/**
 * The record with a `## [version] - date` section built from `fragments` (`{ file, text }` each),
 * and, where `untagged` names a version the record carries, that section's entries taken into it
 * ahead of the fragments' and its heading removed. Refuses by name a fragment that is not one, an
 * empty release, and a record still carrying `## [Unreleased]` — its entries would be left behind
 * under a heading nothing promotes any more.
 */
export function assembleRelease(record, fragments, version, date, headline, untagged = null) {
  if (/^## \[Unreleased\]/m.test(record)) {
    throw new Error(
      `the record still carries \`## [Unreleased]\`; move its entries to ${FRAGMENT_DIR}/<name>.<section>.md and delete the heading`,
    );
  }
  if (fragments.length === 0)
    throw new Error(`no fragments under ${FRAGMENT_DIR}/ — nothing to release`);
  const read = fragments.map(({ file, text }) => ({ file, ...readFragment(file, text) }));
  const bad = read.filter((f) => f.problems.length > 0);
  if (bad.length > 0) {
    throw new Error(
      bad.map((f) => `${FRAGMENT_DIR}/${f.file} ${f.problems.join('; ')}`).join('\n'),
    );
  }
  const took = untagged ? takeSection(record, untagged) : { record, taken: new Map() };
  const blocks = SECTIONS.map((section) => {
    const entries = read
      .filter((f) => f.section === section)
      .sort((a, b) => a.file.localeCompare(b.file))
      .map((f) => bullet(f));
    const all = [...(took.taken.get(section) ?? []), ...entries];
    return all.length > 0 ? `### ${section}\n\n${all.join('\n')}\n\n` : '';
  }).join('');
  const section = `## [${version}] - ${date}\n\n${headline}\n\n${blocks}`;
  const rest = took.record;
  const at = rest.search(RELEASED);
  if (at === -1) return `${rest.replace(/\n*$/, '\n\n')}${section.replace(/\n+$/, '\n')}`;
  return `${rest.slice(0, at)}${section}${rest.slice(at)}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [path, dir, version, date, headline, untagged] = process.argv.slice(2);
  if (!path || !dir || !version || !date || !headline) {
    console.error(
      'assemble-release: usage: assemble-release.mjs <record> <fragment-dir> <version> <date> <headline> [<untagged version to take in>]',
    );
    process.exit(2);
  }
  // A folder under the fragment directory holds no fragment: it is left where it is, and
  // cut-release.sh refuses the commit that would ship it (RELEASE_FRAGMENT_UNFOLDED).
  let files = [];
  try {
    files = fragmentFiles(
      readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isFile())
        .map((d) => d.name),
    ).sort();
  } catch {
    files = [];
  }
  const fragments = files.map((file) => ({ file, text: readFileSync(join(dir, file), 'utf8') }));
  try {
    writeFileSync(
      path,
      assembleRelease(
        readFileSync(path, 'utf8'),
        fragments,
        version,
        date,
        headline,
        untagged || null,
      ),
    );
  } catch (err) {
    console.error(`assemble-release: ${err.message}`);
    process.exit(1);
  }
  for (const file of files) rmSync(join(dir, file));
  console.log(`${files.length}`);
}
