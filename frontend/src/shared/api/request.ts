import { expireAuth, notifyTma, refreshAuth } from './client';
import { getAccessToken } from './session';

/**
 * v0.6.0 F2b — the JSON request helper the two hand-typed wire modules share
 * (`campaigns.ts`, `notification-preferences.ts`).
 *
 * `src/types/api.d.ts` is a generated artefact and the v0.6.0 regeneration is a
 * single orchestrator step after B3 (contract §8.4/§10.4), so until then the
 * typed client has no `/campaigns*` or `/notification-preferences` path. These
 * modules therefore speak `fetch` exactly like `shared/api/digital.ts` does:
 * bearer token from the session, JSON in, RFC 7807 problem body out. Swapping to
 * `apiClient.GET(...)` after W4 is mechanical.
 *
 * Every field is typed — there is no `any` and no `@ts-ignore` here.
 */
export interface ApiProblem {
  code?: string;
  /** Diagnostics only — never rendered (it is unlocalized server English). */
  detail?: string;
  title?: string;
  status?: number;
  /**
   * Present on every quota answer (contract §4.5): the campaign and resend
   * limits both answer 429 with this number.
   */
  retryAfterSeconds?: number;
  /** `{ limit: 'recipients' | 'test_send' }` on a campaign quota answer. */
  details?: { limit?: string } | null;
}

export interface ApiResult<T> {
  data?: T;
  error?: ApiProblem;
}

/** Shared bearer + one 401 re-auth retry for hand-rolled fetch modules. */
export async function fetchWithAuth(input: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  const token = getAccessToken();
  if (token && !headers.has('Authorization')) headers.set('Authorization', `Bearer ${token}`);
  const request = new Request(new URL(input, window.location.origin), { ...init, headers });
  const clone = request.clone();
  const response = await fetch(input, { ...init, headers });
  if (response.status !== 401 || new URL(request.url).pathname.startsWith('/api/v1/auth/telegram')) return response;
  try {
    const body = await response.clone().json() as { code?: unknown };
    if (body.code === 'telegram_auth_required') { notifyTma(); return response; }
  } catch { /* non-JSON 401 */ }
  if (clone.headers.get('X-Crm-Auth-Retried') === '1') { expireAuth(); return response; }
  const refreshed = await refreshAuth();
  if (!refreshed) { expireAuth(); return response; }
  const retryHeaders = new Headers(clone.headers);
  retryHeaders.set('Authorization', `Bearer ${refreshed.accessToken}`);
  retryHeaders.set('X-Crm-Auth-Retried', '1');
  const retried = await fetch(new Request(clone, { headers: retryHeaders }));
  if (retried.status === 401) expireAuth();
  return retried;
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

function authHeaders(json: boolean, extra?: Record<string, string>): Headers {
  const headers = new Headers();
  if (json) {
    headers.set('Content-Type', 'application/json');
  }
  if (extra) {
    for (const [name, value] of Object.entries(extra)) {
      headers.set(name, value);
    }
  }
  return headers;
}

export async function readProblem(response: Response): Promise<ApiProblem> {
  try {
    const body = (await response.json()) as Record<string, unknown>;
    const retryAfter = body.retryAfterSeconds;
    const details = body.details;
    return {
      code: typeof body.code === 'string' ? body.code : undefined,
      detail: typeof body.detail === 'string' ? body.detail : undefined,
      title: typeof body.title === 'string' ? body.title : undefined,
      status: response.status,
      // The middleware emits a number, but a proxy can re-serialise it as a string.
      retryAfterSeconds:
        typeof retryAfter === 'number'
          ? retryAfter
          : typeof retryAfter === 'string' && retryAfter.trim() !== ''
            ? Number(retryAfter)
            : undefined,
      details:
        details && typeof details === 'object'
          ? { limit: (details as { limit?: unknown }).limit as string | undefined }
          : null,
    };
  } catch {
    /* A non-JSON failure (gateway, proxy timeout) still needs a status. */
  }
  return { status: response.status };
}

export async function requestJson<T>(
  path: string,
  init: { method: Method; body?: unknown; headers?: Record<string, string> },
): Promise<ApiResult<T>> {
  const hasBody = init.body !== undefined;
  try {
    const response = await fetchWithAuth(path, {
      method: init.method,
      headers: authHeaders(hasBody, init.headers),
      body: hasBody ? JSON.stringify(init.body) : undefined,
    });

    if (!response.ok) {
      return { error: await readProblem(response) };
    }

    if (response.status === 204) {
      return { data: undefined };
    }

    return { data: (await response.json()) as T };
  } catch (error) {
    /* A transport failure has no problem code: callers show the generic copy. */
    return { error: { code: 'network_failed', detail: error instanceof Error ? error.message : '' } };
  }
}
