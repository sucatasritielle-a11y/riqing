import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDB, type RiqingDB } from '../db/schema';
import { addTemplate, buildLocalSnapshot, ensureToday, getEpoch, listTemplates, seedBuiltins, toggleTask } from '../db/repo';
import { todayKey } from '../domain/date';
import {
  clearToken,
  loadSyncConfig,
  markDirty,
  resetRetry,
  saveSyncConfig,
  scheduleSync,
  syncNow,
  unbindSync,
  type SyncConfig,
} from './sync';

const TODAY = todayKey(new Date());
const BASE = Date.now();
const at = (offset: number) => () => BASE + offset;
let db: RiqingDB;
let counter = 0;

function setCfg(token: string, gistId: string, extra: Partial<SyncConfig> = {}): void {
  saveSyncConfig({ token, gistId, lastSyncAt: null, lastError: null, dirty: false, forcePushPending: false, remoteSize: null, ...extra });
}

interface ServerOpts {
  content?: string | null;
  truncated?: boolean;
  corruptFirstPatch?: boolean;
  alwaysCorruptPatch?: boolean;
  statusOnGet?: number;
  get403Message?: string;
  delayGet?: () => Promise<void>;
}

function fakeServer(opts: ServerOpts = {}) {
  const state = { content: opts.content ?? null, calls: [] as string[], patchCount: 0, createCount: 0 };
  const sizeOf = () => (state.content === null ? 0 : new TextEncoder().encode(state.content).length);
  const corrupt = (content: string): string => {
    const snap = JSON.parse(content) as { updatedAt: number; templates: unknown[]; tasks: unknown[] };
    // 模拟另一台设备在推送后立刻改写远端：只剩它自己的模板，且每次 id 不同（永远收敛不了）
    snap.templates = [{ id: `other-device-${state.patchCount}`, title: '别的设备', order: 99, createdAt: 1, updatedAt: 999999, deletedAt: null }];
    snap.updatedAt = Math.max(snap.updatedAt, 999999);
    return JSON.stringify(snap);
  };
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    state.calls.push(`${method} ${url}`);
    if (method === 'POST' && url.endsWith('/gists')) {
      state.createCount++;
      const body = JSON.parse(String(init?.body)) as { files: Record<string, { content: string }> };
      state.content = body.files['riqing.json'].content;
      return new Response(JSON.stringify({ id: 'new-gist' }), { status: 201 });
    }
    if (method === 'GET' && url.includes('/raw/')) {
      return new Response(state.content ?? '', { status: 200 });
    }
    if (method === 'GET' && url.includes('/gists/')) {
      if (opts.delayGet) await opts.delayGet();
      if (opts.statusOnGet) {
        const message = opts.get403Message ?? 'Resource not accessible by personal access token';
        return new Response(JSON.stringify({ message }), { status: opts.statusOnGet });
      }
      if (state.content === null) {
        return new Response(JSON.stringify({ files: {} }), { status: 200 });
      }
      const files = {
        'riqing.json': {
          content: opts.truncated ? state.content.slice(0, 10) : state.content,
          truncated: Boolean(opts.truncated),
          size: sizeOf(),
          raw_url: 'https://raw.example/raw/riqing.json',
        },
      };
      return new Response(JSON.stringify({ files }), { status: 200 });
    }
    if (method === 'PATCH' && url.includes('/gists/')) {
      state.patchCount++;
      const body = JSON.parse(String(init?.body)) as { files: Record<string, { content: string }> };
      let next = body.files['riqing.json'].content;
      if (opts.alwaysCorruptPatch || (opts.corruptFirstPatch && state.patchCount === 1)) next = corrupt(next);
      state.content = next;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    return new Response(JSON.stringify({ message: 'unexpected' }), { status: 500 });
  }) as typeof fetch;
  return { fetchImpl, state };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

beforeEach(async () => {
  counter++;
  db = createDB(`riqing-sync-test-${Date.now()}-${counter}`);
  await seedBuiltins(db);
  setCfg('', '');
  resetRetry();
});

afterEach(async () => {
  resetRetry();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  await db.delete();
});

