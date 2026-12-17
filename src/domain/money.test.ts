import { describe, expect, it } from 'vitest';
import { formatCents, parseYuanToCents } from './money';

describe('money', () => {
  it('合法金额', () => {
    expect(parseYuanToCents('12.5')).toEqual({ ok: true, cents: 1250 });
    expect(parseYuanToCents('0.01')).toEqual({ ok: true, cents: 1 });
    expect(parseYuanToCents('12')).toEqual({ ok: true, cents: 1200 });
    expect(parseYuanToCents('99999.99')).toEqual({ ok: true, cents: 9999999 });
    expect(parseYuanToCents(' 3.10 ')).toEqual({ ok: true, cents: 310 });
  });

  it('非法金额', () => {
    for (const bad of ['', '0', '-1', '1.234', 'abc', '100000', '1e3', '  ', '0.00', '.5', '1.']) {
      expect(parseYuanToCents(bad).ok).toBe(false);
    }
  });

  it('formatCents', () => {
    expect(formatCents(1250)).toBe('¥12.50');
    expect(formatCents(1)).toBe('¥0.01');
    expect(formatCents(0)).toBe('¥0.00');
  });
});
