import { describe, expect, it } from 'vitest';
import type { Category, DataSnapshot, Task } from '../db/schema';
import { canonicalStringify, mergeRecords, mergeSnapshot } from './merge';

const cat = (id: string, name: string, updatedAt: number, deletedAt: number | null = null): Category => ({
  id,
  name,
  order: 1,
  isBuiltin: 0,
  createdAt: 1,
  updatedAt,
  deletedAt,
});

const task = (id: string, done: 0 | 1, updatedAt: number, deletedAt: number | null = null): Task => ({
  id,
  date: '2026-12-17',
  title: '任务',
  templateId: null,
  source: 'adhoc',
  order: 1,
  done,
  createdAt: 1,
  updatedAt,
  deletedAt,
});

const snap = (over: Partial<DataSnapshot> = {}): DataSnapshot => ({
  schemaVersion: 1,
  epoch: 1,
  updatedAt: 0,
  templates: [],
  tasks: [],
  expenses: [],
  categories: [],
  ...over,
});

describe('mergeRecords', () => {
  it('新 updatedAt 覆盖旧；旧版本不覆盖新版本', () => {
    const a = [cat('c1', '吃饭', 10)];
    const b = [cat('c1', '吃饭改', 20)];
    expect(mergeRecords(a, b)[0].name).toBe('吃饭改');
    expect(mergeRecords(b, a)[0].name).toBe('吃饭改');
  });

  it('墓碑胜出', () => {
    const live = [cat('c1', '吃饭', 10)];
    const tomb = [cat('c1', '吃饭', 20, 20)];
    expect(mergeRecords(live, tomb)[0].deletedAt).toBe(20);
    expect(mergeRecords(tomb, live)[0].deletedAt).toBe(20);
  });

  it('updatedAt 相同且同为活记录：canonicalStringify 大者胜且双向一致', () => {
    const a = [cat('c1', '吃饭', 10)];
    const b = [cat('c1', '交通', 10)];
    const r1 = mergeRecords(a, b);
    const r2 = mergeRecords(b, a);
    expect(canonicalStringify(r1)).toBe(canonicalStringify(r2));
    const winner = canonicalStringify(a[0]) >= canonicalStringify(b[0]) ? a[0] : b[0];
    expect(r1[0].name).toBe(winner.name);
  });

  it('updatedAt 相同、一活一墓碑：墓碑胜出（双向）', () => {
    const live = [cat('c1', '吃饭', 10)];
    const tomb = [cat('c1', '吃饭', 10, 10)];
    expect(mergeRecords(live, tomb)[0].deletedAt).toBe(10);
    expect(mergeRecords(tomb, live)[0].deletedAt).toBe(10);
  });

  it('幂等', () => {
    const a = [cat('c1', '吃饭', 10), cat('c2', '交通', 10)];
    const b = [cat('c1', '吃饭2', 12)];
    const once = mergeRecords(a, b);
    expect(mergeRecords(once, once)).toEqual(once);
  });

  it('交换律', () => {
    const a = [cat('c1', 'A', 10), cat('c2', 'B', 20)];
    const b = [cat('c1', 'A2', 10), cat('c3', 'C', 30)];
    expect(canonicalStringify(mergeRecords(a, b))).toBe(canonicalStringify(mergeRecords(b, a)));
  });

  it('新增 id 并集且输出按 id 升序（输入乱序结果相同）', () => {
    const a = [cat('c2', 'B', 10)];
    const b = [cat('c1', 'A', 10), cat('c3', 'C', 10)];
    const r1 = mergeRecords(a, b).map((r) => r.id);
    const r2 = mergeRecords([...b].reverse(), [...a]).map((r) => r.id);
    expect(r1).toEqual(['c1', 'c2', 'c3']);
    expect(r2).toEqual(['c1', 'c2', 'c3']);
  });

  it('新设备 seed（updatedAt=0）不覆盖远端改名/墓碑', () => {
    const local = [cat('c1', '吃饭', 0), cat('c2', '交通', 0)];
    const remote = [cat('c1', '伙食', 100), cat('c2', '交通', 100, 100)];
    const out = mergeRecords(local, remote);
    expect(out.find((c) => c.id === 'c1')?.name).toBe('伙食');
    expect(out.find((c) => c.id === 'c2')?.deletedAt).toBe(100);
  });
});

describe('mergeSnapshot', () => {
  it('epoch 相同：LWW 并集，epoch 不变', () => {
    const a = snap({ tasks: [task('t1', 0, 10)] });
    const b = snap({ tasks: [task('t2', 1, 10)] });
    const m = mergeSnapshot(a, b);
    expect(m.epoch).toBe(1);
    expect(m.tasks.map((t) => t.id)).toEqual(['t1', 't2']);
  });

  it('epoch 不同：高 epoch 快照整体胜出（低端独有记录丢弃），双向一致', () => {
    const low = snap({ epoch: 1, tasks: [task('t1', 0, 10), task('tLowOnly', 1, 10)] });
    const high = snap({ epoch: 2, tasks: [task('t1', 1, 20)] });
    const m1 = mergeSnapshot(low, high);
    const m2 = mergeSnapshot(high, low);
    expect(m1.epoch).toBe(2);
    expect(m1.tasks.map((t) => t.id)).toEqual(['t1']);
    expect(canonicalStringify(m1)).toBe(canonicalStringify(m2));
  });

  it('幂等与结合律（epoch 相同组 + 混合 epoch 组）', () => {
    const A = snap({ epoch: 1, tasks: [task('t1', 0, 10)] });
    const B = snap({ epoch: 1, tasks: [task('t1', 1, 12), task('t2', 0, 5)] });
    const C = snap({ epoch: 1, tasks: [task('t3', 1, 7)] });
    const left = mergeSnapshot(mergeSnapshot(A, B), C);
    const right = mergeSnapshot(A, mergeSnapshot(B, C));
    expect(canonicalStringify(left)).toBe(canonicalStringify(right));
    expect(canonicalStringify(mergeSnapshot(left, left))).toBe(canonicalStringify(left));

    const D = snap({ epoch: 3, tasks: [task('t9', 1, 99)] });
    const l2 = mergeSnapshot(mergeSnapshot(A, D), C);
    const r2 = mergeSnapshot(A, mergeSnapshot(D, C));
    expect(canonicalStringify(l2)).toBe(canonicalStringify(r2));
    expect(l2.epoch).toBe(3);
  });

  it('不同键序的同一快照 canonicalStringify 相等', () => {
    const a = { b: 1, a: { d: 2, c: [3, 1] } };
    const b = { a: { c: [3, 1], d: 2 }, b: 1 };
    expect(canonicalStringify(a)).toBe(canonicalStringify(b));
  });
});
