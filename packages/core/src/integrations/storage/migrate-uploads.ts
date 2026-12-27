// Copies what rows reference from UPLOADS_DIR to the bucket; rerun after the driver switch, then `--check-retirement`.
import { resolve } from 'node:path';
import { closeDb } from '../../db/client.js';
import { env } from '../../lib/env.js';
import { S3Storage, s3SettingsFrom } from './s3.js';
import { checkRetirement, migrateUploads, migrationSummary } from './upload-migration.js';
import { uploadReferences } from './upload-references.js';

const FLAGS = ['--list-dropped', '--check-retirement'];

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const unknown = args.filter((a) => !FLAGS.includes(a));
  if (unknown.length > 0) {
    console.error(
      `migrate-uploads takes only ${FLAGS.join(', ')}; it was given ${unknown.join(' ')}`,
    );
    process.exitCode = 1;
    return;
  }
  const root = resolve(env.UPLOADS_DIR);
  try {
    const target = new S3Storage(s3SettingsFrom(env), root);
    if (args.includes('--check-retirement')) {
      const { checked, unreadable } = await checkRetirement(root, target, await uploadReferences());
      for (const line of unreadable) console.error(line);
      console.log(
        unreadable.length === 0
          ? `all ${checked} stored paths are readable from ${target.describe()}: the old storage may be retired`
          : `UPLOAD_RETIREMENT_BLOCKED: ${unreadable.length} of ${checked} stored paths are not readable from ${target.describe()}; keep ${root}`,
      );
      if (unreadable.length > 0) process.exitCode = 1;
      return;
    }
    const report = await migrateUploads(root, target, uploadReferences);
    if (args.includes('--list-dropped')) {
      for (const key of report.dropped.keys) console.log(`dropped ${key}`);
    }
    console.log(migrationSummary(report, root, target));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  } finally {
    await closeDb();
  }
}

await main();
