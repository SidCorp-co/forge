import { describe, expect, it, vi } from 'vitest';
import { heardStatement, onTableWrite, tablesWrittenBy } from './table-writes.js';

describe('a listener hears the tables a statement writes (ISS-2304 r14)', () => {
  it('reads drizzle and raw sql writes and deletes, never a row lock, an upsert update or a read', () => {
    expect(tablesWrittenBy('insert into "activity_log" ("issue_id") values ($1)')).toEqual([
      'activity_log',
    ]);
    expect(tablesWrittenBy('UPDATE issues i SET waiting_kind = $1 WHERE i.id = $2')).toEqual([
      'issues',
    ]);
    expect(
      tablesWrittenBy('insert into "comments" ("id") values ($1) on conflict do update set x = 1'),
    ).toEqual(['comments']);
    expect(tablesWrittenBy('select * from "issues" where id = $1 for update of issues')).toEqual(
      [],
    );
    expect(tablesWrittenBy('delete from "comments" where "id" = $1')).toEqual(['comments']);
    expect(tablesWrittenBy('DELETE FROM support_actions s WHERE s.id = $1')).toEqual([
      'support_actions',
    ]);
    expect(tablesWrittenBy('select 1 from support_actions')).toEqual([]);
  });

  it('defers each listener of a written table, and only those', () => {
    const owed = vi.fn();
    const other = vi.fn();
    const offOwed = onTableWrite(['issues', 'comments'], owed);
    const offOther = onTableWrite(['jobs'], other);
    const deferred: Array<() => void> = [];
    heardStatement('update "issues" set "title" = $1', (fn) => deferred.push(fn));
    heardStatement('select 1 from issues', (fn) => deferred.push(fn));
    for (const fn of deferred) fn();
    expect(owed).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();
    offOwed();
    offOther();
    heardStatement('update "issues" set "title" = $1', (fn) => fn());
    expect(owed).toHaveBeenCalledTimes(1);
  });
});
