import { useEffect, useMemo, useRef, useState } from 'react';
import { createDB } from './db/schema';
import { ensureToday, seedBuiltins } from './db/repo';
import { todayKey } from './domain/date';
import { afterWrite } from './state/actions';
import { notifyChange } from './state/store';
import { isConfigured, resetRetry, scheduleSync, syncNow } from './sync/sync';
import { ToastHost } from './ui/components';
import { ExpenseSheet } from './ui/ExpenseSheet';
import { ExpensesTab } from './ui/ExpensesTab';
import { SettingsTab } from './ui/SettingsTab';
import { StatsTab } from './ui/StatsTab';
import { TodayTab } from './ui/TodayTab';

type Tab = 'today' | 'expenses' | 'stats' | 'settings';

const TABS: Array<{ key: Tab; label: string }> = [
  { key: 'today', label: '今日' },
  { key: 'expenses', label: '明细' },
  { key: 'stats', label: '统计' },
  { key: 'settings', label: '设置' },
];

export default function App() {
  const db = useMemo(() => createDB(), []);
  const [ready, setReady] = useState(false);
  const [tab, setTab] = useState<Tab>('today');
  const [today, setToday] = useState(() => todayKey());
  const todayRef = useRef(today);
  const [sheetOpen, setSheetOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    void (async () => {
      await seedBuiltins(db);
      await ensureToday(db, todayKey());
      if (!alive) return;
      notifyChange();
      setReady(true);
      if (isConfigured()) void syncNow(db);
    })();

    const tick = () => {
      const k = todayKey();
      if (k !== todayRef.current) {
        todayRef.current = k;
        setToday(k);
        void ensureToday(db, k).then(() => afterWrite(db));
      }
    };
    const timer = setInterval(tick, 60_000);
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      tick();
      if (isConfigured()) scheduleSync(db);
    };
    const onOnline = () => {
      resetRetry();
      if (isConfigured()) scheduleSync(db);
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
    };
  }, [db]);

  return (
    <div className="min-h-full bg-slate-100">
      <main className="mx-auto max-w-md px-4 pb-28 pt-5">
        {!ready ? (
          <div className="py-24 text-center text-sm text-slate-400">正在加载…</div>
        ) : tab === 'today' ? (
          <TodayTab db={db} today={today} onOpenExpense={() => setSheetOpen(true)} />
        ) : tab === 'expenses' ? (
          <ExpensesTab db={db} />
        ) : tab === 'stats' ? (
          <StatsTab db={db} />
        ) : (
          <SettingsTab db={db} />
        )}
      </main>

      <nav className="fixed inset-x-0 bottom-0 z-20 border-t border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-md">
          {TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              className={`flex-1 py-3 text-sm ${tab === t.key ? 'font-semibold text-teal-700' : 'text-slate-400 hover:text-slate-600'}`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </nav>

      <ExpenseSheet db={db} open={sheetOpen} onClose={() => setSheetOpen(false)} />
      <ToastHost />
    </div>
  );
}
