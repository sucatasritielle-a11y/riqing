import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDB, type RiqingDB } from './schema';
import {
  addAdhocTask,
  addCategory,
  addExpense,
  addTemplate,
  buildLocalSnapshot,
  deleteCategory,
  deleteTask,
  deleteTemplate,
  ensureToday,
  getEpoch,
  listAllCategories,
  listCategories,
  listExpenses,
  listTasksByDate,
  listTemplates,
  purgeTombstones,
  renameCategory,
  renameTemplate,
  seedBuiltins,
  setEpoch,
  toggleTask,
} from './repo';
import { todayKey } from '../domain/date';

let db: RiqingDB;
let counter = 0;
let clock: number;
const now = () => clock;
const TODAY = todayKey(new Date());

beforeEach(async () => {
  counter++;
  db = createDB(`riqing-repo-test-${Date.now()}-${counter}`);
  clock = Date.now();
  await seedBuiltins(db);
});

afterEach(async () => {
  await db.delete();
});

describe('seedBuiltins', () => {
  it('幂等（两次仍 6 条）、updatedAt===0、已存在 id 不覆盖', async () => {
    await seedBuiltins(db);
    const cats = await listAllCategories(db);
    expect(cats).toHaveLength(6);
    expect(cats.every((c) => c.updatedAt === 0 && c.createdAt === 0)).toBe(true);
    await db.categories.put({ ...cats[0], name: '伙食', updatedAt: 999, deletedAt: null });
    await seedBuiltins(db);
    const after = await db.categories.get('cat-food');
    expect(after?.name).toBe('伙食');
    expect(after?.updatedAt).toBe(999);
  });
});

describe('模板与分类', () => {
  it('字数边界与重名', async () => {
    await expect(addTemplate(db, '')).rejects.toThrow();
    await expect(addTemplate(db, 'x'.repeat(41))).rejects.toThrow();
    await addTemplate(db, 'x'.repeat(40), now);
    await expect(addCategory(db, '')).rejects.toThrow();
    await expect(addCategory(db, 'x'.repeat(13))).rejects.toThrow();
    await expect(addCategory(db, '吃饭', now)).rejects.toThrow('分类名已存在');
    const c = await addCategory(db, 'x'.repeat(12), now);
    await expect(renameCategory(db, c.id, '吃饭', now)).rejects.toThrow('分类名已存在');
    await renameCategory(db, c.id, '新名', now);
    expect((await listCategories(db)).find((x) => x.id === c.id)?.name).toBe('新名');
  });

  it('addTemplate 后当天任务已生成', async () => {
    const tpl = await addTemplate(db, '高数', now);
    const tasks = await listTasksByDate(db, TODAY);
    expect(tasks.some((t) => t.templateId === tpl.id)).toBe(true);
  });

  it('renameTemplate / deleteTemplate 软删', async () => {
    const tpl = await addTemplate(db, '高数', now);
    clock += 1000;
    await renameTemplate(db, tpl.id, '高数2', now);
    expect((await listTemplates(db))[0].title).toBe('高数2');
    clock += 1000;
    await deleteTemplate(db, tpl.id, now);
    expect(await listTemplates(db)).toEqual([]);
    expect((await db.templates.get(tpl.id))?.deletedAt).toBe(clock);
  });

  it('deleteCategory 软删后 listCategories 不返回，listAllCategories 仍返回', async () => {
    clock += 1000;
    await deleteCategory(db, 'cat-fun', now);
    expect((await listCategories(db)).some((c) => c.id === 'cat-fun')).toBe(false);
    expect((await listAllCategories(db)).some((c) => c.id === 'cat-fun')).toBe(true);
  });
});

describe('任务', () => {
  it('ensureToday 落库幂等（两次新建 0），软删今日任务不复活', async () => {
    const tpl = await addTemplate(db, '英语', now);
    expect(await ensureToday(db, TODAY, now)).toBe(0);
    const tasks = await listTasksByDate(db, TODAY);
    expect(tasks).toHaveLength(1);
    clock += 1000;
    await deleteTask(db, tasks[0].id, now);
    expect(await ensureToday(db, TODAY, now)).toBe(0);
    expect(await listTasksByDate(db, TODAY)).toEqual([]);
    expect((await db.tasks.get(`tpl:${TODAY}:${tpl.id}`))?.deletedAt).toBe(clock);
  });

  it('toggleTask 切换 done 并更新 updatedAt；addAdhocTask 标题校验', async () => {
    const tpl = await addTemplate(db, '英语', now);
    const id = `tpl:${TODAY}:${tpl.id}`;
    clock += 500;
    await toggleTask(db, id, now);
    const t = await db.tasks.get(id);
    expect(t?.done).toBe(1);
    expect(t?.updatedAt).toBe(clock);
    clock += 500;
    await toggleTask(db, id, now);
    expect((await db.tasks.get(id))?.done).toBe(0);
    await expect(addAdhocTask(db, TODAY, 'x'.repeat(41), now)).rejects.toThrow();
    const ad = await addAdhocTask(db, TODAY, '买牛奶', now);
    expect(ad.source).toBe('adhoc');
  });
});

