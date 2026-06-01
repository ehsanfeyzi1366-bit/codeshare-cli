import { readConfig } from './config.js';

export class APIError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function request<T = any>(method: string, path: string, body?: any, token?: string): Promise<T> {
  const cfg = readConfig();
  const host = cfg.host.replace(/\/$/, '');
  const tok = token ?? cfg.token;

  const res = await fetch(`${host}/api${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'codeshare-cli/1.2.1',
      ...(tok ? { Authorization: `Bearer ${tok}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const json = await res.json().catch(() => ({ error: res.statusText })) as any;
  if (!res.ok) {
    if (res.status === 429) {
      const retryAfter = res.headers.get('retry-after');
      const wait = retryAfter ? ` Wait ${retryAfter}s before retrying.` : '';
      throw new APIError(429, `Rate limit reached.${wait} Try again shortly.`);
    }
    if (res.status === 401) {
      throw new APIError(401, 'Authentication failed. Run: cs login');
    }
    if (res.status === 403) {
      throw new APIError(403, json?.error ?? 'Access denied. Your token may lack the required scope.');
    }
    throw new APIError(res.status, json?.error ?? json?.message ?? res.statusText);
  }
  return json as T;
}

export const api = {
  post: <T = any>(path: string, body: any, token?: string) => request<T>('POST', path, body, token),
  get: <T = any>(path: string, token?: string) => request<T>('GET', path, undefined, token),
  delete: <T = any>(path: string, token?: string) => request<T>('DELETE', path, undefined, token),
  patch: <T = any>(path: string, body: any, token?: string) => request<T>('PATCH', path, body, token),
};
