import {
  BUILTIN_CATEGORIES,
  BUILTIN_SEED_AT,
  INITIAL_EPOCH,
  type Category,
  type DataSnapshot,
  type Expense,
  type RiqingDB,
  type Task,
  type Template,
} from './schema';
import { isValidDateKey, isValidPastOrToday, todayKey } from '../domain/date';
import { MAX_CENTS } from '../domain/money';
import { ensureTodayTasks } from '../domain/rollover';

export type Now = () => number;

function trimTitle(title: string): string {
  return title.trim();
}

function checkTitle(title: string): string {
  const t = trimTitle(title);
  if (t.length < 1 || t.length > 40) throw new Error('标题需为 1–40 字');
  return t;
}

function checkCategoryName(name: string): string {
  const n = name.trim();
  if (n.length < 1 || n.length > 12) throw new Error('分类名需为 1–12 字');
  return n;
}

function uuid(): string {
  return globalThis.crypto.randomUUID();
}

export async function seedBuiltins(db: RiqingDB): Promise<void> {
  const flag = await db.meta.get('seed.categories.v1');
  if (flag) return;
  await db.transaction('rw', [db.categories, db.meta], async () => {
    for (let i = 0; i < BUILTIN_CATEGORIES.length; i++) {
      const c = BUILTIN_CATEGORIES[i];
      const exists = await db.categories.get(c.id);
      if (!exists) {
        await db.categories.put({
          id: c.id,
          name: c.name,
          order: i,
          isBuiltin: 1,
          createdAt: BUILTIN_SEED_AT,
          updatedAt: BUILTIN_SEED_AT,
          deletedAt: null,
        });
      }
    }
    await db.meta.put({ key: 'seed.categories.v1', value: true });
  });
}

export async function getEpoch(db: RiqingDB): Promise<number> {
  const row = await db.meta.get('snapshot.epoch');
  return typeof row?.value === 'number' && Number.isInteger(row.value) && row.value >= 1 ? row.value : INITIAL_EPOCH;
}

export async function setEpoch(db: RiqingDB, v: number): Promise<void> {
  await db.meta.put({ key: 'snapshot.epoch', value: v });
}

/** 本地快照：四表全量（含软删）+ epoch + schemaVersion=1；updatedAt = max(四表记录 updatedAt, 0)，确定性，不用 now() */
export async function buildLocalSnapshot(db: RiqingDB): Promise<DataSnapshot> {
  const [templates, tasks, expenses, categories, epoch] = await Promise.all([
    db.templates.toArray(),
    db.tasks.toArray(),
    db.expenses.toArray(),
    db.categories.toArray(),
    getEpoch(db),
  ]);
  let maxUpdated = 0;
  for (const arr of [templates, tasks, expenses, categories] as Array<Array<{ updatedAt: number }>>) {
    for (const r of arr) if (r.updatedAt > maxUpdated) maxUpdated = r.updatedAt;
  }
  return {
    schemaVersion: 1,
    epoch,
    updatedAt: maxUpdated,
    templates: templates.sort((a, b) => (a.id < b.id ? -1 : 1)),
    tasks: tasks.sort((a, b) => (a.id < b.id ? -1 : 1)),
    expenses: expenses.sort((a, b) => (a.id < b.id ? -1 : 1)),
    categories: categories.sort((a, b) => (a.id < b.id ? -1 : 1)),
  };
}

export async function listTemplates(db: RiqingDB): Promise<Template[]> {
  const all = await db.templates.toArray();
  return all.filter((t) => t.deletedAt === null).sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1));
}

export async function addTemplate(db: RiqingDB, title: string, now: Now = Date.now): Promise<Template> {
  const t = checkTitle(title);
  const ts = now();
  const row: Template = {
    id: uuid(),
    title: t,
    order: ts,
    createdAt: ts,
    updatedAt: ts,
    deletedAt: null,
  };
  await db.templates.put(row);
  await ensureToday(db, todayKey(new Date(now())), now);
  return row;
}

export async function renameTemplate(db: RiqingDB, id: string, title: string, now: Now = Date.now): Promise<void> {
  const t = checkTitle(title);
  const cur = await db.templates.get(id);
  if (!cur || cur.deletedAt !== null) throw new Error('模板不存在');
  await db.templates.put({ ...cur, title: t, updatedAt: now() });
}

export async function deleteTemplate(db: RiqingDB, id: string, now: Now = Date.now): Promise<void> {
  const cur = await db.templates.get(id);
  if (!cur || cur.deletedAt !== null) return;
  const ts = now();
  await db.templates.put({ ...cur, updatedAt: ts, deletedAt: ts });
}

/** 读 + 算 + 写在同一事务内；返回新建条数；幂等 */
export async function ensureToday(db: RiqingDB, dateKey: string, now: Now = Date.now): Promise<number> {
  let created = 0;
  await db.transaction('rw', [db.templates, db.tasks], async () => {
    const templates = await listTemplates(db);
    const todayTasksAll = await db.tasks.where('date').equals(dateKey).toArray();
    const toAdd = ensureTodayTasks(templates, todayTasksAll, dateKey, now());
    if (toAdd.length > 0) {
      await db.tasks.bulkPut(toAdd);
      created = toAdd.length;
    }
  });
  return created;
}

