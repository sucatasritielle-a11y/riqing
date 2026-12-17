import { useEffect, useState } from 'react';
import type { Category, RiqingDB } from '../db/schema';
import { addExpense, listCategories } from '../db/repo';
import { formatDateLabel, todayKey } from '../domain/date';
import { parseYuanToCents } from '../domain/money';
import { afterWrite } from '../state/actions';
import { toast } from './components';

export function ExpenseSheet({ db, open, onClose }: { db: RiqingDB; open: boolean; onClose: () => void }) {
  const today = todayKey();
  const [amount, setAmount] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [note, setNote] = useState('');
  const [date, setDate] = useState(today);
  const [error, setError] = useState('');
  const [cats, setCats] = useState<Category[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setAmount('');
    setNote('');
    setDate(today);
    setError('');
    setSaving(false);
    void listCategories(db).then((list) => {
      setCats(list);
      setCategoryId(list.length > 0 ? list[0].id : '');
    });
  }, [open, db, today]);

  if (!open) return null;

  const save = async () => {
    const parsed = parseYuanToCents(amount);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    if (!categoryId) {
      setError('请选择分类');
      return;
    }
    if (!date || date > today) {
      setError('请选择今天或过去的日期');
      return;
    }
    if (note.trim().length > 100) {
      setError('备注最多 100 字');
      return;
    }
    setSaving(true);
    try {
      await addExpense(db, { date, amountCents: parsed.cents, categoryId, note });
      afterWrite(db);
      toast(date === today ? '已记一笔' : `已记入 ${formatDateLabel(date)}`);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败');
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-30 flex items-end justify-center bg-slate-900/40 sm:items-center" onClick={onClose}>
      <div className="w-full max-w-md rounded-t-2xl bg-white p-5 shadow-xl sm:rounded-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-slate-900">记一笔</h2>
          <button type="button" className="rounded-md px-2 py-1 text-sm text-slate-400 hover:bg-slate-100" onClick={onClose}>
            关闭
          </button>
        </div>

        <label className="mt-4 block text-xs text-slate-500">金额（元）</label>
        <input
          autoFocus
          inputMode="decimal"
          value={amount}
          onChange={(e) => {
            setAmount(e.target.value);
            setError('');
          }}
          placeholder="0.00"
          className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-lg font-medium outline-none focus:border-teal-600"
        />

        <label className="mt-3 block text-xs text-slate-500">分类</label>
        {cats.length === 0 ? (
          <p className="mt-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-700">请先到设置添加分类</p>
        ) : (
          <div className="mt-2 flex flex-wrap gap-2">
            {cats.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => setCategoryId(c.id)}
                className={`rounded-full px-3 py-1.5 text-sm ring-1 transition ${
                  categoryId === c.id ? 'bg-teal-700 text-white ring-teal-700' : 'bg-white text-slate-600 ring-slate-200 hover:bg-slate-50'
                }`}
              >
                {c.name}
              </button>
            ))}
          </div>
        )}

        <label className="mt-3 block text-xs text-slate-500">备注（可空）</label>
        <input
          value={note}
          maxLength={100}
          onChange={(e) => setNote(e.target.value)}
          placeholder="例如：午饭"
          className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-teal-600"
        />

        <label className="mt-3 block text-xs text-slate-500">日期</label>
        <input
          type="date"
          value={date}
          max={today}
          onChange={(e) => {
            setDate(e.target.value);
            setError('');
          }}
          className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-teal-600"
        />

        {error ? <p className="mt-2 text-sm text-rose-600">{error}</p> : null}

        <button
          type="button"
          disabled={saving || cats.length === 0}
          onClick={() => void save()}
          className="mt-5 w-full rounded-xl bg-teal-700 py-3 text-sm font-medium text-white hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {saving ? '保存中…' : '保存'}
        </button>
      </div>
    </div>
  );
}
