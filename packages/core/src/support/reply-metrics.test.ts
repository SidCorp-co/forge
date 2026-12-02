// ISS-1524 criterion 3: the daily review's reply metrics line, from counted rows alone.
import { describe, expect, it, vi } from 'vitest';

vi.mock('../db/client.js', () => ({ db: {} }));
vi.mock('../agent-sessions/index.js', () => ({ requestSessionSend: vi.fn() }));
vi.mock('../devices/index.js', () => ({ masterSilentSql: vi.fn() }));

const { replyMetricsLine, replyMetricsOf } = await import('./reply-metrics.js');
const { dailyReviewBrief } = await import('../masters/daily-review.js');

const metrics = replyMetricsOf({
  messages: 4,
  replies: [
    { length: 100, screen: null },
    { length: 300, screen: { looks: ['box-1'] } },
    { length: 900, screen: { looks: [] } },
  ],
  verdicts: [{ failed: ['short', 'one_voice'] }, { failed: ['short'] }, { failed: [] }],
});

describe('the reply metrics line', () => {
  it('counts replies per message, reply length, findings by rule and looks before screen claims', () => {
    expect(metrics).toMatchObject({
      messages: 4,
      replies: 3,
      medianLength: 300,
      maxLength: 900,
      audited: 3,
      findingsByRule: { short: 2, one_voice: 1 },
      screenClaims: 2,
      looked: 1,
    });
    expect(replyMetricsLine(metrics)).toBe(
      '3 replies to 4 messages (0.75 replies per message); reply length median 300, longest 900 characters; audit findings by rule over 3 audited replies: short 2, one_voice 1; screen claims 2, 1 with a look taken before',
    );
  });

  it('says so when the window holds nothing, and never divides by no message', () => {
    expect(replyMetricsLine(replyMetricsOf({ messages: 0, replies: [], verdicts: [] }))).toBe(
      'no room message or reply in the window',
    );
    expect(
      replyMetricsLine(
        replyMetricsOf({ messages: 0, replies: [{ length: 5, screen: null }], verdicts: [] }),
      ),
    ).toContain('no message');
  });

  it('is carried in the daily review brief as one line, and absent where none was computed', () => {
    const args = {
      projectId: 'p-1',
      slug: 's',
      since: new Date('2026-11-01T01:00:00Z'),
      until: new Date('2026-11-02T01:00:00Z'),
      threads: [],
      sentryTargets: null,
    };
    const brief = dailyReviewBrief({ ...args, replyMetrics: replyMetricsLine(metrics) });
    expect(brief).toContain('Reply metrics (ISS-1524');
    expect(brief).toContain('0.75 replies per message');
    expect(dailyReviewBrief(args)).not.toContain('Reply metrics');
  });
});
