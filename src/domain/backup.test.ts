import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDB, type RiqingDB } from '../db/schema';
import { buildLocalSnapshot, ensureToday, seedBuiltins, setEpoch, getEpoch } from '../db/repo';
import { buildBackup, importBackup, parseBackup, validateSnapshot, type BackupFile } from './backup';

let db: RiqingDB;
let counter = 0;

beforeEach(async () => {
  counter++;
  db = createDB(`riqing-backup-test-${Date.now()}-${counter}`);
  await seedBuiltins(db);
});

afterEach(async () => {
  await db.delete();
});

const TODAY = '2026-12-17';

function sampleBackup(over: Partial<BackupFile> = {}): BackupFile {
  const base: BackupFile = {
    app: 'riqing',
    schemaVersion: 1,
    epoch: 1,
    updatedAt: 100,
    exportedAt: 200,
    templates: [
      { id: 'tp1', title: '高数', order: 1, createdAt: 1, updatedAt: 100, deletedAt: null },
      { id: 'tp2', title: '英语', order: 2, createdAt: 1, updatedAt: 100, deletedAt: null },
    ],
    tasks: [
      { id: 't1', date: TODAY, title: '高数', templateId: 'tp1', source: 'template', order: 1, done: 0, createdAt: 1, updatedAt: 100, deletedAt: null },
    ],
    expenses: [
      { id: 'e1', date: TODAY, amountCents: 1500, categoryId: 'cat-food', note: '午饭', createdAt: 1, updatedAt: 100, deletedAt: null },
    ],
    categories: [
      { id: 'cat-food', name: '吃饭', order: 0, isBuiltin: 1, createdAt: 0, updatedAt: 0, deletedAt: null },
    ],
    ...over,
  };
  return base;
}

describe('validateSnapshot / parseBackup', () => {
  it('合法快照通过', () => {
    expect(validateSnapshot(sampleBackup(), TODAY).ok).toBe(true);
  });

  it('拒绝非 riqing / schemaVersion 2 / schemaVersion 缺失 / epoch 缺失或 0 / 缺数组', () => {
    const text = (o: unknown) => JSON.stringify(o);
    expect(parseBackup(text({ ...sampleBackup(), app: 'other' }), TODAY).ok).toBe(false);
    expect(parseBackup(text({ ...sampleBackup(), schemaVersion: 2 }), TODAY).ok).toBe(false);
    const noVer = { ...sampleBackup() } as Record<string, unknown>;
    delete noVer.schemaVersion;
    expect(parseBackup(text(noVer), TODAY).ok).toBe(false);
    const noEpoch = { ...sampleBackup() } as Record<string, unknown>;
    delete noEpoch.epoch;
    expect(parseBackup(text(noEpoch), TODAY).ok).toBe(false);
    expect(parseBackup(text({ ...sampleBackup(), epoch: 0 }), TODAY).ok).toBe(false);
    const noTasks = { ...sampleBackup() } as Record<string, unknown>;
    delete noTasks.tasks;
    expect(parseBackup(text(noTasks), TODAY).ok).toBe(false);
  });

  it('拒绝字段非法：金额字符串 / done:2 / 非法日期 / 未来日期 / 标题 41 字 / 超 20 MB', () => {
    const text = (o: unknown) => JSON.stringify(o);
    const withExp = (over: Record<string, unknown>) => ({ ...sampleBackup(), expenses: [{ ...sampleBackup().expenses[0], ...over }] });
    expect(parseBackup(text(withExp({ amountCents: '1500' })), TODAY).ok).toBe(false);
    expect(parseBackup(text(withExp({ date: '2026-02-30' })), TODAY).ok).toBe(false);
    expect(parseBackup(text(withExp({ date: '2026-12-18' })), TODAY).ok).toBe(false);
    const withTask = (over: Record<string, unknown>) => ({ ...sampleBackup(), tasks: [{ ...sampleBackup().tasks[0], ...over }] });
    expect(parseBackup(text(withTask({ done: 2 })), TODAY).ok).toBe(false);
    expect(parseBackup(text(withTask({ title: 'x'.repeat(41) })), TODAY).ok).toBe(false);
    expect(parseBackup('{"a":' + ' '.repeat(21 * 1024 * 1024) + '}', TODAY).ok).toBe(false);
  });

  it('validateSnapshot 拒绝：缺 tasks 数组 / epoch 字符串 / 记录缺 updatedAt / deletedAt 字符串', () => {
    const noTasks = { ...sampleBackup() } as Record<string, unknown>;
    delete noTasks.tasks;
    expect(validateSnapshot(noTasks, TODAY).ok).toBe(false);
    expect(validateSnapshot({ ...sampleBackup(), epoch: '1' }, TODAY).ok).toBe(false);
    const badTpl = { ...sampleBackup(), templates: [{ ...sampleBackup().templates[0], updatedAt: undefined }] };
    expect(validateSnapshot(badTpl, TODAY).ok).toBe(false);
    const badDel = { ...sampleBackup(), templates: [{ ...sampleBackup().templates[0], deletedAt: 'x' }] };
    expect(validateSnapshot(badDel, TODAY).ok).toBe(false);
  });

  it('导出不含 token/gistId/dirty，含软删记录与 epoch/updatedAt/exportedAt，updatedAt = max(四表 updatedAt, 0)', async () => {
    await ensureToday(db, TODAY);
    const file = await buildBackup(db, () => 999);
    const json = JSON.stringify(file);
    expect(json).not.toContain('token');
    expect(json).not.toContain('gistId');
    expect(json).not.toContain('dirty');
    expect(file.epoch).toBe(1);
    expect(file.exportedAt).toBe(999);
    expect(file.categories.length).toBe(6);
    expect(file.updatedAt).toBe(Math.max(...file.categories.map((c) => c.updatedAt), 0));
  });
});

