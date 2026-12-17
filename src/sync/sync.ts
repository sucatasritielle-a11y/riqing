import type { DataSnapshot, RiqingDB } from '../db/schema';
import { snapshotTables } from '../db/schema';
import { buildLocalSnapshot, getEpoch, setEpoch } from '../db/repo';
import { validateSnapshot } from '../domain/backup';
import { canonicalStringify, mergeSnapshot } from '../domain/merge';
import { bumpRevision, getRevision, notifyChange } from '../state/store';
import { createGist, getGist, GistError, type GistErrorCode, updateGist } from './gist';

export const FILE_NAME = 'riqing.json';
export const MAX_GIST_BYTES = 10 * 1024 * 1024;
const STORAGE_KEY = 'riqing.sync.v1';
const RETRY_DELAYS = [30_000, 120_000, 600_000];
const RETRYABLE: ReadonlyArray<string> = ['NETWORK', 'TIMEOUT', 'SERVER', 'RATE_LIMIT', 'CONFLICT'];

export interface SyncConfig {
  token: string;
  gistId: string;
  lastSyncAt: number | null;
  lastError: string | null;
  dirty: boolean;
  forcePushPending: boolean;
  remoteSize: number | null;
}

export interface SyncDeps {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  now?: () => number;
}

export type SyncResult = { ok: true; pushed: boolean } | { ok: false; code: GistErrorCode | 'NO_TOKEN' | 'OFFLINE'; error: string };

const memory = new Map<string, string>();
const memStorage = {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => {
    memory.set(k, v);
  },
  removeItem: (k: string) => {
    memory.delete(k);
  },
};

function store(): { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void } {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    /* ignore */
  }
  return memStorage;
}

const DEFAULT_CONFIG: SyncConfig = {
  token: '',
  gistId: '',
  lastSyncAt: null,
  lastError: null,
  dirty: false,
  forcePushPending: false,
  remoteSize: null,
};

export function loadSyncConfig(): SyncConfig {
  try {
    const raw = store().getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_CONFIG };
    const parsed = JSON.parse(raw) as Partial<SyncConfig>;
    return {
      token: typeof parsed.token === 'string' ? parsed.token : '',
      gistId: typeof parsed.gistId === 'string' ? parsed.gistId : '',
      lastSyncAt: typeof parsed.lastSyncAt === 'number' ? parsed.lastSyncAt : null,
      lastError: typeof parsed.lastError === 'string' ? parsed.lastError : null,
      dirty: parsed.dirty === true,
      forcePushPending: parsed.forcePushPending === true,
      remoteSize: typeof parsed.remoteSize === 'number' ? parsed.remoteSize : null,
    };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export function saveSyncConfig(cfg: SyncConfig): boolean {
  try {
    store().setItem(STORAGE_KEY, JSON.stringify(cfg));
    notifyChange();
    return true;
  } catch {
    return false;
  }
}

export function isConfigured(cfg: SyncConfig = loadSyncConfig()): boolean {
  return Boolean(cfg.token && cfg.gistId);
}

export function clearToken(): void {
  const cfg = loadSyncConfig();
  saveSyncConfig({ ...cfg, token: '', forcePushPending: false, dirty: false });
}

export function unbindSync(): void {
  const cfg = loadSyncConfig();
  saveSyncConfig({ ...cfg, token: '', gistId: '', forcePushPending: false, dirty: false });
}

export function markDirty(): void {
  const cfg = loadSyncConfig();
  saveSyncConfig({ ...cfg, dirty: true });
  bumpRevision();
}

export function getSyncState(): {
  configured: boolean;
  dirty: boolean;
  forcePushPending: boolean;
  lastSyncAt: number | null;
  lastError: string | null;
  remoteSize: number | null;
} {
  const cfg = loadSyncConfig();
  return {
    configured: isConfigured(cfg),
    dirty: cfg.dirty,
    forcePushPending: cfg.forcePushPending,
    lastSyncAt: cfg.lastSyncAt,
    lastError: cfg.lastError,
    remoteSize: cfg.remoteSize,
  };
}

export function errorMessage(code: string): string {
  switch (code) {
    case 'AUTH':
      return '令牌无效或已过期，请重新生成 PAT';
    case 'FORBIDDEN':
      return '令牌缺少 gists 权限，请重新生成并勾选 Gists: Read and write';
    case 'RATE_LIMIT':
      return 'GitHub 限流，稍后自动重试';
    case 'NOT_FOUND':
      return 'Gist 不存在或 gistId 填错';
    case 'CONFLICT':
      return '同步冲突，稍后重试';
    case 'SCHEMA_TOO_NEW':
      return '远端数据来自更新版本，请先升级应用';
    case 'CORRUPT':
      return '远端数据损坏或过大，已停止同步。可先在设置里导出备份，再点「创建新 Gist」用本机数据重建同步源（旧 Gist 会保留）';
    case 'TIMEOUT':
      return '网络超时，本地数据已保留，稍后自动重试';
    case 'SERVER':
      return 'GitHub 服务异常，稍后自动重试';
    case 'NETWORK':
      return '网络错误，本地数据已保留，稍后自动重试';
    case 'NO_TOKEN':
      return '未配置令牌';
    case 'NO_GIST':
      return '请先在设置里点「创建新 Gist」或填写 Gist ID';
    case 'OFFLINE':
      return '当前离线，稍后自动重试';
    default:
      return '同步失败';
  }
}

function emptySnapshot(epoch: number): DataSnapshot {
  return { schemaVersion: 1, epoch, updatedAt: 0, templates: [], tasks: [], expenses: [], categories: [] };
}

function parseRemote(rawText: string): DataSnapshot {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new GistError('CORRUPT', 0, '远端不是合法 JSON');
  }
  if (parsed && typeof parsed === 'object' && (parsed as { schemaVersion?: unknown }).schemaVersion === 2) {
    throw new GistError('SCHEMA_TOO_NEW', 0, '远端数据来自更新版本');
  }
  if (parsed && typeof parsed === 'object' && typeof (parsed as { schemaVersion?: unknown }).schemaVersion === 'number') {
    if (((parsed as { schemaVersion: number }).schemaVersion) > 1) throw new GistError('SCHEMA_TOO_NEW', 0, '远端数据来自更新版本');
  }
  const v = validateSnapshot(parsed);
  if (!v.ok) throw new GistError('CORRUPT', 0, `远端数据校验失败：${v.error}`);
  return v.data;
}

