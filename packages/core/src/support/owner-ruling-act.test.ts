import type { SupportForgeActRequest } from '@forge/contracts/support-channel';
import { describe, expect, it } from 'vitest';
import { FORGE_RECORD_FIELD_BUDGET } from '../messaging/forge-record.js';
import { rulingReasonOf } from './owner-ruling-act.js';

// @direct-test-of packages/core/src/support/owner-ruling-act.ts
// ISS-1828: a ruling's `why` quotes his message trimmed to the record field budget; where the
// agent's reason and the citation alone pass it, the act is refused by name.

const room = 'GENERAL1';
const input = (extra: Partial<SupportForgeActRequest> = {}) =>
  ({
    act: 'issue.rule_production',
    message: 'msg123',
    thread: 'thr456',
    reason: 'the owner rules the production sync',
    ...extra,
  }) as SupportForgeActRequest;
const said = (text: string) => ({ author: 'chuong', authorKey: 'u1', text });
const LONG = 'x'.repeat(250);

describe('rulingReasonOf', () => {
  it('quotes a ~300-char four-line message trimmed to the budget, still naming message and thread', () => {
    const text = `${'a'.repeat(70)}\n${'b'.repeat(70)}\n${'c'.repeat(70)}\n${'d'.repeat(80)}`;
    const out = rulingReasonOf(room, input(), said(text), text.replace(/\n/g, ' '));
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect([...out.value].length).toBeLessThanOrEqual(FORGE_RECORD_FIELD_BUDGET);
    expect(out.value).toContain('message msg123 in thread thr456');
    expect(out.value).toContain('…"');
  });

  it('keeps a short message whole, with no ellipsis', () => {
    const out = rulingReasonOf(room, input({ act: 'issue.rule' }), said('go ahead'), 'go ahead');
    expect(out).toMatchObject({ ok: true });
    if (out.ok) expect(out.value).toMatch(/: "go ahead"$/);
  });

  it('fills the budget exactly and never passes it for a 1000-char message', () => {
    const out = rulingReasonOf(room, input(), said(LONG.repeat(4)), LONG.repeat(4));
    expect(out.ok).toBe(true);
    if (out.ok) expect([...out.value].length).toBe(FORGE_RECORD_FIELD_BUDGET);
  });

  it('refuses by name, counting what to cut, where the reason leaves no room for the citation', () => {
    const reason = 'r'.repeat(430);
    const out = rulingReasonOf(room, input({ reason }), said('go'), 'go');
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.refusals[0]?.code).toBe('SUPPORT_RULING_REASON_TOO_LONG');
    expect(out.refusals[0]?.detail).toMatch(/cut \d+ characters/);
  });

  it('boundary: the citation exactly fitting leaves the quote out and is accepted', () => {
    const probe = rulingReasonOf(room, input({ reason: undefined }), said(''), '');
    if (!probe.ok) throw new Error('probe');
    const need = [...probe.value].length;
    const reason = 'r'.repeat(FORGE_RECORD_FIELD_BUDGET - need - 2);
    const out = rulingReasonOf(room, input({ reason }), said('some words'), 'some words');
    expect(out.ok).toBe(true);
    if (out.ok) expect([...out.value].length).toBeLessThanOrEqual(FORGE_RECORD_FIELD_BUDGET);
  });
});