export async function listTasksByDate(db: RiqingDB, date: string): Promise<Task[]> {
  const all = await db.tasks.where('date').equals(date).toArray();
  const live = all.filter((t) => t.deletedAt === null);
  const tpl = live.filter((t) => t.source === 'template').sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1));
  const adhoc = live.filter((t) => t.source === 'adhoc').sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1));
  return [...tpl, ...adhoc];
}

export async function addAdhocTask(db: RiqingDB, date: string, title: string, now: Now = Date.now): Promise<Task> {
  const t = checkTitle(title);
  const ts = now();
  const row: Task = {
    id: uuid(),
    date,
    title: t,
    templateId: null,
    source: 'adhoc',
    order: ts,
    done: 0,
    createdAt: ts,
    updatedAt: ts,
    deletedAt: null,
  };
  await db.tasks.put(row);
  return row;
}

export async function toggleTask(db: RiqingDB, id: string, now: Now = Date.now): Promise<void> {
  const cur = await db.tasks.get(id);
  if (!cur || cur.deletedAt !== null) throw new Error('任务不存在');
  await db.tasks.put({ ...cur, done: cur.done === 1 ? 0 : 1, updatedAt: now() });
}

export async function deleteTask(db: RiqingDB, id: string, now: Now = Date.now): Promise<void> {
  const cur = await db.tasks.get(id);
  if (!cur || cur.deletedAt !== null) return;
  const ts = now();
  await db.tasks.put({ ...cur, updatedAt: ts, deletedAt: ts });
}

export async function listCategories(db: RiqingDB): Promise<Category[]> {
  const all = await db.categories.toArray();
  return all.filter((c) => c.deletedAt === null).sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1));
}

export async function listAllCategories(db: RiqingDB): Promise<Category[]> {
  const all = await db.categories.toArray();
  return all.sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1));
}

export async function addCategory(db: RiqingDB, name: string, now: Now = Date.now): Promise<Category> {
  const n = checkCategoryName(name);
  const live = await listCategories(db);
  if (live.some((c) => c.name === n)) throw new Error('分类名已存在');
  const ts = now();
  const row: Category = {
    id: uuid(),
    name: n,
    order: live.length > 0 ? Math.max(...live.map((c) => c.order)) + 1 : ts,
    isBuiltin: 0,
    createdAt: ts,
    updatedAt: ts,
    deletedAt: null,
  };
  await db.categories.put(row);
  return row;
}

export async function renameCategory(db: RiqingDB, id: string, name: string, now: Now = Date.now): Promise<void> {
  const n = checkCategoryName(name);
  const cur = await db.categories.get(id);
  if (!cur || cur.deletedAt !== null) throw new Error('分类不存在');
  const live = await listCategories(db);
  if (live.some((c) => c.id !== id && c.name === n)) throw new Error('分类名已存在');
  await db.categories.put({ ...cur, name: n, updatedAt: now() });
}

export async function deleteCategory(db: RiqingDB, id: string, now: Now = Date.now): Promise<void> {
  const cur = await db.categories.get(id);
  if (!cur || cur.deletedAt !== null) return;
  const ts = now();
  await db.categories.put({ ...cur, updatedAt: ts, deletedAt: ts });
}

export interface ExpenseInput {
  date: string;
  amountCents: number;
  categoryId: string;
  note: string;
}

export async function addExpense(db: RiqingDB, input: ExpenseInput, now: Now = Date.now): Promise<Expense> {
  const { date, amountCents, categoryId } = input;
  const note = (input.note ?? '').trim();
  if (!Number.isInteger(amountCents) || amountCents < 1 || amountCents > MAX_CENTS) throw new Error('金额不合法');
  const cat = await db.categories.get(categoryId);
  if (!cat || cat.deletedAt !== null) throw new Error('分类不存在或已删除');
  if (note.length > 100) throw new Error('备注最多 100 字');
  if (!isValidDateKey(date) || !isValidPastOrToday(date, todayKey(new Date(now())))) {
    throw new Error('请选择今天或过去的日期');
  }
  const ts = now();
  const row: Expense = {
    id: uuid(),
    date,
    amountCents,
    categoryId,
    note,
    createdAt: ts,
    updatedAt: ts,
    deletedAt: null,
  };
  await db.expenses.put(row);
  return row;
}

export async function deleteExpense(db: RiqingDB, id: string, now: Now = Date.now): Promise<void> {
  const cur = await db.expenses.get(id);
  if (!cur || cur.deletedAt !== null) return;
  const ts = now();
  await db.expenses.put({ ...cur, updatedAt: ts, deletedAt: ts });
}

export async function listExpenses(db: RiqingDB, ym?: string): Promise<Expense[]> {
  const all = await db.expenses.toArray();
  return all
    .filter((e) => e.deletedAt === null && (ym === undefined || e.date.startsWith(ym)))
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.createdAt - a.createdAt));
}

/** 物理清理三表早于 cutoff 的墓碑（不碰 categories、不写 meta）；仅未配置同步时由 UI 允许调用 */
export async function purgeTombstones(db: RiqingDB, cutoff: number): Promise<{ removed: number }> {
  let removed = 0;
  await db.transaction('rw', [db.templates, db.tasks, db.expenses], async () => {
    for (const table of [db.templates, db.tasks, db.expenses]) {
      const rows = await table.toArray();
      const ids = rows.filter((r) => r.deletedAt !== null && r.deletedAt < cutoff).map((r) => r.id);
      if (ids.length > 0) {
        await table.bulkDelete(ids);
        removed += ids.length;
      }
    }
  });
  return { removed };
}
