import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * `Idempotency-Key` for the v0.4.0 write endpoints (bulk status, tracking import).
 *
 * The key identifies one *payload*: a retry of the same submit replays the stored
 * result instead of writing twice, while a changed selection/status/mode is a new
 * write and must not collide with the previous key.
 */

export function newIdempotencyKey(): string {
  // `crypto.randomUUID` needs a secure context; the fallback is only for old WebViews.
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `idem-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export interface IdempotencyKeyState {
  idempotencyKey: string;
  /** Call after a successful write so the next submit gets a fresh key. */
  resetIdempotencyKey: () => void;
}

export function useIdempotencyKey(payloadKey: string, enabled: boolean): IdempotencyKeyState {
  const [idempotencyKey, setKey] = useState(newIdempotencyKey);
  const lastPayload = useRef<string | null>(null);

  useEffect(() => {
    if (!enabled) {
      return;
    }
    if (lastPayload.current === null || lastPayload.current === payloadKey) {
      lastPayload.current = payloadKey;
      return;
    }
    lastPayload.current = payloadKey;
    setKey(newIdempotencyKey());
  }, [enabled, payloadKey]);

  const resetIdempotencyKey = useCallback(() => {
    lastPayload.current = null;
    setKey(newIdempotencyKey());
  }, []);

  return { idempotencyKey, resetIdempotencyKey };
}
