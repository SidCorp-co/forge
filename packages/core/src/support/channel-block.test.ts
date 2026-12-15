import { describe, expect, it } from 'vitest';
import { channelBlock } from './channel-read.js';

const row = (over: Record<string, unknown>) => ({
  id: 'abcdef0123456789',
  kind: 'decision' as const,
  recheck: 'after the 20/12 release',
  text: 'The export layout is approved.',
  author: 'tuyendtb',
  message: 'msg-1',
  thread: 't1',
  createdAt: '2026-12-15T08:00:00.000Z',
  ...over,
});

const record = (ruleRows: ReturnType<typeof row>[]) => ({
  memberRows: [],
  ruleRows,
  commonIssueRows: [],
  routes: [],
  deciders: [],
});

describe('the channel record block carries the notebook (ISS-1834)', () => {
  it('shows each decision and wait with its mark, date, source and recheck, apart from the rules', () => {
    const block = channelBlock(
      record([
        row({}),
        row({
          id: '1122334455667788',
          kind: 'wait',
          text: 'She sends the file.',
          recheck: 'tomorrow noon',
        }),
        row({ id: 'ffff000011112222', kind: 'rule', recheck: null, text: 'Answer in Vietnamese.' }),
      ]),
      'GROUP1',
    );
    const [rules, decisions, waits] = [
      block.split('Channel rules:')[1],
      block.split('Decisions already made')[1],
      block.split('Open waits')[1],
    ];
    expect(rules).toContain('Answer in Vietnamese.');
    expect(decisions).toContain(
      '[abcdef01] decision of 2026-12-15, from message msg-1 by @tuyendtb, recheck: after the 20/12 release',
    );
    expect(decisions).toContain('The export layout is approved.');
    expect(waits).toContain('[11223344] wait of 2026-12-15');
    expect(waits).toContain('tomorrow noon');
    // a decision is not listed among the rules, nor a rule among the decisions
    expect(block.split('Decisions already made')[0]).not.toContain('The export layout');
    expect(decisions?.split('Open waits')[0]).not.toContain('Answer in Vietnamese.');
  });

  it('reads none where the notebook is empty', () => {
    const block = channelBlock(record([]), 'GROUP1');
    expect(block.split('Decisions already made')[1]?.split('Open waits')[0]).toMatch(/:\n- none/);
    expect(block.split('Open waits')[1]).toMatch(/:\n- none/);
  });
});
