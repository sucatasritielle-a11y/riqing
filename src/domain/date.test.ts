import { describe, expect, it } from 'vitest';
import { dayStartMs, isValidDateKey, isValidPastOrToday, monthKey, todayKey } from './date';

describe('date', () => {
  it('todayKey 本地换日边界', () => {
    expect(todayKey(new Date(2026, 11, 16, 23, 59, 59))).toBe('2026-12-16');
    expect(todayKey(new Date(2026, 11, 17, 0, 0, 0))).toBe('2026-12-17');
  });

  it('补零与 monthKey', () => {
    expect(todayKey(new Date(2026, 0, 5))).toBe('2026-01-05');
    expect(monthKey('2026-12-17')).toBe('2026-12');
  });

  it('isValidDateKey 拒绝不存在的日期与格式错误', () => {
    for (const bad of ['2026-02-30', '2026-04-31', '2026-13-01', '2026-1-1', '2026-00-10', 'abc']) {
      expect(isValidDateKey(bad)).toBe(false);
    }
    expect(isValidDateKey('2026-12-17')).toBe(true);
    expect(isValidDateKey('2024-02-29')).toBe(true);
    expect(isValidDateKey('2025-02-29')).toBe(false);
  });

  it('isValidPastOrToday', () => {
    const today = '2026-12-17';
    expect(isValidPastOrToday('2026-12-18', today)).toBe(false);
    expect(isValidPastOrToday('1999-12-31', today)).toBe(false);
    expect(isValidPastOrToday('2026-02-30', today)).toBe(false);
    expect(isValidPastOrToday('2000-01-01', today)).toBe(true);
    expect(isValidPastOrToday(today, today)).toBe(true);
  });

  it('dayStartMs 为本地 0 点', () => {
    expect(dayStartMs('2026-12-16')).toBe(new Date(2026, 11, 16, 0, 0, 0, 0).getTime());
  });
});
