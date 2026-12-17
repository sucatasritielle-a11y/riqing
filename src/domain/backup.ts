import {
  snapshotTables,
  type Category,
  type DataSnapshot,
  type Expense,
  type RiqingDB,
  type Task,
  type Template,
} from '../db/schema';
import { buildLocalSnapshot, getEpoch, setEpoch } from '../db/repo';
import { isValidPastOrToday, todayKey } from '../domain/date';
import { canonicalStringify, mergeSnapshot } from '../domain/merge';
import { MAX_CENTS } from '../domain/money';

export interface BackupFile extends DataSnapshot {
  app: 'riqing';
  exportedAt: number;
}

export const MAX_BACKUP_BYTES = 20 * 1024 * 1024;

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}
function isNonEmptyStr(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0;
}
function isDeletedAt(v: unknown): v is number | null {
  return v === null || isFiniteNum(v);
}
function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

type Validated<T> = { ok: true; value: T } | { ok: false; error: string };

function validateTemplate(raw: unknown, i: number): Validated<Template> {
  if (!isPlainObject(raw)) return { ok: false, error: `templates[${i}] 不是对象` };
  if (!isNonEmptyStr(raw.id)) return { ok: false, error: `templates[${i}].id 不合法` };
  if (typeof raw.title !== 'string' || raw.title.trim().length < 1 || raw.title.trim().length > 40) {
    return { ok: false, error: `templates[${i}].title 需为 1–40 字` };
  }
  if (!isFiniteNum(raw.order)) return { ok: false, error: `templates[${i}].order 不合法` };
  if (!isFiniteNum(raw.createdAt) || !isFiniteNum(raw.updatedAt)) return { ok: false, error: `templates[${i}] 时间戳不合法` };
  if (!isDeletedAt(raw.deletedAt)) return { ok: false, error: `templates[${i}].deletedAt 不合法` };
  return {
    ok: true,
    value: {
      id: raw.id,
      title: raw.title,
      order: raw.order,
      createdAt: raw.createdAt,
      updatedAt: raw.updatedAt,
      deletedAt: raw.deletedAt,
    },
  };
}

function validateTask(raw: unknown, i: number, today: string): Validated<Task> {
  if (!isPlainObject(raw)) return { ok: false, error: `tasks[${i}] 不是对象` };
  if (!isNonEmptyStr(raw.id)) return { ok: false, error: `tasks[${i}].id 不合法` };
  if (typeof raw.date !== 'string' || !isValidPastOrToday(raw.date, today)) return { ok: false, error: `tasks[${i}].date 不合法` };
  if (typeof raw.title !== 'string' || raw.title.trim().length < 1 || raw.title.trim().length > 40) {
    return { ok: false, error: `tasks[${i}].title 需为 1–40 字` };
  }
  if (!(raw.templateId === null || typeof raw.templateId === 'string')) return { ok: false, error: `tasks[${i}].templateId 不合法` };
  if (raw.source !== 'template' && raw.source !== 'adhoc') return { ok: false, error: `tasks[${i}].source 不合法` };
  if (raw.done !== 0 && raw.done !== 1) return { ok: false, error: `tasks[${i}].done 只能是 0 或 1` };
  if (!isFiniteNum(raw.order)) return { ok: false, error: `tasks[${i}].order 不合法` };
  if (!isFiniteNum(raw.createdAt) || !isFiniteNum(raw.updatedAt)) return { ok: false, error: `tasks[${i}] 时间戳不合法` };
  if (!isDeletedAt(raw.deletedAt)) return { ok: false, error: `tasks[${i}].deletedAt 不合法` };
  return {
    ok: true,
    value: {
      id: raw.id,
      date: raw.date,
      title: raw.title,
      templateId: raw.templateId,
      source: raw.source,
      order: raw.order,
      done: raw.done,
      createdAt: raw.createdAt,
      updatedAt: raw.updatedAt,
      deletedAt: raw.deletedAt,
    },
  };
}

