import type { Category, Expense } from '../db/schema';

export function sumCents(expenses: Expense[]): number {
  let sum = 0;
  for (const e of expenses) {
    if (e.deletedAt === null) sum += e.amountCents;
  }
  return sum;
}

export function monthTotalCents(expenses: Expense[], ym: string): number {
  let sum = 0;
  for (const e of expenses) {
    if (e.deletedAt === null && e.date.startsWith(ym)) sum += e.amountCents;
  }
  return sum;
}

export interface CatSlice {
  categoryId: string;
  name: string;
  deleted: boolean;
  cents: number;
  percent: number;
}

export function categoryBreakdown(expenses: Expense[], allCategories: Category[], ym: string): CatSlice[] {
  const sums = new Map<string, number>();
  let total = 0;
  for (const e of expenses) {
    if (e.deletedAt !== null || !e.date.startsWith(ym)) continue;
    sums.set(e.categoryId, (sums.get(e.categoryId) ?? 0) + e.amountCents);
    total += e.amountCents;
  }
  if (total <= 0) return [];
  const catMap = new Map(allCategories.map((c) => [c.id, c]));
  const out: CatSlice[] = [];
  for (const [categoryId, cents] of sums) {
    const cat = catMap.get(categoryId);
    out.push({
      categoryId,
      name: cat ? cat.name : '未知分类',
      deleted: cat ? cat.deletedAt !== null : false,
      cents,
      percent: Math.round((cents / total) * 1000) / 10,
    });
  }
  out.sort((a, b) => b.cents - a.cents || (a.categoryId < b.categoryId ? -1 : 1));
  return out;
}