describe('syncNow 前置与正常流程', () => {
  it('① 无 token → NO_TOKEN 且不写 lastError', async () => {
    const s = fakeServer();
    const r = await syncNow(db, { fetchImpl: s.fetchImpl });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('NO_TOKEN');
    expect(loadSyncConfig().lastError).toBeNull();
    expect(s.state.calls).toHaveLength(0);
  });

  it('② 离线 → OFFLINE 且不写 lastError', async () => {
    setCfg('tok', 'g1');
    vi.stubGlobal('navigator', { onLine: false });
    const s = fakeServer();
    const r = await syncNow(db, { fetchImpl: s.fetchImpl });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('OFFLINE');
    expect(loadSyncConfig().lastError).toBeNull();
  });

  it('③ 无 gistId → NO_GIST，不调用 POST /gists', async () => {
    setCfg('tok', '');
    const s = fakeServer();
    const r = await syncNow(db, { fetchImpl: s.fetchImpl });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('NO_GIST');
    expect(s.state.createCount).toBe(0);
    expect(loadSyncConfig().lastError).toBeNull();
  });

  it('④ 正常 pull→merge→push：两端数据合并并推送', async () => {
    await addTemplate(db, '高数', at(0));
    const remoteSnap = {
      schemaVersion: 1,
      epoch: 1,
      updatedAt: 100,
      templates: [{ id: 'r1', title: '远端任务', order: 1, createdAt: 1, updatedAt: 100, deletedAt: null }],
      tasks: [],
      expenses: [],
      categories: [],
    };
    const s = fakeServer({ content: JSON.stringify(remoteSnap) });
    setCfg('tok', 'g1');
    const r = await syncNow(db, { fetchImpl: s.fetchImpl });
    expect(r).toEqual({ ok: true, pushed: true });
    const remote = JSON.parse(s.state.content!) as { templates: Array<{ id: string }> };
    expect(remote.templates.map((t) => t.id).sort()).toEqual(['r1', expect.any(String)].sort());
    expect(loadSyncConfig().lastSyncAt).not.toBeNull();
    expect(loadSyncConfig().lastError).toBeNull();
  });

  it('⑤ 语义一致 → 不调用 PATCH', async () => {
    await addTemplate(db, '高数', at(0));
    const local = await buildLocalSnapshot(db);
    const s = fakeServer({ content: JSON.stringify(local) });
    setCfg('tok', 'g1');
    const r = await syncNow(db, { fetchImpl: s.fetchImpl });
    expect(r).toEqual({ ok: true, pushed: false });
    expect(s.state.patchCount).toBe(0);
  });

  it('⑥ 远端 truncated:true → GET raw_url', async () => {
    await addTemplate(db, '高数', at(0));
    const local = await buildLocalSnapshot(db);
    const s = fakeServer({ content: JSON.stringify(local), truncated: true });
    setCfg('tok', 'g1');
    const r = await syncNow(db, { fetchImpl: s.fetchImpl });
    expect(r.ok).toBe(true);
    expect(s.state.calls.some((c) => c.includes('/raw/'))).toBe(true);
  });

  it('⑦ push 后回读不一致 → 再合并重推并收敛', async () => {
    await addTemplate(db, '高数', at(0));
    const s = fakeServer({ corruptFirstPatch: true });
    setCfg('tok', 'g1');
    const r = await syncNow(db, { fetchImpl: s.fetchImpl });
    expect(r.ok).toBe(true);
    expect(s.state.patchCount).toBeGreaterThanOrEqual(2);
    expect((await listTemplates(db)).map((t) => t.title).sort()).toEqual(['别的设备', '高数'].sort());
  });

  it('⑧ 连续 3 次推送仍不一致 → CONFLICT 且保留待同步', async () => {
    await addTemplate(db, '高数', at(0));
    const s = fakeServer({ alwaysCorruptPatch: true });
    setCfg('tok', 'g1');
    const r = await syncNow(db, { fetchImpl: s.fetchImpl });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('CONFLICT');
    expect(s.state.patchCount).toBe(3);
    expect(loadSyncConfig().dirty).toBe(true);
    expect(loadSyncConfig().lastError).toContain('同步冲突');
  });
});