function validateExpense(raw: unknown, i: number, today: string): Validated<Expense> {
  if (!isPlainObject(raw)) return { ok: false, error: `expenses[${i}] 不是对象` };
  if (!isNonEmptyStr(raw.id)) return { ok: false, error: `expenses[${i}].id 不合法` };
  if (typeof raw.date !== 'string' || !isValidPastOrToday(raw.date, today)) return { ok: false, error: `expenses[${i}].date 不合法` };
  if (!Number.isInteger(raw.amountCents) || (raw.amountCents as number) < 1 || (raw.amountCents as number) > MAX_CENTS) {
    return { ok: false, error: `expenses[${i}].amountCents 不合法` };
  }
  if (!isNonEmptyStr(raw.categoryId)) return { ok: false, error: `expenses[${i}].categoryId 不合法` };
  if (typeof raw.note !== 'string' || raw.note.length > 100) return { ok: false, error: `expenses[${i}].note 不合法` };
  if (!isFiniteNum(raw.createdAt) || !isFiniteNum(raw.updatedAt)) return { ok: false, error: `expenses[${i}] 时间戳不合法` };
  if (!isDeletedAt(raw.deletedAt)) return { ok: false, error: `expenses[${i}].deletedAt 不合法` };
  return {
    ok: true,
    value: {
      id: raw.id,
      date: raw.date,
      amountCents: raw.amountCents as number,
      categoryId: raw.categoryId,
      note: raw.note,
      createdAt: raw.createdAt,
      updatedAt: raw.updatedAt,
      deletedAt: raw.deletedAt,
    },
  };
}

function validateCategory(raw: unknown, i: number): Validated<Category> {
  if (!isPlainObject(raw)) return { ok: false, error: `categories[${i}] 不是对象` };
  if (!isNonEmptyStr(raw.id)) return { ok: false, error: `categories[${i}].id 不合法` };
  if (typeof raw.name !== 'string' || raw.name.trim().length < 1 || raw.name.trim().length > 12) {
    return { ok: false, error: `categories[${i}].name 需为 1–12 字` };
  }
  if (!isFiniteNum(raw.order)) return { ok: false, error: `categories[${i}].order 不合法` };
  if (raw.isBuiltin !== 0 && raw.isBuiltin !== 1) return { ok: false, error: `categories[${i}].isBuiltin 不合法` };
  if (!isFiniteNum(raw.createdAt) || !isFiniteNum(raw.updatedAt)) return { ok: false, error: `categories[${i}] 时间戳不合法` };
  if (!isDeletedAt(raw.deletedAt)) return { ok: false, error: `categories[${i}].deletedAt 不合法` };
  return {
    ok: true,
    value: {
      id: raw.id,
      name: raw.name,
      order: raw.order,
      isBuiltin: raw.isBuiltin,
      createdAt: raw.createdAt,
      updatedAt: raw.updatedAt,
      deletedAt: raw.deletedAt,
    },
  };
}

/** 共享校验：parseBackup 与 sync 远端校验复用。任一不合法返回 { ok:false, error }，不修改入参 */
export function validateSnapshot(obj: unknown, today = todayKey()): { ok: true; data: DataSnapshot } | { ok: false; error: string } {
  if (!isPlainObject(obj)) return { ok: false, error: '数据不是对象' };
  if (obj.schemaVersion !== 1) return { ok: false, error: 'schemaVersion 必须为 1' };
  if (!Number.isInteger(obj.epoch) || (obj.epoch as number) < 1) return { ok: false, error: 'epoch 必须为正整数' };
  if (!isFiniteNum(obj.updatedAt) || obj.updatedAt < 0) return { ok: false, error: 'updatedAt 不合法' };
  const rawTables = { templates: obj.templates, tasks: obj.tasks, expenses: obj.expenses, categories: obj.categories };
  for (const [name, arr] of Object.entries(rawTables)) {
    if (!Array.isArray(arr)) return { ok: false, error: `${name} 必须是数组` };
  }
  const templates: Template[] = [];
  for (let i = 0; i < (obj.templates as unknown[]).length; i++) {
    const r = validateTemplate((obj.templates as unknown[])[i], i);
    if (!r.ok) return r;
    templates.push(r.value);
  }
  const tasks: Task[] = [];
  for (let i = 0; i < (obj.tasks as unknown[]).length; i++) {
    const r = validateTask((obj.tasks as unknown[])[i], i, today);
    if (!r.ok) return r;
    tasks.push(r.value);
  }
  const expenses: Expense[] = [];
  for (let i = 0; i < (obj.expenses as unknown[]).length; i++) {
    const r = validateExpense((obj.expenses as unknown[])[i], i, today);
    if (!r.ok) return r;
    expenses.push(r.value);
  }
  const categories: Category[] = [];
  for (let i = 0; i < (obj.categories as unknown[]).length; i++) {
    const r = validateCategory((obj.categories as unknown[])[i], i);
    if (!r.ok) return r;
    categories.push(r.value);
  }
  return {
    ok: true,
    data: {
      schemaVersion: 1,
      epoch: obj.epoch as number,
      updatedAt: obj.updatedAt,
      templates,
      tasks,
      expenses,
      categories,
    },
  };
}