describe('支出', () => {
  it('addExpense 校验：金额 0/超限、分类已删、未来日期、2026-02-30、备注 101 字', async () => {
    const base = { date: TODAY, amountCents: 100, categoryId: 'cat-food', note: '' };
    await expect(addExpense(db, { ...base, amountCents: 0 }, now)).rejects.toThrow();
    await expect(addExpense(db, { ...base, amountCents: 10_000_000 }, now)).rejects.toThrow();
    clock += 1000;
    await deleteCategory(db, 'cat-fun', now);
    await expect(addExpense(db, { ...base, categoryId: 'cat-fun' }, now)).rejects.toThrow('分类不存在或已删除');
    await expect(addExpense(db, { ...base, date: '2999-01-01' }, now)).rejects.toThrow('请选择今天或过去的日期');
    await expect(addExpense(db, { ...base, date: '2026-02-30' }, now)).rejects.toThrow('请选择今天或过去的日期');
    await expect(addExpense(db, { ...base, note: 'x'.repeat(101) }, now)).rejects.toThrow('备注最多 100 字');
    const e = await addExpense(db, { ...base, date: '2026-01-15', amountCents: 1500, note: ' 午饭 ' }, now);
    expect(e.amountCents).toBe(1500);
    expect(e.note).toBe('午饭');
  });

  it('listExpenses 按月份前缀过滤、倒序、不含已删', async () => {
    await addExpense(db, { date: '2026-12-01', amountCents: 100, categoryId: 'cat-food', note: '' }, now);
    await addExpense(db, { date: '2026-11-30', amountCents: 200, categoryId: 'cat-food', note: '' }, now);
    expect((await listExpenses(db, '2026-12')).map((e) => e.date)).toEqual(['2026-12-01']);
    expect((await listExpenses(db)).map((e) => e.date)).toEqual(['2026-12-01', '2026-11-30']);
  });
});

describe('purgeTombstones / epoch / snapshot', () => {
  it('purgeTombstones 只删三表早于 cutoff 的墓碑、不删分类、不写 meta', async () => {
    const tpl = await addTemplate(db, '高数', now);
    const tpl2 = await addTemplate(db, '英语', now);
    const taskId = `tpl:${TODAY}:${tpl2.id}`;
    clock = 10_000;
    await deleteTemplate(db, tpl.id, now);
    await deleteTask(db, taskId, now);
    clock = 20_000;
    await deleteCategory(db, 'cat-fun', now);
    const r = await purgeTombstones(db, 15_000);
    expect(r.removed).toBe(2);
    expect(await db.templates.get(tpl.id)).toBeUndefined();
    expect(await db.tasks.get(taskId)).toBeUndefined();
    expect((await db.categories.get('cat-fun'))?.deletedAt).toBe(20_000);
    expect(await db.meta.get('snapshot.epoch')).toBeUndefined();
    expect(await db.meta.get('seed.categories.v1')).toBeTruthy();
  });

  it('getEpoch 默认 1，setEpoch 后读回一致', async () => {
    expect(await getEpoch(db)).toBe(1);
    await setEpoch(db, 7);
    expect(await getEpoch(db)).toBe(7);
  });

  it('buildLocalSnapshot：空库 updatedAt===0；有记录时取四表最大 updatedAt；两次调用完全相同', async () => {
    const empty = await buildLocalSnapshot(db);
    expect(empty.updatedAt).toBe(0);
    expect(empty.epoch).toBe(1);

    const base = Date.now();
    clock = base;
    const tpl = await addTemplate(db, '高数', now);
    clock = base + 9_000;
    await toggleTask(db, `tpl:${TODAY}:${tpl.id}`, now);
    const s1 = await buildLocalSnapshot(db);
    const s2 = await buildLocalSnapshot(db);
    expect(s1.updatedAt).toBe(base + 9_000);
    expect(JSON.stringify(s1)).toBe(JSON.stringify(s2));
  });
});
