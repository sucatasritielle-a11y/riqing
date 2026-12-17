import { describe, expect, it } from 'vitest';
import type { Category, Expense } from '../db/schema';
import { categoryBreakdown, monthTotalCents, sumCents } from './stats';

const cat = (id: string, name: string, deletedAt: number | null = null): Category => ({
  id,
  name,
  order: 1,
  isBuiltin: 0,
  createdAt: 1,
  updatedAt: 1,
  deletedAt,
});

const exp = (id: string, date: string, cents: number, categoryId: string, deletedAt: number | null = null): Expense => ({
  id,
  date,
  amountCents: cents,
  categoryId,
  note: '',
  createdAt: 1,
  updatedAt: 1,
  deletedAt,
});

describe('stats', () => {
  it('今日/本月合计只计未删、只计当月', () => {
    const list = [exp('1', '2026-12-17', 1000, 'a'), exp('2', '2026-12-17', 500, 'b'), exp('3', '2026-12-01', 200, 'a'), exp('4', '2026-11-30', 999, 'a'), exp('5', '2026-12-17', 700, 'a', 5)];
    expect(sumCents(list.filter((e) => e.date === '2026-12-17'))).toBe(1500);
    expect(monthTotalCents(list, '2026-12')).toBe(1700);
  });

  it('占比保留 1 位小数，1/3 舍入', () => {
    const list = [exp('1', '2026-12-01', 100, 'a'), exp('2', '2026-12-02', 100, 'b'), exp('3', '2026-12-03', 100, 'c')];
    const slices = categoryBreakdown(list, [cat('a', '吃饭'), cat('b', '交通'), cat('c', '学习')], '2026-12');
    expect(slices.map((s) => s.percent)).toEqual([33.3, 33.3, 33.3]);
  });

  it('零支出返回空数组', () => {
    expect(categoryBreakdown([], [cat('a', '吃饭')], '2026-12')).toEqual([]);
  });

  it('已删分类显示原名 + deleted:true；已删支出不计入', () => {
    const list = [exp('1', '2026-12-01', 300, 'a'), exp('2', '2026-12-01', 100, 'a', 5)];
    const slices = categoryBreakdown(list, [cat('a', '吃饭', 9)], '2026-12');
    expect(slices).toHaveLength(1);
    expect(slices[0]).toMatchObject({ name: '吃饭', deleted: true, cents: 300, percent: 100 });
  });

  it('查不到分类兜底「未知分类」', () => {
    const slices = categoryBreakdown([exp('1', '2026-12-01', 300, 'gone')], [], '2026-12');
    expect(slices[0].name).toBe('未知分类');
  });
});