describe('syncNow 错误映射', () => {
  it('⑨ 401 → AUTH 文案', async () => {
    setCfg('tok', 'g1');
    const s = fakeServer({ statusOnGet: 401 });
    const r = await syncNow(db, { fetchImpl: s.fetchImpl });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('AUTH');
    expect(loadSyncConfig().lastError).toContain('令牌无效');
  });

  it('⑩ 403 权限不足 → FORBIDDEN；403 限流 → RATE_LIMIT', async () => {
    setCfg('tok', 'g1');
    const s1 = fakeServer({ statusOnGet: 403 });
    const r1 = await syncNow(db, { fetchImpl: s1.fetchImpl });
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.code).toBe('FORBIDDEN');
    resetRetry();

    const s2 = fakeServer({ statusOnGet: 403, get403Message: 'API rate limit exceeded' });
    const r2 = await syncNow(db, { fetchImpl: s2.fetchImpl });
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.code).toBe('RATE_LIMIT');
  });

  it('⑪ 超时 → TIMEOUT', async () => {
    setCfg('tok', 'g1');
    const abortableFetch = ((_input: RequestInfo | URL, init?: RequestInit) => {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    }) as typeof fetch;
    const r = await syncNow(db, { fetchImpl: abortableFetch, timeoutMs: 10 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('TIMEOUT');
  });

  it('⑫ 远端 schemaVersion 2 → SCHEMA_TOO_NEW 且不推送', async () => {
    setCfg('tok', 'g1');
    const s = fakeServer({ content: JSON.stringify({ schemaVersion: 2, epoch: 1, updatedAt: 1, templates: [], tasks: [], expenses: [], categories: [] }) });
    const r = await syncNow(db, { fetchImpl: s.fetchImpl });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('SCHEMA_TOO_NEW');
    expect(s.state.patchCount).toBe(0);
  });

  it('⑬ 远端非 JSON / 缺 tasks 数组 → CORRUPT，不推送、保留 dirty、不排期重试', async () => {
    setCfg('tok', 'g1');
    const s1 = fakeServer({ content: 'not json' });
    const r1 = await syncNow(db, { fetchImpl: s1.fetchImpl });
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.code).toBe('CORRUPT');
    expect(s1.state.patchCount).toBe(0);
    expect(loadSyncConfig().dirty).toBe(true);

    const bad = JSON.stringify({ schemaVersion: 1, epoch: 1, updatedAt: 1, templates: [], expenses: [], categories: [] });
    const s2 = fakeServer({ content: bad });
    const r2 = await syncNow(db, { fetchImpl: s2.fetchImpl });
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.code).toBe('CORRUPT');
  });
});

