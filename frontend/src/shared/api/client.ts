import createClient, { type Middleware } from 'openapi-fetch';
import type { paths } from '@/types/api';
import { clearSession, getAccessToken, setSession, type StoredSession } from './session';

type ReauthenticateHandler = () => Promise<StoredSession | null>;
type SessionExpiredHandler = () => void;
type TmaAuthRequiredHandler = () => void;

let reauthenticateHandler: ReauthenticateHandler | null = null;
let sessionExpiredHandler: SessionExpiredHandler | null = null;
let tmaAuthRequiredHandler: TmaAuthRequiredHandler | null = null;
let inflightReauth: Promise<StoredSession | null> | null = null;

export function registerAuthHandlers(handlers: {
  reauthenticate: ReauthenticateHandler | null;
  onSessionExpired: SessionExpiredHandler | null;
  onTmaAuthRequired?: TmaAuthRequiredHandler | null;
}): void {
  reauthenticateHandler = handlers.reauthenticate;
  sessionExpiredHandler = handlers.onSessionExpired;
  tmaAuthRequiredHandler = handlers.onTmaAuthRequired ?? null;
}

const RETRIED_HEADER = 'X-Crm-Auth-Retried';

/**
 * ADR-0003 §3.1: the TMA-only gate answers `401 telegram_auth_required` when the
 * caller has no Telegram-issued identity. Retrying or clearing the local session
 * cannot fix that, so it must not enter the refresh loop.
 */
async function readProblemCode(response: Response): Promise<string | null> {
  try {
    const body: unknown = await response.clone().json();
    if (body && typeof body === 'object') {
      const code = (body as Record<string, unknown>).code;
      return typeof code === 'string' ? code : null;
    }
  } catch {
    // Empty or non-JSON 401 (e.g. the framework bearer challenge).
  }
  return null;
}

const authMiddleware: Middleware = {
  async onRequest({ request }) {
    const token = getAccessToken();
    if (token && !request.headers.has('Authorization')) {
      request.headers.set('Authorization', `Bearer ${token}`);
    }
    return request;
  },
  async onResponse({ request, response }) {
    const url = new URL(request.url, window.location.origin);
    const isAuthRoute = url.pathname.startsWith('/api/v1/auth/telegram');

    if (response.status !== 401 || isAuthRoute) {
      return response;
    }

    if ((await readProblemCode(response)) === 'telegram_auth_required') {
      tmaAuthRequiredHandler?.();
      return response;
    }

    if (request.headers.get(RETRIED_HEADER) === '1' || !reauthenticateHandler) {
      clearSession();
      sessionExpiredHandler?.();
      return response;
    }

    clearSession();

    if (!inflightReauth) {
      inflightReauth = reauthenticateHandler().finally(() => {
        inflightReauth = null;
      });
    }

    const refreshed = await inflightReauth;
    if (!refreshed) {
      sessionExpiredHandler?.();
      return response;
    }

    setSession(refreshed);

    const retryHeaders = new Headers(request.headers);
    retryHeaders.set('Authorization', `Bearer ${refreshed.accessToken}`);
    retryHeaders.set(RETRIED_HEADER, '1');

    const retriedRequest = new Request(request, { headers: retryHeaders });
    const retriedResponse = await fetch(retriedRequest);

    if (retriedResponse.status === 401) {
      clearSession();
      sessionExpiredHandler?.();
    }

    return retriedResponse;
  },
};

export const apiClient = createClient<paths>({
  baseUrl: '',
});

apiClient.use(authMiddleware);

export function extractProblemMessage(error: unknown, fallback: string): string {
  if (!error || typeof error !== 'object') {
    return fallback;
  }
  const record = error as Record<string, unknown>;
  if (typeof record.detail === 'string' && record.detail.trim().length > 0) {
    return record.detail;
  }
  if (typeof record.title === 'string' && record.title.trim().length > 0) {
    return record.title;
  }
  return fallback;
}

export function extractProblemCode(error: unknown): string | null {
  if (!error || typeof error !== 'object') {
    return null;
  }
  const record = error as Record<string, unknown>;
  return typeof record.code === 'string' ? record.code : null;
}

/** The minimal translate signature `problemMessage` needs (react-i18next's `t` fits). */
export type ProblemTranslator = (key: string) => string;

/**
 * D-C5-8 — the only allow-list of problem codes the UI may translate. Anything
 * else falls back to a localized generic string; a raw server `detail`/`title`
 * must never reach visible text (it is English, unlocalized and can leak
 * internals). `extractProblemMessage` stays for `data-error-detail` diagnostics.
 */
const PROBLEM_CODE_KEYS = {
  slug_taken: 'errors.slug_taken',
  // Wave-11 — backend caps a Telegram account at 10 owned shops and answers
  // `shop_limit_reached`; it must reach the user as copy, not as a generic fallback.
  shop_limit_reached: 'errors.shop_limit_reached',
  concurrency_conflict: 'errors.concurrency_conflict',
  insufficient_stock: 'errors.insufficient_stock',
  invalid_status_transition: 'errors.invalid_status_transition',
  forbidden: 'errors.forbidden',
  tenant_isolation_violation: 'errors.tenant_isolation_violation',
  payload_too_large: 'errors.payload_too_large',
  upload_failed: 'errors.upload_failed',
  file_read_failed: 'errors.file_read_failed',
  unsupported_media_type: 'errors.unsupported_media_type',
  delivery_address_required: 'errors.delivery_address_required',
  // v0.3.0-a1 §5 — the structured-catalog 409 family. Both delete guards and all
  // three hierarchy rejections must reach the user as localized copy; anything
  // unlisted still degrades to the generic message.
  sku_taken: 'errors.sku_taken',
  category_has_children: 'errors.category_has_children',
  category_parent_invalid: 'errors.category_parent_invalid',
  category_cycle_detected: 'errors.category_cycle_detected',
  category_depth_exceeded: 'errors.category_depth_exceeded',
} as const satisfies Record<string, string>;

type AllowedProblemCode = keyof typeof PROBLEM_CODE_KEYS;

function isAllowedProblemCode(code: string): code is AllowedProblemCode {
  return Object.hasOwn(PROBLEM_CODE_KEYS, code);
}

/**
 * Maps an allow-listed problem `code` to `errors.<code>`, and every unmapped
 * error to the localized `fallbackKey`. Never reads `detail` or `title`.
 */
export function problemMessage(
  error: unknown,
  t: ProblemTranslator,
  fallbackKey = 'app.errorGeneric',
): string {
  const code = extractProblemCode(error);
  if (code && isAllowedProblemCode(code)) {
    return t(PROBLEM_CODE_KEYS[code]);
  }
  return t(fallbackKey);
}
