export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'Sem conexão com o servidor.');
  }
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message = payload && typeof payload === 'object' && 'error' in payload ? String(payload.error) : `Erro ${response.status}`;
    // Session expired or badge deactivated: send the user back to the login screen.
    if (response.status === 401 && !path.startsWith('/auth/')) window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    // A provisional PIN/password was set meanwhile: the app asks for a new one before anything else.
    if (response.status === 403 && payload && typeof payload === 'object' && 'mustChange' in payload) window.dispatchEvent(new Event(MUST_CHANGE_EVENT));
    throw new ApiError(response.status, message);
  }
  return payload as T;
}

export const UNAUTHORIZED_EVENT = 'mrp-unauthorized';
export const MUST_CHANGE_EVENT = 'mrp-must-change';

/** Identical reads in flight share one request (several parts of a screen often ask the same thing). */
const inFlight = new Map<string, Promise<unknown>>();

function getShared<T>(path: string): Promise<T> {
  const pending = inFlight.get(path);
  if (pending) return pending as Promise<T>;
  const started = request<T>('GET', path).finally(() => inFlight.delete(path));
  inFlight.set(path, started);
  return started;
}

export const api = {
  get: <T>(path: string) => getShared<T>(path),
  post: <T>(path: string, body: unknown = {}) => request<T>('POST', path, body),
  put: <T>(path: string, body: unknown) => request<T>('PUT', path, body),
  patch: <T>(path: string, body: unknown) => request<T>('PATCH', path, body),
  delete: <T>(path: string) => request<T>('DELETE', path),
};

/** Builds a query string, skipping empty values. */
export function qs(params: Record<string, string | number | undefined | null>): string {
  const entries = Object.entries(params).filter(([, value]) => value !== undefined && value !== null && value !== '');
  if (entries.length === 0) return '';
  return `?${new URLSearchParams(entries.map(([k, v]) => [k, String(v)])).toString()}`;
}
