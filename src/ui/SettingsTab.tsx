import { useEffect, useMemo, useState } from 'react';
import type { Category, Expense, RiqingDB, Template } from '../db/schema';
import {
  addCategory,
  addTemplate,
  deleteCategory,
  deleteTemplate,
  listAllCategories,
  listExpenses,
  listTemplates,
  purgeTombstones,
  renameCategory,
  renameTemplate,
} from '../db/repo';
import { buildBackup, importBackup, parseBackup, type BackupFile } from '../domain/backup';
import { afterWrite } from '../state/actions';
import { notifyChange, useDbVersion } from '../state/store';
import {
  clearToken,
  createNewGist,
  getSyncState,
  isConfigured,
  loadSyncConfig,
  markDirty,
  saveSyncConfig,
  scheduleSync,
  syncNow,
  unbindSync,
} from '../sync/sync';
import { ConfirmDialog, Section, toast } from './components';

interface ConfirmState {
  title: string;
  message: string;
  confirmText?: string;
  danger?: boolean;
  onConfirm: () => void;
}

export function SettingsTab({ db }: { db: RiqingDB }) {
  const version = useDbVersion();
  const sync = getSyncState();
  const [templates, setTemplates] = useState<Template[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [newTpl, setNewTpl] = useState('');
  const [editingTplId, setEditingTplId] = useState<string | null>(null);
  const [editingTplTitle, setEditingTplTitle] = useState('');
  const [newCat, setNewCat] = useState('');
  const [editingCatId, setEditingCatId] = useState<string | null>(null);
  const [editingCatName, setEditingCatName] = useState('');
  const [tokenInput, setTokenInput] = useState('');
  const [gistIdInput, setGistIdInput] = useState('');
  const [importData, setImportData] = useState<BackupFile | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);

  useEffect(() => {
    const cfg = loadSyncConfig();
    setTokenInput(cfg.token);
    setGistIdInput(cfg.gistId);
  }, []);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const [tpls, cats, exps] = await Promise.all([listTemplates(db), listAllCategories(db), listExpenses(db)]);
      if (!alive) return;
      setTemplates(tpls);
      setCategories(cats);
      setExpenses(exps);
    })();
    return () => {
      alive = false;
    };
  }, [db, version]);

  const expenseCountByCat = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of expenses) m.set(e.categoryId, (m.get(e.categoryId) ?? 0) + 1);
    return m;
  }, [expenses]);

  /* ---------- 模板 ---------- */
  const onAddTemplate = async () => {
    try {
      await addTemplate(db, newTpl);
      setNewTpl('');
      afterWrite(db);
      toast('已添加模板，并生成今天的任务');
    } catch (e) {
      toast(e instanceof Error ? e.message : '添加失败');
    }
  };

  const onSaveTemplateTitle = async (id: string) => {
    try {
      await renameTemplate(db, id, editingTplTitle);
      setEditingTplId(null);
      afterWrite(db);
    } catch (e) {
      toast(e instanceof Error ? e.message : '改名失败');
    }
  };

  /* ---------- 分类 ---------- */
  const onAddCategory = async () => {
    try {
      await addCategory(db, newCat);
      setNewCat('');
      afterWrite(db);
    } catch (e) {
      toast(e instanceof Error ? e.message : '添加失败');
    }
  };

  const onSaveCategoryName = async (id: string) => {
    try {
      await renameCategory(db, id, editingCatName);
      setEditingCatId(null);
      afterWrite(db);
    } catch (e) {
      toast(e instanceof Error ? e.message : '改名失败');
    }
  };

  const liveCategories = categories.filter((c) => c.deletedAt === null);

  /* ---------- 同步 ---------- */
  const persistInputs = (): boolean => {
    const cfg = loadSyncConfig();
    const ok = saveSyncConfig({ ...cfg, token: tokenInput.trim(), gistId: gistIdInput.trim(), lastError: null });
    if (!ok) toast('凭据无法保存');
    return ok;
  };

  const onSaveAndSync = async () => {
    if (!persistInputs()) return;
    if (!isConfigured()) {
      toast('已保存。还需要点「创建新 Gist」或填写 Gist ID 才能同步');
      return;
    }
    toast('已保存，开始同步…');
    const res = await syncNow(db);
    toast(res.ok ? '同步完成' : res.error);
  };

  const onSyncNow = async () => {
    if (!persistInputs()) return;
    const res = await syncNow(db);
    toast(res.ok ? '同步完成' : res.error);
  };

  const onCreateGist = () => {
    const token = tokenInput.trim();
    if (!token) {
      toast('请先粘贴 PAT');
      return;
    }
    setConfirm({
      title: '创建新 Gist',
      message:
        '同步使用 secret gist：拿到链接的人即可读取，请勿记录敏感内容。\n\n会切换数据源，并把云端覆盖为当前本机数据；另一台设备需在设置里改填新的 Gist ID，否则会继续读写旧 Gist。',
      confirmText: '创建并同步',
      onConfirm: () => {
        setConfirm(null);
        void (async () => {
          try {
            const id = await createNewGist(db, token);
            setGistIdInput(id);
            toast('已创建新 Gist');
            const res = await syncNow(db);
            if (!res.ok) toast(res.error);
          } catch (e) {
            toast(e instanceof Error ? e.message : '创建失败');
          }
        })();
      },
    });
  };

  const onClearToken = () => {
    setConfirm({
      title: '清除凭据',
      message: '只清除本机保存的 PAT，保留 Gist ID。重新粘贴 PAT 即可继续同步。',
      confirmText: '清除',
      danger: true,
      onConfirm: () => {
        setConfirm(null);
        clearToken();
        setTokenInput('');
        toast('已清除凭据（保留 Gist ID）');
      },
    });
  };

  const onUnbind = () => {
    setConfirm({
      title: '解除同步',
      message: '会清除本机保存的 Gist ID（远端 Gist 不会被删除），以后重新绑定需重新创建或填写 Gist ID。',
      confirmText: '解除',
      danger: true,
      onConfirm: () => {
        setConfirm(null);
        unbindSync();
        setTokenInput('');
        setGistIdInput('');
        toast('已解除同步');
      },
    });
  };

  const onPurge = () => {
    setConfirm({
      title: '清理 180 天前墓碑',
      message: '将物理删除 180 天前已删除的模板、任务、支出记录（分类记录永不清理）。此操作不可撤销。',
      confirmText: '清理',
      danger: true,
      onConfirm: () => {
        setConfirm(null);
        void purgeTombstones(db, Date.now() - 180 * 24 * 60 * 60 * 1000).then((r) => {
          notifyChange();
          toast(`已清理 ${r.removed} 条墓碑记录`);
        });
      },
    });
  };

  /* ---------- 备份 ---------- */
  const onExport = async () => {
    const file = await buildBackup(db);
    const text = JSON.stringify(file);
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const d = new Date();
    const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    a.href = url;
    a.download = `riqing-backup-${stamp}.json`;
    a.click();
    URL.revokeObjectURL(url);
    const count = file.templates.length + file.tasks.length + file.expenses.length + file.categories.length;
    toast(`已导出 riqing-backup-${stamp}.json（共 ${count} 条）`);
  };

  const onCopyJson = async () => {
    const file = await buildBackup(db);
    try {
      await navigator.clipboard.writeText(JSON.stringify(file));
      toast('已复制 JSON 到剪贴板');
    } catch {
      toast('复制失败，请改用导出备份');
    }
  };

  const onPickFile = async (file: File | null) => {
    if (!file) return;
    if (file.size > 20 * 1024 * 1024) {
      toast('备份文件超过 20 MB');
      return;
    }
    const text = await file.text();
    const parsed = parseBackup(text);
    if (!parsed.ok) {
      toast(`导入失败：${parsed.error}`);
      setImportData(null);
      return;
    }
    setImportData(parsed.data);
    toast('文件校验通过，请选择导入方式');
  };

  const onMergeImport = async () => {
    if (!importData) return;
    try {
      const r = await importBackup(db, importData, 'merge');
      setImportData(null);
      notifyChange();
      if (isConfigured() && r.added + r.updated > 0) {
        markDirty();
        scheduleSync(db);
      }
      toast(`已合并 ${r.added + r.updated} 条${isConfigured() ? '，稍后自动同步' : ''}`);
    } catch (e) {
      toast(e instanceof Error ? e.message : '导入失败');
    }
  };

  const onReplaceImport = () => {
    if (!importData) return;
    setConfirm({
      title: '覆盖恢复',
      message: '会清空本机并以备份为准；若已配置同步（token 与 gistId 同时存在），还会强制覆盖云端，其他设备下次同步后也变成备份内容，其他设备独有的记录会被丢弃。',
      confirmText: '覆盖恢复',
      danger: true,
      onConfirm: () => {
        setConfirm(null);
        const data = importData;
        void (async () => {
          try {
            await importBackup(db, data, 'replace');
            setImportData(null);
            notifyChange();
            if (isConfigured()) {
              const cfg = loadSyncConfig();
              saveSyncConfig({ ...cfg, forcePushPending: true, dirty: true });
              toast('已覆盖恢复，正在覆盖云端…');
              const res = await syncNow(db);
              if (!res.ok) toast(res.error);
            } else {
              toast('已覆盖恢复（仅本机）');
            }
          } catch (e) {
            toast(e instanceof Error ? e.message : '恢复失败');
          }
        })();
      },
    });
  };

  const sizeText = sync.remoteSize === null ? '—' : `${(sync.remoteSize / 1024).toFixed(1)} KB`;

  return (
    <div className="space-y-3">
      <header className="px-1">
        <h1 className="text-xl font-semibold text-slate-900">设置</h1>
      </header>

      {/* 模板 */}
      <Section title="每日固定任务模板">
        {templates.length === 0 ? (
          <p className="mb-2 text-xs text-slate-400">还没有固定任务，添加后每天 0 点自动生成今日清单。</p>
        ) : (
          <ul className="mb-3 space-y-1.5">
            {templates.map((t) => (
              <li key={t.id} className="flex items-center gap-2 rounded-xl px-2 py-1.5 hover:bg-slate-50">
                {editingTplId === t.id ? (
                  <>
                    <input
                      value={editingTplTitle}
                      maxLength={40}
                      onChange={(e) => setEditingTplTitle(e.target.value)}
                      className="min-w-0 flex-1 rounded-lg border border-slate-200 px-2 py-1.5 text-sm outline-none focus:border-teal-600"
                    />
                    <button type="button" className="shrink-0 rounded-lg bg-teal-700 px-3 py-1.5 text-xs text-white" onClick={() => void onSaveTemplateTitle(t.id)}>
                      保存
                    </button>
                    <button type="button" className="shrink-0 rounded-lg px-2 py-1.5 text-xs text-slate-500" onClick={() => setEditingTplId(null)}>
                      取消
                    </button>
                  </>
                ) : (
                  <>
                    <span className="min-w-0 flex-1 truncate text-sm text-slate-800">{t.title}</span>
                    <button
                      type="button"
                      className="shrink-0 rounded-md px-2 py-1 text-xs text-slate-500 hover:bg-slate-100"
                      onClick={() => {
                        setEditingTplId(t.id);
                        setEditingTplTitle(t.title);
                      }}
                    >
                      改名
                    </button>
                    <button
                      type="button"
                      className="shrink-0 rounded-md px-2 py-1 text-xs text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                      onClick={() =>
                        setConfirm({
                          title: '删除模板',
                          message: `删除「${t.title}」后今日已生成的任务会保留，明天起不再生成。`,
                          confirmText: '删除',
                          danger: true,
                          onConfirm: () => {
                            setConfirm(null);
                            void deleteTemplate(db, t.id).then(() => afterWrite(db));
                          },
                        })
                      }
                    >
                      删除
                    </button>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
        <div className="flex gap-2">
          <input
            value={newTpl}
            maxLength={40}
            onChange={(e) => setNewTpl(e.target.value)}
            placeholder="新增固定任务（1–40 字）"
            className="min-w-0 flex-1 rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-teal-600"
          />
          <button type="button" onClick={() => void onAddTemplate()} className="shrink-0 rounded-xl bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800">
            添加
          </button>
        </div>
      </Section>

      {/* 分类 */}
      <Section title="支出分类">
        <ul className="mb-3 space-y-1.5">
          {categories.map((c) => {
            const live = c.deletedAt === null;
            return (
              <li key={c.id} className="flex items-center gap-2 rounded-xl px-2 py-1.5 hover:bg-slate-50">
                {editingCatId === c.id ? (
                  <>
                    <input
                      value={editingCatName}
                      maxLength={12}
                      onChange={(e) => setEditingCatName(e.target.value)}
                      className="min-w-0 flex-1 rounded-lg border border-slate-200 px-2 py-1.5 text-sm outline-none focus:border-teal-600"
                    />
                    <button type="button" className="shrink-0 rounded-lg bg-teal-700 px-3 py-1.5 text-xs text-white" onClick={() => void onSaveCategoryName(c.id)}>
                      保存
                    </button>
                    <button type="button" className="shrink-0 rounded-lg px-2 py-1.5 text-xs text-slate-500" onClick={() => setEditingCatId(null)}>
                      取消
                    </button>
                  </>
                ) : (
                  <>
                    <span className={`min-w-0 flex-1 truncate text-sm ${live ? 'text-slate-800' : 'text-slate-400 line-through'}`}>
                      {c.name}
                      {!live ? '（已删除）' : ''}
                    </span>
                    {live ? (
                      <>
                        <button
                          type="button"
                          className="shrink-0 rounded-md px-2 py-1 text-xs text-slate-500 hover:bg-slate-100"
                          onClick={() => {
                            setEditingCatId(c.id);
                            setEditingCatName(c.name);
                          }}
                        >
                          改名
                        </button>
                        <button
                          type="button"
                          className="shrink-0 rounded-md px-2 py-1 text-xs text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                          onClick={() => {
                            if (liveCategories.length <= 1) {
                              toast('至少保留 1 个分类，无法删除最后一个');
                              return;
                            }
                            const n = expenseCountByCat.get(c.id) ?? 0;
                            setConfirm({
                              title: '删除分类',
                              message: `删除「${c.name}」后，${n} 笔历史流水会保留并标（已删除），记账时不再可选。`,
                              confirmText: '删除',
                              danger: true,
                              onConfirm: () => {
                                setConfirm(null);
                                void deleteCategory(db, c.id).then(() => afterWrite(db));
                              },
                            });
                          }}
                        >
                          删除
                        </button>
                      </>
                    ) : null}
                  </>
                )}
              </li>
            );
          })}
        </ul>
        <div className="flex gap-2">
          <input
            value={newCat}
            maxLength={12}
            onChange={(e) => setNewCat(e.target.value)}
            placeholder="新增分类（1–12 字）"
            className="min-w-0 flex-1 rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-teal-600"
          />
          <button type="button" onClick={() => void onAddCategory()} className="shrink-0 rounded-xl bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800">
            添加
          </button>
        </div>
      </Section>

      {/* 同步 */}
      <Section title="同步（GitHub Gist）">
        <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-800">
          同步使用 secret gist：拿到链接的人即可读取，请勿记录敏感内容。
        </p>

        <label className="mt-3 block text-xs text-slate-500">PAT（仅存本机浏览器）</label>
        <input
          type="password"
          value={tokenInput}
          onChange={(e) => setTokenInput(e.target.value)}
          placeholder="github_pat_..."
          className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-teal-600"
        />
        <details className="mt-2 rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-500">
          <summary className="cursor-pointer select-none">如何生成 PAT</summary>
          <p className="mt-1.5 leading-relaxed">
            GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens → 新建：Account permissions → Gists 选 Read and write；有效期可设 1 年。
          </p>
        </details>

        <label className="mt-3 block text-xs text-slate-500">Gist ID</label>
        <input
          value={gistIdInput}
          onChange={(e) => setGistIdInput(e.target.value)}
          placeholder="留空则点「创建新 Gist」"
          className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-teal-600"
        />

        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" onClick={() => void onSaveAndSync()} className="rounded-xl bg-teal-700 px-3 py-2 text-xs font-medium text-white hover:bg-teal-800">
            保存并同步
          </button>
          <button type="button" onClick={onCreateGist} className="rounded-xl bg-slate-100 px-3 py-2 text-xs text-slate-700 hover:bg-slate-200">
            创建新 Gist
          </button>
          <button type="button" onClick={() => void onSyncNow()} className="rounded-xl bg-slate-100 px-3 py-2 text-xs text-slate-700 hover:bg-slate-200">
            立即同步
          </button>
          <button type="button" onClick={onClearToken} className="rounded-xl bg-slate-100 px-3 py-2 text-xs text-slate-700 hover:bg-slate-200">
            清除凭据
          </button>
          <button type="button" onClick={onUnbind} className="rounded-xl bg-rose-50 px-3 py-2 text-xs text-rose-600 hover:bg-rose-100">
            解除同步
          </button>
        </div>

        <dl className="mt-3 grid grid-cols-2 gap-2 text-xs text-slate-500">
          <div>
            <dt className="text-slate-400">同步文件大小</dt>
            <dd className="mt-0.5 text-slate-700">{sizeText}</dd>
          </div>
          <div>
            <dt className="text-slate-400">状态</dt>
            <dd className="mt-0.5 text-slate-700">{sync.configured ? (sync.lastError ? '同步失败' : '已配置') : '未开启同步'}</dd>
          </div>
        </dl>
        {sync.remoteSize !== null && sync.remoteSize > 5 * 1024 * 1024 ? (
          <p className="mt-2 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-800">同步文件较大，建议导出归档。</p>
        ) : null}

        <button
          type="button"
          disabled={sync.configured}
          onClick={onPurge}
          className="mt-3 rounded-xl bg-slate-100 px-3 py-2 text-xs text-slate-700 hover:bg-slate-200 disabled:cursor-not-allowed disabled:opacity-50"
        >
          清理 180 天前墓碑
        </button>
        {sync.configured ? <p className="mt-1.5 text-xs text-slate-400">已开启同步，为防旧设备记录复活，暂不支持清理墓碑。</p> : null}
      </Section>

      {/* 备份 */}
      <Section title="备份与恢复">
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => void onExport()} className="rounded-xl bg-slate-100 px-3 py-2 text-xs text-slate-700 hover:bg-slate-200">
            导出备份
          </button>
          <button type="button" onClick={() => void onCopyJson()} className="rounded-xl bg-slate-100 px-3 py-2 text-xs text-slate-700 hover:bg-slate-200">
            复制 JSON
          </button>
          <label className="inline-flex cursor-pointer items-center rounded-xl bg-slate-100 px-3 py-2 text-xs text-slate-700 hover:bg-slate-200">
            选择备份文件
            <input
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={(e) => {
                void onPickFile(e.target.files?.[0] ?? null);
                e.target.value = '';
              }}
            />
          </label>
        </div>
        <p className="mt-2 text-xs text-slate-400">备份不含 PAT 与 Gist ID；文件不超过 20 MB。</p>
        {importData ? (
          <div className="mt-3 rounded-xl bg-slate-50 p-3">
            <p className="text-xs text-slate-600">
              校验通过：模板 {importData.templates.length} · 任务 {importData.tasks.length} · 支出 {importData.expenses.length} · 分类{' '}
              {importData.categories.length}
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" onClick={() => void onMergeImport()} className="rounded-xl bg-teal-700 px-3 py-2 text-xs font-medium text-white hover:bg-teal-800">
                合并导入
              </button>
              <button type="button" onClick={onReplaceImport} className="rounded-xl bg-rose-50 px-3 py-2 text-xs text-rose-600 hover:bg-rose-100">
                覆盖恢复
              </button>
              <button type="button" onClick={() => setImportData(null)} className="rounded-xl px-3 py-2 text-xs text-slate-500 hover:bg-slate-100">
                取消
              </button>
            </div>
          </div>
        ) : null}
      </Section>

      {/* 关于 */}
      <Section title="关于">
        <p className="text-xs leading-relaxed text-slate-500">
          日清 v0.1.0 · 每日任务 + 支出记账二合一，本地优先（IndexedDB），离线可用。
        </p>
        <p className="mt-2 text-xs leading-relaxed text-slate-500">
          同步使用 GitHub secret gist：拿到链接的人即可读取，请勿记录敏感内容。PAT 只存在本机浏览器，不会写入备份或同步文件。
        </p>
        <p className="mt-2 text-xs leading-relaxed text-slate-500">
          iOS 说明：Safari 与主屏应用的数据不互通，已记录的数据请先在设置里导出备份或开启同步，再把日清添加到主屏幕；非主屏网页连续 7 天无交互可能被系统清理存储。
        </p>
      </Section>

      <ConfirmDialog
        open={confirm !== null}
        title={confirm?.title ?? ''}
        message={confirm?.message ?? ''}
        confirmText={confirm?.confirmText}
        danger={confirm?.danger}
        onCancel={() => setConfirm(null)}
        onConfirm={() => confirm?.onConfirm()}
      />
    </div>
  );
}
