import { useSyncExternalStore, type ReactNode } from 'react';
import { formatDateTime } from '../domain/date';
import { getSyncState } from '../sync/sync';
import { useDbVersion } from '../state/store';

/* ---------- Toast ---------- */
interface ToastItem {
  id: number;
  text: string;
}
let currentToast: ToastItem | null = null;
const toastSubs = new Set<() => void>();
let toastTimer: ReturnType<typeof setTimeout> | null = null;

export function toast(text: string): void {
  currentToast = { id: (currentToast?.id ?? 0) + 1, text };
  toastSubs.forEach((f) => f());
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    currentToast = null;
    toastSubs.forEach((f) => f());
  }, 3000);
}

export function ToastHost() {
  const t = useSyncExternalStore(
    (cb) => {
      toastSubs.add(cb);
      return () => {
        toastSubs.delete(cb);
      };
    },
    () => currentToast,
    () => currentToast,
  );
  if (!t) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-24 z-50 flex justify-center px-4">
      <div className="max-w-sm rounded-xl bg-slate-900/92 px-4 py-2.5 text-center text-sm text-white shadow-lg">{t.text}</div>
    </div>
  );
}

/* ---------- ConfirmDialog ---------- */
export function ConfirmDialog(props: {
  open: boolean;
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  if (!props.open) return null;
  const { title, message, confirmText = '确定', cancelText = '取消', danger, onConfirm, onCancel } = props;
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/40 p-4" onClick={onCancel}>
      <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
        <h3 className="text-base font-semibold text-slate-900">{title}</h3>
        <p className="mt-2 whitespace-pre-line text-sm leading-relaxed text-slate-600">{message}</p>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="rounded-lg px-4 py-2 text-sm text-slate-600 hover:bg-slate-100" onClick={onCancel}>
            {cancelText}
          </button>
          <button
            type="button"
            className={`rounded-lg px-4 py-2 text-sm font-medium text-white ${danger ? 'bg-rose-600 hover:bg-rose-700' : 'bg-teal-700 hover:bg-teal-800'}`}
            onClick={onConfirm}
          >
            {confirmText}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ---------- EmptyState / Section ---------- */
export function EmptyState({ text }: { text: string }) {
  return <div className="rounded-xl border border-dashed border-slate-200 bg-white/60 px-4 py-8 text-center text-sm text-slate-400">{text}</div>;
}

export function Section({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-100">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-slate-800">{title}</h2>
        {right}
      </div>
      {children}
    </section>
  );
}

/* ---------- SyncStatusBar ---------- */
export function SyncStatusBar({ onRetry }: { onRetry?: () => void }) {
  useDbVersion();
  const s = getSyncState();
  let text: string;
  let tone: 'muted' | 'ok' | 'warn' | 'err' = 'muted';
  let showRetry = false;

  if (!s.configured) {
    text = '未开启同步';
  } else if (s.lastError) {
    text = s.forcePushPending ? `${s.lastError}（待覆盖云端）` : s.lastError;
    tone = 'err';
    showRetry = true;
  } else if (s.forcePushPending) {
    text = '待覆盖云端（下次同步将覆盖远端）';
    tone = 'warn';
  } else if (s.dirty) {
    text = '有未同步的更改';
    tone = 'warn';
  } else if (s.lastSyncAt === null) {
    text = '尚未同步';
  } else {
    text = `已同步 ${formatDateTime(s.lastSyncAt)}`;
    tone = 'ok';
  }

  const toneCls =
    tone === 'ok'
      ? 'bg-teal-50 text-teal-700'
      : tone === 'warn'
        ? 'bg-amber-50 text-amber-700'
        : tone === 'err'
          ? 'bg-rose-50 text-rose-700'
          : 'bg-slate-100 text-slate-500';

  return (
    <div className={`flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs ${toneCls}`}>
      <span className="min-w-0 flex-1 truncate">{text}</span>
      {showRetry && onRetry ? (
        <button type="button" className="shrink-0 rounded-md bg-white/70 px-2 py-1 font-medium hover:bg-white" onClick={onRetry}>
          重试
        </button>
      ) : null}
    </div>
  );
}
