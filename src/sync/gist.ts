export type GistErrorCode =
  | 'AUTH'
  | 'FORBIDDEN'
  | 'RATE_LIMIT'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'SCHEMA_TOO_NEW'
  | 'CORRUPT'
  | 'NO_GIST'
  | 'TIMEOUT'
  | 'SERVER'
  | 'NETWORK';

export class GistError extends Error {
  constructor(
    public code: GistErrorCode,
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = 'GistError';
  }
}

const API = 'https://api.github.com';

function baseHeaders(token: string, withJson: boolean): Record<string, string> {
  const h: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (withJson) h['Content-Type'] = 'application/json';
  return h;
}

async function request(fetchImpl: typeof fetch, url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: ctrl.signal });
  } catch (e) {
    if ((e as { name?: string })?.name === 'AbortError') throw new GistError('TIMEOUT', 0, '网络超时');
    throw new GistError('NETWORK', 0, '网络错误');
  } finally {
    clearTimeout(timer);
  }
}

async function mapError(res: Response): Promise<GistError> {
  let message = '';
  try {
    const body = (await res.json()) as { message?: string };
    message = typeof body?.message === 'string' ? body.message : '';
  } catch {
    /* ignore */
  }
  if (res.status === 401) return new GistError('AUTH', 401, '令牌无效或已过期');
  if (res.status === 403) {
    if (/rate limit/i.test(message)) return new GistError('RATE_LIMIT', 403, 'GitHub 限流');
    return new GistError('FORBIDDEN', 403, '令牌缺少 gists 权限');
  }
  if (res.status === 404) return new GistError('NOT_FOUND', 404, 'Gist 不存在');
  if (res.status === 429) return new GistError('RATE_LIMIT', 429, 'GitHub 限流');
  if (res.status >= 500) return new GistError('SERVER', res.status, 'GitHub 服务异常');
  return new GistError('NETWORK', res.status, `请求失败（${res.status}）`);
}

export async function getGist(
  fetchImpl: typeof fetch,
  token: string,
  gistId: string,
  fileName = 'riqing.json',
  timeoutMs = 15000,
): Promise<{ rawText: string | null; size: number }> {
  const res = await request(fetchImpl, `${API}/gists/${gistId}`, { method: 'GET', headers: baseHeaders(token, false) }, timeoutMs);
  if (!res.ok) throw await mapError(res);
  const data = (await res.json()) as {
    files?: Record<string, { content?: string; truncated?: boolean; size?: number; raw_url?: string }>;
  };
  const file = data?.files?.[fileName];
  if (!file) return { rawText: null, size: 0 };
  const size = typeof file.size === 'number' ? file.size : 0;
  if (file.truncated) {
    const rawRes = await request(
      fetchImpl,
      file.raw_url ?? `${API}/gists/${gistId}/raw/${encodeURIComponent(fileName)}`,
      { method: 'GET', headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github.raw' } },
      timeoutMs,
    );
    if (!rawRes.ok) throw await mapError(rawRes);
    return { rawText: await rawRes.text(), size };
  }
  return { rawText: typeof file.content === 'string' ? file.content : '', size };
}

export async function createGist(
  fetchImpl: typeof fetch,
  token: string,
  fileName: string,
  content: string,
  description: string,
  timeoutMs = 15000,
): Promise<string> {
  const res = await request(
    fetchImpl,
    `${API}/gists`,
    {
      method: 'POST',
      headers: baseHeaders(token, true),
      body: JSON.stringify({ description, public: false, files: { [fileName]: { content } } }),
    },
    timeoutMs,
  );
  if (!res.ok) throw await mapError(res);
  const data = (await res.json()) as { id?: string };
  if (!data?.id) throw new GistError('SERVER', 500, '创建 Gist 未返回 id');
  return data.id;
}

export async function updateGist(
  fetchImpl: typeof fetch,
  token: string,
  gistId: string,
  fileName: string,
  content: string,
  timeoutMs = 15000,
): Promise<void> {
  const res = await request(
    fetchImpl,
    `${API}/gists/${gistId}`,
    {
      method: 'PATCH',
      headers: baseHeaders(token, true),
      body: JSON.stringify({ files: { [fileName]: { content } } }),
    },
    timeoutMs,
  );
  if (!res.ok) throw await mapError(res);
}
