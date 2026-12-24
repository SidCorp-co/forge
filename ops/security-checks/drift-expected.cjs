'use strict';
// Prints, as JSON, the functions, triggers, policies and roles the migrations leave standing
// (the db-drift check's params.expected). Usage: node drift-expected.cjs packages/core/drizzle/migrations > expected.json
const fs = require('node:fs');
const path = require('node:path');
const { expectedFromMigrations } = require('./security-checks.cjs');

const dir = process.argv[2];
if (!dir) {
  process.stderr.write('usage: node drift-expected.cjs <migrations dir>\n');
  process.exit(2);
}
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).map((name) => ({ name, sql: fs.readFileSync(path.join(dir, name), 'utf8') }));
if (files.length === 0) {
  process.stderr.write(`drift-expected: no .sql file in ${dir}\n`);
  process.exit(1);
}
process.stdout.write(`${JSON.stringify(expectedFromMigrations(files))}\n`);