export async function buildBackup(db: RiqingDB, now: () => number = Date.now): Promise<BackupFile> {
  const snap = await buildLocalSnapshot(db);
  return { ...snap, app: 'riqing', exportedAt: now() };
}

export function parseBackup(text: string, today = todayKey()): { ok: true; data: BackupFile } | { ok: false; error: string } {
  if (new TextEncoder().encode(text).length > MAX_BACKUP_BYTES) return { ok: false, error: '备份文件超过 20 MB' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: '文件不是合法的 JSON' };
  }
  if (!isPlainObject(parsed)) return { ok: false, error: '备份内容不是对象' };
  if (parsed.app !== 'riqing') return { ok: false, error: '不是日清的备份文件' };
  if (!isFiniteNum(parsed.exportedAt)) return { ok: false, error: 'exportedAt 不合法' };
  const v = validateSnapshot(parsed, today);
  if (!v.ok) return { ok: false, error: v.error };
  return { ok: true, data: { ...v.data, app: 'riqing', exportedAt: parsed.exportedAt } };
}

export interface ImportResult {
  added: number;
  updated: number;
  epoch: number;
}

async function diffAndPut<T extends { id: string }>(
  table: { bulkPut(items: T[]): Promise<unknown> },
  localRows: T[],
  mergedRows: T[],
): Promise<{ added: number; updated: number }> {
  const localMap = new Map(localRows.map((r) => [r.id, r]));
  const toPut: T[] = [];
  let added = 0;
  let updated = 0;
  for (const r of mergedRows) {
    const cur = localMap.get(r.id);
    if (!cur) {
      added++;
      toPut.push(r);
    } else if (canonicalStringify(cur) !== canonicalStringify(r)) {
      updated++;
      toPut.push(r);
    }
  }
  if (toPut.length > 0) await table.bulkPut(toPut);
  return { added, updated };
}

/**
 * merge（默认）：一律 LWW 并集，不做 epoch 替换、不丢本地记录；读+合并+写在同一个事务内。
 * replace（覆盖恢复）：清空四表 → 写入备份（updatedAt = now）→ epoch = max(本地, 备份) + 1。
 */
export async function importBackup(
  db: RiqingDB,
  data: BackupFile,
  mode: 'merge' | 'replace',
  now: () => number = Date.now,
): Promise<ImportResult> {
  if (mode === 'merge') {
    let added = 0;
    let updated = 0;
    let epoch = 1;
    await db.transaction('rw', snapshotTables(db), async () => {
      const local = await buildLocalSnapshot(db);
      epoch = local.epoch;
      const merged = mergeSnapshot(local, { ...data, epoch: local.epoch });
      const r1 = await diffAndPut(db.templates, local.templates, merged.templates);
      const r2 = await diffAndPut(db.tasks, local.tasks, merged.tasks);
      const r3 = await diffAndPut(db.expenses, local.expenses, merged.expenses);
      const r4 = await diffAndPut(db.categories, local.categories, merged.categories);
      added = r1.added + r2.added + r3.added + r4.added;
      updated = r1.updated + r2.updated + r3.updated + r4.updated;
    });
    return { added, updated, epoch };
  }

  let total = 0;
  let epoch = 1;
  await db.transaction('rw', snapshotTables(db), async () => {
    const localEpoch = await getEpoch(db);
    const ts = now();
    await db.templates.clear();
    await db.tasks.clear();
    await db.expenses.clear();
    await db.categories.clear();
    const stamp = <T extends { updatedAt: number }>(rows: T[]): T[] => rows.map((r) => ({ ...r, updatedAt: ts }));
    await db.templates.bulkPut(stamp(data.templates));
    await db.tasks.bulkPut(stamp(data.tasks));
    await db.expenses.bulkPut(stamp(data.expenses));
    await db.categories.bulkPut(stamp(data.categories));
    total = data.templates.length + data.tasks.length + data.expenses.length + data.categories.length;
    epoch = Math.max(localEpoch, data.epoch) + 1;
    await setEpoch(db, epoch);
  });
  return { added: total, updated: 0, epoch };
}