describe('syncNow 并发、强制推送与凭据', () => {
  it('⑭ 并发调用只发一轮请求；同步中再次触发 → 结束后补跑一轮', async () => {
    await addTemplate(db, '高数', at(0));
    const local = await buildLocalSnapshot(db);
    const gate = deferred();
    let first = true;
    const s = fakeServer({
      content: JSON.stringify(local),
      delayGet: async () => {
        if (first) {
          first = false;
          await gate.promise;
        }
      },
    });
    setCfg('tok', 'g1');
    const p1 = syncNow(db, { fetchImpl: s.fetchImpl });
    const p2 = syncNow(db, { fetchImpl: s.fetchImpl });
    expect(p2).toBe(p1);
    gate.resolve();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.ok && r2.ok).toBe(true);
    const getCalls = s.state.calls.filter((c) => c.startsWith('GET') && c.includes('/gists/')).length;
    expect(getCalls).toBe(2);
  });

  it('⑮ getGist 挂起期间本地 toggleTask → 写回后本地修改保留且被合并推送', async () => {
    const tpl = await addTemplate(db, '高数', at(0));
    await ensureToday(db, TODAY, at(0));
    const taskId = `tpl:${TODAY}:${tpl.id}`;
    const local = await buildLocalSnapshot(db);
    const gate = deferred();
    let first = true;
    const s = fakeServer({
      content: JSON.stringify(local),
      delayGet: async () => {
        if (first) {
          first = false;
          await gate.promise;
        }
      },
    });
    setCfg('tok', 'g1');
    const p = syncNow(db, { fetchImpl: s.fetchImpl });
    await toggleTask(db, taskId, at(1000));
    markDirty();
    gate.resolve();
    const r = await p;
    expect(r.ok).toBe(true);
    expect((await db.tasks.get(taskId))?.done).toBe(1);
    const remote = JSON.parse(s.state.content!) as { tasks: Array<{ id: string; done: number }> };
    expect(remote.tasks.find((t) => t.id === taskId)?.done).toBe(1);
    expect(loadSyncConfig().dirty).toBe(true);
  });

  it('⑯ forcePushPending → 跳过 pull 直接 PATCH 并清标志', async () => {
    await addTemplate(db, '高数', at(0));
    const s = fakeServer({ content: null });
    setCfg('tok', 'g1', { forcePushPending: true });
    const r = await syncNow(db, { fetchImpl: s.fetchImpl });
    expect(r).toEqual({ ok: true, pushed: true });
    expect(s.state.calls[0].startsWith('PATCH')).toBe(true);
    expect(loadSyncConfig().forcePushPending).toBe(false);
    expect(loadSyncConfig().dirty).toBe(false);
  });

  it('⑰ 失败退避：NETWORK/SERVER 排期 30s 后重试；AUTH 不排期', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    setCfg('tok', 'g1');
    const s = fakeServer({ statusOnGet: 500 });
    const r = await syncNow(db, { fetchImpl: s.fetchImpl, timeoutMs: 1000 });
    expect(r.ok).toBe(false);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    const before = s.state.calls.length;
    await vi.advanceTimersByTimeAsync(30000);
    expect(s.state.calls.length).toBeGreaterThan(before);
    resetRetry();

    setCfg('tok', 'g1');
    const s2 = fakeServer({ statusOnGet: 401 });
    const r2 = await syncNow(db, { fetchImpl: s2.fetchImpl, timeoutMs: 1000 });
    expect(r2.ok).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('⑱ clearToken 只清 token 保留 gistId 且清 forcePushPending/dirty；unbindSync 清 token+gistId 且清两标志', () => {
    setCfg('tok', 'g1', { forcePushPending: true, dirty: true });
    clearToken();
    let cfg = loadSyncConfig();
    expect(cfg.token).toBe('');
    expect(cfg.gistId).toBe('g1');
    expect(cfg.forcePushPending).toBe(false);
    expect(cfg.dirty).toBe(false);

    setCfg('tok', 'g1', { forcePushPending: true, dirty: true });
    unbindSync();
    cfg = loadSyncConfig();
    expect(cfg.token).toBe('');
    expect(cfg.gistId).toBe('');
    expect(cfg.forcePushPending).toBe(false);
    expect(cfg.dirty).toBe(false);
  });

  it('⑲ 同步挂起期间 clearToken → 同步结束后 token 仍为空、dirty/lastError 不被写回', async () => {
    await addTemplate(db, '高数', at(0));
    const local = await buildLocalSnapshot(db);
    const gate = deferred();
    let first = true;
    const s = fakeServer({
      content: JSON.stringify(local),
      delayGet: async () => {
        if (first) {
          first = false;
          await gate.promise;
        }
      },
    });
    setCfg('tok', 'g1');
    const p = syncNow(db, { fetchImpl: s.fetchImpl });
    clearToken();
    gate.resolve();
    await p;
    const cfg = loadSyncConfig();
    expect(cfg.token).toBe('');
    expect(cfg.lastError).toBeNull();
    expect(cfg.dirty).toBe(false);
    expect(cfg.remoteSize).not.toBeNull();
  });

  it('⑳ 远端 epoch 更高 → 本地合并后 meta epoch 写回、本地独有记录被 bulkDelete（事务含 meta 不抛错）', async () => {
    await addTemplate(db, '本地独有', at(0));
    const remoteSnap = {
      schemaVersion: 1,
      epoch: 2,
      updatedAt: 100,
      templates: [{ id: 'r2', title: '远端模板', order: 1, createdAt: 1, updatedAt: 100, deletedAt: null }],
      tasks: [],
      expenses: [],
      categories: [],
    };
    const s = fakeServer({ content: JSON.stringify(remoteSnap) });
    setCfg('tok', 'g1');
    const r = await syncNow(db, { fetchImpl: s.fetchImpl });
    expect(r.ok).toBe(true);
    expect(await getEpoch(db)).toBe(2);
    expect((await listTemplates(db)).map((t) => t.id)).toEqual(['r2']);
  });

  it('㉒ 未配置同步时 scheduleSync 直接返回（不排定时器）', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    scheduleSync(db);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('㉔ 成功同步后 remoteSize 写入配置', async () => {
    await addTemplate(db, '高数', at(0));
    const local = await buildLocalSnapshot(db);
    const content = JSON.stringify(local);
    const s = fakeServer({ content });
    setCfg('tok', 'g1');
    await syncNow(db, { fetchImpl: s.fetchImpl });
    expect(loadSyncConfig().remoteSize).toBe(new TextEncoder().encode(content).length);
  });
});
