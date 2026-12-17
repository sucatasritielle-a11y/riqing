import type { DataSnapshot } from '../db/schema';

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(o).sort()) out[k] = sortKeys(o[k]);
    return out;
  }
  return v;
}

/** 对象键按字典序递归排序后 JSON.stringify；数组保持原序（顺序确定性由调用方保证：mergeRecords 按 id 升序） */
export function canonicalStringify(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

export interface Mergeable {
  id: string;
  updatedAt: number;
  deletedAt: number | null;
}

function cmpId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function pickWinner<T extends Mergeable>(a: T, b: T): T {
  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt ? a : b;
  const aDel = a.deletedAt !== null;
  const bDel = b.deletedAt !== null;
  if (aDel !== bDel) return aDel ? a : b; // 平局墓碑优先
  return canonicalStringify(a) >= canonicalStringify(b) ? a : b;
}

/** 按 id 并集；updatedAt 大者胜；相等时墓碑优先，再比 canonicalStringify 字典序；输出按 id 升序 */
export function mergeRecords<T extends Mergeable>(local: T[], remote: T[]): T[] {
  const map = new Map<string, T>();
  for (const r of local) map.set(r.id, r);
  for (const r of remote) {
    const cur = map.get(r.id);
    map.set(r.id, cur ? pickWinner(cur, r) : r);
  }
  return [...map.values()].sort((a, b) => cmpId(a.id, b.id));
}

/**
 * 快照级合并：
 * - epoch 不同 → 高 epoch 快照整体胜出（低 epoch 端独有记录视为被覆盖丢弃）
 * - epoch 相同 → 四表 LWW 并集；schemaVersion/updatedAt 取 max；epoch 不变
 * 满足幂等、交换律、结合律。
 */
export function mergeSnapshot(local: DataSnapshot, remote: DataSnapshot): DataSnapshot {
  if (local.epoch > remote.epoch) return local;
  if (remote.epoch > local.epoch) return remote;
  return {
    schemaVersion: 1,
    epoch: local.epoch,
    updatedAt: Math.max(local.updatedAt, remote.updatedAt),
    templates: mergeRecords(local.templates, remote.templates),
    tasks: mergeRecords(local.tasks, remote.tasks),
    expenses: mergeRecords(local.expenses, remote.expenses),
    categories: mergeRecords(local.categories, remote.categories),
  };
}
