// @vitest-environment node
// The Issues table's layout at 390×844 and 1440 (ISS-2291 c32, c33): jsdom lays nothing out, so
// witness/issues-table.witness.tsx draws it in headless Chrome and fails naming the row and what is
// wrong. It reads only the web package and its own fresh profile. A box without Chrome fails here.
// @gate-input whole-tree
// @direct-test-of packages/web-v2/src/features/issues/components/issue-row-actions.tsx
// @direct-test-of packages/web-v2/src/features/issues/components/list/issues-table.tsx
// @direct-test-of packages/web-v2/src/features/issues/components/issues-toolbar.tsx
// @direct-test-of packages/web-v2/witness/issues-table.witness.tsx

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const WEB = resolve(import.meta.dirname, "../..");
const out = mkdtempSync(join(tmpdir(), "issues-table-"));
afterAll(() => rmSync(out, { recursive: true, force: true }));

describe("the Issues table as drawn", () => {
  it("gives a phone's title its own line and keeps every status label whole at desktop", () => {
    const run = spawnSync(process.execPath, ["witness/run.mjs", "witness/issues-table.witness.tsx", "--out", out], {
      cwd: WEB,
      encoding: "utf8",
      timeout: 240_000,
      // vitest's NODE_ENV=test would build the page on React's dev runtime, which the bundle does not carry
      env: { ...process.env, NODE_ENV: "production" },
    });
    expect(run.status, `${run.stdout}${run.stderr}`).toBe(0);
  }, 260_000);
});
