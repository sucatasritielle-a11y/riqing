import type { Task, Template } from '../db/schema';
import { dayStartMs } from './date';

/** 模板任务确定性 id：两端离线同日各自生成会合并成同一条 */
export function templateTaskId(date: string, templateId: string): string {
  return `tpl:${date}:${templateId}`;
}

/**
 * 纯函数：按未删除模板为当天补齐任务。
 * todayTasksAll 必须含软删（已存在同 (templateId, date) 任意状态 → 跳过，不复活）。
 * 生成态 createdAt = updatedAt = 当天本地 0 点：任一端之后的真实操作必晚于 0 点，LWW 中必胜。
 */
export function ensureTodayTasks(templates: Template[], todayTasksAll: Task[], todayKey: string, _now: number): Task[] {
  const existing = new Set<string>();
  for (const t of todayTasksAll) {
    if (t.templateId !== null) existing.add(t.templateId);
  }
  const genAt = dayStartMs(todayKey);
  const out: Task[] = [];
  for (const tpl of templates) {
    if (tpl.deletedAt !== null) continue;
    if (existing.has(tpl.id)) continue;
    out.push({
      id: templateTaskId(todayKey, tpl.id),
      date: todayKey,
      title: tpl.title,
      templateId: tpl.id,
      source: 'template',
      order: tpl.order,
      done: 0,
      createdAt: genAt,
      updatedAt: genAt,
      deletedAt: null,
    });
  }
  return out;
}
