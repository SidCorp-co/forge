// Whether a script module is the program node was started with, decided on real paths. A
// `file://${process.argv[1]}` comparison is false when the script is reached through a symlink
// (node resolves `import.meta.url` to the real file, argv keeps the link), so the script did
// nothing and exited 0.

import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const real = (path) => {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
};

/** Whether the module at `metaUrl` (its `import.meta.url`) is the entry script `argv1` names. */
export function runsDirectly(metaUrl, argv1 = process.argv[1]) {
  if (!argv1) return false;
  const entry = real(argv1);
  return entry !== null && entry === real(fileURLToPath(metaUrl));
}
