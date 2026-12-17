import { useEffect, useMemo, useState } from 'react';
import type { Category, Expense, RiqingDB } from '../db/schema';
import { deleteExpense, listAllCategories, listExpenses } from '../db/repo';
import { monthKey, todayKey } from '../domain/date';
import { formatCents } from '../domain/money';
import { afterWrite } from '../state/actions';
import { useDbVersion } from '../state/store';
import { ConfirmDialog, EmptyState } from './components';

type Filter = 'month' | 'last' | 'all';

export function ExpensesTab({ db }: { db: RiqingDB }) {
  const version = useDbVersion();
  const today = todayKey();
  const thisMonth = monthKey(today);
  const lastMonth = shiftMonth(today, -1);
  const [filter, setFilter] = useState<Filter>('month');
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [cats, setCats] = useState<Category[]>([]);
  const [pendingDelete, setPendingDelete] = useState<Expense | null>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const ym = filter === 'month' ? thisMonth : filter === 'last' ? lastMonth : undefined;
      const [exps, cs] = await Promise.all([listExpenses(db, ym), listAllCategories(db)]);
      if (!alive) return;
      setExpenses(exps);
      setCats(cs);
    })();
    return () => {
      alive = false;
    };
  }, [db, filter, thisMonth, lastMonth, version]);

  const catMap = useMemo(() => new Map(cats.map((c) => [c.id, c])), [cats]);
  const groups = useMemo(() => {
    const m = new Map<string, Expense[]>();
    for (const e of expenses) {
      const arr = m.get(e.date) ?? [];
      arr.push(e);
      m.set(e.date, arr);
    }
    return [...m.entries()];
  }, [expenses]);

  return (
    <div className="space-y-3">
      <header className="flex items-center justify-between px-1">
        <h1 className="text-xl font-semibold text-slate-900">明细</h1>
        <select
          value={filter}
          onChange={(e) => setFilter(e.target.value as Filter)}
          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm text-slate-600 outline-none"
        >
          <option value="month">本月</option>
          <option value="last">上月</option>
          <option value="all">全部</option>
        </select>
      </header>

      {expenses.length === 0 ? (
        <EmptyState text="还没有记账" />
      ) : (
        groups.map(([date, items]) => (
          <section key={date} className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-100">
            <h2 className="mb-2 text-xs font-medium text-slate-400">{date}</h2>
            <ul className="divide-y divide-slate-50">
              {items.map((e) => {
                const c = catMap.get(e.categoryId);
                const name = c ? (c.deletedAt !== null ? `${c.name}（已删除）` : c.name) : '未知分类';
                return (
                  <li key={e.id} className="flex items-center gap-3 py-2">
                    <span className="shrink-0 rounded-md bg-slate-100 px-2 py-0.5 text-xs text-slate-600">{name}</span>
                    <span className="min-w-0 flex-1 truncate text-sm text-slate-700">{e.note || '—'}</span>
                    <span className="shrink-0 text-sm font-medium text-slate-900">{formatCents(e.amountCents)}</span>
                    <button
                      type="button"
                      className="shrink-0 rounded-md px-1.5 py-1 text-xs text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                      onClick={() => setPendingDelete(e)}
                    >
                      删除
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))
      )}

      <ConfirmDialog
        open={pendingDelete !== null}
        title="删除这笔支出"
        message={`确定删除这笔 ${pendingDelete ? formatCents(pendingDelete.amountCents) : ''} 的支出吗？`}
        confirmText="删除"
        danger
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          const e = pendingDelete;
          setPendingDelete(null);
          if (!e) return;
          void deleteExpense(db, e.id).then(() => afterWrite(db));
        }}
      />
    </div>
  );
}

/** 'YYYY-MM-DD' → 偏移月份后的 'YYYY-MM' */
function shiftMonth(dateKey: string, delta: number): string {
  const [y, m] = dateKey.split('-').map(Number);
  const dt = new Date(y, m - 1 + delta, 1);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
}
