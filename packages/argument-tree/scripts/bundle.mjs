// The toolset as ONE self-contained ES module a release carries (ISS-2400, REQ-144 BC-5):
// `dist/argument-tree-<version>.mjs`, zod and the contracts inside it, and its sha256 beside it in
// `sha256sum -c` form. Node's own modules (`node:sqlite`, `node:crypto`) are the only imports left.

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'rolldown';

const root = fileURLToPath(new URL('..', import.meta.url));

/** Builds into `outdir` and answers what it wrote; the release version is the package's own. */
export async function bundle(outdir = join(root, 'dist')) {
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const file = `argument-tree-${version}.mjs`;
  const out = await build({
    input: join(root, 'src/index.ts'),
    platform: 'node',
    external: [/^node:/],
    resolve: {
      alias: { '@forge/contracts': join(root, '../contracts/src') },
      extensionAlias: { '.js': ['.ts', '.js'] },
    },
    logLevel: 'warn',
    write: false,
    output: {
      format: 'esm',
      codeSplitting: false,
      banner: `// @forge/argument-tree ${version}, built by packages/argument-tree/scripts/bundle.mjs`,
    },
  });
  const chunks = out.output.filter((o) => o.type === 'chunk');
  if (chunks.length !== 1) throw new Error(`argument-tree bundle: ${chunks.length} chunks where one file ships`);
  const code = chunks[0].code;
  const sha256 = createHash('sha256').update(code).digest('hex');
  mkdirSync(outdir, { recursive: true });
  writeFileSync(join(outdir, file), code);
  writeFileSync(join(outdir, `${file}.sha256`), `${sha256}  ${file}\n`);
  return { version, file, path: join(outdir, file), sha256 };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const made = await bundle(process.argv[2]);
  console.log(`${made.file} ${made.sha256}`);
}
