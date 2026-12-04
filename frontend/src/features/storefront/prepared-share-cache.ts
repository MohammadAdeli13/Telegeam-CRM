/**
 * Prepared-share prefetch cache (B2 — the tap must not wait for the network).
 *
 * `POST /api/v1/telegram/prepared-share` mints a single-use message id. Inside
 * Telegram the id has to be prefetched while the PDP is idle, because the tap
 * handler must call `shareMessage` in the same tick as the gesture — a mobile
 * WebView drops `openTelegramLink` issued after an `await`.
 *
 * The map is module scope: it survives route changes and is never cleared on
 * unmount. Entries are trusted for 60 s only, the map is bounded, and concurrent
 * warmers share one request per product.
 */
import { apiClient } from '@/shared/api/client';

const PREPARED_SHARE_TTL_MS = 60_000;
const PREPARED_SHARE_CACHE_LIMIT = 24;

/**
 * W3-6 — client-side warm budget. The endpoint is rate-limited per user
 * (10 requests/min), and a merchant product list can hold dozens of share
 * buttons, so a generous hover pass must never be able to spend the user's
 * whole quota. Only a request that is actually about to be issued spends one
 * slot; cache hits and single-flight joins are free.
 */
const WARM_BUDGET_LIMIT = 8;
const WARM_BUDGET_WINDOW_MS = 60_000;
const warmRequestTimes: number[] = [];

interface PreparedShareEntry {
  id: string;
  fetchedAt: number;
}

const preparedShareCache = new Map<string, PreparedShareEntry>();
const preparedShareInflight = new Map<string, Promise<string | null>>();

/** Rolling 60 s window: drop expired slots, then claim one if any is left. */
function takeWarmBudget(): boolean {
  const now = Date.now();
  while (warmRequestTimes.length > 0 && now - (warmRequestTimes[0] ?? now) >= WARM_BUDGET_WINDOW_MS) {
    warmRequestTimes.shift();
  }
  if (warmRequestTimes.length >= WARM_BUDGET_LIMIT) {
    return false;
  }
  warmRequestTimes.push(now);
  return true;
}

/** Fresh id for this product, or `null` when absent/expired. Never awaited. */
export function readPreparedShareId(productId: string): string | null {
  const entry = preparedShareCache.get(productId);
  if (!entry) {
    return null;
  }
  if (Date.now() - entry.fetchedAt > PREPARED_SHARE_TTL_MS) {
    preparedShareCache.delete(productId);
    return null;
  }
  return entry.id;
}

/**
 * Takes the id for a tap. The message is single-use, so it leaves the cache:
 * a second tap starts from the `t.me/share/url` fallback while the re-warm
 * fetches a new one.
 */
export function consumePreparedShareId(productId: string): string | null {
  const id = readPreparedShareId(productId);
  if (id) {
    preparedShareCache.delete(productId);
  }
  return id;
}

/** Expired entries go first, then the oldest insertions keep the map inside its bound. */
function prunePreparedShareCache(): void {
  const now = Date.now();
  for (const [key, entry] of preparedShareCache) {
    if (now - entry.fetchedAt > PREPARED_SHARE_TTL_MS) {
      preparedShareCache.delete(key);
    }
  }
  while (preparedShareCache.size > PREPARED_SHARE_CACHE_LIMIT) {
    const oldest = preparedShareCache.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    preparedShareCache.delete(oldest);
  }
}

/**
 * Single-flight prefetch. Concurrent callers (mount + visibilitychange +
 * post-share re-warm) share one request; `force` refreshes a still-fresh entry
 * because the id is single-use. Failures resolve to `null` silently — the tap
 * then uses the `t.me/share/url` fallback.
 */
export function warmPreparedShare(
  shopSlug: string,
  productId: string,
  force = false,
): Promise<string | null> {
  if (!force) {
    const cached = readPreparedShareId(productId);
    if (cached) {
      return Promise.resolve(cached);
    }
  }
  const inflight = preparedShareInflight.get(productId);
  if (inflight) {
    return inflight;
  }
  if (!takeWarmBudget()) {
    // Over budget: the next tap uses the t.me fallback and a later intent can
    // warm again once the rolling window has room.
    return Promise.resolve(null);
  }

  const request = (async () => {
    try {
      const { data, error } = await apiClient.POST('/api/v1/telegram/prepared-share', {
        body: { kind: 'product', shopSlug, productId },
      });
      if (error || !data?.preparedMessageId) {
        return null;
      }
      preparedShareCache.set(productId, { id: data.preparedMessageId, fetchedAt: Date.now() });
      prunePreparedShareCache();
      return data.preparedMessageId;
    } catch {
      return null;
    } finally {
      preparedShareInflight.delete(productId);
    }
  })();

  preparedShareInflight.set(productId, request);
  return request;
}

/** Test seam only: module state would otherwise leak between cases in one file. */
export function resetPreparedShareCache(): void {
  preparedShareCache.clear();
  preparedShareInflight.clear();
  warmRequestTimes.length = 0;
}
