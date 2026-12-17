import { describe, expect, it } from 'vitest';
import type { Task, Template } from '../db/schema';
import { dayStartMs } from './date';
import { mergeRecords } from './merge';
import { ensureTodayTasks, templateTaskId } from './rollover';

const D = '2026-12-17';
const tpl = (id: string, title: string, order: number, deletedAt: number | null = null): Template => ({
  id,
  title,
  order,
  createdAt: 1,
  updatedAt: 1,
  deletedAt,
});

describe('rollover', () => {
  it('首次生成全部模板任务：确定性 id + 0 点时间戳', () => {
    const out = ensureTodayTasks([tpl('a', '高数', 1), tpl('b', '英语', 2)], [], D, 999);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({
      id: `tpl:${D}:a`,
      date: D,
      title: '高数',
      templateId: 'a',
      source: 'template',
      done: 0,
      createdAt: dayStartMs(D),
      updatedAt: dayStartMs(D),
      deletedAt: null,
    });
    expect(out[1].id).toBe(templateTaskId(D, 'b'));
  });

  it('幂等：已有实例（含软删）不重复生成', () => {
    const existing: Task[] = [
      { id: `tpl:${D}:a`, date: D, title: '高数', templateId: 'a', source: 'template', order: 1, done: 1, createdAt: 1, updatedAt: 2, deletedAt: null },
      { id: `tpl:${D}:b`, date: D, title: '英语', templateId: 'b', source: 'template', order: 2, done: 0, createdAt: 1, updatedAt: 2, deletedAt: 2 },
    ];
    expect(ensureTodayTasks([tpl('a', '高数', 1), tpl('b', '英语', 2)], existing, D, 999)).toEqual([]);
  });

  it('已删模板不生成', () => {
    expect(ensureTodayTasks([tpl('a', '高数', 1, 5)], [], D, 999)).toEqual([]);
  });

  it('不补历史：只生成传入的当天', () => {
    const out = ensureTodayTasks([tpl('a', '高数', 1)], [], D, 999);
    expect(out.every((t) => t.date === D)).toBe(true);
  });

  it('确定性：两次调用结果相同', () => {
    const t = [tpl('a', '高数', 1), tpl('b', '英语', 2)];
    expect(ensureTodayTasks(t, [], D, 1)).toEqual(ensureTodayTasks(t, [], D, 2));
  });

  it('跨端：A 端勾选（updatedAt=0点+8h）与 B 端生成态合并 → done 保持 1', () => {
    const gen = ensureTodayTasks([tpl('a', '高数', 1)], [], D, 1);
    const checked: Task = { ...gen[0], done: 1, updatedAt: dayStartMs(D) + 8 * 3600 * 1000 };
    const merged = mergeRecords(gen, [checked]);
    expect(merged[0].done).toBe(1);
    const merged2 = mergeRecords([checked], gen);
    expect(merged2[0].done).toBe(1);
  });
});
