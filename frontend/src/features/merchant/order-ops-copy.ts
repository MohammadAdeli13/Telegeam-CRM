import '@/shared/lib/i18n-v040';
import {
  extractProblemCode,
  problemMessage,
  PROBLEM_CODE_KEYS,
  type ProblemTranslator,
} from '@/shared/api/client';
import { isV040ErrorCode } from '@/shared/lib/i18n-v040';

/**
 * Error-code → copy for the v0.4.0 order-operations surfaces.
 *
 * The v0.4.0 codes are deliberately *not* added to `PROBLEM_CODE_KEYS`: that map is the
 * base allow-list whose copy lives in the eager bundles, and the entry chunk has no room
 * for sixteen more leaves (nor for the surfaces that read them). They resolve from
 * `i18n-v040`, which only the lazy order-ops chunks import, so `extractProblemCode` is
 * still the single reader of the wire shape and `problemMessage` still owns every code
 * the base bundles know. Unknown codes keep falling back to localized generic copy — a
 * raw server `detail`/`title` never reaches visible text.
 */

const BASE_KEYS: Record<string, string> = PROBLEM_CODE_KEYS;

/** Per-row `errorCode` → copy. `null` means "the server gave no code". */
export function orderOpsCodeMessage(code: string | null | undefined, t: ProblemTranslator): string {
  if (!code) {
    return t('app.errorTitle');
  }
  if (isV040ErrorCode(code)) {
    return t(`errors.${code}`);
  }
  const key = BASE_KEYS[code];
  return key ? t(key) : t('app.errorTitle');
}

/** Whole-request failure → copy (extends the base allow-list with the v0.4.0 codes). */
export function orderOpsProblem(error: unknown, t: ProblemTranslator): string {
  const code = extractProblemCode(error);
  if (code && isV040ErrorCode(code)) {
    return t(`errors.${code}`);
  }
  return problemMessage(error, t);
}