/** 事务内重读本地 → 合并 → 落地（bulkDelete 缺失 id、bulkPut 有变化记录、写回 epoch） */
async function applyTableDiff<T extends { id: string }>(
  table: { bulkDelete(ids: string[]): Promise<unknown>; bulkPut(items: T[]): Promise<unknown> },
  localRows: T[],
  mergedRows: T[],
): Promise<void> {
  const mergedIds = new Set(mergedRows.map((r) => r.id));
  const delIds = localRows.filter((r) => !mergedIds.has(r.id)).map((r) => r.id);
  if (delIds.length > 0) await table.bulkDelete(delIds);
  const localMap = new Map(localRows.map((r) => [r.id, r]));
  const toPut = mergedRows.filter((r) => {
    const cur = localMap.get(r.id);
    return !cur || canonicalStringify(cur) !== canonicalStringify(r);
  });
  if (toPut.length > 0) await table.bulkPut(toPut);
}

async function applyMerge(db: RiqingDB, remote: DataSnapshot): Promise<DataSnapshot> {
  let merged: DataSnapshot = remote;
  await db.transaction('rw', snapshotTables(db), async () => {
    const local = await buildLocalSnapshot(db);
    merged = mergeSnapshot(local, remote);
    await applyTableDiff(db.templates, local.templates, merged.templates);
    await applyTableDiff(db.tasks, local.tasks, merged.tasks);
    await applyTableDiff(db.expenses, local.expenses, merged.expenses);
    await applyTableDiff(db.categories, local.categories, merged.categories);
    await setEpoch(db, merged.epoch);
  });
  return merged;
}

let inFlight: Promise<SyncResult> | null = null;
let pending = false;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryCount = 0;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;

export function resetRetry(): void {
  retryCount = 0;
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
}

export function scheduleRetry(code: string, db?: RiqingDB, deps?: SyncDeps): void {
  if (!RETRYABLE.includes(code)) return;
  if (retryCount >= RETRY_DELAYS.length) return;
  const delay = RETRY_DELAYS[retryCount];
  retryCount++;
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    if (db) void syncNow(db, deps);
  }, delay);
}

export function scheduleSync(db: RiqingDB, delayMs = 3000, deps?: SyncDeps): void {
  if (!isConfigured()) return;
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    void syncNow(db, deps);
  }, delayMs);
}

function finishSuccess(db: RiqingDB, revision0: number, remoteSize: number | null, forceCleared: boolean, now: () => number, deps: SyncDeps): void {
  resetRetry();
  const latest = loadSyncConfig();
  if (!isConfigured(latest)) {
    saveSyncConfig({ ...latest, remoteSize });
    return;
  }
  const stillDirty = getRevision() !== revision0;
  saveSyncConfig({
    ...latest,
    lastSyncAt: now(),
    lastError: null,
    dirty: stillDirty,
    forcePushPending: forceCleared ? false : latest.forcePushPending,
    remoteSize,
  });
  if (stillDirty) scheduleSync(db, 3000, deps);
}

