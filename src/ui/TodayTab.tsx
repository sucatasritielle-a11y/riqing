import { useEffect, useState } from 'react';
import type { RiqingDB, Task } from '../db/schema';
import { addAdhocTask, deleteTask, listExpenses, listTasksByDate, toggleTask } from '../db/repo';
import { formatDateLabel } from '../domain/date';
import { formatCents } from '../domain/money';
import { sumCents } from '../domain/stats';
import { afterWrite } from '../state/actions';
import { useDbVersion } from '../state/store';
import { syncNow } from '../sync/sync';
import { ConfirmDialog, EmptyState, SyncStatusBar, toast } from './components';

const HINT_KEY = 'riqing.hint.v1';
const SAVED_HINT_KEY = 'riqing.hint.saved.v1';

function isStandalone(): boolean {
  try {
    if (typeof window !== 'undefined' && window.matchMedia('(display-mode: standalone)').matches) return true;
  } catch {
    /* ignore */
  }
  return Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
}

export function TodayTab({ db, today, onOpenExpense }: { db: RiqingDB; today: string; onOpenExpense: () => void }) {
  const version = useDbVersion();
  const [tasks, setTasks] = useState<Task[]>([]);
  const [todayTotal, setTodayTotal] = useState(0);
  const [newTitle, setNewTitle] = useState('');
  const [addError, setAddError] = useState('');
  const [showHint, setShowHint] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<Task | null>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const [ts, exps] = await Promise.all([listTasksByDate(db, today), listExpenses(db, today)]);
      if (!alive) return;
      setTasks(ts);
      setTodayTotal(sumCents(exps));
    })();
    return () => {
      alive = false;
    };
  }, [db, today, version]);

  useEffect(() => {
    try {
      if (!isStandalone() && !localStorage.getItem(HINT_KEY)) setShowHint(true);
    } catch {
      /* ignore */
    }
  }, []);

  const doneCount = tasks.filter((t) => t.done === 1).length;

  const dismissHint = () => {
    try {
      localStorage.setItem(HINT_KEY, '1');
    } catch {
      /* ignore */
    }
    setShowHint(false);
  };

  const onToggle = async (t: Task) => {
    try {
      await toggleTask(db, t.id);
      afterWrite(db);
      try {
        if (!localStorage.getItem(SAVED_HINT_KEY)) {
          localStorage.setItem(SAVED_HINT_KEY, '1');
          toast('已记录。提醒：Safari 与主屏应用的数据不互通，换入口前请先在设置里导出备份或开启同步');
        }
      } catch {
        /* ignore */
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : '操作失败');
    }
  };

  const onAdd = async () => {
    const t = newTitle.trim();
    if (t.length < 1 || t.length > 40) {
      setAddError('任务标题需为 1–40 字');
      return;
    }
    try {
      await addAdhocTask(db, today, t);
      setNewTitle('');
      setAddError('');
      afterWrite(db);
    } catch (e) {
      setAddError(e instanceof Error ? e.message : '添加失败');
    }
  };

  return (
    <div className="space-y-3">
      <header className="flex items-end justify-between px-1">
        <div>
          <p className="text-xs text-slate-400">{today}</p>
          <h1 className="text-xl font-semibold text-slate-900">{formatDateLabel(today)}</h1>
        </div>
        <p className="text-sm text-slate-500">
          已完成 <span className="font-semibold text-teal-700">{doneCount}</span> / {tasks.length}
        </p>
      </header>

      <SyncStatusBar onRetry={() => void syncNow(db)} />

      {showHint ? (
        <div className="flex items-start gap-2 rounded-xl bg-teal-50 px-3 py-2.5 text-xs leading-relaxed text-teal-800">
          <span className="flex-1">建议先把日清添加到主屏幕，再开始记录——Safari 与主屏应用的数据不互通。</span>
          <button type="button" className="shrink-0 rounded-md bg-white/70 px-2 py-1 font-medium hover:bg-white" onClick={dismissHint}>
            知道了
          </button>
        </div>
      ) : null}

      <section className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-100">
        <h2 className="mb-3 text-sm font-semibold text-slate-800">今日清单</h2>
        {tasks.length === 0 ? (
          <EmptyState text="去设置添加每天固定任务，或在下方直接添加临时任务" />
        ) : (
          <ul className="space-y-1.5">
            {tasks.map((t) => (
              <li key={t.id} className="flex items-center gap-3 rounded-xl px-2 py-2 hover:bg-slate-50">
                <button
                  type="button"
                  aria-label={t.done === 1 ? '取消完成' : '标记完成'}
                  onClick={() => void onToggle(t)}
                  className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border text-xs ${
                    t.done === 1 ? 'border-teal-700 bg-teal-700 text-white' : 'border-slate-300 bg-white text-transparent'
                  }`}
                >
                  ✓
                </button>
                <span className={`min-w-0 flex-1 truncate text-sm ${t.done === 1 ? 'text-slate-400 line-through' : 'text-slate-800'}`}>{t.title}</span>
                <span className="shrink-0 text-[10px] text-slate-300">{t.source === 'template' ? '固定' : '临时'}</span>
                <button
                  type="button"
                  aria-label="删除任务"
                  className="shrink-0 rounded-md px-1.5 py-1 text-xs text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                  onClick={() => setPendingDelete(t)}
                >
                  删除
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="mt-3 flex gap-2">
          <input
            value={newTitle}
            onChange={(e) => {
              setNewTitle(e.target.value);
              setAddError('');
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void onAdd();
            }}
            placeholder="+ 添加临时任务（1–40 字）"
            className="min-w-0 flex-1 rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-teal-600"
          />
          <button type="button" onClick={() => void onAdd()} className="shrink-0 rounded-xl bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800">
            添加
          </button>
        </div>
        {addError ? <p className="mt-1.5 text-xs text-rose-600">{addError}</p> : null}
      </section>

      <section className="rounded-2xl bg-gradient-to-br from-teal-700 to-teal-800 p-4 text-white shadow-sm">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-xs text-teal-100">今日支出</p>
            <p className="mt-1 text-2xl font-semibold tracking-tight">{formatCents(todayTotal)}</p>
          </div>
          <button type="button" onClick={onOpenExpense} className="rounded-xl bg-white/15 px-4 py-2.5 text-sm font-medium hover:bg-white/25">
            记一笔
          </button>
        </div>
      </section>

      <ConfirmDialog
        open={pendingDelete !== null}
        title="删除任务"
        message={`确定删除「${pendingDelete?.title ?? ''}」吗？`}
        confirmText="删除"
        danger
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          const t = pendingDelete;
          setPendingDelete(null);
          if (!t) return;
          void deleteTask(db, t.id).then(() => afterWrite(db));
        }}
      />
    </div>
  );
}
