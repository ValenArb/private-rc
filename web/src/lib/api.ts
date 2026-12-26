/** HTTP client: CSRF header, typed errors, and automatic retry after confirming identity. */

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly retryAfter: number | null = null) {
    super(message);
    this.name = 'ApiError';
  }
}

interface Hooks {
  /** Asks the user to confirm their identity. Resolves false when they cancel. */
  reauth: () => Promise<boolean>;
  unauthenticated: () => void;
}

let csrf = '';
let hooks: Hooks | null = null;
let reauthInFlight: Promise<boolean> | null = null;
const TIMEOUT_MS = 90_000;

export const setCsrf = (value: string) => { csrf = value; };
export const setApiHooks = (value: Hooks | null) => { hooks = value; };

export const isAbort = (error: unknown) => error instanceof DOMException && error.name === 'AbortError';

interface Options {
  body?: unknown;
  signal?: AbortSignal;
}

async function send(method: string, path: string, { body, signal }: Options): Promise<Response> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (method !== 'GET') {
    headers['Content-Type'] = 'application/json';
    if (csrf) headers['X-CSRF-Token'] = csrf;
  }
  try {
    return await fetch(path, {
      method,
      headers,
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      signal: !signal ? timeout : typeof AbortSignal.any === 'function' ? AbortSignal.any([signal, timeout]) : signal,
    });
  } catch (error) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (timeout.aborted) throw new ApiError(0, 'timeout', 'El servidor tardó demasiado en responder.');
    throw new ApiError(0, 'network', 'No se pudo conectar con el servidor.');
  }
}

async function toError(response: Response): Promise<ApiError> {
  let code = `http_${response.status}`;
  let message = '';
  try {
    const body = (await response.json()) as { error?: { code?: unknown; message?: unknown } };
    if (typeof body.error?.code === 'string') code = body.error.code;
    if (typeof body.error?.message === 'string') message = body.error.message;
  } catch {
    // Not JSON: an error page from the proxy.
  }
  const retry = Number(response.headers.get('Retry-After'));
  return new ApiError(response.status, code, message, Number.isFinite(retry) && retry > 0 ? retry : null);
}

function confirmIdentity(): Promise<boolean> {
  reauthInFlight ??= (hooks?.reauth() ?? Promise.resolve(false)).finally(() => { reauthInFlight = null; });
  return reauthInFlight;
}

async function refreshCsrf(): Promise<void> {
  const response = await send('GET', '/api/auth/state', {});
  if (response.ok) csrf = ((await response.json()) as { csrf: string }).csrf;
}

export async function request<T>(method: string, path: string, options: Options = {}): Promise<T> {
  const isLogin = path.startsWith('/api/auth/');
  let reauthed = false;
  let refreshed = false;
  for (;;) {
    const response = await send(method, path, options);
    if (response.ok) {
      try {
        return (await response.json()) as T;
      } catch {
        if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        throw new ApiError(response.status, 'bad_response', 'El servidor respondió algo inesperado.');
      }
    }
    const error = await toError(response);
    if (isLogin) throw error;
    if (error.status === 403 && error.code === 'reauth_required' && !reauthed) {
      reauthed = true;
      if (await confirmIdentity()) continue;
      throw new ApiError(403, 'reauth_cancelled', 'No se hizo el cambio: faltó confirmar tu identidad.');
    }
    // Another tab may have logged in again and rotated the token.
    if (error.status === 403 && error.code.startsWith('csrf') && !refreshed) {
      refreshed = true;
      await refreshCsrf();
      continue;
    }
    if (error.status === 401) hooks?.unauthenticated();
    throw error;
  }
}

export const api = {
  get: <T>(path: string, signal?: AbortSignal) => request<T>('GET', path, { signal }),
  post: <T = { ok: boolean }>(path: string, body?: unknown, signal?: AbortSignal) => request<T>('POST', path, { body, signal }),
  patch: <T>(path: string, body: unknown) => request<T>('PATCH', path, { body }),
  del: <T = { ok: boolean }>(path: string, body?: unknown) => request<T>('DELETE', path, { body }),
};

const MESSAGES: Record<string, string> = {
  unauthenticated: 'Tu ingreso venció. Volvé a entrar.',
  device_offline: 'El equipo está desconectado. Encendelo o revisá que el agente esté corriendo.',
  agent_timeout: 'El equipo no respondió a tiempo. Puede que la acción se haya hecho igual: revisá antes de repetirla.',
  http_413: 'El envío es demasiado grande para el servidor.',
};

export function errorText(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 429) {
      const wait = error.retryAfter;
      return `Demasiados intentos. Probá de nuevo ${wait ? (wait < 60 ? `en ${wait} s` : `en ${Math.ceil(wait / 60)} min`) : 'en un rato'}.`;
    }
    const known = MESSAGES[error.code];
    if (known) return known;
    if (error.code === 'agent_error') return error.message ? `El equipo respondió: ${error.message}` : 'El equipo no pudo hacerlo.';
    return error.message || `El servidor devolvió un error (${error.status}).`;
  }
  return error instanceof Error && error.message ? error.message : 'Algo salió mal.';
}