async function runOnce(db: RiqingDB, deps: SyncDeps): Promise<SyncResult> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.timeoutMs ?? 15000;
  const now = deps.now ?? Date.now;
  const revision0 = getRevision();
  const cfg = loadSyncConfig();
  if (!cfg.token) return { ok: false, code: 'NO_TOKEN', error: errorMessage('NO_TOKEN') };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return { ok: false, code: 'OFFLINE', error: errorMessage('OFFLINE') };
  if (!cfg.gistId) return { ok: false, code: 'NO_GIST', error: errorMessage('NO_GIST') };
  try {
    if (cfg.forcePushPending) {
      const local = await buildLocalSnapshot(db);
      const text = JSON.stringify(local);
      let remoteSize: number | null = null;
      let pushed = false;
      for (let attempt = 0; attempt < 3; attempt++) {
        await updateGist(fetchImpl, cfg.token, cfg.gistId, FILE_NAME, text, timeoutMs);
        const back = await getGist(fetchImpl, cfg.token, cfg.gistId, FILE_NAME, timeoutMs);
        remoteSize = back.size;
        if (back.size > MAX_GIST_BYTES) throw new GistError('CORRUPT', 0, '远端数据过大');
        if (back.rawText !== null) {
          const backSnap = parseRemote(back.rawText);
          if (canonicalStringify(backSnap) === canonicalStringify(local)) {
            pushed = true;
            break;
          }
        }
      }
      if (!pushed) throw new GistError('CONFLICT', 0, '同步冲突，稍后重试');
      finishSuccess(db, revision0, remoteSize, true, now, deps);
      return { ok: true, pushed: true };
    }

    const g = await getGist(fetchImpl, cfg.token, cfg.gistId, FILE_NAME, timeoutMs);
    if (g.size > MAX_GIST_BYTES) throw new GistError('CORRUPT', 0, '远端数据过大');
    const remote: DataSnapshot = g.rawText === null ? emptySnapshot(await getEpoch(db)) : parseRemote(g.rawText);
    let merged = await applyMerge(db, remote);
    if (canonicalStringify(merged) === canonicalStringify(remote)) {
      finishSuccess(db, revision0, g.size, false, now, deps);
      return { ok: true, pushed: false };
    }

    let remoteSize = g.size;
    for (let attempt = 0; attempt < 3; attempt++) {
      await updateGist(fetchImpl, cfg.token, cfg.gistId, FILE_NAME, JSON.stringify(merged), timeoutMs);
      const back = await getGist(fetchImpl, cfg.token, cfg.gistId, FILE_NAME, timeoutMs);
      remoteSize = back.size;
      if (back.size > MAX_GIST_BYTES) throw new GistError('CORRUPT', 0, '远端数据过大');
      if (back.rawText === null) throw new GistError('CORRUPT', 0, '回读为空');
      const backSnap = parseRemote(back.rawText);
      if (canonicalStringify(backSnap) === canonicalStringify(merged)) {
        finishSuccess(db, revision0, remoteSize, false, now, deps);
        return { ok: true, pushed: true };
      }
      merged = await applyMerge(db, backSnap);
      if (canonicalStringify(merged) === canonicalStringify(backSnap)) {
        finishSuccess(db, revision0, remoteSize, false, now, deps);
        return { ok: true, pushed: false };
      }
    }
    throw new GistError('CONFLICT', 0, '同步冲突，稍后重试');
  } catch (e) {
    const ge = e instanceof GistError ? e : new GistError('NETWORK', 0, e instanceof Error ? e.message : '同步失败');
    const latest = loadSyncConfig();
    if (isConfigured(latest)) saveSyncConfig({ ...latest, lastError: errorMessage(ge.code), dirty: true });
    return { ok: false, code: ge.code, error: errorMessage(ge.code) };
  }
}

/** 单飞：inFlight 期间复用 promise 并置 pending；结束后补跑（最多 2 次），用尽仍有 pending 则延迟再排 */
export function syncNow(db: RiqingDB, deps: SyncDeps = {}): Promise<SyncResult> {
  if (inFlight) {
    pending = true;
    return inFlight;
  }
  const run = async (): Promise<SyncResult> => {
    let result = await runOnce(db, deps);
    if (!result.ok) scheduleRetry(result.code, db, deps);
    let reruns = 0;
    while (pending && reruns < 2) {
      pending = false;
      reruns++;
      result = await runOnce(db, deps);
      if (!result.ok) scheduleRetry(result.code, db, deps);
    }
    if (pending) {
      pending = false;
      scheduleSync(db, 3000, deps);
    }
    return result;
  };
  inFlight = run().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

/** 设置页「创建新 Gist」：用本机快照新建 secret gist，保存 gistId 与 token（不自动推送，随后由 UI 调 syncNow） */
export async function createNewGist(db: RiqingDB, token: string, deps: SyncDeps = {}): Promise<string> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.timeoutMs ?? 15000;
  const snap = await buildLocalSnapshot(db);
  const id = await createGist(fetchImpl, token, FILE_NAME, JSON.stringify(snap), '日清同步数据', timeoutMs);
  const cfg = loadSyncConfig();
  saveSyncConfig({ ...cfg, token, gistId: id, lastError: null, dirty: false, forcePushPending: false });
  return id;
}
