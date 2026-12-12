import '@/shared/lib/i18n-v040';
import {
  extractProblemCode,
  problemMessage,
  PROBLEM_CODE_KEYS,
  type ProblemTranslator,
} from '@/shared/api/client';
import { isV040ErrorCode } from '@/shared/lib/i18n-v040';

/**
 * Error-code → copy for the v0.4.0 channel surfaces (F2).
 *
 * Two vocabularies meet here and both must stay safe:
 *
 *  - the *base* channel codes (`channel_permission_denied`, `channel_invalid`, …)
 *    already resolve through `problemMessage` / `PROBLEM_CODE_KEYS`, whose copy ships
 *    in the eager bundles;
 *  - the *v0.4.0* codes (`channel_already_linked`, `draft_not_editable`, …) live in
 *    `i18n-v040`, which only the lazy channel chunks import — never duplicated into
 *    `PROBLEM_CODE_KEYS`, both because the entry bundle has no room and because a
 *    duplicate leaf would shadow the eager one.
 *
 * A draft's `errorCode` arrives as a bare string (bulk-complete report, post
 * `lastError`), not as a `problem+json` body, so `channelCodeMessage` reads it
 * directly — still allow-listed, still never echoing server text.
 */

const BASE_KEYS: Record<string, string> = PROBLEM_CODE_KEYS;

/** Per-item `errorCode` → copy. `null`/unknown → the localized generic line. */
export function channelCodeMessage(code: string | null | undefined, t: ProblemTranslator): string {
  if (!code) {
    return t('app.errorTitle');
  }
  if (isV040ErrorCode(code)) {
    return t(`errors.${code}`);
  }
  const key = BASE_KEYS[code];
  return key ? t(key) : t('app.errorTitle');
}

/** Whole-request failure → copy. */
export function channelProblem(error: unknown, t: ProblemTranslator): string {
  const code = extractProblemCode(error);
  if (code && isV040ErrorCode(code)) {
    return t(`errors.${code}`);
  }
  return problemMessage(error, t);
}

/**
 * The merchant typed something the API would reject. Cheap client-side parse so the
 * request is never sent for input that cannot be a chat id or a public handle.
 */
export function parseChannelReference(raw: string): { chatId: string | null; handle: string | null } | null {
  const trimmed = raw.trim().replace(/^https?:\/\//i, '').replace(/^t\.me\//i, '').replace(/^@/, '');
  if (!trimmed) {
    return null;
  }
  if (/^-?\d{5,32}$/.test(trimmed)) {
    return { chatId: trimmed, handle: null };
  }
  if (/^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(trimmed)) {
    return { chatId: null, handle: trimmed };
  }
  return null;
}