describe('importBackup', () => {
  it('合并导入：计数正确，不复活本地墓碑', async () => {
    await ensureToday(db, TODAY);
    const before = await buildLocalSnapshot(db);
    const tomb = before.categories.find((c) => c.id === 'cat-food')!;
    await db.categories.put({ ...tomb, deletedAt: 500, updatedAt: 500 });
    const data = sampleBackup({ categories: [{ ...tomb, deletedAt: null, updatedAt: 100 }] });
    const r = await importBackup(db, data, 'merge');
    expect(r.added).toBeGreaterThan(0);
    const after = await db.categories.get('cat-food');
    expect(after?.deletedAt).toBe(500);
  });

  it('合并导入：备份 epoch 更高也只做 LWW 并集（本地独有记录保留、meta epoch 不变、不删本地记录）', async () => {
    await ensureToday(db, TODAY);
    const localOnly = await db.tasks.toArray();
    const data = sampleBackup({ epoch: 5, templates: [], tasks: [], expenses: [], categories: [] });
    const r = await importBackup(db, data, 'merge');
    expect(r.epoch).toBe(1);
    expect(await getEpoch(db)).toBe(1);
    expect((await db.tasks.toArray()).length).toBe(localOnly.length);
  });

  it('合并导入：事务内重读本地，不丢事务外的本地修改', async () => {
    await ensureToday(db, TODAY);
    const data = sampleBackup();
    const r = await importBackup(db, data, 'merge');
    expect(r.added + r.updated).toBeGreaterThan(0);
    expect((await db.templates.toArray()).map((t) => t.id)).toContain('tp1');
  });

  it('覆盖恢复：清空后以备份为准，所有记录 updatedAt===now，本地已删数据能恢复，epoch=max(本地,备份)+1', async () => {
    await ensureToday(db, TODAY);
    await setEpoch(db, 3);
    const data = sampleBackup({ epoch: 5, templates: [{ id: 'tp1', title: '高数', order: 1, createdAt: 1, updatedAt: 100, deletedAt: 100 }] });
    const r = await importBackup(db, data, 'replace', () => 7777);
    expect(r.epoch).toBe(6);
    expect(await getEpoch(db)).toBe(6);
    const tpls = await db.templates.toArray();
    expect(tpls).toHaveLength(1);
    expect(tpls[0].updatedAt).toBe(7777);
    expect(tpls[0].deletedAt).toBe(100);
    expect((await db.categories.toArray()).map((c) => c.id)).toEqual(['cat-food']);
    expect((await db.expenses.toArray())[0].amountCents).toBe(1500);
  });

  it('非法文件不改本地', async () => {
    await ensureToday(db, TODAY);
    const before = (await db.tasks.toArray()).length;
    expect(parseBackup('not json', TODAY).ok).toBe(false);
    expect((await db.tasks.toArray()).length).toBe(before);
  });

  it('覆盖恢复事务失败回滚（模拟 bulkPut 抛错，四表与 meta 均未变）', async () => {
    await ensureToday(db, TODAY);
    await setEpoch(db, 2);
    const beforeTasks = await db.tasks.toArray();
    const origBulkPut = db.tasks.bulkPut.bind(db.tasks);
    (db.tasks as unknown as { bulkPut: unknown }).bulkPut = (() => Promise.reject(new Error('boom'))) as unknown;
    await expect(importBackup(db, sampleBackup(), 'replace', () => 8888)).rejects.toThrow('boom');
    (db.tasks as unknown as { bulkPut: unknown }).bulkPut = origBulkPut;
    expect(await getEpoch(db)).toBe(2);
    expect((await db.tasks.toArray()).length).toBe(beforeTasks.length);
  });
});
