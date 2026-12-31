// @direct-test-of packages/core/drizzle/migrations/0768_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql
// @direct-test-of packages/core/src/support/sheet-cards.ts
// @direct-test-of packages/core/src/guides/registry.ts
// @direct-test-of packages/runner/crates/forge-runner/src/cmd/sheet.rs
// ISS-1575 (SidCRM room, sid-growth, 2026-12-04 07:36Z and 07:57Z): a member linked the Feedback CRM sheet
// and the agent answered that it could not open it and asked her to paste each row. The room guide, the
// sheet card and the google-sheets guide say what to do instead: read it, or say in ONE line the address
// to share it with, and never ask for the rows.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { guideAsRead, guideWithCards } from '../../tests/helpers/room-agent-guide.fixture.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });
const prose = (slug: string) => {
  const guide = guideAsRead(slug);
  return (guide ? guideWithCards(guide) : '').split(/\s+/).join(' ');
};

describe('a room agent is taught to read a linked sheet and never to ask for its rows', () => {
  it('the room guide and the sheet card say read it, name the share-with address in one line, and never ask to paste', () => {
    const room = prose('room-agent');
    for (const said of [
      'A message that links a Google Sheet is read with support.sheet { thread, link } before you answer about it',
      'the refusal names its address: say in one line that sharing the sheet with that address at Viewer lets you read it',
      'never ask the person to paste, copy or export the rows',
      '### `support.sheet`',
      'Asking a person to paste the rows of a sheet they linked',
      'Unshared is one line with the address to share it with. Never ask a person to paste, copy, export or screenshot the rows',
    ]) {
      expect(room, said).toContain(said);
    }
  });

  it('the google-sheets guide names the refusal of an unshared sheet and says nothing changes a sheet', () => {
    const guide = prose('google-sheets');
    for (const said of [
      'GOOGLE_SHEET_NOT_SHARED',
      'Tell the person in ONE line to share the sheet with that address; never ask them to paste, copy or export the rows',
      'no act and no scope of the account can change a sheet',
    ]) {
      expect(guide, said).toContain(said);
    }
  });
});

// ISS-1575 c2 (judge k923): `truncated` is { returned, limit }, never a count of rows left, and a master
// reads a sheet through project.sheet (ISS-1589) or the REST route
describe('the google-sheets guide says what `truncated` reports and how a master reads', () => {
  const guide = prose('google-sheets');

  it('says rows were cut and the limit, never how many were left', () => {
    expect(guide).toContain('it says rows were cut and at what limit, never how many were left');
    expect(guide).not.toContain('says how many rows were left');
  });

  // ISS-2397 c7, c8 (ISS-1589 c2, c3): a CLI command reads it, so no master makes a raw REST call
  it('gives a master the CLI command and the MCP action, here and in agent-setup', () => {
    expect(guide).toContain(
      '`forge-runner sheet <link> [--tab <tab>] [--range <A1>] [--rows <n>]`',
    );
    expect(guide).toContain('project.sheet { projectId, link, … }');
    expect(guide).not.toContain('forge-runner api projects/<projectId>/integrations/google');
    expect(prose('agent-setup')).toContain('with `forge-runner sheet <link>`');
    const cli = readFileSync(
      new URL('../../../runner/crates/forge-runner/src/main.rs', import.meta.url),
      'utf8',
    );
    expect(cli).toContain('Sheet(cmd::sheet::Args)');
  });
});
