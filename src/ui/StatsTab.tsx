import { useEffect, useState } from 'react';
import type { Category, Expense, RiqingDB } from '../db/schema';
import { listAllCategories, listExpenses } from '../db/repo';
import { monthKey, todayKey } from '../domain/date';
import { formatCents } from '../domain/money';
import { categoryBreakdown, monthTotalCents, sumCents, type CatSlice } from '../domain/stats';
import { useDbVersion } from '../state/store';
import { EmptyState } from './components';

export function StatsTab({ db }: { db: RiqingDB }) {
  const version = useDbVersion();
  const today = todayKey();
  const ym = monthKey(today);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [cats, setCats] = useState<Category[]>([]);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const [exps, cs] = await Promise.all([listExpenses(db), listAllCategories(db)]);
      if (!alive) return;
      setExpenses(exps);
      setCats(cs);
    })();
    return () => {
      alive = false;
    };
  }, [db, version]);

  const todayTotal = sumCents(expenses.filter((e) => e.date === today));
  const monthTotal = monthTotalCents(expenses, ym);
  const slices: CatSlice[] = categoryBreakdown(expenses, cats, ym);

  return (
    <div className="space-y-3">
      <header className="px-1">
        <h1 className="text-xl font-semibold text-slate-900">统计</h1>
        <p className="text-xs text-slate-400">{ym}</p>
      </header>

      <div className="grid grid-cols-2 gap-3">
        <div className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-100">
          <p className="text-xs text-slate-400">今日支出</p>
          <p className="mt-1 text-xl font-semibold text-slate-900">{formatCents(todayTotal)}</p>
        </div>
        <div className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-100">
          <p className="text-xs text-slate-400">本月支出</p>
          <p className="mt-1 text-xl font-semibold text-slate-900">{formatCents(monthTotal)}</p>
        </div>
      </div>

      <section className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-100">
        <h2 className="mb-3 text-sm font-semibold text-slate-800">本月分类占比</h2>
        {slices.length === 0 ? (
          <EmptyState text="本月还没有支出" />
        ) : (
          <ul className="space-y-3">
            {slices.map((s) => (
              <li key={s.categoryId}>
                <div className="flex items-baseline justify-between text-sm">
                  <span className="text-slate-700">
                    {s.name}
                    {s.deleted ? <span className="ml-1 text-xs text-slate-400">（已删除）</span> : null}
                  </span>
                  <span className="text-slate-500">
                    {formatCents(s.cents)} · <span className="font-medium text-slate-800">{s.percent.toFixed(1)}%</span>
                  </span>
                </div>
                <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-slate-100">
                  <div className="h-full rounded-full bg-teal-600" style={{ width: `${Math.min(100, s.percent)}%` }} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
