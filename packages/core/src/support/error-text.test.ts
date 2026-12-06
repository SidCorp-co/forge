import { describe, expect, it } from 'vitest';
import { errorText } from './error-text.js';

describe('errorText', () => {
  it('names the database reason a query error carries only in its cause', () => {
    const pg = new Error(
      'duplicate key value violates unique constraint "agent_session_turns_pkey"',
    );
    const query = new Error('Failed query: insert into "agent_session_turns" ...', { cause: pg });
    const text = errorText(query);
    expect(text).toContain('Failed query: insert into');
    expect(text).toContain('caused by: duplicate key value violates unique constraint');
  });

  it('leaves an error with no cause, and a non-error, as they were', () => {
    expect(errorText(new Error('plain'))).toBe('plain');
    expect(errorText('text')).toBe('text');
  });
});
